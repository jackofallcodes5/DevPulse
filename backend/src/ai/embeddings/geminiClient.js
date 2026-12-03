const { GoogleGenAI } = require('@google/genai');
const config = require('../../config/env');
const logger = require('../../utils/logger');

let cachedClient = null;
let cachedApiKey = null;

const getClient = () => {
  const apiKey = config.ai.geminiApiKey;
  if (!apiKey) {
    const err = new Error('Gemini API key is not configured (GEMINI_API_KEY)');
    err.statusCode = 503;
    err.errorCode = 'AI_NOT_CONFIGURED';
    throw err;
  }

  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }
  return cachedClient;
};

const isConfigured = () => Boolean(config.ai.geminiApiKey);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const withRetry = async (fn, { maxRetries = 3, baseDelayMs = 800 } = {}) => {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const status = err?.status || err?.statusCode || err?.response?.status;
      const isRetryable =
        status === 429 || status === 503 || /rate|quota|temporarily|timeout/i.test(err?.message || '');
      if (!isRetryable || attempt === maxRetries) {
        throw err;
      }
      const delay = baseDelayMs * Math.pow(2, attempt);
      logger.warn('Retrying Gemini API call', { attempt: attempt + 1, delayMs: delay, error: err.message });
      await sleep(delay);
    }
  }
  throw lastError;
};

const formatGeminiError = (err) => {
  if (err?.errorCode) return err;
  const wrapped = new Error(`Gemini service error: ${err?.message || 'Unknown error'}`);
  wrapped.statusCode = err?.status === 429 ? 429 : 502;
  wrapped.errorCode = err?.status === 429 ? 'AI_RATE_LIMITED' : 'AI_PROVIDER_ERROR';
  return wrapped;
};

/**
 * Generates a response from Gemini (supports systemInstruction and function calling tools).
 */
const generateContent = async ({
  contents,
  systemInstruction,
  tools = null,
  temperature = 0.2,
  model = config.ai.geminiModel,
}) => {
  try {
    const ai = getClient();
    const request = {
      model,
      contents,
      config: {
        temperature,
        ...(systemInstruction ? { systemInstruction } : {}),
        ...(tools && tools.length > 0 ? { tools } : {}),
      },
    };

    return await withRetry(() => ai.models.generateContent(request));
  } catch (err) {
    logger.error('Gemini generateContent failed', { error: err.message });
    throw formatGeminiError(err);
  }
};

/**
 * Streams a response from Gemini as an async iterable of chunks.
 */
const generateContentStream = async ({
  contents,
  systemInstruction,
  tools = null,
  temperature = 0.2,
  model = config.ai.geminiModel,
}) => {
  try {
    const ai = getClient();
    const request = {
      model,
      contents,
      config: {
        temperature,
        ...(systemInstruction ? { systemInstruction } : {}),
        ...(tools && tools.length > 0 ? { tools } : {}),
      },
    };

    return await withRetry(() => ai.models.generateContentStream(request));
  } catch (err) {
    logger.error('Gemini generateContentStream failed', { error: err.message });
    throw formatGeminiError(err);
  }
};

const validateEmbeddingVector = (values, expectedDim = null) => {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('Gemini returned an empty embedding vector');
  }
  if (!values.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    throw new Error('Gemini returned non-numeric embedding values');
  }
  if (expectedDim !== null && values.length !== expectedDim) {
    throw new Error(`Embedding dimension mismatch: expected ${expectedDim}, got ${values.length}`);
  }
  return values;
};

/**
 * Generates an embedding for a single text string and validates the vector.
 */
const embedText = async (text, { model = config.ai.geminiEmbeddingModel, expectedDim = null } = {}) => {
  try {
    const ai = getClient();
    const response = await withRetry(() =>
      ai.models.embedContent({
        model,
        contents: String(text || '').slice(0, 16000),
      })
    );

    const vector = response?.embeddings?.[0]?.values || response?.embedding?.values;
    return validateEmbeddingVector(vector, expectedDim);
  } catch (err) {
    logger.error('Gemini embedText failed', { error: err.message });
    throw formatGeminiError(err);
  }
};

/**
 * Generates embeddings in batches and validates consistent dimensions across all outputs.
 */
const embedBatch = async (
  texts,
  { model = config.ai.geminiEmbeddingModel, batchSize = 20 } = {}
) => {
  if (!Array.isArray(texts) || texts.length === 0) {
    return { embeddings: [], dimension: 0 };
  }

  const allEmbeddings = [];
  let detectedDimension = null;

  try {
    const ai = getClient();

    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize).map((t) => String(t || '').slice(0, 16000));
      const response = await withRetry(() =>
        ai.models.embedContent({
          model,
          contents: batch,
        })
      );

      const vectors = response?.embeddings
        ? response.embeddings.map((e) => e.values)
        : response?.embedding?.values
          ? [response.embedding.values]
          : [];

      if (vectors.length !== batch.length) {
        throw new Error(`Expected ${batch.length} embeddings from Gemini, received ${vectors.length}`);
      }

      for (const vec of vectors) {
        validateEmbeddingVector(vec, detectedDimension);
        if (detectedDimension === null) {
          detectedDimension = vec.length;
        }
        allEmbeddings.push(vec);
      }
    }

    return { embeddings: allEmbeddings, dimension: detectedDimension || 0 };
  } catch (err) {
    logger.error('Gemini embedBatch failed', { error: err.message, totalTexts: texts.length });
    throw formatGeminiError(err);
  }
};

module.exports = {
  isConfigured,
  getClient,
  generateContent,
  generateContentStream,
  embedText,
  embedBatch,
  validateEmbeddingVector,
};
