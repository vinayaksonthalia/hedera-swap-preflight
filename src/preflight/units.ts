const WEIBAR_DECIMALS = 18;
const TINYBAR_DECIMALS = 8;
const WEIBARS_PER_TINYBAR = 10_000_000_000n; // 10^(18 - 8)
const BPS_DENOMINATOR = 10_000n;

export interface HbarConversion {
  hbar: string;
  weibarsTxValue: bigint;
  tinybarsQuoteUnits: bigint;
}

/**
 * Parse a decimal string into exact integer base units without floating-point arithmetic.
 */
export function parseDecimalToUnits(value: string, decimals: number): bigint {
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid positive decimal amount: "${value}"`);
  }

  const [wholePart, fracPart = ''] = trimmed.split('.');
  if (fracPart.length > decimals) {
    throw new Error(
      `Amount "${value}" exceeds maximum ${decimals} decimal places`
    );
  }

  const paddedFrac = fracPart.padEnd(decimals, '0');
  return BigInt(`${wholePart}${paddedFrac}`);
}

/**
 * Format an integer base unit amount into a fixed-point decimal string.
 */
export function formatUnits(amount: bigint, decimals: number): string {
  if (amount < 0n) {
    throw new Error(`Amount must be non-negative, received ${amount}`);
  }
  const str = amount.toString().padStart(decimals + 1, '0');
  const whole = str.slice(0, str.length - decimals);
  const frac = str.slice(str.length - decimals);
  return decimals === 0 ? whole : `${whole}.${frac}`;
}

/**
 * Convert an HBAR amount into both Hedera JSON-RPC native tx value (weibars, 18 decimals)
 * and SaucerSwap WHBAR quote units (tinybars, 8 decimals).
 * Rejects amounts finer than 1 tinybar (8 decimals) because WHBAR cannot represent sub-tinybar units.
 */
export function convertHbarAmount(hbarAmount: string): HbarConversion {
  const tinybarsQuoteUnits = parseDecimalToUnits(hbarAmount, TINYBAR_DECIMALS);
  if (tinybarsQuoteUnits <= 0n) {
    throw new Error(`HBAR amount must be greater than zero, received "${hbarAmount}"`);
  }

  const weibarsTxValue = parseDecimalToUnits(hbarAmount, WEIBAR_DECIMALS);
  if (weibarsTxValue !== tinybarsQuoteUnits * WEIBARS_PER_TINYBAR) {
    throw new Error('Internal unit conversion mismatch between weibars and tinybars');
  }

  return {
    hbar: hbarAmount.trim(),
    weibarsTxValue,
    tinybarsQuoteUnits,
  };
}

/**
 * Compute minimum acceptable output using integer floor arithmetic:
 * minOut = floor(expectedOut * (10000 - slippageBps) / 10000)
 */
export function calculateMinOut(expectedOut: bigint, slippageBps: number): bigint {
  if (expectedOut <= 0n) {
    throw new Error(`expectedOut must be positive, received ${expectedOut}`);
  }
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) {
    throw new Error(
      `slippageBps must be an integer in [0, 9999], received ${slippageBps}`
    );
  }

  return (expectedOut * (BPS_DENOMINATOR - BigInt(slippageBps))) / BPS_DENOMINATOR;
}
