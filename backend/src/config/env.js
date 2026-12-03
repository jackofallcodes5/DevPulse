require('dotenv').config();

const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT, 10) || 5000,

  database: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT, 10) || 3306,
    user: process.env.DB_USER || 'devpulse',
    password: process.env.DB_PASSWORD || 'devpulse_pass',
    database: process.env.DB_NAME || 'devpulse',
    url: process.env.DATABASE_URL,
  },

  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
  },

  jwt: {
    secret: process.env.JWT_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
  },

  github: {
    clientId: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
    callbackUrl: process.env.GITHUB_CALLBACK_URL,
    webhookSecret: process.env.GITHUB_WEBHOOK_SECRET,
  },

  cors: {
    origin: process.env.CORS_ORIGIN || 'http://localhost:3000',
  },

  cookie: {
    domain: process.env.COOKIE_DOMAIN || 'localhost',
    secure: process.env.NODE_ENV === 'production',
  },

  monitoring: {
    concurrency: parseInt(process.env.MONITORING_CONCURRENCY, 10) || 5,
  },

  security: {
    tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY || '',
  },

  ai: {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    geminiEmbeddingModel: process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-001',
    chromaUrl: process.env.VECTOR_DATABASE_URL || 'http://localhost:8000',
    chromaCollection: process.env.VECTOR_DATABASE_COLLECTION || 'devpulse_repositories',
    ragTopK: parseInt(process.env.AI_RAG_TOP_K, 10) || 6,
    ragMinScore: parseFloat(process.env.AI_RAG_MIN_SCORE) || 0.2,
    maxAgentSteps: parseInt(process.env.AI_MAX_AGENT_STEPS, 10) || 6,
    toolTimeoutMs: parseInt(process.env.AI_TOOL_TIMEOUT_MS, 10) || 15000,
  },
};

const required = ['JWT_SECRET', 'JWT_REFRESH_SECRET'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length > 0 && process.env.NODE_ENV !== 'test') {
  console.error(`Missing required environment variables: ${missing.join(', ')}`);
  process.exit(1);
}

module.exports = config;
