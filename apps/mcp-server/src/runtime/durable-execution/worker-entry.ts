import { createGrantIntegrityService } from "../../auth/delegation.ts";
import { TOOL_REGISTRY } from "../../chatgpt-app-contract.ts";
import {
  createD1DurableExecutionRuntime,
  type D1Binding,
  type ProviderExecutionPolicy,
} from "./d1-runtime.ts";

export interface DurableExecutionWorkerEnv {
  readonly EXECUTION_DB: D1Binding;
  readonly DURABLE_EXECUTION_ENABLED?: string;
  readonly GRANT_INTEGRITY_SECRET?: string;
  readonly GATEWAY_SHARED_SECRET?: string;
}

interface SignedExecutionEnvelope {
  readonly execution: {
    readonly execution_id: string;
    readonly workspace_id: string;
    readonly actor_id: string;
    readonly idempotency_key: string;
    readonly tool: string;
    readonly action: string;
    readonly resource_fingerprint: string;
    readonly request_fingerprint: string;
  };
}

function equalHex(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(b)) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}

async function verifyGatewaySignature(request: Request, rawBody: string, secret: string): Promise<boolean> {
  const timestamp = request.headers.get("x-radar-timestamp") || "";
  const supplied = request.headers.get("x-radar-signature") || "";
  const match = /^v1=([a-f0-9]{64})$/.exec(supplied);
  const milliseconds = Number(timestamp);
  if (!match || !/^\d{13}$/.test(timestamp) || !Number.isFinite(milliseconds) ||
      Math.abs(Date.now() - milliseconds) > 60_000) return false;

  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(timestamp + "." + rawBody),
  );
  const expected = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
  return equalHex(match[1], expected);
}

/** Trusted server-composition seam. No request data enters this factory. */
export function createRuntimeFromWorkerEnv(
  env: DurableExecutionWorkerEnv,
  providers: Readonly<Record<string, ProviderExecutionPolicy>> = {},
) {
  if (env?.DURABLE_EXECUTION_ENABLED !== "true" || !env.EXECUTION_DB) return null;
  const grantIntegrity = createGrantIntegrityService(env.GRANT_INTEGRITY_SECRET);
  if (!grantIntegrity) return null;
  try {
    return createD1DurableExecutionRuntime(env.EXECUTION_DB, grantIntegrity, true, providers);
  } catch {
    return null;
  }
}

export default {
  async fetch(request: Request, env: DurableExecutionWorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/healthz") {
      return Response.json({ ok: true, consequential_execution: "disabled" }, {
        headers: { "cache-control": "no-store" },
      });
    }
    if (request.method !== "POST" || url.pathname !== "/internal/executions") {
      return Response.json({ error: "execution_surface_unavailable" }, {
        status: 404, headers: { "cache-control": "no-store" },
      });
    }

    const secret = env?.GATEWAY_SHARED_SECRET || "";
    if (env?.DURABLE_EXECUTION_ENABLED !== "true" || secret.length < 32) {
      return Response.json({ error: "durable_execution_disabled" }, {
        status: 503, headers: { "cache-control": "no-store" },
      });
    }

    const rawBody = await request.text();
    if (rawBody.length > 32_768) {
      return Response.json({ error: "payload_too_large" }, { status: 413, headers: { "cache-control": "no-store" } });
    }
    if (!await verifyGatewaySignature(request, rawBody, secret)) {
      return Response.json({ error: "unauthorized_gateway_request" }, { status: 401, headers: { "cache-control": "no-store" } });
    }

    let envelope: SignedExecutionEnvelope;
    try {
      envelope = JSON.parse(rawBody) as SignedExecutionEnvelope;
    } catch {
      return Response.json({ error: "invalid_json" }, { status: 400, headers: { "cache-control": "no-store" } });
    }

    const execution = envelope?.execution;
    const strings = execution && [
      execution.execution_id, execution.workspace_id, execution.actor_id,
      execution.idempotency_key, execution.tool, execution.action,
      execution.resource_fingerprint, execution.request_fingerprint,
    ];
    if (!strings || strings.some((value) => typeof value !== "string" || !value.trim() || value.length > 512)) {
      return Response.json({ error: "invalid_execution_envelope" }, { status: 400, headers: { "cache-control": "no-store" } });
    }

    const tool = TOOL_REGISTRY[execution.tool];
    if (!tool || tool.is_write_operation !== true) {
      return Response.json({ error: "write_tool_not_registered" }, { status: 403, headers: { "cache-control": "no-store" } });
    }

    const runtime = createRuntimeFromWorkerEnv(env);
    if (!runtime) {
      return Response.json({ error: "durable_execution_unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
    }

    const result = await runtime.createOrReplay(execution);
    const status = result.status === "CONFLICT" ? 409
      : result.status === "STORAGE_UNAVAILABLE" || result.status === "COMMIT_UNKNOWN" ? 503 : 200;
    return Response.json(result, { status, headers: { "cache-control": "no-store" } });
  },
};
