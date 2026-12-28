#!/usr/bin/env node
/**
 * RADARMatrix deployment readiness check.
 *
 * Verifies the environment is configured for production WITHOUT ever printing
 * a credential value. Reports, per variable: present/absent, and whether it
 * looks structurally valid (length/prefix only). Exits non-zero when a
 * required variable is missing.
 *
 * Usage: node scripts/deployment-readiness.mjs [--json]
 */

const REQUIRED = [
  { name: 'RADARMATRIX_ADMIN_PASSCODE_HASH', note: 'founder console passcode (scrypt hash)', validate: (v) => /^scrypt\$[a-f0-9]{32,128}\$[a-f0-9]{128}$/i.test(v) },
  { name: 'RADARMATRIX_SESSION_SECRET', note: 'session cookie HMAC secret', validate: (v) => v.length >= 32 },
  { name: 'RADARMATRIX_API_KEY_SHA256', note: 'founder machine API key (sha256 hex)', validate: (v) => /^[a-f0-9]{64}$/i.test(v) },
];

const OPTIONAL = [
  { name: 'RADARMATRIX_API_KEY', note: 'founder machine API key (plaintext, hashed at boot)', validate: (v) => v.startsWith('remRADARbyREMsince2019_') && v.length >= 64 },
  { name: 'RADARMATRIX_OWNER_EMAIL', note: 'founder owner email' },
  { name: 'RADARMATRIX_WORKSPACE_ROOTS', note: 'JSON map projectId -> absolute path', validate: (v) => { try { const p = JSON.parse(v); return p && typeof p === 'object' && !Array.isArray(p); } catch { return false; } } },
  { name: 'RADARMATRIX_EXECUTION_HOST_URL', note: 'remote execution host base URL', validate: (v) => /^https?:\/\//.test(v) },
  { name: 'RADARMATRIX_EXECUTION_HOST_TOKEN', note: 'remote execution host bearer token', validate: (v) => v.length >= 32 },
  { name: 'RADARMATRIX_MI_DIR', note: 'Master Intelligence data directory' },
  { name: 'RADARMATRIX_MODEL_GATEWAY_ENABLED', note: 'model gateway enable flag' },
  { name: 'RADARMATRIX_MODEL_GATEWAY_MODE', note: 'model gateway mode (staging)' },
  { name: 'RADARMATRIX_MODEL_GATEWAY_ALLOW_EXTERNAL', note: 'allow external model providers' },
  { name: 'RADARMATRIX_MODEL_PROVIDER_ALLOWLIST', note: 'comma-separated provider allowlist' },
  { name: 'CLOUDFLARE_API_TOKEN', note: 'Cloudflare API token' },
  { name: 'CLOUDFLARE_ACCOUNT_ID', note: 'Cloudflare account id', validate: (v) => /^[a-f0-9]{32}$/i.test(v) },
  { name: 'GITHUB_TOKEN', note: 'GitHub token (read-only integration)' },
  { name: 'SUPABASE_URL', note: 'Supabase project URL', validate: (v) => /^https:\/\//.test(v) },
  { name: 'SUPABASE_SERVICE_ROLE_KEY', note: 'Supabase service role key' },
  { name: 'GROQ_API_KEY', note: 'Groq model provider key' },
  { name: 'OPENROUTER_API_KEY', note: 'OpenRouter model provider key' },
  { name: 'KILO_API_KEY', note: 'Kilo model gateway key' },
];

function inspect(spec, env) {
  const value = env[spec.name];
  const present = typeof value === 'string' && value.trim().length > 0;
  let valid = null;
  if (present && spec.validate) valid = spec.validate(value.trim());
  return {
    name: spec.name,
    note: spec.note,
    present,
    valid,
    // Never include the value. Length only, and only for present values.
    length: present ? value.trim().length : 0,
  };
}

export function checkReadiness(env = process.env) {
  const required = REQUIRED.map((s) => inspect(s, env));
  const optional = OPTIONAL.map((s) => inspect(s, env));
  const missingRequired = required.filter((r) => !r.present);
  const invalidRequired = required.filter((r) => r.present && r.valid === false);
  return {
    ok: missingRequired.length === 0 && invalidRequired.length === 0,
    required,
    optional,
    missingRequired: missingRequired.map((r) => r.name),
    invalidRequired: invalidRequired.map((r) => r.name),
    checkedAt: new Date().toISOString(),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = checkReadiness();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log('RADARMatrix deployment readiness');
    console.log('─'.repeat(60));
    for (const r of result.required) {
      const state = !r.present ? 'MISSING' : r.valid === false ? 'INVALID' : 'ok';
      console.log(`[${state.padEnd(7)}] ${r.name} — ${r.note}`);
    }
    console.log('─'.repeat(60));
    for (const r of result.optional) {
      const state = !r.present ? 'absent' : r.valid === false ? 'INVALID' : 'ok';
      console.log(`[${state.padEnd(7)}] ${r.name} — ${r.note}`);
    }
    console.log('─'.repeat(60));
    console.log(result.ok ? 'READY: all required variables are present and valid.' : `NOT READY: missing=${result.missingRequired.join(',') || 'none'} invalid=${result.invalidRequired.join(',') || 'none'}`);
  }
  process.exit(result.ok ? 0 : 1);
}
