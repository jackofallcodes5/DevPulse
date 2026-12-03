const githubIntegration = require('../../integrations/github');
const githubRepo = require('../../repositories/github.repository');
const aiRepo = require('../../repositories/ai.repository');
const { filterRepositoryTree } = require('./fileFilter');
const { chunkFileContent } = require('./chunker');
const geminiClient = require('../embeddings/geminiClient');
const chromaStore = require('../retrieval/chromaStore');
const config = require('../../config/env');
const { getIO } = require('../../websockets');
const logger = require('../../utils/logger');

const emitIndexUpdate = (workspaceId, repositoryId, payload) => {
  const io = getIO();
  if (io && workspaceId) {
    io.to(`workspace:${workspaceId}`).emit('ai:index_status', {
      repositoryId,
      ...payload,
    });
  }
};

const fetchFilesWithConcurrency = async (accessToken, owner, repoName, branch, files, concurrency = 4) => {
  const results = [];
  let cursor = 0;

  const worker = async () => {
    while (cursor < files.length) {
      const idx = cursor++;
      const file = files[idx];
      try {
        const fetched = await githubIntegration.getFileContent(accessToken, owner, repoName, file.path, branch);
        results.push({ ...file, content: fetched.content, sha: fetched.sha || file.sha });
      } catch (err) {
        logger.warn('Skipping file during repository indexing', {
          filePath: file.path,
          error: err.message,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(files.length, 1)) }, worker));
  return results;
};

const indexRepository = async ({ repositoryId, workspaceId, userId }) => {
  const repo = await githubRepo.findRepoWithWorkspace(repositoryId);
  if (!repo) {
    throw new Error('Repository not found');
  }
  const effectiveWorkspaceId = workspaceId || repo.workspaceId;
  if (!effectiveWorkspaceId) {
    throw new Error('Repository must be connected to a project in a workspace before indexing');
  }

  let accessToken = null;
  if (userId) {
    const userAcc = await githubRepo.findAccountByUserId(userId);
    accessToken = userAcc?.accessToken || null;
  }
  if (!accessToken) {
    const ownerAcc = await githubRepo.findAccountById(repo.githubAccountId);
    accessToken = ownerAcc?.accessToken || null;
  }
  if (!accessToken) {
    throw new Error('GitHub access token unavailable for this repository');
  }

  const [owner, repoName] = repo.fullName.split('/');
  const branch = repo.defaultBranch || 'main';

  await aiRepo.upsertRepositoryIndex({
    repositoryId: repo.id,
    workspaceId: effectiveWorkspaceId,
    branch,
    status: 'INDEXING',
    errorMessage: null,
  });
  emitIndexUpdate(effectiveWorkspaceId, repo.id, { status: 'INDEXING', branch });

  try {
    // 1. Fetch repository metadata & tree
    const details = await githubIntegration.getRepositoryDetails(accessToken, owner, repoName);
    const targetBranch = details.default_branch || branch;
    const treeResp = await githubIntegration.getRepositoryTree(accessToken, owner, repoName, targetBranch);
    const commitSha = treeResp.sha || null;

    // 2. Filter supported, non-sensitive files
    const selectedFiles = filterRepositoryTree(treeResp.tree || []);
    if (selectedFiles.length === 0) {
      await aiRepo.replaceRepositoryFiles(repo.id, effectiveWorkspaceId, []);
      const ready = await aiRepo.upsertRepositoryIndex({
        repositoryId: repo.id,
        workspaceId: effectiveWorkspaceId,
        branch: targetBranch,
        commitSha,
        status: 'READY',
        embeddingModel: config.ai.geminiEmbeddingModel,
        embeddingDimension: 0,
        fileCount: 0,
        chunkCount: 0,
        lastIndexedAt: new Date(),
      });
      emitIndexUpdate(effectiveWorkspaceId, repo.id, { status: 'READY', fileCount: 0, chunkCount: 0 });
      return ready;
    }

    // 3. Extract file content
    const extractedFiles = await fetchFilesWithConcurrency(
      accessToken,
      owner,
      repoName,
      targetBranch,
      selectedFiles
    );

    // 4. Chunk files with metadata
    const allChunks = [];
    const fileSummaries = [];

    for (const file of extractedFiles) {
      const fileChunks = chunkFileContent({
        content: file.content,
        filePath: file.path,
        language: file.language,
        repositoryId: repo.id,
        repositoryName: repo.fullName,
        workspaceId: effectiveWorkspaceId,
        branch: targetBranch,
        commitSha,
      });

      allChunks.push(...fileChunks);
      fileSummaries.push({
        path: file.path,
        language: file.language,
        sha: file.sha,
        size: file.size,
        chunkCount: fileChunks.length,
      });
    }

    if (allChunks.length === 0) {
      await aiRepo.replaceRepositoryFiles(repo.id, effectiveWorkspaceId, fileSummaries);
      const ready = await aiRepo.upsertRepositoryIndex({
        repositoryId: repo.id,
        workspaceId: effectiveWorkspaceId,
        branch: targetBranch,
        commitSha,
        status: 'READY',
        embeddingModel: config.ai.geminiEmbeddingModel,
        embeddingDimension: 0,
        fileCount: fileSummaries.length,
        chunkCount: 0,
        lastIndexedAt: new Date(),
      });
      emitIndexUpdate(effectiveWorkspaceId, repo.id, { status: 'READY', fileCount: fileSummaries.length, chunkCount: 0 });
      return ready;
    }

    // 5. Generate embeddings via Gemini (detects dimension dynamically)
    const { embeddings, dimension } = await geminiClient.embedBatch(
      allChunks.map((c) => `File: ${c.metadata.filePath}\n\n${c.content}`)
    );

    // 6. Store vectors in ChromaDB (clean up stale vectors first)
    await chromaStore.deleteRepositoryVectors({
      repositoryId: repo.id,
      workspaceId: effectiveWorkspaceId,
    });
    await chromaStore.upsertChunks({
      chunks: allChunks,
      embeddings,
      dimension,
    });

    // 7. Update MySQL file & index metadata
    await aiRepo.replaceRepositoryFiles(repo.id, effectiveWorkspaceId, fileSummaries);
    const updatedIndex = await aiRepo.upsertRepositoryIndex({
      repositoryId: repo.id,
      workspaceId: effectiveWorkspaceId,
      branch: targetBranch,
      commitSha,
      status: 'READY',
      embeddingModel: config.ai.geminiEmbeddingModel,
      embeddingDimension: dimension,
      fileCount: fileSummaries.length,
      chunkCount: allChunks.length,
      errorMessage: null,
      lastIndexedAt: new Date(),
    });

    emitIndexUpdate(effectiveWorkspaceId, repo.id, {
      status: 'READY',
      fileCount: fileSummaries.length,
      chunkCount: allChunks.length,
      branch: targetBranch,
    });

    logger.info('Repository indexed successfully', {
      repositoryId: repo.id,
      fullName: repo.fullName,
      fileCount: fileSummaries.length,
      chunkCount: allChunks.length,
      dimension,
    });

    return updatedIndex;
  } catch (err) {
    logger.error('Repository indexing failed', {
      repositoryId: repo.id,
      error: err.message,
    });
    await aiRepo.upsertRepositoryIndex({
      repositoryId: repo.id,
      workspaceId: effectiveWorkspaceId,
      status: 'FAILED',
      errorMessage: err.message,
    });
    emitIndexUpdate(effectiveWorkspaceId, repo.id, { status: 'FAILED', errorMessage: err.message });
    throw err;
  }
};

module.exports = {
  indexRepository,
};
