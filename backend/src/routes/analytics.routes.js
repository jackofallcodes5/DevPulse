const express = require('express');
const router = express.Router();
const analyticsController = require('../controllers/analytics.controller');
const { authenticate } = require('../middleware/auth');
const { requireProjectMember, requireMonitorAccess } = require('../middleware/rbac');
const { analyticsLimiter } = require('../middleware/rateLimiter');

router.use(authenticate);
router.use(analyticsLimiter);

router.get('/project/:id', requireProjectMember('VIEWER'), analyticsController.getProjectAnalytics);
router.get('/monitoring/:id', requireMonitorAccess('VIEWER'), analyticsController.getMonitoringAnalytics);

module.exports = router;
