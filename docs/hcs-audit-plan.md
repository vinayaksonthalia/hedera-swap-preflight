# HCS Retrospective Decision Audit Trail & Testnet Publication Plan

**Status**: `OFFLINE_VERIFIED_AWAITING_APPROVAL` (No Hedera Testnet topic created; zero HCS messages published)  
**Date**: 2026-12-06

---

## 1. Offline-First HCS Audit Architecture (`src/hcs/`)

- **Fixed-Allowlist Serializer (`src/hcs/auditRecord.ts`)**: `buildGate4RetrospectiveAuditRecords()` and `serializeAllowlistedAuditRecord(input)` emit deterministic, fixed-allowlist JSON records (`schemaVersion: "hedera-swap-preflight.hcs-audit.v1"`, `recordType: "RETROSPECTIVE_AUDIT_RECORD"`, `provenance: "DEMO_ADAPTED_REPLAY"`).
  - Throws if a `HOLD` record attempts to attach a `txHash` or if any unexpected/credential-like keys or arbitrary pasted notice text are passed.
- **Idempotent, Failure-Isolated Publisher (`src/hcs/publisher.ts`)**:
  - `MockHcsPublisher` tracks published `recordId`s in memory (or an optional audit-only store, never touching `.agent-demo.sqlite`) and returns `ALREADY_PUBLISHED` on duplicate `recordId` submissions.
  - `publishGate4AuditTrail(records, publisher)` catches publisher errors and returns `{ status: "PUBLISH_FAILED", error, swapTriggered: false }`, guaranteeing that an HCS publishing failure cannot trigger or repeat a swap.
- **Offline Verification (`test/hcs-audit.test.ts`)**: `4/4` passing (`npm run build` exited `0`, `npm run typecheck` exited `0`, `npm test` **65/65 passed across 14 suites**).

---

## 2. Sample Serialized Retrospective Audit Records (`DEMO_ADAPTED_REPLAY`)

### Record 1 — Step 1 Partial V2-Only Clearance (`HOLD`, `txHash: null`)
```json
{
  "schemaVersion": "hedera-swap-preflight.hcs-audit.v1",
  "recordType": "RETROSPECTIVE_AUDIT_RECORD",
  "provenance": "DEMO_ADAPTED_REPLAY",
  "recordId": "hcs-audit-gate4-demo-01-step1-hold",
  "occurrenceKey": "hedera-testnet-v1-hbar-sauce-demo-01",
  "dueWindow": "2026-12-05-gate4-demo-01",
  "decision": "HOLD",
  "policyReason": "PARTIAL_CLEARANCE_HOLD",
  "evidenceReference": {
    "noticeId": "demo-replay-inc-1-rev2",
    "incidentId": "DEMO-INC-V1-001",
    "revision": 2,
    "publishedAtIso": "2026-12-05T19:15:51.000Z",
    "sourceId": "demo-replay-saucerswap-feed"
  },
  "route": {
    "environment": "testnet",
    "chainId": 296,
    "venue": "saucerswap",
    "version": "v1",
    "operation": "swap",
    "routerAccountId": "0.0.19264",
    "pair": "WHBAR (0.0.15058) -> SAUCE (0.0.1183558)",
    "amountHbar": "0.1"
  },
  "txHash": null
}
```

### Record 2 — Step 2 Explicit Matching V1 Clearance (`EXECUTE`, Linked Gate 4 `txHash`)
```json
{
  "schemaVersion": "hedera-swap-preflight.hcs-audit.v1",
  "recordType": "RETROSPECTIVE_AUDIT_RECORD",
  "provenance": "DEMO_ADAPTED_REPLAY",
  "recordId": "hcs-audit-gate4-demo-01-step2-execute",
  "occurrenceKey": "hedera-testnet-v1-hbar-sauce-demo-01",
  "dueWindow": "2026-12-05-gate4-demo-01",
  "decision": "EXECUTE",
  "policyReason": "EXPLICIT_MATCHING_CLEARANCE",
  "evidenceReference": {
    "noticeId": "demo-replay-inc-1-rev3",
    "incidentId": "DEMO-INC-V1-001",
    "revision": 3,
    "publishedAtIso": "2026-12-05T19:23:51.000Z",
    "sourceId": "demo-replay-saucerswap-feed"
  },
  "route": {
    "environment": "testnet",
    "chainId": 296,
    "venue": "saucerswap",
    "version": "v1",
    "operation": "swap",
    "routerAccountId": "0.0.19264",
    "pair": "WHBAR (0.0.15058) -> SAUCE (0.0.1183558)",
    "amountHbar": "0.1"
  },
  "txHash": "0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb"
}
```

---

## 3. Proposed One-Time Hedera Testnet Publication Plan (Requires Explicit Approval)

1. **Step 1 — Create HCS Topic (`TopicCreateTransaction`)**:
   - Configuration: No admin/submit key (or pinned operator submit key), memo `"hedera-swap-preflight Gate 4 retrospective audit"`.
   - Expected Fee: ~`0.01–0.02 USD` equivalent in test HBAR (typically ~`0.05–0.20` test HBAR).
2. **Step 2 — Submit Audit Messages (`2× TopicMessageSubmitTransaction`)**:
   - Message 1: Serialized `HOLD` record (`hcs-audit-gate4-demo-01-step1-hold`, `< 1 KB`).
   - Message 2: Serialized `EXECUTE` record (`hcs-audit-gate4-demo-01-step2-execute`, `< 1 KB`).
   - Expected Fee: ~`0.0001 USD` each (~`0.001–0.005` test HBAR each).
3. **Step 3 — Mirror Node & HashScan Verification**:
   - Query `GET https://testnet.mirrornode.hedera.com/api/v1/topics/{topicId}/messages`.
   - Decode the base64 `message` payload for `sequence_number` `1` and `2`, verifying `recordId`, `txHash: null` on `#1`, and `txHash: "0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb"` on `#2`.
   - Inspect public topic view at `https://hashscan.io/testnet/topic/{topicId}`.

> **Note on Deferred Shared Files**: `package.json` (which would hold `@hashgraph/sdk` if used for live HCS publication later) and `README.md` were intentionally left untouched in this pass to avoid colliding with concurrent UI work.
