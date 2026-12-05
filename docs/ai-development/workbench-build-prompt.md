# Wallet-Free Advisory Workbench build prompt

A separate Antigravity chat is researching Hedera winners and advising on
product direction. This chat implements the read-only experience we already
need. Leave the research folder to that chat.

Start by checking HEAD, git status, and the existing `check-advisory` CLI.
Reuse the existing checker, Groq adapter, citation validator, and policy.
Keep the existing CLI working.

Build a clean, local web interface with one complete workflow:

1. Paste an advisory or choose a clearly labeled example. Show the exact
   SaucerSwap V1 Testnet route being evaluated.
2. Run the existing checker and display Groq’s recommendation, its verbatim
   citation, the separate policy outcome, and the reason for holding or
   requesting review. Make the distinction between user-provided text and
   trusted evidence visible. Show a clear retry state if Groq fails.
3. Add a verified execution panel for the existing Gate 4 run. Show the
   partial-clearance HOLD, the matching-clearance decision, the confirmed
   swap, and the duplicate check. Label replay inputs and recorded results
   clearly. Link the actual HashScan receipt and show the input, SAUCE
   received, and actual fee.

Keep GROQ_API_KEY on the local server. The web path must not load a Hedera
private key, open the live occurrence database, or invoke the signer.
Preserve the existing receipt, CLI, and transaction safeguards.

Verify the workflow in a browser at desktop and mobile widths. Test a new
pasted advisory, an example, a Groq failure, and the receipt link. Run the
build, typecheck, and offline tests. Document the launch command and return
the commit, screenshots, and verified behavior.

Keep this increment local and read-only with respect to Hedera. No paid
services, new transactions, public deployment, push, or submission.
