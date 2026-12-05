import { pathToFileURL } from 'node:url';
import {
  createHederaTestnetClient,
  fetchMirrorAccountStatus,
  fetchVerifiedQuote,
  simulateSwapReadOnly,
  type AccountStatus,
  type QuoteResult,
  type SimulationResult,
} from '../adapters/hedera.js';
import {
  evaluateWithModelAdapter,
  GROQ_DEFAULT_MODEL,
  GroqModelTransport,
  type ModelTransport,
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
import type { SwapSigner, SwapSubmitter } from '../testnet/runner.js';
import {
  buildDemoReplaySteps,
  DEMO_PINNED_ROUTE,
  DEMO_PROVENANCE_DISCLAIMER,
  DEMO_PROVENANCE_LABEL,
  DEMO_RECIPIENT_ACCOUNT_ID,
  DEMO_RECIPIENT_EVM,
  DEMO_REPLAY_DB_PATH,
} from '../../test/fixtures/demo-replay.js';

export const DEMO_OCCURRENCE_KEY = 'hedera-testnet-v1-hbar-sauce-demo-01';
export const DEMO_DUE_WINDOW = '2026-12-05-gate4-demo-01';

export interface AgentDemoArgs {
  dryRun: boolean;
  execute: boolean;
  confirmAgentDemo: boolean;
  feeCeilingHbar: string;
  slippageBps: number;
  json: boolean;
  occurrenceKey: string;
}

export interface RunAgentDemoOptions {
  argv?: string[];
  dbPath?: string;
  occurrenceKey?: string;
  dueWindow?: string;
  nowMs?: number;
  clock?: () => number;
  modelTransport?: ModelTransport;
  signer?: SwapSigner;
  submitter?: SwapSubmitter;
  beforeAccountStatus?: AccountStatus;
  liveQuote?: QuoteResult;
  liveSimulation?: SimulationResult;
}

export function parseAgentDemoArgs(argv: string[]): AgentDemoArgs {
  const args: AgentDemoArgs = {
    dryRun: true,
    execute: false,
    confirmAgentDemo: false,
    feeCeilingHbar: '2.5',
    slippageBps: DEFAULT_SLIPPAGE_BPS,
    json: false,
    occurrenceKey: DEMO_OCCURRENCE_KEY,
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
    } else if (arg === '--occurrence-key' && argv[i + 1]) {
      args.occurrenceKey = argv[++i];
    } else if (arg === '--json') {
      args.json = true;
    }
  }

  return args;
}

export async function runAgentDemoCli(
  options: RunAgentDemoOptions = {}
): Promise<Record<string, unknown>> {
  const args = parseAgentDemoArgs(options.argv ?? process.argv.slice(2));
  if (options.occurrenceKey) {
    args.occurrenceKey = options.occurrenceKey;
  }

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
  }

  const dbPath = options.dbPath ?? DEMO_REPLAY_DB_PATH;
  const dueWindow = options.dueWindow ?? DEMO_DUE_WINDOW;
  const clock =
    options.clock ??
    (options.nowMs !== undefined ? () => options.nowMs! : Date.now);
  const nowMs = options.nowMs ?? clock();
  const occurrenceKey = args.occurrenceKey;

  const { OccurrenceStore } = await import('../testnet/occurrenceStore.js');
  const { OccurrenceRunner } = await import('../testnet/runner.js');

  const store = new OccurrenceStore(dbPath);
  try {
    const existing = store.getOccurrence(occurrenceKey);

    // 1. Check existing occurrence state FIRST across restarts
    if (existing?.state === 'CONFIRMED') {
      return {
        mode: args.execute ? 'AGENT_DEMO_LIVE_EXECUTION' : 'AGENT_DEMO_DRY_RUN',
        status: 'ALREADY_CONFIRMED',
        provenanceLabel: DEMO_PROVENANCE_LABEL,
        provenanceDisclaimer: DEMO_PROVENANCE_DISCLAIMER,
        sqliteDbPath: dbPath,
        occurrenceKey,
        dueWindow: existing.dueWindow,
        signingCalls: 0,
        broadcastCalls: 0,
        storedRecord: {
          state: existing.state,
          txHash: existing.txHash,
          nonce: existing.nonce,
          beforeSauceUnits: existing.beforeSauceUnits,
          actualSauceDeltaUnits: existing.sauceDeltaUnits,
        },
      };
    }

    const isUncertainState =
      existing?.state === 'SIGNED_NOT_SENT' ||
      existing?.state === 'BROADCAST_ATTEMPTED' ||
      existing?.state === 'BROADCAST_PENDING';

    if (isUncertainState && existing) {
      if (!args.execute) {
        return {
          mode: 'AGENT_DEMO_DRY_RUN',
          status: 'PENDING_RECONCILIATION',
          provenanceLabel: DEMO_PROVENANCE_LABEL,
          provenanceDisclaimer: DEMO_PROVENANCE_DISCLAIMER,
          sqliteDbPath: dbPath,
          occurrenceKey,
          dueWindow: existing.dueWindow,
          signingCalls: 0,
          broadcastCalls: 0,
          storedRecord: {
            state: existing.state,
            txHash: existing.txHash,
            nonce: existing.nonce,
            beforeSauceUnits: existing.beforeSauceUnits,
          },
        };
      }

      // --execute recovery path: reconcile original txHash without signing or broadcasting again
      let reconcileSubmitter = options.submitter;
      if (!reconcileSubmitter) {
        const { LiveHederaSwapSubmitter } = await import(
          '../testnet/liveAdapter.js'
        );
        const client = createHederaTestnetClient();
        reconcileSubmitter = new LiveHederaSwapSubmitter({
          client,
          accountId: DEMO_RECIPIENT_ACCOUNT_ID,
          beforeSauceUnits:
            existing.beforeSauceUnits !== null
              ? BigInt(existing.beforeSauceUnits)
              : undefined,
          minOutUnits: BigInt(existing.minOutUnits),
        });
      }

      const noopSigner: SwapSigner = options.signer ?? {
        async signSwap() {
          throw new Error('Must never sign while reconciling uncertain state');
        },
      };
      const recoveryRunner = new OccurrenceRunner(
        store,
        noopSigner,
        reconcileSubmitter
      );
      const reconciled = await recoveryRunner.reconcile(occurrenceKey, nowMs);

      return {
        mode: 'AGENT_DEMO_LIVE_EXECUTION',
        status: reconciled.status,
        reconciled: true,
        provenanceLabel: DEMO_PROVENANCE_LABEL,
        provenanceDisclaimer: DEMO_PROVENANCE_DISCLAIMER,
        sqliteDbPath: dbPath,
        occurrenceKey,
        dueWindow: existing.dueWindow,
        signingCalls: 0,
        broadcastCalls: 0,
        txHash: reconciled.occurrence?.txHash ?? existing.txHash,
        nonce: reconciled.occurrence?.nonce ?? existing.nonce,
        beforeSauceUnits:
          reconciled.occurrence?.beforeSauceUnits ?? existing.beforeSauceUnits,
        actualSauceDeltaUnits:
          reconciled.occurrence?.sauceDeltaUnits ?? null,
      };
    }

    // 2. Fresh or un-broadcasted occurrence flow
    const [step1, step2] = buildDemoReplaySteps({
      occurrenceKey,
      nowMs,
      deadlineSeconds: DEFAULT_DEADLINE_SECONDS,
    });

    const modelName = process.env.GROQ_MODEL ?? GROQ_DEFAULT_MODEL;
    const transport =
      options.modelTransport ?? new GroqModelTransport({ model: modelName });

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

    if (!options.modelTransport) {
      await new Promise((r) => setTimeout(r, 1500));
    }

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

    const step1ValidGate =
      step1Model.valid === true &&
      step1Model.recommendation === 'HOLD' &&
      step1Policy.privateOutcome === 'HOLD';
    const step2ValidGate =
      step2Model.valid === true &&
      step2Model.recommendation === 'EXECUTE' &&
      step2Policy.privateOutcome === 'ELIGIBLE_UNDER_POLICY';

    let blockedStep: 'STEP_1' | 'STEP_2' | null = null;
    let blockedReason: string | null = null;

    if (!step1ValidGate) {
      blockedStep = 'STEP_1';
      blockedReason =
        step1Model.validationError ??
        `Step 1 gate failed (policy=${step1Policy.privateOutcome}, model=${step1Model.recommendation}, valid=${String(step1Model.valid)})`;
    } else if (!step2ValidGate) {
      blockedStep = 'STEP_2';
      blockedReason =
        step2Model.validationError ??
        `Step 2 gate failed (policy=${step2Policy.privateOutcome}, model=${step2Model.recommendation}, valid=${String(step2Model.valid)})`;
    }

    if (args.execute && blockedStep !== null) {
      return {
        mode: 'AGENT_DEMO_LIVE_EXECUTION',
        status: 'BLOCKED',
        blockedStep,
        blockedReason,
        provenanceLabel: DEMO_PROVENANCE_LABEL,
        provenanceDisclaimer: DEMO_PROVENANCE_DISCLAIMER,
        sqliteDbPath: dbPath,
        occurrenceKey,
        dueWindow,
        model: modelName,
        totalSignCalls: 0,
        totalBroadcastCalls: 0,
        signingCalls: 0,
        broadcastCalls: 0,
        step1: {
          label: step1.label,
          policyOutcome: step1Policy.privateOutcome,
          policyReasons: step1Policy.reasonCodes,
          modelRecommendation: step1Model.recommendation,
          modelValid: step1Model.valid,
          modelValidationError: step1Model.validationError,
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
          modelValidationError: step2Model.validationError,
          modelIncidentStatus: step2Model.parsed?.incidentStatus ?? null,
          modelClearedScope: step2Model.parsed?.clearedScope ?? null,
          modelCitations: step2Model.parsed?.supportingText ?? [],
          modelLatencyMs: step2Model.latencyMs,
        },
      };
    }

    const conversion = convertHbarAmount(FIXED_SMOKE_INPUT_HBAR);
    const client =
      options.liveQuote && options.beforeAccountStatus && options.liveSimulation
        ? null
        : createHederaTestnetClient();

    const quote =
      options.liveQuote ??
      (await fetchVerifiedQuote(client!, conversion.tinybarsQuoteUnits, clock));
    const accountStatus =
      options.beforeAccountStatus ??
      (await fetchMirrorAccountStatus(DEMO_RECIPIENT_ACCOUNT_ID));

    const minOut = calculateMinOut(quote.expectedSauceOut, args.slippageBps);
    const deadlineUnix = BigInt(
      Math.floor(nowMs / 1000) + DEFAULT_DEADLINE_SECONDS
    );
    const simulation =
      options.liveSimulation ??
      (await simulateSwapReadOnly(client!, {
        account: accountStatus.evmAddress ?? DEMO_RECIPIENT_EVM,
        recipient: accountStatus.evmAddress ?? DEMO_RECIPIENT_EVM,
        weibarsTxValue: conversion.weibarsTxValue,
        minOut,
        deadlineUnix,
      }));

    const feeCeilingWeibars = parseDecimalToUnits(args.feeCeilingHbar, 18);
    const estimatedFeeWithinCeiling =
      simulation.estimatedFeeWeibars !== null
        ? BigInt(simulation.estimatedFeeWeibars) <= feeCeilingWeibars
        : false;

    if (!args.execute) {
      const readyForApproval =
        blockedStep === null &&
        simulation.succeeded &&
        estimatedFeeWithinCeiling;

      return {
        mode: 'AGENT_DEMO_DRY_RUN',
        status: readyForApproval ? 'READY_FOR_APPROVAL' : 'BLOCKED',
        ...(blockedStep ? { blockedStep, blockedReason } : {}),
        provenanceLabel: DEMO_PROVENANCE_LABEL,
        provenanceDisclaimer: DEMO_PROVENANCE_DISCLAIMER,
        sqliteDbPath: dbPath,
        occurrenceKey,
        dueWindow,
        model: modelName,
        signingCalls: 0,
        broadcastCalls: 0,
        step1: {
          label: step1.label,
          policyOutcome: step1Policy.privateOutcome,
          policyReasons: step1Policy.reasonCodes,
          modelRecommendation: step1Model.recommendation,
          modelValid: step1Model.valid,
          modelValidationError: step1Model.validationError,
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
          modelValidationError: step2Model.validationError,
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
    }

    // --execute mode
    if (!accountStatus.accountId || !accountStatus.evmAddress) {
      throw new Error(
        `Account ${DEMO_RECIPIENT_ACCOUNT_ID} not found on Mirror Node`
      );
    }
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

    const beforeSauceUnits = BigInt(accountStatus.sauceBalanceUnits ?? '0');
    const expiryMs = nowMs + DEFAULT_DEADLINE_SECONDS * 1000;
    const mandateId = 'agent-demo-mandate-v1';
    store.upsertMandate(mandateId, conversion.weibarsTxValue.toString(), nowMs);

    let totalSignCalls = 0;
    let totalBroadcastCalls = 0;

    const step1Runner = new OccurrenceRunner(
      store,
      {
        async signSwap() {
          totalSignCalls++;
          throw new Error('Step 1 must never call signSwap');
        },
      },
      {
        async broadcast() {
          totalBroadcastCalls++;
          throw new Error('Step 1 must never call broadcast');
        },
        async reconcile() {
          return { status: 'UNKNOWN' as const };
        },
      }
    );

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

    let baseSigner = options.signer;
    let baseSubmitter = options.submitter;
    let liveSubmitterRef: { getEvidence(txHash: string): unknown } | null = null;

    if (!baseSigner || !baseSubmitter) {
      const { LiveHederaSwapSigner, LiveHederaSwapSubmitter } = await import(
        '../testnet/liveAdapter.js'
      );
      const liveClient = client ?? createHederaTestnetClient();
      const gasLimit = (BigInt(simulation.estimatedGas) * 110n) / 100n;
      const gasPriceWei = BigInt(simulation.gasPriceWei);

      baseSigner =
        baseSigner ??
        new LiveHederaSwapSigner({
          client: liveClient,
          expectedRecipientEvm: accountStatus.evmAddress,
          gasLimit,
          gasPriceWei,
          feeCeilingWei: feeCeilingWeibars,
        });

      const liveSub = new LiveHederaSwapSubmitter({
        client: liveClient,
        accountId: accountStatus.accountId,
        beforeSauceUnits,
        minOutUnits: minOut,
      });
      liveSubmitterRef = liveSub;
      baseSubmitter = baseSubOrDefault(baseSubmitter, liveSub);
    }

    const countingSigner: SwapSigner = {
      async signSwap(p) {
        totalSignCalls++;
        return baseSigner!.signSwap(p);
      },
    };
    const countingSubmitter: SwapSubmitter = {
      async broadcast(p) {
        totalBroadcastCalls++;
        return baseSubmitter!.broadcast(p);
      },
      async reconcile(txHash, expectedBeforeSauceUnits) {
        return baseSubmitter!.reconcile(txHash, expectedBeforeSauceUnits);
      },
    };

    const step2Runner = new OccurrenceRunner(
      store,
      countingSigner,
      countingSubmitter,
      clock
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
      quote: { quoteTimestampMs: quote.quotedAtMs, maxQuoteAgeMs: 60_000 },
      quoteBinding: {
        freshExpectedOutUnits: quote.expectedSauceOut.toString(),
        slippageBps: args.slippageBps,
        preparedMinOutUnits: minOut.toString(),
        pinnedAmountWeibars: conversion.weibarsTxValue.toString(),
        pinnedRecipient: DEMO_RECIPIENT_ACCOUNT_ID,
        estimatedFeeWei: simulation.estimatedFeeWeibars,
        feeCeilingWei: feeCeilingWeibars.toString(),
      },
      beforeBalanceSnapshot: {
        sauceUnits: beforeSauceUnits.toString(),
        hbarTinybars: accountStatus.hbarBalanceTinybars ?? '0',
      },
      route: DEMO_PINNED_ROUTE,
      budget: {
        mandateId,
        amountWeibars: conversion.weibarsTxValue.toString(),
        minOutUnits: minOut.toString(),
      },
      clock,
    };

    const step2Result = await step2Runner.executeWithModelGate(step2Request);

    const signCallsBeforeRetrigger = totalSignCalls;
    const broadcastCallsBeforeRetrigger = totalBroadcastCalls;
    const retriggerResult = await step2Runner.executeWithModelGate({
      ...step2Request,
    });

    const txHash = step2Result.occurrence?.txHash ?? null;
    const evidence =
      txHash && liveSubmitterRef ? liveSubmitterRef.getEvidence(txHash) : null;

    return {
      mode: 'AGENT_DEMO_LIVE_EXECUTION',
      status: step2Result.status,
      reason: step2Result.reason,
      signingCalls: totalSignCalls,
      broadcastCalls: totalBroadcastCalls,
      executedAtIso: new Date(nowMs).toISOString(),
      provenanceLabel: DEMO_PROVENANCE_LABEL,
      provenanceDisclaimer: DEMO_PROVENANCE_DISCLAIMER,
      sqliteDbPath: dbPath,
      model: modelName,
      occurrenceKey,
      dueWindow,
      totalSignCalls,
      totalBroadcastCalls,
      beforeBalances: {
        hbarTinybars: accountStatus.hbarBalanceTinybars,
        hbarFormatted: `${accountStatus.hbarBalanceFormatted} HBAR`,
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
    };
  } finally {
    store.close();
  }
}

function baseSubOrDefault(
  custom: SwapSubmitter | undefined,
  fallback: SwapSubmitter
): SwapSubmitter {
  return custom ?? fallback;
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runAgentDemoCli()
    .then((output) => {
      console.log(JSON.stringify(output, null, 2));
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
