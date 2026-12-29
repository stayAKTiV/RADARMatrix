import { randomUUID } from "node:crypto";
import type {
  CreateExecutionInput,
  CreateExecutionResult,
} from "../../../../../packages/contracts/index.d.ts";
import type { D1DurableExecutionRuntime } from "./d1-runtime.ts";
import { TOOL_REGISTRY } from "../../chatgpt-app-contract.ts";

/**
 * This context must be the object produced by the MCP gateway AFTER
 * authentication, membership isolation, and authorization have passed.
 * Never construct it from request JSON or headers.
 */
export interface GatewayAuthenticatedPrincipal {
  readonly caller_id: string;
  readonly caller_roles: readonly string[];
  readonly caller_scopes?: readonly string[];
  readonly workspace_id: string;
}

export interface MembershipAuthority {
  isMember(callerId: string, workspaceId: string): boolean;
  getRole(callerId: string, workspaceId: string): string | null;
}

export interface GatewayDurableExecutionInput {
  readonly idempotency_key: string;
  readonly tool: string;
  readonly action: string;
  readonly resource_fingerprint: string;
  readonly request_fingerprint: string;
}

export type GatewayDurableExecutionResult =
  | { readonly status: "DENIED"; readonly reason: string }
  | { readonly status: "UNAVAILABLE"; readonly reason: string }
  | { readonly status: "COMMITTED" | "ROLLED_BACK" | "COMMIT_UNKNOWN" | "CONFLICT" | "STORAGE_UNAVAILABLE";
      readonly execution_id?: string;
      readonly value?: CreateExecutionResult;
      readonly conflict_code?: string;
      readonly reason?: string };

/**
 * Authenticated composition boundary for durable execution.
 *
 * - Requires the gateway's post-authentication principal.
 * - Re-checks explicit workspace membership and membership-derived role.
 * - Requires an explicit write/admin OAuth scope (absence is denial).
 * - Accepts only registered write tools.
 * - Derives actor/workspace/execution IDs server-side; caller input cannot
 *   override the authenticated actor or workspace.
 * - Records an execution intent only. It does not claim approval, dispatch,
 *   or invoke a provider.
 */
export async function createGatewayAuthorizedExecution(
  runtime: Pick<D1DurableExecutionRuntime, "enabled" | "createOrReplay">,
  membership: MembershipAuthority,
  principal: GatewayAuthenticatedPrincipal,
  input: GatewayDurableExecutionInput,
): Promise<GatewayDurableExecutionResult> {
  if (!runtime || runtime.enabled !== true) {
    return { status: "UNAVAILABLE", reason: "durable_execution_disabled" };
  }

  if (!principal ||
      typeof principal.caller_id !== "string" || !principal.caller_id.trim() ||
      typeof principal.workspace_id !== "string" || !principal.workspace_id.trim()) {
    return { status: "DENIED", reason: "authenticated_principal_required" };
  }

  if (!membership ||
      !membership.isMember(principal.caller_id, principal.workspace_id)) {
    return { status: "DENIED", reason: "workspace_membership_required" };
  }

  const role = membership.getRole(principal.caller_id, principal.workspace_id);
  if (!role || !principal.caller_roles.includes(role)) {
    return { status: "DENIED", reason: "membership_role_mismatch" };
  }

  if (!input || typeof input !== "object") {
    return { status: "DENIED", reason: "execution_input_required" };
  }
  const tool = TOOL_REGISTRY[input.tool];
  if (!tool || tool.is_write_operation !== true) {
    return { status: "DENIED", reason: "registered_write_tool_required" };
  }
  const roleLevels: Record<string, number> = {
    viewer: 1, contributor: 2, editor: 3, admin: 100,
  };
  const callerLevel = roleLevels[role] || 0;
  const requiredLevel = roleLevels[tool.required_role] || Number.POSITIVE_INFINITY;
  if (callerLevel < requiredLevel) {
    return { status: "DENIED", reason: "tool_role_requirement_not_met" };
  }

  // Match the gateway's exact scope policy for this tool.
  const requiredScope = tool.required_role === "admin" ? "radar.admin" : "radar.write";
  if (!(principal.caller_scopes || []).includes(requiredScope)) {
    return { status: "DENIED", reason: "required_tool_scope_missing" };
  }

  const fields = [
    input.idempotency_key,
    input.action,
    input.resource_fingerprint,
    input.request_fingerprint,
  ];
  if (fields.some((value) => typeof value !== "string" || !value.trim() || value.length > 512)) {
    return { status: "DENIED", reason: "invalid_execution_identity" };
  }

  const createInput: CreateExecutionInput = {
    execution_id: randomUUID(),
    workspace_id: principal.workspace_id,
    actor_id: principal.caller_id,
    idempotency_key: input.idempotency_key,
    tool: input.tool,
    action: input.action,
    resource_fingerprint: input.resource_fingerprint,
    request_fingerprint: input.request_fingerprint,
  };

  return runtime.createOrReplay(createInput);
}
