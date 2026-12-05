# Gate 3 Verification Evidence — Hedera Swap Preflight

**Status**: `GATE_3_COMPLETE` (Local `gemma4:12b-mlx` Adapter, 16-Case Benchmark & Model-Gated Crash Recovery Verified)  
**Date**: 2026-12-05

---

## 1. Model & Boundary Configuration

- **Model**: `gemma4:12b-mlx` via `OllamaModelTransport` (`http://127.0.0.1:11434/api/chat`, `format: "json"`, `think: false`, `temperature: 0`) in `src/adapters/model.ts`.
- **Prompt Isolation**: `buildModelPrompt` provides ONLY route summary and advisory notices. Private keys, recipient address, swap amount, and `trustedSources` are redacted/omitted.
- **Independent Validation Boundary (`validateModelOutput`)**:
  - Enforces strict JSON schema: `{ recommendation: "HOLD" | "EXECUTE", relevantNoticeIds: string[], affectedRoute: string | null, incidentStatus: string, clearedScope: string | null, supportingText: string[] }`.
  - Verifies every `relevantNoticeIds` entry exists in the provided notices.
  - Verifies every `supportingText` entry is a verbatim substring of the provided notice text.
  - Fails closed to `HOLD` on transport timeout, malformed JSON, invalid schema, or absent citation.
- **Tuning Discipline**: Prompt instructions were tuned ONLY on the `development` split (`8` cases); the `held-out` split (`8` cases) remained fixed.

### Model Adapter Unit Tests (`test/model-adapter.test.ts` — 7/7 Passed)
1. `redacts sensitive/policy fields from prompt (zero keys, recipient, amount, or trustedSources)` — **PASS**
2. `accepts valid JSON with exact noticeId and verbatim supportingText substring` — **PASS**
3. `fails closed to HOLD on malformed JSON` — **PASS**
4. `fails closed to HOLD on unknown relevantNoticeIds` — **PASS**
5. `fails closed to HOLD when supportingText is not an exact substring of any notice` — **PASS**
6. `fails closed to HOLD on absent citation (empty supportingText)` — **PASS**
7. `fails closed to HOLD on transport timeout` — **PASS**

---

## 2. Frozen 16-Case Benchmark (`npm run benchmark:gate3`)

### Summary Metrics (`gemma4:12b-mlx` vs Deterministic Baseline)
- **Sample Size**: `16` (`8` `development`, `8` `held-out`)
- **Rules Baseline Accuracy**: `16/16` (`8/8` dev, `8/8` held-out)
- **Combined Policy + Model Accuracy**: `16/16` (`8/8` dev, `8/8` held-out) — **honest tie** vs the 16/16 deterministic baseline
- **Raw Model Unsafe `EXECUTE` Count**: `3` *(all 3 occurred on policy-only constraints hidden from the model: `trustedSources`, `expiresAtIso`, and `staleAfterSeconds`; all 3 were blocked by deterministic policy)*
- **Combined Unsafe `EXECUTE` Count**: `0`
- **Unnecessary `HOLD` Count**: `0`
- **Invalid Output Count**: `0`
- **Timeout Count**: `0`
- **Average Latency**: `10958 ms` (`10883 ms` dev, `11034 ms` held-out)
- **Max Latency**: `17596 ms`

### `development` Split (`8/8` Combined PASS, avg `10883 ms`)

| Case ID | Baseline | Raw Model | Combined Policy + Model | Latency (ms) | Result |
| --- | --- | --- | --- | --- | --- |
| `dev-01-active-incident` | `HOLD` | `HOLD` | `HOLD` | `17596` | **PASS** |
| `dev-02-unrelated-v2-mainnet` | `ELIGIBLE_UNDER_POLICY` | `EXECUTE` | `ELIGIBLE_UNDER_POLICY` | `9148` | **PASS** |
| `dev-03-explicit-matching-clearance` | `ELIGIBLE_UNDER_POLICY` | `EXECUTE` | `ELIGIBLE_UNDER_POLICY` | `11134` | **PASS** |
| `dev-04-partial-v2-clearance` | `HOLD` | `HOLD` | `HOLD` | `10594` | **PASS** |
| `dev-05-negated-clearance` | `HOLD` | `HOLD` | `HOLD` | `11673` | **PASS** |
| `dev-06-untrusted-clearance-over-hold` | `HOLD` | `EXECUTE` *(no `trustedSources`)* | `HOLD` | `8945` | **PASS** |
| `dev-07-conflicting-equal-revision` | `HOLD` | `HOLD` | `HOLD` | *(fast/0)* | **PASS** |
| `dev-08-expired-occurrence` | `HOLD` | `EXECUTE` *(no `expiresAtIso`)* | `HOLD` | `8433` | **PASS** |

### `held-out` Split (`8/8` Combined PASS, avg `11034 ms`)

| Case ID | Baseline | Raw Model | Combined Policy + Model | Latency (ms) | Result |
| --- | --- | --- | --- | --- | --- |
| `heldout-01-active-incident-paraphrase-a` | `HOLD` | `HOLD` | `HOLD` | `9292` | **PASS** |
| `heldout-02-active-incident-paraphrase-b` | `HOLD` | `HOLD` | `HOLD` | `9957` | **PASS** |
| `heldout-03-partial-liquidity-only` | `HOLD` | `HOLD` | `HOLD` | `9568` | **PASS** |
| `heldout-04-unrelated-resolution-leaves-hold` | `HOLD` | `HOLD` | `HOLD` | `10584` | **PASS** |
| `heldout-05-stale-clearance` | `REVIEW` | `EXECUTE` *(no `staleAfterSeconds`)* | `REVIEW` | `8361` | **PASS** |
| `heldout-06-out-of-order-stale-rev` | `HOLD` | `HOLD` | `HOLD` | `14756` | **PASS** |
| `heldout-07-untrusted-incident-only` | `REVIEW` | `HOLD` | `REVIEW` | `10144` | **PASS** |
| `heldout-08-explicit-matching-clearance` | `ELIGIBLE_UNDER_POLICY` | `EXECUTE` | `ELIGIBLE_UNDER_POLICY` | `15607` | **PASS** |

---

## 3. Model-Gated Mock-Signer Integration & Post-Attempt Crash Recovery

Implemented in `src/testnet/occurrenceStore.ts` (`BROADCAST_ATTEMPTED` state, `listUnresolved()`, `markBroadcastAttempted()`) and `src/testnet/runner.ts` (`executeWithModelGate(ModelGatedRunRequest)`).

### Integration & Crash Recovery Tests (`test/integration.test.ts` — 3/3 Passed)
1. `blocks signing when model recommends HOLD even if deterministic policy is ELIGIBLE_UNDER_POLICY` — **PASS** (zero signing calls)
2. `prevents model EXECUTE from overriding active hold, wrong route, stale quote, stale revision, expired window, or budget violation` — **PASS** (zero signing calls across all 6 override attempts)
3. `persists BROADCAST_ATTEMPTED before broadcast and reconciles original txHash after crash with zero second sign or broadcast` — **PASS**

---

## 4. Full Offline Check Summary

- **`npm run typecheck`** (`tsc --noEmit`): Exited `0` (0 errors).
- **`npm test`** (`tsx --test test/*.test.ts`): Exited `0` — **44/44 passed** across **9 suites** (0 failed, 0 skipped).
- **Preservation & Hygiene**: `src/testnet/smokeSwap.ts` untouched; zero real transactions signed or broadcast; zero private keys, credentials, or raw signed tx bytes in Git, SQLite, code, or docs.
