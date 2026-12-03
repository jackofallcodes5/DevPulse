const express = require('express');
const router = express.Router();
const activityController = require('../controllers/activity.controller');
const { authenticate } = require('../middleware/auth');
const { requireProjectMember } = require('../middleware/rbac');

router.use(authenticate);

router.get('/project/:projectId', requireProjectMember('VIEWER'), activityController.getProjectActivity);

module.exports = router;
