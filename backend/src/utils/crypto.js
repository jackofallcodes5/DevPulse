const argon2 = require('argon2');
const crypto = require('crypto');

const hashPassword = async (password) => {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });
};

const comparePassword = async (password, hash) => {
  return argon2.verify(hash, password);
};

const generateSecureToken = () => {
  return crypto.randomBytes(64).toString('hex');
};

const createHmacSha256 = (data, secret) => {
  return crypto
    .createHmac('sha256', secret)
    .update(data)
    .digest('hex');
};

const timingSafeEqual = (a, b) => {
  try {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
};

const deriveAesKey = (secret) => {
  const raw = secret || process.env.TOKEN_ENCRYPTION_KEY || process.env.JWT_SECRET || 'devpulse-fallback-dev-key';
  return crypto.createHash('sha256').update(String(raw)).digest();
};

const encryptToken = (plaintext, secret = null) => {
  if (!plaintext) return plaintext;
  if (String(plaintext).startsWith('enc:v1:')) return plaintext;
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
};

const decryptToken = (ciphertext, secret = null) => {
  if (!ciphertext) return ciphertext;
  const str = String(ciphertext);
  if (!str.startsWith('enc:v1:')) {
    // Backward compatibility for legacy unencrypted tokens in existing DB rows
    return str;
  }
  const parts = str.split(':');
  if (parts.length !== 5) {
    throw new Error('Invalid encrypted token format');
  }
  const [, , ivHex, tagHex, dataHex] = parts;
  const key = deriveAesKey(secret);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return decrypted.toString('utf8');
};

module.exports = {
  hashPassword,
  comparePassword,
  generateSecureToken,
  createHmacSha256,
  timingSafeEqual,
  encryptToken,
  decryptToken,
};
