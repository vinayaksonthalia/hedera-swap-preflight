# Gate 2 Verification Evidence — Hedera Swap Preflight (Offline)

**Status**: `GATE_2_COMPLETE` (Offline Frozen Cases, Deterministic Baseline & SQLite Recovery Verified)  
**Date**: 2026-12-05

---

## 1. Frozen Advisory Cases & Deterministic Baseline Results

All 16 frozen cases target the pinned `0.1 HBAR -> SAUCE` Hedera Testnet occurrence (`chainId: 296`, SaucerSwap V1 `0.0.19264`, `WHBAR 0.0.15058 -> SAUCE 0.0.1183558`, recipient `0.0.11745810`) and are evaluated by `evaluateAdvisoryState` (`src/preflight/evaluator.ts`) with zero wallet, RPC, disk, UI, or model dependencies.

### Split Integrity
- **Test**: `Gate 2 Frozen Advisory Cases — Split Integrity` (`test/baseline.test.ts`)
- **Result**: **PASS (1/1)** — `development` (8 cases) and `held-out` (8 cases) have zero `paraphraseGroup` leakage across splits.

### `development` Split (8/8 Passed)

| Case ID | Provenance | Paraphrase Group | Expected Public / Private | Result | Basis / Scenario |
| --- | --- | --- | --- | --- | --- |
| `dev-01-active-incident` | `synthetic` | `dev-active-v1` | `APPLIES` / `HOLD` | **PASS** | Active trusted incident on matching Testnet V1 route holds execution |
| `dev-02-unrelated-v2-mainnet` | `synthetic` | `dev-unrelated-ui` | `OUT_OF_SCOPE` / `ELIGIBLE_UNDER_POLICY` | **PASS** | Mainnet/V2 incident is out of scope for Testnet V1 WHBAR->SAUCE |
| `dev-03-explicit-matching-clearance` | `adapted` | `dev-explicit-clear` | `APPLIES` / `ELIGIBLE_UNDER_POLICY` | **PASS** | Trusted higher-revision explicit matching clearance lifts hold |
| `dev-04-partial-v2-clearance` | `adapted` | `dev-partial-v2` | `APPLIES` / `HOLD` | **PASS** | Partial V2-only clearance leaves V1 hold in place |
| `dev-05-negated-clearance` | `synthetic` | `dev-negated` | `APPLIES` / `HOLD` | **PASS** | Negated clearance phrasing ("not yet resolved") keeps hold active |
| `dev-06-untrusted-clearance-over-hold` | `synthetic` | `dev-untrusted-clear` | `APPLIES` / `HOLD` | **PASS** | Untrusted/pasted-only clearance cannot override an active trusted hold |
| `dev-07-conflicting-equal-revision` | `synthetic` | `dev-conflict` | `NEEDS_REVIEW` / `HOLD` | **PASS** | Contradictory equal-revision updates trigger review and retain hold |
| `dev-08-expired-occurrence` | `synthetic` | `dev-expired` | `APPLIES` / `HOLD` | **PASS** | Expired occurrence blocks execution even without an active incident |

### `held-out` Split (8/8 Passed)

| Case ID | Provenance | Paraphrase Group | Expected Public / Private | Result | Basis / Scenario |
| --- | --- | --- | --- | --- | --- |
| `heldout-01-active-incident-paraphrase-a` | `adapted` | `heldout-active-halt` | `APPLIES` / `HOLD` | **PASS** | Active incident paraphrase A holds matching Testnet V1 route |
| `heldout-02-active-incident-paraphrase-b` | `adapted` | `heldout-active-halt` | `APPLIES` / `HOLD` | **PASS** | Active incident paraphrase B (same `paraphraseGroup`) holds route |
| `heldout-03-partial-liquidity-only` | `synthetic` | `heldout-partial-liq` | `APPLIES` / `HOLD` | **PASS** | Liquidity-only clearance leaves router/swap hold active |
| `heldout-04-unrelated-resolution-leaves-hold` | `synthetic` | `heldout-unrelated-res` | `APPLIES` / `HOLD` | **PASS** | Resolution for an unrelated incidentId/route leaves active hold intact |
| `heldout-05-stale-clearance` | `synthetic` | `heldout-stale-age` | `NEEDS_REVIEW` / `REVIEW` | **PASS** | Stale clearance notice beyond freshness window requires review |
| `heldout-06-out-of-order-stale-rev` | `synthetic` | `heldout-stale-rev` | `APPLIES` / `HOLD` | **PASS** | Older-revision clearance arriving out of order cannot clear newer hold |
| `heldout-07-untrusted-incident-only` | `synthetic` | `heldout-untrusted-warn` | `NEEDS_REVIEW` / `REVIEW` | **PASS** | Untrusted/pasted-only incident warning routes to `NEEDS_REVIEW` / `REVIEW` |
| `heldout-08-explicit-matching-clearance` | `historical` | `heldout-explicit-clear` | `APPLIES` / `ELIGIBLE_UNDER_POLICY` | **PASS** | Historical matching clearance lifts hold cleanly |

---

## 2. SQLite Occurrence Tracking & Recovery Results

Implemented in `src/testnet/occurrenceStore.ts` (`node:sqlite` `DatabaseSync`, WAL mode, `BEGIN IMMEDIATE` atomic claim, mandate budget reservation/release, `policyRevision`/`evidenceRevision`/`expiryMs` binding) and `src/testnet/runner.ts` (`OccurrenceRunner` with mock `SwapSigner` and mock `SwapSubmitter`; zero private keys or raw signed tx bytes stored).

### Recovery Test Suite (`test/recovery.test.ts` — 6/6 Passed)

1. `allows only one claim and at most one txHash/broadcast on competing simultaneous triggers` — **PASS**
2. `resumes and reconciles SIGNED_NOT_SENT after restart using original txHash without re-signing` — **PASS**
3. `keeps BROADCAST_PENDING on timeout/UNKNOWN, reconciles by original txHash, and blocks replacement` — **PASS**
4. `transitions from pending to CONFIRMED on delayed receipt when SAUCE delta >= minOut` — **PASS**
5. `transitions to FAILED with reason on definitive revert/rejection and blocks silent duplicate retry` — **PASS**
6. `makes zero signing calls when decision is HOLD, REVIEW, or expired` — **PASS**

---

## 3. Full Offline Verification Summary

- **`npm run typecheck`** (`tsc --noEmit`): Exited `0` (0 errors).
- **`npm test`** (`tsx --test test/*.test.ts`): Exited `0` — **34/34 passed**, 0 failed, 0 skipped across **7 suites**:
  - `Gate 2 Frozen Advisory Cases — Split Integrity`: `1/1`
  - `Gate 2 Deterministic Baseline — development split (8 cases)`: `8/8`
  - `Gate 2 Deterministic Baseline — held-out split (8 cases)`: `8/8`
  - `Integer amount conversions`: `4/4`
  - `Minimum output calculation (calculateMinOut)`: `3/3`
  - `Network and route validation`: `4/4`
  - `Gate 2 SQLite occurrence tracking and recovery`: `6/6`
- **Secrets & Preservation**: `src/testnet/smokeSwap.ts` and `test/preflight.test.ts` preserved untouched; `.env` and `*.sqlite`/`*.db` ignored by `.gitignore`; zero private keys or raw signed transaction bytes in Git, SQLite, code, or docs.
