# Resource and Precedent Audit Ledger — ETHGlobal Agentic Markets

**Audit Date:** `2026-12-04 23:31 IST` (`2026-12-04T18:01Z`)
**Baseline Reconciled Against:** `07_official_sponsor_resource_audit.md` & `08_hedera_past_winners_and_smartest_defi_strategy.md` (`2026-12-02`)
**Status:** `COMPLETE FOR DECISION SCOPE (PARTIAL ON WORKSHOP TRANSCRIPTS & EXTERNAL GATED CHATS)`

---

## 1. Coverage Summary by Sponsor / Scope

| Scope | Total Rows | Reviewed in Depth | Skimmed | Blocked / Gated / 404 | Duplicate / Redirect | Unreviewed | Notes |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Event & Global Rules (`SPEC-01..09`)** | 9 | 9 | 0 | 0 | 0 | 0 | Live-verified via `firecrawl scrape` on `2026-12-04T18:00Z`. |
| **Hedera (`SPEC-10`, `RES-01..10`, `RES-15..22`)** | 19 | 16 | 2 | 1 (`portal.hedera.com/faucet` CF 403 to curl; docs verified) | 0 | 0 | All 10 `/prizes/hedera` links HTTP 200; live Testnet RPC + Mirror Node probed. |
| **ENS (`SPEC-12`, `RES-13`, `RES-STR-03*`)** | 5 | 4 | 0 | 1 (`r5LvGGjNU3w` captions `[]`) | 0 | 0 | Live Sepolia gas (`0.00042 gwei`) & `MockUSDC` bytecode verified. |
| **Uniswap Foundation (`SPEC-11`, `RES-11..12`, `RES-STR-02*`)** | 5 | 3 | 0 | 2 (`QTiIJqsh2Vg` / `6xfVXlNWj8M` timedtext empty w/o PO token) | 0 | 0 | `hackathon-feedback` & free API key policy verified. |
| **Tachi (`SPEC-13`, `RES-STR-04*`)** | 2 | 2 | 0 | 0 | 0 | 0 | `/prizes/tachi` now links `faucet.tachibtc.com/signet`; `bitcoinsignetfaucet.com` live (`7.43 sBTC`). |
| **ParticleCS (`SPEC-14`, `RES-14`, `RES-STR-05*`)** | 3 | 2 | 0 | 1 (`uUO3A9eZW9Y` transcript not probed) | 0 | 0 | **NEW since Dec 2:** `$1,750` Bloxchain governed accounts on Base Sepolia (`0.006 gwei`). |
| **Precedents & Products (`PREC-01..20`)** | 20 | 20 | 0 | 0 | 0 | 0 | 11 historical winners/bounties + 5 live tools + 3 baseline tests + 1 user/moment. |
| **TOTAL** | **63** | **56** | **2** | **5** | **0** | **0** | Workshop transcripts & Discord/Telegram chats remain gated/unavailable. |

---

## 2. Prize & Event Specifications Ledger (`SPEC-*`)

| Row ID | Sponsor / Scope | Type / Label | Requirement / Specification (Verified `2026-12-04`) | Supporting Resource | Planned Behavior & Judge Evidence |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `SPEC-01` | ETHGlobal | **Required** | Submission deadline **Sun, Dec 6, 2026 at 12:00 pm EST / 10:30 pm IST** via Hacker Dashboard. Late submissions rejected. | `/info/start`, `/info/details` | Submit by `20:30 IST` (2h buffer). |
| `SPEC-02` | ETHGlobal | **Required** | `01 / CLASSIC — From Scratch`: `git init` after kickoff (`Thu Dec 3, 12:00 pm EST`). Public libs/starters allowed if disclosed. | `/events/agenticmarkets`, `/info/details` | Fresh repo initialized after kickoff; no pre-built project code. |
| `SPEC-03` | ETHGlobal | **Required** | Continuity tracks (`02`, `03`) require prior repo + clear old/new separation; `Built on Hedera` ($1k) & `Build with Uniswap` ($2k) are Continuity-only. | `/prizes`, `/info/details` | **Skip** Continuity tracks; enter Classic. |
| `SPEC-04` | ETHGlobal | **Required** | AI Tools Policy: document where/how AI tools were used (files/parts/assets); human involvement required; include spec/prompt artifacts if spec-driven. | `/info/details` | Dedicated `AI_ATTRIBUTION.md` + `README.md` section + spec files. |
| `SPEC-05` | ETHGlobal | **Required** | Public GitHub repo with incremental Git commit history (single giant commit may be disqualified). | `/info/details`, `/rules` | Commit per milestone from Hour 1 through freeze. |
| `SPEC-06` | ETHGlobal vs Hedera | **Required** *(Conflict Reconciled)* | ETHGlobal enforces **2–4 min** (`<2m` or `>4m` auto-rejected), `>=720p`, **human voiceover** (no TTS, no speedup, no phone camera). Hedera says `<=5 min`. | `/info/details`, `/prizes/hedera` | Target **3:00–3:30** 1080p MP4 with human voiceover (satisfies both). |
| `SPEC-07` | ETHGlobal | **Required** | Select up to **3 Partner Prizes**; multiple tracks under 1 sponsor (e.g., Hedera) count as 1 slot. | `/info/details` | Select **Hedera** (1 slot; optionally +1 stretch only if core is done). |
| `SPEC-08` | ETHGlobal | **Optional** | Opting into **"Finalist and Partner Prizes"** enters Round 1 async screening (top ~20%) -> Round 2 live judging **Mon Dec 7, 12:00 pm EST / 10:30 pm IST** (4m demo + 3m Q&A). | `/events/agenticmarkets`, `/info/details` | Opt into Finalist + Partner Prizes (no downside to Partner judging). |
| `SPEC-09` | ETHGlobal | **Info** | Top 10 Finalists: Solo `250 USDC` + `$10k` AWS Credits + Hoodie + `$828` off ETHGlobal Plus. | `/prizes` | Solo tier confirmed. |
| `SPEC-10` | **Hedera** | **Required + Bonus** | **Smartest DeFi Agent ($7k: $4k/$2k/$1k):** AI agent decides & executes `>=1` DeFi action on Hedera Testnet/Mainnet; README (setup, arch, **decision logic**); `<=5m` video. **Bonuses:** live data feeds, safety guardrails, HCS audit trail, multi-agent, `x402`, `ERC-8004`/`HCS-14`. **Most Profitable ($7k):** requires **non-builder counterparty** revenue + HashScan P&L ledger. | `/prizes/hedera`, `RES-02`, `RES-15..22` | **Primary:** Smartest DeFi Agent (SaucerSwap Testnet swap + risk-notice triage + deterministic caps + HCS audit of `EXECUTE` & `REFUSE`). **Skip** Most Profitable (solo counterparty rule fail). |
| `SPEC-11` | **Uniswap Foundation** | **Required** | **Build with Uniswap ($3k General):** integrate Uniswap stack; public repo + root `FEEDBACK.md` + `hackathon-feedback` form + README line pointers. | `/prizes/uniswap-foundation` | **SKIP:** Read-only `/quote` risks cosmetic rejection; real Unichain swap adds scope risk. |
| `SPEC-12` | **ENS** | **Required** | **ENSv2 ($5k: $2k/$1.5k/$1k/$500):** Sepolia/Mainnet resolving names, non-cosmetic identity/discoverability, no hardcoded values, **working live demo URL**. | `/prizes/ens`, `RES-STR-03*` | **DEFER / STRETCH ONLY:** Strongest stretch if Hedera core + video finish >8h early. |
| `SPEC-13` | **Tachi** | **Required** | **Tachi ($1.75k: $1k/$500/$250):** Deploy `>=1` contract on **Bitcoin Signet** + working E2E flow. | `/prizes/tachi`, `RES-STR-04*` | **SKIP:** UTXO/VTXO/Cancun friction too high for solo 47h. |
| `SPEC-14` | **ParticleCS** *(NEW)* | **Required** | **Bloxchain ($1.75k: $1k/$500/$250):** Deploy `@bloxchain/contracts` + `@bloxchain/sdk` governed Account on supported testnet (e.g., Base Sepolia `84532`), 2–4m video showing **allowed + rejected** on-chain action, `FEEDBACK.md` + Google Form. | `/prizes/particlecs`, `RES-STR-05*` | **DEFER / STRETCH ONLY:** Cleanest thematic stretch (on-chain guardrails), secondary to ENSv2 if time permits. |

---

## 3. Official Resource Audit Ledger (`RES-*`)

| Row ID | Sponsor / Scope | Label & Original URL | Final URL | Checked | Access Status | Purpose & Key Findings / Prereqs | Decision & Reason |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `RES-01` | Hedera (All 3) | Hedera Discord `https://hedera.com/discord` | `https://discord.com/invite/hederahashgraph` | `2026-12-04` | `200` (Invite; chat gated) | Community support channel; Discord login required for messages. | **DEFER** (use only if blocked on Testnet). |
| `RES-02` | Hedera (All 3) | Hedera Docs `https://docs.hedera.com/` | Same | `2026-12-04` | `200` | Official docs (`llms.txt` + `.md`); mandates `@hiero-ledger/sdk` over `@hashgraph/sdk`. | **USE** (primary SDK/faucet reference). |
| `RES-03` | Hedera ($7k×2) | Scaffold HBAR `https://docs.hedera.com/solutions/tools/scaffold-hbar` | `.../scaffold-hbar.md` | `2026-12-04` | `200` | Monorepo starter; **engine `>=22.23.4 <23` FAILS local Node `v26.8.2`**. | **SKIP** (engine mismatch + Docker/MinIO bloat). |
| `RES-04` | Hedera (Continuity) | Code Snippets `https://github.com/hedera-dev/hedera-code-snippets` | Same | `2026-12-04` | `200` | 40+ SSCCE snippets (`connect-viem`, `hts-fungible-token`, `hcs-*`). | **USE (reference)** for HCS/HTS patterns. |
| `RES-05` | Hedera (Continuity) | Code Repo Docs `https://docs.hedera.com/solutions/tools/code-repo` | `.../code-repo.md` | `2026-12-04` | `200` | Clarifies `hedera-dev` repos are educational PoCs, not prod deps. | **SKIP** (informational only). |
| `RES-06` | Hedera (Continuity) | Developer Tooling `https://hedera.com/developer-tooling/` | Same | `2026-12-04` | `200` | Index of SDKs, Hashio RPC, Mirror Node, Faucet, Playground. | **SKIP** (already mapped in `RES-15..17`). |
| `RES-07` | Hedera (Continuity) | Start Building `https://hedera.com/start-building/` | Same | `2026-12-04` | `200` | Onboarding router (SDKs vs EVM). | **SKIP** (onboarding index only). |
| `RES-08` | Hedera (Profitable) | Hedera Skills `https://github.com/hedera-dev/hedera-skills` | Same | `2026-12-04` | `200` | `validate-submission` 7-criterion checklist + tinybar/SDK rules. | **USE** (`validate-submission` pre-submit check). |
| `RES-09` | Hedera (Profitable) | Hedera Agent Kit `https://github.com/hashgraph/hedera-agent-kit-js` | Same | `2026-12-04` | `200` | `HcsAuditTrailHook` (`1a011fb`) skips blocked calls; `RejectToolPolicy` (`45b9dba`) is static-only; `create-hedera-agent` requires Node `>=26.12.1` (fails `v26.8.2`). | **SKIP** runtime monorepo; **borrow** audit-hook pattern explicitly for refusals. |
| `RES-10` | Hedera (Profitable) | Blocky402 `https://blocky402.com/` | Same | `2026-12-04` | `200` | Hosted x402 v2 Testnet facilitator (`api.testnet.blocky402.com`). | **SKIP** for MVP (add only if extra time after core). |
| `RES-11` | Uniswap | Workshop VOD 1 `https://www.youtube.com/watch?v=6xfVXlNWj8M` | Same | `2026-12-04` | `200` (`695s` VOD) | `en (asr)` captions present, timedtext curl empty w/o PO token. | **SKIP** (Uniswap cut from MVP). |
| `RES-12` | Uniswap | Workshop VOD 2 `https://www.youtube.com/watch?v=QTiIJqsh2Vg` | Same | `2026-12-04` | `200` (`586s` VOD) | Updated `/prizes/uniswap-foundation` link; captions gated w/o PO token. | **SKIP** (Uniswap cut from MVP). |
| `RES-13` | ENS | Workshop VOD `https://www.youtube.com/watch?v=r5LvGGjNU3w` | Same | `2026-12-04` | `200` (`1817s` VOD) | Completed `2026-12-04T15:30Z`; `captionTracks: []`. | **DEFER** (review only if ENS stretch triggers). |
| `RES-14` | ParticleCS | Workshop `https://youtube.com/live/uUO3A9eZW9Y` | Same | `2026-12-04` | Scheduled `Dec 4 11am EST` | Bloxchain governed accounts; transcript not probed. | **DEFER** (review only if ParticleCS stretch triggers). |
| `RES-15` | Hedera Core | Hashio Testnet RPC `https://testnet.hashio.io/api` | Same | `2026-12-04` | `200` (`eth_chainId: 0x128`, block `43,929,786`) | Free EVM JSON-RPC for Chain ID `296`. | **USE** (primary EVM read/write transport). |
| `RES-16` | Hedera Core | Mirror Node `https://testnet.mirrornode.hedera.com/api/v1/` | Same | `2026-12-04` | `200` | Free REST API for token decimals, balances, tx receipts, HCS topics. | **USE** (primary balance/receipt/HCS verifier). |
| `RES-17` | Hedera Core | Portal Faucet `https://portal.hedera.com/faucet` | Same | `2026-12-04` | `403` to curl (CF WAF); browser OK | 100 Testnet HBAR, no account required; EVM addr creates hollow account until ECDSA-signed. | **USE** (browser faucet to fund dedicated test ECDSA signer). |
| `RES-18` | Hedera Core | SaucerSwap V1 `0.0.19264` (`0x...4b40`) & Docs `docs.saucerswap.finance` | Same | `2026-12-04` | **Live `eth_call` OK** | `getAmountsOut(1e8, [WHBAR, SAUCE]) = 56.445832 SAUCE` (**6 decimals**); `[WHBAR, USDC] = 2.495124 USDC` (6 decimals). | **USE** (primary DeFi execution venue). |
| `RES-19` | Hedera Core | SaucerSwap V2 `0.0.1414040` / `QuoterV2` `0.0.1390002` | Same | `2026-12-04` | **Live `eth_call` OK** | `quoteExactInputSingle(WHBAR->SAUCE, 1e8, fee=3000) = 49.184390 SAUCE`; other fee tiers revert. | **DEFER** (V1 `0.0.19264` is simpler & higher quote). |
| `RES-20` | Hedera Alt | Bonzo Testnet `LendingPool` `0xf67D...EbC2`, `DataProvider` `0x121A...b024`, `Oracle` `0x9B94...DFb0` | Same | `2026-12-04` | **BLOCKED LIVE** | `availLiq = 0` on all 6 reserves; `AaveOracle` reverts `0x24a01144`; `testnet-data.bonzo.finance/info` HTTP 500. | **SKIP** (do not build on broken Testnet lending). |
| `RES-21` | Free LLM | Google AI Studio / Groq / OpenRouter `:free` + Local `ollama` (`gemma4:12b-mlx`) | Local `/usr/local/bin/ollama` | `2026-12-04` | **Verified Available** | Free cloud tiers require no billing card; local `ollama` (`gemma4:12b-mlx`, 7.7 GB) works offline at ₹0. | **USE** (Gemini/Groq primary + local `ollama` fallback). |
| `RES-22` | Free Hosting | Vercel Hobby / Render Free + Local `cloudflared` | `/opt/homebrew/bin/cloudflared` | `2026-12-04` | **Verified Available** | Vercel Hobby (no card) for Next.js; `cloudflared tunnel` installed locally for instant HTTPS fallback. | **USE** (Vercel Hobby primary + `cloudflared` fallback). |
| `RES-STR-01..05` | Stretch Sponsors | Most Profitable (`RES-STR-01`), Uniswap (`RES-STR-02*`), ENS (`RES-STR-03*`), Tachi (`RES-STR-04*`), ParticleCS (`RES-STR-05*`) | Verified | `2026-12-04` | All ₹0 paths verified | Sepolia gas `0.00042 gwei` (`0.05 ETH` sufficient); Base Sepolia gas `0.006 gwei`; `bitcoinsignetfaucet.com` `7.43 sBTC`; Most Profitable fails non-builder counterparty rule. | **SKIP** Most Profitable, Uniswap, Tachi; **DEFER** ENS & ParticleCS to post-core stretch. |

---

## 4. Precedent & Live Product Audit Ledger (`PREC-*`)

| Row ID | Project / Tool | Placement / Role | Repo, Commit & License (`2026-12-04`) | Demonstrable vs Simulated vs Claimed | Pattern to Learn / Avoid / Remaining Gap |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `PREC-01` | **Space Lord** | 1st AI & Agents, Apex 2026 ($18.5k) | `Chris0x88/pacman` @ `9f05f29` (MIT) | Demonstrable Mainnet CLI + `simulate_mode`; Mainnet swaps/video claimed. | **Learn:** `governance.json` caps + direct router RPC. **Avoid:** deterministic-only math, no HCS refusal log. |
| `PREC-02` | **AutoVoyage** | Winner AI & Payments, ETHOnline 2026 ($2k) | `SyuraMoons/ETHOnline-AutonomousTravelAgent` @ `043a258` (MIT) | Demonstrable `checkMandate.ts` refusal + `hcsAudit.ts` HCS logging; live txs claimed. | **Learn:** deterministic refusal + `TopicMessageSubmitTransaction`. **Gap:** travel x402 only, no DeFi. |
| `PREC-03` | **Recurring Buy** | Scaffold HBAR Bounty Winner ($2k) | `retailbox-automation/recurring-buy` @ `1874386` (MIT) | Demonstrable Solidity DCA + `docs/testnet-findings.md` V2 receipts. | **Learn:** `WHBAR/SAUCE` fee `3000` & decimal notes. **Avoid:** zero AI, zero HCS. |
| `PREC-04` | **Hedron** | 2nd AI & Agents, Origins 2025 ($10k) | `rofergon/Hedron` @ `828b12c` (NOASSERTION) | Demonstrable `AutoSwapLimit` bot; Mainnet-only Bonzo API. | **Avoid:** Mainnet-only REST APIs & human wallet popups. |
| `PREC-05` | **YieldCraft AI** | 1st AI on Hedera, New Delhi 2025 | `YieldCraft-AI/{agents,contracts,frontend}` @ `9c35608` (MIT) | Demonstrable Pyth Hermes feed + `AutoSwapLimit.sol`. | **Learn:** Pyth Hermes price feed. **Gap:** no risk-notice triage or HCS refusal log. |
| `PREC-06` | **SaucerHedge** | 1st Hedera x Lit Vincent, ETHOnline 2025 | `SaucerHedge/*` @ `b4fcaa5` (MIT) | **Stubbed auth:** `vincentService.ts` returns `true` unconditionally. | **Avoid:** multi-protocol flash-loan hedging & stubbed auth. |
| `PREC-07..11` | **Pinout, Tally, Xorv, Qisma, Mystic** | Standalone x402 Bounty Winners ($1k ea) | `hitakshiA/pinout` (`e3191d0`), `Tally` (`6716e02`), `Xorv` (`dfcd010`), `Qisma` (`802000b`), `Mystic` (`49773f2`) | Demonstrable Testnet x402 + HCS (except Mystic, no HCS); Mirror Node txs `HTTP 200`. | **Learn:** Pinout's `maxPerCall` + `budget` caps & HCS checkpoints. **Gap:** all 5 are API/compute/VPN commerce, zero DeFi swaps. |
| `PREC-12..16` | **Live Tools** (`hak-saucerswap-plugin`, `hedera-agent-kit-js`, `hcs-agent-logger`, `permit0`, `tradememory-protocol`) | Ecosystem & Cross-Chain Scan | `434c0ec`, `1a011fb`/`45b9dba`, `6867d17`, `c5e8f7d`, `cb599bd` | Inspected source. | **No counterexample** combines semantic risk-notice triage + bounded SaucerSwap swap + HCS logging of both `EXECUTE` & `REFUSE`. |
| `PREC-17..19` | **Baseline Eval** | Normal (`PREC-17`), Scope Mismatch (`PREC-18`), Resolved Post-Mortem (`PREC-19`) | Evaluated `2026-12-04` | `PREC-17` tie (`PAUSE`); `PREC-18` & `PREC-19` **LLM wins** (prevents false-positive halts on out-of-scope ETH exploit & resolved yesterday's post-mortem). | **Proves AI value** over keyword/regex rules without trusting LLM with signing. |
| `PREC-20` | **User & Moment** | Solo DAO Treasury Ops Lead | Evaluated `2026-12-04` | Defined sharpest user + noisy cross-chain/local news cycle moment. | Anchors demo narrative & differentiation. |
