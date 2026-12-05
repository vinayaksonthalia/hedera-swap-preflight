import fs from 'node:fs';
import path from 'node:path';
import {
  createHederaTestnetClient,
  fetchMirrorAccountStatus,
  fetchVerifiedQuote,
  simulateSwapReadOnly,
} from '../adapters/hedera.js';
import {
  DEFAULT_DEADLINE_SECONDS,
  DEFAULT_SLIPPAGE_BPS,
  FIXED_SMOKE_INPUT_HBAR,
} from '../preflight/constants.js';
import { buildSmokeSwapPreview, type SmokeSwapPreview } from '../preflight/preview.js';
import { calculateMinOut, convertHbarAmount } from '../preflight/units.js';

const ALLOWED_PUBLIC_ENV_KEYS = new Set([
  'HEDERA_TESTNET_ACCOUNT_EVM',
  'HEDERA_SIGNER_ADDRESS',
  'HEDERA_RECIPIENT_ADDRESS',
]);

/**
 * Safely read ONLY public address variables from a local .env file.
 * Private keys (e.g. HEDERA_TESTNET_PRIVATE_KEY) are never read or stored in read-only mode.
 */
function readPublicEnvFromDotEnv(dotEnvPath = path.resolve(process.cwd(), '.env')): Record<string, string> {
  const result: Record<string, string> = {};
  if (!fs.existsSync(dotEnvPath)) {
    return result;
  }
  const content = fs.readFileSync(dotEnvPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!ALLOWED_PUBLIC_ENV_KEYS.has(key)) continue;
    const value = line.slice(eqIndex + 1).trim().replace(/^['"]|['"]$/g, '');
    if (value) {
      result[key] = value;
    }
  }
  return result;
}

interface CliArgs {
  json: boolean;
  signer?: string;
  recipient?: string;
  slippageBps: number;
  executeSmokeSwap: boolean;
  confirmSmokeSwap: boolean;
  feeCeilingHbar?: string;
}

function parseArgs(argv: string[]): CliArgs {
  const publicDotEnv = readPublicEnvFromDotEnv();
  const defaultSigner =
    process.env.HEDERA_SIGNER_ADDRESS ??
    process.env.HEDERA_TESTNET_ACCOUNT_EVM ??
    publicDotEnv.HEDERA_SIGNER_ADDRESS ??
    publicDotEnv.HEDERA_TESTNET_ACCOUNT_EVM;
  const defaultRecipient =
    process.env.HEDERA_RECIPIENT_ADDRESS ??
    publicDotEnv.HEDERA_RECIPIENT_ADDRESS ??
    defaultSigner;

  const args: CliArgs = {
    json: false,
    signer: defaultSigner,
    recipient: defaultRecipient,
    slippageBps: DEFAULT_SLIPPAGE_BPS,
    executeSmokeSwap: false,
    confirmSmokeSwap: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      args.json = true;
    } else if (arg === '--signer' && argv[i + 1]) {
      args.signer = argv[++i];
    } else if (arg === '--recipient' && argv[i + 1]) {
      args.recipient = argv[++i];
    } else if (arg === '--slippage-bps' && argv[i + 1]) {
      args.slippageBps = Number(argv[++i]);
    } else if (arg === '--execute-smoke-swap') {
      args.executeSmokeSwap = true;
    } else if (arg === '--confirm-smoke-swap') {
      args.confirmSmokeSwap = true;
    } else if (arg === '--fee-ceiling-hbar' && argv[i + 1]) {
      args.feeCeilingHbar = argv[++i];
    }
  }

  return args;
}

function formatHumanPreview(preview: SmokeSwapPreview): string {
  const lines: string[] = [
    '=== Hedera Swap Preflight (Gate 1 Read-Only Preview) ===',
    `Mode:          ${preview.mode} (NO chain writes executed)`,
    `Timestamp:     ${preview.generatedAtIso}`,
    '',
    '[Network & Route]',
    `Network:       ${preview.network.name} (chainId ${preview.network.chainId})`,
    `RPC Relay:     ${preview.network.rpcUrl}`,
    `Mirror Node:   ${preview.network.mirrorUrl}`,
    `Router:        ${preview.router.name} (${preview.router.accountId} / ${preview.router.evmAddress})`,
    `Path:          ${preview.route.inputToken.symbol} (${preview.route.inputToken.accountId}) -> ${preview.route.outputToken.symbol} (${preview.route.outputToken.accountId})`,
    '',
    '[Signer & Recipient (Public Identity Only)]',
    `Signer:        ${
      preview.signer.configured
        ? `${preview.signer.accountId ?? 'unknown'} (${preview.signer.evmAddress ?? 'no evm'}) | HBAR: ${preview.signer.hbarBalanceFormatted ?? 'unknown'}`
        : 'NOT CONFIGURED'
    }`,
    `Recipient:     ${
      preview.recipient.configured
        ? `${preview.recipient.accountId ?? 'unknown'} (${preview.recipient.evmAddress ?? 'no evm'}) | SAUCE associated: ${String(preview.recipient.sauceAssociated)} | SAUCE balance: ${preview.recipient.sauceBalanceFormatted ?? 'unknown'}`
        : 'NOT CONFIGURED'
    }`,
    '',
    '[Input, Quote & Slippage]',
    `Input Amount:  ${preview.input.hbar} HBAR`,
    `Tx Value:      ${preview.input.weibarsTxValue} weibars (18 decimals)`,
    `Quote Units:   ${preview.input.whbarQuoteUnits} WHBAR base units (8 decimals)`,
    `Expected Out:  ${preview.quote.expectedOutFormatted} (${preview.quote.expectedOutUnits} base units, 6 decimals)`,
    `Min Output:    ${preview.quote.minOutFormatted} (${preview.quote.minOutUnits} base units @ ${preview.quote.slippageBps} bps slippage)`,
    `Fee Ceiling:   ${preview.feeCeiling.maxFeeHbar} (${preview.feeCeiling.maxFeeWeibars} weibars)`,
    `Estimated Fee: ${
      preview.feeCeiling.estimatedFeeHbar !== null
        ? `${preview.feeCeiling.estimatedFeeHbar} HBAR (gas: ${preview.feeCeiling.estimatedGas}, gasPrice: ${preview.feeCeiling.gasPriceWei} wei) | withinCeiling: ${String(preview.feeCeiling.withinCeiling)}`
        : 'unavailable'
    }`,
    `Expiry:        ${preview.expiry.deadlineSeconds}s (${preview.expiry.expiresAtIso}, unix ${preview.expiry.deadlineUnix})`,
    '',
    '[Read-Only Simulation]',
    `Attempted:     ${preview.simulation.attempted}`,
    `Supported:     ${preview.simulation.supported}`,
    `Succeeded:     ${preview.simulation.succeeded}`,
    `Reason:        ${preview.simulation.reason}`,
    '',
    '[Missing Setup / Prerequisites]',
    ...(preview.missingSetup.length > 0
      ? preview.missingSetup.map((item, idx) => `  ${idx + 1}. ${item}`)
      : ['  None — all public prerequisites satisfied.']),
    '',
    '[Post-Approval Verification Plan]',
    `  1. Relay Receipt:  ${preview.verificationPlan.relayReceiptCheck}`,
    `  2. Mirror Tx:      ${preview.verificationPlan.mirrorTransactionCheck}`,
    `  3. Balance Delta:  ${preview.verificationPlan.recipientBalanceDeltaCheck}`,
  ];

  return lines.join('\n');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  if (args.executeSmokeSwap) {
    if (!args.confirmSmokeSwap) {
      throw new Error(
        'Refusing to execute smoke swap without explicit --confirm-smoke-swap flag.'
      );
    }
    if (!args.feeCeilingHbar) {
      throw new Error(
        'Refusing to execute smoke swap without explicit --fee-ceiling-hbar <amount>.'
      );
    }
    const { executeApprovedSmokeSwap } = await import('../testnet/smokeSwap.js');
    const result = await executeApprovedSmokeSwap({
      feeCeilingHbar: args.feeCeilingHbar,
      slippageBps: args.slippageBps,
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const conversion = convertHbarAmount(FIXED_SMOKE_INPUT_HBAR);
  const client = createHederaTestnetClient();

  const [quote, signerStatus, recipientStatus] = await Promise.all([
    fetchVerifiedQuote(client, conversion.tinybarsQuoteUnits),
    fetchMirrorAccountStatus(args.signer),
    fetchMirrorAccountStatus(args.recipient ?? args.signer),
  ]);

  const nowMs = Date.now();
  const minOut = calculateMinOut(quote.expectedSauceOut, args.slippageBps);
  const deadlineUnix = BigInt(Math.floor(nowMs / 1000) + DEFAULT_DEADLINE_SECONDS);

  const simulation = await simulateSwapReadOnly(client, {
    account: signerStatus.evmAddress,
    recipient: recipientStatus.evmAddress,
    weibarsTxValue: conversion.weibarsTxValue,
    minOut,
    deadlineUnix,
  });

  const preview = buildSmokeSwapPreview({
    quote,
    simulation,
    signer: signerStatus,
    recipient: recipientStatus,
    nowMs,
    slippageBps: args.slippageBps,
    deadlineSeconds: DEFAULT_DEADLINE_SECONDS,
  });

  if (args.json) {
    console.log(JSON.stringify(preview, null, 2));
  } else {
    console.log(formatHumanPreview(preview));
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Preflight failed: ${message}`);
  if (message.includes('UNABLE_TO_GET_ISSUER_CERT_LOCALLY')) {
    console.error(
      'Hint: On macOS with Node 26, set NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem'
    );
  }
  process.exitCode = 1;
});
