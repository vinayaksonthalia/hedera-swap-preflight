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

export const OBSERVE_STATUS_DB_PATH = '.observe-status.sqlite';
export const OBSERVE_STATUS_INTENT_ID = 'observe-status-v1-hbar-sauce-01';

export interface RunObserveStatusOptions {
  dbPath?: string;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  resetDb?: boolean;
}

export async function runObserveStatusCli(
  options: RunObserveStatusOptions = {}
): Promise<Record<string, unknown>> {
  const dbPath = options.dbPath ?? OBSERVE_STATUS_DB_PATH;
  const nowMs = options.nowMs ?? Date.now();
  const expiryMs = nowMs + 3_600_000;

  if (options.resetDb !== false) {
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${dbPath}${suffix}`)) {
        fs.rmSync(`${dbPath}${suffix}`);
      }
    }
  }

  let signingCalls = 0;
  let broadcastCalls = 0;

  const mockSigner: SwapSigner = {
    async signSwap() {
      signingCalls += 1;
      return {
        txHash:
          '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
        nonce: 1,
      };
    },
  };

  const mockSubmitter: SwapSubmitter = {
    async broadcast(): Promise<BroadcastResult> {
      broadcastCalls += 1;
      return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
    },
    async reconcile(): Promise<ReconcileResult> {
      return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
    },
  };

  const store = new IntentStore(dbPath);
  try {
    const runner = new IntentLifecycleRunner(store, mockSigner, mockSubmitter, {
      trustedSources: ['demo-replay-saucerswap-feed', 'hedera-status-feed'],
    });

    // 1. Seed an active SaucerSwap V1 route hold
    runner.createIntent({
      intentId: OBSERVE_STATUS_INTENT_ID,
      expiryMs,
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      nowMs,
    });

    const initialHoldNotice: AdvisoryNotice = {
      noticeId: 'observe-hold-v1-rev2',
      incidentId: 'DEMO-INC-V1-001',
      revision: 2,
      publishedAtIso: new Date(nowMs - 120_000).toISOString(),
      sourceId: 'demo-replay-saucerswap-feed',
      provenance: 'adapted',
      title: 'Partial update: SaucerSwap V2-only clearance',
      body: 'SaucerSwap V2 swaps on Hedera Testnet are restored; V1 swap routing on 0.0.19264 remains under investigation.',
    };

    const quote = {
      expectedOutUnits: '5554399',
      minOutUnits: '5498855',
      quotedAtMs: nowMs,
      estimatedFeeHbar: '0.30',
    };

    await runner.processAdvisoryUpdate(OBSERVE_STATUS_INTENT_ID, {
      notices: [initialHoldNotice],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      stepLabel: 'SEED_ACTIVE_V1_ROUTE_HOLD',
      quote,
      modelDecision: { recommendation: 'HOLD' },
      nowMs: nowMs + 1000,
    });

    // 2. Fetch official status.hedera.com (read-only) and evaluate against the active hold
    const statusResult: HederaStatusFetchResult =
      await fetchOfficialHederaStatus({
        fetchImpl: options.fetchImpl,
        nowMs: nowMs + 2000,
      });

    const evalRes = await runner.processAdvisoryUpdate(
      OBSERVE_STATUS_INTENT_ID,
      {
        notices: statusResult.notices,
        provenanceLabel: statusResult.provenanceLabel,
        stepLabel: 'OBSERVE_OFFICIAL_HEDERA_STATUS',
        quote: { ...quote, quotedAtMs: nowMs + 2000 },
        modelDecision: { recommendation: 'EXECUTE' },
        nowMs: nowMs + 2000,
      }
    );

    return {
      mode: 'OBSERVE_ONLY_OFFICIAL_STATUS',
      sqliteDbPath: dbPath,
      intentId: OBSERVE_STATUS_INTENT_ID,
      sourceProvenance: statusResult.provenanceLabel,
      sourceUrl: statusResult.sourceUrl,
      fetchOk: statusResult.ok,
      fetchError: statusResult.error,
      affectedScope: statusResult.affectedScope,
      routeSpecificScope: statusResult.routeSpecificScope,
      routeSpecificClearancePresent: statusResult.routeSpecificClearancePresent,
      missingEvidence: statusResult.missingEvidence,
      overallStatus: statusResult.overallStatus,
      testnetComponents: statusResult.testnetComponents,
      sampleIncidents: statusResult.recentIncidents,
      decision: {
        status: evalRes.status,
        intentState: evalRes.intent.state,
        activeIncidentId: evalRes.intent.activeIncidentId,
        policyReasons: evalRes.intent.policyReasons,
        signingCalls,
        broadcastCalls,
      },
    };
  } finally {
    store.close();
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runObserveStatusCli()
    .then((output) => {
      console.log(JSON.stringify(output, null, 2));
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
