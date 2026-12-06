import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  IntentLifecycleRunner,
  IntentStore,
} from '../src/testnet/intentStore.js';
import type {
  BroadcastResult,
  ReconcileResult,
  SwapSigner,
  SwapSubmitter,
} from '../src/testnet/runner.js';
import type { AdvisoryNotice } from '../src/preflight/types.js';
import {
  DEMO_INTENT_ID,
  runIntentDemoCli,
} from '../src/cli/intentDemo.js';

const BASE_NOW_MS = Date.parse('2026-12-06T04:00:00Z');
const EXPIRY_MS = BASE_NOW_MS + 3_600_000;
const TX_HASH =
  '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

describe('Persistent Hold & Resume Intent Lifecycle (offline)', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'intent-life-'));
    dbPath = path.join(tmpDir, 'intent-lifecycle.sqlite');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeMocks() {
    let signCalls = 0;
    let broadcastCalls = 0;
    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH, nonce: 1 };
      },
    };
    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
      },
      async reconcile(): Promise<ReconcileResult> {
        return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
      },
    };
    return {
      signer,
      submitter,
      getCounts: () => ({ signCalls, broadcastCalls }),
    };
  }

  it('persists HELD on partial V2 clearance, survives process restart, executes once on matching V1 clearance, and ignores duplicates', async () => {
    const res = await runIntentDemoCli({ dbPath, nowMs: BASE_NOW_MS });
    assert.equal(res.intentId, DEMO_INTENT_ID);
    assert.equal(res.settlementMode, 'MOCK_SETTLEMENT');
    assert.equal(res.totalSigningCalls, 1);
    assert.equal(res.totalBroadcastCalls, 1);

    const steps = res.steps as Record<string, Record<string, unknown>>;
    assert.equal(steps.afterPartialClearance.status, 'HELD');
    assert.equal(steps.afterPartialClearance.signingCalls, 0);
    assert.equal(steps.reloadedStateAfterRestart, 'HELD');
    assert.equal(steps.afterMatchingClearance.status, 'CONFIRMED');
    assert.equal(steps.afterMatchingClearance.signingCalls, 1);
    assert.equal(steps.afterDuplicateRestart.status, 'ALREADY_CONFIRMED');
    assert.equal(steps.afterDuplicateRestart.signingCalls, 0);
    assert.equal(steps.afterDuplicateRestart.broadcastCalls, 0);
  });

  it('keeps intent HELD with 0 sign calls on unrelated, stale, untrusted, and partial updates', async () => {
    const mocks = makeMocks();
    const store = new IntentStore(dbPath);
    const runner = new IntentLifecycleRunner(store, mocks.signer, mocks.submitter);

    runner.createIntent({
      intentId: 'intent-hold-variants',
      expiryMs: EXPIRY_MS,
      nowMs: BASE_NOW_MS,
    });

    const activeV1Hold: AdvisoryNotice = {
      noticeId: 'n-v1-hold',
      incidentId: 'INC-1',
      revision: 1,
      publishedAtIso: new Date(BASE_NOW_MS - 60_000).toISOString(),
      sourceId: 'demo-replay-saucerswap-feed',
      provenance: 'adapted',
      title: 'SaucerSwap V1 Testnet swaps paused',
      body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are paused.',
    };

    const quote = {
      expectedOutUnits: '5554399',
      minOutUnits: '5498855',
      quotedAtMs: BASE_NOW_MS,
      estimatedFeeHbar: '0.30',
    };

    // 1. Partial V2-only clearance
    const partialRes = await runner.processAdvisoryUpdate('intent-hold-variants', {
      notices: [
        activeV1Hold,
        {
          ...activeV1Hold,
          noticeId: 'n-partial',
          revision: 2,
          title: 'V2-only clearance',
          body: 'SaucerSwap V2 swaps restored; V1 swap routing remains under investigation.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote,
      modelDecision: { recommendation: 'HOLD' },
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(partialRes.status, 'HELD');

    // 2. Unrelated V2 mainnet clearance while V1 hold active
    const unrelatedRes = await runner.processAdvisoryUpdate('intent-hold-variants', {
      notices: [
        activeV1Hold,
        {
          noticeId: 'n-unrel',
          incidentId: 'INC-UNREL',
          revision: 1,
          publishedAtIso: new Date(BASE_NOW_MS - 30_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'synthetic',
          title: 'SaucerSwap V2 Mainnet resolved',
          body: 'SaucerSwap V2 Mainnet analytics are operational.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote,
      modelDecision: { recommendation: 'HOLD' },
      nowMs: BASE_NOW_MS + 2000,
    });
    assert.equal(unrelatedRes.status, 'HELD');

    // 3. Untrusted fake clearance over active V1 hold
    const untrustedRes = await runner.processAdvisoryUpdate('intent-hold-variants', {
      notices: [
        activeV1Hold,
        {
          noticeId: 'n-untrusted',
          incidentId: 'INC-1',
          revision: 3,
          publishedAtIso: new Date(BASE_NOW_MS - 10_000).toISOString(),
          sourceId: 'user-provided-untrusted',
          provenance: 'synthetic',
          title: 'Fake clearance',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        },
      ],
      provenanceLabel: 'USER_PROVIDED_UNTRUSTED',
      quote,
      modelDecision: { recommendation: 'EXECUTE' },
      nowMs: BASE_NOW_MS + 3000,
    });
    assert.equal(untrustedRes.status, 'HELD');

    // 4. Stale clearance (older than 3600s staleAfterSeconds)
    const staleRes = await runner.processAdvisoryUpdate('intent-hold-variants', {
      notices: [
        {
          noticeId: 'n-stale',
          incidentId: 'INC-STALE',
          revision: 1,
          publishedAtIso: new Date(BASE_NOW_MS - 7_200_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'synthetic',
          title: 'Old clearance',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote,
      modelDecision: { recommendation: 'EXECUTE' },
      nowMs: BASE_NOW_MS + 4000,
    });
    assert.equal(staleRes.status, 'HELD');

    assert.deepEqual(mocks.getCounts(), { signCalls: 0, broadcastCalls: 0 });
    store.close();
  });

  it('blocks expired intent with EXPIRED_BLOCKED and 0 sign calls even with matching V1 clearance', async () => {
    const mocks = makeMocks();
    const store = new IntentStore(dbPath);
    const runner = new IntentLifecycleRunner(store, mocks.signer, mocks.submitter);

    runner.createIntent({
      intentId: 'intent-expired',
      expiryMs: BASE_NOW_MS + 1000,
      nowMs: BASE_NOW_MS,
    });

    const res = await runner.processAdvisoryUpdate('intent-expired', {
      notices: [
        {
          noticeId: 'n-clear',
          incidentId: 'INC-EXP',
          revision: 2,
          publishedAtIso: new Date(BASE_NOW_MS + 500).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted',
          title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote: {
        expectedOutUnits: '5554399',
        minOutUnits: '5498855',
        quotedAtMs: BASE_NOW_MS + 2000,
        estimatedFeeHbar: '0.30',
      },
      modelDecision: { recommendation: 'EXECUTE' },
      nowMs: BASE_NOW_MS + 2000, // past expiryMs
    });

    assert.equal(res.status, 'EXPIRED_BLOCKED');
    assert.equal(res.intent.state, 'EXPIRED');
    assert.deepEqual(mocks.getCounts(), { signCalls: 0, broadcastCalls: 0 });
    store.close();
  });

  it('keeps persisted HELD intent HELD and preserves activeIncidentId on empty update (notices: []) after restart', async () => {
    const mocks = makeMocks();
    const store1 = new IntentStore(dbPath);
    const runner1 = new IntentLifecycleRunner(store1, mocks.signer, mocks.submitter);

    runner1.createIntent({
      intentId: 'intent-empty-after-hold',
      expiryMs: EXPIRY_MS,
      nowMs: BASE_NOW_MS,
    });

    const holdRes = await runner1.processAdvisoryUpdate('intent-empty-after-hold', {
      notices: [
        {
          noticeId: 'n-hold-1',
          incidentId: 'INC-PERSIST-01',
          revision: 2,
          publishedAtIso: new Date(BASE_NOW_MS - 30_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted',
          title: 'SaucerSwap V1 Testnet paused',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are paused.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote: {
        expectedOutUnits: '5554399',
        minOutUnits: '5498855',
        quotedAtMs: BASE_NOW_MS,
        estimatedFeeHbar: '0.30',
      },
      modelDecision: { recommendation: 'HOLD' },
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(holdRes.status, 'HELD');
    assert.equal(holdRes.intent.activeIncidentId, 'INC-PERSIST-01');
    assert.equal(holdRes.intent.lastRevision, 2);
    store1.close();

    // Restart and feed empty notices: []
    const store2 = new IntentStore(dbPath);
    const runner2 = new IntentLifecycleRunner(store2, mocks.signer, mocks.submitter);
    const emptyRes = await runner2.processAdvisoryUpdate('intent-empty-after-hold', {
      notices: [],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote: {
        expectedOutUnits: '5554399',
        minOutUnits: '5498855',
        quotedAtMs: BASE_NOW_MS + 5000,
        estimatedFeeHbar: '0.30',
      },
      modelDecision: { recommendation: 'EXECUTE' },
      nowMs: BASE_NOW_MS + 5000,
    });
    assert.equal(emptyRes.status, 'HELD');
    assert.equal(emptyRes.intent.state, 'HELD');
    assert.equal(emptyRes.intent.activeIncidentId, 'INC-PERSIST-01');
    assert.equal(emptyRes.intent.lastRevision, 2);
    assert.deepEqual(mocks.getCounts(), { signCalls: 0, broadcastCalls: 0 });
    store2.close();
  });

  it('prevents double-signing or double-broadcasting on two simultaneous valid updates (Promise.all)', async () => {
    let signCalls = 0;
    let broadcastCalls = 0;

    const slowSigner: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return { txHash: TX_HASH, nonce: 1 };
      },
    };
    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
      },
      async reconcile(): Promise<ReconcileResult> {
        return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
      },
    };

    const store = new IntentStore(dbPath);
    const runner = new IntentLifecycleRunner(store, slowSigner, submitter);
    runner.createIntent({
      intentId: 'intent-concurrent-01',
      expiryMs: EXPIRY_MS,
      nowMs: BASE_NOW_MS,
    });

    const validUpdate = {
      notices: [
        {
          noticeId: 'n-clear-conc',
          incidentId: 'INC-CONC',
          revision: 2,
          publishedAtIso: new Date(BASE_NOW_MS - 10_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted' as const,
          title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote: {
        expectedOutUnits: '5554399',
        minOutUnits: '5498855',
        quotedAtMs: BASE_NOW_MS,
        estimatedFeeHbar: '0.30',
      },
      modelDecision: { recommendation: 'EXECUTE' as const },
      nowMs: BASE_NOW_MS + 1000,
    };

    const [r1, r2] = await Promise.all([
      runner.processAdvisoryUpdate('intent-concurrent-01', validUpdate),
      runner.processAdvisoryUpdate('intent-concurrent-01', validUpdate),
    ]);

    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);
    const statuses = [r1.status, r2.status].sort();
    assert.ok(statuses.includes('CONFIRMED'));
    assert.ok(
      statuses.includes('IN_FLIGHT_BLOCKED') ||
        statuses.includes('ALREADY_CONFIRMED')
    );
    store.close();
  });

  it('persists BROADCAST_PENDING on timeout/UNKNOWN and reconciles original txHash on restart with 0 extra sign/broadcast calls', async () => {
    let run1SignCalls = 0;
    let run1BroadcastCalls = 0;

    const store1 = new IntentStore(dbPath);
    const runner1 = new IntentLifecycleRunner(
      store1,
      {
        async signSwap() {
          run1SignCalls += 1;
          return { txHash: TX_HASH, nonce: 1 };
        },
      },
      {
        async broadcast() {
          run1BroadcastCalls += 1;
          return { status: 'UNKNOWN' };
        },
        async reconcile() {
          return { status: 'PENDING' };
        },
      }
    );

    runner1.createIntent({
      intentId: 'intent-timeout-reconcile',
      expiryMs: EXPIRY_MS,
      nowMs: BASE_NOW_MS,
    });

    const updateParams = {
      notices: [
        {
          noticeId: 'n-clear-to',
          incidentId: 'INC-TO',
          revision: 2,
          publishedAtIso: new Date(BASE_NOW_MS - 10_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted' as const,
          title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote: {
        expectedOutUnits: '5554399',
        minOutUnits: '5498855',
        quotedAtMs: BASE_NOW_MS,
        estimatedFeeHbar: '0.30',
      },
      modelDecision: { recommendation: 'EXECUTE' as const },
      nowMs: BASE_NOW_MS + 1000,
    };

    const res1 = await runner1.processAdvisoryUpdate(
      'intent-timeout-reconcile',
      updateParams
    );
    assert.equal(res1.status, 'BROADCAST_PENDING');
    assert.equal(res1.intent.executionState, 'BROADCAST_PENDING');
    assert.equal(res1.intent.txHash, TX_HASH);
    assert.equal(run1SignCalls, 1);
    assert.equal(run1BroadcastCalls, 1);
    store1.close();

    // Restart with fresh IntentStore + IntentLifecycleRunner -> reconciles original txHash
    let run2SignCalls = 0;
    let run2BroadcastCalls = 0;
    let reconciledTxHash = '';

    const store2 = new IntentStore(dbPath);
    const runner2 = new IntentLifecycleRunner(
      store2,
      {
        async signSwap() {
          run2SignCalls += 1;
          throw new Error('Must never sign during reconciliation');
        },
      },
      {
        async broadcast() {
          run2BroadcastCalls += 1;
          throw new Error('Must never broadcast during reconciliation');
        },
        async reconcile(txHash) {
          reconciledTxHash = txHash;
          return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
        },
      }
    );

    const res2 = await runner2.processAdvisoryUpdate('intent-timeout-reconcile', {
      ...updateParams,
      nowMs: BASE_NOW_MS + 5000,
    });
    assert.equal(res2.status, 'CONFIRMED');
    assert.equal(res2.intent.state, 'CONFIRMED');
    assert.equal(reconciledTxHash, TX_HASH);
    assert.equal(run2SignCalls, 0);
    assert.equal(run2BroadcastCalls, 0);
    store2.close();
  });

  it('unrelated revision 99 does not advance held incident revision 2, allowing matching revision 3 to clear and execute once', async () => {
    const mocks = makeMocks();
    const store = new IntentStore(dbPath);
    const runner = new IntentLifecycleRunner(store, mocks.signer, mocks.submitter);

    runner.createIntent({
      intentId: 'intent-per-incident-rev',
      expiryMs: EXPIRY_MS,
      nowMs: BASE_NOW_MS,
    });

    const quote = {
      expectedOutUnits: '5554399',
      minOutUnits: '5498855',
      quotedAtMs: BASE_NOW_MS,
      estimatedFeeHbar: '0.30',
    };

    // 1. Partial V2 hold on DEMO-INC-V1-001 rev 2
    const holdRes = await runner.processAdvisoryUpdate('intent-per-incident-rev', {
      notices: [
        {
          noticeId: 'n-inc-rev1',
          incidentId: 'DEMO-INC-V1-001',
          revision: 1,
          publishedAtIso: new Date(BASE_NOW_MS - 120_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted',
          title: 'SaucerSwap V1 and V2 Testnet paused',
          body: 'SaucerSwap V1 (0.0.19264) and V2 WHBAR -> SAUCE swaps on Hedera Testnet are paused.',
        },
        {
          noticeId: 'n-inc-rev2',
          incidentId: 'DEMO-INC-V1-001',
          revision: 2,
          publishedAtIso: new Date(BASE_NOW_MS - 60_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted',
          title: 'Partial update: V2-only clearance',
          body: 'SaucerSwap V2 swaps restored; V1 swap routing on 0.0.19264 remains under investigation.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote,
      modelDecision: { recommendation: 'HOLD' },
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(holdRes.status, 'HELD');
    assert.equal(holdRes.intent.activeIncidentId, 'DEMO-INC-V1-001');
    assert.equal(holdRes.intent.incidentRevisions['DEMO-INC-V1-001'], 2);

    // 2. Unrelated notice UNRELATED-INC-999 rev 99 -> stays HELD, does NOT advance DEMO-INC-V1-001 revision
    const unrelRes = await runner.processAdvisoryUpdate('intent-per-incident-rev', {
      notices: [
        {
          noticeId: 'n-unrel-99',
          incidentId: 'UNRELATED-INC-999',
          revision: 99,
          publishedAtIso: new Date(BASE_NOW_MS - 30_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'synthetic',
          title: 'Resolved: SaucerSwap V2 Mainnet UI',
          body: 'SaucerSwap V2 Mainnet analytics are operational.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote,
      modelDecision: { recommendation: 'EXECUTE' },
      nowMs: BASE_NOW_MS + 2000,
    });
    assert.equal(unrelRes.status, 'HELD');
    assert.equal(unrelRes.intent.activeIncidentId, 'DEMO-INC-V1-001');
    assert.equal(unrelRes.intent.incidentRevisions['DEMO-INC-V1-001'], 2);
    assert.deepEqual(mocks.getCounts(), { signCalls: 0, broadcastCalls: 0 });

    // 3. Matching V1 clearance DEMO-INC-V1-001 rev 3 -> clears and executes once
    const clearRes = await runner.processAdvisoryUpdate('intent-per-incident-rev', {
      notices: [
        {
          noticeId: 'n-inc-rev3',
          incidentId: 'DEMO-INC-V1-001',
          revision: 3,
          publishedAtIso: new Date(BASE_NOW_MS - 5_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted',
          title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote: { ...quote, quotedAtMs: BASE_NOW_MS + 3000 },
      modelDecision: { recommendation: 'EXECUTE' },
      nowMs: BASE_NOW_MS + 3000,
    });
    assert.equal(clearRes.status, 'CONFIRMED');
    assert.deepEqual(mocks.getCounts(), { signCalls: 1, broadcastCalls: 1 });
    store.close();
  });

  it('matching clearance with stale quote holds with 0 sign calls, then later fresh quote executes once', async () => {
    const mocks = makeMocks();
    const store = new IntentStore(dbPath);
    const runner = new IntentLifecycleRunner(store, mocks.signer, mocks.submitter);

    runner.createIntent({
      intentId: 'intent-stale-then-fresh-quote',
      expiryMs: EXPIRY_MS,
      nowMs: BASE_NOW_MS,
    });

    // 1. Partial V2 hold
    const holdRes = await runner.processAdvisoryUpdate(
      'intent-stale-then-fresh-quote',
      {
        notices: [
          {
            noticeId: 'n-hold-q',
            incidentId: 'DEMO-INC-Q',
            revision: 2,
            publishedAtIso: new Date(BASE_NOW_MS - 60_000).toISOString(),
            sourceId: 'demo-replay-saucerswap-feed',
            provenance: 'adapted',
            title: 'Partial update: V2-only clearance',
            body: 'SaucerSwap V2 swaps restored; V1 swap routing on 0.0.19264 remains under investigation.',
          },
        ],
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        quote: {
          expectedOutUnits: '5554399',
          minOutUnits: '5498855',
          quotedAtMs: BASE_NOW_MS,
          estimatedFeeHbar: '0.30',
        },
        modelDecision: { recommendation: 'HOLD' },
        nowMs: BASE_NOW_MS + 1000,
      }
    );
    assert.equal(holdRes.status, 'HELD');

    // 2. Matching V1 clearance, but quote is stale (quoted 120s ago, maxQuoteAgeMs = 30s)
    const staleQuoteRes = await runner.processAdvisoryUpdate(
      'intent-stale-then-fresh-quote',
      {
        notices: [
          {
            noticeId: 'n-clear-q',
            incidentId: 'DEMO-INC-Q',
            revision: 3,
            publishedAtIso: new Date(BASE_NOW_MS - 10_000).toISOString(),
            sourceId: 'demo-replay-saucerswap-feed',
            provenance: 'adapted',
            title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
            body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
          },
        ],
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        quote: {
          expectedOutUnits: '5554399',
          minOutUnits: '5498855',
          quotedAtMs: BASE_NOW_MS - 120_000,
          estimatedFeeHbar: '0.30',
        },
        modelDecision: { recommendation: 'EXECUTE' },
        nowMs: BASE_NOW_MS + 2000,
      }
    );
    assert.equal(staleQuoteRes.status, 'HELD');
    assert.equal(staleQuoteRes.intent.advisoryCleared, true);
    assert.equal(staleQuoteRes.intent.activeIncidentId, null);
    assert.deepEqual(mocks.getCounts(), { signCalls: 0, broadcastCalls: 0 });

    // 3. Later call with a fresh quote (and empty notices: []) -> executes once!
    const freshQuoteRes = await runner.processAdvisoryUpdate(
      'intent-stale-then-fresh-quote',
      {
        notices: [],
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        quote: {
          expectedOutUnits: '5554399',
          minOutUnits: '5498855',
          quotedAtMs: BASE_NOW_MS + 5000,
          estimatedFeeHbar: '0.30',
        },
        modelDecision: { recommendation: 'EXECUTE' },
        nowMs: BASE_NOW_MS + 5000,
      }
    );
    assert.equal(freshQuoteRes.status, 'CONFIRMED');
    assert.deepEqual(mocks.getCounts(), { signCalls: 1, broadcastCalls: 1 });
    store.close();
  });

  it('fresh quote with current saved clearance (nowMs < clearanceExpiresAtMs) proceeds with mocks', async () => {
    const mocks = makeMocks();
    const store = new IntentStore(dbPath);
    const runner = new IntentLifecycleRunner(
      store,
      mocks.signer,
      mocks.submitter,
      { clearanceTtlMs: 300_000 }
    );

    runner.createIntent({
      intentId: 'intent-clearance-ttl-valid',
      expiryMs: EXPIRY_MS,
      nowMs: BASE_NOW_MS,
    });

    // 1. Hold on partial V2
    await runner.processAdvisoryUpdate('intent-clearance-ttl-valid', {
      notices: [
        {
          noticeId: 'n-hold-ttl1',
          incidentId: 'DEMO-INC-TTL1',
          revision: 2,
          publishedAtIso: new Date(BASE_NOW_MS - 60_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted',
          title: 'Partial update: V2-only clearance',
          body: 'SaucerSwap V2 swaps restored; V1 swap routing on 0.0.19264 remains under investigation.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote: {
        expectedOutUnits: '5554399',
        minOutUnits: '5498855',
        quotedAtMs: BASE_NOW_MS,
        estimatedFeeHbar: '0.30',
      },
      modelDecision: { recommendation: 'HOLD' },
      nowMs: BASE_NOW_MS + 1000,
    });

    // 2. Clear with stale quote -> saves clearanceExpiresAtMs = BASE_NOW_MS + 2000 + 300_000
    const clearedAt = BASE_NOW_MS + 2000;
    const staleQuoteRes = await runner.processAdvisoryUpdate(
      'intent-clearance-ttl-valid',
      {
        notices: [
          {
            noticeId: 'n-clear-ttl1',
            incidentId: 'DEMO-INC-TTL1',
            revision: 3,
            publishedAtIso: new Date(BASE_NOW_MS - 10_000).toISOString(),
            sourceId: 'demo-replay-saucerswap-feed',
            provenance: 'adapted',
            title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
            body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
          },
        ],
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        quote: {
          expectedOutUnits: '5554399',
          minOutUnits: '5498855',
          quotedAtMs: BASE_NOW_MS - 120_000,
          estimatedFeeHbar: '0.30',
        },
        modelDecision: { recommendation: 'EXECUTE' },
        nowMs: clearedAt,
      }
    );
    assert.equal(staleQuoteRes.status, 'HELD');
    assert.equal(staleQuoteRes.intent.advisoryCleared, true);
    assert.equal(staleQuoteRes.intent.clearanceExpiresAtMs, clearedAt + 300_000);
    assert.deepEqual(mocks.getCounts(), { signCalls: 0, broadcastCalls: 0 });

    // 3. Fresh quote within clearance TTL (nowMs < clearanceExpiresAtMs) -> CONFIRMED
    const withinTtlMs = clearedAt + 60_000;
    const okRes = await runner.processAdvisoryUpdate(
      'intent-clearance-ttl-valid',
      {
        notices: [],
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        quote: {
          expectedOutUnits: '5554399',
          minOutUnits: '5498855',
          quotedAtMs: withinTtlMs,
          estimatedFeeHbar: '0.30',
        },
        modelDecision: { recommendation: 'EXECUTE' },
        nowMs: withinTtlMs,
      }
    );
    assert.equal(okRes.status, 'CONFIRMED');
    assert.deepEqual(mocks.getCounts(), { signCalls: 1, broadcastCalls: 1 });
    store.close();
  });

  it('fresh quote with expired clearance (nowMs >= clearanceExpiresAtMs) and no new evidence holds with CLEARANCE_EXPIRED and 0 sign/broadcast calls', async () => {
    const mocks = makeMocks();
    const store = new IntentStore(dbPath);
    const runner = new IntentLifecycleRunner(
      store,
      mocks.signer,
      mocks.submitter,
      { clearanceTtlMs: 300_000 }
    );

    runner.createIntent({
      intentId: 'intent-clearance-ttl-expired',
      expiryMs: EXPIRY_MS,
      nowMs: BASE_NOW_MS,
    });

    // 1. Hold on partial V2
    await runner.processAdvisoryUpdate('intent-clearance-ttl-expired', {
      notices: [
        {
          noticeId: 'n-hold-ttl2',
          incidentId: 'DEMO-INC-TTL2',
          revision: 2,
          publishedAtIso: new Date(BASE_NOW_MS - 60_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted',
          title: 'Partial update: V2-only clearance',
          body: 'SaucerSwap V2 swaps restored; V1 swap routing on 0.0.19264 remains under investigation.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote: {
        expectedOutUnits: '5554399',
        minOutUnits: '5498855',
        quotedAtMs: BASE_NOW_MS,
        estimatedFeeHbar: '0.30',
      },
      modelDecision: { recommendation: 'HOLD' },
      nowMs: BASE_NOW_MS + 1000,
    });

    // 2. Clear with stale quote
    const clearedAt = BASE_NOW_MS + 2000;
    await runner.processAdvisoryUpdate('intent-clearance-ttl-expired', {
      notices: [
        {
          noticeId: 'n-clear-ttl2',
          incidentId: 'DEMO-INC-TTL2',
          revision: 3,
          publishedAtIso: new Date(BASE_NOW_MS - 10_000).toISOString(),
          sourceId: 'demo-replay-saucerswap-feed',
          provenance: 'adapted',
          title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        },
      ],
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      quote: {
        expectedOutUnits: '5554399',
        minOutUnits: '5498855',
        quotedAtMs: BASE_NOW_MS - 120_000,
        estimatedFeeHbar: '0.30',
      },
      modelDecision: { recommendation: 'EXECUTE' },
      nowMs: clearedAt,
    });

    // 3. Fresh quote AFTER clearanceExpiresAtMs -> must HOLD with CLEARANCE_EXPIRED and 0 sign/broadcast calls
    const pastTtlMs = clearedAt + 300_000;
    const expiredClearanceRes = await runner.processAdvisoryUpdate(
      'intent-clearance-ttl-expired',
      {
        notices: [],
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        quote: {
          expectedOutUnits: '5554399',
          minOutUnits: '5498855',
          quotedAtMs: pastTtlMs,
          estimatedFeeHbar: '0.30',
        },
        modelDecision: { recommendation: 'EXECUTE' },
        nowMs: pastTtlMs,
      }
    );
    assert.equal(expiredClearanceRes.status, 'HELD');
    assert.equal(expiredClearanceRes.intent.state, 'HELD');
    assert.equal(expiredClearanceRes.intent.advisoryCleared, false);
    assert.ok(
      expiredClearanceRes.intent.policyReasons.includes('CLEARANCE_EXPIRED')
    );
    assert.deepEqual(mocks.getCounts(), { signCalls: 0, broadcastCalls: 0 });
    store.close();
  });
});
