const axios = require('axios');
const crypto = require('crypto');
const config = require('../config/env');
const logger = require('../utils/logger');

const exchangeCodeForToken = async (code) => {
  const response = await axios.post(
    'https://github.com/login/oauth/access_token',
    {
      client_id: config.github.clientId,
      client_secret: config.github.clientSecret,
      code,
      redirect_uri: config.github.callbackUrl,
    },
    {
      headers: { Accept: 'application/json' },
    }
  );
  return response.data;
};

const getGitHubUser = async (accessToken) => {
  const response = await axios.get('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github.v3+json',
    },
  });
  return response.data;
};

const getUserRepositories = async (accessToken) => {
  const response = await axios.get('https://api.github.com/user/repos', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github.v3+json',
    },
    params: {
      sort: 'updated',
      per_page: 100,
    },
  });
  return response.data;
};

const GITHUB_API_TIMEOUT = 15000;

const githubHeaders = (accessToken) => ({
  Authorization: `Bearer ${accessToken}`,
  Accept: 'application/vnd.github.v3+json',
});

const getRepositoryDetails = async (accessToken, owner, repo) => {
  const response = await axios.get(`https://api.github.com/repos/${owner}/${repo}`, {
    headers: githubHeaders(accessToken),
    timeout: GITHUB_API_TIMEOUT,
  });
  return response.data;
};

const getRepositoryTree = async (accessToken, owner, repo, branch = 'main') => {
  const response = await axios.get(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}`,
    {
      headers: githubHeaders(accessToken),
      params: { recursive: 1 },
      timeout: GITHUB_API_TIMEOUT,
    }
  );
  return response.data;
};

const getFileContent = async (accessToken, owner, repo, filePath, ref = null) => {
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const response = await axios.get(
    `https://api.github.com/repos/${owner}/${repo}/contents/${encodedPath}`,
    {
      headers: githubHeaders(accessToken),
      params: ref ? { ref } : undefined,
      timeout: GITHUB_API_TIMEOUT,
    }
  );
  const data = response.data;
  if (Array.isArray(data)) {
    throw new Error(`Path "${filePath}" is a directory, not a file`);
  }
  const content =
    data.encoding === 'base64' && data.content
      ? Buffer.from(data.content, 'base64').toString('utf8')
      : data.content || '';
  return {
    path: data.path,
    sha: data.sha,
    size: data.size,
    htmlUrl: data.html_url,
    content,
  };
};

const getRepositoryIssues = async (accessToken, owner, repo, { state = 'open', perPage = 30 } = {}) => {
  const response = await axios.get(`https://api.github.com/repos/${owner}/${repo}/issues`, {
    headers: githubHeaders(accessToken),
    params: { state, per_page: perPage },
    timeout: GITHUB_API_TIMEOUT,
  });
  return response.data;
};

const createGitHubIssue = async (accessToken, owner, repo, { title, body, labels = [] }) => {
  const response = await axios.post(
    `https://api.github.com/repos/${owner}/${repo}/issues`,
    { title, body, labels },
    {
      headers: githubHeaders(accessToken),
      timeout: GITHUB_API_TIMEOUT,
    }
  );
  return response.data;
};

const getRepositoryCommits = async (accessToken, owner, repo, perPage = 50) => {
  const response = await axios.get(`https://api.github.com/repos/${owner}/${repo}/commits`, {
    headers: githubHeaders(accessToken),
    params: { per_page: perPage },
    timeout: GITHUB_API_TIMEOUT,
  });
  return response.data;
};

const getRepositoryPullRequests = async (accessToken, owner, repo) => {
  const response = await axios.get(`https://api.github.com/repos/${owner}/${repo}/pulls`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github.v3+json',
    },
    params: { state: 'all', per_page: 50 },
  });
  return response.data;
};

const getRepositoryBranches = async (accessToken, owner, repo) => {
  const response = await axios.get(`https://api.github.com/repos/${owner}/${repo}/branches`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github.v3+json',
    },
  });
  return response.data;
};

const verifyWebhookSignature = (payloadBuffer, signatureHeader, secret) => {
  if (!signatureHeader || !secret) return false;
  try {
    const expectedSignature =
      'sha256=' +
      crypto
        .createHmac('sha256', secret)
        .update(payloadBuffer)
        .digest('hex');

    return crypto.timingSafeEqual(
      Buffer.from(signatureHeader),
      Buffer.from(expectedSignature)
    );
  } catch (err) {
    logger.error('Error verifying GitHub webhook signature', { error: err.message });
    return false;
  }
};

const parseIssueReferences = (commitMessage) => {
  if (!commitMessage) return [];
  // Match patterns like #142, fixes #142, fix #142, closes #142, resolves #142
  const regex = /(?:fix(?:es)?|close[sd]?|resolve[sd]?)?\s*#(\d+)/gi;
  const matches = new Set();
  let match;
  while ((match = regex.exec(commitMessage)) !== null) {
    matches.add(parseInt(match[1], 10));
  }
  return Array.from(matches);
};

module.exports = {
  exchangeCodeForToken,
  getGitHubUser,
  getUserRepositories,
  getRepositoryDetails,
  getRepositoryTree,
  getFileContent,
  getRepositoryIssues,
  createGitHubIssue,
  getRepositoryCommits,
  getRepositoryPullRequests,
  getRepositoryBranches,
  verifyWebhookSignature,
  parseIssueReferences,
};
