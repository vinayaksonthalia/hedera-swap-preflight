# Hedera Swap Preflight demo

Lead with the completed supervised Testnet run for generation `1796547937216`. The walkthrough uses the saved purchase and ledger, plus an offline refusal test in temporary databases.

## 1. Open the saved run

From the repository root, with dependencies installed:

```sh
test -f .workbench-hold-preview-cdd0583.sqlite &&
test -f .supervised-testnet.sqlite &&
NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem ./node_modules/.bin/tsx -e '
import { createWorkbenchServer } from "./src/web/server.ts";
createWorkbenchServer({
  workbenchDbPath: ".workbench-hold-preview-cdd0583.sqlite",
  liveLedgerPath: ".supervised-testnet.sqlite",
}).listen(4173, "127.0.0.1");
'
```

Open `http://127.0.0.1:4173/workbench`. Scroll to **Live Testnet settlement evidence** and click **Refresh evidence**. Point out generation `1796547937216` and the three **Verified** labels. Leave the purchase and advisory controls untouched. If the workbench shows an expired preflight, explain that the quote was time-limited and the panel below records the completed run. Use the [captured workbench view](supervised-settlement-1796547937216.jpg) if the original local databases or Mirror Node are unavailable.

## 2. Walk the audience through consensus order and amounts

| Step | Mirror Node consensus timestamp | Fee (test HBAR) |
| --- | --- | ---: |
| [HOLD #3](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages/3) | `1796548103.387177104` | 0.00877179 |
| [Swap and SAUCE child transfer](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7314364-1796548412-113213010) | `1796548415.938347264` | 0.25176725 |
| [SETTLED #4](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11752691/messages/4) | `1796548421.169068897` | 0.01236472 |

Open the child transfer linked from the Swap card. It credits `5501521` SAUCE base units to `0.0.11745810`. Open SETTLED #4 and show its references to HOLD #3, the verified swap hash, and the later clearance. The swap hash is `0x57221481d223b1283de5f366788af9c28820ffdc965df97e30c320ab2b0a0567`.

> We traded 0.1 test HBAR and received 5.501521 SAUCE against a minimum of 5.446505. With all three fees, total debit was 0.37290376 test HBAR under the 2.7 ceiling. This was a supervised demo. The advisory notices were adapted fixtures, the second clearance used a local replay response, and the operator explicitly approved each phase. When the first SETTLED lookup was inconclusive, we reconciled the original transaction.

## 3. Show the fail-closed prerequisite offline

In a second terminal, run:

```sh
./node_modules/.bin/tsx --test --test-name-pattern='CLI rejects mock HOLD' test/supervised-cli.test.ts
```

Show the passing test, then point to the assertion for `LIVE_HOLD_NOT_MIRROR_CONFIRMED` and the zero-sign and zero-write checks. The injected test shows that a mock HOLD cannot authorize a live swap. [Test source](../test/supervised-cli.test.ts#L137)

## 4. Point out the earlier Gate 4 run

Use the **Recorded Testnet receipt** panel for the earlier live-Groq run, which credited **5.554399 SAUCE**. Its HCS records were published retrospectively at sequences **1 and 2**. The workbench has a separate **Live Testnet settlement evidence** panel for the supervised run. Finish on the three verified stages. [Earlier Gate 4 receipt](https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb) · [Retrospective HCS evidence](hcs-audit-plan.md)
