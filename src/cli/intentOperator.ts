import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  fetchOfficialHederaStatus,
  type HederaStatusFetchResult,
} from '../adapters/hederaStatus.js';
import type { AdvisoryNotice } from '../preflight/types.js';
import {
  IntentLifecycleRunner,
  IntentStore,
} from '../testnet/intentStore.js';
import type {
  BroadcastResult,
  ReconcileResult,
  SwapSigner,
  SwapSubmitter,
} from '../testnet/runner.js';

export const OPERATOR_INTENT_DB_PATH = '.intent-operator.sqlite';
export const DEFAULT_OPERATOR_INTENT_ID = 'intent-v1-hbar-sauce-01';
const MOCK_OP_TX_HASH =
  '0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd';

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
  operator?: string;
  source?: string;
  text?: string;
  incidentId: string;
  revision: number;
  timestampIso?: string;
  ttlMs: number;
}

export interface RunIntentOperatorOptions {
  argv?: string[];
  dbPath?: string;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  signer?: SwapSigner;
  submitter?: SwapSubmitter;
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
    incidentId: 'DEMO-INC-V1-001',
    revision: 3,
    ttlMs: 300_000,
  };

  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db' && argv[i + 1]) {
      args.dbPath = argv[++i];
    } else if (a === '--intent-id' && argv[i + 1]) {
      args.intentId = argv[++i];
    } else if (a === '--reset') {
      args.reset = true;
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
    }
  }

  return args;
}

export async function runIntentOperatorCli(
  options: RunIntentOperatorOptions = {}
): Promise<Record<string, unknown>> {
  const args = parseIntentOperatorArgs(options.argv ?? process.argv.slice(2));
  const dbPath = options.dbPath ?? args.dbPath;
  const nowMs = options.nowMs ?? Date.now();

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
    });

    const quote = {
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
        recipient: '0.0.11745810',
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
        quote,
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

      const res = await runner.processAdvisoryUpdate(args.intentId, {
        notices: statusResult.notices,
        provenanceLabel: statusResult.provenanceLabel,
        stepLabel: 'FETCH_OFFICIAL_HEDERA_STATUS',
        quote,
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

      // If --operator is missing, treat as USER_PROVIDED_UNTRUSTED (cannot grant itself trust)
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
          quote,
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
          label: 'OPERATOR_REVIEWED',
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
        provenanceLabel: 'OPERATOR_REVIEWED',
        state: updated.state,
        operatorClearance: updated.operatorClearance,
        signingCalls: 0,
        broadcastCalls: 0,
      };
    }

    // reevaluate
    const res = await runner.reevaluateWithOperatorClearance(args.intentId, {
      quote,
      modelDecision: { recommendation: 'EXECUTE' },
      provenanceLabel: 'OPERATOR_REVIEWED',
      stepLabel: 'REEVALUATE_OPERATOR_CLEARANCE',
      nowMs,
    });

    return {
      command: 'reevaluate',
      sqliteDbPath: dbPath,
      settlementMode: 'MOCK_SETTLEMENT',
      intentId: args.intentId,
      status: res.status,
      state: res.intent.state,
      txHash: res.intent.txHash,
      nonce: res.intent.nonce,
      policyReasons: res.intent.policyReasons,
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
