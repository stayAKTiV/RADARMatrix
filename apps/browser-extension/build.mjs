#!/usr/bin/env node
/**
 * RADARMatrix browser extension build (RADARMatrix 2, Phase 7).
 *
 * Produces per-browser packages from the shared WebExtensions source:
 *   dist/chrome  — Chrome (Manifest V3 service worker)
 *   dist/edge    — Microsoft Edge (Manifest V3 service worker)
 *   dist/firefox — Mozilla Firefox (MV3 + browser_specific_settings)
 *
 * Usage:
 *   node apps/browser-extension/build.mjs [--backend-origin https://host]
 *
 * The backend origin is injected into host_permissions so the service worker
 * can reach the RADARMatrix API. Without it the packages are built without
 * host permissions and backend calls report "not configured" — honest
 * behaviour, not a broken assumption. No broad host permissions are ever
 * emitted.
 *
 * Safari (macOS) requires a separate Xcode packaging step and iOS Safari
 * requires a native app container. Those packages are NOT produced here and
 * compatibility is not claimed until built and tested on the target device.
 */
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DIST = join(ROOT, 'dist');

function parseArgs(argv) {
  const args = { backendOrigin: process.env.BUILD_BACKEND_ORIGIN || null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--backend-origin') args.backendOrigin = argv[++i];
  }
  return args;
}

function buildManifest(backendOrigin) {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  if (backendOrigin) {
    const url = new URL(backendOrigin);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) {
      throw new Error('backend origin must use https (localhost excepted)');
    }
    manifest.host_permissions = [`${url.origin}/*`];
  }
  return manifest;
}

function buildTarget(name, manifest) {
  const target = join(DIST, name);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(join(ROOT, 'src'), join(target, 'src'), { recursive: true });
  const output = name === 'firefox'
    ? { ...manifest, browser_specific_settings: { gecko: { id: 'radarmatrix@radarcharts.rem', strict_min_version: '109.0' } } }
    : manifest;
  writeFileSync(join(target, 'manifest.json'), `${JSON.stringify(output, null, 2)}\n`);
  return target;
}

const args = parseArgs(process.argv.slice(2));
if (existsSync(DIST)) rmSync(DIST, { recursive: true, force: true });
const manifest = buildManifest(args.backendOrigin);
const targets = ['chrome', 'edge', 'firefox'].map((name) => buildTarget(name, manifest));
console.log(JSON.stringify({
  built: targets,
  backendOrigin: args.backendOrigin || null,
  hostPermissions: manifest.host_permissions,
  safari: 'NOT BUILT — requires Xcode packaging (macOS) or a native container (iOS). Compatibility not claimed.',
}, null, 2));
