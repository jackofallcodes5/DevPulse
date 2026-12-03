const express = require('express');
const router = express.Router();
const aiController = require('../controllers/ai.controller');
const { authenticate } = require('../middleware/auth');
const { requireWorkspaceMember, requireRepoAccess } = require('../middleware/rbac');
const { aiLimiter } = require('../middleware/rateLimiter');
const { validate } = require('../middleware/validate');
const {
  createConversationSchema,
  updateConversationSchema,
  sendMessageSchema,
  indexRepositorySchema,
  approveActionSchema,
  rejectActionSchema,
} = require('../validators/ai.validators');

router.use(authenticate);
router.use(aiLimiter);

// Service status (Gemini + ChromaDB health)
router.get('/status', aiController.getStatus);

// Conversations
router.get('/conversations', requireWorkspaceMember('VIEWER', { useParamId: false }), aiController.listConversations);
router.post(
  '/conversations',
  validate({ body: createConversationSchema }),
  requireWorkspaceMember('VIEWER', { useParamId: false }),
  aiController.createConversation
);
router.get('/conversations/:id', requireWorkspaceMember('VIEWER', { useParamId: false }), aiController.getConversationDetail);
router.patch(
  '/conversations/:id',
  validate({ body: updateConversationSchema }),
  requireWorkspaceMember('VIEWER', { useParamId: false }),
  aiController.updateConversation
);
router.delete('/conversations/:id', requireWorkspaceMember('VIEWER', { useParamId: false }), aiController.deleteConversation);

// Chat & Streaming
router.post(
  '/conversations/:id/messages',
  validate({ body: sendMessageSchema }),
  requireWorkspaceMember('VIEWER', { useParamId: false }),
  aiController.sendChatMessage
);
router.post(
  '/conversations/:id/stream',
  validate({ body: sendMessageSchema }),
  requireWorkspaceMember('VIEWER', { useParamId: false }),
  aiController.streamChatMessage
);

// Repository Indexing & Status
router.get(
  '/repositories/:repositoryId/index',
  requireWorkspaceMember('VIEWER', { useParamId: false }),
  requireRepoAccess('VIEWER'),
  aiController.getRepositoryIndexStatus
);
router.post(
  '/repositories/:repositoryId/index',
  validate({ body: indexRepositorySchema }),
  requireWorkspaceMember('DEVELOPER', { useParamId: false }),
  requireRepoAccess('DEVELOPER'),
  aiController.indexRepository
);

// Human-in-the-loop Approvals
router.post(
  '/approvals/:id/approve',
  validate({ body: approveActionSchema }),
  requireWorkspaceMember('DEVELOPER', { useParamId: false }),
  aiController.approveProposal
);
router.post(
  '/approvals/:id/reject',
  validate({ body: rejectActionSchema }),
  requireWorkspaceMember('DEVELOPER', { useParamId: false }),
  aiController.rejectProposal
);

module.exports = router;
