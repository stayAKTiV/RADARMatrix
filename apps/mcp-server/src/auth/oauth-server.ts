import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  issueGatewayToken,
  verifyGatewayToken,
  createTokenDenylist,
} from "./token-service.ts";
import { FileMembershipProvider } from "../providers/membership-file.js";
import { createRateLimiter } from "./rate-limit.ts";

const CODE_TTL_SECONDS = 300;
const ACCESS_TTL_SECONDS = 3600;
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
const MAX_BODY_BYTES = 64 * 1024;

export interface OAuthClientConfig {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  agent_id: string;
  workspace_id: string;
  scopes: string[];
}

export interface OAuthConfig {
  issuer: string;
  resource: string;
  audience: string;
  privateKeyPem: string;
  publicKeyPem: string;
  membershipFile: string;
  storeFile: string;
  clients: OAuthClientConfig[];
  now?: () => number;
  rateLimit?: { windowMs?: number; maxRequests?: number; maxKeys?: number };
}

interface AuthorizationRecord {
  id: string;
  client_id: string;
  redirect_uri: string;
  scope: string;
  state?: string;
  code_challenge: string;
  code_challenge_method: "S256";
  resource?: string;
  createdAt: number;
  expiresAt: number;
  used: boolean;
  codeHash?: string;
  consentHash?: string;
}

interface StoredGrant {
  id: string;
  client_id: string;
  agent_id: string;
  workspace_id: string;
  scope: string;
  refreshTokenHash: string;
  accessTokenJTIs: string[];
  createdAt: number;
  expiresAt: number;
  revoked: boolean;
}

interface OAuthStore {
  authorizationRequests: Record<string, AuthorizationRecord>;
  grants: Record<string, StoredGrant>;
  revokedAccessTokens: string[];
}

function emptyStore(): OAuthStore {
  return { authorizationRequests: {}, grants: {}, revokedAccessTokens: [] };
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

function nowSeconds(config: OAuthConfig): number {
  return config.now ? Math.floor(config.now()) : Math.floor(Date.now() / 1000);
}

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid OAuth store ${label}`);
  }
  return value as Record<string, unknown>;
}

function loadStore(file: string): OAuthStore {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyStore();
    throw error;
  }
  const parsed: unknown = JSON.parse(text);
  const root = objectValue(parsed, "root");
  const authorizationRequests = objectValue(root.authorizationRequests || {}, "authorizationRequests");
  const grants = objectValue(root.grants || {}, "grants");
  const revoked = root.revokedAccessTokens || [];
  if (!Array.isArray(revoked) || revoked.some((value) => typeof value !== "string")) {
    throw new Error("Invalid OAuth store revokedAccessTokens");
  }
  for (const value of Object.values(authorizationRequests)) objectValue(value, "authorization request");
  for (const value of Object.values(grants)) objectValue(value, "grant");
  return {
    authorizationRequests: authorizationRequests as unknown as Record<string, AuthorizationRecord>,
    grants: grants as unknown as Record<string, StoredGrant>,
    revokedAccessTokens: [...revoked] as string[],
  };
}

function persistStore(file: string, store: OAuthStore): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`;
  const payload = JSON.stringify(store, null, 2);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, "wx", 0o600);
    writeFileSync(descriptor, payload, { encoding: "utf8" });
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, file);
  } catch (error) {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { }
    }
    try { unlinkSync(temporary); } catch { }
    throw error;
  }
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    pragma: "no-cache",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { location, "cache-control": "no-store" });
  res.end();
}

function html(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] || character);
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error("PAYLOAD_TOO_LARGE");
    chunks.push(buffer);
  }
  const contentType = String(req.headers["content-type"] || "").split(";", 1)[0].trim();
  if (contentType !== "application/x-www-form-urlencoded") throw new Error("UNSUPPORTED_MEDIA_TYPE");
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function validHttpUrl(value: string, allowLoopback: boolean): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === "https:") return true;
    return allowLoopback && url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1");
  } catch {
    return false;
  }
}

function validateRedirectUri(client: OAuthClientConfig, value: string): boolean {
  return Boolean(value && client.redirect_uris.includes(value) && validHttpUrl(value, true));
}

function normalizeScopes(requested: string, client: OAuthClientConfig): string[] | null {
  const requestedScopes = requested.split(/\s+/).filter(Boolean);
  const allowed = new Set(client.scopes);
  if (requestedScopes.length === 0) return client.scopes.length > 0 ? [...client.scopes] : null;
  if (requestedScopes.some((scope) => !allowed.has(scope))) return null;
  const scopes = [...new Set(requestedScopes)];
  return scopes.length > 0 ? scopes : null;
}

function verifyPkce(challenge: string, verifier: string): boolean {
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(verifier) || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return false;
  const expected = createHash("sha256").update(verifier).digest("base64url");
  const left = Buffer.from(expected);
  const right = Buffer.from(challenge);
  return left.length === right.length && timingSafeEqual(left, right);
}

function equalHash(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function publicClient(config: OAuthConfig, clientId: string): OAuthClientConfig | null {
  return config.clients.find((client) => client.client_id === clientId) || null;
}

function issueTokens(
  config: OAuthConfig,
  store: OAuthStore,
  client: OAuthClientConfig,
  scope: string,
): { access_token: string; refresh_token: string; expires_in: number; token_type: "Bearer"; scope: string } {
  const now = nowSeconds(config);
  const grantId = randomUUID();
  const refreshToken = randomToken();
  const accessJti = randomUUID();
  const accessToken = issueGatewayToken({
    sub: client.agent_id,
    iss: config.issuer,
    aud: config.audience,
    iat: now,
    exp: now + ACCESS_TTL_SECONDS,
    jti: accessJti,
    token_use: "access",
    scope,
  }, config.privateKeyPem);
  store.grants[grantId] = {
    id: grantId,
    client_id: client.client_id,
    agent_id: client.agent_id,
    workspace_id: client.workspace_id,
    scope,
    refreshTokenHash: hash(refreshToken),
    accessTokenJTIs: [accessJti],
    createdAt: now,
    expiresAt: now + REFRESH_TTL_SECONDS,
    revoked: false,
  };
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_in: ACCESS_TTL_SECONDS,
    token_type: "Bearer",
    scope,
  };
}

export function createOAuthService(options: {
  config: OAuthConfig;
  authenticateFounder: (req: IncomingMessage) => Promise<unknown>;
}): {
  handleAuthorize: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>;
  handleApprove: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  handleToken: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  handleRevoke: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  denyList: ReturnType<typeof createTokenDenylist>;
} {
  const { config, authenticateFounder } = options;
  const store = loadStore(config.storeFile);
  if (!existsSync(config.storeFile)) persistStore(config.storeFile, store);
  const denyList = createTokenDenylist();
  for (const jti of store.revokedAccessTokens) denyList.add(jti);
  const membership = new FileMembershipProvider({ path: config.membershipFile });
  const rateLimiter = createRateLimiter(config.rateLimit);

  function isRateLimited(req: IncomingMessage, res: ServerResponse, action: string): boolean {
    const result = rateLimiter.consume(`${req.socket.remoteAddress || "unknown"}:${action}`);
    if (result.allowed) return false;
    json(res, 429, { error: "rate_limit_exceeded" }, { "retry-after": String(result.retryAfterSeconds) });
    return true;
  }

  function save(): void {
    persistStore(config.storeFile, store);
  }

  function prune(): void {
    const now = nowSeconds(config);
    for (const [id, request] of Object.entries(store.authorizationRequests)) {
      if (request.expiresAt <= now || request.used) delete store.authorizationRequests[id];
    }
    for (const [id, grant] of Object.entries(store.grants)) {
      if (grant.expiresAt <= now) delete store.grants[id];
    }
  }

  async function founder(req: IncomingMessage): Promise<unknown> {
    try {
      return await authenticateFounder(req);
    } catch {
      return null;
    }
  }

  function revokeAccessJti(jti: string): void {
    denyList.add(jti);
    if (!store.revokedAccessTokens.includes(jti)) store.revokedAccessTokens.push(jti);
  }

  async function handleAuthorize(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    prune();
    if (req.method !== "GET") {
      json(res, 405, { error: "invalid_request" }, { allow: "GET" });
      return;
    }
    if (isRateLimited(req, res, "authorize")) return;
    const clientId = url.searchParams.get("client_id") || "";
    const client = publicClient(config, clientId);
    const redirectUri = url.searchParams.get("redirect_uri") || "";
    const challenge = url.searchParams.get("code_challenge") || "";
    const method = url.searchParams.get("code_challenge_method") || "";
    const responseType = url.searchParams.get("response_type") || "";
    const scope = client ? normalizeScopes(url.searchParams.get("scope") || "", client) : null;
    const state = url.searchParams.get("state") || undefined;
    const resource = url.searchParams.get("resource") || undefined;
    const valid = Boolean(
      client && responseType === "code" && validateRedirectUri(client, redirectUri) &&
      method === "S256" && /^[A-Za-z0-9_-]{43}$/.test(challenge) && scope &&
      (!resource || resource === config.resource) && (!state || state.length <= 2048),
    );
    if (!client || !valid || !scope) {
      json(res, 400, { error: "invalid_request", error_description: "Invalid client, redirect URI, response type, scope, resource, or PKCE challenge" });
      return;
    }
    const identity = await founder(req);
    if (!identity) {
      html(res, 401, "<!doctype html><title>Founder sign-in required</title><h1>Founder sign-in required</h1><p>Authorize through the configured founder identity provider.</p>");
      return;
    }
    const requestId = randomUUID();
    const consentToken = randomToken();
    const now = nowSeconds(config);
    store.authorizationRequests[requestId] = {
      id: requestId,
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: scope.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource,
      createdAt: now,
      expiresAt: now + CODE_TTL_SECONDS,
      used: false,
      consentHash: hash(consentToken),
    };
    save();
    html(res, 200, `<!doctype html><html><head><title>Authorize RADARMatrix agent</title></head><body><h1>Authorize agent connection</h1><p><strong>${escapeHtml(client.client_name)}</strong> requests access to <strong>${escapeHtml(client.workspace_id)}</strong>.</p><p>Agent identity: <code>${escapeHtml(client.agent_id)}</code></p><p>Permissions: <code>${escapeHtml(scope.join(" "))}</code></p><form method="post" action="/oauth/approve"><input type="hidden" name="request_id" value="${escapeHtml(requestId)}"><input type="hidden" name="consent_token" value="${escapeHtml(consentToken)}"><button type="submit" name="decision" value="approve">Approve</button> <button type="submit" name="decision" value="reject">Reject</button></form></body></html>`);
  }

  async function handleApprove(req: IncomingMessage, res: ServerResponse): Promise<void> {
    prune();
    if (req.method !== "POST") {
      json(res, 405, { error: "invalid_request" }, { allow: "POST" });
      return;
    }
    if (isRateLimited(req, res, "approve")) return;
    const identity = await founder(req);
    if (!identity) {
      json(res, 401, { error: "access_required" });
      return;
    }
    let body: URLSearchParams;
    try {
      body = await readForm(req);
    } catch {
      json(res, 400, { error: "invalid_request" });
      return;
    }
    const request = store.authorizationRequests[body.get("request_id") || ""];
    if (!request || request.used || request.expiresAt <= nowSeconds(config) || !equalHash(request.consentHash, hash(body.get("consent_token") || ""))) {
      json(res, 400, { error: "invalid_request", error_description: "Authorization request is invalid, expired, or has an invalid consent token" });
      return;
    }
    const client = publicClient(config, request.client_id);
    if (!client || !validateRedirectUri(client, request.redirect_uri)) {
      json(res, 400, { error: "invalid_client" });
      return;
    }
    if (request.resource && request.resource !== config.resource) {
      json(res, 400, { error: "invalid_request", error_description: "The authorized resource no longer matches this server" });
      return;
    }
    const decision = body.get("decision");
    if (decision !== "approve" && decision !== "reject") {
      json(res, 400, { error: "invalid_request" });
      return;
    }
    request.used = true;
    if (decision === "reject") {
      save();
      const location = new URL(request.redirect_uri);
      location.searchParams.set("error", "access_denied");
      if (request.state) location.searchParams.set("state", request.state);
      redirect(res, location.toString());
      return;
    }
    if (!membership.isMember(client.agent_id, client.workspace_id)) {
      save();
      json(res, 403, { error: "access_denied", error_description: "The agent identity is not a member of the requested workspace" });
      return;
    }
    const code = randomToken();
    const codeRecord: AuthorizationRecord = {
      ...request,
      id: randomUUID(),
      codeHash: hash(code),
      consentHash: undefined,
      createdAt: nowSeconds(config),
      expiresAt: nowSeconds(config) + CODE_TTL_SECONDS,
      used: false,
    };
    store.authorizationRequests[codeRecord.id] = codeRecord;
    save();
    const location = new URL(request.redirect_uri);
    location.searchParams.set("code", code);
    if (request.state) location.searchParams.set("state", request.state);
    redirect(res, location.toString());
  }

  async function handleToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
    prune();
    if (req.method !== "POST") {
      json(res, 405, { error: "invalid_request" }, { allow: "POST" });
      return;
    }
    if (isRateLimited(req, res, "token")) return;
    let body: URLSearchParams;
    try {
      body = await readForm(req);
    } catch {
      json(res, 400, { error: "invalid_request" });
      return;
    }
    const grantType = body.get("grant_type");
    const clientId = body.get("client_id") || "";
    const client = publicClient(config, clientId);
    if (!client) {
      json(res, 401, { error: "invalid_client" });
      return;
    }
    if (grantType === "authorization_code") {
      const codeHash = hash(body.get("code") || "");
      const record = Object.values(store.authorizationRequests).find((entry) => entry.codeHash === codeHash && !entry.used);
      if (!record || record.client_id !== clientId || record.redirect_uri !== body.get("redirect_uri") || record.expiresAt <= nowSeconds(config) || (record.resource && record.resource !== config.resource)) {
        json(res, 400, { error: "invalid_grant" });
        return;
      }
      if (!verifyPkce(record.code_challenge, body.get("code_verifier") || "")) {
        json(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
        return;
      }
      record.used = true;
      const tokens = issueTokens(config, store, client, record.scope);
      save();
      json(res, 200, tokens);
      return;
    }
    if (grantType === "refresh_token") {
      const refreshHash = hash(body.get("refresh_token") || "");
      const grant = Object.values(store.grants).find((entry) => entry.refreshTokenHash === refreshHash && !entry.revoked && entry.client_id === clientId && entry.expiresAt > nowSeconds(config));
      if (!grant) {
        json(res, 400, { error: "invalid_grant" });
        return;
      }
      grant.revoked = true;
      for (const jti of grant.accessTokenJTIs || []) revokeAccessJti(jti);
      const tokens = issueTokens(config, store, client, grant.scope);
      save();
      json(res, 200, tokens);
      return;
    }
    json(res, 400, { error: "unsupported_grant_type" });
  }

  async function handleRevoke(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") {
      json(res, 405, { error: "invalid_request" }, { allow: "POST" });
      return;
    }
    if (isRateLimited(req, res, "revoke")) return;
    let body: URLSearchParams;
    try {
      body = await readForm(req);
    } catch {
      json(res, 400, { error: "invalid_request" });
      return;
    }
    const client = publicClient(config, body.get("client_id") || "");
    if (!client) {
      json(res, 401, { error: "invalid_client" });
      return;
    }
    const token = body.get("token") || "";
    if (!token) {
      json(res, 400, { error: "invalid_request" });
      return;
    }
    const refreshHash = hash(token);
    for (const grant of Object.values(store.grants)) {
      if (grant.client_id === client.client_id && grant.refreshTokenHash === refreshHash) {
        grant.revoked = true;
        for (const jti of grant.accessTokenJTIs || []) revokeAccessJti(jti);
      }
    }
    const claims = verifyGatewayToken(token, config.publicKeyPem, {
      issuer: config.issuer,
      audience: config.audience,
      requiredTokenUse: "access",
      now: nowSeconds(config),
    });
    if (claims && claims.sub === client.agent_id) {
      const grant = Object.values(store.grants).find((entry) =>
        entry.client_id === client.client_id && (entry.accessTokenJTIs || []).includes(claims.jti),
      );
      if (grant) revokeAccessJti(claims.jti);
    }
    save();
    json(res, 200, {});
  }

  return { handleAuthorize, handleApprove, handleToken, handleRevoke, denyList };
}

function normalizeUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

export function oauthConfigFromEnv(env: Record<string, string | undefined> = process.env): OAuthConfig | null {
  const issuerValue = env.RADARMATRIX_OAUTH_ISSUER || env.RADARMATRIX_TOKEN_ISSUER;
  const audience = env.RADARMATRIX_AUDIENCE;
  const privateKeyPem = env.RADARMATRIX_AUTH_PRIVATE_KEY;
  const publicKeyPem = env.RADARMATRIX_AUTH_PUBLIC_KEY;
  const membershipFile = env.RADARMATRIX_MEMBERSHIP_FILE;
  const storeFile = env.RADARMATRIX_OAUTH_STORE_FILE;
  const clientsRaw = env.RADARMATRIX_OAUTH_CLIENTS;
  if (!issuerValue || !audience || !privateKeyPem || !publicKeyPem || !membershipFile || !storeFile || !clientsRaw) return null;
  const issuer = normalizeUrl(issuerValue);
  const resource = normalizeUrl(env.RADARMATRIX_MCP_RESOURCE_URL || `${issuer.replace(/\/oauth$/, "")}/mcp`);
  if (!validHttpUrl(issuer, true) || !validHttpUrl(resource, true)) return null;
  try {
    const clients: unknown = JSON.parse(clientsRaw);
    if (!Array.isArray(clients) || clients.length === 0) return null;
    const ids = new Set<string>();
    for (const value of clients) {
      if (!value || typeof value !== "object") return null;
      const client = value as Partial<OAuthClientConfig>;
      if (typeof client.client_id !== "string" || !client.client_id || ids.has(client.client_id)) return null;
      if (typeof client.client_name !== "string" || typeof client.agent_id !== "string" || !client.agent_id || typeof client.workspace_id !== "string" || !client.workspace_id) return null;
      if (!Array.isArray(client.redirect_uris) || client.redirect_uris.length === 0 || client.redirect_uris.some((uri) => typeof uri !== "string" || !validHttpUrl(uri, true))) return null;
      if (!Array.isArray(client.scopes) || client.scopes.length === 0 || client.scopes.some((scope) => typeof scope !== "string" || !scope)) return null;
      ids.add(client.client_id);
    }
    return {
      issuer,
      resource,
      audience,
      privateKeyPem,
      publicKeyPem,
      membershipFile: resolve(membershipFile),
      storeFile: resolve(storeFile),
      clients: clients as OAuthClientConfig[],
    };
  } catch {
    return null;
  }
}
