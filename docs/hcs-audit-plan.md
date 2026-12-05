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

---

## 4. Restart-Safe Store, One-Shot Publish CLI (`npm run hcs-audit`) & Offline Tests

- **Restart-Safe SQLite Store (`src/hcs/auditStore.ts` — `HcsAuditStore`)**:
  - Uses `node:sqlite` (`DatabaseSync`, WAL mode, `BEGIN IMMEDIATE`) on a separate `.hcs-audit.sqlite` DB (never touching `.agent-demo.sqlite`).
  - Tracks `hcs_topics` (`NOT_CREATED` | `CREATE_ATTEMPTED` | `CREATED` | `UNCERTAIN`) and `hcs_messages` (`NOT_SENT` | `SUBMIT_ATTEMPTED` | `PUBLISHED` | `UNCERTAIN`), persisting `txId` and `CREATE_ATTEMPTED` / `SUBMIT_ATTEMPTED` **before** calling any network submitter.
- **Testnet Publisher & Orchestrator (`src/hcs/testnetPublisher.ts` — `HederaTestnetHcsAdapter`, `OneShotHcsOrchestrator`)**:
  - Enforces `feeCeilingHbar` (`0.5 HBAR`) before any write.
  - Reconciles `CREATE_ATTEMPTED`/`UNCERTAIN` and `SUBMIT_ATTEMPTED`/`UNCERTAIN` via Mirror Node first, stopping with `RECONCILIATION_REQUIRED` if still unknown/pending (never creating a second topic or submitting a duplicate message).
  - Supports partial completion (if `HOLD` is `PUBLISHED` and `EXECUTE` is `NOT_SENT`, publishes only `EXECUTE` to the existing `topicId`).
- **One-Shot Publish CLI (`src/cli/publishHcs.ts`, `npm run hcs-audit`)**:
  - Defaults to `--preview` (`networkWrites: 0`); `--publish --confirm-hcs-publish --fee-ceiling-hbar 0.5` refuses without `--confirm-hcs-publish`.
  - **Observed `--preview` (`npm run hcs-audit`)**:
    - Funding account: `0.0.11745810` (`7.89183037 HBAR`)
    - Topic permissions: `adminKey: "none (immutable)"`, `submitKey: "0.0.11745810 ECDSA public key"`
    - Payload byte sizes: `hcs-audit-gate4-demo-01-step1-hold` (`734` UTF-8 bytes, `txHash: null`), `hcs-audit-gate4-demo-01-step2-execute` (`809` UTF-8 bytes, `txHash: "0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb"`)
    - Fee estimate & cap: `0.052–0.21 HBAR` est (`TopicCreateTransaction` `0.05–0.20`, `2 × TopicMessageSubmitTransaction` `0.002–0.01`), SDK caps `0.25` + `0.05`/msg, `feeCeilingHbar: "0.5 HBAR"`
    - `.hcs-audit.sqlite` state: `topicState: "NOT_CREATED"`, both messages `NOT_SENT`
- **Offline Reconciliation & Partial-Completion Tests (`test/hcs-publisher.test.ts` — 4/4 Passed)**:
  1. `--preview outputs exact payloads, byte sizes, funding account, permissions, fee cap, and 0 network writes` — **PASS**
  2. `reconciles unresolved topic CREATE_ATTEMPTED -> CREATED or stops with RECONCILIATION_REQUIRED` — **PASS**
  3. `reconciles unresolved message SUBMIT_ATTEMPTED and handles partial completion (HOLD published, EXECUTE not sent)` — **PASS**
  4. `enforces feeCeilingHbar before any topic creation or message submission` — **PASS**
- **Full Check**: `npm run build` (`0`), `npm run typecheck` (`0`), `npm test` (**69/69 passed across 15 suites**).

---

## 5. SHA-256 Reconciliation Tightening & Live Publish Attempt (`2026-12-06`)

- **SHA-256 Payload Verification (`src/hcs/testnetPublisher.ts`, `test/hcs-publisher.test.ts`)**:
  - During `SUBMIT_ATTEMPTED` / `UNCERTAIN` reconciliation, `OneShotHcsOrchestrator` decodes the Mirror Node topic message, computes its UTF-8 `sha256`, and compares it against `stored.payloadSha256` before marking `PUBLISHED`. On mismatch (`PAYLOAD_SHA256_MISMATCH`), it marks `UNCERTAIN` and stops with `RECONCILIATION_REQUIRED`.
  - Regression test `stops with RECONCILIATION_REQUIRED and leaves message UNCERTAIN if decoded Mirror Node SHA-256 mismatches stored payloadSha256` passes (`5/5` in `test/hcs-publisher.test.ts`; **70/70** total across **15 suites**).
  - Configured SDK `maxTransactionFee`: `0.25 HBAR` (`TopicCreateTransaction`) + `0.05 HBAR` × 2 (`TopicMessageSubmitTransaction`) = `0.35 HBAR` total <= `0.5 HBAR` ceiling.
- **Live Publish Attempt — Blocked by Sandbox gRPC Proxy**:
  - **Command**: `npm run hcs-audit -- --publish --confirm-hcs-publish --fee-ceiling-hbar 0.5`
  - **Error**: Sandbox proxy blocked raw Hedera consensus gRPC port `50211` (`Failed to connect to <node-ip>:50211 through proxy 127.0.0.1:58261 with status 400`, `GrpcServiceError: Status: DEADLINE_EXCEEDED, Code: 4`).
  - **Restart-Safe Outcome**: `.hcs-audit.sqlite` recorded `txId: "0.0.11745810@1796509080.117761114"`, `state: "UNCERTAIN"`, and returned `status: "RECONCILIATION_REQUIRED"` (zero topic created, zero messages submitted, zero HBAR spent). Mirror Node `GET /api/v1/transactions/0.0.11745810-1796509080-117761114` returned `HTTP/2 404` (never reached consensus).
  - The original attempt was preserved in `hcs_topic_recovery_history` after checking that its validity window had passed, the consensus receipt was unavailable, and Mirror Node showed no record while indexing later transactions.

## 6. Codex Retry and Testnet Fee Estimate (2026-12-06)

- Codex reached the Testnet consensus nodes and ran the one-shot publisher with its existing caps. Mirror Node recorded `INSUFFICIENT_TX_FEE` for `0.0.11745810-1796509400-600847255` with a maximum fee of **0.25 test HBAR** and a charged fee of **0.00214653 test HBAR**. No topic ID was allocated and no messages were submitted. The publisher retained the transaction ID in the audit database for reconciliation.
- A read-only Mirror Node estimate for the same topic structure and message sizes returned approximately **0.42930738**, **0.01290326**, and **0.01399800 test HBAR** at the observed Testnet exchange rate. The original estimate in the preview understated the topic-create fee.
- A future retry would need approval to revise the per-transaction caps. Proposed maximums of **0.46 test HBAR for creation** and **0.018 test HBAR per message** leave the maximum cumulative charge, including the failed attempt, at **0.49814653 test HBAR**. Recheck the live estimate before submitting and archive the failed receipt. Preserve the audit database and existing swap receipt.

[Rejected Testnet transaction](https://hashscan.io/testnet/transaction/0.0.11745810-1796509400-600847255) · [Hedera fee estimation documentation](https://hedera.com/blog/hip-1261-a-developer-guide-to-simple-fees/)

## 7. Published and Independently Verified on Testnet (2026-12-06)

After approval, the publisher archived both earlier attempts in the audit database and created exactly one Testnet topic. The remaining CLI fee ceiling was `0.49785347 HBAR` after deducting the failed transaction’s charge. The SDK caps were `0.46 HBAR` for creation and `0.018 HBAR` per message.

| On-chain record | Transaction ID | Actual fee (test HBAR) |
| --- | --- | ---: |
| Create topic `0.0.11752691` | `0.0.11745810-1796509613-399163382` | 0.42930737 |
| Sequence 1 · retrospective HOLD | `0.0.11745810-1796509613-682511181` | 0.01290325 |
| Sequence 2 · retrospective EXECUTE | `0.0.11745810-1796509614-974298008` | 0.01399798 |

Mirror Node returned two messages. Both matched the canonical record bytes and the SHA-256 recorded in SQLite. The HOLD record has no swap hash. The EXECUTE record links the original confirmed Gate 4 swap. The records were published retrospectively from the labeled advisory replay.

The successful publication cost **0.45620860 test HBAR**. Including the earlier failed transaction, actual spend was **0.45835513 test HBAR** against the approved **0.5** ceiling.

[HashScan topic](https://hashscan.io/testnet/topic/0.0.11752691) · [Mirror Node messages](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages?order=asc)
