const express = require('express');
const router = express.Router();
const githubController = require('../controllers/github.controller');
const { authenticate } = require('../middleware/auth');
const { requireWorkspaceMember, requireProjectMember, requireRepoAccess } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { z } = require('zod');

const connectRepoSchema = z.object({
  repositoryId: z.string().uuid('Invalid repository ID'),
  projectId: z.string().uuid('Invalid project ID'),
});

router.use(authenticate);

router.get('/repositories', (req, res, next) => {
  if (req.query?.workspaceId) {
    return requireWorkspaceMember('VIEWER')(req, res, next);
  }
  return next();
}, githubController.getRepositories);

router.post(
  '/repositories/connect',
  validate({ body: connectRepoSchema }),
  requireRepoAccess('DEVELOPER'),
  requireProjectMember('DEVELOPER'),
  githubController.connectRepository
);
router.delete('/repositories/:id', requireRepoAccess('DEVELOPER'), githubController.disconnectRepository);
router.get('/repositories/:id/commits', requireRepoAccess('VIEWER'), githubController.getCommits);
router.get('/repositories/:id/pulls', requireRepoAccess('VIEWER'), githubController.getPullRequests);
router.get('/repositories/:id/branches', requireRepoAccess('VIEWER'), githubController.getBranches);

module.exports = router;
