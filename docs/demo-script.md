# Narrated Demo Script — Hedera Swap Preflight (2–4 Minutes)

**Target Runtime**: ~3:15  
**Environment**: `hedera-swap-preflight/` (Hedera Testnet Chain ID `296`, SaucerSwap V1 `0.0.19264`, Account `0.0.11745810`)  
**Safety Note**: `.env` holds placeholder-configured local credentials (`GROQ_API_KEY`, `HEDERA_TESTNET_PRIVATE_KEY`, `HEDERA_TESTNET_ACCOUNT_EVM`) and is gitignored; zero secrets are printed.

---

### [0:00 – 0:30] Hook & Architecture
**Narration**:
> "Most DeFi agents either let an LLM touch keys and transaction parameters directly, or they're brittle scripts that ignore operational advisories and double-spend on retries. **Hedera Swap Preflight** separates semantic prose interpretation from deterministic execution safety: **Groq `openai/gpt-oss-20b`** (`reasoning_effort: 'low'`, strict `json_schema`) can **block** a swap when an incident is active, but it can **never** override our deterministic policy engine, quote-to-transaction `minOut` binding, or SQLite crash-recovery lock."

---

### [0:30 – 1:05] Offline Verification & Frozen Benchmark Honesty
**Command**:
```bash
npm run typecheck && npm test
```
**Narration**:
> "First, our offline suite: `tsc --noEmit` exits 0, and **56 out of 56 tests pass across 11 suites**—covering integer weibar/tinybar unit math, wrong-network/wrong-route rejections, SQLite `BEGIN IMMEDIATE` crash recovery, quote-change rejections, advancing-clock staleness aborts, and Groq mock boundary tests.
>
> On our 16-case frozen advisory benchmark, combined policy+model scores **16/16**, an **honest tie** with the **16/16** deterministic rules baseline—we don't claim an accuracy lift here. Notably, 5 of 16 live Groq calls hit HTTP 429 rate limits, and all 5 safely **failed closed to `HOLD`** at a 389ms median latency."

---

### [1:05 – 1:50] Dry-Run Replay (`DEMO_ADAPTED_REPLAY`)
**Command**:
```bash
npm run agent-demo -- --dry-run
```
**Narration**:
> "Now let's run the agent demo in `--dry-run` mode against Hedera Testnet. Note that our 2-step advisory sequence is explicitly labeled **`DEMO_ADAPTED_REPLAY`**—SaucerSwap did not issue this Testnet notice; it's adapted from historical mainnet incident patterns.
>
> In **Step 1**, SaucerSwap V2 is cleared while V1 remains paused. Both deterministic policy and Groq `openai/gpt-oss-20b` return **`HOLD`**, with zero signing calls.
>
> In **Step 2**, an explicit V1 clearance arrives. Groq returns **`EXECUTE`** with the verbatim citation `\"Resolved: SaucerSwap V1 Testnet swaps restored\"`, policy returns `ELIGIBLE_UNDER_POLICY`, and the CLI fetches a live `0.1 HBAR -> SAUCE` quote, runs `simulateContract`, checks the `2.5 HBAR` fee ceiling, and pauses at **`READY_FOR_APPROVAL`** with zero signing or broadcasts."

---

### [1:50 – 2:45] Approved Live Execution on Hedera Testnet
**Command**:
```bash
npm run agent-demo -- --execute --confirm-agent-demo --fee-ceiling-hbar 2.5
```
**Narration**:
> "With explicit approval and a `2.5 HBAR` fee ceiling, we run `--execute --confirm-agent-demo`.
>
> Step 1 still holds (`signed: false`). Step 2 passes the fresh quote-binding and pre-sign policy recheck, persists `before_sauce_units` and `BROADCAST_ATTEMPTED` in `.agent-demo.sqlite`, signs once in memory, and broadcasts to Hedera Testnet:
> - **Tx Hash**: `0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb` (`nonce: 1`)
> - **HashScan**: `https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb`
> - **Result**: Confirmed in block `43974941`, actual fee **`0.26327661 HBAR`**, and account `0.0.11745810` received **`+5.554399 SAUCE`** (`5.576996 -> 11.131395 SAUCE`)."

---

### [2:45 – 3:15] Idempotent Repeat-Trigger Protection & Wrap-Up
**Command**:
```bash
npm run agent-demo -- --execute --confirm-agent-demo --fee-ceiling-hbar 2.5
```
**Narration**:
> "Finally, if the exact same command is triggered again, the agent checks `.agent-demo.sqlite` first and immediately returns **`ALREADY_CONFIRMED`** with **`signingCalls: 0`** and **`broadcastCalls: 0`**—proving end-to-end duplicate prevention on Hedera Testnet."
