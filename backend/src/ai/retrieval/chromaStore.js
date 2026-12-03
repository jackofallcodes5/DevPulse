const { ChromaClient } = require('chromadb');
const config = require('../../config/env');
const logger = require('../../utils/logger');

let clientInstance = null;
let clientUrl = null;

const parseChromaUrl = (rawUrl) => {
  try {
    const parsed = new URL(rawUrl || 'http://localhost:8000');
    return {
      ssl: parsed.protocol === 'https:',
      host: parsed.hostname || 'localhost',
      port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 8000),
    };
  } catch {
    return { ssl: false, host: 'localhost', port: 8000 };
  }
};

const getClient = () => {
  const url = config.ai.chromaUrl;
  if (!clientInstance || clientUrl !== url) {
    clientInstance = new ChromaClient(parseChromaUrl(url));
    clientUrl = url;
  }
  return clientInstance;
};

const getCollectionName = (dimension = null) => {
  const base = config.ai.chromaCollection || 'devpulse_repositories';
  return dimension ? `${base}_d${dimension}` : base;
};

const wrapChromaError = (err) => {
  if (err?.errorCode) return err;
  const wrapped = new Error(`ChromaDB vector store unavailable: ${err?.message || 'Connection failed'}`);
  wrapped.statusCode = 503;
  wrapped.errorCode = 'VECTOR_DB_UNAVAILABLE';
  return wrapped;
};

const checkHealth = async () => {
  try {
    const client = getClient();
    await client.heartbeat();
    return { ok: true, url: config.ai.chromaUrl };
  } catch (err) {
    return { ok: false, url: config.ai.chromaUrl, error: err.message };
  }
};

const getOrCreateCollection = async (dimension = null) => {
  try {
    const client = getClient();
    const name = getCollectionName(dimension);
    return await client.getOrCreateCollection({
      name,
      embeddingFunction: null,
      metadata: {
        'hnsw:space': 'cosine',
        ...(dimension ? { dimension: Number(dimension) } : {}),
      },
    });
  } catch (err) {
    logger.error('Failed to get/create ChromaDB collection', { error: err.message, dimension });
    throw wrapChromaError(err);
  }
};

const upsertChunks = async ({ chunks, embeddings, dimension }) => {
  if (!chunks || chunks.length === 0) return { inserted: 0 };
  const collection = await getOrCreateCollection(dimension);

  const batchSize = 50;
  for (let i = 0; i < chunks.length; i += batchSize) {
    const chunkSlice = chunks.slice(i, i + batchSize);
    const embeddingSlice = embeddings.slice(i, i + batchSize);

    await collection.upsert({
      ids: chunkSlice.map((c) => c.id),
      embeddings: embeddingSlice,
      documents: chunkSlice.map((c) => c.content),
      metadatas: chunkSlice.map((c) => c.metadata),
    });
  }

  return { inserted: chunks.length };
};

const deleteRepositoryVectors = async ({ repositoryId, workspaceId, dimension = null }) => {
  try {
    const client = getClient();
    const collections = await client.listCollections();
    const basePrefix = config.ai.chromaCollection || 'devpulse_repositories';

    const targetNames = dimension
      ? [getCollectionName(dimension)]
      : collections
          .map((c) => (typeof c === 'string' ? c : c.name))
          .filter((name) => name === basePrefix || name.startsWith(`${basePrefix}_d`));

    for (const name of targetNames) {
      try {
        const col = await client.getCollection({ name, embeddingFunction: null });
        await col.delete({
          where: {
            $and: [
              { repositoryId: { $eq: repositoryId } },
              { workspaceId: { $eq: workspaceId } },
            ],
          },
        });
      } catch (innerErr) {
        logger.debug('Skipping collection vector delete', { name, error: innerErr.message });
      }
    }
  } catch (err) {
    logger.warn('Failed to delete repository vectors from ChromaDB', {
      error: err.message,
      repositoryId,
    });
  }
};

const queryVectors = async ({
  queryEmbedding,
  workspaceId,
  repositoryId,
  topK = 6,
  dimension = null,
  language = null,
}) => {
  if (!workspaceId || !repositoryId) {
    throw new Error('workspaceId and repositoryId are required for isolated vector retrieval');
  }

  const detectedDim = dimension || queryEmbedding.length;
  const collection = await getOrCreateCollection(detectedDim);

  const andClauses = [
    { workspaceId: { $eq: workspaceId } },
    { repositoryId: { $eq: repositoryId } },
  ];
  if (language) {
    andClauses.push({ language: { $eq: language } });
  }

  try {
    const results = await collection.query({
      queryEmbeddings: [queryEmbedding],
      nResults: topK,
      where: { $and: andClauses },
      include: ['documents', 'metadatas', 'distances'],
    });

    const docs = results?.documents?.[0] || [];
    const metas = results?.metadatas?.[0] || [];
    const distances = results?.distances?.[0] || [];

    return docs.map((doc, idx) => {
      const distance = typeof distances[idx] === 'number' ? distances[idx] : 1;
      // Chroma cosine distance is in [0, 2]; convert to similarity score in [-1, 1]
      const score = 1 - distance;
      const meta = metas[idx] || {};
      return {
        content: doc,
        score,
        filePath: meta.filePath,
        language: meta.language,
        startLine: meta.startLine,
        endLine: meta.endLine,
        chunkIndex: meta.chunkIndex,
        branch: meta.branch,
        commitSha: meta.commitSha,
        repositoryId: meta.repositoryId,
        workspaceId: meta.workspaceId,
      };
    });
  } catch (err) {
    logger.error('ChromaDB queryVectors failed', { error: err.message, repositoryId, workspaceId });
    throw wrapChromaError(err);
  }
};

module.exports = {
  parseChromaUrl,
  getCollectionName,
  checkHealth,
  getOrCreateCollection,
  upsertChunks,
  deleteRepositoryVectors,
  queryVectors,
};
