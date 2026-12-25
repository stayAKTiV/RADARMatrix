#!/usr/bin/env node
/**
 * Webhook/event-gateway security scan (read-only).
 *
 * Checks:
 *   1. No hardcoded secrets in the webhook runtime, event-gateway worker,
 *      wrangler event config or event workflows (token/key patterns and
 *      secret assignments with non-placeholder values).
 *   2. Every event-automation workflow declares explicit least-privilege
 *      `permissions` and no write permissions.
 *   3. workflow_dispatch inputs are never interpolated into run commands
 *      (no arbitrary shell from external input); inputs must be mapped
 *      through env vars and allowlisted in the invoked script.
 *
 * Exit code 0 when clean, 1 on findings. Performs no writes and no network
 * I/O.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

const SECRET_PATTERNS = [
  { name: 'GitHub personal access token', regex: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { name: 'GitHub fine-grained token', regex: /github_pat_[A-Za-z0-9_]{20,}/ },
  { name: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Private key block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'Generic API key assignment', regex: /(api[_-]?key|apiKey)\s*[:=]\s*["'][A-Za-z0-9_-]{16,}["']/ },
];

const PLACEHOLDER_PATTERNS = [
  /00000000-0000-0000-0000-000000000000/,
  /your[-_ ]?secret/i,
  /<[^>]+>/,
  /\$\{\{/,
  /process\.env/,
  /env\./,
];

const SCAN_TARGETS = [
  'apps/mcp-server/src/runtime/webhooks',
  'apps/mcp-server/wrangler.event-gateway.toml',
  '.github/workflows/agent-runtime-ci.yml',
  '.github/workflows/webhook-security.yml',
  '.github/workflows/agent-knowledge-freshness.yml',
  '.github/workflows/agent-runtime-health.yml',
  '.github/workflows/agent-recovery.yml',
];

function collectFiles(target) {
  const absolute = join(root, target);
  let stat;
  try { stat = statSync(absolute); } catch { return []; }
  if (stat.isFile()) return [target];
  const files = [];
  for (const entry of readdirSync(absolute)) {
    files.push(...collectFiles(join(target, entry)));
  }
  return files;
}

const findings = [];
const isPlaceholder = (line) => PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(line));

for (const target of SCAN_TARGETS) {
  for (const file of collectFiles(target)) {
    const content = readFileSync(join(root, file), 'utf8');
    const lines = content.split('\n');
    lines.forEach((line, index) => {
      for (const pattern of SECRET_PATTERNS) {
        if (pattern.regex.test(line) && !isPlaceholder(line)) {
          findings.push(`${file}:${index + 1}: possible hardcoded secret (${pattern.name})`);
        }
      }
      const assignment = /\b(secret|password|token|publicKey)\b\s*[:=]\s*["']([^"']+)["']/i.exec(line);
      if (assignment && !isPlaceholder(line) && !/test|fixture|placeholder|example/i.test(line)) {
        findings.push(`${file}:${index + 1}: literal secret assignment (${assignment[1]})`);
      }
    });

    if (!file.endsWith('.yml')) continue;

    if (!/^\s*permissions:/m.test(content)) {
      findings.push(`${file}: missing explicit permissions block (least privilege required)`);
    }
    if (/contents:\s*write|actions:\s*write|id-token:\s*write|packages:\s*write/.test(content)) {
      findings.push(`${file}: workflow grants write permissions (least privilege required)`);
    }

    // workflow_dispatch inputs must not be interpolated into run commands.
    let runIndent = -1;
    lines.forEach((line, index) => {
      const runMatch = /^(\s+)-?\s*run:\s*\|?\s*$/.exec(line) || /^(\s+)-?\s*run:\s*\|/.exec(line);
      if (runMatch) runIndent = runMatch[1].length;
      const indent = line.length - line.trimStart().length;
      if (runIndent >= 0 && line.trim() !== '' && indent <= runIndent && !/^\s*-?\s*run:/.test(line)) runIndent = -1;
      if (runIndent >= 0 && /\$\{\{\s*inputs\./.test(line)) {
        findings.push(`${file}:${index + 1}: workflow input interpolated into a run command (use env mapping + allowlist)`);
      }
    });
  }
}

if (findings.length > 0) {
  console.error('Webhook security scan FINDINGS:');
  for (const finding of findings) console.error(`  - ${finding}`);
  process.exit(1);
}
console.log('Webhook security scan clean: no hardcoded secrets, least-privilege workflows, no input interpolation into shell.');
