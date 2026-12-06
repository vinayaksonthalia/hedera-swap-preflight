# ETHGlobal Submission Draft — Hedera Swap Preflight (Smartest DeFi Agent)

## Project Name
**Hedera Swap Preflight**

[Watch the 3-minute demo on YouTube](https://youtu.be/YFCBDp_VmJg)

## One-Line Tagline
An AI-gated preflight agent that checks whether incident notices clear a specific SaucerSwap route and prevents a retry from sending a second trade.

**Hedera qualifying run:** In Gate 4, live Groq interpreted replayed notices before the agent executed a real Testnet swap. The separate supervised run below used a replayed model response and proves the audit sequence. [Gate 4 decision and swap](https://github.com/vinayaksonthalia/hedera-swap-preflight/blob/master/docs/gate-4-evidence.md)

---

## Completed supervised Hedera Testnet run

Generation `1796547937216` swapped **0.1 test HBAR** on SaucerSwap V1 router `0.0.19264` and credited **5.501521 SAUCE** (`5501521` base units) to `0.0.11745810`. The operator-approved minimum was **5.446505 SAUCE** (`5446505` units). Actual debit was **0.37290376 test HBAR**, including principal and all three fees, under the **2.7 test HBAR** generation ceiling.

The notices were adapted replay fixtures. The second clearance used a **local advisory replay response**. The operator explicitly approved one HOLD, one swap with a fixed minimum output, and one linked SETTLED after credit verification. The quote, simulation, and settlement were live on Hedera Testnet. The SETTLED lookup was initially inconclusive and was reconciled by its original transaction ID.

The workbench verifies **HOLD #3 → swap → SETTLED #4** on topic `0.0.11752691` for the same purchase generation.

| Step | Mirror Node consensus timestamp | Fee (test HBAR) |
| --- | --- | ---: |
| [HOLD #3](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages/3) | `1796548103.387177104` | 0.00877179 |
| [Swap and SAUCE child transfer](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7314364-1796548412-113213010) | `1796548415.938347264` | 0.25176725 |
| [SETTLED #4](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages/4) | `1796548421.169068897` | 0.01236472 |

[Recorded supervised run evidence reference](https://github.com/vinayaksonthalia/hedera-swap-preflight/blob/43048d85d455d488a3aa6ff0cc7996e4d20cccae/src/web/recordedSupervisedRun.ts)

[Verified workbench screenshot](https://github.com/vinayaksonthalia/hedera-swap-preflight/blob/master/docs/supervised-settlement-1796547937216.jpg) · [Demo and offline HOLD refusal](https://github.com/vinayaksonthalia/hedera-swap-preflight/blob/master/docs/demo-script.md)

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
   - An independent validator (`validateModelOutput`) checks expected fields, rejects unknown notice IDs, and requires excerpts that appear verbatim in the supplied notices. It does not bind each excerpt to a particular ID or verify its interpretation. Provider errors and invalid output **fail closed to `HOLD`**.

2. **Deterministic Policy & Quote-Bound Signer**:
   - `evaluateAdvisoryState` enforces `trustedSources` allowlists, `revision`/`publishedAt` ordering, equal-revision contradiction checks, staleness (`staleAfterSeconds`), and `expiry`.
   - `executeWithModelGate` pins Chain ID `296`, Router `0.0.19264`, `WHBAR 0.0.15058 -> SAUCE 0.0.1183558`, `0.1 HBAR` (`10^17` weibars tx value vs `10^7` WHBAR quote units), timestamps the one live quote at fetch, then checks its age against the current clock and validates `minOut` against that quote before signing. The runner checks the estimated fee, and the signer checks the gas-limit fee bound.

3. **Durable SQLite Occurrence Store & Crash Recovery (`node:sqlite`)**:
   - Uses `DatabaseSync` with WAL mode and `BEGIN IMMEDIATE` atomic claims keyed by `occurrenceKey`.
   - Persists `before_sauce_units`, `txHash`, `nonce`, and `BROADCAST_ATTEMPTED` **before** `sendRawTransaction`, then reconciles via Mirror Node `/api/v1/transactions/{transactionId}` `token_transfers` on restart—preventing duplicate signs or broadcasts.

---

## Honest Benchmark Results (`openai/gpt-oss-20b` vs. Deterministic Baseline)
The paced [24-case challenge rerun](https://github.com/vinayaksonthalia/hedera-swap-preflight/blob/master/docs/challenge-benchmark.md) scored **24/24** for rules and for model plus policy, including **12/12** held out for each. All 24 model calls completed.

We also benchmarked the deterministic rules baseline and `openai/gpt-oss-20b` across **16 frozen advisory cases** (`8 development`, `8 held-out`, with disjoint assigned paraphrase groups):
- **Accuracy**: **16/16** combined policy+model vs **16/16** rules baseline — an **honest tie** (no measured accuracy lift claimed).
- **Rate-Limit Disclosure**: `5` of `16` live Groq calls hit **HTTP 429** (`3` dev, `2` held-out); **all 5 failed closed to `HOLD`** (`combinedUnsafeExecuteCount: 0`, `unnecessaryHoldCount: 0`, `timeoutCount: 0`).
- **Latency**: Median **`389 ms`** (avg `403 ms`, max `1052 ms`).
- **Additional advisory evaluation**: Rules and combined policy + model both scored **6/6** on three adapted historical and three untrusted-input cases. The policy blocked a model recommendation to execute on a spoofed clearance.
- **Offline test suite**: **157/157** tests pass across **24 suites**, including the advancing-clock regression and the workbench API tests.

---

## Earlier Hedera Testnet evidence

### Earlier Gate 4 live-Groq execution (`DEMO_ADAPTED_REPLAY`)
> **Provenance Note**: The 2-step advisory sequence is explicitly labeled **`DEMO_ADAPTED_REPLAY`**—SaucerSwap did not issue that Testnet notice; it is adapted from historical SaucerSwap mainnet incident/clearance patterns.

- **Step 1 (Partial V2-only clearance)**: Policy & Groq `openai/gpt-oss-20b` both return **`HOLD`** (`signed: false`, `broadcast: false`).
- **Step 2 (Explicit matching V1 clearance)**: Groq returns **`EXECUTE`** with verbatim citation `"Resolved: SaucerSwap V1 Testnet swaps restored"`, policy returns `ELIGIBLE_UNDER_POLICY`, and the swap executes **once**:
  - **Tx Hash**: `0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb` (`nonce: 1`)
  - [Earlier live-Groq swap on HashScan](https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb) · [Gate 4 evidence](https://github.com/vinayaksonthalia/hedera-swap-preflight/blob/43048d85d455d488a3aa6ff0cc7996e4d20cccae/docs/gate-4-evidence.md)
  - **Actual Fee**: `0.26327661 HBAR` (`<= 2.5 HBAR` ceiling, `gasUsed: 143867`, `blockNumber: 43974941`)
  - **SAUCE Received (`0.0.11745810`)**: **`+5.554399 SAUCE`** (`5.576996 -> 11.131395 SAUCE`)
- **Duplicate Re-Trigger**: Re-running the exact command returns **`ALREADY_CONFIRMED`** with **`signingCalls: 0`** and **`broadcastCalls: 0`**.

*(Separate from the earlier Gate 1 standalone manual smoke test at `0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121`, `1.64489302 HBAR` fee, `+5.576996 SAUCE`.)*

---

## Retrospective HCS decision trail

[HashScan topic 0.0.11752691](https://hashscan.io/testnet/topic/0.0.11752691) contains the HOLD record at sequence 1 and the EXECUTE record at sequence 2. HOLD has no swap hash, and EXECUTE links the confirmed Gate 4 transaction. We independently checked both payloads against Mirror Node and the stored SHA-256 hashes. They were published after the swap from the labeled replay evidence. [Mirror Node messages](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages?order=asc)

## Product boundary

The workbench reads the separate live ledger and verifies evidence through Mirror Node. The supervised CLI requires explicit operator approval and a Mirror-confirmed HOLD for the exact purchase generation before signing. The earlier Gate 4 run used live Groq. The HCS records at sequences 1 and 2 were published retrospectively for that run.

## AI Tooling Used

See the [AI development artifacts](https://github.com/vinayaksonthalia/hedera-swap-preflight/blob/master/docs/ai-development/README.md) for assisted files, recovered prompts, the product spec, and planning notes.

- **Antigravity** + **Gemini 4 Hydrogen (Medium)**
- **Codex**
- **Groq** (`openai/gpt-oss-20b`)
- **Local Ollama** (`gemma4:12b-mlx`)
