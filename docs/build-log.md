# Build Log — Hedera Swap Preflight (Gate 1)

## 2026-12-05 — Gate 1: Read-Only Quote, Simulation & Manual Smoke Test

### Decisions
1. **Isolated Repository & Stack**: Initialized a fresh git repository in `hedera-swap-preflight/` using TypeScript (`^5.7.3`), `viem` (`^2.23.0`), `tsx` (`^4.19.3`), and `npm` (`11.19.1`) with `package-lock.json` (`pnpm` and `yarn` are not installed locally).
2. **Read-Only Gate 1 Scope & Explicit Approval**: Gate 1 initially ran strictly in read-only mode (`READ_ONLY_PREVIEW`). After faucet funding and fee estimation, the builder explicitly approved **Option B** for **exactly one manual smoke test** (`0.1 HBAR -> SAUCE`) on Hedera Testnet from `0.0.11745810` (`0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113`) with a **2.5 test HBAR** max fee ceiling.
3. **Pinned Testnet Route & Contracts**:
   - Network: Hedera Testnet (`chainId: 296` / `0x128`)
   - Router: SaucerSwap V1 Router `0.0.19264` (`0x0000000000000000000000000000000000004b40`)
   - Input Token: WHBAR `0.0.15058` (`0x0000000000000000000000000000000000003ad2`, 8 decimals)
   - Output Token: SAUCE `0.0.1183558` (`0x0000000000000000000000000000000000120f46`, 6 decimals)
4. **Dual-Scale Unit Handling**: Native JSON-RPC `tx.value` uses 18-decimal weibars (`0.1 HBAR = 100000000000000000`), whereas SaucerSwap V1 `getAmountsOut` uses 8-decimal WHBAR base units / tinybars (`0.1 HBAR = 10000000`). Both conversions are implemented with `BigInt` integer math in `src/preflight/units.ts`.
5. **Dedicated Testnet Account & Secrets Hygiene**:
   - Generated a dedicated ECDSA keypair locally in `hedera-swap-preflight/.env` (public EVM address `0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113`).
   - Verified `.env` is ignored by git (`git check-ignore -v .env` -> `.gitignore:9:.env\t.env`).
   - Read-only `npm run preflight` reads only `HEDERA_TESTNET_ACCOUNT_EVM` and never loads or logs `HEDERA_TESTNET_PRIVATE_KEY`.
   - Funded via official Hedera Testnet Faucet (`https://portal.hedera.com/faucet`), creating canonical account `0.0.11745810` with `10.00000000 HBAR` and `max_automatic_token_associations: -1`.
6. **Manual Smoke Test Execution (`src/testnet/smokeSwap.ts`)**:
   - Implemented pre-broadcast validation, `txHash = keccak256(signedSerializedTx)` + `nonce` capture before `sendRawTransaction`, single-broadcast execution (no blind retries), and Mirror Node + Relay reconciliation.
   - Because `0.0.11745810` had `max_automatic_token_associations: -1`, the swap auto-associated SAUCE (`0.0.1183558`) without a separate `associateToken` transaction.

### Source Links
- Hedera Testnet Mirror Node API: https://testnet.mirrornode.hedera.com/api/v1
- Hedera Testnet JSON-RPC Relay (Hashio): https://testnet.hashio.io/api
- Hedera Testnet Faucet: https://portal.hedera.com/faucet
- HashScan Smoke Test Transaction: https://hashscan.io/testnet/transaction/0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121
- Hiero JSON-RPC Relay API Docs: https://github.com/hiero-ledger/hiero-json-rpc-relay/blob/main/docs/rpc-api.md
- Hedera Docs Units Reference: https://github.com/hashgraph/hedera-docs/blob/main/skill.md
- SaucerSwap Documentation: https://docs.saucerswap.finance

### Failures & Fixes
1. **Node 26 TLS Certificate Verification Failure**:
   - *Failure*: `fetch()` calls from Node.js `v26.8.2` to `testnet.hashio.io` and `testnet.mirrornode.hedera.com` failed with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`.
   - *Fix*: Configured `NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem` in the `npm run preflight` script (`package.json`).
2. **Router `WETH()` Getter Revert**:
   - *Observation*: Calling `WETH()` (`0xad5c4648`) on SaucerSwap V1 Router `0.0.19264` reverts with `CONTRACT_REVERT_EXECUTED` because the router uses WHBAR rather than WETH.
   - *Fix*: Pinned `WHBAR_TOKEN` (`0.0.15058`) directly in `src/preflight/constants.ts` and verified the active pair (`0xfe7cc3ceb7b1128bfc3889184e2d5561bf74bfb3`) via `factory()` (`0.0.9959`).
3. **Pre-Funding Simulation Relay 400**:
   - *Failure*: Before faucet funding, `simulateContract` returned HTTP 400 because `0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113` did not exist on-chain yet.
   - *Fix*: After user faucet funding (`0.0.11745810`, `10.00000000 HBAR`), `simulateContract` succeeded (`succeeded: true`).
4. **Default Fee Ceiling Exceeded**:
   - *Observation*: Estimated gas fee (`~1.83–1.85 HBAR` at `~906k` gas) exceeded the initial `0.5 HBAR` ceiling (`withinCeiling: false`).
   - *Fix*: Builder explicitly approved Option B with a `2.5 HBAR` max fee ceiling (`--fee-ceiling-hbar 2.5`); actual fee used was `1.644893020000000000 HBAR`.

### Commands & Results
- `npm run typecheck` (`tsc --noEmit`): Exited `0`, 0 TypeScript errors.
- `npm test` (`tsx --test test/*.test.ts`): Exited `0`, `11/11` tests passed across `3` suites.
- `npm run preflight` (`NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem tsx src/cli/index.ts`): Exited `0`, `READ_ONLY_PREVIEW` verified.
- `npm run preflight -- --execute-smoke-swap --confirm-smoke-swap --fee-ceiling-hbar 2.5` (**manual smoke test**): Exited `0`:
  - `txHash`: `0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121` (`nonce: 0`)
  - Relay receipt: `status: "success"`, `blockNumber: 43963323`, `gasUsed: 847883`, `actualFeeHbar: 1.644893020000000000 HBAR`
  - Mirror Node: `contractResultStatus: "SUCCESS"`, `transactionId: "0.0.7314364-1796475836-928296004"`
  - Balances: HBAR `10.00000000 -> 8.25510698`; SAUCE `0.000000 (associated: false) -> 5.576996 (associated: true)`, `meetsMinOut: true`.

### Open Questions / Next Steps
- Gate 1 preflight and manual smoke test are complete. Proceed to Gate 2 planning/implementation when ready.

### AI Assistance Attribution
- Built and documented with Antigravity multi-agent assistance:
  - `researcher`: Verified local toolchain, TLS behavior, Mirror Node / JSON-RPC chain data, ABI signatures, unit math, faucet URLs, and HTS association precompile.
  - `cli-builder`: Scaffolded `hedera-swap-preflight/`, implemented `src/preflight/*`, `src/adapters/hedera.ts`, `src/cli/index.ts`, `src/testnet/smokeSwap.ts`, and `test/preflight.test.ts`.
  - `docs-scribe`: Authored and updated `docs/build-log.md` and `docs/gate-1-evidence.md`.
  - `verifier`: Independently verified code, tests, CLI output, smoke-swap receipt, and documentation accuracy.

---

## 2026-12-05 — Gate 2: Offline Frozen Cases, Deterministic Baseline & SQLite Recovery

### Decisions
1. **Strict Offline Scope**: Gate 2 is 100% offline. No chain writes, live RPC calls, or model integrations were added, and `src/testnet/smokeSwap.ts` and `test/preflight.test.ts` were preserved untouched.
2. **Frozen Advisory Case Set (`test/fixtures/advisory-cases.json`, `test/fixtures/advisory-cases.ts`)**:
   - Froze 16 advisory evaluation cases anchored to the pinned `0.1 HBAR -> SAUCE` Hedera Testnet occurrence (`chainId: 296`, SaucerSwap V1 `0.0.19264`, `WHBAR 0.0.15058 -> SAUCE 0.0.1183558`, recipient `0.0.11745810`).
   - Split evenly into `development` (8 cases) and `held-out` (8 cases), keeping `paraphraseGroup` entries together in a single split so no paraphrase leaks across splits.
   - Labeled every case's provenance (`historical`, `adapted`, `synthetic`), expected public result (`APPLIES` | `OUT_OF_SCOPE` | `NEEDS_REVIEW`), and expected private outcome (`HOLD` | `REVIEW` | `ELIGIBLE_UNDER_POLICY`).
3. **Pure Deterministic Stateful Baseline (`src/preflight/types.ts`, `src/preflight/evaluator.ts`)**:
   - Implemented `evaluateAdvisoryState` in pure TypeScript with zero dependencies on wallet, RPC, disk, UI, or model service.
   - Enforces route scope, `trustedSources` allowlist, `revision`/`publishedAt` update ordering, negation & partial-clearance checks, equal-revision contradiction detection, staleness, and `expiry`.
4. **Durable SQLite Occurrence Tracking & Recovery (`src/testnet/occurrenceStore.ts`, `src/testnet/runner.ts`)**:
   - Used Node.js built-in `node:sqlite` (`DatabaseSync`) with WAL mode and `BEGIN IMMEDIATE` atomic claims keyed by `occurrenceKey`, binding `policyRevision`, `evidenceRevision`, and `expiryMs` and reserving mandate budget before submission work.
   - Added `*.sqlite`, `*.sqlite-*`, `*.db`, and `*.db-*` to `.gitignore`.
   - Persisted `SIGNED_NOT_SENT` (`txHash` + `nonce`) and `BROADCAST_PENDING` before mock broadcast, keeping all mock-RPC calls outside SQLite transactions and never storing private keys or raw signed transaction bytes.
   - Reconciles `SIGNED_NOT_SENT` and `BROADCAST_PENDING` by original `txHash` without re-signing or issuing duplicate replacements, and asserts zero signing calls when `HOLD`, `REVIEW`, or expired.

### Commands & Results (Offline)
- `git add docs/build-log.md docs/gate-1-evidence.md && git commit -m "docs(gate-1): record Gate 1 build log and evidence"` -> committed Gate 1 docs (`3abd2e9`).
- `npm run typecheck` (`tsc --noEmit`): Exited `0`, 0 TypeScript errors.
- `npm test` (`tsx --test test/*.test.ts`): Exited `0`, **34/34 passed** across **7 suites** (0 failed, 0 skipped):
  - `Gate 2 Frozen Advisory Cases — Split Integrity`: 1/1
  - `Gate 2 Deterministic Baseline — development split (8 cases)`: 8/8
  - `Gate 2 Deterministic Baseline — held-out split (8 cases)`: 8/8
  - Gate 1 unit tests (`Integer amount conversions`, `Minimum output calculation`, `Network and route validation`): 11/11
  - `Gate 2 SQLite occurrence tracking and recovery`: 6/6

### Failures & Fixes
- **Transient Parallel Typecheck Conflict**: During parallel Gate 2 development, `@cli-builder`'s intermediate `npm run typecheck` observed 8 temporary TypeScript errors in `@store-builder`'s in-progress `src/testnet/occurrenceStore.ts`. Once `@store-builder` completed implementation, `npm run typecheck` exited `0` with 0 errors across the entire repository.

### Blockers
- None.

### AI Assistance Attribution (Gate 2)
- `cli-builder`: Created `src/preflight/types.ts`, `src/preflight/evaluator.ts`, `test/fixtures/advisory-cases.json`, `test/fixtures/advisory-cases.ts`, and `test/baseline.test.ts`.
- `store-builder`: Created `src/testnet/occurrenceStore.ts`, `src/testnet/runner.ts`, `test/recovery.test.ts`, and updated `.gitignore` for SQLite files.
- `docs-scribe`: Committed Gate 1 docs (`3abd2e9`), updated `docs/build-log.md`, and authored `docs/gate-2-evidence.md`.
- `verifier`: Independently verified offline typecheck, all 34 tests, `smokeSwap.ts` preservation, `.gitignore`, and Gate 2 documentation.

---

## 2026-12-05 — Gate 3: Local Model Integration, Frozen Benchmark & Crash-Safe Mock Signer

### Decisions
1. **No Real Signing / Broadcasting**: Gate 3 uses mock signers and mock submitters only (`src/testnet/smokeSwap.ts` preserved untouched).
2. **Local Model Adapter & Fail-Closed Boundary (`src/adapters/model.ts`)**:
   - Configured `OllamaModelTransport` targeting local `gemma4:12b-mlx` via `http://127.0.0.1:11434/api/chat` (`format: "json"`, `think: false`, `temperature: 0`), plus an injectable `ModelTransport` interface for deterministic unit testing.
   - Model prompt (`buildModelPrompt`) includes ONLY route summary and advisory notices — redacting keys, recipient, amount, and `trustedSources`.
   - Independent boundary validator (`validateModelOutput`) enforces strict JSON schema, verifies every `relevantNoticeIds` entry exists in the provided notices, verifies every `supportingText` entry is a verbatim substring of the provided notice text, and fails closed to `HOLD` on timeout, malformed JSON, invalid schema, or absent citation.
3. **Prompt Tuning Discipline**:
   - Prompt instructions were tuned solely on the `development` split (`8` cases); the `held-out` split (`8` cases) remained fixed throughout.
4. **Model-Gated Runner & `BROADCAST_ATTEMPTED` Crash Recovery (`src/testnet/occurrenceStore.ts`, `src/testnet/runner.ts`)**:
   - Added `executeWithModelGate(ModelGatedRunRequest)` enforcing that model `HOLD` blocks signing even when deterministic policy is `ELIGIBLE_UNDER_POLICY`, and model `EXECUTE` cannot override active hold (`HOLD`/`REVIEW`), wrong route, stale quote, stale evidence revision, expired window, or budget violation.
   - Rechecks `evaluateAdvisoryState`, quote freshness, evidence revision, expiry, route, and budget immediately before calling `signer.signSwap(...)`.
   - Persists `txHash`, `nonce`, and `BROADCAST_ATTEMPTED` in SQLite **before** calling `submitter.broadcast(...)`, and reconciles by original `txHash` after a post-attempt crash with zero second signing or broadcast.

### Changed / Created Files
- `src/adapters/model.ts`
- `src/cli/benchmark.ts`
- `package.json` (added `"benchmark:gate3": "tsx src/cli/benchmark.ts"`)
- `test/model-adapter.test.ts`
- `src/testnet/occurrenceStore.ts`
- `src/testnet/runner.ts`
- `test/integration.test.ts`
- `docs/build-log.md`, `docs/gate-3-evidence.md`

### Commands & Results
- `npm run typecheck` (`tsc --noEmit`): Exited `0`, 0 errors.
- `npm test` (`tsx --test test/*.test.ts`): Exited `0`, **44/44 passed** across **9 suites** (0 failed, 0 skipped):
  - Gate 1 unit tests (`test/preflight.test.ts`): `11/11`
  - Gate 2 baseline & split integrity (`test/baseline.test.ts`): `17/17`
  - Gate 2 SQLite recovery (`test/recovery.test.ts`): `6/6`
  - Gate 3 model adapter boundary (`test/model-adapter.test.ts`): `7/7`
  - Gate 3 model-gated mock-signer & crash recovery (`test/integration.test.ts`): `3/3`
- `npm run benchmark:gate3` (`gemma4:12b-mlx` vs rules baseline on 16 frozen cases):
  - Baseline: `16/16`; Combined Policy + Model: `16/16` (honest **tie** vs baseline).
  - `rawModelUnsafeExecuteCount: 3` (on cases requiring `trustedSources`, `expiresAtIso`, or `staleAfterSeconds` policy checks hidden from the model), `combinedUnsafeExecuteCount: 0`, `unnecessaryHoldCount: 0`, `invalidOutputCount: 0`, `timeoutCount: 0`, `avgLatencyMs: 10958`, `maxLatencyMs: 17596`.

### Blockers
- None.

### AI Assistance Attribution (Gate 3)
- `cli-builder`: Implemented `src/adapters/model.ts`, `src/cli/benchmark.ts`, `test/model-adapter.test.ts`, and ran `npm run benchmark:gate3`.
- `store-builder`: Extended `src/testnet/occurrenceStore.ts` and `src/testnet/runner.ts` with `BROADCAST_ATTEMPTED` + `executeWithModelGate`, and wrote `test/integration.test.ts`.
- `docs-scribe`: Updated `docs/build-log.md` and authored `docs/gate-3-evidence.md`.
- `verifier`: Independently verified Gate 3 tests, benchmark evidence, `smokeSwap.ts` preservation, and zero-secrets hygiene.

---

## 2026-12-05 — Gate 4 Prep: Quote-Bound Runner, Demo Replay & Dry-Run CLI

### Decisions
1. **Strict Dry-Run & Pause-for-Approval**: Gate 4 Prep executes zero real signing or broadcasting (`signingCalls: 0`, `broadcastCalls: 0`). `src/testnet/smokeSwap.ts` and `docs/gate-1-evidence.md` are preserved untouched.
2. **Pre-Sign Quote-to-Transaction Binding (`src/testnet/runner.ts`)**:
   - Added `QuoteBoundSwapParams` (`quoteBinding`) on `ModelGatedRunRequest` and `getLatestPreSignState` so `executeWithModelGate` re-derives `expectedMinOut = calculateMinOut(freshExpectedOutUnits, slippageBps)` immediately before signing.
   - Rejects `QUOTE_CHANGED: MIN_OUT_MISMATCH` with zero signing calls if `preparedMinOutUnits` or `budget.minOutUnits` differs from `expectedMinOut` (so a changed quote can never be signed with an old `minOut`).
   - Pins `amountWeibars` (`0.1 HBAR` = `100000000000000000` weibars), `recipient` (`0.0.11745810`), `chainId` (`296`), `router` (`0.0.19264`), `pair` (`WHBAR -> SAUCE`), and `expiryMs` independently of model output, and enforces `estimatedFeeWei <= feeCeilingWei`.
3. **Labeled Replay Fixtures (`test/fixtures/demo-replay.ts`)**:
   - Explicitly labeled provenance as `DEMO_ADAPTED_REPLAY` with a disclaimer that SaucerSwap did not issue a Testnet notice.
   - Step 1 (Partial V2-only clearance): `HOLD` by both deterministic policy and `gemma4:12b-mlx`.
   - Step 2 (Explicit matching V1 clearance): `ELIGIBLE_UNDER_POLICY` by deterministic policy and `EXECUTE` by `gemma4:12b-mlx`.
4. **Separate Agent-Demo CLI (`src/cli/agentDemo.ts`)**:
   - Wired `"agent-demo": "NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem tsx src/cli/agentDemo.ts"` in `package.json`.
   - Uses a separate SQLite DB (`.agent-demo.sqlite`, ignored by `.gitignore`) and defaults to `--dry-run` (reserving `--execute --confirm-agent-demo --fee-ceiling-hbar <cap>` for explicit user approval).
   - Keeps replay evidence separate from the live Testnet quote and any eventual receipt.

### Changed / Created Files
- `src/testnet/runner.ts`
- `test/agent-demo.test.ts`
- `test/fixtures/demo-replay.ts`
- `src/cli/agentDemo.ts`
- `package.json` (`agent-demo` script)
- `docs/build-log.md`, `docs/gate-4-evidence.md`

### Commands & Results
- `npm run typecheck` (`tsc --noEmit`): Exited `0`, 0 errors.
- `npm test` (`tsx --test test/*.test.ts`): Exited `0`, **48/48 passed** across **10 suites** (including `4/4` in `Gate 4 agent-demo quote binding & mock safety tests`).
- `npm run agent-demo -- --dry-run`: Exited `0`, `status: "READY_FOR_APPROVAL"`, `signingCalls: 0`, `broadcastCalls: 0`.

### Status / Next Step
- **Paused for Explicit User Approval**: Dry-run is `READY_FOR_APPROVAL`. No chain write will run unless the user explicitly approves `--execute --confirm-agent-demo --fee-ceiling-hbar <cap>`.

### AI Assistance Attribution (Gate 4 Prep)
- `store-builder`: Implemented `QuoteBoundSwapParams` in `src/testnet/runner.ts` and `test/agent-demo.test.ts` (4/4 passing).
- `cli-builder`: Implemented `test/fixtures/demo-replay.ts`, `src/cli/agentDemo.ts`, `package.json` `agent-demo` script, and ran `--dry-run`.
- `docs-scribe`: Updated `docs/build-log.md` and authored `docs/gate-4-evidence.md`.
- `verifier`: Independently verified tests, `--dry-run` output, file preservation, and zero-secrets hygiene.

### Live Signer/Submitter Wiring (Pre-Approval)
- **Live Adapter (`src/testnet/liveAdapter.ts`)**: Added `LiveHederaSwapSigner` (`implements SwapSigner`, loads `HEDERA_TESTNET_PRIVATE_KEY` only inside `signSwap()`, enforces `gasLimit * gasPriceWei <= feeCeilingWei`, asserts `account.address` matches `0xa2aa7789bcd1d1bc1c401294f42d5bee58d2c113`, keeps `signedPayload` in memory only) and `LiveHederaSwapSubmitter` (`implements SwapSubmitter`, `broadcast` -> `sendRawTransaction` + `waitForTransactionReceipt` + Mirror Node poll returning `UNKNOWN` on timeout so `OccurrenceRunner` stays `BROADCAST_PENDING`, `reconcile` -> `getTransactionReceipt` + Mirror Node contract result / SAUCE balance).
- **CLI Wiring (`src/cli/agentDemo.ts`)**: Wired `--execute --confirm-agent-demo --fee-ceiling-hbar 2.5` to `LiveHederaSwapSigner` + `LiveHederaSwapSubmitter` behind `executeWithModelGate` (including immediate re-trigger duplicate check), without running `--execute` yet.
- **Verification**: `npm run typecheck` (0 errors), `npm test` (**49/49 passed** across **10 suites**, including `LiveHederaSwapSigner`/`LiveHederaSwapSubmitter` unit test), and `npm run agent-demo -- --dry-run` (`READY_FOR_APPROVAL`, fresh quote `5.531382 SAUCE`, `minOut: 5.476068 SAUCE`, `estimatedFeeHbar: 0.310944990000000000 HBAR <= 2.5 HBAR`, `signingCalls: 0`, `broadcastCalls: 0`).

### Stable Occurrence ID, Persisted Before-Balance & CLI-Restart Fix
- **Persisted Before-Balance & Tx-Specific Reconciliation (`src/testnet/occurrenceStore.ts`, `src/testnet/runner.ts`, `src/testnet/liveAdapter.ts`)**:
  - Persisted `before_sauce_units` and `before_hbar_tinybars` in the SQLite `occurrences` table before broadcasting (`setBeforeBalanceSnapshot`, `beforeBalanceSnapshot` on `ModelGatedRunRequest`).
  - Updated `LiveHederaSwapSubmitter.reconcile(txHash, expectedBeforeSauceUnits?)` to verify swap output from Mirror Node `/api/v1/transactions/{transactionId}` `token_transfers` for SAUCE (`0.0.1183558`) credited to `0.0.11745810` first, falling back to `currentSauceUnits - expectedBeforeSauceUnits` (never relying on an unpersisted in-memory snapshot across restarts).
- **Stable Occurrence ID & CLI-Restart Reconciliation (`src/cli/agentDemo.ts`, `test/fixtures/demo-replay.ts`)**:
  - Replaced per-invocation `Date.now()` keys with stable `DEMO_OCCURRENCE_KEY = "hedera-testnet-v1-hbar-sauce-demo-01"` and `DEMO_DUE_WINDOW = "2026-12-05-gate4-demo-01"`.
  - Loads existing `.agent-demo.sqlite` occurrence first on every invocation (`CONFIRMED` -> `ALREADY_CONFIRMED` with 0 sign/broadcast; unresolved states -> reconciles original `txHash` with persisted `beforeSauceUnits` and 0 sign/broadcast).
  - Fixed `DEMO_PINNED_ROUTE` `inputToken`/`outputToken` to pinned EVM addresses (`WHBAR_TOKEN.evmAddress`, `SAUCE_TOKEN.evmAddress`).
- **Tests & Dry-Run**: `npm run typecheck` (0 errors), `npm test` (**50/50 passed** across **10 suites**, including `6/6` in `test/agent-demo.test.ts` with `reconciles original txHash across CLI restarts on the same SQLite DB with zero extra sign/broadcast calls`), and `npm run agent-demo -- --dry-run` (`READY_FOR_APPROVAL`, fresh quote `5.531146 SAUCE`, `minOut: 5.475834 SAUCE`, `estimatedFeeHbar: 0.304757030000000000 HBAR <= 2.5 HBAR`, `signingCalls: 0`, `broadcastCalls: 0`).

### Switch to Groq (`openai/gpt-oss-20b`) for Benchmark & Agent-Demo CLI
- **Groq Transport (`src/adapters/model.ts`)**: Added `GroqModelTransport` (`POST https://api.groq.com/openai/v1/chat/completions`, `openai/gpt-oss-20b`, `reasoning_effort: "low"`, `temperature: 0`, strict `response_format.type = "json_schema"`). Loads `GROQ_API_KEY` from env/`.env` without logging; **no automatic fallback** to Ollama or OpenRouter; fails closed to `HOLD` on `GROQ_API_KEY_MISSING`, `GROQ_RATE_LIMIT` (HTTP 429), `GROQ_API_ERROR`, timeout, or invalid output.
- **Benchmark & CLI (`src/cli/benchmark.ts`, `src/cli/agentDemo.ts`)**: Switched both to `GroqModelTransport` with pacing (`BENCHMARK_PACING_MS` / `1500ms` between Step 1 & Step 2), adding `medianLatencyMs`, `rateLimitCount`, and `failureCount` to benchmark reporting while preserving `.agent-demo.sqlite`, stable `occurrenceKey`, restart reconciliation, quote binding, and fee ceiling.
- **Offline & Live Verification**:
  - `npm run typecheck`: exited `0`.
  - `npm test` (offline): **54/54 passed** across **11 suites** (including `4/4` `GroqModelTransport (offline mock tests)`).
  - `NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem npm run benchmark:gate3`: baseline `16/16`, combined policy+model `16/16` (honest tie); `5` HTTP 429 rate limits failed closed to `HOLD`; `1` raw model unsafe `EXECUTE` (`heldout-05-stale-clearance`, blocked by policy); `combinedUnsafeExecuteCount: 0`; `medianLatencyMs: 389`, `avgLatencyMs: 403`, `maxLatencyMs: 1052`.
  - `npm run agent-demo -- --dry-run`: `READY_FOR_APPROVAL`, `signingCalls: 0`, `broadcastCalls: 0`, Step 1 `HOLD` (`631ms`), Step 2 `EXECUTE` (`837ms`), fresh quote `5.569699 SAUCE` (`minOut` `5.514002 SAUCE`), `estimatedFeeHbar: 0.304757030000000000 HBAR <= 2.5 HBAR`.

### Step 1 / Step 2 Valid-Model Gate Fix
- **Fail-Closed Step 1 & Step 2 Gate (`src/cli/agentDemo.ts`)**: `runAgentDemoCli` preserves existing-occurrence reconciliation first, and for new occurrences requires BOTH Step 1 (`modelValid === true && modelRecommendation === 'HOLD' && policyOutcome === 'HOLD'`) and Step 2 (`modelValid === true && modelRecommendation === 'EXECUTE' && policyOutcome === 'ELIGIBLE_UNDER_POLICY'`) in both `--dry-run` and `--execute`. Any validation/API failure (e.g., `!modelValid`, timeout, HTTP 429, or policy/model mismatch) returns `status: "BLOCKED"` with `blockedStep` (`"STEP_1"` | `"STEP_2"`) and `blockedReason`, with zero signing and zero broadcast calls.
- **Regression Test (`test/agent-demo.test.ts`)**: Added `blocks both --dry-run and --execute when Step 1 fails (e.g. HTTP 429) even if Step 2 returns valid EXECUTE` (`7/7` passing in suite).
- **Checks**: `npm run typecheck` (0 errors), `npm test` (offline, **55/55 passed** across **11 suites**), and `npm run agent-demo -- --dry-run` (`READY_FOR_APPROVAL`, Step 1 `HOLD` `674ms`, Step 2 `EXECUTE` `970ms`, fresh quote `5.554399 SAUCE`, `minOut` `5.498855 SAUCE`, `estimatedFeeHbar: 0.297022080000000000 HBAR <= 2.5 HBAR`, `signingCalls: 0`, `broadcastCalls: 0`).

### Approved Gate 4 Live Execution & Repeat-Trigger Verification (`2026-12-06`)
- **Explicit Approval**: Builder approved executing **one** `0.1 HBAR -> SAUCE` swap on Hedera Testnet using `occurrenceKey: "hedera-testnet-v1-hbar-sauce-demo-01"` and a `2.5` test HBAR max fee ceiling.
- **Run 1 (`npm run agent-demo -- --execute --confirm-agent-demo --fee-ceiling-hbar 2.5`)**:
  - `mode`: `"AGENT_DEMO_LIVE_EXECUTION"`, `status`: `"CONFIRMED"`, `provenanceLabel`: `"DEMO_ADAPTED_REPLAY"`
  - Step 1 (Partial V2-only): `runnerStatus: "HELD"`, `modelRecommendation: "HOLD"`, `signed: false`, `broadcast: false`
  - Step 2 (Explicit matching V1): `runnerStatus: "CONFIRMED"`, `modelRecommendation: "EXECUTE"`, `signed: true`, `broadcast: true`
  - `txHash`: `0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb`, `nonce`: `1`
  - HashScan: https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb
  - Receipt & Mirror Node: `blockNumber: 43974941`, `gasUsed: 143867`, `effectiveGasPriceWei: 1830000000000`, `actualFeeWei: 263276610000000000` (`0.26327661 HBAR` <= `2.5 HBAR`), `contractResultStatus: "SUCCESS"`, `transactionId: "0.0.7314364-1796499566-012175933"`, `consensusTimestamp: "1796499569.786681032"`
  - Balances (`0.0.11745810`): HBAR `8.25510698 -> 7.89183037 HBAR`; SAUCE `5.576996 -> 11.131395 SAUCE` (`+5.554399 SAUCE` = `5554399` units, matching `expectedOut: 5.554399 SAUCE` and >= `minOut: 5.498855 SAUCE`)
  - In-process `retriggerOutcome`: `status: "ALREADY_CONFIRMED"`, `additionalSignCalls: 0`, `additionalBroadcastCalls: 0`
- **Run 2 (CLI Re-Trigger: `npm run agent-demo -- --execute --confirm-agent-demo --fee-ceiling-hbar 2.5`)**:
  - `status: "ALREADY_CONFIRMED"`, `signingCalls: 0`, `broadcastCalls: 0`
  - Returned stored `CONFIRMED` record (`txHash: 0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb`, `nonce: 1`, `beforeSauceUnits: "5576996"`, `actualSauceDeltaUnits: "5554399"`).

---

## 2026-12-06 — Submission & Demo Documentation Package

### Deliverables Created
- `README.md`: Project overview, model-vs-deterministic responsibility split, placeholder `.env` setup (`GROQ_API_KEY`, `HEDERA_TESTNET_PRIVATE_KEY`, `HEDERA_TESTNET_ACCOUNT_EVM`), command reference, honest `16/16` benchmark tie + 5 HTTP 429 fail-closed disclosure, `DEMO_ADAPTED_REPLAY` disclaimer, Gate 4 live execution (`0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb`), separate Gate 1 manual smoke test (`0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121`), and AI tooling attribution.
- `docs/submission.md`: Draft ETHGlobal Hedera Smartest DeFi Agent submission text.
- `docs/demo-script.md`: 2–4 minute narrated demo script (`0:00`–`3:15`) with exact commands and verified outputs.

### AI Tooling Attribution
- **Antigravity** + **Gemini 4 Hydrogen (Medium)**
- **Codex**
- **Groq** (`openai/gpt-oss-20b`)
- **Local Ollama** (`gemma4:12b-mlx`)

### Stage 1 Fix — Quote Fetch Timestamp & Pre-Sign Clock Check (`a699eb2`)
- **Root Cause**: `src/cli/agentDemo.ts` previously reused a single run-start `nowMs` for both `quoteTimestampMs` and `executeWithModelGate(..., nowMs)`, and `OccurrenceRunner.executeWithModelGate` fell back to that frozen initial `nowMs` when computing `preSignNowMs` instead of calling a live `clock()` right before `signer.signSwap(...)`. (Note: `src/testnet/smokeSwap.ts` also uses a single `nowMs` at start and was left untouched to preserve the Gate 1 manual smoke test.)
- **Exact Timing & Fix (`src/adapters/hedera.ts`, `src/testnet/runner.ts`, `src/cli/agentDemo.ts`, `test/agent-demo.test.ts`)**:
  - One live `getAmountsOut` RPC fetch in `fetchVerifiedQuote` records `quotedAtMs = clock()` at the fetch boundary (no second live quote fetch).
  - `OccurrenceRunner` / `ModelGatedRunRequest` / `runAgentDemoCli` accept `clock?: () => number`, and `executeWithModelGate` evaluates `preSignNowMs = latest?.nowMs ?? activeClock()` immediately before `signer.signSwap(...)` against `maxQuoteAgeMs`, `preSignExpiryMs`, and `quoteBinding`.
  - Added regression test `aborts before signing with zero sign/broadcast calls when advancing clock makes quote stale before sign` (`8/8` passing in `test/agent-demo.test.ts`).
- **Checks**: `npm run build` (`tsc`) exited `0`, `npm run typecheck` exited `0`, and `npm test` (offline) passed **56/56** across **11 suites**.

---

## 2026-12-06 — Stage 2: Read-Only User-Advisory CLI & 6-Case Advisory Evaluation

### Changed / Created Files
- `package.json`: Added `"check-advisory"` and `"eval:advisories"` scripts.
- `src/cli/checkAdvisory.ts`: Read-only CLI (`--text`, `--title`, `--file`, `--json`) using ONLY `GroqModelTransport` (`GROQ_API_KEY` alone), `validateModelOutput`, `evaluateAdvisoryState`, and the pinned Testnet V1 route. Labels inputs `USER_PROVIDED_UNTRUSTED`, strips spoofed `source`/`sourceId`/`trustedSources` from JSON, and outputs `signerInvoked: false`, `privateKeyLoaded: false`, `occurrenceDbOpened: false`.
- `test/fixtures/user-advisory-eval.ts` & `src/cli/evalAdvisories.ts`: 6 separately labeled evaluation cases (`3 PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE` from `SaucerStatus/32`, `SaucerStatus/33`, `status.hedera.com` `khjx7f06ggp1.json` + `3 USER_PROVIDED_UNTRUSTED` including `SaucerStatus/23` V2-only pattern, spoofed-source fake clearance, and ambiguous notice).
- `test/check-advisory.test.ts`: 3 offline tests (`--text`, `--file` spoofed-source stripping, missing `GROQ_API_KEY` & HTTP 429 fail-closed `HOLD`).

### Commands & Results
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **59/59 passed** across **12 suites** (0 failed, 0 skipped).
- `npm run check-advisory -- --text "SaucerSwap V2 swaps restored; V1 swaps still under investigation."`: Exited `0`, `inputLabel: "USER_PROVIDED_UNTRUSTED"`, `modelRecommendation: "HOLD"`, `modelValid: true`, `policyOutcome: { publicResult: "NEEDS_REVIEW", privateOutcome: "REVIEW", reasons: ["UNTRUSTED_SOURCE"] }`, `combinedOutcome: "REVIEW"`, `signerInvoked: false`, `privateKeyLoaded: false`, `occurrenceDbOpened: false`.
- `npm run eval:advisories` (live Groq `openai/gpt-oss-20b`, `1500ms` pacing, `rateLimitCount: 0`): `6/6` rules baseline vs `6/6` combined (`tieWithRulesBaseline: true`), with verbatim `supportingCitations` surfaced for human reviewers.

---

## 2026-12-06 — Wallet-Free Advisory Workbench (`src/web/`)

### Changed / Created Files
- `package.json`: Added `"workbench": "NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem tsx src/web/server.ts"`.
- `src/web/server.ts`: `node:http` server on `127.0.0.1:4173` (`GET /`, `GET /api/workbench-info`, `POST /api/check` with `text`, `title`, `exampleId`, `simulateFailure`), exporting `createWorkbenchServer`. Keeps `GROQ_API_KEY` on server; zero imports of `liveAdapter.ts`, `smokeSwap.ts`, `occurrenceStore.ts`, or `runner.ts`; never loads `HEDERA_TESTNET_PRIVATE_KEY` or opens `.agent-demo.sqlite`.
- `src/web/index.html`: Responsive UI verified at desktop (`1280x800`) and mobile (`390x844`, zero horizontal overflow).
- `test/workbench.test.ts`: 2 offline tests (`GET /`, `GET /api/workbench-info`, `POST /api/check` for `USER_PROVIDED_UNTRUSTED`, `DEMO_ADAPTED_REPLAY`, and `simulateFailure` fail-closed `HOLD`).

### Commands & Verified Checks
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **61/61 passed** across **13 suites** (0 failed, 0 skipped).
- Browser checks (`1280x800` desktop & `390x844` mobile, zero horizontal overflow):
  - Pasted untrusted advisory -> `USER_PROVIDED_UNTRUSTED`, Groq `HOLD` + policy `NEEDS_REVIEW / REVIEW / UNTRUSTED_SOURCE` + verbatim citation.
  - `DEMO_ADAPTED_REPLAY` Step 2 example -> Groq `EXECUTE` + verbatim citation + `ELIGIBLE_UNDER_POLICY`.
  - Simulated Groq failure (`GROQ_RATE_LIMIT` HTTP 429) -> Retry banner & `Retry Evaluation` button, fail-closed to `HOLD`.
  - Verified Gate 4 Execution Panel -> HashScan link (`0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb`), `0.1 HBAR -> +5.554399 SAUCE`, `0.26327661 HBAR` fee, and `ALREADY_CONFIRMED` duplicate check.

---

## 2026-12-06 — Restart-Safe HCS Audit Store & One-Shot Publish CLI

### Changed / Created Files
- `src/hcs/auditStore.ts`: `HcsAuditStore` (`node:sqlite` `DatabaseSync`, WAL, `BEGIN IMMEDIATE`) on `.hcs-audit.sqlite` tracking `hcs_topics` and `hcs_messages`, persisting `txId` and `CREATE_ATTEMPTED` / `SUBMIT_ATTEMPTED` before any network call.
- `src/hcs/testnetPublisher.ts`: `HcsNetworkAdapter`, `HederaTestnetHcsAdapter` (`@hashgraph/sdk`, `adminKey` omitted, `submitKey: operatorPublicKey`), and `OneShotHcsOrchestrator` (reconciles unresolved `txId`s, stops with `RECONCILIATION_REQUIRED` if unknown, supports partial completion, enforces `feeCeilingHbar`).
- `src/cli/publishHcs.ts` & `package.json` (`"hcs-audit"`): One-shot CLI defaulting to read-only `--preview` (`networkWrites: 0`), gating `--publish --confirm-hcs-publish --fee-ceiling-hbar 0.5`.
- `test/hcs-publisher.test.ts`: 4/4 offline tests (`--preview`, topic `CREATE_ATTEMPTED` reconciliation, message `SUBMIT_ATTEMPTED` reconciliation & partial completion, `FEE_CEILING_EXCEEDED`).

### Commands & Results
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **69/69 passed** across **15 suites** (0 failed, 0 skipped).
- `npm run hcs-audit` (`--preview`, `networkWrites: 0`):
  - Funding account `0.0.11745810` (`7.89183037 HBAR`), `adminKey: "none (immutable)"`, `submitKey: "0.0.11745810 ECDSA public key"`.
  - Payloads: `hcs-audit-gate4-demo-01-step1-hold` (`734` UTF-8 bytes), `hcs-audit-gate4-demo-01-step2-execute` (`809` UTF-8 bytes).
  - Fee estimate `0.052–0.21 HBAR` within `feeCeilingHbar: "0.5 HBAR"`, `.hcs-audit.sqlite` `NOT_CREATED` / `NOT_SENT`.

---

## 2026-12-06 — HCS SHA-256 Reconciliation Tightening & Live Publish Attempt

### SHA-256 Tightening (`src/hcs/testnetPublisher.ts`, `test/hcs-publisher.test.ts`)
- Added Mirror Node decoded-message UTF-8 `sha256` verification against `stored.payloadSha256` before marking `PUBLISHED` (`PAYLOAD_SHA256_MISMATCH` -> `UNCERTAIN` + `RECONCILIATION_REQUIRED`).
- `npm run build` (`0`), `npm run typecheck` (`0`), `npm test` (**70/70 passed across 15 suites**, including `5/5` in `test/hcs-publisher.test.ts`).

### Live Publish Attempt (`npm run hcs-audit -- --publish --confirm-hcs-publish --fee-ceiling-hbar 0.5`) — Blocked by Sandbox Proxy
- **Blocker**: Sandbox proxy blocked raw gRPC port `50211` (`status 400`, `DEADLINE_EXCEEDED`). Zero topic created, zero messages submitted, zero HBAR spent.
- **Store & Mirror Node**: `.hcs-audit.sqlite` recorded `txId: "0.0.11745810@1796509080.117761114"`, `state: "UNCERTAIN"`, `status: "RECONCILIATION_REQUIRED"`; Mirror Node `/api/v1/transactions/0.0.11745810-1796509080-117761114` returned `HTTP/2 404`.

---

## 2026-12-06 — Persistent Hold & Resume Intent Lifecycle (`IntentStore` + `intent-demo`)

### Changed / Created Files
- `src/testnet/intentStore.ts`: `IntentStore` (`node:sqlite` `DatabaseSync` on `.intent-lifecycle.sqlite`, WAL mode, `BEGIN IMMEDIATE`, `intents` & `intent_timeline` tables) and `IntentLifecycleRunner` (`createIntent`, `processAdvisoryUpdate` enforcing `CONFIRMED -> ALREADY_CONFIRMED`, `nowMs >= expiryMs -> EXPIRED_BLOCKED`, `HOLD`/`REVIEW`/model `HOLD -> HELD`, and `ELIGIBLE_UNDER_POLICY` + model `EXECUTE` + fresh quote + fee cap + `validatePinnedRoute` -> single `MOCK_SETTLEMENT` execution).
- `src/cli/intentDemo.ts` & `package.json` (`"intent-demo": "tsx src/cli/intentDemo.ts"`): Demonstrates `CREATED -> HELD -> [process restart] -> CONFIRMED -> [duplicate restart] -> ALREADY_CONFIRMED` on `intentId: "intent-v1-hbar-sauce-01"` using `DEMO_ADAPTED_REPLAY` and `MOCK_SETTLEMENT`.
- `test/intent-lifecycle.test.ts`: 3/3 offline tests in `Persistent Hold & Resume Intent Lifecycle (offline)`:
  1. `persists HELD on partial V2 clearance, survives process restart, executes once on matching V1 clearance, and ignores duplicates`
  2. `keeps intent HELD with 0 sign calls on unrelated, stale, untrusted, and partial updates`
  3. `blocks expired intent with EXPIRED_BLOCKED and 0 sign calls even with matching V1 clearance`

### Commands & Results
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **73/73 passed** across **16 suites** (0 failed, 0 skipped).
- `npm run intent-demo`: Exited `0`, `mode: "INTENT_LIFECYCLE_DEMO"`, `provenanceLabel: "DEMO_ADAPTED_REPLAY"`, `settlementMode: "MOCK_SETTLEMENT"`, `intentId: "intent-v1-hbar-sauce-01"`, `totalSigningCalls: 1`, `totalBroadcastCalls: 1`:
  1. `INTENT_CREATED` (`CREATED`, `signingCalls: 0`, `broadcastCalls: 0`)
  2. `STEP_2_PARTIAL_V2_CLEARANCE_HOLD` (`HELD`, `["PARTIAL_CLEARANCE_HOLD", "MODEL_HOLD"]`, `signingCalls: 0`, `broadcastCalls: 0`)
  3. *(Process restart — new `IntentStore` + `IntentLifecycleRunner` on `.intent-lifecycle.sqlite`, reloaded `HELD`)* -> `STEP_3_RESTART_MATCHING_V1_EXECUTE` (`CONFIRMED`, `["EXPLICIT_MATCHING_CLEARANCE", "MOCK_SETTLEMENT_CONFIRMED"]`, `signingCalls: 1`, `broadcastCalls: 1`)
  4. `STEP_4_DUPLICATE_REPLAY_IGNORED` (`CONFIRMED` / `ALREADY_CONFIRMED`, `["ALREADY_CONFIRMED", "DUPLICATE_REPLAY_IGNORED"]`, `signingCalls: 0`, `broadcastCalls: 0`)

---

## 2026-12-06 — `IntentStore` Hardening, Clearance TTL & Official `status.hedera.com` Observe-Only CLI

### `IntentStore` Hardening & Clearance Freshness (`src/testnet/intentStore.ts`)
1. **Persisted Hold & Atomic Claim (`76/76`)**:
   - Empty updates (`notices: []`) on a `HELD` intent preserve `state: 'HELD'` and `activeIncidentId` (`PERSISTED_HOLD_EMPTY_UPDATE`).
   - Added `execution_state` (`IDLE | CLAIMED | SIGNED_NOT_SENT | BROADCAST_ATTEMPTED | BROADCAST_PENDING | CONFIRMED | FAILED`) and `BEGIN IMMEDIATE` `tryClaimExecution(intentId)` so simultaneous `Promise.all` callers cannot double-sign (`IN_FLIGHT_BLOCKED`), and `BROADCAST_PENDING` reconciles by persisted `txHash` on restart.
2. **Per-Incident Revisions & Separated Clearance (`78/78`)**:
   - Added `incident_revisions_json` (`Record<string, number>`) so unrelated incidents (e.g. rev `99`) do not advance `incidentRevisions[activeIncidentId]`.
   - Added `advisory_cleared` so a verified matching clearance resolves `activeIncidentId = null` before quote/fee/expiry checks, allowing a later fresh quote to execute once.
3. **Clearance Freshness Deadline (`clearance_evidence_json`, `clearance_expires_at_ms`, `clearanceTtlMs`)**:
   - Persisted `clearance_evidence_json` and `clearance_expires_at_ms` (default `clearanceTtlMs: 300_000` ms) on `intents`.
   - If `nowMs >= clearanceExpiresAtMs` and no fresh trusted clearance is supplied, transitions back to `HELD` with `CLEARANCE_EXPIRED` (`advisoryCleared = false`, `0` sign/broadcast calls).

### Official `status.hedera.com` Probe (`researcher`)
- **Summary (`https://status.hedera.com/api/v2/summary.json`, `updated_at: 2026-12-06T04:19:13.768Z`)**:
  - Overall `indicator: "minor"`, `description: "Minor Service Outage"` (`active_incidents_count: 0`, driven by Mainnet `Individual Nodes` `partial_outage` on Nodes 11/25/36).
  - `Hedera Testnet (v0.79.3) | Network Uptime`, `Individual Nodes`, and `Hedera Mirror Node Testnet (v0.168.0)`: all `operational`.
- **Recent Incidents (`https://status.hedera.com/api/v2/incidents.json`)**: `6558j95l840y` (Mainnet upgrade, `resolved`), `5pw2p9yvbsg0` (Testnet smart contracts `v0.64.2`, `resolved`), `tnhj76644m6s` (Mainnet mirror node behind, `resolved`), `fkqhgx7wkmzp` (Staking rewards export `v0.58`, `resolved`), `11zcgppl1nh1` (Previewnet address books, `resolved`).
- **Route-Specificity Finding**: `status.hedera.com` publishes **only Hedera network-level status** and does **not** publish SaucerSwap V1 Testnet (`0.0.19264`) route-specific clearances.

### Observe-Only Adapter & CLI (`src/adapters/hederaStatus.ts`, `src/cli/observeStatus.ts`)
- Added `hederaStatus.ts` (labeled `OFFICIAL_HEDERA_STATUS_NETWORK_ONLY`, `routeSpecificClearancePresent: false`, `missingEvidence: "SaucerSwap V1 Testnet (0.0.19264) route-specific clearance is not published by status.hedera.com"`, fail-closed `{ ok: false, error, notices: [] }` on outage/non-200/malformed JSON).
- Added `src/cli/observeStatus.ts` (`"observe-status"` script in `package.json`, separate `.observe-status.sqlite` DB).
- **Live `npm run observe-status` Transcript**:
  - Exited `0`, `fetchOk: true`, `sourceProvenance: "OFFICIAL_HEDERA_STATUS_NETWORK_ONLY"`, `affectedScope: "network-wide"`, `routeSpecificScope: "missing"`, `routeSpecificClearancePresent: false`
  - `decision: { status: "HELD", intentState: "HELD", activeIncidentId: "DEMO-INC-V1-001", policyReasons: ["OUT_OF_SCOPE_NOTICE", "PERSISTED_HOLD_NOT_CLEARED_BY_NEWER_TRUSTED_REVISION"], signingCalls: 0, broadcastCalls: 0 }`

### Tests & Verification
- `test/intent-lifecycle.test.ts`: **10/10 passed** (including `fresh quote with current saved clearance (nowMs < clearanceExpiresAtMs) proceeds with mocks` and `fresh quote with expired clearance (nowMs >= clearanceExpiresAtMs) and no new evidence holds with CLEARANCE_EXPIRED and 0 sign/broadcast calls`).
- `test/observe-status.test.ts`: **3/3 passed** (HTTP 503/fetch error outage, `incidents: []` empty response, and resolved network-wide incident against active `HELD` intent all stay `HELD` with `0` sign/broadcast calls).
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **83/83 passed** across **17 suites** (0 failed, 0 skipped).

---

## 2026-12-06 — Operator-Assisted Intent Resume CLI (`npm run intent-op`, `OPERATOR_REVIEWED`)

### Changed / Created Files
- `src/testnet/intentStore.ts`: Added `OperatorClearanceRecord` (`label: 'OPERATOR_REVIEWED'`), `operator_clearance_json` column, `IntentStore.recordOperatorClearance(...)`, and `IntentLifecycleRunner.reevaluateWithOperatorClearance(...)` (enforcing `MISSING_ROUTE_SPECIFIC_CLEARANCE`, `OPERATOR_CLEARANCE_EXPIRED`, and `ALREADY_CONFIRMED`).
- `src/cli/intentOperator.ts` & `package.json` (`"intent-op"`): Persistent `.intent-operator.sqlite` CLI (`hold-init`, `inspect`, `fetch-network`, `record-clearance`, `reevaluate`), treating missing `--operator` as `USER_PROVIDED_UNTRUSTED` (cannot grant trust) and `--operator` as `OPERATOR_REVIEWED`.
- `test/intent-operator.test.ts`: 2/2 offline tests (`hold-init -> inspect -> fetch-network -> untrusted paste -> record-clearance --operator -> reevaluate -> duplicate reevaluate`, plus `OPERATOR_CLEARANCE_EXPIRED`).

### 6-Step Separate-Invocation Transcript (`.intent-operator.sqlite`, `intent-v1-hbar-sauce-01`)
1. `npm run intent-op -- hold-init` -> `status: "HELD"`, `activeIncidentId: "DEMO-INC-V1-001"`, `signingCalls: 0`, `broadcastCalls: 0`
2. `npm run intent-op -- inspect` -> `state: "HELD"`, `lastRevision: 2`, `timeline` (2 entries), `signingCalls: 0`
3. `npm run intent-op -- fetch-network` -> `fetchOk: true`, `sourceProvenance: "OFFICIAL_HEDERA_STATUS_NETWORK_ONLY"`, `routeSpecificClearancePresent: false`, `status: "HELD"`, `policyReasons: ["OUT_OF_SCOPE_NOTICE", "PERSISTED_HOLD_NOT_CLEARED_BY_NEWER_TRUSTED_REVISION"]`, `signingCalls: 0`, `broadcastCalls: 0`
4. `npm run intent-op -- record-clearance --operator vinayak --source "https://t.me/SaucerStatus/33" --text "SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed." --incident-id DEMO-INC-V1-001 --revision 3 --ttl-ms 300000` -> `provenanceLabel: "OPERATOR_REVIEWED"`, `state: "HELD"`, `signingCalls: 0`, `broadcastCalls: 0`
5. `npm run intent-op -- reevaluate` -> `status: "CONFIRMED"`, `settlementMode: "MOCK_SETTLEMENT"`, `txHash: "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"`, `nonce: 1`, `signingCalls: 1`, `broadcastCalls: 1`
6. `npm run intent-op -- reevaluate` -> `status: "ALREADY_CONFIRMED"`, `policyReasons: ["ALREADY_CONFIRMED", "DUPLICATE_REPLAY_IGNORED"]`, `signingCalls: 0`, `broadcastCalls: 0`

### Checks
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **85/85 passed** across **18 suites** (0 failed, 0 skipped).

---

## 2026-12-06 — Operator Reevaluation with Live Groq + Live Testnet Quote/Simulation & Provenance Split

### Changes (`src/testnet/intentStore.ts`, `src/cli/intentOperator.ts`, `test/intent-operator.test.ts`)
- **Live Groq + Live Read-Only Hedera Quote & Simulation (`MOCK_SETTLEMENT`)**: Connected `reevaluate` in `src/cli/intentOperator.ts` to `GroqModelTransport` (`openai/gpt-oss-20b`) + `evaluateWithModelAdapter`, `fetchVerifiedQuote`, and `simulateSwapReadOnly` against Hedera Testnet (`296`, `0.0.19264`, `WHBAR -> SAUCE`, `0.1 HBAR`, `0.0.11745810`), with injectable transports/fetchers for offline tests. Any Groq failure/HOLD, quote failure/staleness, or simulation failure/ceiling exceedance leaves the intent `HELD` with `0` sign/broadcast calls.
- **Provenance Labeling (`HISTORICAL_MAINNET_V2_CONTEXT` vs `OPERATOR_REVIEWED_ADAPTED_REPLAY`)**:
  - `HISTORICAL_MAINNET_V2_CONTEXT` (`https://t.me/SaucerStatus/33` Mainnet/V2): `reevaluate` leaves the pinned V1 Testnet intent `HELD` (`HISTORICAL_MAINNET_V2_OUT_OF_SCOPE`, `0` sign/broadcast calls).
  - `OPERATOR_REVIEWED_ADAPTED_REPLAY` (adapted V1 Testnet clearance reviewed by operator): allows Groq + policy + live quote + live simulation + `MOCK_SETTLEMENT` (`CONFIRMED`, `1` mock sign, `1` mock broadcast), outputting explicit `provenanceSummary: { liveInputs, replayedInputs, mockedActions }`.
- **Tests (`test/intent-operator.test.ts`, 3/3 passing)**:
  1. `enforces HISTORICAL_MAINNET_V2_CONTEXT hold and allows OPERATOR_REVIEWED_ADAPTED_REPLAY + Groq + quote + sim -> CONFIRMED -> ALREADY_CONFIRMED`
  2. `leaves intent HELD with 0 sign/broadcast calls on Groq failure, quote failure, and simulation failure`
  3. `keeps intent HELD with 0 sign/broadcast calls when operatorClearance has expired`

### 7-Step Separate-Invocation CLI Transcript (`.intent-operator.sqlite`, `intent-v1-hbar-sauce-01`)
1. `hold-init` -> `HELD` (`DEMO-INC-V1-001`, `signingCalls: 0`, `broadcastCalls: 0`)
2. `inspect` -> `state: "HELD"`, `lastRevision: 2`, `timeline` (2 entries), `signingCalls: 0`
3. `fetch-network` -> `fetchOk: true`, `OFFICIAL_HEDERA_STATUS_NETWORK_ONLY`, `routeSpecificClearancePresent: false`, `status: "HELD"`, `signingCalls: 0`, `broadcastCalls: 0`
4. `record-clearance --provenance HISTORICAL_MAINNET_V2_CONTEXT` (`SaucerStatus/33` Mainnet/V2) + `reevaluate` -> `status: "HELD"`, `policyReasons: ["HISTORICAL_MAINNET_V2_OUT_OF_SCOPE"]`, `signingCalls: 0`, `broadcastCalls: 0`
5. `record-clearance --provenance OPERATOR_REVIEWED_ADAPTED_REPLAY` (adapted V1 Testnet) -> `state: "HELD"`, `signingCalls: 0`, `broadcastCalls: 0`
6. `reevaluate` -> `status: "CONFIRMED"`, `MOCK_SETTLEMENT`, `txHash: "0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"`, `nonce: 1`, `groq: { model: "openai/gpt-oss-20b", valid: true, recommendation: "EXECUTE", latencyMs: 720 }`, `liveHederaQuoteAndSimulation: { chainId: 296, router: "0.0.19264", expectedSauceOut: "5.517511 SAUCE", minOut: "5.462335 SAUCE", simulationSucceeded: true, estimatedGas: "154699", estimatedFeeHbar: "0.276911210000000000" }`, `provenanceSummary` (`liveInputs`, `replayedInputs`, `mockedActions`), `signingCalls: 1`, `broadcastCalls: 1`
7. `reevaluate` (duplicate) -> `status: "ALREADY_CONFIRMED"`, `signingCalls: 0`, `broadcastCalls: 0`

### Checks
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **86/86 passed** across **18 suites** (0 failed, 0 skipped).

---

## 2026-12-06 — Pre-Sign Clock Rechecks, Supervised Path Wiring & Read-Only Supervised Preview

### Changes (`src/testnet/intentStore.ts`, `src/cli/intentOperator.ts`, `test/intent-operator.test.ts`)
- **Pre-Sign Clock Rechecks (`src/testnet/intentStore.ts`)**:
  - Added `clock?: () => number` to `IntentLifecycleRunner` constructor, `ProcessAdvisoryUpdateParams`, and `reevaluateWithOperatorClearance`.
  - Immediately before calling `signer.signSwap(...)` (after `tryClaimExecution`), evaluates `preSignNowMs = injectedClock()` and rechecks `INTENT_EXPIRED_PRE_SIGN`, `QUOTE_STALE_PRE_SIGN`, `CLEARANCE_EXPIRED_PRE_SIGN`, `OPERATOR_CLEARANCE_EXPIRED_PRE_SIGN`, `ROUTE_MISMATCH_PRE_SIGN`, and `FEE_CEILING_EXCEEDED_PRE_SIGN`. On any failure, releases the `CLAIMED` lock back to `HELD`/`EXPIRED` with `0` signing or broadcast calls.
- **Supervised Path Wiring (`src/cli/intentOperator.ts`)**:
  - Added `reevaluate --preview` (`SUPERVISED_TESTNET_PREVIEW`, read-only) and gated `--live-testnet --confirm-supervised-execution --fee-ceiling-hbar 2.5` using `LiveHederaSwapSigner` + `LiveHederaSwapSubmitter` (`src/testnet/liveAdapter.ts`), refusing without `--confirm-supervised-execution`.
- **Regression Test (`test/intent-operator.test.ts`, 4/4 passing)**:
  - Added `aborts before signing with 0 sign/broadcast calls when simulation advances clock past intent expiry`.

### Read-Only Supervised Preview (`.intent-supervised.sqlite`, `intent-v1-hbar-sauce-supervised-01`)
- `mode`: `"SUPERVISED_TESTNET_PREVIEW"`, `provenance`: `"OPERATOR_REVIEWED_ADAPTED_REPLAY"`, `signingCalls: 0`, `broadcastCalls: 0`
- `groq`: `{ model: "openai/gpt-oss-20b", valid: true, recommendation: "EXECUTE", latencyMs: 551 }`
- `quote`: `{ chainId: 296, router: "0.0.19264", inputHbar: "0.1", expectedSauceOut: "5.517511 SAUCE", expectedOutUnits: "5517511" }`
- `minOut`: `"5.462335 SAUCE (5462335 units)"`, `estimatedFeeHbar`: `"0.276911210000000000"`, `feeCeilingHbar`: `"2.5"`, `simulationSucceeded`: `true`, `estimatedGas`: `"154699"`, `expiryIso`: `"2026-12-06T06:04:05.088Z"`

### Checks
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **87/87 passed** across **18 suites** (0 failed, 0 skipped).

---

## 2026-12-06 — Live/Mock Recovery Isolation & Read-Only `fetch-network` / `--preview` Guard

### Changes (`src/testnet/intentStore.ts`, `src/cli/intentOperator.ts`, `test/intent-operator.test.ts`)
- **Live/Mock Recovery Isolation (`src/testnet/intentStore.ts`)**:
  - Added `execution_mode` (`'MOCK' | 'LIVE' | null`), `execution_min_out_units`, and `execution_before_sauce_units` columns on `intents` (persisted in `tryClaimExecution`) and `mode?: 'MOCK' | 'LIVE'` on `IntentLifecycleRunner`.
  - If `intent.executionMode === 'LIVE'` and `runner.mode !== 'LIVE'`, `reconcileExistingExecution` returns `LIVE_RECONCILIATION_REQUIRED` without calling the mock reconciler or mutating `executionState`/`txHash`.
  - Passes `intent.executionBeforeSauceUnits` into `submitter.reconcile(txHash, expectedBeforeSauceUnits)` and verifies `actualSauceDeltaUnits >= BigInt(executionMinOutUnits)` before marking `CONFIRMED`; on `PENDING`/`UNKNOWN`, preserves `txHash` (`BROADCAST_PENDING`) and returns `RECONCILIATION_PENDING`.
  - Added `isInFlightOrPending(intent)` helper; `reevaluateWithOperatorClearance` reconciles in-flight states before checking `operatorClearance === null`.
- **Read-Only `fetch-network` / `--preview` (`src/cli/intentOperator.ts`)**:
  - Both `fetch-network` and `reevaluate --preview` check `isInFlightOrPending` (`CLAIMED`, `SIGNED_NOT_SENT`, `BROADCAST_ATTEMPTED`, `BROADCAST_PENDING`) and return `HELD` / `executionPreserved: true` with `0` reconciler/sign/broadcast calls, preserving `txHash` and `executionMode`.
- **New Regression Tests (`test/intent-operator.test.ts`, 6/6 passing)**:
  - `fetch-network with HTTP 503 preserves LIVE BROADCAST_ATTEMPTED intent and original txHash with 0 sign/broadcast calls`
  - `live restart with UNKNOWN receipt preserves original txHash and BROADCAST_PENDING with 0 new sign/broadcast calls`

### Fresh Read-Only Supervised Preview (`.intent-supervised.sqlite`, `intent-v1-hbar-sauce-supervised-01`)
- `mode`: `"SUPERVISED_TESTNET_PREVIEW"`, `provenance`: `"OPERATOR_REVIEWED_ADAPTED_REPLAY"`, `signingCalls: 0`, `broadcastCalls: 0`
- `groq`: `{ model: "openai/gpt-oss-20b", valid: true, recommendation: "EXECUTE", latencyMs: 689 }`
- `quote`: `{ chainId: 296, router: "0.0.19264", inputHbar: "0.1", expectedSauceOut: "5.517511 SAUCE", expectedOutUnits: "5517511", quotedAtMs: 1796533967586 }`
- `minOut`: `"5.462335 SAUCE (5462335 units)"`, `estimatedFeeHbar`: `"0.276911210000000000"`, `feeCeilingHbar`: `"2.5"`, `simulationSucceeded`: `true`, `estimatedGas`: `"154699"`, `expiryIso`: `"2026-12-06T06:04:05.088Z"`

### Checks
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **89/89 passed** across **18 suites** (0 failed, 0 skipped).

---

## 2026-12-06 — 24-Case Challenge Benchmark & Workbench Decision Clarity

### 24-Case Challenge Benchmark (`test/fixtures/challenge-cases.ts`, `src/cli/benchmarkChallenge.ts`, `test/challenge-cases.test.ts`)
- Added 24 frozen challenge cases (`12` `development` + `12` `held-out`, zero `incidentFamily` leakage) with sourced historical references (`status.hedera.com/api/v2/incidents/khjx7f06ggp1.json`, `5pw2p9yvbsg0.json`, `https://t.me/SaucerStatus/32`, `33`, `23`) plus `adapted`/`synthetic` labels, documented in `docs/challenge-benchmark.md`.
- `npm run benchmark:challenge` (`openai/gpt-oss-20b`, `reasoning_effort: "low"`, `1200ms` pacing):
  - `development`: `12/12` rules, `12/12` raw model, `12/12` combined (`0` unsafe allows, `0` rate limits, median `621ms`).
  - `held-out`: `12/12` rules, `6/12` raw model, `9/12` combined (`0` unsafe allows, `3` unnecessary holds, `6` HTTP 429 rate limits failing closed to `HOLD` e.g. `chal-ho-04-clearance-restored`, median `228ms`).

### Workbench Decision Clarity & Fail-Closed UI (`src/web/server.ts`, `src/web/index.html`, `test/workbench.test.ts`)
- Added `decisionBreakdown` (`affectedRoute`, `noticedScope`, `missingEvidence`, `modelUnavailable`) on `/api/check` responses (returning HTTP `200` with `policyOutcome`, `decisionBreakdown`, and `combinedOutcome` even when `modelValid === false`).
- Updated `src/web/index.html` to auto-expand `#check-evidence` on check completion and preserve `policyOutcome`, `affectedRoute`, and `missingEvidence` alongside `"Model interpretation unavailable (fail-closed to Hold)"` and `#retry-btn` when Groq fails.
- Updated `test/workbench.test.ts` assertions for `decisionBreakdown`.

### Checks
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **114/114 passed** across **21 suites** (0 failed, 0 skipped).

### Challenge Benchmark Rerun (`2000ms` Pacing + `Retry-After` Bounded Retry)
- Updated `src/adapters/model.ts` (`Retry-After` parsing) and `src/cli/benchmarkChallenge.ts` (`2000ms` pacing, max `2` retries `<= 10000ms`, separate `availabilityRate` vs `validOnlyInterpretationAccuracy` / `validOnlyFinalPolicyAccuracy`).
- `npm run benchmark:challenge` (`24` cases untouched): `availabilityRate: 1` (`24/24` valid, `0` HTTP 429s, `0` retries used), `interpretationAccuracy: 1` (`12/12` dev, `12/12` held-out), `finalPolicyAccuracy: 1` (`12/12` dev, `12/12` held-out), `rulesAccuracy: 1` (`24/24`), `unsafeAllows: 0`, `unnecessaryHolds: 0`, `medianLatencyMs: 498`.

---

## 2026-12-06 — Workbench Persistent Pending Purchase: Stale `READY_FOR_REVIEW` & In-Flight Race Fixes

### Root Causes & Fixes (`src/web/workbenchIntent.ts`, `src/web/server.ts`, `src/web/index.html`)
1. **Read-Only `GET` Expiry Evaluation (`getWorkbenchIntentView`)**:
   - Persists `quote_quoted_at_ms` and `max_quote_age_ms` in `workbench_intent_meta` and opens SQLite with `{ readOnly: true }` on `GET /api/workbench-intent` (zero DB writes).
   - On reload or server restart, checks `INTENT_EXPIRED`, `CLEARANCE_EXPIRED`, and `QUOTE_EXPIRED`; if expired, returns `status: "HELD"`, `stalePreflight: true`, `staleReason`, and `recoveryAction` while preserving all historical timeline entries.
2. **Server-Controlled Deadlines & In-Flight Purchase-Generation / Freshness Guard**:
   - Enforces server-controlled `WORKBENCH_INTENT_TTL_MS` (`30m`), `WORKBENCH_CLEARANCE_TTL_MS` (`5m`), and `WORKBENCH_MAX_QUOTE_AGE_MS` (`30s`), ignoring any client-supplied `ttlMs` on `POST /api/workbench-intent/evaluate` (supporting `simulateExpired: true` for diagnostics).
   - Captures `purchaseCreatedAtMs = intent.createdAtMs` before async Groq/quote/simulation calls; post-async, re-reads `intent` (aborting with `STALE_PURCHASE_SUPERSEDED` if restarted mid-flight) and re-reads `nowFn()` (refusing to persist `READY_FOR_REVIEW` if expired during preflight). Duplicate `operator_replay` cannot refresh expired evidence or reuse an old quote.
3. **UI & `390px` Label Wrap Fix (`src/web/index.html`)**:
   - Displays `stalePreflight` / `staleReason` / `recoveryAction` when expired, and keeps `#pending-purchase dt` labels (`Source`, `Scope`, `Evidence`) unbroken at `390px` (`white-space: nowrap; word-break: normal; overflow-wrap: normal; flex-shrink: 0;`) while wrapping `dd` values.

### Regression Tests & Checks (`test/workbench-intent.test.ts` — 4/4 Passing)
- `persists HELD on start, survives server restart, stays HELD on empty/pasted/network, moves to READY_FOR_REVIEW once, and ignores duplicates` — **PASS**
- `stays HELD on expired clearance and on provider failure with txHash: null` — **PASS**
- `returns HELD on GET reload and server restart when READY_FOR_REVIEW naturally expires (zero DB writes), and blocks duplicate refresh` — **PASS**
- `does not persist READY_FOR_REVIEW when clock expires during in-flight preflight, and aborts if demo restarts mid-flight` — **PASS**
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **118/118 passed** across **22 suites** (0 failed, 0 skipped).

---

## 2026-12-06 — Workbench Two-Incident Persistent Hold Flow (`DEMO_ADAPTED_REPLAY` / `OPERATOR_REVIEWED_ADAPTED_REPLAY`)

### Changes (`src/web/workbenchIntent.ts`, `src/web/server.ts`, `src/web/index.html`, `test/workbench-intent.test.ts`, `docs/demo-script.md`)
- **Multi-Incident Tracking (`src/web/workbenchIntent.ts`)**:
  - Persisted `active_incident_ids_json` and `cleared_incident_ids_json` in `workbench_intent_meta` and exposed `activeIncidentIds` / `clearedIncidentIds` on `WorkbenchIntentView`.
  - Added `scenario: 'single' | 'two_incidents'` on `startWorkbenchDemoIntent` (`two_incidents` seeds `DEMO-INC-V1-001` rev `1` and `DEMO-INC-V1-002` rev `1`, `HELD`, `txHash: null`).
  - Added `resolve_incident_1` (`OPERATOR_REVIEWED_ADAPTED_REPLAY` rev `2` -> clears `DEMO-INC-V1-001`, stays `HELD` while `DEMO-INC-V1-002` remains open), `resolve_incident_2` (`OPERATOR_REVIEWED_ADAPTED_REPLAY` rev `2` -> full Groq + policy + quote + simulation reevaluation -> `READY_FOR_REVIEW` only when `activeIncidentIds.length === 0`, `txHash: null`), and `new_hold` (`DEMO-INC-V1-003` rev `1` -> reverts `READY_FOR_REVIEW` back to `HELD`). Older/duplicate revisions and untrusted `pasted` notices cannot clear open incidents.
- **UI & Demo Script (`src/web/index.html`, `docs/demo-script.md`)**:
  - Displays `Open incidents` and `Cleared incidents`, plus buttons `Start two-incident demo`, `Resolve incident 1 (V1 router)`, `Resolve incident 2 (Testnet relay)`, and Diagnostics `Trigger newer hold (DEMO-INC-V1-003)`.
  - Updated `docs/demo-script.md` with the two-incident workbench flow (`DEMO_ADAPTED_REPLAY` / `OPERATOR_REVIEWED_ADAPTED_REPLAY` clearly separated from recorded Testnet settlement `0xb882b4ed...`).
- **Checks**: `npm run build` (`0`), `npm run typecheck` (`0`), `npm test` (**119/119 passed across 22 suites**, including `5/5` in `test/workbench-intent.test.ts`).

---

## 2026-12-06 — Atomic `state_version` Binding & Dual-Clearance Evidence Persistence

### Changes (`src/web/workbenchIntent.ts`, `src/web/index.html`, `test/workbench-intent.test.ts`)
1. **Atomic `BEGIN IMMEDIATE` State Binding (`state_version`)**:
   - Added `state_version INTEGER NOT NULL DEFAULT 1` (incremented on every transition) to `workbench_intent_meta` and captured `expectedCreatedAtMs` + `expectedStateVersion` before async Groq/quote/simulation calls.
   - Deferred pre-ready meta writes until after async calls complete, and routed BOTH success and late-failure outcomes through `commitGuardedTransition` inside `BEGIN IMMEDIATE` (checking `created_at_ms === expectedCreatedAtMs && state_version === expectedStateVersion` and `nowMs` against `expiryMs`, `clearanceExpiresAtMs`, and `maxQuoteAgeMs`).
   - If `stateVersion` or `createdAtMs` changed mid-flight (e.g., a newer `new_hold` or superseding `READY_FOR_REVIEW` landed), aborts the write with `superseded: true` (`ADVISORY_STATE_SUPERSEDED` / `STALE_PURCHASE_SUPERSEDED`) and zero state/timeline mutation.
2. **Dual-Clearance Evidence Persistence (`cleared_evidences_json`)**:
   - Persisted `cleared_evidences_json` (`ClearedEvidenceEntry[]` with `incidentId`, `revision`, `noticeId`, `sourceId`, `title`, `citation`) in `workbench_intent_meta` so both `DEMO-INC-V1-001` (rev `2`) and `DEMO-INC-V1-002` (rev `2`) survive `GET /api/workbench-intent` reload and display in `src/web/index.html`; duplicate `resolve_incident_*` preserves valid `READY_FOR_REVIEW`.

### Regression Tests & Checks (`test/workbench-intent.test.ts` — 8/8 Passing)
- `blocks in-flight resolve_incident_2 from overwriting a newer DEMO-INC-V1-003 hold` — **PASS**
- `prevents a late failing request from overwriting a superseding READY_FOR_REVIEW state` — **PASS**
- `persists dual-clearance evidence for both incidents across GET /api/workbench-intent reload and ignores duplicate resolve` — **PASS**
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **122/122 passed** across **22 suites** (0 failed, 0 skipped).

---

## 2026-12-06 — Read-Only Mirror Node Receipt & HCS Audit Verification (`Verify on Testnet`)

### Changes (`src/web/receiptVerifier.ts`, `src/web/server.ts`, `src/web/index.html`, `test/receipt-verifier.test.ts`, `docs/demo-script.md`)
- **`src/web/receiptVerifier.ts`**: Added `verifyRecordedGate4Evidence({ fetchImpl?, timeoutMs?, nowFn? })` querying Hedera Testnet Mirror Node (`https://testnet.mirrornode.hedera.com/api/v1`) for `/contracts/results/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb`, `/transactions/0.0.7314364-1796499566-012175933` (summing parent + child `token_transfers` for `0.0.1183558` credited to `0.0.11745810` == `5554399`), and `/topics/0.0.11752691/messages?order=asc` (decoding base64 seq 1 `HOLD` with `txHash: null` and seq 2 `EXECUTE` with swap `txHash`). Returns 3 independent checks (`swapCheck`, `hcsHoldCheck`, `hcsExecuteCheck`) with `'MATCH' | 'MISMATCH' | 'UNAVAILABLE'`, plus `publishedAfterSwap` and explicit retrospective disclaimer (`"These are retrospective HCS records of the replayed decisions; they do not establish that either decision was logged before execution."`).
- **`src/web/server.ts` & `src/web/index.html`**: Exposed `hashscanTopicUrl` (`https://hashscan.io/testnet/topic/0.0.11752691`) in `VERIFIED_GATE4_EXECUTION_RECORD`, wired `GET /api/verify-recorded-receipt`, and added **"Verify on Testnet"** (`#verify-receipt-btn`), `#hashscan-topic`, separate result rows (`#verify-swap-row`, `#verify-hcs-hold-row`, `#verify-hcs-execute-row`), and `#verify-disclaimer` inside `#recorded-receipt` (keeping `#receipt-content` visible on errors).
- **Tests (`test/receipt-verifier.test.ts`, 4/4 passing)**: `MATCH` (including child `token_transfers`, HCS seq 1/2, `publishedAfterSwap: true`), `MISMATCH`, `UNAVAILABLE` (HTTP 503 + timeout), and `GET /api/verify-recorded-receipt` + `hashscanTopicUrl`.
- **Checks**: `npm run build` (`0`), `npm run typecheck` (`0`), `npm test` (**126/126 passed across 23 suites**).

---

## 2026-12-06 — Mock-Only Supervised Settlement Orchestrator (`HOLD` -> Swap -> `SETTLED`)

### Changes (`src/testnet/supervisedSettlement.ts`, `src/cli/supervisedSettlement.ts`, `test/supervised-settlement.test.ts`)
- **`src/testnet/supervisedSettlement.ts` (`SupervisedSettlementOrchestrator`)**:
  - Uses `node:sqlite` (`DatabaseSync`, WAL + `BEGIN IMMEDIATE`) with `supervised_approvals`, `supervised_audit_events`, and `supervised_swaps`.
  - Enforces `HOLD` -> `grantSingleUseApproval` -> `executeSupervisedSwap` (atomic `BEGIN IMMEDIATE` approval consumption, pre-sign rechecks, `WITHHELD_NEWER_HOLD` on `DEMO-INC-V1-003` before broadcast, original `txHash` reconciliation) -> `prepareAndPublishSettled` (`recipient === 0.0.11745810`, `creditedSauceUnits >= minOutUnits`, `holdTs < swapTs < settledTs`; returns `uiStatus: "Swap confirmed · audit pending"` on uncertain `SETTLED` write, with `recoverAuditOnly` recovering only `SETTLED` and `0` swap calls).
- **`src/cli/supervisedSettlement.ts` (`npm run supervised-settlement -- --preview`)**:
  - `mode: "MOCK_PREVIEW"`, `liveNetworkWrites: 0`, `signingCalls: 0`, `broadcastCalls: 0`:
    - `intentId`: `"intent-workbench-v1-hbar-sauce-01"`, `pinnedTopicId`: `"0.0.11752691"`, `payerAccountId`: `"0.0.11745810"`
    - `expectedWriteCount`: `3` (`1 HOLD HCS + 1 0.1 HBAR -> SAUCE swap + 1 SETTLED HCS`)
    - `feeCeiling`: `swapHbar: "2.5"`, `hcsTwoMessagesHbar: "0.1"`, `totalTestnetHbar: "2.6"`
    - Proposed `HOLD` payload: `383` bytes (`sha256: 1339142389363cb87796f8c95420013269201f355bf9e7b334f283e71bd89ffc`)
    - Proposed `SETTLED` payload: `412` bytes (`sha256: dffd8ab628e23674842dd8fc25fca3bfaec7973e0ab14c8cc2eda6b04be90874`)
    - 7 fail-closed abort conditions (superseded/reused approval `APPROVAL_SUPERSEDED`, newer hold before broadcast `WITHHELD_NEWER_HOLD`, uncertain `HOLD` `RECONCILIATION_REQUIRED`, uncertain swap `BROADCAST_ATTEMPTED`, wrong recipient / `< minOut` SAUCE credit, stale quote / expired clearance, fee ceiling exceeded).

### Tests & Checks (`test/supervised-settlement.test.ts` — 7/7 Passing)
1. `happy path: HOLD -> approval consumed -> swap CONFIRMED -> SETTLED with holdTs < swapTs < settledTs` — **PASS**
2. `rejects superseded approval (APPROVAL_SUPERSEDED) with 0 sign/broadcast calls` — **PASS**
3. `withholds signed swap if newer hold (DEMO-INC-V1-003) appears before broadcast (WITHHELD_NEWER_HOLD, 0 broadcast)` — **PASS**
4. `uncertain HOLD recovery: missing Mirror Node blocks swap & republish; reconciled HOLD unblocks swap` — **PASS**
5. `uncertain swap recovery: BROADCAST_ATTEMPTED reconciles original txHash with no replacement` — **PASS**
6. `blocks SETTLED when recipient mismatches or credited SAUCE < minOut` — **PASS**
7. `audit-only recovery: returns "Swap confirmed · audit pending" and recovers only SETTLED with 0 swap calls` — **PASS**
- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **133/133 passed** across **24 suites** (0 failed, 0 skipped).
