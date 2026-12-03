const { Worker } = require('bullmq');
const { getRedisClient } = require('../config/redis');
const { indexRepository } = require('../ai/rag/indexer');
const logger = require('../utils/logger');

const connection = getRedisClient();

const processRepositoryIndexJob = async (job) => {
  const { repositoryId, workspaceId, userId } = job.data;
  logger.info('Starting repository index job', { jobId: job.id, repositoryId, workspaceId });
  return indexRepository({ repositoryId, workspaceId, userId });
};

const aiIndexWorker =
  process.env.NODE_ENV !== 'test'
    ? new Worker('ai-repo-index', processRepositoryIndexJob, {
        connection,
        concurrency: 2,
      })
    : null;

module.exports = { aiIndexWorker, processRepositoryIndexJob };
