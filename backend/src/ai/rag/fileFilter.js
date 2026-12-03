const path = require('path');

const MAX_FILE_SIZE_BYTES = 100 * 1024; // 100 KB per file
const MAX_FILES_PER_REPO = 250;

const EXCLUDED_DIRECTORIES = [
  'node_modules/',
  '.git/',
  '.next/',
  'dist/',
  'build/',
  'out/',
  'coverage/',
  'vendor/',
  '__pycache__/',
  '.venv/',
  'venv/',
  'target/',
  '.idea/',
  '.vscode/',
];

const EXCLUDED_FILENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'composer.lock',
  'poetry.lock',
  'cargo.lock',
  'gemfile.lock',
  '.ds_store',
  '.npmrc',
  '.netrc',
  '.pypirc',
]);

const SENSITIVE_PATTERNS = [
  /(^|\/)\.env($|\.)/i,
  /\.(pem|key|p12|pfx|crt|cer|der|jks|keystore)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /(^|\/)(secrets?|credentials?)(\.[^/]+)?$/i,
  /\.sqlite3?$/i,
];

const EXTENSION_LANGUAGE_MAP = {
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.py': 'python',
  '.java': 'java',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.c': 'c',
  '.h': 'c',
  '.hpp': 'cpp',
  '.go': 'go',
  '.rs': 'rust',
  '.rb': 'ruby',
  '.php': 'php',
  '.cs': 'csharp',
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.json': 'json',
  '.md': 'markdown',
  '.mdx': 'markdown',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.sql': 'sql',
  '.sh': 'shell',
  '.bash': 'shell',
  '.txt': 'text',
  '.prisma': 'prisma',
  '.graphql': 'graphql',
  '.gql': 'graphql',
};

const SPECIAL_FILENAMES = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  readme: 'markdown',
  license: 'text',
};

const detectLanguage = (filePath) => {
  const base = path.posix.basename(filePath).toLowerCase();
  if (SPECIAL_FILENAMES[base]) return SPECIAL_FILENAMES[base];
  const ext = path.posix.extname(filePath).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext] || null;
};

const isSensitivePath = (filePath) => {
  const normalized = String(filePath || '').replace(/\\/g, '/');
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(normalized));
};

const isSupportedFile = (entry) => {
  if (!entry || entry.type !== 'blob' || !entry.path) return false;
  const normalized = String(entry.path).replace(/\\/g, '/');
  const lower = normalized.toLowerCase();

  if (EXCLUDED_DIRECTORIES.some((dir) => lower.startsWith(dir) || lower.includes(`/${dir}`))) {
    return false;
  }

  const base = path.posix.basename(lower);
  if (EXCLUDED_FILENAMES.has(base)) {
    return false;
  }

  if (isSensitivePath(normalized)) {
    return false;
  }

  if (typeof entry.size === 'number' && entry.size > MAX_FILE_SIZE_BYTES) {
    return false;
  }

  if (typeof entry.size === 'number' && entry.size === 0) {
    return false;
  }

  return detectLanguage(normalized) !== null;
};

const filterRepositoryTree = (treeEntries = [], maxFiles = MAX_FILES_PER_REPO) => {
  const supported = treeEntries
    .filter(isSupportedFile)
    .map((entry) => ({
      path: entry.path,
      sha: entry.sha,
      size: entry.size || 0,
      language: detectLanguage(entry.path),
    }));

  // Prioritize README, package/config manifests, and src files
  supported.sort((a, b) => {
    const score = (p) => {
      const l = p.toLowerCase();
      if (l.startsWith('readme')) return 0;
      if (l === 'package.json' || l.endsWith('/package.json')) return 1;
      if (l.includes('src/') || l.includes('app/') || l.includes('lib/')) return 2;
      return 3;
    };
    return score(a.path) - score(b.path) || a.path.localeCompare(b.path);
  });

  return supported.slice(0, maxFiles);
};

module.exports = {
  MAX_FILE_SIZE_BYTES,
  MAX_FILES_PER_REPO,
  detectLanguage,
  isSensitivePath,
  isSupportedFile,
  filterRepositoryTree,
};
