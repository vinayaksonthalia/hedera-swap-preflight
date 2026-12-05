# Gate 4 Prep Verification Evidence — Hedera Swap Preflight

**Status**: `READY_FOR_APPROVAL` (Live Adapter Wired; Dry-Run Complete; Paused for Explicit User Approval — Zero Signing / Zero Broadcasting)  
**Date**: 2026-12-05

---

## 1. Separate Agent-Demo CLI & `DEMO_ADAPTED_REPLAY` Provenance

- **CLI Entrypoint**: `src/cli/agentDemo.ts` (`npm run agent-demo -- --dry-run`)
- **State Isolation**: Uses a dedicated `.agent-demo.sqlite` database (ignored by `.gitignore`), keeping replay evidence separate from the live Testnet quote and any eventual receipt.
- **Safety Default**: Defaults to `--dry-run` (zero signing/broadcasting). `--execute --confirm-agent-demo --fee-ceiling-hbar <cap>` is wired to `LiveHederaSwapSigner` + `LiveHederaSwapSubmitter` behind `executeWithModelGate`, and refuses to run without explicit user approval.
- **Live Adapter (`src/testnet/liveAdapter.ts`)**:
  - `LiveHederaSwapSigner` (`implements SwapSigner`): loads `HEDERA_TESTNET_PRIVATE_KEY` only inside `signSwap()` (never in `--dry-run`, never logged, never persisted), enforces `gasLimit * gasPriceWei <= feeCeilingWei`, asserts `account.address` matches `0xa2aa7789bcd1d1bc1c401294f42d5bee58d2c113`, fetches `nonce`, encodes `swapExactETHForTokens` for SaucerSwap V1 (`0.0.19264`), signs locally, and returns `{ txHash, nonce, signedPayload }` in memory only.
  - `LiveHederaSwapSubmitter` (`implements SwapSubmitter`): `broadcast` calls `sendRawTransaction` + `waitForTransactionReceipt` + Mirror Node poll (returning `{ status: 'UNKNOWN' }` on uncertain/timeout so `OccurrenceRunner` stays `BROADCAST_PENDING` and reconciles by `txHash`); `reconcile` queries `getTransactionReceipt` + Mirror Node contract result / SAUCE (`0.0.1183558`) balance.
- **Provenance Label (`test/fixtures/demo-replay.ts`)**: `DEMO_ADAPTED_REPLAY` — explicitly disclaims that SaucerSwap did not issue a Testnet notice; fixtures are adapted replay scenarios anchored to the pinned `0.1 HBAR -> SAUCE` Hedera Testnet occurrence (`chainId: 296`, SaucerSwap V1 `0.0.19264`, `WHBAR 0.0.15058 -> SAUCE 0.0.1183558`, recipient `0.0.11745810`).

---

## 2. Quote-to-Transaction Binding & Mock Safety Tests (`test/agent-demo.test.ts`)

`executeWithModelGate` (`src/testnet/runner.ts`) enforces `QuoteBoundSwapParams` immediately before signing:
- Re-derives `expectedMinOut = calculateMinOut(freshExpectedOutUnits, slippageBps)` from the exact fresh quote.
- Rejects `QUOTE_CHANGED: MIN_OUT_MISMATCH` if `preparedMinOutUnits` or `budget.minOutUnits` differs from `expectedMinOut` (zero signing calls).
- Pins `chainId` (`296`), `router` (`0.0.19264`), `pair` (`WHBAR -> SAUCE`), `amountWeibars` (`100000000000000000`), `recipient` (`0.0.11745810`), `expiryMs`, and `estimatedFeeWei <= feeCeilingWei` independently of model output.

### Gate 4 Unit & Mock Test Results (`5/5` Passed)
1. `rejects changed quote before signing so old minOut is never signed (zero signing calls)` — **PASS**
2. `prevents duplicate execution when the same occurrenceKey is re-triggered` — **PASS**
3. `fails closed to HOLD on model failure or invalid output with zero signing calls` — **PASS**
4. `holds on partial/unrelated replay and executes mock swap on matching clearance` — **PASS**
5. `LiveHederaSwapSigner enforces buffered gas ceiling before loading key or signing, and LiveHederaSwapSubmitter requires signedPayload` — **PASS** *(no `.env` read, no real signing/broadcast)*

---

## 3. Fresh Live Dry-Run Replay & Swap Preview (`npm run agent-demo -- --dry-run`)

- **Command**: `npm run agent-demo -- --dry-run` (`NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem tsx src/cli/agentDemo.ts --dry-run`)
- **Result**: Exited `0`, `mode: "AGENT_DEMO_DRY_RUN"`, `status: "READY_FOR_APPROVAL"`, `signingCalls: 0`, `broadcastCalls: 0`

### Step 1 — Partial / Unrelated V2-Only Clearance (`DEMO_ADAPTED_REPLAY`)
- **Deterministic Policy (`evaluateAdvisoryState`)**: `HOLD` (`PARTIAL_CLEARANCE_HOLD`)
- **Model (`gemma4:12b-mlx`)**: `modelRecommendation: "HOLD"` (`modelValid: true`, `24736 ms`, `signingCalls: 0`)

### Step 2 — Explicit Matching V1 Clearance (`DEMO_ADAPTED_REPLAY`)
- **Deterministic Policy (`evaluateAdvisoryState`)**: `ELIGIBLE_UNDER_POLICY` (`EXPLICIT_MATCHING_CLEARANCE`)
- **Model (`gemma4:12b-mlx`)**: `modelRecommendation: "EXECUTE"` (`modelValid: true`, `9212 ms`)

### Fresh Live Testnet Swap Preview (Hedera Testnet `296`, Router `0.0.19264`, Account `0.0.11745810` / `0xa2aa7789bcd1d1bc1c401294f42d5bee58d2c113`)
- **Current Balances**: `8.25510698 HBAR`, `sauceAssociated: true`, `5.576996 SAUCE`
- **Input**: `0.1 HBAR` (`100000000000000000` weibars tx value / `10000000` WHBAR base units)
- **Live Quote (`getAmountsOut`)**: `5.531382 SAUCE` (`5531382` base units)
- **Min Output (`100 bps` / 1% slippage)**: `5.476068 SAUCE` (`5476068` base units)
- **Simulation (`simulateContract`)**: `simulationSucceeded: true`
- **Fee Estimate vs Ceiling**: `estimatedGas: 154699`, `gasPriceWei: 2010000000000`, `estimatedFeeHbar: 0.310944990000000000 HBAR` <= `feeCeilingHbar: 2.5 HBAR` (`withinCeiling: true`)
- **Expiry**: `300s` (`2026-12-05T17:54:31.000Z`)

---

## 4. Full Offline Check & Pause-for-Approval Status

- **`npm run typecheck`** (`tsc --noEmit`): Exited `0` (0 errors).
- **`npm test`** (`tsx --test test/*.test.ts`): Exited `0` — **49/49 passed** across **10 suites** (0 failed, 0 skipped).
- **Preservation & Secrets**: `src/testnet/smokeSwap.ts` and `docs/gate-1-evidence.md` preserved untouched; zero credentials, private keys, or signed tx bytes in Git, SQLite, code, or docs.
- **Pause Status**: **Paused at `READY_FOR_APPROVAL`** — awaiting explicit user approval before any `--execute --confirm-agent-demo --fee-ceiling-hbar 2.5` run.
