# RADARMatrix Channel Integration Matrix

## Common contract

All adapters use the same pipeline:

```text
webhook -> official verification -> normalization -> pairing -> canonical conversation
         -> shared brain/task correlation -> authorized reply -> receipt/audit
```

The server derives principal and workspace identity. A channel account or sender ID supplied by a client is never treated as founder identity. Unknown senders receive no founder memory, project tools, or administration.

## Integration matrix

| Channel | Authentication / verification | Scopes and restrictions | Adapter status | Webhook status | Test evidence | Operational health |
|---|---|---|---|---|---|---|
| Telegram | `X-Telegram-Bot-Api-Secret-Token`; official Bot API for replies | Private-chat pairing; update ID deduplication; attachments normalized as metadata | IMPLEMENTED, NOT LIVE-VERIFIED | Implemented | `tests/channels.test.mjs` | `AUTHENTICATION_REQUIRED` until bot/account credentials and live acceptance exist |
| Discord | Ed25519 interaction signature and timestamp | Bot/interaction conversations; official channel messages only | IMPLEMENTED, NOT LIVE-VERIFIED | Implemented | Channel tests and existing Discord verification suite | `AUTHENTICATION_REQUIRED` until public key/bot/account are configured and verified |
| WhatsApp | Cloud API `X-Hub-Signature-256` HMAC | Opt-in required; 24-hour customer-service window; templates supported | IMPLEMENTED, NOT LIVE-VERIFIED | Implemented | WhatsApp HMAC tests | `AUTHENTICATION_REQUIRED` until Cloud API credentials and number binding exist |
| Instagram | Meta eligibility and app approval required | Existing `@remradar` read-only pilot; Stories-only publishing restriction | `UNSUPPORTED` for DMs | Not enabled | Honest-state tests | `BLOCKED` for messaging until Meta approves an eligible API path |
| X | OAuth access token; official X API | Direct messages only where supported; rate-limit visibility; no scraping | IMPLEMENTED, NOT LIVE-VERIFIED | `UNSUPPORTED` without an official signed source | Adapter contract tests | `AUTHENTICATION_REQUIRED` until account authorization exists |
| Apple / iMessage | No invented cloud API | Apple Messages for Business or user-controlled Apple-device bridge required | `BLOCKED` | Not enabled | Honest-state tests | `BLOCKED` with exact reason |

A catalogue entry or configured environment-variable name is not an operational connection. Live health must come from an authorized provider check.

## Pairing flow

1. The founder starts pairing from the authenticated Matrix Console.
2. The server creates a short-lived challenge and returns its token once.
3. The external channel presents the challenge for the exact provider, account, and sender.
4. The server verifies the challenge, expiry, token hash, and founder confirmation.
5. The server stores the sender-to-principal mapping.
6. Future messages resolve to that principal; unknown senders are rejected with `SENDER_NOT_PAIRED`.

Pairing does not grant administrator role, tool access, or approval authority. Those remain separate capability checks.

## Adapter implementation notes

- **Telegram:** verifies the secret token, normalizes messages and attachments, deduplicates `update_id`, and uses the official Bot API for replies.
- **Discord:** verifies Ed25519 signatures over timestamp plus raw body and uses official channel-message APIs.
- **WhatsApp:** verifies the official HMAC header, normalizes inbound messages, supports text/template replies, and records opt-in/window metadata.
- **Instagram:** DM functionality remains separate from publishing. The Stories-only restriction is preserved; no broader permission is inferred.
- **X:** uses official OAuth and direct-message endpoints only. Browser automation and scraping are not substitutes.
- **Apple:** remains blocked until a legitimate, secure integration route is established.

## Required live acceptance

For each enabled channel, prove the complete path with a real authorized account: inbound webhook, signature verification, sender pairing, canonical conversation, shared brain routing, permission/approval, governed execution, result verification, response to the original channel, and memory/audit persistence. Mock tests do not satisfy this gate.
