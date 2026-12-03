const express = require('express');
const router = express.Router();
const issueController = require('../controllers/issue.controller');
const { authenticate } = require('../middleware/auth');
const { requireProjectMember, requireIssueAccess } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const {
  createIssueSchema,
  updateIssueSchema,
  issueFiltersSchema,
} = require('../validators/issue.validators');

// Project-scoped issue endpoints
router.get(
  '/projects/:projectId/issues',
  authenticate,
  requireProjectMember('VIEWER'),
  validate({ query: issueFiltersSchema }),
  issueController.getProjectIssues
);

router.get(
  '/projects/:projectId/kanban',
  authenticate,
  requireProjectMember('VIEWER'),
  issueController.getKanbanBoard
);

router.post(
  '/projects/:projectId/issues',
  authenticate,
  requireProjectMember('DEVELOPER'),
  validate({ body: createIssueSchema }),
  issueController.createIssue
);

// Individual issue endpoints
router.get('/issues/:id', authenticate, requireIssueAccess('VIEWER'), issueController.getIssueById);
router.patch('/issues/:id', authenticate, requireIssueAccess('DEVELOPER'), validate({ body: updateIssueSchema }), issueController.updateIssue);
router.delete('/issues/:id', authenticate, requireIssueAccess('DEVELOPER'), issueController.deleteIssue);

module.exports = router;
