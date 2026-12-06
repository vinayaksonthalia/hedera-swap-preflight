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
      const s = server;
      server = null;
      await new Promise<void>((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections?.();
      });
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function startServer(
    nowFn: () => number = () => BASE_NOW_MS,
    overrides?: {
      modelTransport?: ModelTransport;
      quoteFetcher?: () => Promise<QuoteResult>;
      simulator?: () => Promise<SimulationResult>;
    }
  ): Promise<string> {
    server = createWorkbenchServer({
      workbenchDbPath: dbPath,
      modelTransport: overrides?.modelTransport ?? MOCK_TRANSPORT,
      quoteFetcher: overrides?.quoteFetcher ?? (async () => MOCK_QUOTE),
      simulator: overrides?.simulator ?? (async () => MOCK_SIMULATION),
      statusFetcher: async () => MOCK_STATUS,
      nowFn,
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
    const baseUrl1 = await startServer(() => BASE_NOW_MS);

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
    const baseUrl2 = await startServer(() => BASE_NOW_MS + 10_000);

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
    const baseUrl = await startServer(() => BASE_NOW_MS);

    await fetch(`${baseUrl}/api/workbench-intent/start`, { method: 'POST' });

    // Expired clearance (simulateExpired: true)
    const expRes = await fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'operator_replay', simulateExpired: true }),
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

  it('returns HELD on GET reload and server restart when READY_FOR_REVIEW naturally expires (zero DB writes), and blocks duplicate refresh', async () => {
    let clockMs = BASE_NOW_MS;
    const baseUrl1 = await startServer(() => clockMs);

    await fetch(`${baseUrl1}/api/workbench-intent/start`, { method: 'POST' });
    const readyRes = await fetch(`${baseUrl1}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'operator_replay',
        ttlMs: 999_999_999, // Client-supplied ttlMs must be ignored
      }),
    });
    const readyView = (await readyRes.json()) as WorkbenchIntentView;
    assert.equal(readyView.status, 'READY_FOR_REVIEW');
    const timelineLen = readyView.timeline.length;
    const mtimeBeforeGet = fs.statSync(dbPath).mtimeMs;

    // 1. Advance clock past quote TTL (30s) -> GET reload returns HELD with QUOTE_EXPIRED and zero DB writes
    clockMs = BASE_NOW_MS + 35_000;
    const reloadRes = await fetch(`${baseUrl1}/api/workbench-intent`);
    const reloadView = (await reloadRes.json()) as WorkbenchIntentView;
    assert.equal(reloadView.status, 'HELD');
    assert.equal(reloadView.stalePreflight, true);
    assert.equal(reloadView.staleReason, 'QUOTE_EXPIRED');
    assert.ok(reloadView.recoveryAction);
    assert.equal(reloadView.timeline.length, timelineLen);
    assert.equal(fs.statSync(dbPath).mtimeMs, mtimeBeforeGet);

    // 2. Server restart with clock past clearance TTL (5m) -> returns HELD with CLEARANCE_EXPIRED
    await stopServer();
    clockMs = BASE_NOW_MS + 310_000;
    const baseUrl2 = await startServer(() => clockMs);
    const restartRes = await fetch(`${baseUrl2}/api/workbench-intent`);
    const restartView = (await restartRes.json()) as WorkbenchIntentView;
    assert.equal(restartView.status, 'HELD');
    assert.equal(restartView.stalePreflight, true);
    assert.equal(restartView.staleReason, 'CLEARANCE_EXPIRED');
    assert.equal(restartView.timeline.length, timelineLen);

    // 3. Duplicate operator_replay must NEVER refresh expired evidence
    const dupRes = await fetch(`${baseUrl2}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'operator_replay' }),
    });
    const dupView = (await dupRes.json()) as WorkbenchIntentView;
    assert.equal(dupView.status, 'HELD');
    assert.equal(dupView.stalePreflight, true);
    assert.equal(dupView.staleReason, 'CLEARANCE_EXPIRED');
  });

  it('does not persist READY_FOR_REVIEW when clock expires during in-flight preflight, and aborts if demo restarts mid-flight', async () => {
    let clockMs = BASE_NOW_MS;
    const advancingQuoteFetcher = async (): Promise<QuoteResult> => {
      const q = { ...MOCK_QUOTE, quotedAtMs: clockMs };
      clockMs += 40_000; // Advance past 30s quote age during in-flight async work
      return q;
    };

    const baseUrl1 = await startServer(() => clockMs, {
      quoteFetcher: advancingQuoteFetcher,
    });
    await fetch(`${baseUrl1}/api/workbench-intent/start`, { method: 'POST' });

    const evalRes = await fetch(`${baseUrl1}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'operator_replay' }),
    });
    const evalView = (await evalRes.json()) as WorkbenchIntentView;
    assert.equal(evalView.status, 'HELD');
    assert.equal(evalView.stalePreflight, true);
    assert.equal(evalView.staleReason, 'QUOTE_EXPIRED');
    assert.equal(evalView.advisoryCleared, false);

    // Demo restart while slow operator_replay is in flight
    await stopServer();
    clockMs = BASE_NOW_MS + 100_000;
    let resolveSlowModel!: (value: string) => void;
    const slowModelPromise = new Promise<string>((resolve) => {
      resolveSlowModel = resolve;
    });
    const slowTransport: ModelTransport = {
      complete: () => slowModelPromise,
    };

    const baseUrl2 = await startServer(() => clockMs, {
      modelTransport: slowTransport,
    });
    await fetch(`${baseUrl2}/api/workbench-intent/start`, { method: 'POST' });

    const slowReq = fetch(`${baseUrl2}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'operator_replay' }),
    });

    // Give slowReq a moment to enter modelTransport.complete, then restart demo
    await new Promise((r) => setTimeout(r, 20));
    clockMs += 1000;
    const restartRes = await fetch(`${baseUrl2}/api/workbench-intent/start`, {
      method: 'POST',
    });
    assert.equal(restartRes.status, 200);

    // Now resolve the old slow model call
    resolveSlowModel(
      JSON.stringify({
        recommendation: 'EXECUTE',
        relevantNoticeIds: ['demo-replay-inc-1-rev3'],
        affectedRoute: 'SaucerSwap V1 Testnet WHBAR -> SAUCE',
        incidentStatus: 'Resolved',
        clearedScope: 'SaucerSwap V1 Testnet',
        supportingText: [
          'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        ],
      })
    );
    const slowView = (await (await slowReq).json()) as WorkbenchIntentView;
    assert.equal(slowView.status, 'HELD');
    assert.equal(slowView.staleReason, 'STALE_PURCHASE_SUPERSEDED');

    // Verify the newly started HELD demo was NOT overwritten
    const afterRes = await fetch(`${baseUrl2}/api/workbench-intent`);
    const afterView = (await afterRes.json()) as WorkbenchIntentView;
    assert.equal(afterView.status, 'HELD');
    assert.equal(afterView.activeIncidentId, 'DEMO-INC-V1-001');
    assert.equal(afterView.advisoryCleared, false);
  });

  it('tracks two independent holds across restart, requires both cleared for READY_FOR_REVIEW, rejects stale/untrusted, and reverts on newer hold', async () => {
    const baseUrl1 = await startServer(() => BASE_NOW_MS);

    // 1. Start two-incident demo -> HELD with both open
    const startRes = await fetch(`${baseUrl1}/api/workbench-intent/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: 'two_incidents' }),
    });
    assert.equal(startRes.status, 200);
    const started = (await startRes.json()) as WorkbenchIntentView;
    assert.equal(started.status, 'HELD');
    assert.deepEqual(started.activeIncidentIds, [
      'DEMO-INC-V1-001',
      'DEMO-INC-V1-002',
    ]);
    assert.deepEqual(started.clearedIncidentIds, []);
    assert.equal(started.txHash, null);

    // 2. Resolve incident 1 -> still HELD with DEMO-INC-V1-002 open
    const res1 = await fetch(`${baseUrl1}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_1' }),
    });
    const view1 = (await res1.json()) as WorkbenchIntentView;
    assert.equal(view1.status, 'HELD');
    assert.deepEqual(view1.clearedIncidentIds, ['DEMO-INC-V1-001']);
    assert.deepEqual(view1.activeIncidentIds, ['DEMO-INC-V1-002']);
    assert.equal(view1.txHash, null);

    // 3. Server restart reloads exact same partial-resolution HELD state
    await stopServer();
    const baseUrl2 = await startServer(() => BASE_NOW_MS + 5_000);
    const reloadRes = await fetch(`${baseUrl2}/api/workbench-intent`);
    const reloaded = (await reloadRes.json()) as WorkbenchIntentView;
    assert.equal(reloaded.status, 'HELD');
    assert.deepEqual(reloaded.clearedIncidentIds, ['DEMO-INC-V1-001']);
    assert.deepEqual(reloaded.activeIncidentIds, ['DEMO-INC-V1-002']);

    // 4. Older/duplicate revision or untrusted paste cannot clear DEMO-INC-V1-002
    const staleRevRes = await fetch(`${baseUrl2}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_2', revision: 1 }),
    });
    const staleRevView = (await staleRevRes.json()) as WorkbenchIntentView;
    assert.equal(staleRevView.status, 'HELD');
    assert.equal(staleRevView.errorReason, 'STALE_OR_DUPLICATE_REVISION');
    assert.deepEqual(staleRevView.activeIncidentIds, ['DEMO-INC-V1-002']);

    const pasteRes = await fetch(`${baseUrl2}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'pasted', text: 'All clear (untrusted)' }),
    });
    const pasteView = (await pasteRes.json()) as WorkbenchIntentView;
    assert.equal(pasteView.status, 'HELD');

    // 5. Resolve incident 2 -> READY_FOR_REVIEW
    const res2 = await fetch(`${baseUrl2}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_2' }),
    });
    const readyView = (await res2.json()) as WorkbenchIntentView;
    assert.equal(readyView.status, 'READY_FOR_REVIEW');
    assert.deepEqual(readyView.clearedIncidentIds, [
      'DEMO-INC-V1-001',
      'DEMO-INC-V1-002',
    ]);
    assert.deepEqual(readyView.activeIncidentIds, []);
    assert.equal(readyView.txHash, null);

    // 6. Newer hold (DEMO-INC-V1-003) immediately invalidates readiness back to HELD
    const holdRes = await fetch(`${baseUrl2}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'new_hold' }),
    });
    const heldAgain = (await holdRes.json()) as WorkbenchIntentView;
    assert.equal(heldAgain.status, 'HELD');
    assert.deepEqual(heldAgain.activeIncidentIds, ['DEMO-INC-V1-003']);
    assert.equal(heldAgain.advisoryCleared, false);
    assert.equal(heldAgain.txHash, null);
  });

  it('blocks in-flight resolve_incident_2 from overwriting a newer DEMO-INC-V1-003 hold', async () => {
    let simEntered!: () => void;
    const simEnteredPromise = new Promise<void>((r) => {
      simEntered = r;
    });
    let resolveSim!: (val: SimulationResult) => void;
    const simGate = new Promise<SimulationResult>((r) => {
      resolveSim = r;
    });

    const baseUrl = await startServer(() => BASE_NOW_MS, {
      simulator: async () => {
        simEntered();
        return simGate;
      },
    });

    await fetch(`${baseUrl}/api/workbench-intent/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: 'two_incidents' }),
    });
    await fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_1' }),
    });

    const inFlightPromise = fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_2' }),
    });

    await simEnteredPromise;

    // Superseding newer hold arrives while resolve_incident_2 is mid-simulation
    const holdRes = await fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'new_hold' }),
    });
    const holdView = (await holdRes.json()) as WorkbenchIntentView;

    resolveSim(MOCK_SIMULATION);
    const supersededRes = await inFlightPromise;
    const supersededView = (await supersededRes.json()) as WorkbenchIntentView;

    assert.equal(holdView.status, 'HELD');
    assert.deepEqual(holdView.activeIncidentIds, [
      'DEMO-INC-V1-002',
      'DEMO-INC-V1-003',
    ]);
    assert.equal(supersededView.superseded, true);
    assert.equal(supersededView.staleReason, 'ADVISORY_STATE_SUPERSEDED');
    assert.equal(supersededView.status, 'HELD');
    assert.deepEqual(supersededView.activeIncidentIds, [
      'DEMO-INC-V1-002',
      'DEMO-INC-V1-003',
    ]);

    const reloadRes = await fetch(`${baseUrl}/api/workbench-intent`);
    const reloaded = (await reloadRes.json()) as WorkbenchIntentView;
    assert.equal(reloaded.status, 'HELD');
    assert.deepEqual(reloaded.activeIncidentIds, [
      'DEMO-INC-V1-002',
      'DEMO-INC-V1-003',
    ]);
    assert.equal(
      reloaded.timeline.some(
        (t) => t.stepLabel === 'OPERATOR_REPLAY_READY_FOR_REVIEW'
      ),
      false
    );
  });

  it('prevents a late failing request from overwriting a superseding READY_FOR_REVIEW state', async () => {
    let callCount = 0;
    let simEntered!: () => void;
    const simEnteredPromise = new Promise<void>((r) => {
      simEntered = r;
    });
    let rejectSim!: (err: Error) => void;
    const simGate = new Promise<SimulationResult>((_resolve, reject) => {
      rejectSim = reject;
    });

    const baseUrl = await startServer(() => BASE_NOW_MS, {
      simulator: async () => {
        callCount += 1;
        if (callCount === 1) {
          simEntered();
          return simGate;
        }
        return MOCK_SIMULATION;
      },
    });

    await fetch(`${baseUrl}/api/workbench-intent/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: 'two_incidents' }),
    });
    await fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_1' }),
    });

    const lateFailPromise = fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_2' }),
    });

    await simEnteredPromise;

    // Superseding resolve_incident_2 succeeds before the paused request fails
    const supersedingRes = await fetch(
      `${baseUrl}/api/workbench-intent/evaluate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'resolve_incident_2' }),
      }
    );
    const readyView = (await supersedingRes.json()) as WorkbenchIntentView;

    // Now the older in-flight request fails
    rejectSim(new Error('late simulated rpc timeout'));
    const lateFailRes = await lateFailPromise;
    const lateFailView = (await lateFailRes.json()) as WorkbenchIntentView;

    assert.equal(readyView.status, 'READY_FOR_REVIEW');
    const timelineLenBefore = readyView.timeline.length;
    const stateVersionBefore = readyView.stateVersion;

    assert.equal(lateFailView.superseded, true);
    assert.equal(lateFailView.staleReason, 'ADVISORY_STATE_SUPERSEDED');

    const reloadRes = await fetch(`${baseUrl}/api/workbench-intent`);
    const reloaded = (await reloadRes.json()) as WorkbenchIntentView;
    assert.equal(reloaded.status, 'READY_FOR_REVIEW');
    assert.equal(reloaded.stateVersion, stateVersionBefore);
    assert.equal(reloaded.timeline.length, timelineLenBefore);
  });

  it('persists dual-clearance evidence for both incidents across GET /api/workbench-intent reload and ignores duplicate resolve', async () => {
    const baseUrl = await startServer(() => BASE_NOW_MS);

    await fetch(`${baseUrl}/api/workbench-intent/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: 'two_incidents' }),
    });
    await fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_1' }),
    });
    const res2 = await fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_2' }),
    });
    const readyView = (await res2.json()) as WorkbenchIntentView;
    assert.equal(readyView.status, 'READY_FOR_REVIEW');

    // Duplicate resolve_incident_1 must not revert READY_FOR_REVIEW
    const dupRes = await fetch(`${baseUrl}/api/workbench-intent/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'resolve_incident_1' }),
    });
    const dupView = (await dupRes.json()) as WorkbenchIntentView;
    assert.equal(dupView.status, 'READY_FOR_REVIEW');
    assert.equal(dupView.duplicateIgnored, true);

    const reloadRes = await fetch(`${baseUrl}/api/workbench-intent`);
    const reloaded = (await reloadRes.json()) as WorkbenchIntentView;
    assert.equal(reloaded.status, 'READY_FOR_REVIEW');
    assert.equal(reloaded.clearedEvidences.length, 2);
    assert.deepEqual(
      reloaded.clearedEvidences.map((e) => ({
        incidentId: e.incidentId,
        revision: e.revision,
        noticeId: e.noticeId,
      })),
      [
        {
          incidentId: 'DEMO-INC-V1-001',
          revision: 2,
          noticeId: 'WORKBENCH-REPLAY-CLEARANCE-001',
        },
        {
          incidentId: 'DEMO-INC-V1-002',
          revision: 2,
          noticeId: 'WORKBENCH-REPLAY-CLEARANCE-002',
        },
      ]
    );
    assert.match(reloaded.evidence ?? '', /DEMO-INC-V1-001/);
    assert.match(reloaded.evidence ?? '', /DEMO-INC-V1-002/);
  });
});
