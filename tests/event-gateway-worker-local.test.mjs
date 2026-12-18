/**
 * Event Gateway — Local Workerd compatibility test (Phase F).
 *
 * Runs the REAL Worker runtime (wrangler dev --local / workerd) against a
 * local D1 and proves the bundled executor + full pipeline work inside the
 * Worker bundle with no host filesystem access.
 *
 * Not part of `npm test` (requires network for the wrangler download and a
 * local workerd). Run with: npm run test:event-gateway-worker-local
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = path.join(root, "apps/mcp-server/wrangler.event-gateway.test.toml");
const productionConfig = path.join(root, "apps/mcp-server/wrangler.event-gateway.toml");
const databaseName = "radarmatrix-event-gateway-local-tests";
const productionDatabaseName = "radarmatrix-event-gateway";
const stateDir = await mkdtemp(path.join(tmpdir(), "radarmatrix-event-gateway-local-"));
const productionStateDir = await mkdtemp(path.join(tmpdir(), "radarmatrix-event-gateway-production-"));
const port = 8787 + Math.floor(Math.random() * 500);
const productionPort = port + 500;
const WEBHOOK_SECRET = "local-workerd-test-webhook-secret";
let worker;
let productionWorker;

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk) => { output += chunk.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(`${command} ${args.join(" ")} exited ${code}\n${output.slice(-6000)}`));
    });
  });
}

function startWorker(configPath = config, workerPort = port, state = stateDir, extraVars = []) {
  return new Promise((resolve, reject) => {
    worker = spawn("npx", ["--yes", "wrangler@4", "dev", "--config", configPath,
      "--local", "--port", String(workerPort), "--persist-to", state, ...extraVars], {
      cwd: root,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let output = "";
    worker.stdout.on("data", (chunk) => { output += chunk.toString(); });
    worker.stderr.on("data", (chunk) => { output += chunk.toString(); });
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`Wrangler dev exited ${code}\n${output.slice(-6000)}`)));
    resolve();
  });
}

function startProductionWorker() {
  return new Promise((resolve, reject) => {
    productionWorker = spawn("npx", ["--yes", "wrangler@4", "dev", "--config", productionConfig,
      "--local", "--port", String(productionPort), "--persist-to", productionStateDir,
      "--var", "EVENT_GATEWAY_ENABLED:true", "--var", `GITHUB_WEBHOOK_SECRET:${WEBHOOK_SECRET}`], {
      cwd: root,
      env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let output = "";
    productionWorker.stdout.on("data", (chunk) => { output += chunk.toString(); });
    productionWorker.stderr.on("data", (chunk) => { output += chunk.toString(); });
    productionWorker.once("error", reject);
    productionWorker.once("exit", (code) => reject(new Error(`Production wrangler dev exited ${code}\n${output.slice(-6000)}`)));
    resolve();
  });
}

async function waitForWorker(workerPort = port, child = worker) {
  const url = `http://127.0.0.1:${workerPort}/healthz`;
  for (let i = 0; i < 90; i += 1) {
    if (child?.exitCode !== null && child?.exitCode !== undefined) throw new Error("Wrangler exited before readiness");
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Wrangler local Worker did not become ready");
}

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

try {
  const migrationOutput = await run("npx", ["--yes", "wrangler@4", "d1", "migrations", "apply", databaseName,
    "--local", "--config", config, "--persist-to", stateDir]);
  assert(migrationOutput.includes("0003_agent_operations.sql"), "migrations applied");
  await startWorker();
  await waitForWorker();

  const executorResponse = await fetch(`http://127.0.0.1:${port}/__local-test/executor`, { method: "POST" });
  const executor = await executorResponse.json();
  assert(executorResponse.ok && executor.ok === true, `executor route failed: ${JSON.stringify(executor)}`);
  assert(typeof executor.planId === "string" && executor.planId.length > 0, "planId generated inside Workerd");
  assert(executor.status === "PLANNED", "deterministic PLANNED status");
  assert(executor.modelInvoked === false, "modelInvoked must be false (honest deterministic plan)");
  assert(executor.verificationPassed === true, "executor verification passed");
  assert(executor.skillsResolved > 0, "agent skills resolved from bundled registry");
  console.log("Workerd executor route passed:", JSON.stringify(executor));

  const pipelineResponse = await fetch(`http://127.0.0.1:${port}/__local-test/pipeline`, { method: "POST" });
  const pipeline = await pipelineResponse.json();
  assert(pipelineResponse.ok && pipeline.ok === true, `pipeline route failed: ${JSON.stringify(pipeline)}`);
  assert(pipeline.agentId === "radarforge_engineering_orchestrator", `repository event routes to engineering: ${pipeline.agentId}`);
  assert(pipeline.outcome === "completed" && pipeline.status === "COMPLETED", "task completed inside Workerd");
  assert(pipeline.modelInvoked === false, "pipeline modelInvoked must be false");
  assert(typeof pipeline.planId === "string" && pipeline.planId.length > 0, "pipeline plan recorded");
  assert(pipeline.skillsResolved > 0, "pipeline skills resolved");
  console.log("Workerd pipeline route passed:", JSON.stringify(pipeline));

  // Phase 2: the PRODUCTION worker entry boots in Workerd (no cold-start
  // crash) and accepts a signed GitHub webhook end-to-end against local D1.
  await run("npx", ["--yes", "wrangler@4", "d1", "migrations", "apply", productionDatabaseName,
    "--local", "--config", productionConfig, "--persist-to", productionStateDir]);
  await startProductionWorker();
  await waitForWorker(productionPort, productionWorker);

  const payload = { ref: "refs/heads/main", repository: { full_name: "stayAKTiV/RADARMatrix" }, commits: [{ id: "abc123", message: "workerd test" }] };
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = crypto.createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
  const headers = {
    "content-type": "application/json",
    "x-hub-signature-256": `sha256=${signature}`,
    "x-github-delivery": "workerd-local-delivery-1",
    "x-github-event": "push",
  };
  const ingress = await fetch(`http://127.0.0.1:${productionPort}/webhooks/github`, { method: "POST", headers, body: rawBody });
  const ingressBody = await ingress.json();
  assert(ingress.status === 202 && ingressBody.status === "ACKNOWLEDGED", `signed ingress accepted: ${ingress.status} ${JSON.stringify(ingressBody)}`);
  assert(typeof ingressBody.taskId === "string" && ingressBody.taskId.length > 0, "durable task created by production entry in Workerd");

  const replay = await fetch(`http://127.0.0.1:${productionPort}/webhooks/github`, { method: "POST", headers, body: rawBody });
  const replayBody = await replay.json();
  assert(replay.status === 200 && replayBody.duplicate === true, "replay deduplicated by production entry");

  const badHeaders = { ...headers, "x-hub-signature-256": `sha256=${"0".repeat(64)}`, "x-github-delivery": "workerd-local-delivery-2" };
  const rejected = await fetch(`http://127.0.0.1:${productionPort}/webhooks/github`, { method: "POST", headers: badHeaders, body: rawBody });
  assert(rejected.status === 401, `invalid signature rejected: ${rejected.status}`);

  const health = await fetch(`http://127.0.0.1:${productionPort}/healthz`);
  assert(health.ok && (await health.json()).eventGateway === "enabled", "production healthz reports enabled");
  console.log("Workerd production entry passed: signed ingress 202 + task, replay dedup, invalid signature 401.");

  console.log("Local Cloudflare Workerd compatibility test passed for the event gateway executor, pipeline and production entry.");
} finally {
  for (const child of [worker, productionWorker]) {
    if (child && child.pid) {
      try { process.kill(-child.pid, "SIGTERM"); } catch { /* already stopped */ }
    }
  }
  await rm(stateDir, { recursive: true, force: true });
  await rm(productionStateDir, { recursive: true, force: true });
}
