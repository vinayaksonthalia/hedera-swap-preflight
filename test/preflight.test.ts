import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  HEDERA_TESTNET_CHAIN_ID,
  PINNED_SWAP_PATH,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../src/preflight/constants.js';
import {
  calculateMinOut,
  convertHbarAmount,
  formatUnits,
  parseDecimalToUnits,
} from '../src/preflight/units.js';
import {
  PreflightValidationError,
  validateNetwork,
  validatePinnedRoute,
} from '../src/preflight/validation.js';

describe('Integer amount conversions', () => {
  it('converts 0.1 HBAR to 10^17 weibars tx value and 10^7 WHBAR quote units', () => {
    const result = convertHbarAmount('0.1');
    assert.equal(result.hbar, '0.1');
    assert.equal(result.weibarsTxValue, 100000000000000000n);
    assert.equal(result.tinybarsQuoteUnits, 10000000n);
  });

  it('converts 1 HBAR to 10^18 weibars and 10^8 tinybars', () => {
    const result = convertHbarAmount('1');
    assert.equal(result.weibarsTxValue, 1000000000000000000n);
    assert.equal(result.tinybarsQuoteUnits, 100000000n);
  });

  it('rejects zero, negative, non-numeric, and sub-tinybar (>8 decimals) HBAR amounts', () => {
    assert.throws(() => convertHbarAmount('0'), /greater than zero/);
    assert.throws(() => convertHbarAmount('-0.1'), /Invalid positive decimal/);
    assert.throws(() => convertHbarAmount('abc'), /Invalid positive decimal/);
    assert.throws(() => convertHbarAmount('0.000000001'), /exceeds maximum 8 decimal/);
  });

  it('parses and formats SAUCE (6 decimals) and HBAR (8 decimals) without float loss', () => {
    assert.equal(parseDecimalToUnits('5.549270', SAUCE_TOKEN.decimals), 5549270n);
    assert.equal(formatUnits(5549270n, SAUCE_TOKEN.decimals), '5.549270');
    assert.equal(formatUnits(10000000n, WHBAR_TOKEN.decimals), '0.10000000');
  });
});

describe('Minimum output calculation (calculateMinOut)', () => {
  it('computes exact integer floor for 100 bps (1%) slippage', () => {
    // 5549270 * 9900 / 10000 = 5493777.3 -> floor = 5493777
    assert.equal(calculateMinOut(5549270n, 100), 5493777n);
  });

  it('returns exact expectedOut when slippageBps is 0', () => {
    assert.equal(calculateMinOut(5549270n, 0), 5549270n);
  });

  it('rejects non-positive expectedOut or out-of-range slippageBps', () => {
    assert.throws(() => calculateMinOut(0n, 100), /positive/);
    assert.throws(() => calculateMinOut(-1n, 100), /positive/);
    assert.throws(() => calculateMinOut(1000n, -1), /\[0, 9999\]/);
    assert.throws(() => calculateMinOut(1000n, 10000), /\[0, 9999\]/);
    assert.throws(() => calculateMinOut(1000n, 12.5), /\[0, 9999\]/);
  });
});

describe('Network and route validation', () => {
  it('accepts Hedera Testnet (296) and pinned SaucerSwap V1 WHBAR -> SAUCE route', () => {
    assert.doesNotThrow(() => validateNetwork(HEDERA_TESTNET_CHAIN_ID));
    assert.doesNotThrow(() =>
      validatePinnedRoute({
        chainId: HEDERA_TESTNET_CHAIN_ID,
        routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
        path: PINNED_SWAP_PATH,
      })
    );
  });

  it('rejects wrong chainId (e.g., Hedera Mainnet 295 or Ethereum 1)', () => {
    assert.throws(
      () => validateNetwork(295),
      (err: unknown) =>
        err instanceof PreflightValidationError && err.code === 'WRONG_CHAIN_ID'
    );
    assert.throws(
      () =>
        validatePinnedRoute({
          chainId: 1,
          routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
          path: PINNED_SWAP_PATH,
        }),
      (err: unknown) =>
        err instanceof PreflightValidationError && err.code === 'WRONG_CHAIN_ID'
    );
  });

  it('rejects wrong router address', () => {
    assert.throws(
      () =>
        validatePinnedRoute({
          chainId: HEDERA_TESTNET_CHAIN_ID,
          routerAddress: '0x000000000000000000000000000000000000dead',
          path: PINNED_SWAP_PATH,
        }),
      (err: unknown) =>
        err instanceof PreflightValidationError &&
        err.code === 'WRONG_ROUTER_ADDRESS'
    );
  });

  it('rejects wrong path length, wrong input token, or wrong output token', () => {
    assert.throws(
      () =>
        validatePinnedRoute({
          chainId: HEDERA_TESTNET_CHAIN_ID,
          routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
          path: [WHBAR_TOKEN.evmAddress],
        }),
      (err: unknown) =>
        err instanceof PreflightValidationError &&
        err.code === 'INVALID_ROUTE_LENGTH'
    );

    assert.throws(
      () =>
        validatePinnedRoute({
          chainId: HEDERA_TESTNET_CHAIN_ID,
          routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
          path: [
            '0x0000000000000000000000000000000000000001',
            SAUCE_TOKEN.evmAddress,
          ],
        }),
      (err: unknown) =>
        err instanceof PreflightValidationError &&
        err.code === 'WRONG_INPUT_TOKEN'
    );

    assert.throws(
      () =>
        validatePinnedRoute({
          chainId: HEDERA_TESTNET_CHAIN_ID,
          routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
          path: [
            WHBAR_TOKEN.evmAddress,
            '0x0000000000000000000000000000000000000002',
          ],
        }),
      (err: unknown) =>
        err instanceof PreflightValidationError &&
        err.code === 'WRONG_OUTPUT_TOKEN'
    );
  });
});
