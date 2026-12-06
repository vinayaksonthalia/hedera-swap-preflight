# Supervised settlement and judging handoff

Reconstructed excerpts from the later build and verification prompts. The build log and Git history record the results. Private settings and command approval hashes are omitted.

## Persistent workbench

- Persist one pending SaucerSwap V1 Testnet purchase and its incident timeline in the workbench demo database. Show the same purchase after a server restart. Empty, untrusted, unrelated, or expired evidence must leave the purchase held. Use a labeled operator-reviewed replay to exercise clearance, with a fresh read-only quote and simulation.
- Add a two-incident replay. Clearing one incident must leave the other visible as an active hold. Bind preflight results atomically to the purchase and advisory state. Add regressions for a newer hold arriving during preflight, late failure, and both clearance references surviving reload.
- Add read-only Mirror Node verification of the recorded Gate 4 swap and both retrospective HCS messages. Distinguish a match, a mismatch, and an unavailable upstream record. Show the actual SAUCE transfer and label the audit as retrospective.

## Supervised settlement

- Build the first end-to-end run with mocked writes. Read the workbench record for the actual purchase generation. Publish HOLD while the second incident is open, require confirmed HOLD evidence before signing, and publish SETTLED after checking the original receipt and transaction-specific recipient credit.
- Bind single-use operator approval to the current advisory state, quote expiry, and minimum output. Withhold a signed swap when a newer hold is known before broadcast. After any ambiguous broadcast, reconcile the original identity. Recover uncertain SETTLED publication independently from the swap.
- Wire the live Testnet CLI through existing adapters. Compare the payer and topic public keys without signing. Enforce caps at the adapter boundary and account for unresolved attempts. Test the entry points using injected adapters. Stop at the preview. Each live phase requires explicit operator approval.
- Display public evidence for the same generation with the wallet-free workbench. Isolate mock, historic Gate 4, and live supervised evidence. Verify HOLD before swap before SETTLED and retain the provenance labels. Make the recorded supervised run verifiable from a clean clone using only public evidence references.

## Recording

- Capture the real app and the real terminal. Lead with a live Groq check of the replayed notices and the earlier decision-to-swap evidence. Follow with the separate recorded supervised run. Show the offline mock-HOLD refusal. Keep the held-out benchmark tie visible. Use human narration and capture the footage without additional signing or chain writes.

## Recovered build prompts

Original prompts from the dedicated build chats. The local checkout path is shortened.

### Product build kickoff

```text
Build the next Hedera Swap Preflight product increment in the nested local Git repo `hedera-swap-preflight/`. The verified baseline is 45618ea or later, with 138 passing tests at that checkpoint. Start with git status and the current commit. Antigravity and the UI chat may share the checkout. Preserve their changes, check immediately before editing or staging, and do not implement over concurrent changes to the same files. If you find overlap, continue independent verification and identify the overlap.

Wire the supervised Testnet execution commands using the existing Hedera swap and HCS adapters, and test the commands with injected adapters. Keep the wallet-free browser read-only and the live, mock, and historical records separate. Do not perform real signing, broadcast, HCS publication, or other chain writes in this task.

1. Check the configured Testnet payer and HCS submit key without signing. For a simple key, derive its public key locally and compare it against the pinned topic's published key. Report match, mismatch, unavailable, or unsupported key structure without exposing secrets. Baseline route is Hedera Testnet 296, SaucerSwap V1 router 0.0.19264, 0.1 HBAR to SAUCE, topic 0.0.11752691, and dedicated payer/recipient 0.0.11745810.
2. Wire separate, explicitly operator-confirmed CLI actions for HOLD publication and supervised swap plus SETTLED, with an audit-only recovery path. Require a Mirror Node-confirmed HOLD for the exact purchase generation and recorded HOLD snapshot. Recheck current advisory clearance, intent revision, quote, simulation, minOut, and expiry before signing, and withhold a signed swap if a superseding hold is known before broadcast. Reconcile an ambiguous send by its original identity, with no replacement swap. Verify transaction-specific SAUCE credit before SETTLED, which separately references the original HOLD and later clearance evidence. Use separate live state and explicit replay provenance. Keep the old Gate 4 swap and retrospective records separate.
3. Enforce the advertised caps at the adapter boundary. Bound the signed swap gas exposure, apply the HCS per-transaction fee ceiling, and account for any charged or unresolved attempts so recovery cannot exceed the approved cumulative budget. Show maximum debit including principal and report any limit that cannot be enforced. The existing 2.7 test HBAR maximum debit is a proposed budget, not authorization.
4. Exercise the actual CLI entry points with injected adapters, including mock HOLD presented to the live gate, ambiguous publication/broadcast, stale approval, newer hold before broadcast, over-budget rejection, and audit-only recovery. Run build, typecheck, and tests. Commit only your scoped changes locally. Return exact commands, commit, proposed payloads, maximum debit, abort conditions, and any unresolved verification.

Stop at the tested preview. Zero real signing, network writes, paid services, GitHub pushes, repository publication, or submission.
```

### Demo production kickoff

```text
Produce the actual ETHGlobal Agentic Markets submission demo for Hedera Swap Preflight. Use the local repo at `hedera-swap-preflight/`, checkpoint 43048d8 or newer. Read README.md, docs/demo-script.md, docs/submission.md and repo instructions. User explicitly requests that Codex operate and capture the real working product, including browser and actual terminal commands, on their behalf. No slides, HTML compositions, simulated terminal, restaged on-chain transactions, or fake model output. Keep real footage at normal speed, with clean edits for waiting, readable 1080p target, restrained annotations, and ~3 minutes total.

Official ETHGlobal guide https://ethglobal.com/events/agenticmarkets/info/details requires 2–4 minutes, at least 720p, no AI/TTS voiceover, no sped-up video, and no phone capture of the submission video. Record all visuals and do all editing yourself. Do not impersonate the user's voice or use synthetic narration. Since human audio was not provided, produce a polished MP4 visual cut and a matching timecoded human voice script as usable artifacts now. A real narrator can record the voice track separately on an available computer without operating the demo. Report that the visual cut needs that audio to become the submission MP4; be ready to sync and export it when supplied. Do not wait on audio before doing the capture and edit.

Use the UI Demo skill for actual browser capture where applicable, a real screen or terminal capture workflow for the CLI footage, and FFmpeg or equivalent open-source editing tools. Prefer local tools and no spend. Discover, rehearse, then record. Use a dedicated clean profile or cropped capture so credentials, local secret files and unrelated user data never appear. Keep video and temporary artifacts outside the Git checkout, in a clearly named folder under the ETHGlobal project.

Narrative:
1. Open by showing the problem and a real read-only Groq advisory check (the app uses Groq, not xAI Grok). Show labeled replay notices, evidence citations, and separate model/policy outcomes. Use an existing configured key only through server-side app access. If Groq is unavailable or rate-limited, use genuine recorded Gate 4 evidence and say that this is recorded. Show the earlier model-gated Testnet receipt, with its retrospective audit labeled.
2. Show the separate Recorded supervised Testnet run from the real workbench, click Verify supervised run, and show independently verified HOLD #3, swap, and SETTLED #4 for generation 1796547937216. Show the real explorer or Mirror Node evidence and 5.501521 SAUCE credit above the 5.446505 SAUCE minimum. Clearly label replay response, operator supervision and real Testnet settlement. Do not splice the two runs into a claim of one live Groq plus inline-audit run.
3. In the actual terminal run the documented focused CLI refusal test (mock HOLD cannot satisfy live gate); show its genuine output and the zero-sign/zero-write assertion accurately. Mention the honest held-out tie of 12/12, if it fits.
4. Review the output at actual playback speed, verify duration, resolution, readable UI/terminal, working evidence, and no secrets. Return absolute links to the MP4, script, and any capture notes. If a setting or permission blocks a capture path, try a supported alternate way and finish the other footage.

Do not sign, write to Hedera, mutate the existing live ledger, add product features, push, make the repo public, upload, or submit anything. Use separate temporary state for any interactive demo. This chat owns the recording and editing, not the product build.
```

### Clean-clone verification

```text
Continue from 43a93b1. Make generation 1796547937216 verifiable in the\
workbench from a clean clone.\
\
Use a small checked-in reference to the public Testnet evidence:\
topic 0.0.11752691, HOLD #3, the recorded swap hash, and SETTLED #4.\
Reuse the existing read-only Mirror Node verifier. Label this as a\
recorded supervised Testnet run and keep it separate from the current\
purchase and the earlier Gate 4 receipt.\
\
Verify from a clean clone with no .env, private SQLite files, wallet,\
or Groq key. Run build, typecheck, and tests. Confirm the three records\
verify in the browser and document the exact clicks in the README and\
demo script. Commit locally. No signing, Hedera writes, push, or submission.
```
