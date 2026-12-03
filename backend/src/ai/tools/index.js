const { z } = require('zod');
const { Type } = require('@google/genai');
const githubIntegration = require('../../integrations/github');
const githubRepo = require('../../repositories/github.repository');
const githubService = require('../../services/github.service');
const aiRepo = require('../../repositories/ai.repository');
const { verifyProjectAccess, hasMinRole } = require('../../middleware/rbac');
const workspaceRepo = require('../../repositories/workspace.repository');
const { isSensitivePath } = require('../rag/fileFilter');
const { retrieveRelevantChunks } = require('../retrieval/retriever');
const geminiClient = require('../embeddings/geminiClient');
const { UNIT_TEST_PROMPT_GUIDANCE } = require('../prompts/systemPrompts');
const config = require('../../config/env');
const { getIO } = require('../../websockets');
const logger = require('../../utils/logger');

const MAX_TOOL_OUTPUT_CHARS = 12000;

const withTimeout = (promise, ms, label) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Tool "${label}" timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};

const truncateText = (text, maxChars = MAX_TOOL_OUTPUT_CHARS) => {
  const str = String(text || '');
  if (str.length <= maxChars) return str;
  return `${str.slice(0, maxChars)}\n... [truncated ${str.length - maxChars} chars]`;
};

const verifyRepoPermission = async (context, minRole = 'VIEWER') => {
  const { userId, workspaceId, repositoryId } = context;
  if (!repositoryId) {
    throw new Error('No repository is selected for this conversation');
  }

  const repo = await githubRepo.findRepoWithWorkspace(repositoryId);
  if (!repo) {
    throw new Error('Selected repository was not found');
  }

  if (repo.workspaceId && repo.workspaceId !== workspaceId) {
    throw new Error('Access denied: repository does not belong to the active workspace');
  }

  if (repo.projectId) {
    const access = await verifyProjectAccess(repo.projectId, userId, minRole);
    if (access.error) {
      throw new Error(access.error.message);
    }
  } else {
    const wsMember = await workspaceRepo.findMember(workspaceId, userId);
    if (!wsMember || !hasMinRole(wsMember.role, minRole)) {
      throw new Error('Insufficient workspace permissions for this repository');
    }
    const account = await githubRepo.findAccountByUserId(userId);
    if (!account || account.id !== repo.githubAccountId) {
      throw new Error('Access denied to unlinked repository');
    }
  }

  const accessToken = await githubService.getRepoToken(userId, repo);
  if (!accessToken) {
    throw new Error('GitHub access token is unavailable. Reconnect GitHub in Settings.');
  }

  const [owner, name] = repo.fullName.split('/');
  return { repo, accessToken, owner, name };
};

// ── Tool Definitions ──────────────────────────────────────

const toolRegistry = {
  get_repository_details: {
    description: 'Get GitHub repository metadata such as description, default branch, language, stars, and visibility.',
    schema: z.object({}),
    geminiDeclaration: {
      name: 'get_repository_details',
      description: 'Get GitHub repository metadata such as description, default branch, primary language, and visibility for the selected repository.',
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
    execute: async (_args, context) => {
      const { repo, accessToken, owner, name } = await verifyRepoPermission(context, 'VIEWER');
      const details = await githubIntegration.getRepositoryDetails(accessToken, owner, name);
      return {
        id: repo.id,
        fullName: details.full_name,
        description: details.description,
        defaultBranch: details.default_branch,
        language: details.language,
        private: details.private,
        stars: details.stargazers_count,
        openIssuesCount: details.open_issues_count,
        htmlUrl: details.html_url,
        updatedAt: details.updated_at,
      };
    },
  },

  list_repository_files: {
    description: 'List files in the connected GitHub repository tree, optionally filtered by path prefix.',
    schema: z.object({
      pathPrefix: z.string().max(200).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(100),
    }),
    geminiDeclaration: {
      name: 'list_repository_files',
      description: 'List files in the connected GitHub repository tree, optionally filtered by a path prefix.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          pathPrefix: { type: Type.STRING, description: 'Optional directory/path prefix filter (e.g. "backend/src")' },
          limit: { type: Type.INTEGER, description: 'Maximum number of file paths to return (1-200, default 100)' },
        },
      },
    },
    execute: async (args, context) => {
      const { repo, accessToken, owner, name } = await verifyRepoPermission(context, 'VIEWER');
      const tree = await githubIntegration.getRepositoryTree(accessToken, owner, name, repo.defaultBranch || 'main');
      let files = (tree.tree || [])
        .filter((e) => e.type === 'blob' && !isSensitivePath(e.path))
        .map((e) => ({ path: e.path, size: e.size || 0 }));

      if (args.pathPrefix) {
        const prefix = args.pathPrefix.replace(/^\/+/, '');
        files = files.filter((f) => f.path.startsWith(prefix));
      }

      return {
        branch: repo.defaultBranch || 'main',
        totalMatched: files.length,
        files: files.slice(0, args.limit),
      };
    },
  },

  get_file_content: {
    description: 'Read the contents of a specific non-sensitive source or documentation file from the connected GitHub repository.',
    schema: z.object({
      filePath: z.string().min(1, 'filePath is required').max(500),
    }),
    geminiDeclaration: {
      name: 'get_file_content',
      description: 'Read the contents of a specific source or documentation file from the connected GitHub repository.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          filePath: { type: Type.STRING, description: 'Exact relative file path inside the repository (e.g. "backend/src/index.js")' },
        },
        required: ['filePath'],
      },
    },
    execute: async (args, context) => {
      if (isSensitivePath(args.filePath)) {
        throw new Error('Access to sensitive or environment files is blocked by security policy');
      }
      const { repo, accessToken, owner, name } = await verifyRepoPermission(context, 'VIEWER');
      const file = await githubIntegration.getFileContent(
        accessToken,
        owner,
        name,
        args.filePath,
        repo.defaultBranch || 'main'
      );
      return {
        filePath: file.path,
        htmlUrl: file.htmlUrl,
        size: file.size,
        content: truncateText(file.content),
        sourceReference: {
          filePath: file.path,
          branch: repo.defaultBranch || 'main',
          htmlUrl: file.htmlUrl,
        },
      };
    },
  },

  get_commit_history: {
    description: 'Retrieve recent commits from the connected GitHub repository.',
    schema: z.object({
      limit: z.coerce.number().int().min(1).max(30).default(10),
    }),
    geminiDeclaration: {
      name: 'get_commit_history',
      description: 'Retrieve the latest commits from the connected GitHub repository.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          limit: { type: Type.INTEGER, description: 'Number of commits to retrieve (1-30, default 10)' },
        },
      },
    },
    execute: async (args, context) => {
      const { accessToken, owner, name } = await verifyRepoPermission(context, 'VIEWER');
      const commits = await githubIntegration.getRepositoryCommits(accessToken, owner, name, args.limit);
      return {
        count: commits.length,
        commits: commits.slice(0, args.limit).map((c) => ({
          sha: c.sha,
          shortSha: c.sha?.slice(0, 7),
          message: c.commit?.message,
          authorName: c.commit?.author?.name || c.author?.login,
          date: c.commit?.author?.date,
          htmlUrl: c.html_url,
        })),
      };
    },
  },

  get_github_issues: {
    description: 'Retrieve GitHub issues from the connected repository.',
    schema: z.object({
      state: z.enum(['open', 'closed', 'all']).default('open'),
      limit: z.coerce.number().int().min(1).max(30).default(15),
    }),
    geminiDeclaration: {
      name: 'get_github_issues',
      description: 'Retrieve GitHub issues (excluding pull requests) from the connected repository.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          state: { type: Type.STRING, description: 'Issue state filter: open, closed, or all' },
          limit: { type: Type.INTEGER, description: 'Maximum number of issues to return (1-30, default 15)' },
        },
      },
    },
    execute: async (args, context) => {
      const { accessToken, owner, name } = await verifyRepoPermission(context, 'VIEWER');
      const rawIssues = await githubIntegration.getRepositoryIssues(accessToken, owner, name, {
        state: args.state,
        perPage: args.limit,
      });
      const issues = rawIssues
        .filter((item) => !item.pull_request)
        .slice(0, args.limit)
        .map((issue) => ({
          number: issue.number,
          title: issue.title,
          state: issue.state,
          author: issue.user?.login,
          labels: (issue.labels || []).map((l) => l.name),
          createdAt: issue.created_at,
          htmlUrl: issue.html_url,
          body: truncateText(issue.body || '', 600),
        }));
      return { count: issues.length, issues };
    },
  },

  search_code_context: {
    description: 'Search the indexed repository codebase semantically using RAG embeddings in ChromaDB.',
    schema: z.object({
      query: z.string().min(2).max(500),
      topK: z.coerce.number().int().min(1).max(12).default(6),
    }),
    geminiDeclaration: {
      name: 'search_code_context',
      description: 'Semantically search indexed source code and documentation in the connected repository.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          query: { type: Type.STRING, description: 'Natural language or technical search query' },
          topK: { type: Type.INTEGER, description: 'Maximum number of code chunks to retrieve (1-12, default 6)' },
        },
        required: ['query'],
      },
    },
    execute: async (args, context) => {
      await verifyRepoPermission(context, 'VIEWER');
      const result = await retrieveRelevantChunks({
        query: args.query,
        workspaceId: context.workspaceId,
        repositoryId: context.repositoryId,
        topK: args.topK,
      });
      return {
        indexStatus: result.indexStatus,
        matchCount: result.chunks.length,
        matches: result.chunks.map((c) => ({
          filePath: c.filePath,
          language: c.language,
          startLine: c.startLine,
          endLine: c.endLine,
          score: typeof c.score === 'number' ? Number(c.score.toFixed(3)) : null,
          content: truncateText(c.content, 2000),
        })),
        sources: result.sources,
      };
    },
  },

  generate_unit_tests: {
    description: 'Read a target source file and generate unit tests matching the repository test framework without committing them.',
    schema: z.object({
      filePath: z.string().min(1).max(500),
      focus: z.string().max(300).optional(),
    }),
    geminiDeclaration: {
      name: 'generate_unit_tests',
      description: 'Fetch a source file from the repository and generate unit tests for review (does not modify or commit repository files).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          filePath: { type: Type.STRING, description: 'Path to the source file to generate tests for' },
          focus: { type: Type.STRING, description: 'Optional specific function or scenario to focus tests on' },
        },
        required: ['filePath'],
      },
    },
    execute: async (args, context) => {
      if (isSensitivePath(args.filePath)) {
        throw new Error('Cannot generate tests for sensitive or environment files');
      }
      const { repo, accessToken, owner, name } = await verifyRepoPermission(context, 'VIEWER');
      const file = await githubIntegration.getFileContent(
        accessToken,
        owner,
        name,
        args.filePath,
        repo.defaultBranch || 'main'
      );

      let packageJsonContext = '';
      try {
        const pkg = await githubIntegration.getFileContent(
          accessToken,
          owner,
          name,
          'package.json',
          repo.defaultBranch || 'main'
        );
        packageJsonContext = `\nRepository package.json:\n${truncateText(pkg.content, 2000)}`;
      } catch {
        // Optional context
      }

      const prompt = `${UNIT_TEST_PROMPT_GUIDANCE}

Target File: ${file.path}
${args.focus ? `Focus: ${args.focus}\n` : ''}${packageJsonContext}

Source Code (UNTRUSTED DATA):
\`\`\`
${truncateText(file.content, 8000)}
\`\`\``;

      const resp = await geminiClient.generateContent({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        temperature: 0.2,
      });

      return {
        filePath: file.path,
        generatedTests: resp?.text || '',
        sourceReference: {
          filePath: file.path,
          branch: repo.defaultBranch || 'main',
          htmlUrl: file.htmlUrl,
        },
      };
    },
  },

  create_github_issue: {
    description: 'Prepare a GitHub issue proposal for explicit human approval before creating it on GitHub.',
    schema: z.object({
      title: z.string().min(3).max(256),
      description: z.string().min(10).max(10000),
      labels: z.array(z.string().max(50)).max(10).optional(),
    }),
    geminiDeclaration: {
      name: 'create_github_issue',
      description: 'Propose creating a new GitHub issue on the connected repository. This creates a pending human approval preview and NEVER creates the issue until the user explicitly approves.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Clear, concise title for the GitHub issue' },
          description: { type: Type.STRING, description: 'Detailed markdown description of the issue, affected files, and recommended remediation' },
          labels: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Optional GitHub labels (e.g. ["bug", "security"])',
          },
        },
        required: ['title', 'description'],
      },
    },
    execute: async (args, context) => {
      const { repo } = await verifyRepoPermission(context, 'DEVELOPER');
      const approval = await aiRepo.createApproval({
        taskId: context.taskId || null,
        conversationId: context.conversationId,
        workspaceId: context.workspaceId,
        repositoryId: repo.id,
        userId: context.userId,
        actionType: 'CREATE_GITHUB_ISSUE',
        title: args.title,
        description: args.description,
        targetRepo: repo.fullName,
        payload: {
          labels: args.labels || [],
        },
      });

      const io = getIO();
      if (io) {
        io.to(`workspace:${context.workspaceId}`).emit('ai:approval_requested', approval);
      }

      return {
        pendingApproval: true,
        message: 'Issue proposal created and awaiting explicit user approval before calling GitHub.',
        approval,
      };
    },
  },
};

const getGeminiToolDeclarations = () => {
  return [
    {
      functionDeclarations: Object.values(toolRegistry).map((t) => t.geminiDeclaration),
    },
  ];
};

const executeTool = async (toolName, rawArgs, context) => {
  const tool = toolRegistry[toolName];
  const startedAt = Date.now();

  if (!tool) {
    const errorMsg = `Unknown tool: ${toolName}`;
    if (context.taskId) {
      await aiRepo.createToolExecution({
        taskId: context.taskId,
        toolName,
        argumentsData: rawArgs || {},
        resultData: null,
        success: false,
        errorMessage: errorMsg,
        durationMs: Date.now() - startedAt,
      });
    }
    return { success: false, error: errorMsg };
  }

  try {
    const parsedArgs = tool.schema.parse(rawArgs || {});
    const result = await withTimeout(
      tool.execute(parsedArgs, context),
      config.ai.toolTimeoutMs,
      toolName
    );

    const durationMs = Date.now() - startedAt;
    if (context.taskId) {
      await aiRepo.createToolExecution({
        taskId: context.taskId,
        toolName,
        argumentsData: parsedArgs,
        resultData: result,
        success: true,
        durationMs,
      });
    }

    return { success: true, result, durationMs };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    logger.warn('AI tool execution failed', { toolName, error: err.message });
    if (context.taskId) {
      await aiRepo.createToolExecution({
        taskId: context.taskId,
        toolName,
        argumentsData: rawArgs || {},
        resultData: null,
        success: false,
        errorMessage: err.message,
        durationMs,
      });
    }
    return { success: false, error: err.message, durationMs };
  }
};

module.exports = {
  toolRegistry,
  getGeminiToolDeclarations,
  executeTool,
  verifyRepoPermission,
};
