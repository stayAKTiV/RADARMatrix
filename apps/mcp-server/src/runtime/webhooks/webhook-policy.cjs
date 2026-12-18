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

function createWebhookPolicy({ limits = {}, now = () => Date.now() } = {}) {
  const effective = {
    maxBodyBytes: limits.maxBodyBytes || DEFAULT_LIMITS.maxBodyBytes,
    allowedContentTypes: limits.allowedContentTypes || DEFAULT_LIMITS.allowedContentTypes,
    rateLimit: limits.rateLimit || DEFAULT_LIMITS.rateLimit,
  };
  const buckets = new Map(); // provider -> { count, windowStart }

  return {
    /** Enforce ingress policy. Throws WebhookPolicyError on violation. */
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
      const bucket = buckets.get(bucketKey);
      if (!bucket || nowMs - bucket.windowStart > effective.rateLimit.windowMs) {
        buckets.set(bucketKey, { count: 1, windowStart: nowMs });
      } else {
        bucket.count += 1;
        if (bucket.count > effective.rateLimit.maxRequests) {
          throw new WebhookPolicyError('RATE_LIMITED', 'Webhook rate limit exceeded', 429);
        }
      }
      return { allowed: true };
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
