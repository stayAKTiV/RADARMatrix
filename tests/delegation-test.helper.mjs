import { createTrustedActorContext } from "../apps/mcp-server/src/auth/delegation.ts";
import { setMembershipState } from "./server-authority.helper.mjs";

export const NOW = 1_000_000;
export const W = "w_prod";
export const ACTOR = "user_editor";
export const AGENT = "agent_specialist_1";

export function trustedActor(role, opts) {
  const o = opts || {};
  setMembershipState({
    actor: o.actor || ACTOR,
    workspace: o.workspace || W,
    role,
    rawRole: o.rawRole,
    isMember: o.isMember,
    getRole: o.getRole,
  });
  return createTrustedActorContext({
    caller_id: o.actor || ACTOR,
    workspace_id: o.workspace || W,
  });
}

export function createBaseGrantInput(options) {
  const o = options || {};
  return function baseGrantInput(overrides) {
    return Object.assign(
      {
        grant_id: o.grantId || "grant_1",
        agent_id: o.agentId || AGENT,
        allowed_tools: o.allowedTools || ["radar.search"],
        allowed_actions: ["read"],
        ttl_seconds: 600,
        max_uses: o.maxUses === undefined ? 1 : o.maxUses,
        actor: trustedActor("editor"),
      },
      overrides || {},
    );
  };
}

export function baseCheck(overrides) {
  return Object.assign(
    { agent_id: AGENT, workspace_id: W, tool: "radar.search", action: "read" },
    overrides || {},
  );
}
