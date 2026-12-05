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
  DEMO_PINNED_ROUTE,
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

async function runExecuteMode(args: AgentDemoArgs): Promise<void> {
  const { OccurrenceStore } = await import('../testnet/occurrenceStore.js');
  const { OccurrenceRunner } = await import('../testnet/runner.js');
  const { LiveHederaSwapSigner, LiveHederaSwapSubmitter } = await import(
    '../testnet/liveAdapter.js'
  );

  const nowMs = Date.now();
  const occurrenceKey = `agent-demo-hbar-sauce-${Math.floor(nowMs / 1000)}`;
  const dueWindow = new Date(nowMs).toISOString().slice(0, 16);
  const expiryMs = nowMs + DEFAULT_DEADLINE_SECONDS * 1000;
  const mandateId = 'agent-demo-mandate-v1';

  const [step1, step2] = buildDemoReplaySteps({
    occurrenceKey,
    nowMs,
    deadlineSeconds: DEFAULT_DEADLINE_SECONDS,
  });

  const modelName = process.env.OLLAMA_MODEL ?? 'gemma4:12b-mlx';
  const transport = new OllamaModelTransport({ model: modelName });

  const conversion = convertHbarAmount(FIXED_SMOKE_INPUT_HBAR);
  const client = createHederaTestnetClient();

  // 1. Record before-swap HBAR & SAUCE balances from Mirror Node
  const beforeStatus = await fetchMirrorAccountStatus(DEMO_RECIPIENT_ACCOUNT_ID);
  if (!beforeStatus.accountId || !beforeStatus.evmAddress) {
    throw new Error(
      `Account ${DEMO_RECIPIENT_ACCOUNT_ID} not found on Mirror Node`
    );
  }
  const beforeSauceUnits = BigInt(beforeStatus.sauceBalanceUnits ?? '0');

  const store = new OccurrenceStore(DEMO_REPLAY_DB_PATH);
  store.upsertMandate(mandateId, conversion.weibarsTxValue.toString(), nowMs);

  let totalSignCalls = 0;
  let totalBroadcastCalls = 0;

  // 2. Step 1 (Partial V2-only clearance -> HOLD, 0 sign calls)
  const step1Model = await evaluateWithModelAdapter(
    {
      route: step1.evaluationInput.route,
      notices: step1.evaluationInput.notices,
    },
    transport,
    { timeoutMs: 90_000 }
  );

  const feeCeilingWeibars = parseDecimalToUnits(args.feeCeilingHbar, 18);
  const noopSigner = {
    async signSwap() {
      totalSignCalls++;
      throw new Error('Step 1 must never call signSwap');
    },
  };
  const noopSubmitter = {
    async broadcast() {
      totalBroadcastCalls++;
      throw new Error('Step 1 must never call broadcast');
    },
    async reconcile() {
      return { status: 'UNKNOWN' as const };
    },
  };

  const step1Runner = new OccurrenceRunner(store, noopSigner, noopSubmitter);
  const step1Result = await step1Runner.executeWithModelGate({
    occurrenceKey: `${occurrenceKey}-step1-hold`,
    dueWindow,
    expiryMs,
    policyRevision: 'gate4-v1',
    evidenceRevision: '2',
    expectedEvidenceRevision: '2',
    evaluationInput: step1.evaluationInput,
    modelDecision: {
      recommendation: step1Model.recommendation,
      relevantNoticeIds: step1Model.parsed?.relevantNoticeIds,
      supportingText: step1Model.parsed?.supportingText,
      reason: step1Model.validationError ?? undefined,
    },
    quote: { quoteTimestampMs: nowMs, maxQuoteAgeMs: 60_000 },
    route: DEMO_PINNED_ROUTE,
    budget: {
      mandateId,
      amountWeibars: conversion.weibarsTxValue.toString(),
      minOutUnits: '1',
    },
    nowMs,
  });

  // 3. Step 2 (Explicit matching V1 clearance -> fresh quote + simulateContract + sign & broadcast once)
  const step2Model = await evaluateWithModelAdapter(
    {
      route: step2.evaluationInput.route,
      notices: step2.evaluationInput.notices,
    },
    transport,
    { timeoutMs: 90_000 }
  );

  const quoteTimestampMs = Date.now();
  const quote = await fetchVerifiedQuote(client, conversion.tinybarsQuoteUnits);
  const minOut = calculateMinOut(quote.expectedSauceOut, args.slippageBps);
  const deadlineUnix = BigInt(Math.floor(expiryMs / 1000));

  const simulation = await simulateSwapReadOnly(client, {
    account: beforeStatus.evmAddress,
    recipient: beforeStatus.evmAddress,
    weibarsTxValue: conversion.weibarsTxValue,
    minOut,
    deadlineUnix,
  });

  if (
    !simulation.succeeded ||
    !simulation.estimatedGas ||
    !simulation.gasPriceWei ||
    !simulation.estimatedFeeWeibars
  ) {
    throw new Error(
      `Pre-sign simulation/gas estimation failed: ${simulation.reason}`
    );
  }

  const gasLimit = (BigInt(simulation.estimatedGas) * 110n) / 100n;
  const gasPriceWei = BigInt(simulation.gasPriceWei);

  const liveSigner = new LiveHederaSwapSigner({
    client,
    expectedRecipientEvm: beforeStatus.evmAddress,
    gasLimit,
    gasPriceWei,
    feeCeilingWei: feeCeilingWeibars,
  });
  const liveSubmitter = new LiveHederaSwapSubmitter({
    client,
    accountId: beforeStatus.accountId,
    beforeSauceUnits,
    minOutUnits: minOut,
  });

  const countingSigner = {
    async signSwap(p: Parameters<typeof liveSigner.signSwap>[0]) {
      totalSignCalls++;
      return liveSigner.signSwap(p);
    },
  };
  const countingSubmitter = {
    async broadcast(p: Parameters<typeof liveSubmitter.broadcast>[0]) {
      totalBroadcastCalls++;
      return liveSubmitter.broadcast(p);
    },
    async reconcile(txHash: string) {
      return liveSubmitter.reconcile(txHash);
    },
  };

  const step2Runner = new OccurrenceRunner(
    store,
    countingSigner,
    countingSubmitter
  );

  const step2Request = {
    occurrenceKey,
    dueWindow,
    expiryMs,
    policyRevision: 'gate4-v1',
    evidenceRevision: '3',
    expectedEvidenceRevision: '3',
    evaluationInput: step2.evaluationInput,
    modelDecision: {
      recommendation: step2Model.recommendation,
      relevantNoticeIds: step2Model.parsed?.relevantNoticeIds,
      supportingText: step2Model.parsed?.supportingText,
      reason: step2Model.validationError ?? undefined,
    },
    quote: { quoteTimestampMs, maxQuoteAgeMs: 60_000 },
    quoteBinding: {
      freshExpectedOutUnits: quote.expectedSauceOut.toString(),
      slippageBps: args.slippageBps,
      preparedMinOutUnits: minOut.toString(),
      pinnedAmountWeibars: conversion.weibarsTxValue.toString(),
      pinnedRecipient: DEMO_RECIPIENT_ACCOUNT_ID,
      estimatedFeeWei: simulation.estimatedFeeWeibars,
      feeCeilingWei: feeCeilingWeibars.toString(),
    },
    route: DEMO_PINNED_ROUTE,
    budget: {
      mandateId,
      amountWeibars: conversion.weibarsTxValue.toString(),
      minOutUnits: minOut.toString(),
    },
    nowMs: Date.now(),
  };

  const step2Result = await step2Runner.executeWithModelGate(step2Request);

  // 4. Immediately re-trigger the exact same occurrenceKey -> ALREADY_CONFIRMED, 0 extra sign/broadcast calls
  const signCallsBeforeRetrigger = totalSignCalls;
  const broadcastCallsBeforeRetrigger = totalBroadcastCalls;
  const retriggerResult = await step2Runner.executeWithModelGate({
    ...step2Request,
    nowMs: Date.now(),
  });

  const txHash = step2Result.occurrence?.txHash ?? null;
  const evidence = txHash ? liveSubmitter.getEvidence(txHash) : null;

  console.log(
    JSON.stringify(
      {
        mode: 'AGENT_DEMO_LIVE_EXECUTION',
        executedAtIso: new Date().toISOString(),
        provenanceLabel: DEMO_PROVENANCE_LABEL,
        provenanceDisclaimer: DEMO_PROVENANCE_DISCLAIMER,
        sqliteDbPath: DEMO_REPLAY_DB_PATH,
        model: modelName,
        occurrenceKey,
        totalSignCalls,
        totalBroadcastCalls,
        beforeBalances: {
          hbarTinybars: beforeStatus.hbarBalanceTinybars,
          hbarFormatted: `${beforeStatus.hbarBalanceFormatted} HBAR`,
          sauceUnits: beforeSauceUnits.toString(),
          sauceFormatted: `${formatUnits(beforeSauceUnits, SAUCE_TOKEN.decimals)} SAUCE`,
        },
        step1: {
          runnerStatus: step1Result.status,
          signed: step1Result.signed,
          broadcast: step1Result.broadcast,
          modelRecommendation: step1Model.recommendation,
          modelCitations: step1Model.parsed?.supportingText ?? [],
        },
        step2: {
          runnerStatus: step2Result.status,
          signed: step2Result.signed,
          broadcast: step2Result.broadcast,
          modelRecommendation: step2Model.recommendation,
          modelCitations: step2Model.parsed?.supportingText ?? [],
          txHash,
          nonce: step2Result.occurrence?.nonce ?? null,
          expectedOut: `${formatUnits(quote.expectedSauceOut, SAUCE_TOKEN.decimals)} SAUCE`,
          minOut: `${formatUnits(minOut, SAUCE_TOKEN.decimals)} SAUCE`,
          hashscanUrl: txHash
            ? `https://hashscan.io/testnet/transaction/${txHash}`
            : null,
          evidence,
        },
        retriggerOutcome: {
          status: retriggerResult.status,
          signed: retriggerResult.signed,
          broadcast: retriggerResult.broadcast,
          additionalSignCalls: totalSignCalls - signCallsBeforeRetrigger,
          additionalBroadcastCalls:
            totalBroadcastCalls - broadcastCallsBeforeRetrigger,
        },
      },
      null,
      2
    )
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.execute) {
    if (!args.confirmAgentDemo) {
      throw new Error(
        'Refusing --execute without explicit --confirm-agent-demo flag.'
      );
    }
    if (!args.feeCeilingHbar) {
      throw new Error(
        'Refusing --execute without explicit --fee-ceiling-hbar <amount>.'
      );
    }
    await runExecuteMode(args);
    return;
  }

  await runDryRun(args);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
