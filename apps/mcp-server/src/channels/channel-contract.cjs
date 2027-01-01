'use strict';

class ChannelError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ChannelError';
    this.code = code;
    this.status = status;
  }
}

function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new ChannelError('INVALID_INPUT', `${field} is required`);
  return value.trim();
}

function requireConfig(config, names) {
  const missing = names.filter((name) => !config || typeof config[name] !== 'string' || !config[name]);
  if (missing.length > 0) {
    throw new ChannelError('AUTHENTICATION_REQUIRED', `Missing channel configuration: ${missing.join(', ')}`, 503);
  }
}

function parseJson(rawBody) {
  if (!Buffer.isBuffer(rawBody)) throw new ChannelError('INVALID_BODY', 'rawBody must be a Buffer');
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new ChannelError('INVALID_JSON', 'Webhook body must be valid JSON');
  }
}

function attachmentMetadata(attachments) {
  if (!Array.isArray(attachments)) return [];
  return attachments.slice(0, 20).map((attachment) => ({
    id: attachment?.id || attachment?.media_id || null,
    type: attachment?.type || attachment?.mime_type || 'unknown',
    name: attachment?.name || attachment?.file_name || null,
    mimeType: attachment?.mime_type || attachment?.mimeType || null,
    size: Number.isInteger(attachment?.size) ? attachment.size : null,
  }));
}

module.exports = {
  ChannelError,
  required,
  requireConfig,
  parseJson,
  attachmentMetadata,
};
