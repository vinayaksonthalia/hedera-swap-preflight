# Build Log — Hedera Swap Preflight (Gate 1)

## 2026-12-05 — Gate 1: Read-Only Quote, Simulation & Manual Smoke Test

### Decisions
1. **Isolated Repository & Stack**: Initialized a fresh git repository in `hedera-swap-preflight/` using TypeScript (`^5.7.3`), `viem` (`^2.23.0`), `tsx` (`^4.19.3`), and `npm` (`11.19.1`) with `package-lock.json` (`pnpm` and `yarn` are not installed locally).
2. **Read-Only Gate 1 Scope & Explicit Approval**: Gate 1 initially ran strictly in read-only mode (`READ_ONLY_PREVIEW`). After faucet funding and fee estimation, the builder explicitly approved **Option B** for **exactly one manual smoke test** (`0.1 HBAR -> SAUCE`) on Hedera Testnet from `0.0.11745810` (`0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113`) with a **2.5 test HBAR** max fee ceiling.
3. **Pinned Testnet Route & Contracts**:
   - Network: Hedera Testnet (`chainId: 296` / `0x128`)
   - Router: SaucerSwap V1 Router `0.0.19264` (`0x0000000000000000000000000000000000004b40`)
   - Input Token: WHBAR `0.0.15058` (`0x0000000000000000000000000000000000003ad2`, 8 decimals)
   - Output Token: SAUCE `0.0.1183558` (`0x0000000000000000000000000000000000120f46`, 6 decimals)
4. **Dual-Scale Unit Handling**: Native JSON-RPC `tx.value` uses 18-decimal weibars (`0.1 HBAR = 100000000000000000`), whereas SaucerSwap V1 `getAmountsOut` uses 8-decimal WHBAR base units / tinybars (`0.1 HBAR = 10000000`). Both conversions are implemented with `BigInt` integer math in `src/preflight/units.ts`.
5. **Dedicated Testnet Account & Secrets Hygiene**:
   - Generated a dedicated ECDSA keypair locally in `hedera-swap-preflight/.env` (public EVM address `0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113`).
   - Verified `.env` is ignored by git (`git check-ignore -v .env` -> `.gitignore:9:.env\t.env`).
   - Read-only `npm run preflight` reads only `HEDERA_TESTNET_ACCOUNT_EVM` and never loads or logs `HEDERA_TESTNET_PRIVATE_KEY`.
   - Funded via official Hedera Testnet Faucet (`https://portal.hedera.com/faucet`), creating canonical account `0.0.11745810` with `10.00000000 HBAR` and `max_automatic_token_associations: -1`.
6. **Manual Smoke Test Execution (`src/testnet/smokeSwap.ts`)**:
   - Implemented pre-broadcast validation, `txHash = keccak256(signedSerializedTx)` + `nonce` capture before `sendRawTransaction`, single-broadcast execution (no blind retries), and Mirror Node + Relay reconciliation.
   - Because `0.0.11745810` had `max_automatic_token_associations: -1`, the swap auto-associated SAUCE (`0.0.1183558`) without a separate `associateToken` transaction.

### Source Links
- Hedera Testnet Mirror Node API: https://testnet.mirrornode.hedera.com/api/v1
- Hedera Testnet JSON-RPC Relay (Hashio): https://testnet.hashio.io/api
- Hedera Testnet Faucet: https://portal.hedera.com/faucet
- HashScan Smoke Test Transaction: https://hashscan.io/testnet/transaction/0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121
- Hiero JSON-RPC Relay API Docs: https://github.com/hiero-ledger/hiero-json-rpc-relay/blob/main/docs/rpc-api.md
- Hedera Docs Units Reference: https://github.com/hashgraph/hedera-docs/blob/main/skill.md
- SaucerSwap Documentation: https://docs.saucerswap.finance

### Failures & Fixes
1. **Node 26 TLS Certificate Verification Failure**:
   - *Failure*: `fetch()` calls from Node.js `v26.8.2` to `testnet.hashio.io` and `testnet.mirrornode.hedera.com` failed with `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`.
   - *Fix*: Configured `NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem` in the `npm run preflight` script (`package.json`).
2. **Router `WETH()` Getter Revert**:
   - *Observation*: Calling `WETH()` (`0xad5c4648`) on SaucerSwap V1 Router `0.0.19264` reverts with `CONTRACT_REVERT_EXECUTED` because the router uses WHBAR rather than WETH.
   - *Fix*: Pinned `WHBAR_TOKEN` (`0.0.15058`) directly in `src/preflight/constants.ts` and verified the active pair (`0xfe7cc3ceb7b1128bfc3889184e2d5561bf74bfb3`) via `factory()` (`0.0.9959`).
3. **Pre-Funding Simulation Relay 400**:
   - *Failure*: Before faucet funding, `simulateContract` returned HTTP 400 because `0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113` did not exist on-chain yet.
   - *Fix*: After user faucet funding (`0.0.11745810`, `10.00000000 HBAR`), `simulateContract` succeeded (`succeeded: true`).
4. **Default Fee Ceiling Exceeded**:
   - *Observation*: Estimated gas fee (`~1.83–1.85 HBAR` at `~906k` gas) exceeded the initial `0.5 HBAR` ceiling (`withinCeiling: false`).
   - *Fix*: Builder explicitly approved Option B with a `2.5 HBAR` max fee ceiling (`--fee-ceiling-hbar 2.5`); actual fee used was `1.644893020000000000 HBAR`.

### Commands & Results
- `npm run typecheck` (`tsc --noEmit`): Exited `0`, 0 TypeScript errors.
- `npm test` (`tsx --test test/*.test.ts`): Exited `0`, `11/11` tests passed across `3` suites.
- `npm run preflight` (`NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem tsx src/cli/index.ts`): Exited `0`, `READ_ONLY_PREVIEW` verified.
- `npm run preflight -- --execute-smoke-swap --confirm-smoke-swap --fee-ceiling-hbar 2.5` (**manual smoke test**): Exited `0`:
  - `txHash`: `0x41efe2a62125c2a2ea6ce25d73eef3c11c1dbab8e6ce9462b25326b12dc60121` (`nonce: 0`)
  - Relay receipt: `status: "success"`, `blockNumber: 43963323`, `gasUsed: 847883`, `actualFeeHbar: 1.644893020000000000 HBAR`
  - Mirror Node: `contractResultStatus: "SUCCESS"`, `transactionId: "0.0.7314364-1796475836-928296004"`
  - Balances: HBAR `10.00000000 -> 8.25510698`; SAUCE `0.000000 (associated: false) -> 5.576996 (associated: true)`, `meetsMinOut: true`.

### Open Questions / Next Steps
- Gate 1 preflight and manual smoke test are complete. Proceed to Gate 2 planning/implementation when ready.

### AI Assistance Attribution
- Built and documented with Antigravity multi-agent assistance:
  - `researcher`: Verified local toolchain, TLS behavior, Mirror Node / JSON-RPC chain data, ABI signatures, unit math, faucet URLs, and HTS association precompile.
  - `cli-builder`: Scaffolded `hedera-swap-preflight/`, implemented `src/preflight/*`, `src/adapters/hedera.ts`, `src/cli/index.ts`, `src/testnet/smokeSwap.ts`, and `test/preflight.test.ts`.
  - `docs-scribe`: Authored and updated `docs/build-log.md` and `docs/gate-1-evidence.md`.
  - `verifier`: Independently verified code, tests, CLI output, smoke-swap receipt, and documentation accuracy.
