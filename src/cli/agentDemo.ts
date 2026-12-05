import {
  createHederaTestnetClient,
  fetchMirrorAccountStatus,
  fetchVerifiedQuote,
  simulateSwapReadOnly,
} from '../adapters/hedera.js';
import {
  evaluateWithModelAdapter,
  OllamaModelTransport,
} from '../adapters/model.js';
import {
  DEFAULT_DEADLINE_SECONDS,
  DEFAULT_SLIPPAGE_BPS,
  FIXED_SMOKE_INPUT_HBAR,
  HEDERA_TESTNET_CHAIN_ID,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../preflight/constants.js';
import { evaluateAdvisoryState } from '../preflight/evaluator.js';
import {
  calculateMinOut,
  convertHbarAmount,
  formatUnits,
  parseDecimalToUnits,
} from '../preflight/units.js';
import {
  buildDemoReplaySteps,
  DEMO_PROVENANCE_DISCLAIMER,
  DEMO_PROVENANCE_LABEL,
  DEMO_RECIPIENT_ACCOUNT_ID,
  DEMO_RECIPIENT_EVM,
  DEMO_REPLAY_DB_PATH,
} from '../../test/fixtures/demo-replay.js';

interface AgentDemoArgs {
  dryRun: boolean;
  execute: boolean;
  confirmAgentDemo: boolean;
  feeCeilingHbar: string;
  slippageBps: number;
  json: boolean;
}

function parseArgs(argv: string[]): AgentDemoArgs {
  const args: AgentDemoArgs = {
    dryRun: true,
    execute: false,
    confirmAgentDemo: false,
    feeCeilingHbar: '2.5',
    slippageBps: DEFAULT_SLIPPAGE_BPS,
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      args.dryRun = true;
      args.execute = false;
    } else if (arg === '--execute') {
      args.execute = true;
      args.dryRun = false;
    } else if (arg === '--confirm-agent-demo') {
      args.confirmAgentDemo = true;
    } else if (arg === '--fee-ceiling-hbar' && argv[i + 1]) {
      args.feeCeilingHbar = argv[++i];
    } else if (arg === '--slippage-bps' && argv[i + 1]) {
      args.slippageBps = Number(argv[++i]);
    } else if (arg === '--json') {
      args.json = true;
    }
  }

  return args;
}

async function runDryRun(args: AgentDemoArgs): Promise<void> {
  const nowMs = Date.now();
  const occurrenceKey = `agent-demo-hbar-sauce-${Math.floor(nowMs / 1000)}`;
  const [step1, step2] = buildDemoReplaySteps({
    occurrenceKey,
    nowMs,
    deadlineSeconds: DEFAULT_DEADLINE_SECONDS,
  });

  const modelName = process.env.OLLAMA_MODEL ?? 'gemma4:12b-mlx';
  const transport = new OllamaModelTransport({ model: modelName });

  // Step 1: Partial / V2-only clearance -> HOLD
  const step1Policy = evaluateAdvisoryState(step1.evaluationInput);
  const step1Model = await evaluateWithModelAdapter(
    {
      route: step1.evaluationInput.route,
      notices: step1.evaluationInput.notices,
    },
    transport,
    { timeoutMs: 90_000 }
  );

  // Step 2: Explicit matching V1 clearance -> ELIGIBLE_UNDER_POLICY + EXECUTE
  const step2Policy = evaluateAdvisoryState(step2.evaluationInput);
  const step2Model = await evaluateWithModelAdapter(
    {
      route: step2.evaluationInput.route,
      notices: step2.evaluationInput.notices,
    },
    transport,
    { timeoutMs: 90_000 }
  );

  // Live read-only Testnet quote, account status, simulation, and gas/fee estimate
  const conversion = convertHbarAmount(FIXED_SMOKE_INPUT_HBAR);
  const client = createHederaTestnetClient();
  const [quote, accountStatus] = await Promise.all([
    fetchVerifiedQuote(client, conversion.tinybarsQuoteUnits),
    fetchMirrorAccountStatus(DEMO_RECIPIENT_ACCOUNT_ID),
  ]);

  const minOut = calculateMinOut(quote.expectedSauceOut, args.slippageBps);
  const deadlineUnix = BigInt(
    Math.floor(nowMs / 1000) + DEFAULT_DEADLINE_SECONDS
  );
  const simulation = await simulateSwapReadOnly(client, {
    account: accountStatus.evmAddress ?? DEMO_RECIPIENT_EVM,
    recipient: accountStatus.evmAddress ?? DEMO_RECIPIENT_EVM,
    weibarsTxValue: conversion.weibarsTxValue,
    minOut,
    deadlineUnix,
  });

  const feeCeilingWeibars = parseDecimalToUnits(args.feeCeilingHbar, 18);
  const estimatedFeeWithinCeiling =
    simulation.estimatedFeeWeibars !== null
      ? BigInt(simulation.estimatedFeeWeibars) <= feeCeilingWeibars
      : false;

  const readyForApproval =
    step1Policy.privateOutcome === 'HOLD' &&
    step1Model.recommendation === 'HOLD' &&
    step2Policy.privateOutcome === 'ELIGIBLE_UNDER_POLICY' &&
    step2Model.valid &&
    step2Model.recommendation === 'EXECUTE' &&
    simulation.succeeded &&
    estimatedFeeWithinCeiling;

  const output = {
    mode: 'AGENT_DEMO_DRY_RUN',
    status: readyForApproval ? 'READY_FOR_APPROVAL' : 'BLOCKED',
    provenanceLabel: DEMO_PROVENANCE_LABEL,
    provenanceDisclaimer: DEMO_PROVENANCE_DISCLAIMER,
    sqliteDbPath: DEMO_REPLAY_DB_PATH,
    model: modelName,
    signingCalls: 0,
    broadcastCalls: 0,
    step1: {
      label: step1.label,
      policyOutcome: step1Policy.privateOutcome,
      policyReasons: step1Policy.reasonCodes,
      modelRecommendation: step1Model.recommendation,
      modelValid: step1Model.valid,
      modelCitations: step1Model.parsed?.supportingText ?? [],
      modelLatencyMs: step1Model.latencyMs,
      signingCalls: 0,
    },
    step2: {
      label: step2.label,
      policyOutcome: step2Policy.privateOutcome,
      policyReasons: step2Policy.reasonCodes,
      modelRecommendation: step2Model.recommendation,
      modelValid: step2Model.valid,
      modelIncidentStatus: step2Model.parsed?.incidentStatus ?? null,
      modelClearedScope: step2Model.parsed?.clearedScope ?? null,
      modelCitations: step2Model.parsed?.supportingText ?? [],
      modelLatencyMs: step2Model.latencyMs,
    },
    liveSwapPreview: {
      network: `Hedera Testnet (chainId ${HEDERA_TESTNET_CHAIN_ID})`,
      router: `${SAUCERSWAP_V1_ROUTER.accountId} (${SAUCERSWAP_V1_ROUTER.evmAddress})`,
      pair: `${WHBAR_TOKEN.symbol} (${WHBAR_TOKEN.accountId}) -> ${SAUCE_TOKEN.symbol} (${SAUCE_TOKEN.accountId})`,
      account: `${accountStatus.accountId ?? DEMO_RECIPIENT_ACCOUNT_ID} (${accountStatus.evmAddress ?? DEMO_RECIPIENT_EVM})`,
      hbarBalance: `${accountStatus.hbarBalanceFormatted ?? 'unknown'} HBAR`,
      sauceAssociated: accountStatus.sauceAssociated,
      sauceBalance: `${accountStatus.sauceBalanceFormatted ?? 'unknown'} SAUCE`,
      inputHbar: conversion.hbar,
      weibarsTxValue: conversion.weibarsTxValue.toString(),
      whbarQuoteUnits: conversion.tinybarsQuoteUnits.toString(),
      expectedOut: `${formatUnits(quote.expectedSauceOut, SAUCE_TOKEN.decimals)} SAUCE (${quote.expectedSauceOut.toString()} units)`,
      minOut: `${formatUnits(minOut, SAUCE_TOKEN.decimals)} SAUCE (${minOut.toString()} units @ ${args.slippageBps} bps)`,
      simulationSucceeded: simulation.succeeded,
      estimatedGas: simulation.estimatedGas,
      gasPriceWei: simulation.gasPriceWei,
      estimatedFeeHbar:
        simulation.estimatedFeeHbar !== null
          ? `${simulation.estimatedFeeHbar} HBAR`
          : null,
      feeCeilingHbar: `${args.feeCeilingHbar} HBAR`,
      withinCeiling: estimatedFeeWithinCeiling,
      expiryIso: new Date(Number(deadlineUnix) * 1000).toISOString(),
      deadlineUnix: deadlineUnix.toString(),
    },
  };

  if (args.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(JSON.stringify(output, null, 2));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.execute) {
    if (!args.confirmAgentDemo) {
      throw new Error(
        'Refusing --execute without explicit --confirm-agent-demo flag.'
      );
    }
    throw new Error(
      'Live agent-demo execution is not armed in Gate 4 Prep; awaiting explicit builder approval.'
    );
  }

  await runDryRun(args);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
