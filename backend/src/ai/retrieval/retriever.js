const geminiClient = require('../embeddings/geminiClient');
const chromaStore = require('./chromaStore');
const aiRepo = require('../../repositories/ai.repository');
const config = require('../../config/env');
const logger = require('../../utils/logger');

/**
 * Retrieves semantically relevant code chunks for a repository within a workspace.
 */
const retrieveRelevantChunks = async ({
  query,
  workspaceId,
  repositoryId,
  topK = config.ai.ragTopK,
  minScore = config.ai.ragMinScore,
  language = null,
}) => {
  if (!workspaceId || !repositoryId) {
    return { chunks: [], sources: [], indexStatus: null };
  }

  const indexRecord = await aiRepo.findIndexByRepository(repositoryId);
  if (!indexRecord || indexRecord.status !== 'READY' || indexRecord.chunkCount === 0) {
    return {
      chunks: [],
      sources: [],
      indexStatus: indexRecord?.status || 'NOT_INDEXED',
    };
  }

  // Enforce workspace isolation at DB metadata check as well as vector filter
  if (indexRecord.workspaceId !== workspaceId) {
    const err = new Error('Repository index does not belong to this workspace');
    err.statusCode = 403;
    err.errorCode = 'WORKSPACE_ISOLATION_VIOLATION';
    throw err;
  }

  const expectedDim = indexRecord.embeddingDimension || null;
  const queryEmbedding = await geminiClient.embedText(query, { expectedDim });

  const rawChunks = await chromaStore.queryVectors({
    queryEmbedding,
    workspaceId,
    repositoryId,
    topK,
    dimension: expectedDim || queryEmbedding.length,
    language,
  });

  const filtered = rawChunks
    .filter((c) => typeof c.score !== 'number' || c.score >= minScore)
    .sort((a, b) => (b.score || 0) - (a.score || 0));

  // Deduplicate source file references while keeping top line range
  const sourceMap = new Map();
  for (const chunk of filtered) {
    const key = `${chunk.filePath}:${chunk.startLine}-${chunk.endLine}`;
    if (!sourceMap.has(key)) {
      sourceMap.set(key, {
        filePath: chunk.filePath,
        language: chunk.language,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        branch: chunk.branch,
        score: typeof chunk.score === 'number' ? Number(chunk.score.toFixed(3)) : null,
      });
    }
  }

  logger.debug('RAG retrieval complete', {
    repositoryId,
    workspaceId,
    rawCount: rawChunks.length,
    filteredCount: filtered.length,
  });

  return {
    chunks: filtered,
    sources: Array.from(sourceMap.values()),
    indexStatus: indexRecord.status,
  };
};

module.exports = {
  retrieveRelevantChunks,
};
