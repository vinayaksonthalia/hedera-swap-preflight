import {
  DEFAULT_DEADLINE_SECONDS,
  DEFAULT_FEE_CEILING_HBAR,
  DEFAULT_SLIPPAGE_BPS,
  FIXED_SMOKE_INPUT_HBAR,
  HEDERA_TESTNET_CHAIN_ID,
  HEDERA_TESTNET_MIRROR_URL,
  HEDERA_TESTNET_RPC_URL,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from './constants.js';
import {
  calculateMinOut,
  convertHbarAmount,
  formatUnits,
  parseDecimalToUnits,
} from './units.js';
import type {
  AccountStatus,
  QuoteResult,
  SimulationResult,
} from '../adapters/hedera.js';

export interface SmokeSwapPreview {
  mode: 'READ_ONLY_PREVIEW';
  generatedAtIso: string;
  network: {
    name: string;
    chainId: number;
    rpcUrl: string;
    mirrorUrl: string;
  };
  router: {
    name: string;
    accountId: string;
    evmAddress: string;
  };
  route: {
    inputToken: typeof WHBAR_TOKEN;
    outputToken: typeof SAUCE_TOKEN;
    path: readonly [string, string];
  };
  signer: AccountStatus;
  recipient: AccountStatus;
  input: {
    hbar: string;
    weibarsTxValue: string;
    whbarQuoteUnits: string;
  };
  quote: {
    expectedOutUnits: string;
    expectedOutFormatted: string;
    minOutUnits: string;
    minOutFormatted: string;
    slippageBps: number;
  };
  feeCeiling: {
    maxFeeHbar: string;
    maxFeeWeibars: string;
    maxFeeTinybars: string;
    estimatedGas: string | null;
    gasPriceWei: string | null;
    estimatedFeeWeibars: string | null;
    estimatedFeeHbar: string | null;
    withinCeiling: boolean | null;
  };
  expiry: {
    deadlineSeconds: number;
    deadlineUnix: string;
    expiresAtIso: string;
  };
  simulation: SimulationResult;
  missingSetup: string[];
  verificationPlan: {
    relayReceiptCheck: string;
    mirrorTransactionCheck: string;
    recipientBalanceDeltaCheck: string;
  };
}

export function buildSmokeSwapPreview(params: {
  quote: QuoteResult;
  simulation: SimulationResult;
  signer: AccountStatus;
  recipient: AccountStatus;
  nowMs?: number;
  slippageBps?: number;
  deadlineSeconds?: number;
}): SmokeSwapPreview {
  const nowMs = params.nowMs ?? Date.now();
  const slippageBps = params.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
  const deadlineSeconds = params.deadlineSeconds ?? DEFAULT_DEADLINE_SECONDS;

  const conversion = convertHbarAmount(FIXED_SMOKE_INPUT_HBAR);
  const minOutUnits = calculateMinOut(params.quote.expectedSauceOut, slippageBps);
  const feeCeilingWeibars = parseDecimalToUnits(DEFAULT_FEE_CEILING_HBAR, 18);
  const feeCeilingTinybars = parseDecimalToUnits(DEFAULT_FEE_CEILING_HBAR, 8);

  const deadlineUnix = Math.floor(nowMs / 1000) + deadlineSeconds;
  const expiresAtIso = new Date(deadlineUnix * 1000).toISOString();

  const missingSetup: string[] = [];

  if (!params.signer.configured) {
    missingSetup.push(
      'Public signer account is not configured (set HEDERA_TESTNET_ACCOUNT_EVM or HEDERA_SIGNER_ADDRESS, or pass --signer <accountId|evmAddress>; never commit private keys).'
    );
  } else if (!params.signer.accountId) {
    missingSetup.push(
      `Signer ${params.signer.queryInput ?? 'unknown'} is not yet created/funded on Hedera Testnet (${params.signer.error ?? 'accountId not found'}). Fund via Hedera Testnet faucet.`
    );
  } else if (params.signer.hbarBalanceTinybars !== null) {
    const requiredTinybars = conversion.tinybarsQuoteUnits + feeCeilingTinybars;
    if (BigInt(params.signer.hbarBalanceTinybars) < requiredTinybars) {
      missingSetup.push(
        `Signer HBAR balance (${params.signer.hbarBalanceFormatted} HBAR) is below required ${formatUnits(requiredTinybars, 8)} HBAR (0.1 HBAR input + ${DEFAULT_FEE_CEILING_HBAR} HBAR fee ceiling). Fund via Hedera Testnet faucet.`
      );
    }
  }

  if (!params.recipient.configured) {
    missingSetup.push(
      'Public recipient account is not configured (set HEDERA_TESTNET_ACCOUNT_EVM or HEDERA_RECIPIENT_ADDRESS, or pass --recipient <accountId|evmAddress>).'
    );
  } else if (!params.recipient.accountId) {
    missingSetup.push(
      `Recipient ${params.recipient.queryInput ?? 'unknown'} is not yet created/funded on Hedera Testnet (${params.recipient.error ?? 'accountId not found'}).`
    );
  } else if (params.recipient.sauceAssociated === false) {
    missingSetup.push(
      `Recipient ${params.recipient.accountId} is NOT associated with SAUCE (${SAUCE_TOKEN.accountId}). Explicitly authorized token association is required before executing a swap.`
    );
  }

  return {
    mode: 'READ_ONLY_PREVIEW',
    generatedAtIso: new Date(nowMs).toISOString(),
    network: {
      name: 'Hedera Testnet',
      chainId: HEDERA_TESTNET_CHAIN_ID,
      rpcUrl: HEDERA_TESTNET_RPC_URL,
      mirrorUrl: HEDERA_TESTNET_MIRROR_URL,
    },
    router: {
      name: SAUCERSWAP_V1_ROUTER.name,
      accountId: SAUCERSWAP_V1_ROUTER.accountId,
      evmAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
    },
    route: {
      inputToken: WHBAR_TOKEN,
      outputToken: SAUCE_TOKEN,
      path: params.quote.path,
    },
    signer: params.signer,
    recipient: params.recipient,
    input: {
      hbar: conversion.hbar,
      weibarsTxValue: conversion.weibarsTxValue.toString(),
      whbarQuoteUnits: conversion.tinybarsQuoteUnits.toString(),
    },
    quote: {
      expectedOutUnits: params.quote.expectedSauceOut.toString(),
      expectedOutFormatted: `${formatUnits(params.quote.expectedSauceOut, SAUCE_TOKEN.decimals)} SAUCE`,
      minOutUnits: minOutUnits.toString(),
      minOutFormatted: `${formatUnits(minOutUnits, SAUCE_TOKEN.decimals)} SAUCE`,
      slippageBps,
    },
    feeCeiling: {
      maxFeeHbar: `${DEFAULT_FEE_CEILING_HBAR} HBAR`,
      maxFeeWeibars: feeCeilingWeibars.toString(),
      maxFeeTinybars: feeCeilingTinybars.toString(),
      estimatedGas: params.simulation.estimatedGas,
      gasPriceWei: params.simulation.gasPriceWei,
      estimatedFeeWeibars: params.simulation.estimatedFeeWeibars,
      estimatedFeeHbar: params.simulation.estimatedFeeHbar,
      withinCeiling:
        params.simulation.estimatedFeeWeibars !== null
          ? BigInt(params.simulation.estimatedFeeWeibars) <= feeCeilingWeibars
          : null,
    },
    expiry: {
      deadlineSeconds,
      deadlineUnix: deadlineUnix.toString(),
      expiresAtIso,
    },
    simulation: params.simulation,
    missingSetup,
    verificationPlan: {
      relayReceiptCheck:
        'Persist pre-broadcast Ethereum tx hash, then query eth_getTransactionReceipt(txHash) and assert status === "0x1" (success).',
      mirrorTransactionCheck:
        `Query ${HEDERA_TESTNET_MIRROR_URL}/transactions?transaction.hash=<txHash> (or canonical tx ID) to confirm consensus timestamp and SUCCESS result.`,
      recipientBalanceDeltaCheck:
        `Record recipient SAUCE balance before swap via ${HEDERA_TESTNET_MIRROR_URL}/accounts/<recipientId>/tokens?token.id=${SAUCE_TOKEN.accountId}, then verify (afterBalance - beforeBalance) >= minOutUnits (${minOutUnits.toString()}).`,
    },
  };
}
