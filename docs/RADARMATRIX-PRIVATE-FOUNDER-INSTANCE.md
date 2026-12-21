# RADARMatrix — Private Founder Instance Policy

Status: required product policy  
Owner: RADARCharts by REM / Royal Empire Management  
Default operator count: one founder-controlled operator

## Product identity

RADARMatrix is a private, founder-authored AI operating environment for the REM brand. It is not a public SaaS product, public chatbot, public agent marketplace, multi-tenant community platform or public developer service.

The default instance is operated by one authorized founder. The system must not offer public sign-up, public account creation, public workspace discovery or anonymous access to private agents.

## Access policy

- One founder principal is the default operator.
- Enrolment is owner-controlled and must not be exposed as public self-registration.
- All browser, desktop, terminal, IDE, API, MCP and messaging access resolves to the same founder principal and authorization policy.
- Pair a messaging sender to the founder principal using a one-time challenge initiated from the authenticated Matrix console. Never trust a display name, phone number, username or profile photo alone.
- Unknown senders can only receive a non-sensitive public-safe response. They cannot query private memory, project files, repository content, account data, tools or operational status.
- Do not add public invitation links, public bot commands that reveal data, anonymous MCP access, or unscoped API keys.
- Support emergency session revocation, device/session inventory and an owner-controlled recovery procedure.
- Keep a recovery path independent of the primary TOTP device, but do not weaken the normal login flow.

## Private does not mean unauthenticated

Single-operator mode removes unnecessary user-management complexity; it does not remove authentication, authorization, audit logging, encryption, network isolation, rate limiting, backup, or approval checks.

TOTP protects interactive operator login. API/MCP clients use separate revocable credentials. Messaging adapters verify provider webhook signatures and map senders to the founder principal only after pairing.

## Delegated execution

CZA OF REM is the executive intelligence twin and can prepare work across authorized REM projects. Its identity is not the founder's legal identity and it does not inherit unrestricted authority.

The following require explicit founder approval unless a separately documented narrow policy is approved:
- Publishing or sending external communications.
- Increasing ad spend, changing budgets or activating paid campaigns.
- Merging code or deploying to production.
- Deleting data, credentials, repositories or accounts.
- Creating or changing provider permissions, secrets or payment settings.
- Any action that is irreversible, financial, public or materially consequential.

The agent may autonomously inspect, plan, draft, test in isolated branches, monitor, summarize and perform explicitly delegated low-risk maintenance.

## Data ownership and portability

- Brand knowledge, agent instructions, task history, workspace files and project metadata must be exportable in documented formats.
- Use open-source components and standard interfaces wherever practical.
- Do not make Windsor.ai, any LLM host, a messaging provider or one cloud host the only copy of business data.
- Store provider credentials in server-side secret storage; never commit them or include them in prompts, browser bundles or logs.
- Keep backups encrypted and separate from the live VM.
- Provide documented migration and restore procedures.

## Cost policy

Default target is free or low-cost infrastructure and open-source software. Do not add paid infrastructure or model subscriptions without an explicit owner decision.

The application cannot override third-party API prices, usage quotas, provider eligibility, account reviews, rate limits, messaging policies, or cloud-provider free-tier terms. Display these as provider constraints rather than internal product restrictions.

## Social publishing guardrails

Windsor.ai is connected to the ChatGPT environment and currently reports these connected accounts:
- Facebook: RADARCharts; Gerald Stephen
- Instagram: remradar
- TikTok Organic: THE RADARCharts by REM
- Search Console: https://radarcharts.net/

These are confirmed in the connected Windsor.ai connector inventory on 2026-12-20. This does not prove that RADARMatrix's own server has been authorized to Windsor.ai; it needs a separate server-side API/MCP credential and a tested adapter.

Instagram account remradar exposes provider actions for feed image posts, carousels, video posts, Stories, comment operations and message replies. RADARMatrix must enforce the owner's Stories-only publishing policy:
- Allow Instagram Story publishing only (create_story).
- Deny create_image_post, create_carousel_post and create_video_post at the Matrix policy layer, even though Windsor exposes them.
- Keep Instagram DM reply and comment moderation permissions separate from publishing.
- Add tests that prove feed/Reels publishing is denied by policy.
- Never change this policy unless the owner explicitly asks.

Facebook Ads actions include campaign/adset/ad activation and budget changes. These are financially consequential and must always use explicit approval. TikTok Organic currently exposes video post and comment moderation actions; use only after the owner approves the account-specific content and action.

## Status truthfulness

Show separately:
- Connected in ChatGPT.
- Account authorized in Windsor.ai.
- Server-side RADARMatrix credential configured.
- Webhook/API reachable.
- Capability allowed by Matrix policy.
- Last verified successful operation.

Never display CONNECTED or ACTIVE just because a connector appears in a catalogue.
