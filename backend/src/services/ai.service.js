const aiRepo = require('../repositories/ai.repository');
const githubRepo = require('../repositories/github.repository');
const githubIntegration = require('../integrations/github');
const geminiClient = require('../ai/embeddings/geminiClient');
const chromaStore = require('../ai/retrieval/chromaStore');
const { runAgent } = require('../ai/agents/devpulseAgent');
const { verifyRepoPermission } = require('../ai/tools');
const { aiIndexQueue } = require('../queues');
const { getIO } = require('../websockets');
const config = require('../config/env');
const logger = require('../utils/logger');

const ensureRepoInWorkspace = async (repositoryId, workspaceId) => {
  if (!repositoryId) return null;
  const repo = await githubRepo.findRepoWithWorkspace(repositoryId);
  if (!repo) {
    const err = new Error('Repository not found');
    err.statusCode = 404;
    err.errorCode = 'REPO_NOT_FOUND';
    throw err;
  }
  if (!repo.workspaceId || repo.workspaceId !== workspaceId) {
    const err = new Error('Repository does not belong to this workspace');
    err.statusCode = 403;
    err.errorCode = 'REPO_WORKSPACE_MISMATCH';
    throw err;
  }
  return repo;
};

const ensureConversationAccess = async (conversationId, workspaceId, userId) => {
  const conversation = await aiRepo.findConversationById(conversationId);
  if (!conversation) {
    const err = new Error('Conversation not found');
    err.statusCode = 404;
    err.errorCode = 'CONVERSATION_NOT_FOUND';
    throw err;
  }
  if (conversation.workspaceId !== workspaceId || conversation.userId !== userId) {
    logger.warn('Unauthorized AI conversation access attempt', { conversationId, workspaceId, userId });
    const err = new Error('Access denied to this conversation');
    err.statusCode = 403;
    err.errorCode = 'CONVERSATION_ACCESS_DENIED';
    throw err;
  }
  return conversation;
};

const getAIStatus = async () => {
  const chromaHealth = await chromaStore.checkHealth();
  return {
    geminiConfigured: geminiClient.isConfigured(),
    geminiModel: config.ai.geminiModel,
    embeddingModel: config.ai.geminiEmbeddingModel,
    vectorDb: chromaHealth,
  };
};

const listConversations = async (workspaceId, userId) => {
  return aiRepo.findConversationsByWorkspace(workspaceId, userId);
};

const createConversation = async (workspaceId, userId, { title, repositoryId, projectId }) => {
  if (repositoryId) {
    await ensureRepoInWorkspace(repositoryId, workspaceId);
  }
  return aiRepo.createConversation({
    workspaceId,
    projectId: projectId || null,
    repositoryId: repositoryId || null,
    userId,
    title: title || 'New AI Conversation',
  });
};

const updateConversation = async (conversationId, workspaceId, userId, { title, repositoryId }) => {
  await ensureConversationAccess(conversationId, workspaceId, userId);
  if (repositoryId) {
    await ensureRepoInWorkspace(repositoryId, workspaceId);
  }
  return aiRepo.updateConversation(conversationId, { title, repositoryId });
};

const getConversationDetail = async (conversationId, workspaceId, userId) => {
  const conversation = await ensureConversationAccess(conversationId, workspaceId, userId);
  const [messages, approvals] = await Promise.all([
    aiRepo.findMessagesByConversation(conversationId),
    aiRepo.findApprovalsByConversation(conversationId),
  ]);
  return { conversation, messages, approvals };
};

const deleteConversation = async (conversationId, workspaceId, userId) => {
  await ensureConversationAccess(conversationId, workspaceId, userId);
  return aiRepo.deleteConversation(conversationId);
};

const sendChatMessage = async ({ conversationId, workspaceId, userId, message, onStatus = null }) => {
  const conversation = await ensureConversationAccess(conversationId, workspaceId, userId);

  let repository = null;
  if (conversation.repositoryId) {
    repository = await ensureRepoInWorkspace(conversation.repositoryId, workspaceId);
  }

  const priorHistory = await aiRepo.findMessagesByConversation(conversationId, 20);
  const userMsg = await aiRepo.createMessage({
    conversationId,
    role: 'USER',
    content: message,
  });

  // Update default conversation title from first prompt
  if (priorHistory.length === 0 && conversation.title === 'New AI Conversation') {
    const autoTitle = message.trim().replace(/\s+/g, ' ').slice(0, 72);
    if (autoTitle) {
      await aiRepo.updateConversation(conversationId, { title: autoTitle });
    }
  }

  const io = getIO();
  const handleStatus = (statusEvent) => {
    if (io) {
      io.to(`user:${userId}`).emit('ai:status', { conversationId, ...statusEvent });
    }
    if (typeof onStatus === 'function') {
      onStatus(statusEvent);
    }
  };

  try {
    const agentResult = await runAgent({
      userMessage: message,
      history: priorHistory,
      repository,
      workspaceId,
      conversationId,
      userId,
      onStatus: handleStatus,
    });

    const assistantMsg = await aiRepo.createMessage({
      conversationId,
      role: 'ASSISTANT',
      content: agentResult.answer,
      sources: agentResult.sources,
      toolCalls: agentResult.toolCalls,
      metadata: {
        taskId: agentResult.taskId,
        indexStatus: agentResult.indexStatus,
        approvalIds: agentResult.approvals.map((a) => a.id),
      },
    });

    if (io) {
      io.to(`user:${userId}`).emit('ai:message', { conversationId, message: assistantMsg });
    }

    return {
      userMessage: userMsg,
      assistantMessage: assistantMsg,
      taskId: agentResult.taskId,
      sources: agentResult.sources,
      toolCalls: agentResult.toolCalls,
      approvals: agentResult.approvals,
      indexStatus: agentResult.indexStatus,
    };
  } catch (err) {
    handleStatus({ status: 'Failed', detail: err.message });
    throw err;
  }
};

const triggerRepositoryIndex = async ({ repositoryId, workspaceId, userId }) => {
  const repo = await ensureRepoInWorkspace(repositoryId, workspaceId);

  if (!geminiClient.isConfigured()) {
    const err = new Error('Gemini API key is not configured (GEMINI_API_KEY)');
    err.statusCode = 503;
    err.errorCode = 'AI_NOT_CONFIGURED';
    throw err;
  }

  const chromaHealth = await chromaStore.checkHealth();
  if (!chromaHealth.ok) {
    const err = new Error('ChromaDB vector database is unavailable');
    err.statusCode = 503;
    err.errorCode = 'VECTOR_DB_UNAVAILABLE';
    throw err;
  }

  const indexRecord = await aiRepo.upsertRepositoryIndex({
    repositoryId: repo.id,
    workspaceId,
    branch: repo.defaultBranch || 'main',
    status: 'PENDING',
    errorMessage: null,
  });

  await aiIndexQueue.add(
    'index-repository',
    { repositoryId: repo.id, workspaceId, userId },
    {
      jobId: `index-${repo.id}-${Date.now()}`,
      attempts: 2,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: true,
      removeOnFail: 20,
    }
  );

  return indexRecord;
};

const getRepositoryIndexStatus = async (repositoryId, workspaceId) => {
  const repo = await ensureRepoInWorkspace(repositoryId, workspaceId);
  const [indexRecord, files] = await Promise.all([
    aiRepo.findIndexByRepository(repo.id),
    aiRepo.findFilesByRepository(repo.id),
  ]);
  return {
    repository: {
      id: repo.id,
      fullName: repo.fullName,
      defaultBranch: repo.defaultBranch,
    },
    index: indexRecord || {
      repositoryId: repo.id,
      workspaceId,
      status: 'NOT_INDEXED',
      fileCount: 0,
      chunkCount: 0,
    },
    files,
  };
};

const approveProposal = async ({ approvalId, workspaceId, userId, title, description, labels }) => {
  const approval = await aiRepo.findApprovalById(approvalId);
  if (!approval) {
    const err = new Error('Approval request not found');
    err.statusCode = 404;
    err.errorCode = 'APPROVAL_NOT_FOUND';
    throw err;
  }

  if (approval.workspaceId !== workspaceId) {
    const err = new Error('Access denied to this approval request');
    err.statusCode = 403;
    err.errorCode = 'APPROVAL_ACCESS_DENIED';
    throw err;
  }

  if (approval.status !== 'PENDING') {
    const err = new Error(`Approval has already been ${approval.status.toLowerCase()}`);
    err.statusCode = 409;
    err.errorCode = 'APPROVAL_ALREADY_DECIDED';
    throw err;
  }

  // Re-verify developer permissions & repository access before calling GitHub API
  const { repo, accessToken, owner, name } = await verifyRepoPermission(
    {
      userId,
      workspaceId,
      repositoryId: approval.repositoryId,
    },
    'DEVELOPER'
  );

  const finalTitle = title || approval.title;
  const finalDescription = description || approval.description;
  const finalLabels = labels !== undefined ? labels : approval.payload?.labels || [];

  try {
    const createdIssue = await githubIntegration.createGitHubIssue(accessToken, owner, name, {
      title: finalTitle,
      body: finalDescription,
      labels: finalLabels,
    });

    const resultPayload = {
      issueNumber: createdIssue.number,
      htmlUrl: createdIssue.html_url,
      title: createdIssue.title,
      state: createdIssue.state,
    };

    const updatedApproval = await aiRepo.updateApprovalStatus(approvalId, {
      status: 'EXECUTED',
      result: resultPayload,
      decidedById: userId,
    });

    await aiRepo.createMessage({
      conversationId: approval.conversationId,
      role: 'ASSISTANT',
      content: `GitHub issue #${createdIssue.number} was created on **${repo.fullName}**: [${createdIssue.title}](${createdIssue.html_url})`,
      metadata: { approvalId, githubIssueUrl: createdIssue.html_url },
    });

    const io = getIO();
    if (io) {
      io.to(`workspace:${workspaceId}`).emit('ai:approval_updated', updatedApproval);
    }

    return updatedApproval;
  } catch (err) {
    const failedApproval = await aiRepo.updateApprovalStatus(approvalId, {
      status: 'FAILED',
      result: { error: err.message },
      decidedById: userId,
    });
    const io = getIO();
    if (io) {
      io.to(`workspace:${workspaceId}`).emit('ai:approval_updated', failedApproval);
    }
    const wrapped = new Error(`Failed to create GitHub issue: ${err.message}`);
    wrapped.statusCode = 502;
    wrapped.errorCode = 'GITHUB_ISSUE_CREATE_FAILED';
    throw wrapped;
  }
};

const rejectProposal = async ({ approvalId, workspaceId, userId }) => {
  const approval = await aiRepo.findApprovalById(approvalId);
  if (!approval) {
    const err = new Error('Approval request not found');
    err.statusCode = 404;
    err.errorCode = 'APPROVAL_NOT_FOUND';
    throw err;
  }

  if (approval.workspaceId !== workspaceId) {
    const err = new Error('Access denied to this approval request');
    err.statusCode = 403;
    err.errorCode = 'APPROVAL_ACCESS_DENIED';
    throw err;
  }

  if (approval.status !== 'PENDING') {
    const err = new Error(`Approval has already been ${approval.status.toLowerCase()}`);
    err.statusCode = 409;
    err.errorCode = 'APPROVAL_ALREADY_DECIDED';
    throw err;
  }

  const updated = await aiRepo.updateApprovalStatus(approvalId, {
    status: 'REJECTED',
    result: { rejected: true },
    decidedById: userId,
  });

  await aiRepo.createMessage({
    conversationId: approval.conversationId,
    role: 'ASSISTANT',
    content: `GitHub issue proposal "${approval.title}" was rejected. No changes were made on GitHub.`,
    metadata: { approvalId, rejected: true },
  });

  const io = getIO();
  if (io) {
    io.to(`workspace:${workspaceId}`).emit('ai:approval_updated', updated);
  }

  return updated;
};

module.exports = {
  getAIStatus,
  listConversations,
  createConversation,
  updateConversation,
  getConversationDetail,
  deleteConversation,
  sendChatMessage,
  triggerRepositoryIndex,
  getRepositoryIndexStatus,
  approveProposal,
  rejectProposal,
};
