const { Server } = require('socket.io');
const cookie = require('cookie');
const { verifyAccessToken } = require('../utils/jwt');
const workspaceRepo = require('../repositories/workspace.repository');
const projectRepo = require('../repositories/project.repository');
const { hasMinRole } = require('../middleware/rbac');
const config = require('../config/env');
const logger = require('../utils/logger');

let io = null;
const onlineUsers = new Map(); // userId -> Set of socketIds

const initializeSocketIO = (server) => {
  io = new Server(server, {
    cors: {
      origin: config.cors.origin,
      credentials: true,
    },
  });

  // Socket authentication middleware
  io.use((socket, next) => {
    try {
      let token = socket.handshake.auth?.token;

      if (!token && socket.handshake.headers.cookie) {
        const cookies = cookie.parse(socket.handshake.headers.cookie);
        token = cookies.access_token;
      }

      if (!token) {
        return next(new Error('Authentication required'));
      }

      const decoded = verifyAccessToken(token);
      socket.user = decoded;
      return next();
    } catch (err) {
      return next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.user.id;

    // Track online presence
    if (!onlineUsers.has(userId)) {
      onlineUsers.set(userId, new Set());
    }
    onlineUsers.get(userId).add(socket.id);

    // Join personal user room for direct notifications
    socket.join(`user:${userId}`);

    logger.debug(`Socket connected for user:${userId}`, { socketId: socket.id });

    // Join workspace room (verified membership)
    socket.on('join:workspace', async (workspaceId) => {
      if (!workspaceId) return;
      try {
        const member = await workspaceRepo.findMember(workspaceId, userId);
        if (!member) {
          logger.warn(`Unauthorized socket join:workspace attempt`, { userId, workspaceId });
          socket.emit('error:unauthorized', { scope: 'workspace', id: workspaceId });
          return;
        }
        socket.join(`workspace:${workspaceId}`);
        logger.debug(`Socket ${socket.id} joined workspace:${workspaceId}`);
      } catch (err) {
        logger.error('Failed to authorize workspace socket room', { error: err.message });
      }
    });

    socket.on('leave:workspace', (workspaceId) => {
      if (workspaceId) {
        socket.leave(`workspace:${workspaceId}`);
      }
    });

    // Join project room (verified workspace/project membership)
    socket.on('join:project', async (projectId) => {
      if (!projectId) return;
      try {
        const project = await projectRepo.findById(projectId);
        if (!project) return;
        const wsMember = await workspaceRepo.findMember(project.workspaceId, userId);
        if (!wsMember) {
          logger.warn(`Unauthorized socket join:project attempt`, { userId, projectId });
          socket.emit('error:unauthorized', { scope: 'project', id: projectId });
          return;
        }
        const isWsAdmin = hasMinRole(wsMember.role, 'ADMIN');
        const projMember = await projectRepo.findMember(projectId, userId);
        if (!isWsAdmin && !projMember) {
          logger.warn(`Unauthorized socket join:project attempt (not project member)`, { userId, projectId });
          socket.emit('error:unauthorized', { scope: 'project', id: projectId });
          return;
        }
        socket.join(`project:${projectId}`);
        logger.debug(`Socket ${socket.id} joined project:${projectId}`);
      } catch (err) {
        logger.error('Failed to authorize project socket room', { error: err.message });
      }
    });

    socket.on('leave:project', (projectId) => {
      if (projectId) {
        socket.leave(`project:${projectId}`);
      }
    });

    socket.on('disconnect', () => {
      const userSockets = onlineUsers.get(userId);
      if (userSockets) {
        userSockets.delete(socket.id);
        if (userSockets.size === 0) {
          onlineUsers.delete(userId);
        }
      }
      logger.debug(`Socket disconnected for user:${userId}`, { socketId: socket.id });
    });
  });

  return io;
};

const getIO = () => io;

const isUserOnline = (userId) => {
  return onlineUsers.has(userId) && onlineUsers.get(userId).size > 0;
};

module.exports = { initializeSocketIO, getIO, isUserOnline };
