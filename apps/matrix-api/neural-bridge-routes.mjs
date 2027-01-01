/**
 * RADARMatrix Neural Bridge — Matrix API routes.
 *
 * Registered inside the existing founder-authenticated /api/ gate in
 * apps/matrix-api/server.mjs. Every route below requires the founder session
 * or the bearer API key; none is reachable without it.
 */

import { NeuralBridgeError } from './neural-bridge.mjs';

export async function handleNeuralBridgeRoute({ request, response, url, sendJson, readJson, bridge }) {
  if (!url.pathname.startsWith('/api/runtime')) return false;

  const fail = (error) => {
    if (error instanceof NeuralBridgeError) {
      sendJson(request, response, error.status || 400, { success: false, error: { code: error.code, message: error.message } });
      return;
    }
    if (error && error.name === 'TaskQueueError') {
      const status = error.code === 'TASK_NOT_FOUND' ? 404 : 409;
      sendJson(request, response, status, { success: false, error: { code: error.code, message: error.message } });
      return;
    }
    if (error && error.name === 'FreebuffAdapterError') {
      sendJson(request, response, error.status || 502, { success: false, error: { code: error.code, message: error.message } });
      return;
    }
    const status = error?.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
    sendJson(request, response, status, {
      success: false,
      error: { code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON', message: status === 413 ? 'Request body is too large' : 'Request body must be valid JSON' },
    });
  };

  try {
    if (request.method === 'GET' && url.pathname === '/api/runtime/status') {
      sendJson(request, response, 200, { success: true, data: bridge.status() });
      return true;
    }

    if (request.method === 'GET' && url.pathname === '/api/runtime/tasks') {
      const limit = Math.min(Number(url.searchParams.get('limit') || 50) || 50, 200);
      sendJson(request, response, 200, { success: true, data: { tasks: bridge.list({ limit }) } });
      return true;
    }

    if (request.method === 'POST' && url.pathname === '/api/runtime/tasks') {
      const body = await readJson(request);
      const result = bridge.submit({
        task_id: body.task_id,
        workspace_id: body.workspace_id,
        agent_id: body.agent_id,
        execution_provider: body.execution_provider || 'freebuff',
        task_description: body.task_description,
        context_reference: body.context_reference,
        permission_scope: body.permission_scope || 'read_only',
        idempotency_key: body.idempotency_key,
        priority: body.priority,
      }, { run: true });
      sendJson(request, response, result.duplicate ? 200 : 201, { success: true, data: result });
      return true;
    }

    const parts = url.pathname.split('/').filter(Boolean);
    // /api/runtime/tasks/:id[/action|/artifacts[/name]]
    if (parts.length >= 4 && parts[0] === 'api' && parts[1] === 'runtime' && parts[2] === 'tasks') {
      const taskId = decodeURIComponent(parts[3]);
      const rest = parts.slice(4);

      if (rest.length === 0 && request.method === 'GET') {
        sendJson(request, response, 200, { success: true, data: { task: bridge.get(taskId) } });
        return true;
      }

      if (rest.length === 1 && rest[0] === 'events' && request.method === 'GET') {
        const task = bridge.get(taskId);
        if (!task) { sendJson(request, response, 404, { success: false, error: { code: 'TASK_NOT_FOUND', message: 'No such task' } }); return true; }
        sendJson(request, response, 200, { success: true, data: { task_id: taskId, execution_status: task.execution_status, event_sequence: task.event_sequence, lifecycle_log: task.lifecycle_log } });
        return true;
      }

      if (rest.length === 1 && rest[0] === 'artifacts' && request.method === 'GET') {
        sendJson(request, response, 200, { success: true, data: bridge.artifacts(taskId) });
        return true;
      }

      if (rest.length === 2 && rest[0] === 'artifacts' && request.method === 'GET') {
        sendJson(request, response, 200, { success: true, data: bridge.readArtifact(taskId, decodeURIComponent(rest[1])) });
        return true;
      }

      if (rest.length === 1 && request.method === 'POST') {
        const action = rest[0];
        const body = await readJson(request).catch(() => ({}));
        if (action === 'approve') {
          const task = bridge.approve(taskId);
          bridge.kick();
          sendJson(request, response, 200, { success: true, data: { task } });
          return true;
        }
        if (action === 'reject') {
          sendJson(request, response, 200, { success: true, data: { task: bridge.reject(taskId, { reason: body.reason || 'rejected by founder' }) } });
          return true;
        }
        if (action === 'cancel') {
          sendJson(request, response, 200, { success: true, data: bridge.cancel(taskId) });
          return true;
        }
        if (action === 'retry') {
          const task = bridge.retry(taskId);
          bridge.kick();
          sendJson(request, response, 200, { success: true, data: { task } });
          return true;
        }
        if (action === 'run') {
          bridge.kick();
          sendJson(request, response, 200, { success: true, data: { kicked: true, task: bridge.get(taskId) } });
          return true;
        }
      }
    }

    sendJson(request, response, 404, { success: false, error: { code: 'NOT_FOUND', message: 'Runtime route not found' } });
    return true;
  } catch (error) {
    fail(error);
    return true;
  }
}
