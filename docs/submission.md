# ETHGlobal Submission Draft — Hedera Swap Preflight (Smartest DeFi Agent)

## Project Name
**Hedera Swap Preflight**

## One-Line Tagline
Hedera Swap Preflight reads incident notices, checks whether they affect a specific SaucerSwap route, and prevents a retry from sending a second trade.

---

## Problem
Protocol incidents can affect one version or operation while leaving others available. Developers automating swaps need to know whether a clearance actually covers their route. They also need a way to recover after an uncertain submission without sending a second trade.

---

## Solution & Architecture

**Hedera Swap Preflight** separates **semantic prose interpretation** from **deterministic execution safety** for `0.1 HBAR -> SAUCE` swaps on **SaucerSwap V1 (`0.0.19264`)** on **Hedera Testnet (Chain ID `296`)**:

The **wallet-free workbench** lets a developer paste a notice, inspect the model’s recommendation and verbatim evidence, and see the separate policy outcome. It sends requests to Groq from the local server. User text is marked untrusted and has no signing authority. The workbench also shows the recorded Gate 4 decision and links the confirmed receipt. Run it locally with `npm run workbench` and open `http://127.0.0.1:4173/workbench`. A server-side `GROQ_API_KEY` enables live advisory checks. The recorded evidence is viewable without credentials.

1. **Isolated Model Reasoning (`Groq openai/gpt-oss-20b`)**:
   - Uses `POST https://api.groq.com/openai/v1/chat/completions` with `reasoning_effort: "low"`, `temperature: 0`, and strict `response_format: { type: "json_schema" }` (no automatic fallback to other providers).
   - Sees **only** the route summary and advisory notice text—zero private keys, zero recipient/amount fields, and zero `trustedSources` config.
   - An independent boundary validator (`validateModelOutput`) checks the 6-field JSON schema, verifies every `relevantNoticeIds` exists, and requires verbatim `supportingText` substrings. Any timeout, HTTP 429 rate limit, API error, or uncited claim **fails closed to `HOLD`**.

2. **Deterministic Policy & Quote-Bound Signer**:
   - `evaluateAdvisoryState` enforces `trustedSources` allowlists, `revision`/`publishedAt` ordering, equal-revision contradiction checks, staleness (`staleAfterSeconds`), and `expiry`.
   - `executeWithModelGate` pins Chain ID `296`, Router `0.0.19264`, `WHBAR 0.0.15058 -> SAUCE 0.0.1183558`, `0.1 HBAR` (`10^17` weibars tx value vs `10^7` WHBAR quote units), timestamps the one live quote at fetch, then checks its age against the current clock and validates `minOut` against that quote before signing. The runner checks the estimated fee, and the signer checks the gas-limit fee bound.

3. **Durable SQLite Occurrence Store & Crash Recovery (`node:sqlite`)**:
   - Uses `DatabaseSync` with WAL mode and `BEGIN IMMEDIATE` atomic claims keyed by `occurrenceKey`.
   - Persists `before_sauce_units`, `txHash`, `nonce`, and `BROADCAST_ATTEMPTED` **before** `sendRawTransaction`, then reconciles via Mirror Node `/api/v1/transactions/{transactionId}` `token_transfers` on restart—preventing duplicate signs or broadcasts.

---

## Honest Benchmark Results (`openai/gpt-oss-20b` vs. Deterministic Baseline)
We benchmarked both the deterministic rules baseline and `openai/gpt-oss-20b` across **16 frozen advisory cases** (`8 development`, `8 held-out`, zero paraphrase leakage across splits):
- **Accuracy**: **16/16** combined policy+model vs **16/16** rules baseline — an **honest tie** (no measured accuracy lift claimed).
- **Rate-Limit Disclosure**: `5` of `16` live Groq calls hit **HTTP 429** (`3` dev, `2` held-out); **all 5 failed closed to `HOLD`** (`combinedUnsafeExecuteCount: 0`, `unnecessaryHoldCount: 0`, `timeoutCount: 0`).
- **Latency**: Median **`389 ms`** (avg `403 ms`, max `1052 ms`).
- **Additional advisory evaluation**: Rules and combined policy + model both scored **6/6** on three adapted historical and three untrusted-input cases. The policy blocked a model recommendation to execute on a spoofed clearance.
- **Offline test suite**: **89/89** tests pass across **18 suites**, including the advancing-clock regression and the workbench API tests.

---

## Verified Hedera Testnet On-Chain Proof

### Gate 4 Model-Gated Live Execution (`DEMO_ADAPTED_REPLAY`)
> **Provenance Note**: The 2-step advisory sequence is explicitly labeled **`DEMO_ADAPTED_REPLAY`**—SaucerSwap did not issue that Testnet notice; it is adapted from historical SaucerSwap mainnet incident/clearance patterns.

- **Step 1 (Partial V2-only clearance)**: Policy & Groq `openai/gpt-oss-20b` both return **`HOLD`** (`signed: false`, `broadcast: false`).
- **Step 2 (Explicit matching V1 clearance)**: Groq returns **`EXECUTE`** with verbatim citation `"Resolved: SaucerSwap V1 Testnet swaps restored"`, policy returns `ELIGIBLE_UNDER_POLICY`, and the swap executes **once**:
  - **Tx Hash**: `0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb` (`nonce: 1`)
  - **HashScan**: https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb
  - **Actual Fee**: `0.26327661 HBAR` (`<= 2.5 HBAR` ceiling, `gasUsed: 143867`, `blockNumber: 43974941`)
  - **SAUCE Received (`0.0.11745810`)**: **`+5.554399 SAUCE`** (`5.576996 -> 11.131395 SAUCE`)
- **Duplicate Re-Trigger**: Re-running the exact command returns **`ALREADY_CONFIRMED`** with **`signingCalls: 0`** and **`broadcastCalls: 0`**.

*(Separate from the earlier Gate 1 standalone manual smoke test at `0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121`, `1.64489302 HBAR` fee, `+5.576996 SAUCE`.)*

---

## Retrospective HCS decision trail

[HashScan topic 0.0.11752691](https://hashscan.io/testnet/topic/0.0.11752691) contains the HOLD record at sequence 1 and the EXECUTE record at sequence 2. HOLD has no swap hash, and EXECUTE links the confirmed Gate 4 transaction. We independently checked both payloads against Mirror Node and the stored SHA-256 hashes. They were published after the swap from the labeled replay evidence. [Mirror Node messages](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages?order=asc)

## Product boundary

The completed Testnet trade is the recorded Gate 4 run. The separate persistent operator workflow uses live Groq, quote, and simulation inputs with mock settlement. Its supervised live mode has only been previewed. Hedera's network status is read-only context and cannot clear the exact SaucerSwap route.

## AI Tooling Used

See the [AI development artifacts](ai-development/README.md) for the recovered prompts, product spec, and planning notes.

- **Antigravity** + **Gemini 4 Hydrogen (Medium)**
- **Codex**
- **Groq** (`openai/gpt-oss-20b`)
- **Local Ollama** (`gemma4:12b-mlx`)
