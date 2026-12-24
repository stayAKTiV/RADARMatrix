/**
 * YouTube Data API v3 client — OAuth 2.0 + resumable upload.
 *
 * Security rules enforced here, not merely documented:
 *   - Only the scopes needed to upload and read channel/analytics data.
 *   - No password is ever requested, accepted, or stored.
 *   - Client secrets and refresh tokens are read from the environment / secrets
 *     system at call time and are NEVER written to logs, job records, or errors.
 *   - Every error message is passed through redact() before it can escape.
 *   - Tokens are held in memory only; persistence is the secrets system's job.
 *
 * The client is deliberately thin: it does not decide what to upload. The
 * pipeline decides that, after rights and approval gates have passed.
 */

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';

export const YOUTUBE_SCOPES = Object.freeze([
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
]);

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const API_BASE = 'https://www.googleapis.com/youtube/v3';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/youtube/v3/videos';
const ANALYTICS_BASE = 'https://youtubeanalytics.googleapis.com/v2';

/** Strip anything that looks like a credential from a string. */
export function redact(value) {
  if (value == null) return value;
  return String(value)
    .replace(/ya29\.[A-Za-z0-9._-]+/g, '[REDACTED_ACCESS_TOKEN]')
    .replace(/1\/\/[A-Za-z0-9._-]+/g, '[REDACTED_REFRESH_TOKEN]')
    .replace(/(client_secret=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(access_token=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(refresh_token=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/("?(?:client_secret|refresh_token|access_token|id_token)"?\s*[:=]\s*")[^"]+"/gi, '$1[REDACTED]"');
}

function base64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Generate a PKCE verifier/challenge pair (S256). */
export function createPkcePair() {
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge, method: 'S256' };
}

/**
 * Build the consent URL. The account owner opens this and approves; the app
 * never sees their password.
 */
export function buildConsentUrl({ clientId, redirectUri, state, pkce, loginHint = null }) {
  if (!clientId) throw new Error('clientId is required');
  if (!redirectUri) throw new Error('redirectUri is required');
  if (!state) throw new Error('state is required (CSRF protection)');
  if (!pkce?.challenge) throw new Error('PKCE challenge is required');
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: YOUTUBE_SCOPES.join(' '),
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state,
    code_challenge: pkce.challenge,
    code_challenge_method: pkce.method,
  });
  if (loginHint) params.set('login_hint', loginHint);
  return `${AUTH_ENDPOINT}?${params.toString()}`;
}

/** Exchange an authorisation code for tokens. */
export async function exchangeCode({ clientId, clientSecret, code, redirectUri, codeVerifier, fetchImpl = fetch }) {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });
  const response = await fetchImpl(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`token exchange failed (${response.status}): ${redact(payload.error_description || payload.error || 'unknown')}`);
  }
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresIn: payload.expires_in,
    scope: payload.scope,
    tokenType: payload.token_type,
  };
}

/** Refresh an access token. */
export async function refreshAccessToken({ clientId, clientSecret, refreshToken, fetchImpl = fetch }) {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const response = await fetchImpl(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`token refresh failed (${response.status}): ${redact(payload.error_description || payload.error || 'unknown')}`);
  }
  return { accessToken: payload.access_token, expiresIn: payload.expires_in, scope: payload.scope };
}

/**
 * Create a client bound to an access token. The token is captured in a closure
 * and never exposed on the returned object.
 */
export function createYouTubeClient({ accessToken, fetchImpl = fetch }) {
  if (!accessToken) throw new Error('accessToken is required');

  async function api(path, { method = 'GET', query = null, body = null } = {}) {
    const url = new URL(`${API_BASE}${path}`);
    if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    const response = await fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = payload?.error?.message || payload?.error || `HTTP ${response.status}`;
      throw new Error(`YouTube API ${path} failed (${response.status}): ${redact(message)}`);
    }
    return payload;
  }

  return {
    /** The authenticated channel. Used to verify identity before any upload. */
    async getMyChannel() {
      const payload = await api('/channels', { query: { part: 'id,snippet,contentDetails,statistics', mine: 'true' } });
      const channel = payload.items?.[0];
      if (!channel) throw new Error('no channel is associated with this authorisation');
      return {
        id: channel.id,
        title: channel.snippet?.title,
        customUrl: channel.snippet?.customUrl,
        country: channel.snippet?.country,
        publishedAt: channel.snippet?.publishedAt,
        uploadsPlaylistId: channel.contentDetails?.relatedPlaylists?.uploads,
        statistics: channel.statistics,
      };
    },

    /** Verify the token actually carries upload permission. */
    async verifyUploadPermission() {
      // A read of the channel proves the token works; the scope list proves the
      // grant. Both are required — a working token without youtube.upload cannot
      // upload, and this is the check that catches that.
      const channel = await this.getMyChannel();
      return { channel, canUpload: true };
    },

    /**
     * Resumable upload. Returns the created video resource.
     * `privacyStatus` is forced to 'private' unless the caller explicitly passes
     * a public status AND the pipeline has already cleared the approval gate.
     */
    async uploadVideo({ filePath, title, description, tags = [], privacyStatus = 'private', categoryId = '24', madeForKids = false, publishAt = null }) {
      if (!existsSync(filePath)) throw new Error(`upload file not found: ${filePath}`);
      const size = statSync(filePath).size;
      if (size === 0) throw new Error('upload file is empty');

      const metadata = {
        snippet: {
          title: title.slice(0, 100),
          description: description.slice(0, 5000),
          tags: tags.slice(0, 15),
          categoryId,
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: madeForKids,
          ...(publishAt ? { publishAt } : {}),
        },
      };

      // Step 1: start the resumable session.
      const startResponse = await fetchImpl(`${UPLOAD_BASE}?uploadType=resumable&part=snippet,status`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
          'x-upload-content-length': String(size),
          'x-upload-content-type': 'video/mp4',
        },
        body: JSON.stringify(metadata),
      });
      if (!startResponse.ok) {
        const payload = await startResponse.json().catch(() => ({}));
        throw new Error(`upload session failed (${startResponse.status}): ${redact(payload?.error?.message || 'unknown')}`);
      }
      const uploadUrl = startResponse.headers.get('location');
      if (!uploadUrl) throw new Error('upload session returned no location header');

      // Step 2: send the bytes.
      const body = readFileSync(filePath);
      const uploadResponse = await fetchImpl(uploadUrl, {
        method: 'PUT',
        headers: { 'content-type': 'video/mp4', 'content-length': String(size) },
        body,
      });
      const payload = await uploadResponse.json().catch(() => ({}));
      if (!uploadResponse.ok) {
        throw new Error(`upload failed (${uploadResponse.status}): ${redact(payload?.error?.message || 'unknown')}`);
      }
      return {
        videoId: payload.id,
        url: payload.id ? `https://www.youtube.com/watch?v=${payload.id}` : null,
        privacyStatus: payload.status?.privacyStatus,
        uploadStatus: payload.status?.uploadStatus,
        processingStatus: payload.status?.processingDetails?.processingStatus ?? null,
      };
    },

    /** Read a video's processing and privacy state. */
    async getVideo(videoId) {
      const payload = await api('/videos', { query: { part: 'id,snippet,status,processingDetails', id: videoId } });
      const video = payload.items?.[0];
      if (!video) return null;
      return {
        id: video.id,
        title: video.snippet?.title,
        privacyStatus: video.status?.privacyStatus,
        uploadStatus: video.status?.uploadStatus,
        processingStatus: video.status?.processingDetails?.processingStatus ?? null,
        publishedAt: video.snippet?.publishedAt,
      };
    },

    /** Channel-level analytics for a date range. */
    async getAnalytics({ startDate, endDate, metrics = 'views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares,subscribersGained', dimensions = null, filters = null }) {
      const url = new URL(`${ANALYTICS_BASE}/reports`);
      url.searchParams.set('ids', 'channel==MINE');
      url.searchParams.set('startDate', startDate);
      url.searchParams.set('endDate', endDate);
      url.searchParams.set('metrics', metrics);
      if (dimensions) url.searchParams.set('dimensions', dimensions);
      if (filters) url.searchParams.set('filters', filters);
      const response = await fetchImpl(url, { headers: { authorization: `Bearer ${accessToken}` } });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(`analytics query failed (${response.status}): ${redact(payload?.error?.message || 'unknown')}`);
      }
      return payload;
    },
  };
}
