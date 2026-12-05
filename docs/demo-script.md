# Hedera Swap Preflight demo

**Target runtime** ~3 minutes. Start with `npm run workbench` and open `http://127.0.0.1:4173`. The local server needs `GROQ_API_KEY`. Keep the environment file off screen. Open the [confirmed Testnet receipt](https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb) in a separate tab. The video uses the existing transaction and recorded duplicate-trigger result.

## 0:00–0:25 · Show the job

**On screen** The workbench and its pinned SaucerSwap V1 Testnet route.

> If a protocol says its V2 swaps are back, does that clear a V1 purchase? Hedera Swap Preflight helps developers who automate swaps answer that question. It shows the exact evidence and the policy decision before any signing can happen.

## 0:25–1:15 · Try a notice without a wallet

**On screen** Paste “SaucerSwap V2 swaps restored; V1 swaps still under investigation.” Run the check. Point to the source label, the exact citation, and the policy reason. If the provider is unavailable, show the failure and use a labeled recorded result for the normal path.

> Groq recommends HOLD and points to the words that explain why. The policy asks for review because I supplied the text myself. The workbench lets me inspect the recommendation without granting that text authority over a wallet.

CLI alternative:

```bash
npm run check-advisory -- --text "SaucerSwap V2 swaps restored; V1 swaps still under investigation."
```

## 1:15–2:20 · Show the recorded decision and the real swap

**On screen** Show the workbench’s recorded Gate 4 evidence. Point to `DEMO_ADAPTED_REPLAY` on the input, the V2-only HOLD, and the matching V1 clearance. Open HashScan, show `SUCCESS`, and select the SAUCE child transfer if necessary.

> For the execution test, we replayed two adapted notices. The first cleared V2 only, and the agent made zero signing calls. The second explicitly cleared V1. The model cited the matching notice, the policy accepted it, and the approved runner signed one live swap on Hedera Testnet.
>
> HashScan confirms that 0.1 test HBAR bought 5.554399 SAUCE. The actual fee was 0.26327661 test HBAR. The notices were replayed and the settlement happened on Testnet.

## 2:20–3:00 · Show the retry and summarize the evidence

**On screen** Show the recorded `ALREADY_CONFIRMED` result with the same hash and zero additional signatures or broadcasts. A read-only lookup of the already-confirmed occurrence in the original local database can also be used.

> When we triggered the same purchase again, the runner returned the original transaction and sent nothing else. We also ran 61 offline tests. The model and rules tied on both advisory evaluations, and five requests in the original benchmark were rate-limited and failed closed. What we can show today is a cited decision, a real Testnet receipt, and duplicate protection.

[Gate 4 evidence](gate-4-evidence.md) · [Setup and verification commands](../README.md)
