const { pool } = require('../config/database');
const { v4: uuidv4 } = require('uuid');

const parseJson = (val, fallback = null) => {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return val;
};

// ── Conversations ─────────────────────────────────────────

const mapConversation = (r) => {
  if (!r) return null;
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    projectId: r.project_id,
    repositoryId: r.repository_id,
    userId: r.user_id,
    title: r.title,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    repository: r.repo_full_name
      ? { id: r.repository_id, name: r.repo_name, fullName: r.repo_full_name, url: r.repo_url, defaultBranch: r.repo_default_branch }
      : null,
  };
};

const createConversation = async ({ workspaceId, projectId = null, repositoryId = null, userId, title = 'New AI Conversation' }) => {
  const id = uuidv4();
  await pool.execute(
    `INSERT INTO ai_conversations (id, workspace_id, project_id, repository_id, user_id, title)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, workspaceId, projectId, repositoryId, userId, title.slice(0, 255)]
  );
  return findConversationById(id);
};

const findConversationById = async (id) => {
  const [rows] = await pool.execute(
    `SELECT c.*, gr.name as repo_name, gr.full_name as repo_full_name, gr.url as repo_url, gr.default_branch as repo_default_branch
     FROM ai_conversations c
     LEFT JOIN github_repositories gr ON c.repository_id = gr.id
     WHERE c.id = ?`,
    [id]
  );
  return mapConversation(rows[0]);
};

const findConversationsByWorkspace = async (workspaceId, userId) => {
  const [rows] = await pool.execute(
    `SELECT c.*, gr.name as repo_name, gr.full_name as repo_full_name, gr.url as repo_url, gr.default_branch as repo_default_branch
     FROM ai_conversations c
     LEFT JOIN github_repositories gr ON c.repository_id = gr.id
     WHERE c.workspace_id = ? AND c.user_id = ?
     ORDER BY c.updated_at DESC
     LIMIT 50`,
    [workspaceId, userId]
  );
  return rows.map(mapConversation);
};

const updateConversation = async (id, { title, repositoryId }) => {
  const updates = [];
  const values = [];
  if (title !== undefined) {
    updates.push('title = ?');
    values.push(title.slice(0, 255));
  }
  if (repositoryId !== undefined) {
    updates.push('repository_id = ?');
    values.push(repositoryId);
  }
  if (updates.length > 0) {
    values.push(id);
    await pool.execute(`UPDATE ai_conversations SET ${updates.join(', ')} WHERE id = ?`, values);
  }
  return findConversationById(id);
};

const deleteConversation = async (id) => {
  await pool.execute('DELETE FROM ai_conversations WHERE id = ?', [id]);
  return { success: true };
};

// ── Messages ──────────────────────────────────────────────

const mapMessage = (r) => {
  if (!r) return null;
  return {
    id: r.id,
    conversationId: r.conversation_id,
    role: r.role,
    content: r.content,
    sources: parseJson(r.sources, []),
    toolCalls: parseJson(r.tool_calls, []),
    metadata: parseJson(r.metadata, {}),
    createdAt: r.created_at,
  };
};

const createMessage = async ({ conversationId, role, content, sources = null, toolCalls = null, metadata = null }) => {
  const id = uuidv4();
  await pool.execute(
    `INSERT INTO ai_messages (id, conversation_id, role, content, sources, tool_calls, metadata)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      conversationId,
      role,
      content,
      sources ? JSON.stringify(sources) : null,
      toolCalls ? JSON.stringify(toolCalls) : null,
      metadata ? JSON.stringify(metadata) : null,
    ]
  );
  await pool.execute('UPDATE ai_conversations SET updated_at = NOW() WHERE id = ?', [conversationId]);
  const [rows] = await pool.execute('SELECT * FROM ai_messages WHERE id = ?', [id]);
  return mapMessage(rows[0]);
};

const findMessagesByConversation = async (conversationId, limit = 100) => {
  const [rows] = await pool.execute(
    `SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT ${parseInt(limit, 10)}`,
    [conversationId]
  );
  return rows.map(mapMessage);
};

// ── Repository Indexes & Files ────────────────────────────

const mapIndex = (r) => {
  if (!r) return null;
  return {
    id: r.id,
    repositoryId: r.repository_id,
    workspaceId: r.workspace_id,
    branch: r.branch,
    commitSha: r.commit_sha,
    status: r.status,
    embeddingModel: r.embedding_model,
    embeddingDimension: r.embedding_dimension,
    fileCount: r.file_count,
    chunkCount: r.chunk_count,
    errorMessage: r.error_message,
    lastIndexedAt: r.last_indexed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
};

const findIndexByRepository = async (repositoryId) => {
  const [rows] = await pool.execute('SELECT * FROM repository_indexes WHERE repository_id = ?', [repositoryId]);
  return mapIndex(rows[0]);
};

const upsertRepositoryIndex = async (data) => {
  const existing = await findIndexByRepository(data.repositoryId);
  if (existing) {
    await pool.execute(
      `UPDATE repository_indexes
       SET workspace_id = ?, branch = ?, commit_sha = ?, status = ?,
           embedding_model = ?, embedding_dimension = ?, file_count = ?, chunk_count = ?,
           error_message = ?, last_indexed_at = ?
       WHERE repository_id = ?`,
      [
        data.workspaceId,
        data.branch || existing.branch,
        data.commitSha !== undefined ? data.commitSha : existing.commitSha,
        data.status,
        data.embeddingModel !== undefined ? data.embeddingModel : existing.embeddingModel,
        data.embeddingDimension !== undefined ? data.embeddingDimension : existing.embeddingDimension,
        data.fileCount !== undefined ? data.fileCount : existing.fileCount,
        data.chunkCount !== undefined ? data.chunkCount : existing.chunkCount,
        data.errorMessage !== undefined ? data.errorMessage : null,
        data.lastIndexedAt !== undefined ? data.lastIndexedAt : existing.lastIndexedAt,
        data.repositoryId,
      ]
    );
    return findIndexByRepository(data.repositoryId);
  }

  const id = uuidv4();
  await pool.execute(
    `INSERT INTO repository_indexes (
       id, repository_id, workspace_id, branch, commit_sha, status,
       embedding_model, embedding_dimension, file_count, chunk_count, error_message, last_indexed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      data.repositoryId,
      data.workspaceId,
      data.branch || 'main',
      data.commitSha || null,
      data.status || 'PENDING',
      data.embeddingModel || null,
      data.embeddingDimension || null,
      data.fileCount || 0,
      data.chunkCount || 0,
      data.errorMessage || null,
      data.lastIndexedAt || null,
    ]
  );
  return findIndexByRepository(data.repositoryId);
};

const replaceRepositoryFiles = async (repositoryId, workspaceId, files = []) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute('DELETE FROM repository_files WHERE repository_id = ?', [repositoryId]);
    for (const f of files) {
      await conn.execute(
        `INSERT INTO repository_files (id, repository_id, workspace_id, file_path, language, sha, size_bytes, chunk_count, last_indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [uuidv4(), repositoryId, workspaceId, f.path, f.language || null, f.sha || null, f.size || 0, f.chunkCount || 0]
      );
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
};

const findFilesByRepository = async (repositoryId) => {
  const [rows] = await pool.execute(
    'SELECT * FROM repository_files WHERE repository_id = ? ORDER BY file_path ASC',
    [repositoryId]
  );
  return rows.map((r) => ({
    id: r.id,
    repositoryId: r.repository_id,
    filePath: r.file_path,
    language: r.language,
    sha: r.sha,
    sizeBytes: r.size_bytes,
    chunkCount: r.chunk_count,
    lastIndexedAt: r.last_indexed_at,
  }));
};

// ── AI Tasks & Tool Executions ────────────────────────────

const createTask = async ({ conversationId, workspaceId, repositoryId = null, userId, intent = null }) => {
  const id = uuidv4();
  await pool.execute(
    `INSERT INTO ai_tasks (id, conversation_id, workspace_id, repository_id, user_id, intent, status)
     VALUES (?, ?, ?, ?, ?, ?, 'RUNNING')`,
    [id, conversationId, workspaceId, repositoryId, userId, intent]
  );
  return { id, conversationId, workspaceId, repositoryId, userId, intent, status: 'RUNNING' };
};

const updateTask = async (id, { status, stepsCount, errorMessage, intent, completedAt }) => {
  const updates = [];
  const values = [];
  if (status !== undefined) {
    updates.push('status = ?');
    values.push(status);
  }
  if (stepsCount !== undefined) {
    updates.push('steps_count = ?');
    values.push(stepsCount);
  }
  if (errorMessage !== undefined) {
    updates.push('error_message = ?');
    values.push(errorMessage);
  }
  if (intent !== undefined) {
    updates.push('intent = ?');
    values.push(intent);
  }
  if (completedAt !== undefined) {
    updates.push('completed_at = ?');
    values.push(completedAt);
  }
  if (updates.length > 0) {
    values.push(id);
    await pool.execute(`UPDATE ai_tasks SET ${updates.join(', ')} WHERE id = ?`, values);
  }
};

const createToolExecution = async ({ taskId, toolName, argumentsData, resultData, success, errorMessage = null, durationMs = 0 }) => {
  const id = uuidv4();
  await pool.execute(
    `INSERT INTO ai_tool_executions (id, task_id, tool_name, arguments, result, success, error_message, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      taskId,
      toolName,
      argumentsData ? JSON.stringify(argumentsData) : null,
      resultData ? JSON.stringify(resultData) : null,
      success ? 1 : 0,
      errorMessage,
      durationMs,
    ]
  );
  return { id, taskId, toolName, success, durationMs };
};

// ── Human Approvals ───────────────────────────────────────

const mapApproval = (r) => {
  if (!r) return null;
  return {
    id: r.id,
    taskId: r.task_id,
    conversationId: r.conversation_id,
    workspaceId: r.workspace_id,
    repositoryId: r.repository_id,
    userId: r.user_id,
    actionType: r.action_type,
    title: r.title,
    description: r.description,
    targetRepo: r.target_repo,
    payload: parseJson(r.payload, {}),
    status: r.status,
    result: parseJson(r.result, null),
    decidedById: r.decided_by_id,
    decidedAt: r.decided_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
};

const createApproval = async ({
  taskId = null,
  conversationId,
  workspaceId,
  repositoryId,
  userId,
  actionType = 'CREATE_GITHUB_ISSUE',
  title,
  description,
  targetRepo,
  payload = {},
}) => {
  const id = uuidv4();
  await pool.execute(
    `INSERT INTO ai_approvals (
       id, task_id, conversation_id, workspace_id, repository_id, user_id,
       action_type, title, description, target_repo, payload, status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
    [
      id,
      taskId,
      conversationId,
      workspaceId,
      repositoryId,
      userId,
      actionType,
      title.slice(0, 512),
      description,
      targetRepo,
      JSON.stringify(payload),
    ]
  );
  return findApprovalById(id);
};

const findApprovalById = async (id) => {
  const [rows] = await pool.execute('SELECT * FROM ai_approvals WHERE id = ?', [id]);
  return mapApproval(rows[0]);
};

const findApprovalsByConversation = async (conversationId) => {
  const [rows] = await pool.execute(
    'SELECT * FROM ai_approvals WHERE conversation_id = ? ORDER BY created_at DESC',
    [conversationId]
  );
  return rows.map(mapApproval);
};

const updateApprovalStatus = async (id, { status, result = null, decidedById = null }) => {
  await pool.execute(
    `UPDATE ai_approvals
     SET status = ?, result = ?, decided_by_id = ?, decided_at = NOW()
     WHERE id = ?`,
    [status, result ? JSON.stringify(result) : null, decidedById, id]
  );
  return findApprovalById(id);
};

module.exports = {
  createConversation,
  findConversationById,
  findConversationsByWorkspace,
  updateConversation,
  deleteConversation,
  createMessage,
  findMessagesByConversation,
  findIndexByRepository,
  upsertRepositoryIndex,
  replaceRepositoryFiles,
  findFilesByRepository,
  createTask,
  updateTask,
  createToolExecution,
  createApproval,
  findApprovalById,
  findApprovalsByConversation,
  updateApprovalStatus,
};
