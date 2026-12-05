# Gate 1 Verification Evidence — Hedera Swap Preflight

**Status**: `GATE_1_COMPLETE` (Read-Only Preflight + Approved Manual Smoke Test Verified)  
**Date**: 2026-12-05

---

## 1. Verified Network, Route, Addresses, Decimals & Units

| Parameter | Verified Value | Source / Verification |
| --- | --- | --- |
| **Network** | Hedera Testnet | `eth_chainId` -> `296` (`0x128`) via `https://testnet.hashio.io/api` |
| **SaucerSwap V1 Router** | `0.0.19264` / `0x0000000000000000000000000000000000004b40` | Mirror Node `/contracts/0.0.19264` (`deleted: false`, bytecode length `42268`); `factory()` -> `0.0.9959` (`0x00000000000000000000000000000000000026e7`) |
| **Input Token (WHBAR)** | `0.0.15058` / `0x0000000000000000000000000000000000003ad2` | Mirror Node `/tokens/0.0.15058` (`FUNGIBLE_COMMON`, `decimals: 8`, `deleted: false`); `factory.getPair(WHBAR, SAUCE)` -> `0xfe7cc3ceb7b1128bfc3889184e2d5561bf74bfb3` |
| **Output Token (SAUCE)** | `0.0.1183558` / `0x0000000000000000000000000000000000120f46` | Mirror Node `/tokens/0.0.1183558` (`FUNGIBLE_COMMON`, `decimals: 6`, `deleted: false`) |
| **Native `tx.value` (0.1 HBAR)** | `100000000000000000` weibars (`10^17`, 18 decimals) | `src/preflight/units.ts` |
| **Quote `amountIn` (0.1 HBAR)** | `10000000` WHBAR base units (`10^7`, 8 decimals / tinybars) | `src/preflight/units.ts` |
| **SAUCE Base Units** | `1 SAUCE = 1000000` base units (`10^6`, 6 decimals) | Mirror Node `/tokens/0.0.1183558` |

---

## 2. Configured Testnet Account (Public Identity Only)

- **Canonical Account ID**: `0.0.11745810`
- **Public EVM Address (Signer = Recipient)**: `0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113`
- **`max_automatic_token_associations`**: `-1` (unlimited auto-associations on the account)

---

## 3. Manual Smoke Test — Pre-Broadcast Quote, Simulation & Approval

**Label**: **Manual Smoke Test** (explicitly approved by the builder under **Option B** for **exactly one** `0.1 HBAR -> SAUCE` swap on Hedera Testnet with a **2.5 test HBAR** max fee ceiling).

- **Command**: `npm run preflight -- --execute-smoke-swap --confirm-smoke-swap --fee-ceiling-hbar 2.5`
- **Pre-Broadcast Identity**:
  - `txHash`: `0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121`
  - `nonce`: `0`
- **Pre-Broadcast Quote & Slippage**:
  - Input: `0.1 HBAR` (`100000000000000000` weibars tx value / `10000000` WHBAR quote units)
  - Expected Output (`getAmountsOut`): `5.549111 SAUCE` (`5549111` base units)
  - Minimum Output (`100 bps` / 1% slippage): `5.493619 SAUCE` (`5493619` base units)
- **Pre-Broadcast Simulation & Fee Check**:
  - `simulateContract`: `attempted: true`, `supported: true`, `succeeded: true`
  - Estimated Fee: `1.850022960000000000 HBAR` (`gas: 906874`, `gasPrice: 2040000000000 wei`) <= `2.5 HBAR` approved ceiling

---

## 4. Manual Smoke Test — On-Chain Receipt & Balance Delta

- **HashScan**: https://hashscan.io/testnet/transaction/0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121
- **Relay Receipt**:
  - `status`: `"success"`
  - `blockNumber`: `43963323`
  - `gasUsed`: `847883`
  - `effectiveGasPriceWei`: `1940000000000`
  - `actualFeeHbar`: `1.644893020000000000 HBAR`
- **Mirror Node Record**:
  - `contractResultStatus`: `"SUCCESS"`
  - `transactionId`: `"0.0.7314364-1796475836-928296004"`
  - `consensusTimestamp`: `"1796475844.559243104"`
- **Before -> After Balances (`0.0.11745810`)**:
  - **HBAR**: `10.00000000 HBAR` (`1000000000` tinybars) -> `8.25510698 HBAR` (`825510698` tinybars; delta `-1.74489302 HBAR` = `0.1` swap + `1.64489302` fee)
  - **SAUCE (`0.0.1183558`)**: associated `false` (`0.000000 SAUCE`) -> associated `true` (`5.576996 SAUCE`, `5576996` base units; delta `+5.576996 SAUCE`, `meetsMinOut: true` vs `5.493619 SAUCE`)

---

## 5. Unit Test & Typecheck Results

- **`npm run typecheck`** (`tsc --noEmit`): Exited `0` (0 errors).
- **`npm test`** (`tsx --test test/*.test.ts`): Exited `0` — **11/11 passed**, 0 failed, 0 skipped across 3 suites:
  - `Integer amount conversions` (4/4 passed): `0.1 HBAR` -> `10^17` weibars & `10^7` WHBAR units, `1 HBAR` -> `10^18` weibars & `10^8` tinybars, invalid/sub-tinybar rejection, SAUCE/HBAR integer formatting.
  - `Minimum output calculation (calculateMinOut)` (3/3 passed): 100 bps floor, 0 bps exact output, invalid input/bps rejection.
  - `Network and route validation` (4/4 passed): accepts chainId `296` + pinned route; rejects wrong `chainId` (`295`, `1`), wrong router address, and wrong path length / input / output tokens.
