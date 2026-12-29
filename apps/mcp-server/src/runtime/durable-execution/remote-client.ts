import { createHmac, timingSafeEqual } from "node:crypto";
import type { CreateExecutionInput, CreateExecutionResult } from "../../../../../packages/contracts/index.d.ts";

export interface RemoteDurableExecutionEnv {
  readonly RADARMATRIX_DURABLE_EXECUTION_ENABLED?: string;
  readonly RADARMATRIX_DURABLE_EXECUTION_URL?: string;
  readonly RADARMATRIX_DURABLE_EXECUTION_SECRET?: string;
}

export class RemoteD1ExecutionClient {
  readonly enabled: boolean;
  private readonly endpoint: string;
  private readonly secret: string;
  private readonly fetcher: typeof fetch;

  constructor(env: RemoteDurableExecutionEnv, fetcher: typeof fetch = fetch) {
    this.enabled = env?.RADARMATRIX_DURABLE_EXECUTION_ENABLED === "true" &&
      typeof env.RADARMATRIX_DURABLE_EXECUTION_URL === "string" &&
      env.RADARMATRIX_DURABLE_EXECUTION_URL.length > 0 &&
      typeof env.RADARMATRIX_DURABLE_EXECUTION_SECRET === "string" &&
      env.RADARMATRIX_DURABLE_EXECUTION_SECRET.length >= 32;
    this.endpoint = (env?.RADARMATRIX_DURABLE_EXECUTION_URL || "").replace(/\/$/, "") + "/internal/executions";
    this.secret = env?.RADARMATRIX_DURABLE_EXECUTION_SECRET || "";
    this.fetcher = fetcher;
  }

  async createOrReplay(input: CreateExecutionInput): Promise<{
    readonly status: "COMMITTED" | "ROLLED_BACK" | "COMMIT_UNKNOWN" | "CONFLICT" | "STORAGE_UNAVAILABLE";
    readonly value?: CreateExecutionResult;
    readonly execution_id?: string;
    readonly conflict_code?: string;
    readonly reason?: string;
  }> {
    if (!this.enabled) return { status: "STORAGE_UNAVAILABLE", reason: "remote_durable_execution_not_configured" };

    const body = JSON.stringify({ execution: input });
    const timestamp = String(Date.now());
    const signature = createHmac("sha256", this.secret).update(timestamp + "." + body).digest("hex");
    try {
      const response = await this.fetcher(this.endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "x-radar-timestamp": timestamp,
          "x-radar-signature": "v1=" + signature,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        return {
          status: response.status === 409 ? "CONFLICT" : "STORAGE_UNAVAILABLE",
          reason: "durable_execution_worker_rejected_request",
        };
      }
      const result = await response.json() as {
        status?: string; execution_id?: string; value?: CreateExecutionResult;
        conflict_code?: string; reason?: string;
      };
      const allowed = new Set(["COMMITTED", "ROLLED_BACK", "COMMIT_UNKNOWN", "CONFLICT", "STORAGE_UNAVAILABLE"]);
      if (!result || typeof result.status !== "string" || !allowed.has(result.status)) {
        return { status: "STORAGE_UNAVAILABLE", reason: "invalid_durable_execution_worker_response" };
      }
      return result as {
        status: "COMMITTED" | "ROLLED_BACK" | "COMMIT_UNKNOWN" | "CONFLICT" | "STORAGE_UNAVAILABLE";
        value?: CreateExecutionResult; execution_id?: string; conflict_code?: string; reason?: string;
      };
    } catch {
      return { status: "COMMIT_UNKNOWN", reason: "durable_execution_worker_outcome_unknown" };
    }
  }
}
