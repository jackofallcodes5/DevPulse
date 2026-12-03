const express = require('express');
const router = express.Router();
const commentController = require('../controllers/comment.controller');
const { authenticate } = require('../middleware/auth');
const { requireIssueAccess, requireCommentAccess } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { createCommentSchema, updateCommentSchema } = require('../validators/comment.validators');

router.get('/issues/:issueId/comments', authenticate, requireIssueAccess('VIEWER'), commentController.getIssueComments);
router.post('/issues/:issueId/comments', authenticate, requireIssueAccess('DEVELOPER'), validate({ body: createCommentSchema }), commentController.createComment);

router.patch('/comments/:id', authenticate, requireCommentAccess('DEVELOPER'), validate({ body: updateCommentSchema }), commentController.updateComment);
router.delete('/comments/:id', authenticate, requireCommentAccess('DEVELOPER'), commentController.deleteComment);

module.exports = router;
