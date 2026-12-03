/**
 * Line-preserving code and documentation chunker.
 * Splits along blank lines or logical block boundaries whenever possible.
 */

const DEFAULT_MAX_CHUNK_CHARS = 1400;
const DEFAULT_OVERLAP_LINES = 6;

const isBoundaryLine = (line) => {
  const trimmed = line.trim();
  if (trimmed === '') return true;
  if (/^(export\s+)?(async\s+)?(function|class|const|let|def|public|private|interface|type)\s+/.test(trimmed)) {
    return true;
  }
  if (/^#{1,4}\s+/.test(trimmed)) {
    return true;
  }
  return false;
};

const chunkFileContent = ({
  content,
  filePath,
  language,
  repositoryId,
  repositoryName,
  workspaceId,
  branch,
  commitSha,
  maxChunkChars = DEFAULT_MAX_CHUNK_CHARS,
  overlapLines = DEFAULT_OVERLAP_LINES,
}) => {
  if (!content || typeof content !== 'string') return [];

  const normalized = content.replace(/\r\n/g, '\n');
  // Skip binary-like content containing null bytes
  if (normalized.includes('\u0000')) return [];

  const lines = normalized.split('\n');
  const chunks = [];
  let startIdx = 0;

  while (startIdx < lines.length) {
    let charCount = 0;
    let endIdx = startIdx;
    let lastBoundaryIdx = -1;

    while (endIdx < lines.length) {
      const lineLen = lines[endIdx].length + 1;
      if (charCount + lineLen > maxChunkChars && endIdx > startIdx) {
        break;
      }
      charCount += lineLen;
      if (endIdx > startIdx + 4 && isBoundaryLine(lines[endIdx])) {
        lastBoundaryIdx = endIdx;
      }
      endIdx++;
    }

    // Prefer splitting at a natural boundary if it covers at least half the window
    if (
      endIdx < lines.length &&
      lastBoundaryIdx > startIdx + Math.floor((endIdx - startIdx) / 2)
    ) {
      endIdx = lastBoundaryIdx;
    }

    const chunkText = lines.slice(startIdx, endIdx).join('\n').trim();
    if (chunkText.length > 0) {
      chunks.push({
        id: `${repositoryId}::${filePath}::${chunks.length}`,
        content: chunkText,
        metadata: {
          repositoryId,
          repositoryName,
          workspaceId,
          filePath,
          language: language || 'text',
          branch: branch || 'main',
          commitSha: commitSha || '',
          chunkIndex: chunks.length,
          startLine: startIdx + 1,
          endLine: endIdx,
          lastIndexedAt: new Date().toISOString(),
        },
      });
    }

    if (endIdx >= lines.length) break;

    const nextStart = Math.max(startIdx + 1, endIdx - overlapLines);
    startIdx = nextStart;
  }

  return chunks;
};

module.exports = {
  DEFAULT_MAX_CHUNK_CHARS,
  DEFAULT_OVERLAP_LINES,
  chunkFileContent,
};
