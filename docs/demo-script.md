# Hedera Swap Preflight demo

Record a **2–4 minute** screen walkthrough with human narration at **720p or higher**. Target about **3 minutes**. Open the [official event instructions](https://ethglobal.com/events/agenticmarkets/info/details) before the final upload.

## Prepare three tabs

1. Run `npm run workbench` and open `http://127.0.0.1:4173/workbench`. Put `GROQ_API_KEY` in the local gitignored environment file and keep that file off screen. The recorded proof works without credentials.
2. Open the [Gate 4 HashScan receipt](https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb).
3. Open the [HCS topic](https://hashscan.io/testnet/topic/0.0.11752691) and keep the [decoded record evidence](hcs-audit-plan.md) available if the explorer display is hard to read.

Use the existing transaction and recorded retry result. Every action in this walkthrough is read-only.

## 0:00–0:25 · Show the problem

**On screen** The pinned HBAR → SAUCE route and SaucerSwap V1 Testnet context.

> Imagine an automated buyer is due to swap, and the protocol says only V2 has recovered. Does that clear this V1 trade? Hedera Swap Preflight shows which exact route is affected, what the notice says, and whether policy lets the trade proceed.

## 0:25–1:12 · Show the Hold and independent policy

**On screen** Run the partial V2 clearance example. Show both notices, **Adapted replay**, the model’s quote, and the Hold reason. Switch to the matching-cleared example if the model is available. If Groq fails, show **Check unavailable**, then use recorded evidence for the completed flow.

> These are adapted advisory replays. Partial V2 clearance kept the V1 purchase on hold with zero signatures. When the notice explicitly cleared V1, Groq produced a cited recommendation. Independent policy checked the route and evidence before the runner was eligible to proceed. A provider failure stays blocked.

## 1:12–2:05 · Show the real swap

**On screen** Show the recorded execution in the workbench, then open HashScan and point to **SUCCESS** and the SAUCE transfer.

> The replay drove the decision in this recorded run. The quote, simulation, and settlement were live on Hedera Testnet. The agent traded 0.1 test HBAR and received 5.554399 SAUCE. The charged fee was 0.26327661 test HBAR.

## 2:05–2:43 · Show the audit trail and retry

**On screen** Open the HCS topic and point to sequences 1 and 2. Return to the workbench and show zero new signatures and broadcasts.

> We published both decisions retrospectively. Message one records the Hold without a swap hash. Message two records Execute and links the settled transaction. When the same purchase was triggered again, the agent returned the original transaction and sent nothing else.

## 2:43–3:05 · State the limits

**On screen** Show the benchmark summary in the README.

> The model and rules tied on both evaluations. Five calls in the first 16-case run were rate-limited and failed closed. The contribution is a cited advisory interpretation with an independent execution gate and verifiable evidence.

[Gate 4 evidence](gate-4-evidence.md) · [HCS publication evidence](hcs-audit-plan.md) · [Setup and benchmark](../README.md)

---

### [3:15 – 4:00] Bonus / Workbench: Persistent Pending Purchase (Two Independent Holds, Read-Only)
**Command**:
```bash
npm run workbench
```
Open `http://127.0.0.1:4173` (zero signing/submission; `txHash: none (read-only)` — strictly separate from the recorded Testnet settlement at `0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb`).

**Narration & Flow**:
1. Click **Start two-incident demo** (`DEMO_ADAPTED_REPLAY`): seeds two independent holds on `0.1 HBAR -> SAUCE` (`DEMO-INC-V1-001` rev `1`: SaucerSwap V1 Router `0.0.19264` swap disruption; `DEMO-INC-V1-002` rev `1`: Hedera Testnet relay congestion) -> status **`HELD`**, `Open incidents: [DEMO-INC-V1-001, DEMO-INC-V1-002]`, `Cleared incidents: []`.
2. Click **Resolve incident 1 (V1 router)** (`OPERATOR_REVIEWED_ADAPTED_REPLAY`, rev `2`): moves `DEMO-INC-V1-001` to `Cleared incidents`, keeps `DEMO-INC-V1-002` in `Open incidents`, and **stays `HELD`** (persisted across server restarts).
3. Click **Resolve incident 2 (Testnet relay)** (`OPERATOR_REVIEWED_ADAPTED_REPLAY`, rev `2`): reevaluates Groq + `evaluateAdvisoryState` + live Testnet quote + `simulateContract` + fee + expiry; with `Open incidents: []`, transitions to **`READY_FOR_REVIEW`** (`txHash: none (read-only)`).
4. Under Diagnostics, click **Trigger newer hold (DEMO-INC-V1-003)**: immediately invalidates readiness back to **`HELD`** (`Open incidents: [DEMO-INC-V1-003]`), proving newer holds override prior readiness.

5. In the **Recorded Testnet Receipt** panel (`#recorded-receipt`), click **Verify on Testnet** (`#verify-receipt-btn`, calling `GET /api/verify-recorded-receipt`, wallet-free and Groq-free):
   - Runs **3 independent read-only Mirror Node checks**:
     1. **Swap Record** (`swapCheck`): queries `/contracts/results/0xb882b4ed...` (router `0.0.19264`, `SUCCESS`) and `/transactions/0.0.7314364-1796499566-012175933` (summing parent + child `token_transfers` for SAUCE `0.0.1183558` credited to `0.0.11745810` == `5554399` / `5.554399 SAUCE`).
     2. **HCS Seq 1 (`HOLD`)** (`hcsHoldCheck`): decodes base64 message `1` on topic `0.0.11752691` (`hcs-audit-gate4-demo-01-step1-hold`, `RETROSPECTIVE_AUDIT_RECORD`, `DEMO_ADAPTED_REPLAY`, `txHash: null`).
     3. **HCS Seq 2 (`EXECUTE`)** (`hcsExecuteCheck`): decodes base64 message `2` on topic `0.0.11752691` (`hcs-audit-gate4-demo-01-step2-execute`, `RETROSPECTIVE_AUDIT_RECORD`, `DEMO_ADAPTED_REPLAY`, `txHash: 0xb882b4ed...`).
   - Displays `Verified match` (`MATCH`), `Evidence mismatch` (`MISMATCH`), or `Temporarily unavailable` (`UNAVAILABLE`) per row (keeping `#receipt-content` visible on errors), links `https://hashscan.io/testnet/topic/0.0.11752691`, and compares HCS `consensus_timestamp` against the swap `consensusTimestamp` (`publishedAfterSwap: true`) with the explicit disclaimer: *"These are retrospective HCS records of the replayed decisions; they do not establish that either decision was logged before execution."*
