import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isInsideRoot, loadRepoKnowledgeDocuments } = require('../apps/mcp-server/src/runtime/repo-knowledge.cjs');

export async function runAllTests() {
  let passed = 0;
  const check = (name, fn) => {
    fn();
    passed += 1;
    console.log('  ✓ ' + name);
  };

  const root = mkdtempSync(join(tmpdir(), 'radarmatrix-repo-knowledge-'));
  try {
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'founder.md'), '# Founder context\nOnly founder-approved facts.');
    writeFileSync(join(root, 'outside.md'), 'outside');
    writeFileSync(join(root, 'docs', 'large.md'), 'x'.repeat(500));

    check('repo document path must remain inside the repository root', () => {
      assert.equal(isInsideRoot(root, 'docs/founder.md'), true);
      assert.equal(isInsideRoot(root, '../outside.md'), false);
      assert.equal(isInsideRoot(root, join(root, '..', 'outside.md')), false);
    });

    check('indexed repository Markdown document is loaded', () => {
      const docs = loadRepoKnowledgeDocuments({
        cues: [{ id: 'founder-context', type: 'repo-doc', root: 'repo', file: 'docs/founder.md', summary: 'Founder context' }],
      }, { repoRoot: root });
      assert.equal(docs.length, 1);
      assert.equal(docs[0].id, 'founder-context');
      assert.match(docs[0].content, /Only founder-approved facts/);
    });

    check('non-repo roots, non-Markdown and traversal cues are ignored', () => {
      const docs = loadRepoKnowledgeDocuments({ cues: [
        { id: 'outside-root', type: 'repo-doc', root: 'external', file: 'docs/founder.md' },
        { id: 'wrong-type', type: 'repo-skill', root: 'repo', file: 'docs/founder.md' },
        { id: 'wrong-extension', type: 'repo-doc', root: 'repo', file: 'docs/founder.json' },
        { id: 'traversal', type: 'repo-doc', root: 'repo', file: '../outside.md' },
      ] }, { repoRoot: root });
      assert.equal(docs.length, 0);
    });

    check('oversized documents are omitted and missing files do not throw', () => {
      const docs = loadRepoKnowledgeDocuments({ cues: [
        { id: 'large', type: 'repo-doc', root: 'repo', file: 'docs/large.md' },
        { id: 'missing', type: 'repo-doc', root: 'repo', file: 'docs/missing.md' },
      ] }, { repoRoot: root, maxFileBytes: 100 });
      assert.equal(docs.length, 0);
    });

    check('total document budget is enforced', () => {
      const docs = loadRepoKnowledgeDocuments({ cues: [
        { id: 'one', type: 'repo-doc', root: 'repo', file: 'docs/founder.md' },
        { id: 'two', type: 'repo-doc', root: 'repo', file: 'docs/founder.md' },
      ] }, { repoRoot: root, maxTotalBytes: 50 });
      assert.equal(docs.length, 1);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  return { passed, failed: 0 };
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  await runAllTests();
}
