import assert from "node:assert/strict";
import worker from "../infra/extension-host/cloudflare-backup/worker.mjs";

const TOKEN = "test-only-token-that-is-at-least-32-characters-long";
const ID = "snapshot_20261221_0123456789";
const objects = new Map();
const storage = {
  async put(key, body, options) {
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());
    objects.set(key, {
      bytes,
      size: bytes.byteLength,
      customMetadata: options.customMetadata,
      httpMetadata: options.httpMetadata,
      uploaded: new Date()
    });
  },
  async get(key) {
    const value = objects.get(key);
    if (!value) return null;
    return { ...value, body: new Blob([value.bytes]).stream() };
  },
  async head(key) {
    const value = objects.get(key);
    return value ? { size: value.size, customMetadata: value.customMetadata } : null;
  },
  async list({ prefix }) {
    return {
      objects: [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({
          key, size: value.size, uploaded: value.uploaded,
          customMetadata: value.customMetadata
        }))
    };
  }
};
const env = { BACKUPS: storage, EXTENSION_BACKUP_TOKEN: TOKEN };
const sha = "a".repeat(64);
const auth = { authorization: `Bearer ${TOKEN}` };

async function call(path, init = {}) {
  return worker.fetch(new Request(`https://staging.example.test${path}`, init), env);
}

let response = await call("/health");
assert.equal(response.status, 200);
assert.deepEqual(await response.json(), { service: "radarmatrix-extension-backup", status: "ok" });

response = await call("/v1/snapshots");
assert.equal(response.status, 401, "snapshot listing must require authentication");

response = await call("/v1/snapshots", { headers: auth });
assert.equal(response.status, 200);
assert.deepEqual((await response.json()).snapshots, []);

response = await call(`/v1/snapshots/${ID}`, {
  method: "PUT",
  headers: { ...auth, "content-length": "7", "x-snapshot-sha256": sha, "x-snapshot-encryption": "age-v1" },
  body: "archive"
});
assert.equal(response.status, 201);
assert.equal((await response.json()).stored, true);

response = await call("/v1/snapshots", { headers: auth });
const listing = await response.json();
assert.equal(listing.snapshots.length, 1);
assert.equal(listing.snapshots[0].id, ID);
assert.equal(listing.snapshots[0].sha256, sha);

response = await call(`/v1/snapshots/${ID}`, { headers: auth });
assert.equal(response.status, 200);
assert.equal(response.headers.get("x-snapshot-sha256"), sha);
assert.equal(await response.text(), "archive");

response = await call(`/v1/snapshots/${ID}`, { method: "HEAD", headers: auth });
assert.equal(response.status, 200);
assert.equal(response.headers.get("content-length"), "7");

response = await call("/v1/snapshots/short", { headers: auth });
assert.equal(response.status, 404);

response = await call(`/v1/snapshots/${ID}`, {
  method: "PUT",
  headers: { ...auth, "content-length": "7", "x-snapshot-sha256": sha },
  body: "archive"
});
assert.equal(response.status, 400, "plaintext uploads must be rejected");

response = await call(`/v1/snapshots/${ID}`, {
  method: "PUT",
  headers: { ...auth, "content-length": "7" },
  body: "archive"
});
assert.equal(response.status, 400, "uploads must include a SHA-256 digest");

response = await call(`/v1/snapshots/${ID}`, {
  method: "PUT",
  headers: { ...auth, "content-length": String(50 * 1024 * 1024 + 1), "x-snapshot-sha256": sha, "x-snapshot-encryption": "age-v1" },
  body: "archive"
});
assert.equal(response.status, 413);

response = await call(`/v1/snapshots/${ID}`, {
  method: "DELETE",
  headers: auth
});
assert.equal(response.status, 405, "the gateway must not expose object deletion");

const unavailable = await worker.fetch(
  new Request("https://staging.example.test/v1/snapshots", { headers: auth }),
  { EXTENSION_BACKUP_TOKEN: TOKEN }
);
assert.equal(unavailable.status, 503, "missing R2 binding must fail closed");

console.log("PASS Cloudflare R2 backup gateway authentication, bounds, storage and restore reads");
