const workspaceRepo = require('../repositories/workspace.repository');
const projectRepo = require('../repositories/project.repository');
const issueRepo = require('../repositories/issue.repository');
const commentRepo = require('../repositories/comment.repository');
const monitorRepo = require('../repositories/monitor.repository');
const githubRepo = require('../repositories/github.repository');
const { errorResponse } = require('../utils/apiResponse');

const ROLE_HIERARCHY = {
  OWNER: 4,
  ADMIN: 3,
  DEVELOPER: 2,
  VIEWER: 1,
};

const hasMinRole = (userRole, minRole) => {
  return (ROLE_HIERARCHY[userRole] || 0) >= (ROLE_HIERARCHY[minRole] || 0);
};

const verifyProjectAccess = async (projectId, userId, minRole) => {
  const project = await projectRepo.findById(projectId);
  if (!project) {
    return { error: { status: 404, message: 'Project not found', code: 'PROJECT_NOT_FOUND' } };
  }

  const workspaceMember = await workspaceRepo.findMember(project.workspaceId, userId);
  if (!workspaceMember) {
    return { error: { status: 403, message: 'Access denied', code: 'NOT_WORKSPACE_MEMBER' } };
  }

  const isWorkspaceAdmin = hasMinRole(workspaceMember.role, 'ADMIN');
  const projectMember = await projectRepo.findMember(projectId, userId);

  if (!isWorkspaceAdmin && !projectMember) {
    return { error: { status: 403, message: 'You are not a member of this project', code: 'NOT_PROJECT_MEMBER' } };
  }

  const effectiveRole = isWorkspaceAdmin ? workspaceMember.role : projectMember.role;
  if (!hasMinRole(effectiveRole, minRole)) {
    return { error: { status: 403, message: 'Insufficient permissions', code: 'INSUFFICIENT_PERMISSIONS' } };
  }

  return { project, projectMember, workspaceMember };
};

const requireWorkspaceMember = (minRole = 'VIEWER', { useParamId = true } = {}) => {
  return async (req, res, next) => {
    try {
      const workspaceId =
        req.params.workspaceId ||
        req.body?.workspaceId ||
        req.query?.workspaceId ||
        (useParamId ? req.params.id : null);

      if (!workspaceId) {
        return errorResponse(res, 'Workspace ID required', 400, 'MISSING_WORKSPACE_ID');
      }

      const member = await workspaceRepo.findMember(workspaceId, req.user.id);

      if (!member) {
        return errorResponse(
          res,
          'You are not a member of this workspace',
          403,
          'NOT_WORKSPACE_MEMBER'
        );
      }

      if (!hasMinRole(member.role, minRole)) {
        return errorResponse(
          res,
          'Insufficient permissions',
          403,
          'INSUFFICIENT_PERMISSIONS'
        );
      }

      req.workspaceMember = member;
      return next();
    } catch (err) {
      return next(err);
    }
  };
};

const requireProjectMember = (minRole = 'VIEWER') => {
  return async (req, res, next) => {
    try {
      const projectId = req.params.projectId || req.params.id || req.body?.projectId || req.query?.projectId;

      if (!projectId) {
        return errorResponse(res, 'Project ID required', 400, 'MISSING_PROJECT_ID');
      }

      const access = await verifyProjectAccess(projectId, req.user.id, minRole);
      if (access.error) {
        return errorResponse(res, access.error.message, access.error.status, access.error.code);
      }

      req.project = access.project;
      req.projectMember = access.projectMember;
      req.workspaceMember = access.workspaceMember;
      return next();
    } catch (err) {
      return next(err);
    }
  };
};

const requireIssueAccess = (minRole = 'VIEWER') => {
  return async (req, res, next) => {
    try {
      const issueId = req.params.issueId || req.params.id;
      const issue = await issueRepo.findById(issueId);
      if (!issue) {
        return errorResponse(res, 'Issue not found', 404, 'ISSUE_NOT_FOUND');
      }
      const access = await verifyProjectAccess(issue.projectId, req.user.id, minRole);
      if (access.error) {
        return errorResponse(res, access.error.message, access.error.status, access.error.code);
      }
      req.issue = issue;
      req.project = access.project;
      req.workspaceMember = access.workspaceMember;
      return next();
    } catch (err) {
      return next(err);
    }
  };
};

const requireCommentAccess = (minRole = 'DEVELOPER') => {
  return async (req, res, next) => {
    try {
      const comment = await commentRepo.findById(req.params.id);
      if (!comment) {
        return errorResponse(res, 'Comment not found', 404, 'COMMENT_NOT_FOUND');
      }
      const issue = await issueRepo.findById(comment.issueId);
      if (!issue) {
        return errorResponse(res, 'Issue not found', 404, 'ISSUE_NOT_FOUND');
      }
      const access = await verifyProjectAccess(issue.projectId, req.user.id, minRole);
      if (access.error) {
        return errorResponse(res, access.error.message, access.error.status, access.error.code);
      }
      req.comment = comment;
      req.issue = issue;
      req.project = access.project;
      return next();
    } catch (err) {
      return next(err);
    }
  };
};

const requireMonitorAccess = (minRole = 'VIEWER') => {
  return async (req, res, next) => {
    try {
      const monitor = await monitorRepo.findById(req.params.id);
      if (!monitor) {
        return errorResponse(res, 'Monitor not found', 404, 'MONITOR_NOT_FOUND');
      }
      const member = await workspaceRepo.findMember(monitor.workspaceId, req.user.id);
      if (!member) {
        return errorResponse(res, 'You are not a member of this workspace', 403, 'NOT_WORKSPACE_MEMBER');
      }
      if (!hasMinRole(member.role, minRole)) {
        return errorResponse(res, 'Insufficient permissions', 403, 'INSUFFICIENT_PERMISSIONS');
      }
      req.monitor = monitor;
      req.workspaceMember = member;
      return next();
    } catch (err) {
      return next(err);
    }
  };
};

const requireRepoAccess = (minRole = 'VIEWER') => {
  return async (req, res, next) => {
    try {
      const repoId = req.params.repositoryId || req.params.id || req.body?.repositoryId || req.query?.repositoryId;
      if (!repoId) {
        return errorResponse(res, 'Repository ID required', 400, 'MISSING_REPOSITORY_ID');
      }

      const repo = await githubRepo.findRepoWithWorkspace(repoId);
      if (!repo) {
        return errorResponse(res, 'Repository not found', 404, 'REPO_NOT_FOUND');
      }

      // If linked to a project/workspace, enforce workspace/project membership
      if (repo.projectId && repo.workspaceId) {
        const access = await verifyProjectAccess(repo.projectId, req.user.id, minRole);
        if (access.error) {
          return errorResponse(res, access.error.message, access.error.status, access.error.code);
        }
        req.project = access.project;
        req.workspaceMember = access.workspaceMember;
      } else {
        // Unlinked repo: only the GitHub account owner can access it
        const account = await githubRepo.findAccountByUserId(req.user.id);
        if (!account || account.id !== repo.githubAccountId) {
          return errorResponse(res, 'Access denied to this repository', 403, 'REPO_ACCESS_DENIED');
        }
      }

      req.repository = repo;
      return next();
    } catch (err) {
      return next(err);
    }
  };
};

module.exports = {
  requireWorkspaceMember,
  requireProjectMember,
  requireIssueAccess,
  requireCommentAccess,
  requireMonitorAccess,
  requireRepoAccess,
  verifyProjectAccess,
  hasMinRole,
};
