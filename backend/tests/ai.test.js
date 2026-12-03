const request = require('supertest');
const { v4: uuidv4 } = require('uuid');
const { pool, initializeSchema } = require('../src/config/database');
const { getRedisClient } = require('../src/config/redis');
const { filterRepositoryTree, isSensitivePath } = require('../src/ai/rag/fileFilter');
const { chunkFileContent } = require('../src/ai/rag/chunker');
const geminiClient = require('../src/ai/embeddings/geminiClient');
const chromaStore = require('../src/ai/retrieval/chromaStore');
const githubIntegration = require('../src/integrations/github');
const { indexRepository } = require('../src/ai/rag/indexer');
const { retrieveRelevantChunks } = require('../src/ai/retrieval/retriever');
const { executeTool } = require('../src/ai/tools');
const { runAgent } = require('../src/ai/agents/devpulseAgent');
const githubRepo = require('../src/repositories/github.repository');
const { app } = require('../src/index');

describe('DevPulse AI Module (RAG, LangGraph Agent, Approvals & Isolation)', () => {
  let userA;
  let cookiesA;
  let workspaceA;
  let projectA;
  let repoA;

  let userB;
  let cookiesB;

  const createdUserIds = [];

  const registerAndLogin = async (suffix) => {
    const email = `ai_test_${suffix}_${Date.now()}@example.com`;
    const password = 'Password123!';
    const res = await request(app)
      .post('/api/auth/register')
      .send({
        name: `AI Tester ${suffix}`,
        username: `aitest_${suffix}_${Date.now().toString().slice(-5)}`,
        email,
        password,
      });
    expect(res.status).toBe(201);
    createdUserIds.push(res.body.data.user.id);
    return {
      user: res.body.data.user,
      cookies: res.headers['set-cookie'],
    };
  };

  beforeAll(async () => {
    await initializeSchema();

    const regA = await registerAndLogin('a');
    userA = regA.user;
    cookiesA = regA.cookies;

    const regB = await registerAndLogin('b');
    userB = regB.user;
    cookiesB = regB.cookies;

    // Fetch User A's default workspace
    const wsRes = await request(app).get('/api/workspaces').set('Cookie', cookiesA);
    workspaceA = wsRes.body.data.workspaces[0];

    // Create a project in Workspace A
    const projRes = await request(app)
      .post('/api/projects')
      .set('Cookie', cookiesA)
      .send({ name: 'AI Core Repo Project', workspaceId: workspaceA.id });
    expect(projRes.status).toBe(201);
    projectA = projRes.body.data.project;

    // Connect a GitHub account & repository for User A (tokens encrypted at rest)
    const account = await githubRepo.upsertAccount(userA.id, {
      githubId: `${Date.now()}`,
      login: 'gaurang-test',
      name: 'Gaurang Test',
      accessToken: 'gho_test_secret_token_value',
      tokenScope: 'repo',
    });

    repoA = await githubRepo.upsertRepo(account.id, {
      githubId: Math.floor(Math.random() * 100000000),
      name: 'devpulse-sample',
      fullName: `gaurang-test/devpulse-sample-${Date.now()}`,
      description: 'Sample repo for AI testing',
      private: true,
      url: 'https://github.com/gaurang-test/devpulse-sample',
      defaultBranch: 'main',
    });

    await githubRepo.connectRepoToProject(repoA.id, projectA.id);
  });

  afterAll(async () => {
    for (const uid of createdUserIds) {
      await pool.execute('DELETE FROM workspaces WHERE owner_id = ?', [uid]);
      await pool.execute('DELETE FROM users WHERE id = ?', [uid]);
    }
    await pool.end();
    const redis = getRedisClient();
    if (redis && redis.status !== 'end') {
      await redis.quit().catch(() => {});
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('1. File Filtering & Chunking Security', () => {
    it('excludes .env, secret keys, lockfiles, and node_modules while keeping code/docs', () => {
      const tree = [
        { type: 'blob', path: '.env', sha: '1', size: 100 },
        { type: 'blob', path: '.env.production', sha: '2', size: 100 },
        { type: 'blob', path: 'config/private.pem', sha: '3', size: 200 },
        { type: 'blob', path: 'node_modules/express/index.js', sha: '4', size: 500 },
        { type: 'blob', path: 'package-lock.json', sha: '5', size: 90000 },
        { type: 'blob', path: 'README.md', sha: '6', size: 450 },
        { type: 'blob', path: 'src/middleware/auth.js', sha: '7', size: 1200 },
      ];

      const filtered = filterRepositoryTree(tree);
      const paths = filtered.map((f) => f.path);

      expect(paths).toEqual(['README.md', 'src/middleware/auth.js']);
      expect(isSensitivePath('.env.local')).toBe(true);
      expect(isSensitivePath('secrets.json')).toBe(true);
      expect(isSensitivePath('src/index.js')).toBe(false);
    });

    it('splits file content into line-preserving chunks with repository metadata', () => {
      const lines = Array.from({ length: 40 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');
      const chunks = chunkFileContent({
        content: lines,
        filePath: 'src/auth.js',
        language: 'javascript',
        repositoryId: 'repo-1',
        repositoryName: 'owner/repo',
        workspaceId: 'ws-1',
        branch: 'main',
        commitSha: 'abc123',
        maxChunkChars: 350,
        overlapLines: 2,
      });

      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks[0].metadata.startLine).toBe(1);
      expect(chunks[0].metadata.filePath).toBe('src/auth.js');
      expect(chunks[0].metadata.workspaceId).toBe('ws-1');
    });
  });

  describe('2. Embedding Validation, Indexing & Semantic RAG Retrieval', () => {
    it('validates embedding vectors and rejects mismatched dimensions', () => {
      expect(() => geminiClient.validateEmbeddingVector([])).toThrow();
      expect(() => geminiClient.validateEmbeddingVector([0.1, 'bad'])).toThrow();
      expect(() => geminiClient.validateEmbeddingVector([0.1, 0.2], 3)).toThrow(/mismatch/i);
      expect(geminiClient.validateEmbeddingVector([0.1, 0.2], 2)).toEqual([0.1, 0.2]);
    });

    it('indexes repository files, generates embeddings, stores in ChromaDB, and retrieves grounded chunks', async () => {
      jest.spyOn(githubIntegration, 'getRepositoryDetails').mockResolvedValue({
        full_name: repoA.fullName,
        default_branch: 'main',
      });
      jest.spyOn(githubIntegration, 'getRepositoryTree').mockResolvedValue({
        sha: 'tree-sha-1',
        tree: [
          { type: 'blob', path: '.env', sha: 'env-sha', size: 50 },
          { type: 'blob', path: 'src/auth.js', sha: 'auth-sha', size: 180 },
        ],
      });
      jest.spyOn(githubIntegration, 'getFileContent').mockResolvedValue({
        path: 'src/auth.js',
        sha: 'auth-sha',
        size: 180,
        htmlUrl: `${repoA.url}/blob/main/src/auth.js`,
        content: 'const verifyJwt = (token) => jwt.verify(token, secret);\nmodule.exports = { verifyJwt };',
      });

      jest.spyOn(geminiClient, 'embedBatch').mockResolvedValue({
        embeddings: [[0.11, 0.22, 0.33, 0.44]],
        dimension: 4,
      });
      jest.spyOn(chromaStore, 'deleteRepositoryVectors').mockResolvedValue();
      const upsertSpy = jest.spyOn(chromaStore, 'upsertChunks').mockResolvedValue({ inserted: 1 });

      const indexResult = await indexRepository({
        repositoryId: repoA.id,
        workspaceId: workspaceA.id,
        userId: userA.id,
      });

      expect(indexResult.status).toBe('READY');
      expect(indexResult.fileCount).toBe(1);
      expect(indexResult.chunkCount).toBe(1);
      expect(indexResult.embeddingDimension).toBe(4);
      expect(upsertSpy).toHaveBeenCalledTimes(1);

      // Retrieval test with workspace isolation
      jest.spyOn(geminiClient, 'embedText').mockResolvedValue([0.11, 0.22, 0.33, 0.44]);
      const querySpy = jest.spyOn(chromaStore, 'queryVectors').mockResolvedValue([
        {
          content: 'const verifyJwt = (token) => jwt.verify(token, secret);',
          score: 0.92,
          filePath: 'src/auth.js',
          language: 'javascript',
          startLine: 1,
          endLine: 2,
          branch: 'main',
        },
      ]);

      const retrieved = await retrieveRelevantChunks({
        query: 'Where is JWT validation implemented?',
        workspaceId: workspaceA.id,
        repositoryId: repoA.id,
      });

      expect(querySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: workspaceA.id,
          repositoryId: repoA.id,
          dimension: 4,
        })
      );
      expect(retrieved.chunks).toHaveLength(1);
      expect(retrieved.sources[0].filePath).toBe('src/auth.js');

      // Cross-workspace retrieval must throw isolation violation
      await expect(
        retrieveRelevantChunks({
          query: 'JWT',
          workspaceId: uuidv4(),
          repositoryId: repoA.id,
        })
      ).rejects.toThrow(/workspace/i);
    });
  });

  describe('3. Agent Tool Permissions & LangGraph Execution', () => {
    it('blocks reading sensitive files like .env via get_file_content tool', async () => {
      const outcome = await executeTool(
        'get_file_content',
        { filePath: '.env' },
        { userId: userA.id, workspaceId: workspaceA.id, repositoryId: repoA.id }
      );
      expect(outcome.success).toBe(false);
      expect(outcome.error).toMatch(/sensitive|blocked/i);
    });

    it('runs LangGraph agent with Gemini function calling to fetch commit history', async () => {
      jest.spyOn(chromaStore, 'queryVectors').mockResolvedValue([]);
      jest.spyOn(geminiClient, 'embedText').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
      jest.spyOn(githubIntegration, 'getRepositoryCommits').mockResolvedValue([
        {
          sha: '1234567890abcdef',
          commit: {
            message: 'fix: tighten JWT validation',
            author: { name: 'Gaurang', date: '2026-12-01T10:00:00Z' },
          },
          html_url: 'https://github.com/gaurang-test/devpulse-sample/commit/1234567',
        },
      ]);

      const genSpy = jest
        .spyOn(geminiClient, 'generateContent')
        .mockResolvedValueOnce({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ functionCall: { name: 'get_commit_history', args: { limit: 5 } } }],
              },
            },
          ],
          functionCalls: [{ name: 'get_commit_history', args: { limit: 5 } }],
          text: '',
        })
        .mockResolvedValueOnce({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'Latest commit: 1234567 — fix: tighten JWT validation by Gaurang.' }],
              },
            },
          ],
          functionCalls: [],
          text: 'Latest commit: 1234567 — fix: tighten JWT validation by Gaurang.',
        });

      const convRes = await request(app)
        .post('/api/ai/conversations')
        .set('Cookie', cookiesA)
        .send({ workspaceId: workspaceA.id, repositoryId: repoA.id });
      expect(convRes.status).toBe(201);
      const conversationId = convRes.body.data.conversation.id;

      const result = await runAgent({
        userMessage: 'Show me the latest 5 commits',
        history: [],
        repository: repoA,
        workspaceId: workspaceA.id,
        conversationId,
        userId: userA.id,
      });

      expect(genSpy).toHaveBeenCalledTimes(2);
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0].toolName).toBe('get_commit_history');
      expect(result.toolCalls[0].success).toBe(true);
      expect(result.answer).toContain('1234567');
    });
  });

  describe('4. Human Approval Workflow & Workspace Isolation via HTTP API', () => {
    it('creates a pending approval via AI agent without calling GitHub until explicitly approved', async () => {
      const createIssueSpy = jest.spyOn(githubIntegration, 'createGitHubIssue').mockResolvedValue({
        number: 42,
        title: 'Fix missing rate limit on auth',
        state: 'open',
        html_url: 'https://github.com/gaurang-test/devpulse-sample/issues/42',
      });

      jest.spyOn(chromaStore, 'queryVectors').mockResolvedValue([]);
      jest.spyOn(geminiClient, 'embedText').mockResolvedValue([0.1, 0.2, 0.3, 0.4]);

      jest
        .spyOn(geminiClient, 'generateContent')
        .mockResolvedValueOnce({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    functionCall: {
                      name: 'create_github_issue',
                      args: {
                        title: 'Fix missing rate limit on auth',
                        description: 'Observed potential rate limit gap on auth route.',
                        labels: ['security'],
                      },
                    },
                  },
                ],
              },
            },
          ],
          functionCalls: [
            {
              name: 'create_github_issue',
              args: {
                title: 'Fix missing rate limit on auth',
                description: 'Observed potential rate limit gap on auth route.',
                labels: ['security'],
              },
            },
          ],
          text: '',
        })
        .mockResolvedValueOnce({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: 'I prepared a GitHub issue proposal for your approval.' }],
              },
            },
          ],
          functionCalls: [],
          text: 'I prepared a GitHub issue proposal for your approval.',
        });

      const convRes = await request(app)
        .post('/api/ai/conversations')
        .set('Cookie', cookiesA)
        .send({ workspaceId: workspaceA.id, repositoryId: repoA.id });
      const conversationId = convRes.body.data.conversation.id;

      const chatRes = await request(app)
        .post(`/api/ai/conversations/${conversationId}/messages`)
        .set('Cookie', cookiesA)
        .send({
          workspaceId: workspaceA.id,
          message: 'Create a GitHub issue for this security problem',
        });

      expect(chatRes.status).toBe(200);
      expect(chatRes.body.data.approvals).toHaveLength(1);
      const approval = chatRes.body.data.approvals[0];
      expect(approval.status).toBe('PENDING');
      // Critical: GitHub write API MUST NOT be called before user approval
      expect(createIssueSpy).not.toHaveBeenCalled();

      // Unauthorized user B cannot approve User A's workspace proposal
      const unauthApprove = await request(app)
        .post(`/api/ai/approvals/${approval.id}/approve`)
        .set('Cookie', cookiesB)
        .send({ workspaceId: workspaceA.id });
      expect(unauthApprove.status).toBe(403);
      expect(createIssueSpy).not.toHaveBeenCalled();

      // User A explicitly approves
      const approveRes = await request(app)
        .post(`/api/ai/approvals/${approval.id}/approve`)
        .set('Cookie', cookiesA)
        .send({ workspaceId: workspaceA.id });

      expect(approveRes.status).toBe(200);
      expect(approveRes.body.data.approval.status).toBe('EXECUTED');
      expect(approveRes.body.data.approval.result.issueNumber).toBe(42);
      expect(createIssueSpy).toHaveBeenCalledTimes(1);
    });

    it('rejects unauthorized access to another workspace conversation and repository index', async () => {
      const convRes = await request(app)
        .post('/api/ai/conversations')
        .set('Cookie', cookiesA)
        .send({ workspaceId: workspaceA.id, repositoryId: repoA.id });
      const conversationId = convRes.body.data.conversation.id;

      const unauthConv = await request(app)
        .get(`/api/ai/conversations/${conversationId}`)
        .query({ workspaceId: workspaceA.id })
        .set('Cookie', cookiesB);
      expect(unauthConv.status).toBe(403);

      const unauthIndex = await request(app)
        .get(`/api/ai/repositories/${repoA.id}/index`)
        .query({ workspaceId: workspaceA.id })
        .set('Cookie', cookiesB);
      expect(unauthIndex.status).toBe(403);
    });
  });
});
