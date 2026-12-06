import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  createHederaTestnetClient,
  fetchMirrorAccountStatus,
  fetchVerifiedQuote,
  simulateSwapReadOnly,
  type QuoteResult,
  type SimulationResult,
} from '../adapters/hedera.js';
import {
  fetchOfficialHederaStatus,
  type HederaStatusFetchResult,
} from '../adapters/hederaStatus.js';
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
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../preflight/constants.js';
import type { AdvisoryNotice, RouteIdentity } from '../preflight/types.js';
import {
  calculateMinOut,
  convertHbarAmount,
  formatUnits,
  parseDecimalToUnits,
} from '../preflight/units.js';
import {
  IntentLifecycleRunner,
  IntentStore,
  isInFlightOrPending,
  type OperatorClearanceLabel,
} from '../testnet/intentStore.js';
import type {
  BroadcastResult,
  ReconcileResult,
  SwapSigner,
  SwapSubmitter,
} from '../testnet/runner.js';

export const OPERATOR_INTENT_DB_PATH = '.intent-operator.sqlite';
export const DEFAULT_OPERATOR_INTENT_ID = 'intent-v1-hbar-sauce-01';
const OPERATOR_RECIPIENT_ID = '0.0.11745810';
const OPERATOR_RECIPIENT_EVM = '0xa2aa7789bcd1d1bc1c401294f42d5bee58d2c113' as const;
const MOCK_OP_TX_HASH =
  '0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';

const PINNED_V1_ROUTE: RouteIdentity = {
  environment: 'testnet',
  chainId: 296,
  venue: 'saucerswap',
  version: 'v1',
  operation: 'swap',
  routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
  inputToken: WHBAR_TOKEN.evmAddress,
  outputToken: SAUCE_TOKEN.evmAddress,
  recipient: OPERATOR_RECIPIENT_ID,
};

export type IntentOperatorCommand =
  | 'hold-init'
  | 'inspect'
  | 'fetch-network'
  | 'record-clearance'
  | 'reevaluate';

export interface IntentOperatorArgs {
  command: IntentOperatorCommand;
  dbPath: string;
  intentId: string;
  reset: boolean;
  preview: boolean;
  liveTestnet: boolean;
  confirmSupervisedExecution: boolean;
  feeCeilingHbar: string;
  operator?: string;
  source?: string;
  text?: string;
  incidentId: string;
  revision: number;
  timestampIso?: string;
  ttlMs: number;
  provenance: OperatorClearanceLabel;
}

export interface RunIntentOperatorOptions {
  argv?: string[];
  dbPath?: string;
  fetchImpl?: typeof fetch;
  modelTransport?: ModelTransport;
  quoteFetcher?: () => Promise<QuoteResult>;
  simulator?: (params: {
    minOut: bigint;
    deadlineUnix: bigint;
  }) => Promise<SimulationResult>;
  nowMs?: number;
  clock?: () => number;
  signer?: SwapSigner;
  submitter?: SwapSubmitter;
  liveSigner?: SwapSigner;
  liveSubmitter?: SwapSubmitter;
}

export function fetchHederaStatusContext(options?: {
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<HederaStatusFetchResult> {
  return fetchOfficialHederaStatus(options);
}

export function parseIntentOperatorArgs(argv: string[]): IntentOperatorArgs {
  const cmdRaw = argv[0];
  const validCommands: readonly IntentOperatorCommand[] = [
    'hold-init',
    'inspect',
    'fetch-network',
    'record-clearance',
    'reevaluate',
  ];
  if (!validCommands.includes(cmdRaw as IntentOperatorCommand)) {
    throw new Error(
      `Expected command (${validCommands.join(' | ')}), got "${String(cmdRaw)}"`
    );
  }

  const args: IntentOperatorArgs = {
    command: cmdRaw as IntentOperatorCommand,
    dbPath: OPERATOR_INTENT_DB_PATH,
    intentId: DEFAULT_OPERATOR_INTENT_ID,
    reset: false,
    preview: false,
    liveTestnet: false,
    confirmSupervisedExecution: false,
    feeCeilingHbar: '2.5',
    incidentId: 'DEMO-INC-V1-001',
    revision: 3,
    ttlMs: 300_000,
    provenance: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
  };

  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db' && argv[i + 1]) {
      args.dbPath = argv[++i];
    } else if (a === '--intent-id' && argv[i + 1]) {
      args.intentId = argv[++i];
    } else if (a === '--reset') {
      args.reset = true;
    } else if (a === '--preview') {
      args.preview = true;
    } else if (a === '--live-testnet') {
      args.liveTestnet = true;
    } else if (a === '--confirm-supervised-execution') {
      args.confirmSupervisedExecution = true;
    } else if (a === '--fee-ceiling-hbar' && argv[i + 1]) {
      args.feeCeilingHbar = argv[++i];
    } else if (a === '--operator' && argv[i + 1]) {
      args.operator = argv[++i];
    } else if (a === '--source' && argv[i + 1]) {
      args.source = argv[++i];
    } else if (a === '--text' && argv[i + 1]) {
      args.text = argv[++i];
    } else if (a === '--incident-id' && argv[i + 1]) {
      args.incidentId = argv[++i];
    } else if (a === '--revision' && argv[i + 1]) {
      args.revision = Number(argv[++i]);
    } else if (a === '--timestamp' && argv[i + 1]) {
      args.timestampIso = argv[++i];
    } else if (a === '--ttl-ms' && argv[i + 1]) {
      args.ttlMs = Number(argv[++i]);
    } else if (a === '--provenance' && argv[i + 1]) {
      const prov = argv[++i] as OperatorClearanceLabel;
      const validProvs: readonly OperatorClearanceLabel[] = [
        'OPERATOR_REVIEWED',
        'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        'HISTORICAL_MAINNET_V2_CONTEXT',
      ];
      if (!validProvs.includes(prov)) {
        throw new Error(
          `Invalid --provenance "${prov}". Expected one of: ${validProvs.join(', ')}`
        );
      }
      args.provenance = prov;
    }
  }

  return args;
}

export async function runIntentOperatorCli(
  options: RunIntentOperatorOptions = {}
): Promise<Record<string, unknown>> {
  const args = parseIntentOperatorArgs(options.argv ?? process.argv.slice(2));
  const dbPath = options.dbPath ?? args.dbPath;
  const clock =
    options.clock ??
    (options.nowMs !== undefined ? () => options.nowMs! : Date.now);
  const nowMs = options.nowMs ?? clock();

  if (args.liveTestnet && !args.confirmSupervisedExecution) {
    throw new Error(
      'Refusing --live-testnet without explicit --confirm-supervised-execution flag.'
    );
  }

  if (args.reset) {
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${dbPath}${suffix}`)) {
        fs.rmSync(`${dbPath}${suffix}`);
      }
    }
  }

  let signingCalls = 0;
  let broadcastCalls = 0;

  const signer: SwapSigner = {
    async signSwap(p) {
      signingCalls += 1;
      if (options.signer) {
        return options.signer.signSwap(p);
      }
      return { txHash: MOCK_OP_TX_HASH, nonce: 1 };
    },
  };

  const submitter: SwapSubmitter = {
    async broadcast(p): Promise<BroadcastResult> {
      broadcastCalls += 1;
      if (options.submitter) {
        return options.submitter.broadcast(p);
      }
      return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
    },
    async reconcile(txHash, expectedBefore): Promise<ReconcileResult> {
      if (options.submitter) {
        return options.submitter.reconcile(txHash, expectedBefore);
      }
      return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
    },
  };

  const store = new IntentStore(dbPath);
  try {
    const runner = new IntentLifecycleRunner(store, signer, submitter, {
      trustedSources: [
        'demo-replay-saucerswap-feed',
        'hedera-status-feed',
        'operator-reviewed',
      ],
      clock,
    });

    const fallbackQuote = {
      expectedOutUnits: '5554399',
      minOutUnits: '5498855',
      quotedAtMs: nowMs,
      estimatedFeeHbar: '0.30',
    };

    if (args.command === 'hold-init') {
      const expiryMs = nowMs + 3_600_000;
      runner.createIntent({
        intentId: args.intentId,
        amountHbar: '0.1',
        recipient: OPERATOR_RECIPIENT_ID,
        feeLimitHbar: '2.5',
        expiryMs,
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        nowMs,
      });

      const holdNotice: AdvisoryNotice = {
        noticeId: 'op-hold-v1-rev2',
        incidentId: 'DEMO-INC-V1-001',
        revision: 2,
        publishedAtIso: new Date(nowMs - 60_000).toISOString(),
        sourceId: 'demo-replay-saucerswap-feed',
        provenance: 'adapted',
        title: 'Partial update: SaucerSwap V2-only clearance',
        body: 'SaucerSwap V2 swaps on Hedera Testnet are restored; V1 swap routing on 0.0.19264 remains under investigation.',
      };

      const res = await runner.processAdvisoryUpdate(args.intentId, {
        notices: [holdNotice],
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        stepLabel: 'OPERATOR_HOLD_INIT',
        quote: fallbackQuote,
        modelDecision: { recommendation: 'HOLD' },
        nowMs,
      });

      return {
        command: 'hold-init',
        sqliteDbPath: dbPath,
        settlementMode: 'MOCK_SETTLEMENT',
        intentId: args.intentId,
        status: res.status,
        state: res.intent.state,
        activeIncidentId: res.intent.activeIncidentId,
        signingCalls,
        broadcastCalls,
      };
    }

    if (args.command === 'inspect') {
      const intent = store.getIntent(args.intentId);
      const timeline = store.getTimeline(args.intentId);
      return {
        command: 'inspect',
        sqliteDbPath: dbPath,
        intentId: args.intentId,
        intent,
        timeline,
        signingCalls: 0,
        broadcastCalls: 0,
      };
    }

    if (args.command === 'fetch-network') {
      const statusResult = await fetchHederaStatusContext({
        fetchImpl: options.fetchImpl,
        nowMs,
      });

      const loaded = store.getIntent(args.intentId);
      if (loaded && isInFlightOrPending(loaded)) {
        return {
          command: 'fetch-network',
          sqliteDbPath: dbPath,
          intentId: args.intentId,
          sourceProvenance: statusResult.provenanceLabel,
          fetchOk: statusResult.ok,
          routeSpecificClearancePresent:
            statusResult.routeSpecificClearancePresent,
          missingEvidence: statusResult.missingEvidence,
          overallStatus: statusResult.overallStatus,
          status: 'HELD',
          executionPreserved: true,
          state: loaded.state,
          executionState: loaded.executionState,
          executionMode: loaded.executionMode,
          txHash: loaded.txHash,
          activeIncidentId: loaded.activeIncidentId,
          policyReasons: ['IN_FLIGHT_OR_PENDING_PRESERVED'],
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }

      const res = await runner.processAdvisoryUpdate(args.intentId, {
        notices: statusResult.notices,
        provenanceLabel: statusResult.provenanceLabel,
        stepLabel: 'FETCH_OFFICIAL_HEDERA_STATUS',
        quote: fallbackQuote,
        modelDecision: { recommendation: 'EXECUTE' },
        nowMs,
      });

      return {
        command: 'fetch-network',
        sqliteDbPath: dbPath,
        intentId: args.intentId,
        sourceProvenance: statusResult.provenanceLabel,
        fetchOk: statusResult.ok,
        routeSpecificClearancePresent: statusResult.routeSpecificClearancePresent,
        missingEvidence: statusResult.missingEvidence,
        overallStatus: statusResult.overallStatus,
        status: res.status,
        state: res.intent.state,
        activeIncidentId: res.intent.activeIncidentId,
        policyReasons: res.intent.policyReasons,
        signingCalls,
        broadcastCalls,
      };
    }

    if (args.command === 'record-clearance') {
      const text = args.text?.trim() ?? '';
      if (!text) {
        throw new Error('record-clearance requires --text "<clearance>"');
      }

      if (!args.operator || !args.operator.trim()) {
        const untrustedNotice: AdvisoryNotice = {
          noticeId: `untrusted-${nowMs}`,
          incidentId: args.incidentId,
          revision: args.revision,
          publishedAtIso: args.timestampIso ?? new Date(nowMs).toISOString(),
          sourceId: 'user-provided-untrusted',
          provenance: 'synthetic',
          title: 'Unattributed pasted clearance',
          body: text,
        };
        const res = await runner.processAdvisoryUpdate(args.intentId, {
          notices: [untrustedNotice],
          provenanceLabel: 'USER_PROVIDED_UNTRUSTED',
          stepLabel: 'UNTRUSTED_PASTE_REJECTED',
          quote: fallbackQuote,
          modelDecision: { recommendation: 'EXECUTE' },
          nowMs,
        });
        return {
          command: 'record-clearance',
          sqliteDbPath: dbPath,
          intentId: args.intentId,
          provenanceLabel: 'USER_PROVIDED_UNTRUSTED',
          rejectedAsUntrusted: true,
          status: res.status,
          state: res.intent.state,
          activeIncidentId: res.intent.activeIncidentId,
          policyReasons: res.intent.policyReasons,
          signingCalls,
          broadcastCalls,
        };
      }

      const source = args.source?.trim() || 'operator-manual-review';
      const recordedAtIso = args.timestampIso ?? new Date(nowMs).toISOString();
      const updated = store.recordOperatorClearance(
        args.intentId,
        {
          label: args.provenance,
          operator: args.operator.trim(),
          source,
          text,
          incidentId: args.incidentId,
          revision: args.revision,
          recordedAtIso,
          expiresAtMs: nowMs + args.ttlMs,
        },
        nowMs
      );

      return {
        command: 'record-clearance',
        sqliteDbPath: dbPath,
        intentId: args.intentId,
        provenanceLabel: args.provenance,
        state: updated.state,
        operatorClearance: updated.operatorClearance,
        signingCalls: 0,
        broadcastCalls: 0,
      };
    }

    // --- reevaluate ---
    const existingIntent = store.getIntent(args.intentId);
    if (!existingIntent) {
      throw new Error(`Intent not found: ${args.intentId}`);
    }

    const provenanceSummary = {
      liveInputs: [
        'Groq openai/gpt-oss-20b advisory evaluation',
        'Hedera Testnet (296) getAmountsOut quote',
        'Hedera Testnet simulateContract + gas/fee estimate',
      ],
      replayedInputs: [
        existingIntent.operatorClearance?.label ?? 'DEMO_ADAPTED_REPLAY',
      ],
      mockedActions: ['Mock SwapSigner + Mock SwapSubmitter (MOCK_SETTLEMENT)'],
    };

    if (
      existingIntent.state === 'CONFIRMED' ||
      existingIntent.executionState === 'CONFIRMED'
    ) {
      const dupRes = await runner.reevaluateWithOperatorClearance(
        args.intentId,
        {
          quote: fallbackQuote,
          modelDecision: { recommendation: 'EXECUTE' },
          provenanceLabel:
            existingIntent.operatorClearance?.label ??
            'OPERATOR_REVIEWED_ADAPTED_REPLAY',
          nowMs,
        }
      );
      return {
        command: 'reevaluate',
        sqliteDbPath: dbPath,
        settlementMode: 'MOCK_SETTLEMENT',
        intentId: args.intentId,
        status: dupRes.status,
        state: dupRes.intent.state,
        txHash: dupRes.intent.txHash,
        nonce: dupRes.intent.nonce,
        policyReasons: dupRes.intent.policyReasons,
        provenanceSummary,
        signingCalls,
        broadcastCalls,
      };
    }

    if (isInFlightOrPending(existingIntent)) {
      if (args.preview) {
        return {
          command: 'reevaluate',
          mode: 'SUPERVISED_TESTNET_PREVIEW',
          sqliteDbPath: dbPath,
          intentId: args.intentId,
          status: 'HELD',
          executionPreserved: true,
          state: existingIntent.state,
          executionState: existingIntent.executionState,
          executionMode: existingIntent.executionMode,
          txHash: existingIntent.txHash,
          provenanceSummary,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }

      if (args.liveTestnet) {
        let liveSigner = options.liveSigner;
        let liveSubmitter = options.liveSubmitter;
        if (!liveSigner || !liveSubmitter) {
          const { LiveHederaSwapSigner, LiveHederaSwapSubmitter } =
            await import('../testnet/liveAdapter.js');
          const liveClient = createHederaTestnetClient();
          liveSigner =
            liveSigner ??
            new LiveHederaSwapSigner({
              client: liveClient,
              expectedRecipientEvm: OPERATOR_RECIPIENT_EVM,
              gasLimit: 200_000n,
              gasPriceWei: 2_000_000_000_000n,
              feeCeilingWei: parseDecimalToUnits(args.feeCeilingHbar, 18),
            });
          liveSubmitter =
            liveSubmitter ??
            new LiveHederaSwapSubmitter({
              client: liveClient,
              accountId: OPERATOR_RECIPIENT_ID,
              beforeSauceUnits:
                existingIntent.executionBeforeSauceUnits !== null
                  ? BigInt(existingIntent.executionBeforeSauceUnits)
                  : undefined,
              minOutUnits:
                existingIntent.executionMinOutUnits !== null
                  ? BigInt(existingIntent.executionMinOutUnits)
                  : 1n,
            });
        }

        const liveReconcileRunner = new IntentLifecycleRunner(
          store,
          {
            async signSwap(p) {
              signingCalls += 1;
              return liveSigner!.signSwap(p);
            },
          },
          {
            async broadcast(p) {
              broadcastCalls += 1;
              return liveSubmitter!.broadcast(p);
            },
            async reconcile(txHash, expectedBefore) {
              return liveSubmitter!.reconcile(txHash, expectedBefore);
            },
          },
          {
            trustedSources: [
              'demo-replay-saucerswap-feed',
              'hedera-status-feed',
              'operator-reviewed',
            ],
            mode: 'LIVE',
            clock,
          }
        );

        const recRes = await liveReconcileRunner.reevaluateWithOperatorClearance(
          args.intentId,
          {
            quote: fallbackQuote,
            modelDecision: { recommendation: 'EXECUTE' },
            provenanceLabel:
              existingIntent.operatorClearance?.label ??
              'OPERATOR_REVIEWED_ADAPTED_REPLAY',
            stepLabel: 'RECONCILE_EXISTING_LIVE_EXECUTION',
            clock,
            ...(options.clock ? {} : { nowMs }),
          }
        );

        return {
          command: 'reevaluate',
          sqliteDbPath: dbPath,
          settlementMode: 'LIVE_HEDERA_TESTNET',
          intentId: args.intentId,
          status: recRes.status,
          state: recRes.intent.state,
          executionState: recRes.intent.executionState,
          executionMode: recRes.intent.executionMode,
          txHash: recRes.intent.txHash,
          nonce: recRes.intent.nonce,
          policyReasons: recRes.intent.policyReasons,
          provenanceSummary,
          signingCalls,
          broadcastCalls,
        };
      }
    }

    const op = existingIntent.operatorClearance;
    if (
      op === null ||
      op.label === 'HISTORICAL_MAINNET_V2_CONTEXT' ||
      nowMs >= op.expiresAtMs
    ) {
      const heldRes = await runner.reevaluateWithOperatorClearance(
        args.intentId,
        {
          quote: fallbackQuote,
          modelDecision: { recommendation: 'HOLD' },
          provenanceLabel: op?.label ?? 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
          nowMs,
        }
      );
      return {
        command: 'reevaluate',
        sqliteDbPath: dbPath,
        settlementMode: 'MOCK_SETTLEMENT',
        intentId: args.intentId,
        status: heldRes.status,
        state: heldRes.intent.state,
        activeIncidentId: heldRes.intent.activeIncidentId,
        policyReasons: heldRes.intent.policyReasons,
        provenanceSummary,
        signingCalls,
        broadcastCalls,
      };
    }

    // 1. Evaluate operator-reviewed clearance prose with Groq
    const modelName = process.env.GROQ_MODEL ?? GROQ_DEFAULT_MODEL;
    const transport =
      options.modelTransport ?? new GroqModelTransport({ model: modelName });
    const noticeForModel: AdvisoryNotice = {
      noticeId: `op-clearance-${op.incidentId}-rev${op.revision}`,
      incidentId: op.incidentId,
      revision: op.revision,
      publishedAtIso: op.recordedAtIso,
      sourceId: 'operator-reviewed',
      provenance: 'adapted',
      title: `Operator-reviewed clearance (${op.source})`,
      body: op.text,
    };

    const modelRes = await evaluateWithModelAdapter(
      {
        route: PINNED_V1_ROUTE,
        notices: [noticeForModel],
      },
      transport,
      { timeoutMs: 45_000 }
    );

    if (!modelRes.valid || modelRes.recommendation === 'HOLD') {
      const held = store.transitionAndAppendTimeline({
        intentId: args.intentId,
        state: 'HELD',
        activeIncidentId: existingIntent.activeIncidentId,
        lastRevision: existingIntent.lastRevision,
        reasons: [
          !modelRes.valid ? 'GROQ_VALIDATION_FAILED' : 'GROQ_RECOMMENDED_HOLD',
        ],
        stepLabel: 'REEVALUATE_GROQ_BLOCKED',
        provenanceLabel: op.label,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        command: 'reevaluate',
        sqliteDbPath: dbPath,
        settlementMode: 'MOCK_SETTLEMENT',
        intentId: args.intentId,
        status: 'HELD',
        state: held.state,
        activeIncidentId: held.activeIncidentId,
        policyReasons: held.policyReasons,
        groq: {
          model: modelName,
          valid: modelRes.valid,
          recommendation: modelRes.recommendation,
          validationError: modelRes.validationError,
          citations: modelRes.parsed?.supportingText ?? [],
        },
        provenanceSummary,
        signingCalls: 0,
        broadcastCalls: 0,
      };
    }

    // 2. Fetch live Hedera Testnet quote & read-only simulation
    const conversion = convertHbarAmount(FIXED_SMOKE_INPUT_HBAR);
    const client =
      options.quoteFetcher && options.simulator
        ? null
        : createHederaTestnetClient();

    let liveQuote: QuoteResult;
    try {
      liveQuote = options.quoteFetcher
        ? await options.quoteFetcher()
        : await fetchVerifiedQuote(
            client!,
            conversion.tinybarsQuoteUnits,
            clock
          );
    } catch (err) {
      const held = store.transitionAndAppendTimeline({
        intentId: args.intentId,
        state: 'HELD',
        activeIncidentId: existingIntent.activeIncidentId,
        lastRevision: existingIntent.lastRevision,
        reasons: ['QUOTE_FETCH_FAILED'],
        stepLabel: 'REEVALUATE_QUOTE_FAILED',
        provenanceLabel: op.label,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        command: 'reevaluate',
        sqliteDbPath: dbPath,
        settlementMode: 'MOCK_SETTLEMENT',
        intentId: args.intentId,
        status: 'HELD',
        state: held.state,
        policyReasons: held.policyReasons,
        quoteError: err instanceof Error ? err.message : String(err),
        provenanceSummary,
        signingCalls: 0,
        broadcastCalls: 0,
      };
    }

    const minOut = calculateMinOut(
      liveQuote.expectedSauceOut,
      DEFAULT_SLIPPAGE_BPS
    );
    const deadlineUnix = BigInt(
      Math.floor(nowMs / 1000) + DEFAULT_DEADLINE_SECONDS
    );

    const sim = options.simulator
      ? await options.simulator({ minOut, deadlineUnix })
      : await simulateSwapReadOnly(client!, {
          account: OPERATOR_RECIPIENT_EVM,
          recipient: OPERATOR_RECIPIENT_EVM,
          weibarsTxValue: conversion.weibarsTxValue,
          minOut,
          deadlineUnix,
        });

    const feeLimitWeibars = parseDecimalToUnits(
      existingIntent.feeLimitHbar,
      18
    );
    const estimatedFeeOk =
      sim.estimatedFeeWeibars !== null &&
      BigInt(sim.estimatedFeeWeibars) <= feeLimitWeibars;

    if (!sim.succeeded || !estimatedFeeOk) {
      const held = store.transitionAndAppendTimeline({
        intentId: args.intentId,
        state: 'HELD',
        activeIncidentId: existingIntent.activeIncidentId,
        lastRevision: existingIntent.lastRevision,
        reasons: [
          !sim.succeeded ? 'SIMULATION_FAILED' : 'FEE_CEILING_EXCEEDED',
        ],
        stepLabel: 'REEVALUATE_SIMULATION_BLOCKED',
        provenanceLabel: op.label,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        command: 'reevaluate',
        sqliteDbPath: dbPath,
        settlementMode: 'MOCK_SETTLEMENT',
        intentId: args.intentId,
        status: 'HELD',
        state: held.state,
        policyReasons: held.policyReasons,
        simulation: {
          succeeded: sim.succeeded,
          estimatedFeeHbar: sim.estimatedFeeHbar,
          reason: sim.reason,
        },
        provenanceSummary,
        signingCalls: 0,
        broadcastCalls: 0,
      };
    }

    // 3. If --preview, return read-only SUPERVISED_TESTNET_PREVIEW with 0 sign/broadcast calls
    const effectiveFeeCeilingHbar = args.liveTestnet
      ? args.feeCeilingHbar
      : existingIntent.feeLimitHbar;

    if (args.preview) {
      return {
        command: 'reevaluate',
        mode: 'SUPERVISED_TESTNET_PREVIEW',
        sqliteDbPath: dbPath,
        intentId: args.intentId,
        provenance: op.label,
        groq: {
          model: modelName,
          valid: modelRes.valid,
          recommendation: modelRes.recommendation,
          citations: modelRes.parsed?.supportingText ?? [],
          latencyMs: modelRes.latencyMs,
        },
        quote: {
          chainId: liveQuote.chainId,
          router: SAUCERSWAP_V1_ROUTER.accountId,
          inputHbar: FIXED_SMOKE_INPUT_HBAR,
          expectedSauceOut: `${formatUnits(liveQuote.expectedSauceOut, SAUCE_TOKEN.decimals)} SAUCE`,
          expectedOutUnits: liveQuote.expectedSauceOut.toString(),
          quotedAtMs: liveQuote.quotedAtMs,
        },
        minOut: `${formatUnits(minOut, SAUCE_TOKEN.decimals)} SAUCE (${minOut.toString()} units)`,
        estimatedFeeHbar: sim.estimatedFeeHbar,
        feeCeilingHbar: effectiveFeeCeilingHbar,
        simulationSucceeded: sim.succeeded,
        estimatedGas: sim.estimatedGas,
        expiryIso: new Date(existingIntent.expiryMs).toISOString(),
        provenanceSummary,
        signingCalls: 0,
        broadcastCalls: 0,
      };
    }

    // 4. Execution path: MOCK_SETTLEMENT (default) or gated --live-testnet
    let activeRunner = runner;
    let settlementMode: 'MOCK_SETTLEMENT' | 'LIVE_HEDERA_TESTNET' =
      'MOCK_SETTLEMENT';
    let beforeSauceUnitsForClaim: string | undefined;

    if (args.liveTestnet) {
      let liveSigner = options.liveSigner;
      let liveSubmitter = options.liveSubmitter;
      const liveClient = client ?? createHederaTestnetClient();
      const beforeStatus = await fetchMirrorAccountStatus(OPERATOR_RECIPIENT_ID);
      const beforeSauceUnits = BigInt(beforeStatus.sauceBalanceUnits ?? '0');
      beforeSauceUnitsForClaim = beforeSauceUnits.toString();

      if (!liveSigner || !liveSubmitter) {
        const { LiveHederaSwapSigner, LiveHederaSwapSubmitter } = await import(
          '../testnet/liveAdapter.js'
        );
        const gasLimit = (BigInt(sim.estimatedGas!) * 110n) / 100n;
        const gasPriceWei = BigInt(sim.gasPriceWei!);
        const feeCeilingWei = parseDecimalToUnits(args.feeCeilingHbar, 18);

        liveSigner =
          liveSigner ??
          new LiveHederaSwapSigner({
            client: liveClient,
            expectedRecipientEvm: OPERATOR_RECIPIENT_EVM,
            gasLimit,
            gasPriceWei,
            feeCeilingWei,
          });
        liveSubmitter =
          liveSubmitter ??
          new LiveHederaSwapSubmitter({
            client: liveClient,
            accountId: OPERATOR_RECIPIENT_ID,
            beforeSauceUnits,
            minOutUnits: minOut,
          });
      }

      activeRunner = new IntentLifecycleRunner(
        store,
        {
          async signSwap(p) {
            signingCalls += 1;
            return liveSigner!.signSwap(p);
          },
        },
        {
          async broadcast(p) {
            broadcastCalls += 1;
            return liveSubmitter!.broadcast(p);
          },
          async reconcile(txHash, expectedBefore) {
            return liveSubmitter!.reconcile(txHash, expectedBefore);
          },
        },
        {
          trustedSources: [
            'demo-replay-saucerswap-feed',
            'hedera-status-feed',
            'operator-reviewed',
          ],
          mode: 'LIVE',
          clock,
        }
      );
      settlementMode = 'LIVE_HEDERA_TESTNET';
    }

    const res = await activeRunner.reevaluateWithOperatorClearance(
      args.intentId,
      {
        quote: {
          expectedOutUnits: liveQuote.expectedSauceOut.toString(),
          minOutUnits: minOut.toString(),
          quotedAtMs: liveQuote.quotedAtMs,
          estimatedFeeHbar: sim.estimatedFeeHbar ?? '0.30',
        },
        beforeSauceUnits: beforeSauceUnitsForClaim,
        modelDecision: {
          recommendation: modelRes.recommendation,
        },
        provenanceLabel: op.label,
        stepLabel: 'REEVALUATE_OPERATOR_CLEARANCE',
        clock,
        ...(options.clock ? {} : { nowMs: Math.max(nowMs, liveQuote.quotedAtMs) }),
      }
    );

    return {
      command: 'reevaluate',
      sqliteDbPath: dbPath,
      settlementMode,
      intentId: args.intentId,
      status: res.status,
      state: res.intent.state,
      txHash: res.intent.txHash,
      nonce: res.intent.nonce,
      policyReasons: res.intent.policyReasons,
      groq: {
        model: modelName,
        valid: modelRes.valid,
        recommendation: modelRes.recommendation,
        citations: modelRes.parsed?.supportingText ?? [],
        latencyMs: modelRes.latencyMs,
      },
      liveHederaQuoteAndSimulation: {
        chainId: liveQuote.chainId,
        router: SAUCERSWAP_V1_ROUTER.accountId,
        expectedSauceOut: `${formatUnits(liveQuote.expectedSauceOut, SAUCE_TOKEN.decimals)} SAUCE`,
        minOut: `${formatUnits(minOut, SAUCE_TOKEN.decimals)} SAUCE`,
        simulationSucceeded: sim.succeeded,
        estimatedGas: sim.estimatedGas,
        estimatedFeeHbar: sim.estimatedFeeHbar,
        feeLimitHbar: existingIntent.feeLimitHbar,
      },
      provenanceSummary,
      signingCalls,
      broadcastCalls,
    };
  } finally {
    store.close();
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runIntentOperatorCli()
    .then((output) => {
      console.log(JSON.stringify(output, null, 2));
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
