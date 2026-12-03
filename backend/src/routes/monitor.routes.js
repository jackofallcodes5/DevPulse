const express = require('express');
const router = express.Router();
const monitorController = require('../controllers/monitor.controller');
const { authenticate } = require('../middleware/auth');
const { requireWorkspaceMember, requireProjectMember, requireMonitorAccess } = require('../middleware/rbac');
const { validate } = require('../middleware/validate');
const { createMonitorSchema, updateMonitorSchema } = require('../validators/monitor.validators');

router.use(authenticate);

const requireMonitorsQueryAccess = (req, res, next) => {
  if (req.query?.projectId) {
    return requireProjectMember('VIEWER')(req, res, next);
  }
  return requireWorkspaceMember('VIEWER')(req, res, next);
};

router.get('/', requireMonitorsQueryAccess, monitorController.getMonitors);
router.post('/', validate({ body: createMonitorSchema }), requireWorkspaceMember('DEVELOPER'), monitorController.createMonitor);
router.get('/:id', requireMonitorAccess('VIEWER'), monitorController.getMonitorById);
router.patch('/:id', requireMonitorAccess('DEVELOPER'), validate({ body: updateMonitorSchema }), monitorController.updateMonitor);
router.patch('/:id/toggle', requireMonitorAccess('DEVELOPER'), monitorController.toggleMonitor);
router.delete('/:id', requireMonitorAccess('ADMIN'), monitorController.deleteMonitor);

router.get('/:id/checks', requireMonitorAccess('VIEWER'), monitorController.getChecks);
router.get('/:id/incidents', requireMonitorAccess('VIEWER'), monitorController.getIncidents);

module.exports = router;
