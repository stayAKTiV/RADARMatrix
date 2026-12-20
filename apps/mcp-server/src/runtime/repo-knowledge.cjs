'use strict';

const { readFileSync, statSync } = require('node:fs');
const { resolve, relative, isAbsolute } = require('node:path');

const DEFAULT_MAX_FILE_BYTES = 18_000;
const DEFAULT_MAX_TOTAL_BYTES = 24_000;

function isInsideRoot(root, filePath) {
  const resolvedRoot = resolve(root);
  const resolvedFile = resolve(resolvedRoot, filePath);
  const rel = relative(resolvedRoot, resolvedFile);
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + require('node:path').sep);
}

/**
 * Resolve only repository-owned Markdown documents explicitly indexed as
 * repo-doc cues. Unknown roots, traversal paths, non-Markdown files and
 * oversized documents are omitted rather than followed.
 */
function loadRepoKnowledgeDocuments(index, options = {}) {
  const repoRoot = options.repoRoot || process.cwd();
  const maxFileBytes = options.maxFileBytes || DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes || DEFAULT_MAX_TOTAL_BYTES;
  const cues = Array.isArray(index?.cues) ? index.cues : [];
  const docs = [];
  let totalBytes = 0;

  for (const cue of cues) {
    if (!cue || cue.type !== 'repo-doc' || cue.root !== 'repo') continue;
    if (typeof cue.file !== 'string' || !cue.file.toLowerCase().endsWith('.md')) continue;
    if (!isInsideRoot(repoRoot, cue.file)) continue;

    const filePath = resolve(repoRoot, cue.file);
    try {
      const stat = statSync(filePath);
      if (!stat.isFile() || stat.size > maxFileBytes || totalBytes + stat.size > maxTotalBytes) continue;
      const content = readFileSync(filePath, 'utf8');
      totalBytes += stat.size;
      docs.push({
        id: String(cue.id || 'repository-document'),
        summary: String(cue.summary || ''),
        content,
        bytes: stat.size,
      });
    } catch {
      // A missing or unreadable document is not fatal to chat grounding.
    }
  }

  return docs;
}

module.exports = {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_TOTAL_BYTES,
  isInsideRoot,
  loadRepoKnowledgeDocuments,
};
