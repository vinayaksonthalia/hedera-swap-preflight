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
