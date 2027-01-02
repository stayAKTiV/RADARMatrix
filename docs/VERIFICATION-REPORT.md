# RADARMatrix verification report

Status date: 2027-01-01
Branch: `vibe/unified-brain-core-605ba3`
Verified starting `main`: `747cc2381d368147821007be6d06ef2c5c393ace`

This report records local repository evidence only. It does not certify a production deployment, live provider, messaging account, Cloudflare D1/R2 resource, or external MCP client.

## Baseline

At the verified starting commit:

- `npm test`: **60 suites, 827 checks passed; 0 failed**.
- `npm run typecheck`: passed.
- `npm run check:authority-boundary`: passed.
- `npm run typecheck:matrix-console`: passed.
- `npm run build:matrix-console`: passed; existing Vite chunk-size warning.
- `npm run test:deployment`: passed; production API fails closed with expected `503`.

## Final local verification

| Command | Result |
|---|---|
| `npm test` | **PASS — 67 suites, 880 checks passed; 0 failed** |
| `npm run typecheck` | PASS |
| `npm run check:authority-boundary` | PASS — complete source scan and protected module loading policy clean |
| `npm run test:deployment` | PASS — production API fails closed with `503` |
| `npm run typecheck:matrix-console` | PASS |
| `npm run build:matrix-console` | PASS — Vite chunk-size warning only |
| `node --test tests/oauth-server.test.mjs tests/mcp-server.test.mjs tests/mcp-production.test.mjs` | PASS — 14 tests |
| `node tests/protocol-negotiation.test.mjs` | PASS — 4 tests |
| `node tests/provider-and-clients.test.mjs` | PASS — 4 tests |
| `node tests/v1-routes.test.mjs` | PASS — 8 tests, including role/scope/tool-grant and pairing denial regressions |
| `node tests/matrix-api-tool-approval-routes.test.mjs` | PASS — 12 tests, including anonymous legacy-chat rejection |

Additional focused evidence from this implementation includes canonical task envelope (12 tests), persistence consolidation (12), shared brain (6), channels (6), worker bundle (9), authority hardening (19), and Master Intelligence execution (11). The final full suite includes the repository test-runner coverage; the focused commands provide readable per-contract evidence.

## Known failure

`npm run test:matrix-console` fails with:

```text
Error: missing required screen/truth marker: NeuralRegionFocus
```

The marker is absent from both `origin/main` and this branch's `apps/matrix-console/src/App.tsx`. This is a **pre-existing failure**, not a passing smoke result and not a regression introduced by this branch. The assertion was not deleted or weakened. Generated `apps/matrix-console/dist` changes from local builds were restored and are not deliverables.

## Protocol limitation

The installed `@modelcontextprotocol/sdk` version is `1.32.3`. It supports `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, and `2024-10-07`; it does **not** support the requested `2026-07-28` revision. The negotiation guard rejects unsupported revisions explicitly. SDK/spec upgrade and new acceptance tests remain **BLOCKED** pending that upgrade.

## Not verified / founder gates

- No production deployment, production migration, remote D1/R2 write, webhook/cron activation, credential change, live messaging activation, or PR merge was performed.
- Live provider invocation and model receipts, real OAuth/MCP client onboarding, and real channel inbound-to-reply acceptance remain unverified.
- Multi-instance D1 correctness for OAuth, membership, idempotency, approvals, and rate limits remains unverified; current file stores are development fixtures.
- Distributed quota support and dedicated staging Worker acceptance remain outstanding.
- Instagram DMs require Meta eligibility/app approval; Apple/iMessage remains `BLOCKED` without a legitimate supported route.
- Production migration, deployment, live activation, and merge require separate founder authorization.

See [OPERATIONAL-ACCEPTANCE.md](OPERATIONAL-ACCEPTANCE.md), [MIGRATION-RUNBOOK.md](MIGRATION-RUNBOOK.md), and [PR-RECONCILIATION.md](PR-RECONCILIATION.md).
