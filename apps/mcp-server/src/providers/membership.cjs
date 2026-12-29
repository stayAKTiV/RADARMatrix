/**
 * RADARMatrix Development Membership Provider
 * Version: 0.9
 *
 * Development-only workspace membership implementation.
 *
 * SECURITY PRINCIPLE:
 * Membership must fail closed.
 *
 * A caller is a member of a workspace ONLY when the
 * configured membership map explicitly contains that
 * caller and workspace.
 *
 * This provider must be replaced by a durable production
 * membership repository before production deployment.
 */

class DevelopmentMembershipProvider {
  constructor(options = {}) {
    this.members = normalizeMembers(options.members);
    this.roles = normalizeRoles(options.roles);
  }

  /**
   * Determine whether a caller explicitly belongs
   * to the requested workspace.
   *
   * SECURITY:
   * - Missing caller => false
   * - Missing workspace => false
   * - Unknown caller => false
   * - Unknown workspace => false
   * - No wildcard/fallback access
   */
  isMember(callerId, workspaceId) {
    if (
      typeof callerId !== "string" ||
      callerId.trim() === ""
    ) {
      return false;
    }

    if (
      typeof workspaceId !== "string" ||
      workspaceId.trim() === ""
    ) {
      return false;
    }

    const workspaces =
      this.members.get(callerId);

    if (!workspaces) {
      return false;
    }

    return workspaces.has(workspaceId);
  }

  /**
   * Return the authoritative role for this exact caller/workspace pair.
   * Role data is configured independently from authentication claims.
   * Unknown, non-member, or malformed entries fail closed.
   */
  getRole(callerId, workspaceId) {
    if (!this.isMember(callerId, workspaceId)) return null;
    const workspaceRoles = this.roles.get(callerId);
    return workspaceRoles?.get(workspaceId) || null;
  }

  /**
   * Return the explicitly configured workspaces
   * for a caller.
   *
   * This is useful for diagnostics and tests.
   *
   * The returned array is a copy so callers cannot
   * mutate provider state.
   */
  getWorkspaces(callerId) {
    const workspaces =
      this.members.get(callerId);

    if (!workspaces) {
      return [];
    }

    return Array.from(workspaces);
  }

  /**
   * Return whether the provider contains a caller.
   */
  hasCaller(callerId) {
    return this.members.has(callerId);
  }

  /**
   * Return a safe diagnostic snapshot.
   *
   * This intentionally exposes membership identifiers
   * only. No credentials or authentication material
   * should ever be stored here.
   */
  snapshot() {
    const result = {};

    for (
      const [callerId, workspaces]
      of this.members.entries()
    ) {
      result[callerId] =
        Array.from(workspaces);
    }

    return result;
  }
}

/**
 * Normalize the development membership configuration.
 *
 * Supported input:
 *
 * {
 *   admin_123: ["w_dev"],
 *   editor_456: ["w_dev"],
 * }
 *
 * Invalid entries are ignored rather than creating
 * implicit access.
 */
function normalizeMembers(input) {
  const members = new Map();

  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input)
  ) {
    return members;
  }

  for (
    const [callerId, workspaceIds]
    of Object.entries(input)
  ) {
    if (
      typeof callerId !== "string" ||
      callerId.trim() === ""
    ) {
      continue;
    }

    if (!Array.isArray(workspaceIds)) {
      continue;
    }

    const validWorkspaceIds =
      new Set(
        workspaceIds.filter(
          (workspaceId) =>
            typeof workspaceId ===
              "string" &&
            workspaceId.trim() !== "",
        ),
      );

    if (validWorkspaceIds.size > 0) {
      members.set(
        callerId,
        validWorkspaceIds,
      );
    }
  }

  return members;
}

/**
 * Normalize authoritative development roles. Each role is bound to an
 * explicit caller/workspace membership; no role is inferred from token claims.
 */
function normalizeRoles(input) {
  const roles = new Map();
  if (!input || typeof input !== "object" || Array.isArray(input)) return roles;
  for (const [callerId, workspaceMap] of Object.entries(input)) {
    if (!callerId || !workspaceMap || typeof workspaceMap !== "object" || Array.isArray(workspaceMap)) continue;
    const normalized = new Map();
    for (const [workspaceId, role] of Object.entries(workspaceMap)) {
      if (typeof workspaceId === "string" && workspaceId.trim() &&
          ["viewer", "contributor", "editor", "admin"].includes(role)) {
        normalized.set(workspaceId, role);
      }
    }
    if (normalized.size) roles.set(callerId, normalized);
  }
  return roles;
}

function defaultDevelopmentMembershipRoles() {
  return {
    admin_123: { w_dev: "admin" },
    editor_456: { w_dev: "editor" },
    contributor_789: { w_dev: "contributor" },
    viewer_000: { w_dev: "viewer" },
  };
}

/**
 * Default development membership fixture.
 *
 * TEST FIXTURES ONLY — must never be used as production membership.
 *
 * Explicit, fail-closed map: the four development principals are
 * members of the development workspace "w_dev" ONLY. Unknown callers
 * and unknown workspaces are members of nothing. No wildcard or
 * fallback membership exists.
 */
function defaultDevelopmentMembership() {
  return {
    admin_123: ["w_dev"],
    editor_456: ["w_dev"],
    contributor_789: ["w_dev"],
    viewer_000: ["w_dev"],
  };
}

module.exports = {
  DevelopmentMembershipProvider,
  normalizeMembers,
  normalizeRoles,
  defaultDevelopmentMembership,
  defaultDevelopmentMembershipRoles,
};