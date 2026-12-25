'use strict';

/**
 * RADARMatrix Webhook Policy (directive: webhook gateway)
 *
 * Ingress controls applied BEFORE verification and processing: POST-only,
 * strict request-size limits, strict content-type validation, per-provider
 * rate limits, workspace/project isolation hints and safe error responses.
 * All controls fail closed.
 */

const DEFAULT_LIMITS = {
  maxBodyBytes: 256 * 1024, // 256 KiB — strict request-size limit
  allowedContentTypes: ['application/json'],
  rateLimit: { maxRequests: 60, windowMs: 60 * 1000 }, // per provider per issuer
};

class WebhookPolicyError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'WebhookPolicyError';
    this.code = code;
    this.status = status;
    Object.assign(this, details);
  }
}

function createWebhookPolicy({ limits = {}, now = () => Date.now(), rateLimitStore = null } = {}) {
  const effective = {
    maxBodyBytes: limits.maxBodyBytes || DEFAULT_LIMITS.maxBodyBytes,
    allowedContentTypes: limits.allowedContentTypes || DEFAULT_LIMITS.allowedContentTypes,
    rateLimit: limits.rateLimit || DEFAULT_LIMITS.rateLimit,
  };
  // Isolate-local fallback buckets. In production a shared durable store
  // (D1-backed, see d1-event-store.ts createD1RateLimiter) is injected so
  // the limit is enforced across every Worker isolate, not per isolate.
  const buckets = new Map(); // provider -> { count, windowStart }

  return {
    /**
     * Enforce ingress policy. Throws WebhookPolicyError on violation.
     * Returns a Promise when a shared rate-limit store is configured.
     */
    checkIngress({ method, headers = {}, bodyBytes = 0, provider, issuer = 'anonymous' } = {}) {
      if (method !== 'POST') {
        throw new WebhookPolicyError('METHOD_NOT_ALLOWED', 'Webhook ingress is POST-only', 405);
      }
      const contentType = String(headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!effective.allowedContentTypes.includes(contentType)) {
        throw new WebhookPolicyError('UNSUPPORTED_CONTENT_TYPE', `Content-Type must be one of: ${effective.allowedContentTypes.join(', ')}`, 415);
      }
      if (bodyBytes > effective.maxBodyBytes) {
        throw new WebhookPolicyError('PAYLOAD_TOO_LARGE', `Request body exceeds ${effective.maxBodyBytes} bytes`, 413);
      }
      // Per-provider rate limit (per issuer within provider).
      const bucketKey = `${provider || 'unknown'}:${issuer}`;
      const nowMs = now();
      if (rateLimitStore && typeof rateLimitStore.consume === 'function') {
        // Shared durable limiter: atomic increment in D1, identical semantics
        // across isolates. A store failure fails closed (503), never open.
        return Promise.resolve(rateLimitStore.consume({
          key: bucketKey,
          windowMs: effective.rateLimit.windowMs,
          maxRequests: effective.rateLimit.maxRequests,
          nowMs,
        })).then((result) => {
          if (!result || result.allowed !== true) {
            throw new WebhookPolicyError('RATE_LIMITED', 'Webhook rate limit exceeded', 429);
          }
          return { allowed: true, shared: true };
        });
      }
      const bucket = buckets.get(bucketKey);
      if (!bucket || nowMs - bucket.windowStart > effective.rateLimit.windowMs) {
        buckets.set(bucketKey, { count: 1, windowStart: nowMs });
      } else {
        bucket.count += 1;
        if (bucket.count > effective.rateLimit.maxRequests) {
          throw new WebhookPolicyError('RATE_LIMITED', 'Webhook rate limit exceeded', 429);
        }
      }
      return { allowed: true, shared: false };
    },

    /** Safe error response — never leaks secrets, internals or raw payloads. */
    safeError(error) {
      const status = error && error.status ? error.status : 400;
      const code = error && error.code ? error.code : 'WEBHOOK_ERROR';
      // Safe public messages only; detailed internals stay in audit logs.
      const publicMessages = {
        METHOD_NOT_ALLOWED: 'Method not allowed',
        UNSUPPORTED_CONTENT_TYPE: 'Unsupported content type',
        PAYLOAD_TOO_LARGE: 'Payload too large',
        RATE_LIMITED: 'Rate limit exceeded',
        INVALID_SIGNATURE: 'Signature verification failed',
        INVALID_SIGNATURE_FORMAT: 'Invalid signature format',
        MISSING_HEADER: 'Required header missing',
        INVALID_TIMESTAMP: 'Invalid timestamp',
        TIMESTAMP_OUT_OF_WINDOW: 'Timestamp outside allowed window',
        SECRET_NOT_CONFIGURED: 'Webhook is not configured',
        INVALID_SECRET_TOKEN: 'Verification failed',
        UNKNOWN_PROVIDER: 'Unsupported provider',
        DUPLICATE_DELIVERY: 'Duplicate delivery',
        PROVIDER_PAUSED: 'Provider is paused',
        SOURCE_DISABLED: 'Webhook source is disabled',
        AUDIT_UNAVAILABLE: 'Audit persistence unavailable',
        RATE_LIMIT_UNAVAILABLE: 'Rate limit store unavailable',
      };
      return {
        status,
        body: { success: false, error: { code, message: publicMessages[code] || 'Webhook request failed', status } },
      };
    },

    limits: effective,
  };
}

module.exports = { WebhookPolicyError, DEFAULT_LIMITS, createWebhookPolicy };
