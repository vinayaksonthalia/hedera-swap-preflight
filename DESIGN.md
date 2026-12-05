# Hedera Swap Preflight design

The main task is to check whether a protocol advisory affects the pinned swap route. The layout puts notice entry and decision evidence on the left and the verified settlement on the right. On small screens the receipt follows the form.

The [MetaMask Design System](https://github.com/MetaMask/metamask-design-system) informed the compact route summary, explicit network label, and single primary action. The workbench uses its own palette, typography, layout, and visual assets.

- **Color.** Lavender-gray workspace `#f4f3fa`, white advisory surface `#fff`, violet action `#5733bf`, and plum receipt `#261c3d`. Amber marks a hold or review. Green confirms an eligible or completed step. State labels accompany color.
- **Type.** Avenir Next with system fallbacks for prose and controls, with monospace for compact route and token labels. The receipt uses tabular numerals to make the amount easy to scan.
- **Decision.** A result shows the combined outcome, the model recommendation, the policy outcome, and the verbatim evidence. Editing an example switches its source to user-provided text.
- **Receipt.** A compact timeline links the recorded hold, the execution, and the duplicate check. Replay provenance stays attached to the record, and the HashScan link points to the real Testnet settlement.
- **Interaction.** Use keyboard-accessible native controls and visible focus. Keep development diagnostics out of the primary path. The form works without a wallet, and the server retains the inference credential.
