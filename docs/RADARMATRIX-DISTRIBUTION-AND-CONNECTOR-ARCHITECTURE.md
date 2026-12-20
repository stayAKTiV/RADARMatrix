# RADARMatrix connector and distribution architecture

## Operating boundary

RADARMatrix is the execution and orchestration layer for Royal Empire Management and RADARCharts. ChatGPT's connected apps are separate OAuth connections: they do not transfer their access tokens or scopes into the Render service. Every provider must be authorized directly for the Matrix integration, or accessed through a documented partner API with its own account connection.

## Distribution source of truth

1. Read the approved RADARSite sitemap and canonical content metadata.
2. Resolve each URL to a content record: canonical URL, title, excerpt, hero media, content type, publication timestamp, artist/project identity, campaign tags and rights/approval state.
3. Build a platform-specific derivative from the canonical record; never scrape arbitrary page text as a substitute for the sitemap metadata.
4. Validate platform constraints, rights, media dimensions, captions, link policy and destination account.
5. Create a distribution job with an idempotency key based on canonical URL + channel + format + content version.
6. Route the job through preview and approval. Publish only after the approved job is released to the platform adapter.
7. Persist provider response IDs, timestamps, URLs, retry state and audit evidence.

## Channel policy

| Channel | Intended operation | RADARMatrix guard |
|---|---|---|
| Instagram | Story publication only | Hard allowlist: Story endpoint/format only. Reject feed posts, carousels, Reels, comments, DMs and other write operations. |
| TikTok | Approved short-video publication and analytics | Require connected Business/Creator account and platform-approved publish permissions. |
| LinkedIn | Approved company-page posts and analytics | Restrict writes to selected REM/RADAR company pages. |
| X | Approved posts and analytics | Account-level OAuth; rate limits and post approval. |
| YouTube | Video/Shorts upload, metadata and analytics | Uploads remain approval-gated; never infer that an upload is a Short solely from aspect ratio. |
| Facebook Pages | Approved page posts and analytics | Explicit page selection and approval. |
| Gmail | Read, draft and send operational mail | Draft by default; sending requires explicit approval. |
| GitHub | Repository, branch, commit, PR and Actions operations | Broad repo scope only after OAuth authorization; deletion, force-push, merge and release remain separately approved. |
| Google Ads | Reporting, campaign and ad-group management | Read by default; budget, bid, targeting and campaign-state changes require approval. |
| GA4 / Search Console / AdSense | Reporting and diagnostics | Read-only analytics unless a distinct supported write capability is verified. |
| Spotify | Artist/catalogue metadata and supported playlist operations | Spotify Web API does not provide a general music-release upload workflow; release delivery remains with the distributor/label pipeline. |

## Connector implementation sequence

1. **Identity and connection inventory:** OAuth authorization state, scopes, account/page/channel identifiers, token expiry, refresh state, webhook status and last successful health check.
2. **Read adapters:** GitHub, Gmail, RADARSite sitemap, Search Console/GA4, YouTube, TikTok, Instagram, LinkedIn, X and Spotify metadata.
3. **Distribution adapter contract:** normalized media, caption, destination, format, scheduled time, approval reference, idempotency key and provider result.
4. **Write adapters:** enable one platform at a time after developer-app review and OAuth scope confirmation. Instagram Story-only is a hard server-side restriction, not just a UI setting.
5. **Automation:** sitemap watcher, queue, scheduler, retry/backoff, deduplication, dead-letter queue, audit log and alerting.
6. **Governance:** explicit approval for public posts, outbound mail, paid spend, deletion, permission changes, repository merges and production deployment.

## Existing ChatGPT connections

The ChatGPT profile's GitHub, Gmail, Canva, WordPress, OpenSEO and Ads Manager connections are useful inside ChatGPT. They are not automatically callable by the public RADARMatrix server. The server needs its own supported OAuth app registrations and user authorization. A ChatGPT connector can be added as a separate remote MCP connection only after the Matrix MCP service is deployed with authentication and its tool scopes are documented.

## Current state

This document is the implementation contract, not evidence that the listed provider adapters are connected. Provider status must remain UNKNOWN/NOT_CONFIGURED until a real OAuth handshake and live API health check succeed.
