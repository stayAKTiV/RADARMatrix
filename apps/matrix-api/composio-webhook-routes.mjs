import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * RADARMatrix Composio V3 webhook receiver.
 *
 * Exposes POST /webhooks/composio through the EXISTING webhook gateway
 * lifecycle (verify -> normalize -> validate -> dedup -> record -> route).
 * Fail closed: without COMPOSIO_WEBHOOK_SECRET the endpoint refuses every
 * delivery with 503 and never processes an unsigned event. Secrets are read
 * from the environment only — never returned, logged or persisted.
 */

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const { createWebhookGateway } = require('../mcp-server/src/runtime/webhooks/webhook-gateway.cjs');

const REPLAY_WINDOW_MS = 5 * 60 * 1000; // Composio SDK default tolerance

function sendJson(response, status, payload) {
  if (!response.writableEnded) {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(payload));
  }
}

function readRawBody(request, { maxBytes = 1024 * 1024 } = {}) {
  return new Promise((resolveRead, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body is too large'), { code: 'BODY_TOO_LARGE' }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolveRead(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

function createStoreDir(env) {
  return resolve(env.RADARMATRIX_WEBHOOK_STORE_DIR || resolve(repoRoot, '.runtime/webhooks/composio'));
}

export function createComposioWebhookHandler({ env = process.env } = {}) {
  const secret = env.COMPOSIO_WEBHOOK_SECRET;
  if (!secret || typeof secret !== 'string' || secret.length === 0) {
    // Fail closed: no processing path exists without the signing secret.
    return async function handleComposioWebhook(request, response) {
      sendJson(response, 503, {
        success: false,
        error: { code: 'WEBHOOK_SECRET_NOT_CONFIGURED', message: 'Composio webhook secret is not configured' },
      });
    };
  }
  const dir = createStoreDir(env);
  const gateway = createWebhookGateway({
    inboxFilePath: resolve(dir, 'inbox.json'),
    idempotencyFilePath: resolve(dir, 'idempotency.json'),
    auditFilePath: resolve(dir, 'audit.json'),
    providerConfigs: {
      composio: { secret, replayWindowMs: REPLAY_WINDOW_MS },
    },
  });
  return async function handleComposioWebhook(request, response) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST for Composio webhook deliveries.' } });
      return;
    }
    let rawBody;
    try {
      rawBody = await readRawBody(request);
    } catch (error) {
      sendJson(response, error.code === 'BODY_TOO_LARGE' ? 413 : 400, {
        success: false,
        error: { code: error.code || 'BODY_READ_FAILED', message: 'Delivery body could not be read' },
      });
      return;
    }
    const headers = {};
    for (const [name, value] of Object.entries(request.headers)) {
      headers[String(name).toLowerCase()] = Array.isArray(value) ? value.join(',') : String(value || '');
    }
    try {
      const result = await gateway.handleRequest({ provider: 'composio', method: 'POST', headers, rawBody });
      sendJson(response, result.status, result.body);
    } catch (error) {
      const status = error && error.status ? error.status : 500;
      sendJson(response, status, {
        success: false,
        error: { code: error.code || 'WEBHOOK_PROCESSING_FAILED', message: 'Composio delivery refused (fail closed)' },
      });
    }
  };
}

let singletonHandler = null;
let singletonEnv = null;

export function getComposioWebhookHandler(env = process.env) {
  const key = String(env.COMPOSIO_WEBHOOK_SECRET || '');
  if (!singletonHandler || singletonEnv !== key) {
    singletonHandler = createComposioWebhookHandler({ env });
    singletonEnv = key;
  }
  return singletonHandler;
}
