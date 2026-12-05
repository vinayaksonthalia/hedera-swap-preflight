# Gate 4 Prep Verification Evidence — Hedera Swap Preflight

**Status**: `READY_FOR_APPROVAL` (Groq `openai/gpt-oss-20b` + Step 1/Step 2 Valid-Model Gate + Stable Occurrence ID + Dry-Run Verified; Paused for Explicit User Approval — Zero Signing / Zero Broadcasting)  
**Date**: 2026-12-05 / 2026-12-06

---

## 1. Groq `openai/gpt-oss-20b` Transport & Safety Architecture

- **Model Transport (`src/adapters/model.ts` — `GroqModelTransport`)**:
  - Endpoint: `POST https://api.groq.com/openai/v1/chat/completions`
  - Model: `openai/gpt-oss-20b`, `reasoning_effort: "low"`, `temperature: 0`
  - Structured Output: Strict `response_format: { type: "json_schema", json_schema: { name: "advisory_evaluation", strict: true, ... } }` matching the 6 fields of `ModelAdvisoryOutput` (`recommendation`, `relevantNoticeIds`, `affectedRoute`, `incidentStatus`, `clearedScope`, `supportingText`).
  - **No Fallback**: No automatic fallback to Ollama or OpenRouter.
  - **Fail-Closed Handling**: Missing `GROQ_API_KEY` (`GROQ_API_KEY_MISSING`), HTTP 429 (`GROQ_RATE_LIMIT`), non-2xx (`GROQ_API_ERROR`), timeout (`ModelTimeoutError`), or invalid/uncited output all fail closed to `HOLD`. `GROQ_API_KEY` is never logged or exposed.
- **CLI Entrypoint (`src/cli/agentDemo.ts` — `runAgentDemoCli`)**:
  - Stable `DEMO_OCCURRENCE_KEY`: `"hedera-testnet-v1-hbar-sauce-demo-01"` and `DEMO_DUE_WINDOW`: `"2026-12-05-gate4-demo-01"`.
  - Preserves existing-occurrence reconciliation first (`CONFIRMED` -> `ALREADY_CONFIRMED`; unresolved -> reconciles original `txHash` using persisted `before_sauce_units` / Mirror Node `token_transfers`, zero re-sign/broadcast).
  - For new occurrences (in both `--dry-run` and `--execute`), requires BOTH **Step 1** (`modelValid === true && modelRecommendation === 'HOLD' && policyOutcome === 'HOLD'`) and **Step 2** (`modelValid === true && modelRecommendation === 'EXECUTE' && policyOutcome === 'ELIGIBLE_UNDER_POLICY'`). Any validation/API failure returns `status: "BLOCKED"` with `blockedStep` (`"STEP_1"` | `"STEP_2"`) and `blockedReason` with zero signing and zero broadcast calls.
  - Uses dedicated `.agent-demo.sqlite` (ignored by `.gitignore`, not reset); `--execute --confirm-agent-demo --fee-ceiling-hbar <cap>` is wired to `LiveHederaSwapSigner` + `LiveHederaSwapSubmitter` (`src/testnet/liveAdapter.ts`) behind `executeWithModelGate`.
- **Provenance Label (`test/fixtures/demo-replay.ts`)**: `DEMO_ADAPTED_REPLAY` — explicitly disclaims that SaucerSwap did not issue a Testnet notice.

---

## 2. Offline Unit & Mock Tests (`npm run typecheck`, `npm test`)

- **`npm run typecheck`** (`tsc --noEmit`): Exited `0` (0 errors).
- **`npm test`** (`tsx --test test/*.test.ts`, 100% offline): Exited `0` — **55/55 passed** across **11 suites** (0 failed, 0 skipped):
  - `Gate 4 agent-demo quote binding & mock safety tests`: `7/7` (changed-quote `MIN_OUT_MISMATCH` rejection, duplicate prevention, model failure `HOLD`, partial/matching replay, `LiveHederaSwapSigner`/`LiveHederaSwapSubmitter` checks, CLI-restart SQLite reconciliation, and Step 1 HTTP 429 / invalid-output blocking both `--dry-run` and `--execute` with `status: "BLOCKED"` and zero sign/broadcast calls)
  - `GroqModelTransport (offline mock tests)`: `4/4`
  - `Gate 3 Model Adapter — Boundary Validation & Fail-Closed Behavior`: `7/7`
  - `Gate 3 model-gated mock-signer integration & crash recovery`: `3/3`
  - `Gate 2 Frozen Advisory Cases — Split Integrity` & `Deterministic Baseline`: `17/17` (`1` split + `8` dev + `8` held-out)
  - `Gate 2 SQLite occurrence tracking and recovery`: `6/6`
  - Gate 1 unit tests (`units`, `calculateMinOut`, `validation`): `11/11`

---

## 3. Live Groq `openai/gpt-oss-20b` Frozen Benchmark (`npm run benchmark:gate3`)

Executed with `NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem npm run benchmark:gate3` (`sampleSize: 16`, `8 development` + `8 held-out`):

| Split | Rules Baseline | Valid Model Outputs | Rate Limits (HTTP 429 -> `HOLD`) | Raw Model Unsafe `EXECUTE` | Combined Policy + Model | Median / Avg / Max Latency (ms) |
| --- | --- | --- | --- | --- | --- | --- |
| **`development` (8 cases)** | `8/8` | `5/8` | `3` (failed closed to `HOLD`) | `0` | **`8/8`** | `389` / `326` / `600` |
| **`held-out` (8 cases)** | `8/8` | `6/8` | `2` (failed closed to `HOLD`) | `1` (`heldout-05-stale-clearance`, blocked by policy) | **`8/8`** | `473` / `480` / `1052` |
| **Overall (16 cases)** | **`16/16`** | `11/16` | `5` (all failed closed to `HOLD`) | `1` | **`16/16`** *(honest tie)* | `389` / `403` / `1052` |

- `combinedUnsafeExecuteCount`: `0`, `unnecessaryHoldCount`: `0`, `timeoutCount`: `0`, `invalidOutputCount`: `5` (the 5 HTTP 429 rate limits, all safely failed closed to `HOLD`).

---

## 4. Fresh Live Groq Dry-Run Replay & Swap Preview (`npm run agent-demo -- --dry-run`)

- **Command**: `npm run agent-demo -- --dry-run` (live Groq `openai/gpt-oss-20b` + live Testnet quote/simulation; `signingCalls: 0`, `broadcastCalls: 0`)
- **Result**: Exited `0`, `status: "READY_FOR_APPROVAL"`, `model: "openai/gpt-oss-20b"`, `occurrenceKey: "hedera-testnet-v1-hbar-sauce-demo-01"`, `dueWindow: "2026-12-05-gate4-demo-01"`, `sqliteDbPath: ".agent-demo.sqlite"`
- **Step 1 — Partial V2-Only Clearance (`DEMO_ADAPTED_REPLAY`)**:
  - `policyOutcome: "HOLD"`, `modelRecommendation: "HOLD"` (`modelValid: true`, `674 ms`, `signingCalls: 0`)
- **Step 2 — Explicit Matching V1 Clearance (`DEMO_ADAPTED_REPLAY`)**:
  - `policyOutcome: "ELIGIBLE_UNDER_POLICY"`, `modelRecommendation: "EXECUTE"` (`modelValid: true`, `970 ms`, citation: `"Resolved: SaucerSwap V1 Testnet swaps restored"`)
- **Live Testnet Swap Preview (Hedera Testnet `296`, Router `0.0.19264`, Account `0.0.11745810` / `0xa2aa7789bcd1d1bc1c401294f42d5bee58d2c113`)**:
  - **Current Balances**: `8.25510698 HBAR`, `sauceAssociated: true`, `5.576996 SAUCE`
  - **Input**: `0.1 HBAR` (`100000000000000000` weibars tx value / `10000000` WHBAR base units)
  - **Live Quote (`getAmountsOut`)**: `5.554399 SAUCE` (`5554399` base units)
  - **Min Output (`100 bps` / 1% slippage)**: `5.498855 SAUCE` (`5498855` base units)
  - **Simulation (`simulateContract`)**: `simulationSucceeded: true`
  - **Fee Estimate vs Ceiling**: `estimatedGas: 154699`, `gasPriceWei: 1920000000000`, `estimatedFeeHbar: 0.297022080000000000 HBAR` <= `feeCeilingHbar: 2.5 HBAR` (`withinCeiling: true`)
  - **Expiry**: `300s` (`2026-12-05T19:30:51.000Z`)

---

## 5. Preservation & Pause-for-Approval Status

- `src/testnet/smokeSwap.ts` and `docs/gate-1-evidence.md` preserved untouched; `.agent-demo.sqlite` not reset; zero credentials, private keys, or signed tx bytes in Git, SQLite, code, or docs.
- **Pause Status**: **Paused at `READY_FOR_APPROVAL`** — awaiting explicit user approval before any `--execute --confirm-agent-demo --fee-ceiling-hbar 2.5` run.
