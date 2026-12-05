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

interface CliArgs {
  json: boolean;
  signer?: string;
  recipient?: string;
  slippageBps: number;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    json: false,
    signer: process.env.HEDERA_SIGNER_ADDRESS,
    recipient: process.env.HEDERA_RECIPIENT_ADDRESS,
    slippageBps: DEFAULT_SLIPPAGE_BPS,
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
