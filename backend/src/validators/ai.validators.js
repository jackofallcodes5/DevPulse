const { z } = require('zod');

const createConversationSchema = z.object({
  workspaceId: z.string().uuid('Invalid workspace ID'),
  projectId: z.string().uuid('Invalid project ID').nullable().optional(),
  repositoryId: z.string().uuid('Invalid repository ID').nullable().optional(),
  title: z.string().min(1).max(255).optional(),
});

const updateConversationSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  repositoryId: z.string().uuid('Invalid repository ID').nullable().optional(),
});

const sendMessageSchema = z.object({
  workspaceId: z.string().uuid('Invalid workspace ID'),
  message: z.string().min(1, 'Message cannot be empty').max(8000),
});

const indexRepositorySchema = z.object({
  workspaceId: z.string().uuid('Invalid workspace ID'),
});

const approveActionSchema = z.object({
  workspaceId: z.string().uuid('Invalid workspace ID'),
  title: z.string().min(3).max(256).optional(),
  description: z.string().min(10).max(10000).optional(),
  labels: z.array(z.string().max(50)).max(10).optional(),
});

const rejectActionSchema = z.object({
  workspaceId: z.string().uuid('Invalid workspace ID'),
});

module.exports = {
  createConversationSchema,
  updateConversationSchema,
  sendMessageSchema,
  indexRepositorySchema,
  approveActionSchema,
  rejectActionSchema,
};
