import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_INTENT_DB_PATH,
  IntentLifecycleRunner,
  IntentStore,
} from '../testnet/intentStore.js';
import type {
  BroadcastResult,
  ReconcileResult,
  SwapSigner,
  SwapSubmitter,
} from '../testnet/runner.js';
import {
  buildDemoReplaySteps,
  DEMO_PROVENANCE_LABEL,
} from '../../test/fixtures/demo-replay.js';

export const DEMO_INTENT_ID = 'intent-v1-hbar-sauce-01';
export const DEMO_SETTLEMENT_MODE = 'MOCK_SETTLEMENT' as const;
const MOCK_TX_HASH =
  '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

export interface RunIntentDemoOptions {
  dbPath?: string;
  nowMs?: number;
}

export async function runIntentDemoCli(
  options: RunIntentDemoOptions = {}
): Promise<Record<string, unknown>> {
  const dbPath = options.dbPath ?? DEFAULT_INTENT_DB_PATH;
  const baseNowMs = options.nowMs ?? Date.parse('2026-12-06T04:00:00Z');
  const expiryMs = baseNowMs + 60 * 60 * 1000;

  // Isolate demo DB for a clean repeatable timeline demonstration
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(`${dbPath}${suffix}`)) {
      fs.rmSync(`${dbPath}${suffix}`);
    }
  }

  let totalSigningCalls = 0;
  let totalBroadcastCalls = 0;

  const makeMockSigner = (): SwapSigner => ({
    async signSwap() {
      totalSigningCalls += 1;
      return { txHash: MOCK_TX_HASH, nonce: 1 };
    },
  });

  const makeMockSubmitter = (): SwapSubmitter => ({
    async broadcast(): Promise<BroadcastResult> {
      totalBroadcastCalls += 1;
      return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
    },
    async reconcile(): Promise<ReconcileResult> {
      return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
    },
  });

  const [step1Replay, step2Replay] = buildDemoReplaySteps({
    occurrenceKey: DEMO_INTENT_ID,
    nowMs: baseNowMs,
    deadlineSeconds: 3600,
  });

  // --- Process Run 1: Create intent & hold on partial V2-only clearance ---
  const store1 = new IntentStore(dbPath);
  const runner1 = new IntentLifecycleRunner(
    store1,
    makeMockSigner(),
    makeMockSubmitter()
  );

  const created = runner1.createIntent({
    intentId: DEMO_INTENT_ID,
    amountHbar: '0.1',
    recipient: '0.0.11745810',
    feeLimitHbar: '2.5',
    expiryMs,
    provenanceLabel: DEMO_PROVENANCE_LABEL,
    nowMs: baseNowMs,
  });

  const step1Res = await runner1.processAdvisoryUpdate(DEMO_INTENT_ID, {
    notices: step1Replay.evaluationInput.notices,
    provenanceLabel: DEMO_PROVENANCE_LABEL,
    stepLabel: 'STEP_2_PARTIAL_V2_CLEARANCE_HOLD',
    quote: {
      expectedOutUnits: '5554399',
      minOutUnits: '5498855',
      quotedAtMs: baseNowMs,
      estimatedFeeHbar: '0.30',
    },
    modelDecision: { recommendation: 'HOLD' },
    nowMs: baseNowMs + 1000,
  });
  store1.close();

  // --- Simulated Process Restart: Brand-new IntentStore & Runner on same SQLite DB ---
  const store2 = new IntentStore(dbPath);
  const runner2 = new IntentLifecycleRunner(
    store2,
    makeMockSigner(),
    makeMockSubmitter()
  );

  const reloadedBeforeResume = store2.getIntent(DEMO_INTENT_ID);
  const step2NowMs = baseNowMs + 10_000;
  const [, step2ReplayFresh] = buildDemoReplaySteps({
    occurrenceKey: DEMO_INTENT_ID,
    nowMs: step2NowMs,
    deadlineSeconds: 3600,
  });

  const step2Res = await runner2.processAdvisoryUpdate(DEMO_INTENT_ID, {
    notices: step2ReplayFresh.evaluationInput.notices,
    provenanceLabel: DEMO_PROVENANCE_LABEL,
    stepLabel: 'STEP_3_RESTART_MATCHING_V1_EXECUTE',
    quote: {
      expectedOutUnits: '5554399',
      minOutUnits: '5498855',
      quotedAtMs: step2NowMs,
      estimatedFeeHbar: '0.30',
    },
    modelDecision: { recommendation: 'EXECUTE' },
    nowMs: step2NowMs,
  });
  store2.close();

  // --- Simulated Second Restart / Duplicate Update -> ALREADY_CONFIRMED, 0 extra calls ---
  const store3 = new IntentStore(dbPath);
  const runner3 = new IntentLifecycleRunner(
    store3,
    makeMockSigner(),
    makeMockSubmitter()
  );
  const dupRes = await runner3.processAdvisoryUpdate(DEMO_INTENT_ID, {
    notices: step2Replay.evaluationInput.notices,
    provenanceLabel: DEMO_PROVENANCE_LABEL,
    stepLabel: 'STEP_4_DUPLICATE_REPLAY_IGNORED',
    quote: {
      expectedOutUnits: '5554399',
      minOutUnits: '5498855',
      quotedAtMs: step2NowMs + 5000,
      estimatedFeeHbar: '0.30',
    },
    modelDecision: { recommendation: 'EXECUTE' },
    nowMs: step2NowMs + 5000,
  });
  const finalTimeline = store3.getTimeline(DEMO_INTENT_ID);
  store3.close();

  return {
    mode: 'INTENT_LIFECYCLE_DEMO',
    provenanceLabel: DEMO_PROVENANCE_LABEL,
    settlementMode: DEMO_SETTLEMENT_MODE,
    sqliteDbPath: dbPath,
    intentId: DEMO_INTENT_ID,
    totalSigningCalls,
    totalBroadcastCalls,
    steps: {
      createdState: created.state,
      afterPartialClearance: {
        status: step1Res.status,
        state: step1Res.intent.state,
        signingCalls: step1Res.signingCalls,
      },
      reloadedStateAfterRestart: reloadedBeforeResume?.state ?? null,
      afterMatchingClearance: {
        status: step2Res.status,
        state: step2Res.intent.state,
        txHash: step2Res.intent.txHash,
        signingCalls: step2Res.signingCalls,
        broadcastCalls: step2Res.broadcastCalls,
      },
      afterDuplicateRestart: {
        status: dupRes.status,
        state: dupRes.intent.state,
        signingCalls: dupRes.signingCalls,
        broadcastCalls: dupRes.broadcastCalls,
      },
    },
    timeline: finalTimeline,
  };
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runIntentDemoCli()
    .then((output) => {
      console.log(JSON.stringify(output, null, 2));
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
