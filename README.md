# Hedera Swap Preflight

A fail-closed, model-gated DeFi execution agent and preflight verifier for **SaucerSwap V1 (`0.0.19264`)** `0.1 HBAR -> SAUCE` swaps on **Hedera Testnet (Chain ID `296`)**.

The agent pairs **Groq (`openai/gpt-oss-20b`)** for structured advisory prose interpretation with a **deterministic policy engine**, **quote-bound transaction builder**, and **SQLite (`node:sqlite`) crash-safe occurrence runner** so that an LLM can block an unsafe swap, **never** override a policy or signer invariant, and **never** double-sign or double-broadcast across crashes or retries.

**Hedera prize demo:** In Gate 4, live Groq interpreted replayed notices before the agent executed a real Testnet swap. The separate supervised run below uses a replayed model response and shows the pre-execution HOLD and post-settlement audit trail. [Gate 4 decision and swap](docs/gate-4-evidence.md)

---

## Completed supervised Testnet run

Generation `1796547937216` swapped **0.1 test HBAR** on SaucerSwap V1 router `0.0.19264` and credited **5.501521 SAUCE** (`5501521` base units) to `0.0.11745810`. The operator-approved minimum was **5.446505 SAUCE** (`5446505` units). Actual debit was **0.37290376 test HBAR**, including principal and all three fees, under the **2.7 test HBAR** generation ceiling.

The notices were adapted replay fixtures. The second clearance used a **local advisory replay response**. The operator explicitly approved one HOLD, one swap with a fixed minimum output, and one linked SETTLED after credit verification. The quote, simulation, and settlement were live on Hedera Testnet. The SETTLED lookup was initially inconclusive and was reconciled by its original transaction ID.

On topic `0.0.11752691`, the verified order is **HOLD #3 → swap → SETTLED #4**.

| Step | Mirror Node consensus timestamp | Fee (test HBAR) |
| --- | --- | ---: |
| [HOLD #3](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages/3) | `1796548103.387177104` | 0.00877179 |
| [Swap and SAUCE child transfer](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7314364-1796548412-113213010) | `1796548415.938347264` | 0.25176725 |
| [SETTLED #4](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages/4) | `1796548421.169068897` | 0.01236472 |

[Recorded supervised run evidence reference](https://github.com/vinayaksonthalia/hedera-swap-preflight/blob/43048d85d455d488a3aa6ff0cc7996e4d20cccae/src/web/recordedSupervisedRun.ts)

![Live workbench capture showing the verification of HOLD #3, the swap, and SETTLED #4](docs/workbench-demo.gif)

[Still image of the verified settlement](docs/supervised-settlement-1796547937216.jpg)

The offline refusal test presents a mock HOLD to the live gate and gets `LIVE_HOLD_NOT_MIRROR_CONFIRMED` and asserts zero signatures and HCS writes. The [demo script](docs/demo-script.md) shows the read-only walkthrough.

---

## Verify the recorded run from a clean clone

1. Run `npm ci`, then `npm run workbench`.
2. Open `http://127.0.0.1:4173/workbench` and click **Supervised run** in the navigation.
3. In **Recorded supervised Testnet run**, click **Verify supervised run**. HOLD, Swap, and SETTLED show **Verified** when the public records match. Open **Topic message #3**, **Swap transaction and child transfers**, and **Topic message #4** to inspect the evidence.

Verification uses public Mirror Node reads and the checked-in evidence reference. It works without a `.env` file, private SQLite databases, a wallet, or a Groq key. The recorded panel is separate from the current purchase and the earlier **Recorded Testnet receipt** for Gate 4.

## Architecture: What the Model Interprets vs. What Deterministic Code Enforces

| Layer | Component | Responsibility |
| --- | --- | --- |
| **Model Adapter** (`src/adapters/model.ts`) | **Groq `openai/gpt-oss-20b`** (`reasoning_effort: "low"`, `temperature: 0`, strict `json_schema`, no Ollama/OpenRouter fallback) | Interprets advisory prose **only**: incident status, affected route, cleared scope, and verbatim `supportingText` citations. Sees only route summary + notice text (zero keys, recipient, amount, or `trustedSources`). |
| **Boundary Validator** (`validateModelOutput`) | Deterministic boundary | Checks expected fields, rejects unknown notice IDs, and checks that excerpts appear verbatim in the supplied notices. It does not bind each excerpt to a particular ID or verify its interpretation. Provider errors and invalid output produce `HOLD`. |
| **Policy Engine** (`src/preflight/evaluator.ts`) | `evaluateAdvisoryState` (pure TS) | Enforces `trustedSources` allowlist, `revision`/`publishedAt` ordering, equal-revision contradiction detection, staleness (`staleAfterSeconds`), and occurrence `expiry`. |
| **Preflight & Quote Binding** (`src/preflight/`, `src/testnet/runner.ts`) | `units.ts`, `validation.ts`, `executeWithModelGate` | Pins Chain ID `296`, Router `0.0.19264`, `WHBAR 0.0.15058 -> SAUCE 0.0.1183558`, `0.1 HBAR` (`10^17` weibars tx value vs `10^7` WHBAR quote units), timestamps the live quote at fetch, checks its age against the current clock and validates `minOut` before signing, and enforces the configured fee ceiling. |
| **Durable Store & Signer** (`src/testnet/occurrenceStore.ts`, `liveAdapter.ts`) | `node:sqlite` (`DatabaseSync`, WAL, `BEGIN IMMEDIATE`) | Atomically claims `occurrenceKey`, persists `before_sauce_units`, `txHash`, `nonce`, and `BROADCAST_ATTEMPTED` **before** broadcast, and reconciles by `txHash` + Mirror Node `token_transfers` on restart with zero duplicate signing. |

---

## Setup (Placeholder Credentials Only)

1. **Install dependencies**. Use Node.js `v26.8.2` for the verified setup. The project requires an unflagged `node:sqlite` runtime, available starting with [Node.js 22.13.0](https://nodejs.org/download/release/v22.13.0/docs/api/cli.html#--experimental-sqlite).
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
| `npm test` | Offline | Runs all **157 tests** across **24 suites** (uses mocks; zero chain writes or API calls). |
| `npm run workbench` | Live Groq (`GROQ_API_KEY` server-only) | Starts the landing page at `http://127.0.0.1:4173` and the **Wallet-Free Advisory Workbench** at `/workbench`. Zero Hedera private keys, signer calls, or `.agent-demo.sqlite` access. |
| `npm run check-advisory -- --text "<notice>"` | Live Groq (`GROQ_API_KEY` only) | Read-only user-advisory check (`--text`, `--title`, `--file`, `--json`). Labels input `USER_PROVIDED_UNTRUSTED`; never loads private keys, signer, or `.agent-demo.sqlite`. |
| `npm run eval:advisories` | Live Groq (`GROQ_API_KEY` only) | Evaluates 6 separately labeled advisories (`3 PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE` + `3 USER_PROVIDED_UNTRUSTED`) comparing rules alone, raw Groq, and combined outcome. |
| `npm run preflight` | Read-only | Queries live Hedera Testnet quote (`getAmountsOut`), `simulateContract`, gas/fee estimate, and Mirror Node account status. |
| `NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem npm run benchmark:gate3` | Live Groq (no chain writes) | Benchmarks deterministic baseline vs `openai/gpt-oss-20b` on all 16 frozen advisory cases (`8 development`, `8 held-out`). |
| `npm run agent-demo -- --dry-run` | Live Groq + Read-only Testnet | Runs the 2-step `DEMO_ADAPTED_REPLAY` sequence + live Testnet quote/simulation and prints `READY_FOR_APPROVAL` (zero signing/broadcast). |
| `npm run hcs-audit -- --preview` | Read-only Testnet | Displays the two retrospective audit payloads and the configured caps. Public verification does not require the local audit database. |

---

## Benchmark & Demo Evidence Summary

The paced [24-case challenge rerun](docs/challenge-benchmark.md) scored **24/24** for rules and for model plus policy, including **12/12** on the held-out cases for each. The model cites advisory text. The evaluation found no accuracy lift.

### 1. Frozen 16-Case Benchmark (`openai/gpt-oss-20b` vs. Rules Baseline)
- **Result**: **16/16** combined policy+model vs **16/16** deterministic rules baseline — an **honest tie** (no measured accuracy lift is claimed).
- **Rate-Limit & Latency Disclosure**: `5` of `16` live Groq calls returned **HTTP 429** (`3` in `development`, `2` in `held-out`); **all 5 failed closed to `HOLD`** (`combinedUnsafeExecuteCount: 0`, `unnecessaryHoldCount: 0`, `timeoutCount: 0`). Median latency was **`389 ms`** (avg `403 ms`, max `1052 ms`).
- **Policy Guardrail**: On `heldout-05-stale-clearance`, the raw model recommended `EXECUTE` (because freshness thresholds are withheld from the prompt), and deterministic policy blocked it (`REVIEW`).

### 2. Earlier Gate 4 live-Groq execution
> **Provenance Disclaimer (`DEMO_ADAPTED_REPLAY`)**: The 2-step advisory sequence in `test/fixtures/demo-replay.ts` is an adapted replay fixture for isolated Hedera Testnet demonstration. **SaucerSwap did not issue that Testnet notice**; the scenario is adapted from historical SaucerSwap mainnet incident/clearance patterns (see `test/fixtures/advisory-cases.json` for historical reference cases).

- **Step 1 (Partial V2-only clearance)**: Deterministic policy and Groq `openai/gpt-oss-20b` both return **`HOLD`** (`signed: false`, `broadcast: false`).
- **Step 2 (Explicit matching V1 clearance)**: Groq returns **`EXECUTE`** with verbatim citation `"Resolved: SaucerSwap V1 Testnet swaps restored"`, policy returns `ELIGIBLE_UNDER_POLICY`, and the quote-bound runner executes **once**:
  - **Tx Hash**: `0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb` (`nonce: 1`)
  - [Earlier live-Groq swap on HashScan](https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb) · [Gate 4 evidence](https://github.com/vinayaksonthalia/hedera-swap-preflight/blob/43048d85d455d488a3aa6ff0cc7996e4d20cccae/docs/gate-4-evidence.md)
  - **Mirror Node / Receipt**: `SUCCESS` (`blockNumber: 43974941`, `gasUsed: 143867`, actual fee **`0.26327661 HBAR`** <= `2.5 HBAR` ceiling)
  - **Balance Delta (`0.0.11745810`)**: **`+5.554399 SAUCE`** (`5.576996 -> 11.131395 SAUCE`), HBAR `8.25510698 -> 7.89183037 HBAR`
- **Duplicate Re-Trigger**: Re-running the exact `--execute` command immediately returns **`ALREADY_CONFIRMED`** with **`signingCalls: 0`** and **`broadcastCalls: 0`**.

> **Note on Gate 1 Manual Smoke Test**: An earlier standalone Gate 1 manual smoke test (without the Gate 4 model-gated runner) was executed on Testnet at `0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121` (`nonce: 0`, `1.64489302 HBAR` fee, `+5.576996 SAUCE`; see [docs/gate-1-evidence.md](docs/gate-1-evidence.md)).

### Retrospective HCS decision trail

The earlier Gate 4 records are messages 1 and 2 on the [HCS topic](https://hashscan.io/testnet/topic/0.0.11752691). Sequence 1 records the partial-clearance HOLD and has no swap hash. Sequence 2 records EXECUTE and links the confirmed swap. Both were published **after execution**. The topic anchors the retrospective records, and the swap receipt attests to settlement. [Mirror Node payloads](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages?order=asc) · [Verification details](docs/hcs-audit-plan.md)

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

The Gate 4 receipt shows a live model decision followed by a Testnet swap. HCS sequences 1 and 2 document that run retrospectively. In the separate supervised run, sequences 3 and 4 bracket the swap. SETTLED links the earlier HOLD and includes a digest of the later clearance evidence. Hedera Status supplies network context. The advisory policy evaluates route clearance.

[Submission copy](docs/submission.md) · [Recording script](docs/demo-script.md)

## AI Tooling Used
- **Antigravity** multi-agent workflow with **Gemini 4 Hydrogen (Medium)**
- **Codex**
- **Groq** (`openai/gpt-oss-20b`) for live structured advisory evaluation
- **Local Ollama** (`gemma4:12b-mlx`) for local Gate 3/Gate 4 development & benchmarking

See the [AI development artifacts](docs/ai-development/README.md) for project prompts, the product spec, and planning notes.
