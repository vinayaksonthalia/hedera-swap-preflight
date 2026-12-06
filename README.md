# Hedera Swap Preflight

A fail-closed, model-gated DeFi execution agent and preflight verifier for **SaucerSwap V1 (`0.0.19264`)** `0.1 HBAR -> SAUCE` swaps on **Hedera Testnet (Chain ID `296`)**.

The agent pairs **Groq (`openai/gpt-oss-20b`)** for structured advisory prose interpretation with a **deterministic policy engine**, **quote-bound transaction builder**, and **SQLite (`node:sqlite`) crash-safe occurrence runner** so that an LLM can block an unsafe swap, **never** override a policy or signer invariant, and **never** double-sign or double-broadcast across crashes or retries.

---

## Architecture: What the Model Interprets vs. What Deterministic Code Enforces

| Layer | Component | Responsibility |
| --- | --- | --- |
| **Model Adapter** (`src/adapters/model.ts`) | **Groq `openai/gpt-oss-20b`** (`reasoning_effort: "low"`, `temperature: 0`, strict `json_schema`, no Ollama/OpenRouter fallback) | Interprets advisory prose **only**: incident status, affected route, cleared scope, and verbatim `supportingText` citations. Sees only route summary + notice text (zero keys, recipient, amount, or `trustedSources`). |
| **Boundary Validator** (`validateModelOutput`) | Deterministic boundary | Enforces strict 6-field JSON schema, verifies every `relevantNoticeIds` exists, verifies every `supportingText` is a verbatim substring of the notice, and fails closed to `HOLD` on timeout, HTTP 429, API error, or missing citation. |
| **Policy Engine** (`src/preflight/evaluator.ts`) | `evaluateAdvisoryState` (pure TS) | Enforces `trustedSources` allowlist, `revision`/`publishedAt` ordering, equal-revision contradiction detection, staleness (`staleAfterSeconds`), and occurrence `expiry`. |
| **Preflight & Quote Binding** (`src/preflight/`, `src/testnet/runner.ts`) | `units.ts`, `validation.ts`, `executeWithModelGate` | Pins Chain ID `296`, Router `0.0.19264`, `WHBAR 0.0.15058 -> SAUCE 0.0.1183558`, `0.1 HBAR` (`10^17` weibars tx value vs `10^7` WHBAR quote units), timestamps the live quote at fetch, checks its age against the current clock and validates `minOut` before signing, and enforces the configured fee ceiling. |
| **Durable Store & Signer** (`src/testnet/occurrenceStore.ts`, `liveAdapter.ts`) | `node:sqlite` (`DatabaseSync`, WAL, `BEGIN IMMEDIATE`) | Atomically claims `occurrenceKey`, persists `before_sauce_units`, `txHash`, `nonce`, and `BROADCAST_ATTEMPTED` **before** broadcast, and reconciles by `txHash` + Mirror Node `token_transfers` on restart with zero duplicate signing. |

---

## Setup (Placeholder Credentials Only)

1. **Install dependencies** (requires Node.js `v22+` with `node:sqlite`; tested on Node `v26.8.2`):
   ```bash
   npm ci
   ```

2. **Configure Groq for live advisory checks.** The landing page, recorded proof, and offline tests work without credentials. Add `GROQ_API_KEY` to your gitignored local `.env`:
   ```env
   GROQ_API_KEY=<your-groq-api-key>
   ```
   > On macOS with Node 26, `NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem` is wired into `package.json` scripts (`preflight` and `agent-demo`) so `fetch()` trusts system root CAs for Hedera Testnet RPC/Mirror Node and Groq API calls.

---

## Commands

| Command | Mode | Description |
| --- | --- | --- |
| `npm run typecheck` | Offline | Runs `tsc --noEmit` across the project. |
| `npm test` | Offline | Runs all **89 tests** across **18 suites** (uses mocks; zero chain writes or API calls). |
| `npm run workbench` | Live Groq (`GROQ_API_KEY` server-only) | Starts the landing page at `http://127.0.0.1:4173` and the **Wallet-Free Advisory Workbench** at `/workbench`. Zero Hedera private keys, signer calls, or `.agent-demo.sqlite` access. |
| `npm run check-advisory -- --text "<notice>"` | Live Groq (`GROQ_API_KEY` only) | Read-only user-advisory check (`--text`, `--title`, `--file`, `--json`). Labels input `USER_PROVIDED_UNTRUSTED`; never loads private keys, signer, or `.agent-demo.sqlite`. |
| `npm run eval:advisories` | Live Groq (`GROQ_API_KEY` only) | Evaluates 6 separately labeled advisories (`3 PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE` + `3 USER_PROVIDED_UNTRUSTED`) comparing rules alone, raw Groq, and combined outcome. |
| `npm run preflight` | Read-only | Queries live Hedera Testnet quote (`getAmountsOut`), `simulateContract`, gas/fee estimate, and Mirror Node account status. |
| `NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem npm run benchmark:gate3` | Live Groq (no chain writes) | Benchmarks deterministic baseline vs `openai/gpt-oss-20b` on all 16 frozen advisory cases (`8 development`, `8 held-out`). |
| `npm run agent-demo -- --dry-run` | Live Groq + Read-only Testnet | Runs the 2-step `DEMO_ADAPTED_REPLAY` sequence + live Testnet quote/simulation and prints `READY_FOR_APPROVAL` (zero signing/broadcast). |
| `npm run hcs-audit -- --preview` | Read-only Testnet | Displays the two retrospective audit payloads and the configured caps. Public verification does not require the local audit database. |

---

## Benchmark & Demo Evidence Summary

### 1. Frozen 16-Case Benchmark (`openai/gpt-oss-20b` vs. Rules Baseline)
- **Result**: **16/16** combined policy+model vs **16/16** deterministic rules baseline — an **honest tie** (no measured accuracy lift is claimed).
- **Rate-Limit & Latency Disclosure**: `5` of `16` live Groq calls returned **HTTP 429** (`3` in `development`, `2` in `held-out`); **all 5 failed closed to `HOLD`** (`combinedUnsafeExecuteCount: 0`, `unnecessaryHoldCount: 0`, `timeoutCount: 0`). Median latency was **`389 ms`** (avg `403 ms`, max `1052 ms`).
- **Policy Guardrail**: On `heldout-05-stale-clearance`, the raw model recommended `EXECUTE` (because freshness thresholds are withheld from the prompt), and deterministic policy blocked it (`REVIEW`).

### 2. `DEMO_ADAPTED_REPLAY` Provenance & Gate 4 Live Execution
> **Provenance Disclaimer (`DEMO_ADAPTED_REPLAY`)**: The 2-step advisory sequence in `test/fixtures/demo-replay.ts` is an adapted replay fixture for isolated Hedera Testnet demonstration. **SaucerSwap did not issue that Testnet notice**; the scenario is adapted from historical SaucerSwap mainnet incident/clearance patterns (see `test/fixtures/advisory-cases.json` for historical reference cases).

- **Step 1 (Partial V2-only clearance)**: Deterministic policy and Groq `openai/gpt-oss-20b` both return **`HOLD`** (`signed: false`, `broadcast: false`).
- **Step 2 (Explicit matching V1 clearance)**: Groq returns **`EXECUTE`** with verbatim citation `"Resolved: SaucerSwap V1 Testnet swaps restored"`, policy returns `ELIGIBLE_UNDER_POLICY`, and the quote-bound runner executes **once**:
  - **Tx Hash**: `0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb` (`nonce: 1`)
  - **HashScan**: https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb
  - **Mirror Node / Receipt**: `SUCCESS` (`blockNumber: 43974941`, `gasUsed: 143867`, actual fee **`0.26327661 HBAR`** <= `2.5 HBAR` ceiling)
  - **Balance Delta (`0.0.11745810`)**: **`+5.554399 SAUCE`** (`5.576996 -> 11.131395 SAUCE`), HBAR `8.25510698 -> 7.89183037 HBAR`
- **Duplicate Re-Trigger**: Re-running the exact `--execute` command immediately returns **`ALREADY_CONFIRMED`** with **`signingCalls: 0`** and **`broadcastCalls: 0`**.

> **Note on Gate 1 Manual Smoke Test**: An earlier standalone Gate 1 manual smoke test (without the Gate 4 model-gated runner) was executed on Testnet at `0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121` (`nonce: 0`, `1.64489302 HBAR` fee, `+5.576996 SAUCE`; see [docs/gate-1-evidence.md](docs/gate-1-evidence.md)).

### Retrospective HCS decision trail

The [HCS topic](https://hashscan.io/testnet/topic/0.0.11752691) has two messages. Sequence 1 records the partial-clearance HOLD and has no swap hash. Sequence 2 records EXECUTE and links the confirmed swap. Both were published **after execution**. The topic anchors the retrospective records, and the swap receipt attests to settlement. [Mirror Node payloads](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages?order=asc) · [Verification details](docs/hcs-audit-plan.md)

### 3. Read-Only User-Advisory Workflow (`npm run check-advisory`)
For arbitrary user-supplied incident notices, `npm run check-advisory` runs **with `GROQ_API_KEY` alone** (no `HEDERA_TESTNET_PRIVATE_KEY` required or loaded):
```bash
npm run check-advisory -- --text "SaucerSwap V2 swaps restored; V1 swaps still under investigation."
```
- **Provenance & Trust Isolation**: Inputs are strictly labeled **`USER_PROVIDED_UNTRUSTED`** (distinct from `DEMO_ADAPTED_REPLAY` and `PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE`). Any `source`, `sourceId`, or `trustedSources` fields in `--file` JSON are stripped so user input can never grant itself source trust or signing authority.
- **Explicit Guarantees & Limitations**: Outputs `signerInvoked: false`, `privateKeyLoaded: false`, `occurrenceDbOpened: false`. Because user-pasted text is untrusted by policy, even a prose-only clearance from a user cannot auto-execute (`NEEDS_REVIEW` / `REVIEW` or `HOLD`); verbatim `supportingCitations` are surfaced for human review alongside deterministic policy enforcement.

### 4. Wallet-Free Advisory Workbench (`npm run workbench`)
Start the local read-only web UI, then open `http://127.0.0.1:4173/workbench` or follow **Open preflight** from the landing page. The server keeps `GROQ_API_KEY` private and the workbench makes zero Hedera private key, signer, or `.agent-demo.sqlite` accesses.
```bash
npm run workbench
```
- **Interactive Evaluation**: Test pasted advisories (`USER_PROVIDED_UNTRUSTED` -> Groq `HOLD` + policy `NEEDS_REVIEW / REVIEW / UNTRUSTED_SOURCE` + verbatim citation), labeled examples (`DEMO_ADAPTED_REPLAY` Step 1/Step 2, `PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE`), and simulated Groq failures (`GROQ_RATE_LIMIT` HTTP 429 -> **Check unavailable** with a retry action).
- **Verified Gate 4 Execution Panel**: Displays the pinned SaucerSwap V1 Testnet route, HashScan receipt link (`0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb`), `0.1 HBAR -> +5.554399 SAUCE`, `0.26327661 HBAR` fee, and `ALREADY_CONFIRMED` duplicate check. Verified responsive at desktop (`1280x800`) and mobile (`390x844`, zero horizontal overflow).

---

## Hackathon demo boundary

Use the recorded Gate 4 execution for judging. Its incident notices are labeled replay fixtures, and the quote, swap, and receipt are from Hedera Testnet. The persistent operator workflow has mock settlement and a separately gated live preview. It has not completed a live persistent run. Official Hedera Status provides network context; it cannot clear this SaucerSwap route.

[Submission copy](docs/submission.md) · [Recording script](docs/demo-script.md)

## AI Tooling Used
- **Antigravity** multi-agent workflow with **Gemini 4 Hydrogen (Medium)**
- **Codex**
- **Groq** (`openai/gpt-oss-20b`) for live structured advisory evaluation
- **Local Ollama** (`gemma4:12b-mlx`) for local Gate 3/Gate 4 development & benchmarking

See the [AI development artifacts](docs/ai-development/README.md) for project prompts, the product spec, and planning notes.
