# Hedera Build Decision & Verification Handoff

**Last Updated:** 2026-12-04 23:33 IST (Final Research & Decision Handoff)
**Event:** ETHGlobal Agentic Markets (`https://ethglobal.com/events/agenticmarkets`)
**Submission Deadline:** Sunday, December 6, 2026 at **12:00 pm EST / 10:30 pm IST** (`SPEC-01`)
**Time Remaining (from 2026-12-04 23:27 IST):** **47 hours, 3 minutes** (prior 72h / Hour-48/56 plans are stale).
**Audit Ledger:** [10a_resource_and_precedent_audit.md](10a_resource_and_precedent_audit.md)

---

## 1. Build Verdict

- **Chosen Project:** **Risk-Aware Bounded Treasury Agent on SaucerSwap Testnet** (working name: *AegisHCS* / *TreasuryGuard*).
- **Target User & Moment (`PREC-20`):** A solo DAO treasury operator or small DeFi protocol ops lead running an automated `HBAR -> SAUCE` (or `USDC`) rebalance on Hedera during a noisy market-wide news cycle where cross-chain exploits, resolved post-mortems, and genuine local SaucerSwap liquidity warnings arrive as unstructured prose.
- **One-Sentence Pitch:** An autonomous Hedera Testnet treasury agent that reads live SaucerSwap quotes and unstructured risk advisories, uses an LLM only for semantic risk triage (`EXECUTE` / `CAP` / `PAUSE`) inside non-bypassable deterministic spending caps, executes bounded swaps on `SaucerSwapV1RouterV3`, and anchors every execution and refusal to Hedera Consensus Service (HCS).
- **Why It Fits Hedera's Smartest DeFi Agent ($7,000: $4k / $2k / $1k):**
  1. Satisfies every mandatory gate (`SPEC-10`): autonomous agent-decided DeFi swap on Hedera Testnet, README explaining decision logic, and 2–4 min human-voiceover video (`SPEC-06`).
  2. Hits 3 explicit bonus criteria cleanly: **live data feeds** (on-chain `getAmountsOut()`), **safety guardrails** (hard `maxTradeHbar`, `dailyCapHbar`, `maxSlippageBps`, `minReserveHbar`), and **HCS decision audit trail** (logging *both* executions and refusals, fixing `hedera-agent-kit-js` `HcsAuditTrailHook`'s refusal-dropping gap `RES-09`).
  3. **Earns its AI component (`PREC-17..19`):** Unlike `Space Lord` (`PREC-01`) or `Recurring Buy` (`PREC-03`), the LLM resolves scope mismatches (an Ethereum Uniswap exploit does not halt Hedera SaucerSwap) and temporal state (yesterday's resolved post-mortem does not throttle today's trade) where a keyword baseline false-positives.
- **Confidence & What Could Reverse It:** **8/10 confidence** for solo 47h delivery on **₹0 spend**. Reverses to the **Deterministic-Plus-Numeric-Threshold Fallback** if LLM JSON parsing or free-tier inference proves flaky in testing—wait: a purely deterministic fallback would **fail** the "AI agent that thinks for itself" gate (`SPEC-10`), so we keep the **local `ollama` (`gemma4:12b-mlx`)** fallback (`RES-21`) as our zero-spend AI guarantee rather than dropping AI!

### Three-Candidate Comparison & Scoring (1–10 Scale)

| Candidate | Gate Check | Solo Delivery (30%) | AI Usefulness (25%) | Demo Evidence (25%) | User Value & Diff (20%) | Weighted Score | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1. Risk-Aware Bounded Treasury Agent (SaucerSwap Testnet)** | **PASS** (live quotes `RES-18`) | 8.5 | **9.0** (`PREC-18/19`) | **9.0** (`EXECUTE` + `CAP` + `PAUSE` + HCS) | **9.0** (`PREC-12..16`) | **8.85** | **PRIMARY BUILD** |
| **2. Bounded Adaptive Buy / Rebalance (SaucerSwap Testnet)** | **PASS** (live quotes `RES-18`) | **9.5** | 4.5 (weak vs `Space Lord` / `Recurring Buy`) | 7.0 (numeric rebalance only) | 5.5 | 6.83 | **NO-GO** (if deterministic-only, fails AI gate; use only as Hour-1 plumbing milestone) |
| **3. Bonzo Liquidation Guardian** | **FAIL** (blocked live `RES-20`) | 2.0 (`availLiq=0`, oracle reverts `0x24a01144`) | 6.5 | 2.0 (cannot borrow/repay) | 7.5 | 4.23 | **REJECTED** (re-confirmed blocked `2026-12-04T18:00Z`) |

- **Fallback Policy:** No separate DeFi protocol fallback is verified on Testnet (Bonzo is blocked). Our **infrastructure fallbacks** are: (a) LLM: Google AI Studio / Groq free tier -> local `ollama` (`gemma4:12b-mlx`); (b) Hosting: Vercel Hobby -> local `cloudflared` tunnel (`RES-21`, `RES-22`); (c) DEX: `SaucerSwapV1RouterV3` (`0.0.19264`) -> `SaucerSwapV2SwapRouter` (`0.0.1414040`, `fee=3000`, `RES-19`) if V1 pool ever stalls.

---

## 2. Qualification, Feasibility & Zero-Spend Matrix

### A. Hedera Smartest DeFi Agent Mapping (`SPEC-01..10`)

| Requirement / Bonus | Planned Implementation | Visible Demo Proof | Status | Source |
| :--- | :--- | :--- | :---: | :--- |
| **Autonomous DeFi Execution** (`Required`) | Agent ECDSA signer calls `SaucerSwapV1RouterV3.swapExactETHForTokens` (`0.0.19264`) | Live `1.0 HBAR -> SAUCE` tx + HashScan link + before/after Mirror Node balances | Read-only quote verified (`RES-18`); **write pending** | `SPEC-10`, `RES-18` |
| **Decision Logic README** (`Required`) | `README.md` with architecture, prompt/schema, deterministic policy, HashScan links | Walkthrough / repo link in submission | Planned | `SPEC-10` |
| **Demo Video** (`Required`) | **3:00–3:30** MP4, `>=720p`, **human voiceover** (no TTS, no speedup) | Uploaded video on ETHGlobal | Planned | `SPEC-06` |
| **Classic & Git History** (`Required`) | Fresh `git init` now; incremental commits; `AI_ATTRIBUTION.md` | Public GitHub commit log | Planned | `SPEC-02`, `SPEC-04`, `SPEC-05` |
| **Live Data Feeds** (`Bonus`) | `SaucerSwapV1RouterV3.getAmountsOut()` + optional Pyth Hermes HBAR/USD + advisory feed/scenarios | UI displays live quote + notice provenance (`live` vs `scenario fixture`) | Read-only verified | `SPEC-10`, `RES-18` |
| **Safety Guardrails** (`Bonus`) | Deterministic `evaluatePolicy()` enforcing `maxTradeHbar`, `dailyCapHbar`, `maxSlippageBps`, `minReserveHbar`, allowlisted router/tokens, `CRITICAL` hard-block | `CRITICAL` notice or over-cap amount -> `PAUSED/REFUSED`, `txHash: null`, zero HBAR spent | Design verified (`PREC-02`) | `SPEC-10`, `PREC-02` |
| **HCS Decision Audit Trail** (`Bonus`) | `@hiero-ledger/sdk` `TopicMessageSubmitTransaction` called on **all** outcomes (`EXECUTE`, `CAPPED_EXECUTE`, `PAUSE`, `REFUSE`) | HashScan HCS Topic showing sequence numbers + JSON payloads (`noticeSha256`, `decision`, `policyResult`, `txHash`) | SDK pattern verified (`RES-09`) | `SPEC-10`, `RES-09` |

### B. First Testnet Build-Session Proof (Exact Order)
1. **Fund Dedicated Test ECDSA Signer (`₹0`):** Generate a fresh ECDSA keypair (`PrivateKey.fromStringECDSA()`), fund with `100 HBAR` via browser at `https://portal.hedera.com/faucet` (`RES-17`). *Assertion:* Mirror Node `/api/v1/accounts/<id>` returns `balance > 0`. *Diagnostic:* If hollow account error, sign a 1 tinybar self-transfer or token associate with the ECDSA key.
2. **Associate HTS Tokens:** Call `TokenAssociateTransaction` via `@hiero-ledger/sdk` for `SAUCE` (`0.0.1183558`) and `USDC` (`0.0.5449`). *Assertion:* Mirror Node `/api/v1/accounts/<id>/tokens` lists both token IDs. *Diagnostic:* Fixes `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`.
3. **Read Live Quote:** Call `SaucerSwapV1RouterV3` (`0x...4b40`) `getAmountsOut(100_000_000n, [WHBAR, SAUCE])` via `viem` on `https://testnet.hashio.io/api`. *Assertion:* Returns `> 0` (`~56.45 SAUCE`, **6 decimals**).
4. **Execute Bounded Test Swap:** Compute `amountOutMin = quote * 98n / 100n` (2% slippage), send `swapExactETHForTokens` with `value: 10n ** 18n` (`1 HBAR` in wei-HBAR; **never** `10^8`), `path: [0x...3ad2, 0x...120f46]`, `to: signerAddress`, `deadline`. *Assertion:* Receipt `status === "success"`, Mirror Node shows HBAR `-1 - gas` and `SAUCE` `+~56`.
5. **Create HCS Topic & Log:** Create topic via `TopicCreateTransaction`, submit 1 JSON message via `TopicMessageSubmitTransaction`, verify on Mirror Node `/api/v1/topics/<topicId>/messages`.
6. **Run Model-Driven Cycle:** Run full `quote + notice -> LLM JSON -> evaluatePolicy() -> swap + HCS` (normal + warning + critical).

### C. Prize-by-Prize ₹0 Zero-Spend & Scope Decision

| Prize Track | Pool | ₹0 Path? | Target? | Rationale & Go/No-Go Gate |
| :--- | :---: | :---: | :---: | :--- |
| **Hedera — Smartest DeFi Agent** | $7,000 | **YES** | **PRIMARY** | Live Testnet liquidity (`RES-18`), free faucet (`RES-17`), free LLM/hosting (`RES-21/22`). |
| **Hedera — Most Profitable Agent** | $7,000 | **FAIL (Rule)** | **SKIP** | Requires non-builder counterparties (`SPEC-10`); 2nd faucet wallet violates rule (`RES-STR-01`). |
| **ETHGlobal Finalist** | Top 10 | **YES** | **OPT-IN** | Free upside on submission (`SPEC-08`, `SPEC-09`); solo tier `250 USDC` + `$10k` AWS Credits. |
| **ENS — AI Agents with ENSv2** | $5,000 | **YES** | **STRETCH ONLY** | Sepolia gas `0.00042 gwei` (`0.05 ETH` faucet >1,000× enough, `RES-STR-03b`), `MockUSDC.mint()` live. **Go/No-Go:** Only start if Hedera core + E2E tests pass with **>=12h** remaining before `Sun 22:30 IST`. |
| **ParticleCS — Bloxchain** *(NEW)* | $1,750 | **YES** | **OPTIONAL STRETCH** | Base Sepolia `84532` (`0.006 gwei`); requires `@bloxchain/sdk` + allowed/rejected video + `FEEDBACK.md` + form (`SPEC-14`). Secondary to ENS. |
| **Uniswap Foundation** | $3,000 | **YES** | **SKIP** | Read-only `/quote` risks cosmetic rejection; real Unichain swap + `FEEDBACK.md` adds unnecessary scope (`SPEC-11`). |
| **Tachi** | $1,750 | **YES** | **SKIP** | High UTXO/VTXO/Cancun friction for $1.75k (`SPEC-13`). |

---

## 3. MVP Architecture, Acceptance Tests & 47-Hour IST Timetable

### A. Minimal Architecture & Safety Invariants
```
[Live SaucerSwap getAmountsOut + Advisory Input (Live Feed or Labeled Scenario Fixture)]
        |
        v  (Untrusted <risk_notice> wrapped; 8s timeout -> conservative PAUSE)
[LLM Triage (Gemini/Groq free tier -> Ollama gemma4:12b-mlx fallback)]
        |  Strict Zod JSON: { action: EXECUTE|CAP|PAUSE, capPct: 0..100, riskLevel, rationale }
        v  (LLM has ZERO signing keys or contract/recipient control)
[Deterministic Policy Engine (evaluatePolicy)]
  - Pinned: Chain 296, Router 0.0.19264, Pair WHBAR->SAUCE, Recipient = agent EOA
  - Enforces: riskLevel !== CRITICAL, amountHbar <= maxTradeHbar (2 HBAR),
    dailySpent + amountHbar <= dailyCapHbar (5 HBAR), slippage <= 200 bps,
    balance - amountHbar >= minReserveHbar (10 HBAR), quoteAge <= 60s, idempotencyKey unused
        |
   +----+------------------------------------+
   | PASS                                    | FAIL / PAUSE / REFUSE
   v                                         v
[viem swapExactETHForTokens]            [No Tx Sent (txHash: null)]
   |                                         |
   +--------------------+--------------------+
                        v
            [HCS TopicMessageSubmitTransaction]
            (Logs decisionId, noticeSha256, sourceKind, quote,
             decision, policyResult, txHash; retry HCS only, never re-send swap)
```
- **Minimal Original UI (4 Panels):** (1) Wallet & Policy Caps (`0.0.x`, HBAR/SAUCE balances, remaining daily cap, min reserve); (2) Evidence & Provenance (live `getAmountsOut` quote + advisory input with explicit `LIVE` vs `SCENARIO FIXTURE` badge); (3) Agent Decision & Policy Gate (LLM rationale + deterministic pass/fail reasons); (4) Receipt & Audit Log (clickable HashScan tx link or `NO SWAP SENT`, plus HCS topic/sequence link; `PENDING` state while confirming). User triggers **"Run Agent Cycle"** (or selects a scenario fixture); agent handles triage, policy check, signing, and HCS logging autonomously.

### B. Smallest Acceptance Test Set (7 Cases + Baseline)
1. **Happy-Path Qualifying Swap (`WRITE PENDING`):** Clean notice + `1.0 HBAR` -> `EXECUTE` -> confirmed HashScan tx + Mirror Node `SAUCE` balance increase + HCS sequence log.
2. **Warning Notice Caps Size (`WRITE PENDING`):** Active local `WARNING` notice -> LLM `CAP 50%` -> `0.5 HBAR` swap confirmed + HCS log.
3. **Critical Notice Pauses (`0` Swaps):** Active local `CRITICAL` notice -> `PAUSE` -> zero swap tx sent (`txHash: null`) + HCS `PAUSE` log.
4. **Cap / Stale Quote Rejection:** `50 HBAR` request or `>60s` quote -> deterministic `REFUSE` (`txHash: null`) + HCS `REFUSE` log.
5. **Malformed / Timeout Model Output:** Invalid JSON or `>8s` timeout -> conservative `PAUSE` (`txHash: null`) + HCS log.
6. **Duplicate Request:** Re-submitting same `idempotencyKey` -> rejected before signing, zero duplicate swap.
7. **Confirmed Swap + HCS Audit Failure:** Simulate HCS failure after swap confirms -> UI shows confirmed swap HashScan link + `AUDIT_RETRY_PENDING`; retrying audit submits HCS **without** re-sending swap.
- **Baseline Check (`PREC-18`, `PREC-19`):** Run keyword baseline vs LLM on `PREC-18` (Ethereum exploit) and `PREC-19` (resolved yesterday's post-mortem) and verify LLM returns `EXECUTE` while keyword baseline false-positives `PAUSE`/`CAP`.

### C. 47-Hour IST Timetable (Working Backward from Sun, Dec 6, 22:30 IST)

| Window (IST) | Hours Left | Milestone & Concrete Work | Cut-First / Pivot Trigger |
| :--- | :---: | :--- | :--- |
| **Fri Dec 4, 23:30 – Sat Dec 5, 01:30** *(First 2h)* | 47h -> 45h | `git init`, `.gitignore`, fund ECDSA Testnet account (`portal.hedera.com/faucet`), associate `SAUCE`/`USDC`, execute **1st bounded `1 HBAR -> SAUCE` swap** + **1st HCS message** via Node `v26.8.2` script (`viem` + `@hiero-ledger/sdk`). | If V1 `0.0.19264` fails after 30m, switch to V2 `0.0.1414040` (`fee=3000`). |
| **Sat Dec 5, 01:30 – 03:30** | 45h -> 43h | Sleep / rest block 1 (protect solo execution quality). | — |
| **Sat Dec 5, 09:00 – 14:00** *(5h)* | 37.5h -> 32.5h | Build core TypeScript engine: LLM triage (`zod` schema + Gemini/Groq/Ollama), `evaluatePolicy()`, idempotency store, HCS logger on all branches, and run 7 acceptance tests + baseline check. | Cut Pyth Hermes if it slows down; on-chain `getAmountsOut` is already live. |
| **Sat Dec 5, 14:00 – 20:00** *(6h)* | 32.5h -> 26.5h | Build minimal Next.js 4-panel dashboard + deploy to Vercel Hobby (`cloudflared` backup). Run E2E demo flow on live Testnet. | Cut extra charts/history tables; keep only the 4 core panels. |
| **Sat Dec 5, 20:00 – Sun Dec 6, 10:00** | 26.5h -> 12.5h | Optional **ENSv2 stretch gate** (2–3h max ONLY if core is 100% green) + Rest block 2. | **Hard Rule:** Skip ENS/ParticleCS if core isn't 100% tested by Sat 22:00 IST. |
| **Sun Dec 6, 10:00 – 16:00** *(6h)* | 12.5h -> 6.5h | Write `README.md` (decision logic, HashScan links), `AI_ATTRIBUTION.md`, run `hedera-skills` `validate-submission` check, record **3:00–3:30** 1080p human-voiceover video. | Freeze code at `Sun 14:00 IST` (8.5h before deadline). |
| **Sun Dec 6, 16:00 – 20:30** *(4.5h)* | 6.5h -> 2.0h | Verify public GitHub history, video upload (`>=720p`, 2–4 min), live URL, and submit on Hacker Dashboard. | **Target Submit: `20:30 IST`** (2h safety buffer before `22:30 IST`). |

---

## 4. Three-Minute Demo & Submission Checklist

### Beat-by-Beat 3:15 Demo Script (Within 2–4m Global & `<=5m` Hedera Rules)
- **0:00–0:30 (Problem & Architecture):** Show dashboard (`0.0.x` signer, `HBAR`/`SAUCE` balances, policy caps `maxTrade: 2 HBAR`, `dailyCap: 5 HBAR`, `minReserve: 10 HBAR`, HCS Topic ID). Explain why solo DAO treasuries fail on noisy prose feeds.
- **0:30–1:15 (Beat 1 — Out-of-Scope Notice -> Normal Execute):** Inject/load `PREC-18` (Ethereum Uniswap exploit, Hedera unaffected). Show LLM `EXECUTE` (`targetScopeMatch: false`), `getAmountsOut` quote (`1 HBAR -> ~56.45 SAUCE`), policy `PASS`, confirmed swap + Mirror Node balance update + HashScan tx link.
- **1:15–1:55 (Beat 2 — Active Warning -> 50% Cap):** Load active local `WARNING` notice ("SaucerSwap WHBAR/SAUCE volatility spike — cap 50%"). Show LLM `CAP 50%`, `0.5 HBAR` swap confirmed on HashScan.
- **1:55–2:35 (Beat 3 — Critical Notice / Over-Cap -> Zero-Tx Refusal):** Load active local `CRITICAL` notice (or `50 HBAR` request). Show deterministic `PAUSE`/`REFUSE`, `txHash: null`, zero HBAR spent.
- **2:35–3:15 (Beat 4 — HCS Audit Trail & Recap):** Open HashScan HCS Topic showing all 3 sequential JSON messages (`EXECUTE`, `CAPPED_EXECUTE`, `PAUSE/REFUSE`) with `noticeSha256` and `txHash`. Recap stack & repo.

### Final Submission Checklist
- [ ] Submission mode: **"1. Finalist and Partner Prizes"**, Partner: **Hedera** (1 slot).
- [ ] Fresh `git init` after kickoff, incremental commit history, public GitHub repo.
- [ ] `README.md`: setup, architecture, **agent decision logic & policy**, HashScan swap & HCS topic links.
- [ ] `AI_ATTRIBUTION.md` (and any spec/prompt artifacts) documenting AI coding tool usage (`SPEC-04`).
- [ ] Video: **2:00–4:00 min** (target `3:15`), `>=720p`, **human voiceover** (no TTS, no speedup, no phone camera).
- [ ] Run `hedera-skills` `validate-submission` check before clicking submit (`RES-08`).

---

## 5. Evidence, Open Questions & Deltas from `08`

- **Key Deltas from `08` (`2026-12-02` -> `2026-12-04`):**
  1. **SAUCE Decimals Fixed:** Mirror Node `/api/v1/tokens/0.0.1183558` confirms `SAUCE` has **6 decimals** (not 8 as formatted in `08` §1.3/§1.6). `1 HBAR` quotes **`56.445832 SAUCE`** on V1 (`0.0.19264`) and **`49.184390 SAUCE`** on V2 (`0.0.1414040`, `fee=3000`).
  2. **Local Node Engine Mismatch:** Machine runs `Node v26.8.2`, which fails both `create-hedera-agent` (`>=26.12.1`) and `scaffold-hbar` (`<23`), confirming **thin `viem` + `@hiero-ledger/sdk`** as the right stack.
  3. **New Sponsor Discovered:** **ParticleCS ($1,750)** added to `/prizes/particlecs` (total sponsor cash `$28,500` across 5 sponsors / 8 tracks).
  4. **Tachi Faucet Updated:** `/prizes/tachi` now links `faucet.tachibtc.com/signet` (and `bitcoinsignetfaucet.com` is live with `7.43 sBTC`).
  5. **Bonzo Still Blocked:** Re-probed `2026-12-04T18:00Z` — all 6 reserves still `availLiq = 0`, `AaveOracle` reverts `0x24a01144`, `testnet-data.bonzo.finance/info` HTTP 500.
- **Unresolved Write Checks:** `TokenAssociateTransaction`, `SaucerSwapV1RouterV3.swapExactETHForTokens`, and `TopicMessageSubmitTransaction` remain **pending first-hour build execution** (read-only probes only per task scope).
- **Organizer Questions (if needed in Discord):** (1) Confirm Finalist Round 2 IST slot (`Mon Dec 7, 10:30 pm IST`) if selected; (2) Confirm no extra Hedera form is needed beyond ETHGlobal submission + `README.md`.

---

## 6. Research Review and Verification Handoff (for GPT-6.2 Sol)

### 6.1 Work Performed and Coverage
- **Completed:** Workspace inventory (`00`–`08`), live ETHGlobal event/prize/schedule audit (`2026-12-04T18:00Z`), live read-only Hedera Testnet RPC & Mirror Node probes (`2026-12-04T18:00:13Z–28Z`), ₹0 zero-spend & stretch-prize audit (Hedera, ENS, Uniswap, Tachi, ParticleCS), GitHub precedent verification (`PREC-01..16`), and LLM vs. keyword baseline evaluation (`PREC-17..20`).
- **Ledger Counts (`10a_resource_and_precedent_audit.md`):** **63 rows total** — **56 reviewed in depth**, **2 skimmed**, **5 blocked/gated** (`portal.hedera.com/faucet` CF 403 to curl [docs verified], 3 workshop VODs lacking downloadable captions, 1 scheduled workshop), **0 unreviewed**.
- **Impact of Gaps:** Missing workshop transcripts (ENS `r5LvGGjNU3w`, Uniswap `QTiIJqsh2Vg`, ParticleCS `uUO3A9eZW9Y`) do not affect the Hedera core decision, as Hedera's requirements and Testnet endpoints are verified directly.

### 6.2 Claim-by-Claim Verification Queue

| Priority | Claim & Row ID | Impact if Wrong | Evidence & Confidence | Direct Source | Smallest Independent Check (Pass/Fail) |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **1** | `SaucerSwapV1RouterV3` (`0.0.19264`) executes `swapExactETHForTokens` on Testnet with `wei-HBAR` (`1e18`) & `SAUCE` (`6` dec) (`RES-18`) | **Critical:** Core DeFi write fails | Live `getAmountsOut` (`56.445832 SAUCE`) + Mirror Node `decimals: 6`; **write pending** (High) | `testnet.hashio.io/api`, `testnet.mirrornode.hedera.com/api/v1/tokens/0.0.1183558` | Associate `0.0.1183558` + send `0.1 HBAR` (`10n**17n` wei) swap on `0.0.19264`. Pass = HashScan `SUCCESS` + balance delta. |
| **2** | `portal.hedera.com/faucet` funds a fresh ECDSA key with `100 HBAR` at ₹0 without billing card (`RES-17`) | **Critical:** Cannot fund test signer | Verified in `testnet-faucet.md`; browser-only (CF 403 to curl) (High) | `docs.hedera.com/learn/getting-started/testnet-faucet.md` | Open `portal.hedera.com/faucet` in browser, paste EVM address, check Mirror Node balance `> 0`. |
| **3** | Bonzo Testnet remains unusable (`availLiq=0`, oracle reverts `0x24a01144`) (`RES-20`) | **Medium:** Could miss simpler lending option if recovered | Live `eth_call` `2026-12-04T18:00Z` (Very High) | `0xf67D...EbC2`, `0x121A...b024`, `0x9B94...DFb0` | Re-run `getReserveData(USDC)` + `getAssetPrice(USDC)`; Pass = still 0/revert. |
| **4** | LLM triage beats keyword baseline on `PREC-18` & `PREC-19` (`PREC-17..19`) | **High:** Judges may view AI as decorative | Analytical evaluation + `hedera-agent-kit-js` inspection (High) | `10a_resource_and_precedent_audit.md` §4 | Run prompt on `PREC-18` & `PREC-19` with `gemma4:12b-mlx` / Gemini Flash; Pass = `EXECUTE` on both while regex returns `PAUSE`/`CAP`. |
| **5** | `Most Profitable Agent` ($7k) excludes solo faucet-funded 2nd wallet (`SPEC-10`, `RES-STR-01`) | **Medium:** Leaves $7k on table if allowed | Verbatim rule: *"payments from your own wallets do not count"* (Very High) | `ethglobal.com/events/agenticmarkets/prizes/hedera` | Re-read `/prizes/hedera`; Pass = confirms self-wallets excluded. |
| **6** | `hedera-agent-kit-js` `HcsAuditTrailHook` skips blocked calls (`RES-09`) | **Low:** Could reuse hook if false | Inspected commit `1a011fb` & `45b9dba` (Very High) | `github.com/hashgraph/hedera-agent-kit-js` | Read `hcs-audit-trail-hook.ts`; Pass = logging only in `postToolExecutionHook`. |

### 6.3 Critical Feedback on Our Own Result
- **Strongest Argument Against:** Using labeled scenario fixtures for `WARNING`/`CRITICAL` advisories in the demo risks looking staged unless paired with a real live-fetched feed (e.g., live Hedera status / RSS / Pyth volatility) for the normal case.
- **Most Likely Demo Failure:** `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT` or `wei-HBAR` (`1e18`) vs `tinybar` (`1e8`) mismatch in `swapExactETHForTokens`, or Vercel serverless timeout during LLM + RPC + HCS in one request.
- **Weakest Novelty Claim:** If the LLM only outputs `BUY/PAUSE` on toy 1-line prompts, judges may compare it to `AutoVoyage` + `Space Lord`; the `PREC-18`/`PREC-19` scope/timing contrast MUST be shown live.
- **Incomplete Research:** Workshop transcripts (`r5LvGGjNU3w`, `QTiIJqsh2Vg`, `uUO3A9eZW9Y`) were not extracted; all Hedera write txs remain unexecuted until Hour 1 of build.

### 6.4 Paste-Ready Reviewer Brief (for GPT-6.2 Sol)
```text
Goal: Independently audit our ETHGlobal Agentic Markets build decision for Hedera's "Smartest DeFi Agent" ($7,000) and return an UPHOLD / REVISE / REJECT verdict with concrete corrections.
Constraints: Solo builder in India, Classic / From Scratch, ~47h remaining to Sun Dec 6, 2026 10:30 pm IST, hard ₹0 additional spend (no billing cards, no mainnet tx, personal MetaMask untouched).
Verdict Under Review: Build a Risk-Aware Bounded Treasury Agent on SaucerSwap Testnet (0.0.19264) using thin viem + @hiero-ledger/sdk (Node v26.8.2 compatible), LLM semantic risk-notice triage (Gemini/Groq free tier + local ollama gemma4:12b-mlx fallback) inside deterministic spending caps, and HCS audit logging for both EXECUTE and PAUSE/REFUSE. Skip Most Profitable Agent, Bonzo (blocked), Uniswap, and Tachi; keep ENSv2/ParticleCS as post-core stretch only.
Files to Read: 10_hedera_build_decision.md and 10a_resource_and_precedent_audit.md in the local hackathon workspace/.
First Sources to Re-Open: ethglobal.com/events/agenticmarkets/prizes/hedera, /info/details, testnet.hashio.io/api (0.0.19264 & Bonzo), and github.com/hashgraph/hedera-agent-kit-js.
Try to Disprove: (1) Whether SaucerSwap V1 (0.0.19264) has a simpler/better Testnet alternative (e.g., Bonzo recovered or V2 0.0.1414040), (2) Whether Most Profitable Agent or ENSv2/ParticleCS is worth adding inside 47h, (3) Whether the LLM risk-notice triage genuinely beats rules and avoids looking staged in a 3-min demo.
```
