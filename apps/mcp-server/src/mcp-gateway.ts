/**
 * RADARMatrix MCP Gateway
 * Version: 0.9
 *
 * Security-hardened development gateway.
 *
 * Execution pipeline:
 *
 * REQUEST
 *   ↓
 * REQUEST VALIDATION
 *   ↓
 * AUTHENTICATION
 *   ↓
 * WORKSPACE MEMBERSHIP
 *   ↓
 * AUTHORIZATION
 *   ↓
 * TOOL EXECUTION
 *   ↓
 * AUDIT
 *   ↓
 * RESPONSE VALIDATION
 *
 * IMPORTANT:
 * This remains a development/foundation gateway.
 * Production authentication must use verified OAuth/OIDC tokens.
 *
 * M1a (2026-11-01):
 * - Converted to ESM imports/exports (the package declares
 *   "type": "module"). Provider implementations remain CommonJS
 *   (.cjs) behind ESM re-export wrappers. Security semantics are
 *   unchanged: strict, fail-closed, allowlist-only.
 * - The development membership provider is now wired with an
 *   explicit development membership fixture. Still fail-closed.
 * - M1a follow-up (Finding A): RADARMATRIX_RUNTIME_MODE=production
 *   fails closed — development providers are wired with EMPTY
 *   registries, so development identities can never authenticate
 *   production requests.
 *
 * M2 (owner-approved, 2026-11-01):
 * - RADARMATRIX_RUNTIME_MODE=production now wires REAL production
 *   authentication when the complete production auth configuration
 *   is present: Ed25519-signed gateway tokens verified by
 *   ProductionAuthenticationProvider, plus a durable, explicit
 *   FileMembershipProvider. Identity comes ONLY from a verified
 *   token subject; roles come ONLY from the membership record.
 * - ANY incomplete production configuration still fails closed
 *   (empty registries — nothing authenticates). There is no
 *   permissive fallback in any mode.
 * - OAuth/OIDC issuer integration (external identity provider)
 *   remains M3 work; this gateway trusts only tokens signed by the
 *   configured control-plane key.
 *
 * M2.2 (owner-directed security correction, 2026-11-04):
 * - Runtime mode is now TRI-MODE and FAIL-CLOSED:
 *   - "development" (exact): deterministic development fixtures.
 *   - "test" (exact): the same deterministic development fixtures,
 *     for the automated test suites (documented test fixtures —
 *     never a production identity source).
 *   - "production" (exact): production chain only when the COMPLETE
 *     production auth configuration is present; otherwise EMPTY
 *     registries (fail closed).
 *   - Anything else — unset, misspelled, empty, unknown — yields
 *     "fail_closed": EMPTY registries on BOTH gates. No request can
 *     authenticate; no request is a member of any workspace. The
 *     previous behavior (silent fallback to development) is a
 *     vulnerability and is gone. Never again can an unset or
 *     misspelled runtime variable silently activate development
 *     identities.
 */

import { createHash } from "node:crypto";
import { createGatewayAuthorizedExecution } from "./runtime/durable-execution/gateway-composition.ts";

interface MCPRequest {
  tool: string;
  params: Record<string, any>;
  context?: {
    caller_id?: string;
    workspace_id?: string;
    request_id?: string;
    timestamp?: string;
    token?: string;
  };
}

interface MCPResponse {
  success: boolean;
  data?: Record<string, any>;
  error?: {
    code: string;
    message: string;
    status: number;
  };
  metadata?: {
    request_id: string;
    timestamp: string;
    execution_time_ms: number;
  };
}

interface AuthenticatedRequest {
  caller_id: string;
  caller_roles: string[];
  caller_scopes?: string[];
  workspace_id: string;
  request_id: string;
  timestamp: string;
  tool: string;
  params: Record<string, any>;
}

interface AuditEvent {
  operation: string;
  caller_id: string;
  workspace_id: string;
  tool: string;
  timestamp: string;
  is_write: boolean;
  success: boolean;
  error_code?: string;
}

/**
 * Development providers.
 *
 * Production replacements must preserve these interfaces.
 */
import {
  DevelopmentAuthenticationProvider,
} from "./providers/authentication.cjs";

import {
  DefaultAuthorizationProvider,
} from "./providers/authorization.cjs";

import {
  DevelopmentMembershipProvider,
  defaultDevelopmentMembership,
  defaultDevelopmentMembershipRoles,
} from "./providers/membership.cjs";

/**
 * M2 production authentication chain (owner-approved architecture).
 */
import {
  ProductionAuthenticationProvider,
  isProductionAuthConfigured,
} from "./auth/production-authentication.ts";
import { createFileTokenDenylist } from "./auth/token-service.ts";

import {
  FileMembershipProvider,
} from "./providers/membership-file.js";

import {
  TOOL_REGISTRY,
} from "./chatgpt-app-contract.ts";

import {
  getAgentDirectory,
  planTask,
} from "./runtime/agent-routing.cjs";

/**
 * Runtime mode (M2.2 security correction — fail closed by default).
 *
 * The gateway recognizes EXACTLY three runtime modes. Anything else
 * — including an unset, empty, misspelled, or unknown value — is
 * treated as an UNKNOWN runtime environment and fails closed:
 * empty registries on both the authentication and the membership
 * gates. Development identities can never activate silently.
 *
 * - "production": the gateway enforces production identity. When
 *   the complete production auth configuration is present, the M2
 *   chain (token verification + durable membership) is wired.
 *   With ANY incomplete configuration the gateway FAILS CLOSED:
 *   the development principal registry and the development
 *   membership fixture are NEVER wired. No request can
 *   authenticate, and no request can be a member of any workspace.
 * - "development": deterministic development fixtures (explicitly
 *   requested, for local development only).
 * - "test": the same deterministic development fixtures, for the
 *   automated test suites. Documented TEST fixtures — a test run
 *   must set its mode explicitly; it never inherits a default.
 */
type RuntimeMode =
  | "development"
  | "test"
  | "production"
  | "fail_closed";

const REQUESTED_RUNTIME_MODE = process.env.RADARMATRIX_RUNTIME_MODE;

const runtimeMode: RuntimeMode =
  REQUESTED_RUNTIME_MODE === "production"
    ? "production"
    : REQUESTED_RUNTIME_MODE === "development"
      ? "development"
      : REQUESTED_RUNTIME_MODE === "test"
        ? "test"
        : "fail_closed";

/**
 * Fixtures (development or test) are active ONLY when the mode was
 * requested EXPLICITLY and EXACTLY. In "fail_closed" and in every
 * not-fully-configured "production" state, both gates are empty.
 */
const fixturesActive =
  runtimeMode === "development" || runtimeMode === "test";

function getRuntimeMode(): RuntimeMode {
  return runtimeMode;
}

/**
 * M2 production wiring (owner-approved).
 *
 * The production chain is armed ONLY when BOTH hold:
 * 1. RADARMATRIX_RUNTIME_MODE=production (exact), and
 * 2. isProductionAuthConfigured confirms the COMPLETE set:
 *    RADARMATRIX_AUTH_PUBLIC_KEY, RADARMATRIX_TOKEN_ISSUER,
 *    RADARMATRIX_AUDIENCE, RADARMATRIX_MEMBERSHIP_FILE.
 *
 * ProductionAuthenticationProvider derives identity ONLY from the
 * verified Ed25519 token subject (matched against the request
 * context) and derives roles ONLY from the membership record.
 * FileMembershipProvider is an explicit, fail-closed map — no
 * wildcard membership, no fallback.
 */
const productionAuthConfigured =
  runtimeMode === "production" &&
  isProductionAuthConfigured(process.env);

const productionMembershipProvider = productionAuthConfigured
  ? new FileMembershipProvider({
      path: process.env.RADARMATRIX_MEMBERSHIP_FILE!,
    })
  : null;

/**
 * Defense in depth: in EVERY state that is not explicitly a
 * fixture mode (development/test) or a fully configured production
 * chain, BOTH gates are constructed with EMPTY explicit registries:
 * - authentication recognizes no identity at all, and
 * - membership contains no entry at all, so even a forged
 *   authenticated request could not pass workspace isolation.
 * This covers: production with missing/incomplete configuration,
 * AND the M2.2 fail_closed default (unset/misspelled/unknown mode).
 * Development and test modes keep the deterministic fixtures.
 */
const authProvider = productionAuthConfigured
  ? new ProductionAuthenticationProvider({
      publicKeyPem: process.env.RADARMATRIX_AUTH_PUBLIC_KEY!,
      issuer: (process.env.RADARMATRIX_TOKEN_ISSUER || process.env.RADARMATRIX_OAUTH_ISSUER)!,
      audience: process.env.RADARMATRIX_AUDIENCE!,
      membership: productionMembershipProvider!,
      denylist: createFileTokenDenylist(process.env.RADARMATRIX_OAUTH_STORE_FILE),
    })
  : fixturesActive
    ? new DevelopmentAuthenticationProvider()
    : new DevelopmentAuthenticationProvider({
        principals: {},
      });

const authorizationProvider =
  new DefaultAuthorizationProvider();

/**
 * Membership fixture.
 *
 * Production (fully configured): FileMembershipProvider — the
 * durable, explicit membership record. Unknown callers are members
 * of nothing; unknown workspaces are accessible to no one; unknown
 * roles are rejected at grant time.
 *
 * Production (incompletely configured) and fail_closed (unset,
 * misspelled, or unknown runtime mode): empty explicit map —
 * nothing is a member of anything (fail closed).
 *
 * Development/test mode: mirrors defaultDevelopmentPrincipals() —
 * the four development principals are explicit members of the
 * development workspace.
 *
 * In every mode this is a strict, fail-closed, explicit map.
 * No wildcard or fallback membership exists.
 */
const membershipProvider = productionAuthConfigured
  ? productionMembershipProvider
  : fixturesActive
    ? new DevelopmentMembershipProvider({
        members: defaultDevelopmentMembership(),
        roles: defaultDevelopmentMembershipRoles(),
      })
    : new DevelopmentMembershipProvider({
        members: {},
      });

/**
 * --------------------------------------------------------------------------
 * AUTHENTICATION
 * --------------------------------------------------------------------------
 */

function authenticate(
  request: MCPRequest,
): AuthenticatedRequest | null {
  const principal =
    authProvider.authenticate(request);

  if (!principal) {
    return null;
  }

  return {
    caller_id: principal.caller_id,
    caller_roles: principal.roles,
    caller_scopes: principal.caller_scopes,
    workspace_id: principal.workspace_id,
    request_id:
      principal.request_id ||
      generateRequestId(),
    timestamp:
      principal.timestamp ||
      new Date().toISOString(),
    tool: request.tool,
    params: request.params,
  };
}

/**
 * --------------------------------------------------------------------------
 * MEMBERSHIP / WORKSPACE ISOLATION
 * --------------------------------------------------------------------------
 *
 * Authentication answers:
 * "Who are you?"
 *
 * Membership answers:
 * "Are you allowed inside this workspace?"
 *
 * Workspace ID supplied by a request is NEVER treated as proof
 * of membership.
 */

function validateWorkspaceIsolation(
  request: AuthenticatedRequest,
): boolean {
  if (
    !request ||
    typeof request.caller_id !== "string" ||
    request.caller_id.trim() === ""
  ) {
    return false;
  }

  if (
    typeof request.workspace_id !== "string" ||
    request.workspace_id.trim() === ""
  ) {
    return false;
  }

  return membershipProvider.isMember(
    request.caller_id,
    request.workspace_id,
  );
}

/**
 * --------------------------------------------------------------------------
 * AUTHORIZATION
 * --------------------------------------------------------------------------
 */

function authorize(
  request: AuthenticatedRequest,
): boolean {
  const roleAuthorized = authorizationProvider.isAuthorized(
    request,
    TOOL_REGISTRY,
    request.tool,
  );
  if (!roleAuthorized) return false;
  const tool = TOOL_REGISTRY[request.tool];
  if (!tool) return false;
  // Reads retain compatibility with trusted legacy identities. Writes
  // require an explicit OAuth scope; missing scope is never write authority.
  if (!request.caller_scopes) return tool.is_write_operation !== true;
  const requiredScope = tool.required_role === "admin"
    ? "radar.admin"
    : tool.is_write_operation
      ? "radar.write"
      : "radar.read";
  return request.caller_scopes.includes(requiredScope);
}

/**
 * --------------------------------------------------------------------------
 * REQUEST VALIDATION
 * --------------------------------------------------------------------------
 */

function validateRequest(
  request: MCPRequest,
): string[] {
  const errors: string[] = [];

  if (
    !request ||
    typeof request !== "object"
  ) {
    return ["Invalid request"];
  }

  if (
    typeof request.tool !== "string" ||
    request.tool.trim() === ""
  ) {
    errors.push("Missing tool");
    return errors;
  }

  if (
    !request.params ||
    typeof request.params !== "object" ||
    Array.isArray(request.params)
  ) {
    errors.push(
      "Invalid params object",
    );
  }

  if (
    !request.context ||
    typeof request.context !== "object"
  ) {
    errors.push(
      "Missing request context",
    );
    return errors;
  }

  if (
    typeof request.context.caller_id !==
      "string" ||
    request.context.caller_id.trim() === ""
  ) {
    errors.push(
      "Missing caller_id in context",
    );
  }

  if (
    typeof request.context.workspace_id !==
      "string" ||
    request.context.workspace_id.trim() === ""
  ) {
    errors.push(
      "Missing workspace_id in context",
    );
  }

  const tool =
    TOOL_REGISTRY[request.tool];

  if (!tool) {
    errors.push(
      `Unknown tool: ${request.tool}`,
    );
    return errors;
  }

  const requiredFields =
    Array.isArray(
      tool.input_schema?.required,
    )
      ? tool.input_schema.required
      : [];

  for (const field of requiredFields) {
    if (
      !Object.prototype.hasOwnProperty.call(
        request.params,
        field,
      )
    ) {
      errors.push(
        `Missing required field: ${field}`,
      );
    }
  }

  /**
   * Prevent a request from silently operating on
   * a workspace different from its authenticated context.
   *
   * If a tool contains workspace_id in params,
   * it must equal the authenticated context.
   */
  if (
    Object.prototype.hasOwnProperty.call(
      request.params,
      "workspace_id",
    )
  ) {
    if (
      request.params.workspace_id !==
      request.context.workspace_id
    ) {
      errors.push(
        "Workspace mismatch between context and params",
      );
    }
  }

  return errors;
}

/**
 * --------------------------------------------------------------------------
 * RESPONSE VALIDATION
 * --------------------------------------------------------------------------
 */

function validateResponse(
  response: MCPResponse,
): boolean {
  if (
    !response ||
    typeof response !== "object"
  ) {
    return false;
  }

  if (
    typeof response.success !== "boolean"
  ) {
    return false;
  }

  if (!response.metadata) {
    return false;
  }

  if (
    typeof response.metadata.request_id !==
      "string" ||
    response.metadata.request_id.length ===
      0
  ) {
    return false;
  }

  if (
    typeof response.metadata.timestamp !==
      "string" ||
    response.metadata.timestamp.length ===
      0
  ) {
    return false;
  }

  if (
    typeof response.metadata
      .execution_time_ms !==
      "number"
  ) {
    return false;
  }

  if (response.error) {
    if (
      typeof response.error.code !==
        "string" ||
      typeof response.error.message !==
        "string" ||
      typeof response.error.status !==
        "number"
    ) {
      return false;
    }
  }

  return true;
}

/**
 * --------------------------------------------------------------------------
 * TOOL EXECUTION
 * --------------------------------------------------------------------------
 *
 * v0.9 still uses deterministic development implementations.
 *
 * The security pipeline is real.
 * The underlying persistence/retrieval layer remains a development
 * boundary until the production storage providers are connected.
 */

function executeTool(
  request: AuthenticatedRequest,
): Record<string, any> {
  switch (request.tool) {
    case "radar.search":
      return {
        results: [],
        total: 0,
      };

    case "radar.recall":
      return {
        decisions: [],
        memories: [],
      };

    case "radar.get_context":
      return {
        workspace_id:
          request.workspace_id,
        config: {},
        entities: [],
      };

    case "radar.list_agents":
      return {
        ...getAgentDirectory(request.params.category),
        workspace_id: request.workspace_id,
      };

    case "radar.plan_task":
      return {
        ...planTask(request.params.goal, request.params.category),
        workspace_id: request.workspace_id,
      };

    case "radar.browser_automation":
      return {
        status: "approval_required",
        action: request.params.action,
        approval_required: true,
        executed: false,
        reason: "Browser automation is approval-gated; the workstation Chromium host adapter executes it after approval.",
        workspace_id: request.workspace_id,
      };

    case "radar.get_project":
      return {
        project_id:
          request.params.project_id,
        name: "Project",
        entities: [],
      };

    case "radar.get_entity":
      return {
        entity_id:
          request.params.entity_id,
        type: "entity",
        data: {},
      };

    case "radar.remember":
      return {
        memory_id: generateId(),
        recorded_at:
          new Date().toISOString(),
      };

    case "radar.record_decision":
      return {
        decision_id: generateId(),
        recorded_at:
          new Date().toISOString(),
      };

    default:
      throw new GatewayError(
        "UNKNOWN_TOOL",
        `Unknown tool: ${request.tool}`,
        404,
      );
  }
}

/**
 * --------------------------------------------------------------------------
 * AUDIT
 * --------------------------------------------------------------------------
 */

function auditOperation(
  event: AuditEvent,
): void {
  /**
   * Development implementation:
   * write operations are logged.
   *
   * Production:
   * append-only durable audit storage.
   */
  if (event.is_write) {
    const status = event.success
      ? "SUCCESS"
      : `FAILED(${event.error_code || "UNKNOWN"})`;

    console.log(
      `[AUDIT] ${event.operation} | ` +
        `${event.caller_id}@${event.workspace_id} | ` +
        `${event.tool} | ${status}`,
    );
  }
}

/**
 * --------------------------------------------------------------------------
 * GATEWAY REQUEST HANDLER
 * --------------------------------------------------------------------------
 */

function handleRequest(
  request: MCPRequest,
): MCPResponse {
  const startedAt = Date.now();

  const requestId =
    request?.context?.request_id ||
    generateRequestId();

  const timestamp =
    new Date().toISOString();

  /**
   * 1. Validate request shape.
   */
  const validationErrors =
    validateRequest(request);

  if (validationErrors.length > 0) {
    return buildErrorResponse(
      requestId,
      timestamp,
      startedAt,
      "INVALID_REQUEST",
      validationErrors.join("; "),
      400,
    );
  }

  /**
   * 2. Authenticate.
   */
  const authenticated =
    authenticate(request);

  if (!authenticated) {
    return buildErrorResponse(
      requestId,
      timestamp,
      startedAt,
      "UNAUTHENTICATED",
      "Authentication failed",
      401,
    );
  }

  /**
   * 3. Verify workspace membership.
   */
  if (
    !validateWorkspaceIsolation(
      authenticated,
    )
  ) {
    const isWrite =
      isWriteOperation(
        authenticated.tool,
      );

    auditOperation({
      operation:
        "workspace_membership_check",
      caller_id:
        authenticated.caller_id,
      workspace_id:
        authenticated.workspace_id,
      tool: authenticated.tool,
      timestamp:
        new Date().toISOString(),
      is_write: isWrite,
      success: false,
      error_code:
        "WORKSPACE_FORBIDDEN",
    });

    return buildErrorResponse(
      authenticated.request_id,
      authenticated.timestamp,
      startedAt,
      "WORKSPACE_FORBIDDEN",
      "Caller is not a member of the requested workspace",
      403,
    );
  }

  /**
   * 4. Authorize tool.
   */
  if (!authorize(authenticated)) {
    const isWrite =
      isWriteOperation(
        authenticated.tool,
      );

    auditOperation({
      operation:
        "authorization_check",
      caller_id:
        authenticated.caller_id,
      workspace_id:
        authenticated.workspace_id,
      tool: authenticated.tool,
      timestamp:
        new Date().toISOString(),
      is_write: isWrite,
      success: false,
      error_code:
        "FORBIDDEN",
    });

    return buildErrorResponse(
      authenticated.request_id,
      authenticated.timestamp,
      startedAt,
      "FORBIDDEN",
      "Caller is not authorized to invoke this tool",
      403,
    );
  }

  /**
   * 5. Execute.
   */
  const isWrite =
    isWriteOperation(
      authenticated.tool,
    );

  try {
    const data =
      executeTool(authenticated);

    /**
     * 6. Audit successful write operations.
     */
    auditOperation({
      operation:
        "tool_execution",
      caller_id:
        authenticated.caller_id,
      workspace_id:
        authenticated.workspace_id,
      tool: authenticated.tool,
      timestamp:
        new Date().toISOString(),
      is_write: isWrite,
      success: true,
    });

    /**
     * 7. Construct response.
     */
    const response: MCPResponse = {
      success: true,
      data,
      metadata: {
        request_id:
          authenticated.request_id,
        timestamp:
          new Date().toISOString(),
        execution_time_ms:
          Date.now() - startedAt,
      },
    };

    /**
     * 8. Validate response before returning.
     */
    if (!validateResponse(response)) {
      return buildErrorResponse(
        authenticated.request_id,
        authenticated.timestamp,
        startedAt,
        "INVALID_RESPONSE",
        "Gateway generated an invalid response",
        500,
      );
    }

    return response;
  } catch (error) {
    const gatewayError =
      normalizeError(error);

    auditOperation({
      operation:
        "tool_execution",
      caller_id:
        authenticated.caller_id,
      workspace_id:
        authenticated.workspace_id,
      tool: authenticated.tool,
      timestamp:
        new Date().toISOString(),
      is_write: isWrite,
      success: false,
      error_code:
        gatewayError.code,
    });

    return buildErrorResponse(
      authenticated.request_id,
      authenticated.timestamp,
      startedAt,
      gatewayError.code,
      gatewayError.message,
      gatewayError.status,
    );
  }
}

/**
 * Async write path used by the MCP server when durable execution is enabled.
 * It repeats the gateway's full trust pipeline, then creates a durable intent.
 * No provider is invoked and no approval is implied by a committed intent.
 */
async function handleDurableWriteRequest(
  request: MCPRequest,
  runtime: Parameters<typeof createGatewayAuthorizedExecution>[0],
): Promise<MCPResponse> {
  const startedAt = Date.now();
  const requestId = request?.context?.request_id || generateRequestId();
  const timestamp = new Date().toISOString();
  const validationErrors = validateRequest(request);
  if (validationErrors.length > 0) {
    return buildErrorResponse(requestId, timestamp, startedAt, "INVALID_REQUEST", validationErrors.join("; "), 400);
  }

  const authenticated = authenticate(request);
  if (!authenticated) {
    return buildErrorResponse(requestId, timestamp, startedAt, "UNAUTHENTICATED", "Authentication failed", 401);
  }
  if (!validateWorkspaceIsolation(authenticated)) {
    auditOperation({
      operation: "workspace_membership_check", caller_id: authenticated.caller_id,
      workspace_id: authenticated.workspace_id, tool: authenticated.tool,
      timestamp: new Date().toISOString(), is_write: true, success: false,
      error_code: "WORKSPACE_FORBIDDEN",
    });
    return buildErrorResponse(authenticated.request_id, authenticated.timestamp, startedAt,
      "WORKSPACE_FORBIDDEN", "Caller is not a member of the requested workspace", 403);
  }
  if (!authorize(authenticated)) {
    auditOperation({
      operation: "authorization_check", caller_id: authenticated.caller_id,
      workspace_id: authenticated.workspace_id, tool: authenticated.tool,
      timestamp: new Date().toISOString(), is_write: true, success: false,
      error_code: "FORBIDDEN",
    });
    return buildErrorResponse(authenticated.request_id, authenticated.timestamp, startedAt,
      "FORBIDDEN", "Caller is not authorized to invoke this tool", 403);
  }

  const canonicalRequest = JSON.stringify({ tool: authenticated.tool, params: authenticated.params });
  const hash = (value: string) => createHash("sha256").update(value).digest("hex");
  const result = await createGatewayAuthorizedExecution(
    runtime,
    membershipProvider!,
    {
      caller_id: authenticated.caller_id,
      caller_roles: authenticated.caller_roles,
      caller_scopes: authenticated.caller_scopes,
      workspace_id: authenticated.workspace_id,
    },
    {
      idempotency_key: hash([
        authenticated.caller_id, authenticated.workspace_id, authenticated.tool, canonicalRequest,
      ].join("\\n")),
      tool: authenticated.tool,
      action: authenticated.tool.slice("radar.".length) + ".request",
      resource_fingerprint: hash(authenticated.workspace_id + ":" + authenticated.tool),
      request_fingerprint: hash(canonicalRequest),
    },
  );

  if (result.status !== "COMMITTED") {
    const denied = result.status === "DENIED";
    const conflict = result.status === "CONFLICT";
    const code = denied ? "DURABLE_EXECUTION_DENIED"
      : conflict ? "DURABLE_EXECUTION_CONFLICT" : "DURABLE_EXECUTION_UNAVAILABLE";
    const status = denied ? 403 : conflict ? 409 : 503;
    auditOperation({
      operation: "durable_execution_intent", caller_id: authenticated.caller_id,
      workspace_id: authenticated.workspace_id, tool: authenticated.tool,
      timestamp: new Date().toISOString(), is_write: true, success: false, error_code: code,
    });
    return buildErrorResponse(authenticated.request_id, authenticated.timestamp, startedAt,
      code, "Durable execution could not safely record this request", status);
  }

  auditOperation({
    operation: "durable_execution_intent", caller_id: authenticated.caller_id,
    workspace_id: authenticated.workspace_id, tool: authenticated.tool,
    timestamp: new Date().toISOString(), is_write: true, success: true,
  });
  const response: MCPResponse = {
    success: true,
    data: {
      status: "intent_recorded",
      execution_id: result.execution_id,
      approval_required: true,
      executed: false,
      message: "Durable execution intent recorded. No provider action has been dispatched.",
    },
    metadata: {
      request_id: authenticated.request_id,
      timestamp: new Date().toISOString(),
      execution_time_ms: Date.now() - startedAt,
    },
  };
  return validateResponse(response)
    ? response
    : buildErrorResponse(authenticated.request_id, authenticated.timestamp, startedAt,
        "INVALID_RESPONSE", "Gateway generated an invalid response", 500);
}

/**
 * --------------------------------------------------------------------------
 * HELPERS
 * --------------------------------------------------------------------------
 */

function isWriteOperation(
  toolName: string,
): boolean {
  const tool =
    TOOL_REGISTRY[toolName];

  return Boolean(
    tool &&
      tool.is_write_operation === true,
  );
}

function buildErrorResponse(
  requestId: string,
  timestamp: string,
  startedAt: number,
  code: string,
  message: string,
  status: number,
): MCPResponse {
  const response: MCPResponse = {
    success: false,
    error: {
      code,
      message,
      status,
    },
    metadata: {
      request_id: requestId,
      timestamp,
      execution_time_ms:
        Date.now() - startedAt,
    },
  };

  /**
   * Defensive validation.
   *
   * If this itself fails, return the same shape rather than
   * exposing an exception or sensitive internal information.
   */
  if (!validateResponse(response)) {
    return {
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message:
          "Unable to construct a valid gateway response",
        status: 500,
      },
      metadata: {
        request_id: requestId,
        timestamp:
          new Date().toISOString(),
        execution_time_ms:
          Date.now() - startedAt,
      },
    };
  }

  return response;
}

function generateRequestId(): string {
  return (
    `req_${Date.now()}_` +
    Math.random()
      .toString(36)
      .slice(2, 11)
  );
}

function generateId(): string {
  return (
    `id_${Date.now()}_` +
    Math.random()
      .toString(36)
      .slice(2, 11)
  );
}

class GatewayError extends Error {
  code: string;
  status: number;

  constructor(
    code: string,
    message: string,
    status: number,
  ) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
    this.status = status;
  }
}

function normalizeError(
  error: unknown,
): {
  code: string;
  message: string;
  status: number;
} {
  if (error instanceof GatewayError) {
    return {
      code: error.code,
      message: error.message,
      status: error.status,
    };
  }

  if (
    error &&
    typeof error === "object" &&
    "name" in error &&
    error.name === "TaskRoutingError" &&
    "code" in error &&
    "status" in error
  ) {
    return {
      code: String(error.code),
      message: error instanceof Error ? error.message : "Invalid routing request",
      status: Number(error.status),
    };
  }

  /**
   * Never expose arbitrary internal exception messages
   * to the external caller.
   */
  return {
    code: "INTERNAL_ERROR",
    message: "Tool execution failed",
    status: 500,
  };
}

/**
 * --------------------------------------------------------------------------
 * EXPORTS
 * --------------------------------------------------------------------------
 */

export {
  authenticate,
  authorize,
  validateWorkspaceIsolation,
  validateRequest,
  validateResponse,
  executeTool,
  auditOperation,
  handleRequest,
  handleDurableWriteRequest,
  isWriteOperation,
  generateRequestId,
  generateId,
  GatewayError,
  getRuntimeMode,
};
