# Follow-up build prompts

Project-specific excerpts from the build conversation. The [build log](../build-log.md) records the resulting commits and verification.

## HCS retrospective audit

> Build the offline-first HCS decision audit trail for Hedera Swap Preflight.
> The separate UI/UX chat owns src/web and DESIGN.md. Coordinate if you need
> a shared interface, and leave the web files to that chat.
>
> Start from the existing Gate 4 evidence. Add an audit-record generator
> and a mockable publisher for two recorded events: the partial V2
> clearance that held the swap, and the matching V1 clearance that led to
> the confirmed Testnet swap. Link the confirmed transaction hash only
> to the execution record.
>
> Label these records as retrospective and the advisory inputs as
> DEMO_ADAPTED_REPLAY. Record the decision, policy reason, evidence
> reference, route, and stable record ID. Use a fixed allowlist of public
> fields. Never include credentials or arbitrary pasted notices.

## Persistent intent

> Build persistent hold and resume for one SaucerSwap V1 Testnet purchase.
> Keep this increment separate from the UI and use a mock signer.
>
> 1. Create one operator-approved intent with a stable ID, pinned route,
>    amount, recipient, fee limit, and expiry. A partial V2 clearance must
>    persist that same intent as HELD with zero signing calls.
> 2. Restart the process. Feed in a newer, trusted matching V1 clearance.
>    Reload the same intent, reevaluate it, and check a fresh quote and the
>    current fee and expiry before allowing one mock execution.
> 3. Prove that an unrelated, stale, untrusted, or partial update leaves
>    the intent held. Expired intents must stay blocked. Duplicate updates
>    and restarts must produce zero additional signatures or broadcasts.

## Operator review and official status

> Keep Hedera Status as network context. An operational network or
> resolved network incident must never clear the route hold. Pasted
> text cannot grant itself trust. Record who accepted the evidence
> through the local operator path and label it operator-reviewed.

## Live preflight and mock settlement

> Continue from d2759cb. Prepare a supervised Testnet execution preview
> for one persistent SaucerSwap V1 intent. Keep mock settlement as the default.
>
> 1. Use an injectable clock and recheck quote age, clearance age, intent
>    expiry, route, and fee against the current time immediately before
>    signing. Add a regression where simulation advances the clock past
>    expiry. It must produce zero sign and broadcast calls.

## Recovery isolation

> Fix live/mock recovery isolation at 00ee9a2. Codex reproduced this
> offline: seed a persisted BROADCAST_ATTEMPTED intent, then run
> fetch-network with HTTP 503. It incorrectly becomes CONFIRMED via
> the mock reconciler.
>
> Persist whether each execution is mock or live. A live pending
> transaction must reconcile only against the original Testnet hash,
> using the minimum output and verification data saved for that
> transaction. Mock results must never confirm a live attempt.
>
> Keep fetch-network and preview read-only with respect to execution
> state. Add a regression for the reproduced case and one for a live
> restart where the receipt is still unknown. Both must preserve the
> original pending hash with zero new signing or broadcast calls.
