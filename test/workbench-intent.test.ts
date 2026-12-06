import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { QuoteResult, SimulationResult } from '../src/adapters/hedera.js';
import {
  OFFICIAL_HEDERA_STATUS_LABEL,
  type HederaStatusFetchResult,
} from '../src/adapters/hederaStatus.js';
import type { ModelTransport } from '../src/adapters/model.js';
import {
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../src/preflight/constants.js';
import { createWorkbenchServer } from '../src/web/server.js';
import {
  WORKBENCH_INTENT_ID,
  type WorkbenchIntentView,
} from '../src/web/workbenchIntent.js';

const BASE_NOW_MS = 1_796_600_000_000;

const MOCK_QUOTE: QuoteResult = {
  chainId: 296,
  routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
  path: [WHBAR_TOKEN.evmAddress, SAUCE_TOKEN.evmAddress],
  tinybarsIn: 10_000_000n,
  expectedSauceOut: 5_517_511n,
  quotedAtMs: BASE_NOW_MS,
};

const MOCK_SIMULATION: SimulationResult = {
  attempted: true,
  supported: true,
  succeeded: true,
  simulatedAmounts: ['10000000', '5517511'],
  estimatedGas: '154699',
  gasPriceWei: '1790000000000',
  estimatedFeeWeibars: '276911210000000000',
  estimatedFeeHbar: '0.276911210000000000',
  reason: 'OK',
};

const MOCK_STATUS: HederaStatusFetchResult = {
  ok: true,
  provenanceLabel: OFFICIAL_HEDERA_STATUS_LABEL,
  sourceUrl: 'https://status.hedera.com/api/v2/summary.json',
  fetchedAtIso: new Date(BASE_NOW_MS).toISOString(),
  affectedScope: 'network-wide',
  routeSpecificScope: 'missing',
  routeSpecificClearancePresent: false,
  missingEvidence:
    'SaucerSwap V1 Testnet (0.0.19264) route-specific clearance is not published by status.hedera.com',
  overallStatus: {
    indicator: 'none',
    description: 'All Systems Operational',
  },
  testnetComponents: [],
  recentIncidents: [],
  notices: [],
  error: null,
};

const MOCK_TRANSPORT: ModelTransport = {
  async complete() {
    return JSON.stringify({
      recommendation: 'EXECUTE',
      relevantNoticeIds: ['demo-replay-inc-1-rev3'],
      affectedRoute: 'SaucerSwap V1 Testnet WHBAR -> SAUCE',
      incidentStatus: 'Resolved',
      clearedScope: 'SaucerSwap V1 Testnet',
      supportingText: [
        'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
      ],
    });
  },
};

describe('Workbench Persistent Pending Purchase (read-only, offline)', () => {
  let tmpDir: string;
  let dbPath: string;
  let server: http.Server | null = null;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hedera-wb-intent-'));
    dbPath = path.join(tmpDir, 'workbench-intent.sqlite');
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function startServer(nowMs: number = BASE_NOW_MS): Promise<string> {
    server = createWorkbenchServer({
      workbenchDbPath: dbPath,
      modelTransport: MOCK_TRANSPORT,
      quoteFetcher: async () => MOCK_QUOTE,
      simulator: async () => MOCK_SIMULATION,
      statusFetcher: async () => MOCK_STATUS,
      nowFn: () => nowMs,
    });
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  async function stopServer(): Promise<void> {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  }

  it('persists HELD on start, survives server restart, stays HELD on empty/pasted/network, moves to READY_FOR_REVIEW once, and ignores duplicates', async () => {
    const baseUrl1 = await startServer(BASE_NOW_MS);

    // 1. Start demo purchase -> HELD
    const startRes = await fetch(`${baseUrl1}/api/workbench-intent/start`, {
      method: 'POST',
    });
    assert.equal(startRes.status, 200);
    const started = (await startRes.json()) as WorkbenchIntentView;
    assert.equal(started.intentId, WORKBENCH_INTENT_ID);
    assert.equal(started.status, 'HELD');
    assert.equal(started.activeIncidentId, 'DEMO-INC-V1-001');
    assert.equal(started.txHash, null);
    assert.equal(started.timeline.length, 2);

    // 2. Simulate server restart on the same SQLite DB
    await stopServer();
    const baseUrl2 = await startServer(BASE_NOW_MS + 10_000);

    const reloadRes = await fetch(`${baseUrl2}/api/workbench-intent`);
    assert.equal(reloadRes.status, 200);
    const reloaded = (await reloadRes.json()) as WorkbenchIntentView;
    assert.equal(reloaded.intentId, WORKBENCH_INTENT_ID);
    assert.equal(reloaded.status, 'HELD');
    assert.equal(reloaded.timeline.length, 2);

    // 3. Empty, pasted, and network updates all leave HELD with txHash: null
    for (const body of [
      { kind: 'empty' },
      { kind: 'pasted', text: 'SaucerSwap V1 swaps restored (pasted)' },
      { kind: 'network' },
    ]) {
      const res = await fetch(`${baseUrl2}/api/workbench-intent/evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200);
      const view = (await res.json()) as WorkbenchIntentView;
      assert.equal(view.status, 'HELD');
      assert.equal(view.txHash, null);
    }

    // 4. Operator replay -> READY_FOR_REVIEW (txHash: null)
    const replayRes = await fetch(`${baseUrl2}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'operator_replay' }),
    });
    assert.equal(replayRes.status, 200);
    const ready = (await replayRes.json()) as WorkbenchIntentView;
    assert.equal(ready.status, 'READY_FOR_REVIEW');
    assert.equal(ready.advisoryCleared, true);
    assert.equal(ready.activeIncidentId, null);
    assert.equal(ready.txHash, null);
    assert.equal(ready.expectedSauceOut, '5.517511 SAUCE');
    assert.match(ready.estimatedFeeHbar ?? '', /0\.27691121/);
    const timelineLenAfterReady = ready.timeline.length;

    // 5. Duplicate operator replay -> duplicateIgnored: true, zero new timeline transition
    const dupRes = await fetch(`${baseUrl2}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'operator_replay' }),
    });
    assert.equal(dupRes.status, 200);
    const dup = (await dupRes.json()) as WorkbenchIntentView;
    assert.equal(dup.status, 'READY_FOR_REVIEW');
    assert.equal(dup.duplicateIgnored, true);
    assert.equal(dup.timeline.length, timelineLenAfterReady);
    assert.equal(dup.txHash, null);
  });

  it('stays HELD on expired clearance and on provider failure with txHash: null', async () => {
    const baseUrl = await startServer(BASE_NOW_MS);

    await fetch(`${baseUrl}/api/workbench-intent/start`, { method: 'POST' });

    // Expired clearance (ttlMs: 0)
    const expRes = await fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'operator_replay', ttlMs: 0 }),
    });
    assert.equal(expRes.status, 200);
    const expView = (await expRes.json()) as WorkbenchIntentView;
    assert.equal(expView.status, 'HELD');
    assert.equal(expView.txHash, null);
    assert.equal(expView.errorReason, 'CLEARANCE_EXPIRED');

    // Provider failure (simulateFailure: true)
    const failRes = await fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'operator_replay', simulateFailure: true }),
    });
    assert.equal(failRes.status, 200);
    const failView = (await failRes.json()) as WorkbenchIntentView;
    assert.equal(failView.status, 'HELD');
    assert.equal(failView.modelUnavailable, true);
    assert.match(failView.errorReason ?? '', /GROQ_RATE_LIMIT/);
    assert.equal(failView.txHash, null);
  });
});
