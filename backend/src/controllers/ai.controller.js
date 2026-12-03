const aiService = require('../services/ai.service');
const { successResponse } = require('../utils/apiResponse');

const getStatus = async (_req, res, next) => {
  try {
    const status = await aiService.getAIStatus();
    return successResponse(res, { status });
  } catch (err) {
    return next(err);
  }
};

const listConversations = async (req, res, next) => {
  try {
    const conversations = await aiService.listConversations(req.query.workspaceId, req.user.id);
    return successResponse(res, { conversations });
  } catch (err) {
    return next(err);
  }
};

const createConversation = async (req, res, next) => {
  try {
    const conversation = await aiService.createConversation(req.body.workspaceId, req.user.id, req.body);
    return successResponse(res, { conversation }, 201, 'AI conversation created');
  } catch (err) {
    return next(err);
  }
};

const updateConversation = async (req, res, next) => {
  try {
    const workspaceId = req.body.workspaceId || req.query.workspaceId;
    const conversation = await aiService.updateConversation(
      req.params.id,
      workspaceId,
      req.user.id,
      req.body
    );
    return successResponse(res, { conversation });
  } catch (err) {
    return next(err);
  }
};

const getConversationDetail = async (req, res, next) => {
  try {
    const detail = await aiService.getConversationDetail(
      req.params.id,
      req.query.workspaceId,
      req.user.id
    );
    return successResponse(res, detail);
  } catch (err) {
    return next(err);
  }
};

const deleteConversation = async (req, res, next) => {
  try {
    await aiService.deleteConversation(req.params.id, req.query.workspaceId, req.user.id);
    return successResponse(res, null, 200, 'Conversation deleted');
  } catch (err) {
    return next(err);
  }
};

const sendChatMessage = async (req, res, next) => {
  try {
    const result = await aiService.sendChatMessage({
      conversationId: req.params.id,
      workspaceId: req.body.workspaceId,
      userId: req.user.id,
      message: req.body.message,
    });
    return successResponse(res, result);
  } catch (err) {
    return next(err);
  }
};

const streamChatMessage = async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (eventName, payload) => {
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    const result = await aiService.sendChatMessage({
      conversationId: req.params.id,
      workspaceId: req.body.workspaceId,
      userId: req.user.id,
      message: req.body.message,
      onStatus: (statusEvent) => {
        sendEvent('status', statusEvent);
      },
    });

    // Stream assistant text in clean progressive chunks so the UI renders smoothly
    const text = result.assistantMessage?.content || '';
    const chunkSize = 48;
    for (let i = 0; i < text.length; i += chunkSize) {
      sendEvent('delta', { text: text.slice(i, i + chunkSize) });
    }

    sendEvent('done', result);
    res.end();
  } catch (err) {
    sendEvent('error', {
      message: err.message || 'Failed to process AI request',
      errorCode: err.errorCode || 'AI_STREAM_ERROR',
    });
    res.end();
  }
};

const indexRepository = async (req, res, next) => {
  try {
    const index = await aiService.triggerRepositoryIndex({
      repositoryId: req.params.repositoryId,
      workspaceId: req.body.workspaceId,
      userId: req.user.id,
    });
    return successResponse(res, { index }, 202, 'Repository indexing queued');
  } catch (err) {
    return next(err);
  }
};

const getRepositoryIndexStatus = async (req, res, next) => {
  try {
    const status = await aiService.getRepositoryIndexStatus(
      req.params.repositoryId,
      req.query.workspaceId
    );
    return successResponse(res, status);
  } catch (err) {
    return next(err);
  }
};

const approveProposal = async (req, res, next) => {
  try {
    const approval = await aiService.approveProposal({
      approvalId: req.params.id,
      workspaceId: req.body.workspaceId,
      userId: req.user.id,
      title: req.body.title,
      description: req.body.description,
      labels: req.body.labels,
    });
    return successResponse(res, { approval }, 200, 'GitHub issue created');
  } catch (err) {
    return next(err);
  }
};

const rejectProposal = async (req, res, next) => {
  try {
    const approval = await aiService.rejectProposal({
      approvalId: req.params.id,
      workspaceId: req.body.workspaceId,
      userId: req.user.id,
    });
    return successResponse(res, { approval }, 200, 'Proposal rejected');
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  getStatus,
  listConversations,
  createConversation,
  updateConversation,
  getConversationDetail,
  deleteConversation,
  sendChatMessage,
  streamChatMessage,
  indexRepository,
  getRepositoryIndexStatus,
  approveProposal,
  rejectProposal,
};
