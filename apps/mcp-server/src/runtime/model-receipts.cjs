'use strict';

/**
 * RADARMatrix Model Invocation Receipts (directive: model execution, Phase C)
 *
 * Every model invocation attempt — successful or failed — produces a durable,
 * append-only receipt. A receipt records provenance (provider, model, attempt
 * order, fallback), latency, token usage when the provider reports it, and a
 * scrubbed error code. It NEVER contains a credential value, prompt text or
 * model output.
 *
 * Design rules (deliberate, do not relax):
 *   1. A receipt is evidence of an attempt, not proof of success. `invoked`
 *      is true only when the provider actually answered.
 *   2. Receipts are append-only and hash-chained (same pattern as the webhook
 *      audit log) so tampering is detectable.
 *   3. No secret, prompt or output is ever written to a receipt.
 */

const { readFileSync, appendFileSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const crypto = require('node:crypto');

const GENESIS = '0'.repeat(64);

class ModelReceiptError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ModelReceiptError';
    this.code = code;
  }
}

function createModelReceiptLog({ filePath, now = () => new Date() } = {}) {
  if (!filePath) throw new ModelReceiptError('INVALID_PATH', 'A filePath is required');
  const path = resolve(filePath);

  function lastHash() {
    if (!existsSync(path)) return GENESIS;
    const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
    if (lines.length === 0) return GENESIS;
    return JSON.parse(lines[lines.length - 1]).hash;
  }

  return {
    filePath: path,

    /** Record one invocation receipt. Returns the stored record. */
    record({ providerId, model, invoked, reason = null, latencyMs = 0, usage = null, attempts = [], fellBack = false, taskId = null, agentId = null }) {
      const body = {
        receiptType: 'model.invocation',
        providerId: providerId || null,
        model: model || null,
        invoked: invoked === true,
        reason: reason || null,
        latencyMs: Number.isFinite(latencyMs) ? latencyMs : 0,
        usage: usage && typeof usage === 'object'
          ? { promptTokens: usage.promptTokens ?? usage.prompt_tokens ?? null, completionTokens: usage.completionTokens ?? usage.completion_tokens ?? null, totalTokens: usage.totalTokens ?? usage.total_tokens ?? null }
          : null,
        attemptCount: Array.isArray(attempts) ? attempts.length : 0,
        attemptCodes: Array.isArray(attempts) ? attempts.map((a) => a.code || (a.ok ? 'OK' : 'FAILED')) : [],
        fellBack: fellBack === true,
        taskId: taskId || null,
        agentId: agentId || null,
        at: now().toISOString(),
      };
      const prev = lastHash();
      const hash = crypto.createHash('sha256').update(JSON.stringify({ ...body, prev })).digest('hex');
      const record = { ...body, prev, hash };
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify(record)}\n`);
      return record;
    },

    list() {
      if (!existsSync(path)) return [];
      return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },

    verify() {
      if (!existsSync(path)) return { intact: true, records: 0 };
      const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
      let prev = GENESIS;
      for (let i = 0; i < lines.length; i += 1) {
        const record = JSON.parse(lines[i]);
        const { hash, prev: recordPrev, ...body } = record;
        if (recordPrev !== prev) return { intact: false, brokenAt: i, reason: 'prev hash mismatch' };
        const expected = crypto.createHash('sha256').update(JSON.stringify({ ...body, prev: recordPrev })).digest('hex');
        if (expected !== hash) return { intact: false, brokenAt: i, reason: 'record hash mismatch' };
        prev = hash;
      }
      return { intact: true, records: lines.length };
    },
  };
}

module.exports = { ModelReceiptError, createModelReceiptLog };
