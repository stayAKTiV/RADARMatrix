import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = path.join(root, 'infra/extension-host');
const compose = readFileSync(path.join(base, 'docker-compose.yml'), 'utf8');
const dockerfile = readFileSync(path.join(base, 'Dockerfile'), 'utf8');
const managerPath = path.join(base, 'scripts/manage-extension-host.sh');
const manager = readFileSync(managerPath, 'utf8');
const entrypoint = readFileSync(path.join(base, 'scripts/extension-host-entrypoint.sh'), 'utf8');
const manifest = JSON.parse(readFileSync(path.join(base, 'approved-extensions.json'), 'utf8'));

const syntax = spawnSync('bash', ['-n', managerPath], { encoding: 'utf8' });
assert.equal(syntax.status, 0, `extension host manager shell syntax: ${syntax.stderr}`);
const entrySyntax = spawnSync('bash', ['-n', path.join(base, 'scripts/extension-host-entrypoint.sh')], { encoding: 'utf8' });
assert.equal(entrySyntax.status, 0, `extension host entrypoint shell syntax: ${entrySyntax.stderr}`);

assert.match(compose, /127\.0\.0\.1:\$\{EXTENSION_HOST_PORT/);
assert.match(compose, /internal: true/);
assert.match(compose, /read_only: true/);
assert.match(compose, /no-new-privileges:true/);
assert.match(compose, /cap_drop:[\s\S]*?- ALL/);
assert.match(compose, /pids_limit:/);
assert.match(compose, /mem_limit:/);
assert.match(compose, /extension-host-vsix:\/var\/lib\/radarmatrix\/vsix:ro/);
assert.doesNotMatch(compose, /docker\.sock|privileged:\s*true|pid:\s*host/);
assert.doesNotMatch(compose, /0\.0\.0\.0:/);
assert.match(dockerfile, /USER coder/);
assert.doesNotMatch(dockerfile, /docker\.sock/);
assert.match(entrypoint, /--auth/);\nassert.match(entrypoint, /password/);
assert.match(entrypoint, /--disable-telemetry/);
assert.match(manager, /sha256sum/);
assert.match(manager, /--install-extension/);
assert.match(manager, /--uninstall-extension/);
assert.match(manager, /approved-extensions\.json/);
assert.equal(manifest.schemaVersion, 1);
assert.equal(manifest.policy, 'offline-vsix-sha256-pinned');
assert.deepEqual(manifest.extensions, [], 'no third-party extension is pre-approved');

console.log('PASS isolated Docker extension-host policy and shell syntax');
