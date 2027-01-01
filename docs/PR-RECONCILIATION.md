# PR and Branch Reconciliation

Audit date: 2027-01-01. Repository: `stayAKTiV/RADARMatrix`. Verified starting `main`: `747cc2381d368147821007be6d06ef2c5c393ace`.

No PR was merged, closed, rebased, force-pushed, or deleted during this work. Recommendations require founder review.

| PR | Verified state | Classification and recommendation |
|---|---|---|
| #85 — project guide/source of truth | Open draft; base `main`; mergeable | Documentation is useful, but this branch now contains overlapping current architecture/status docs. Owner should review and close or rebase as superseded; do not merge both blindly. |
| #86 — Matrix brain shell/iOS UI | Open; base `main`; mergeable | Independent UI work. Left untouched. Requires separate UI review and owner merge decision. |
| #87 — canonical task envelope | Open draft; base `main`; head `31e5d96` | Required runtime work was reviewed. The canonical envelope, file/D1 idempotency, and related tests were consolidated into this branch. Unrelated skill-pack/logo changes were excluded. Original PR remains for owner disposition. |
| #88 — D1 persistence consolidation | Open draft; base `feat/canonical-task-envelope`; head `687948f` | Reviewed together with #87. Local D1 memory, encrypted backup/restore, and tests were consolidated. Remote Wrangler D1/R2 export/restore was excluded because it can mutate remote resources. Original PR remains for owner disposition. |
| #83 — Composio console session | Open; base `main`; `CONFLICTING` | Overlaps code already present on current `main`. Requires owner review and a fresh rebase/conflict resolution; not merged here. |
| #76 — guarded staging deployment | Open; base `main`; mergeable | Deployment-related and outside this branch’s local-only scope. Requires separate founder staging authorization and acceptance evidence. |
| #66 — founder passcode/API key | Open draft; base `main`; `CONFLICTING` | Authentication code overlaps current `main`; requires owner review and rebase. No authentication weakening was made. |
| #65 — confined repository MCP tools | Open draft; base `vibe/mcp-transport-02` | Stacked on an older transport branch. Likely superseded by later merged transport work, but requires code comparison and owner decision. |
| #64 — model-backed agent worker preparation | Open draft; base `vibe/repo-recovery-01` | Stacked on an older recovery branch. Requires comparison with current worker/model connectivity before any disposition. |
| #63 — official MCP transport/OAuth | MERGED | Preserved; its functionality remains in `main`. |
| #71 — Master Intelligence execution | MERGED | Preserved; the shared facade reuses rather than replaces this engine. |

Other open PRs were inventoried but left unchanged. Older security, execution, and integration branches were not used as sources for overwriting current `main` implementations.

## Consolidation rule

The new branch starts from verified `main` and contains only the reviewed local canonical-envelope and persistence subset plus the shared-brain/API/channel work. It does not stack on PR #87/#88 branches and does not include their unrelated skill-pack or remote-production changes.
