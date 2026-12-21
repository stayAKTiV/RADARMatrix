const MAX_SNAPSHOT_BYTES = 50 * 1024 * 1024;
const PREFIX = "radarmatrix/founder/snapshots/";
const SNAPSHOT_ID = /^[A-Za-z0-9_-]{20,80}$/;
const SHA256 = /^[a-f0-9]{64}$/;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let mismatch = 0;
  for (let i = 0; i < left.length; i += 1) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
}

function authorized(request, env) {
  const expected = env.EXTENSION_BACKUP_TOKEN;
  if (typeof expected !== "string" || expected.length < 32) return false;
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return false;
  return constantTimeEqual(header.slice(7), expected);
}

function snapshotKey(id) {
  return PREFIX + id + ".tar.zst.age";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ service: "radarmatrix-extension-backup", status: "ok" });
    }

    if (!env.BACKUPS || typeof env.BACKUPS.put !== "function") {
      return json({ error: "backup storage unavailable" }, 503);
    }
    if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);

    if (url.pathname === "/v1/snapshots" && request.method === "GET") {
      const result = await env.BACKUPS.list({ prefix: PREFIX, limit: 100 });
      return json({
        snapshots: (result.objects || []).map((object) => ({
          id: object.key.slice(PREFIX.length).replace(/\.tar\.zst\.age$/, ""),
          size: object.size,
          uploaded: object.uploaded,
          sha256: object.customMetadata?.sha256 || null
        }))
      });
    }

    const match = url.pathname.match(/^\/v1\/snapshots\/([A-Za-z0-9_-]+)$/);
    if (!match || !SNAPSHOT_ID.test(match[1])) return json({ error: "not found" }, 404);
    const id = match[1];
    const key = snapshotKey(id);

    if (request.method === "PUT") {
      const lengthHeader = request.headers.get("content-length");
      const size = lengthHeader === null ? NaN : Number(lengthHeader);
      const sha256 = request.headers.get("x-snapshot-sha256") || "";
      if (!Number.isSafeInteger(size) || size < 1 || size > MAX_SNAPSHOT_BYTES) {
        return json({ error: "content-length must be between 1 byte and 50 MiB" }, 413);
      }
      if (!SHA256.test(sha256)) return json({ error: "valid x-snapshot-sha256 header required" }, 400);
      if (request.headers.get("x-snapshot-encryption") !== "age-v1") {
        return json({ error: "client-side age encryption is required" }, 400);
      }
      if (!request.body) return json({ error: "snapshot body required" }, 400);
      await env.BACKUPS.put(key, request.body, {
        httpMetadata: { contentType: "application/octet-stream" },
        customMetadata: { sha256, uploadedAt: new Date().toISOString(), format: "tar.zst.age", encryption: "age-v1" }
      });
      return json({ id, size, sha256, stored: true }, 201);
    }

    if (request.method === "GET" || request.method === "HEAD") {
      const object = request.method === "HEAD"
        ? await env.BACKUPS.head(key)
        : await env.BACKUPS.get(key);
      if (!object) return json({ error: "snapshot not found" }, 404);
      const headers = new Headers({
        "cache-control": "private, no-store",
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="radarmatrix-${id}.tar.zst.age"`,
        "x-content-type-options": "nosniff"
      });
      if (object.customMetadata?.sha256) headers.set("x-snapshot-sha256", object.customMetadata.sha256);
      if (object.size !== undefined) headers.set("content-length", String(object.size));
      return request.method === "HEAD" ? new Response(null, { headers }) : new Response(object.body, { headers });
    }

    return new Response("method not allowed", {
      status: 405,
      headers: { allow: "GET, HEAD, PUT", "cache-control": "no-store" }
    });
  }
};
