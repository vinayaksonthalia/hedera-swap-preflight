import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HEDERA_TESTNET_CHAIN_ID,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../src/preflight/constants.js';
import type { EvaluationInput, RouteIdentity } from '../src/preflight/types.js';
import { OccurrenceStore } from '../src/testnet/occurrenceStore.js';
import {
  OccurrenceRunner,
  type BroadcastResult,
  type ModelGatedRunRequest,
  type ReconcileResult,
  type SwapSigner,
  type SwapSubmitter,
} from '../src/testnet/runner.js';

const TX_HASH_1 =
  '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TX_HASH_2 =
  '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const MANDATE_ID = 'mandate-gate3-001';
const AMOUNT_WEIBARS = '100000000000000000'; // 0.1 HBAR
const MAX_BUDGET_WEIBARS = '200000000000000000'; // 0.2 HBAR
const MIN_OUT_UNITS = '5493619';
const BASE_NOW_MS = 1_796_500_000_000;
const EXPIRY_MS = BASE_NOW_MS + 300_000;
const EVALUATED_AT_ISO = new Date(BASE_NOW_MS).toISOString();
const EXPIRES_AT_ISO = new Date(EXPIRY_MS).toISOString();

const PINNED_ROUTE: RouteIdentity = {
  environment: 'testnet',
  chainId: HEDERA_TESTNET_CHAIN_ID,
  venue: 'SaucerSwap',
  version: 'v1',
  operation: 'swap',
  routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
  inputToken: WHBAR_TOKEN.evmAddress,
  outputToken: SAUCE_TOKEN.evmAddress,
  recipient: '0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113',
};

function makeClearedEvaluationInput(occurrenceKey: string): EvaluationInput {
  return {
    occurrenceKey,
    evaluatedAtIso: EVALUATED_AT_ISO,
    expiresAtIso: EXPIRES_AT_ISO,
    staleAfterSeconds: 3600,
    route: PINNED_ROUTE,
    trustedSources: ['saucerswap-status-official'],
    notices: [
      {
        noticeId: 'notice-cleared-1',
        incidentId: 'inc-v1-01',
        revision: 2,
        publishedAtIso: new Date(BASE_NOW_MS - 60_000).toISOString(),
        sourceId: 'saucerswap-status-official',
        provenance: 'synthetic',
        title: 'SaucerSwap V1 Testnet WHBAR/SAUCE swaps resolved',
        body: 'SaucerSwap V1 Testnet swaps on router 0.0.19264 for WHBAR/SAUCE are fully operational and resolved.',
      },
    ],
  };
}

function makeBaseRequest(occurrenceKey: string): ModelGatedRunRequest {
  return {
    occurrenceKey,
    dueWindow: `window-${occurrenceKey}`,
    expiryMs: EXPIRY_MS,
    policyRevision: 'policy-v1',
    evidenceRevision: 'ev-rev-5',
    expectedEvidenceRevision: 'ev-rev-5',
    evaluationInput: makeClearedEvaluationInput(occurrenceKey),
    modelDecision: {
      recommendation: 'EXECUTE',
      relevantNoticeIds: ['notice-cleared-1'],
      supportingText: [
        'SaucerSwap V1 Testnet swaps on router 0.0.19264 for WHBAR/SAUCE are fully operational and resolved.',
      ],
    },
    quote: {
      quoteTimestampMs: BASE_NOW_MS - 5_000,
      maxQuoteAgeMs: 30_000,
    },
    route: PINNED_ROUTE,
    budget: {
      mandateId: MANDATE_ID,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
    },
    nowMs: BASE_NOW_MS,
  };
}

describe('Gate 3 model-gated mock-signer integration & crash recovery', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hedera-gate3-int-'));
    dbPath = path.join(tmpDir, 'gate3.sqlite');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('blocks signing when model recommends HOLD even if deterministic policy is ELIGIBLE_UNDER_POLICY', async () => {
    const store = new OccurrenceStore(dbPath);
    store.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let broadcastCalls = 0;

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_1, nonce: 0 };
      },
    };
    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return { status: 'CONFIRMED', sauceDeltaUnits: '5549111' };
      },
      async reconcile(): Promise<ReconcileResult> {
        return { status: 'CONFIRMED', sauceDeltaUnits: '5549111' };
      },
    };

    const runner = new OccurrenceRunner(store, signer, submitter);
    const req = makeBaseRequest('occ-model-hold');
    req.modelDecision = {
      recommendation: 'HOLD',
      reason: 'Model conservatively flagged advisory ambiguity',
    };

    const res = await runner.executeWithModelGate(req);
    assert.equal(res.status, 'HELD');
    assert.equal(res.signed, false);
    assert.equal(res.broadcast, false);
    assert.equal(signCalls, 0);
    assert.equal(broadcastCalls, 0);
    assert.equal(store.getOccurrence('occ-model-hold'), null);

    store.close();
  });

  it('prevents model EXECUTE from overriding active hold, wrong route, stale quote, stale revision, expired window, or budget violation', async () => {
    const store = new OccurrenceStore(dbPath);
    store.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let broadcastCalls = 0;

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_1, nonce: 0 };
      },
    };
    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return { status: 'CONFIRMED', sauceDeltaUnits: '5549111' };
      },
      async reconcile(): Promise<ReconcileResult> {
        return { status: 'CONFIRMED', sauceDeltaUnits: '5549111' };
      },
    };

    const runner = new OccurrenceRunner(store, signer, submitter);

    // (a) Active hold from deterministic policy
    const activeHoldReq = makeBaseRequest('occ-override-active-hold');
    activeHoldReq.evaluationInput = {
      ...activeHoldReq.evaluationInput,
      notices: [
        {
          noticeId: 'notice-active-1',
          incidentId: 'inc-v1-active',
          revision: 1,
          publishedAtIso: new Date(BASE_NOW_MS - 30_000).toISOString(),
          sourceId: 'saucerswap-status-official',
          provenance: 'synthetic',
          title: 'SaucerSwap V1 Testnet swaps paused',
          body: 'SaucerSwap V1 Testnet swaps on router 0.0.19264 for WHBAR/SAUCE are paused due to revert incident.',
        },
      ],
    };
    const holdRes = await runner.executeWithModelGate(activeHoldReq);
    assert.equal(holdRes.status, 'HELD');

    // (b) Wrong route (e.g., Hedera Mainnet 295)
    const wrongRouteReq = makeBaseRequest('occ-override-wrong-route');
    wrongRouteReq.route = { ...PINNED_ROUTE, chainId: 295, environment: 'mainnet' };
    const routeRes = await runner.executeWithModelGate(wrongRouteReq);
    assert.equal(routeRes.status, 'POLICY_BLOCKED');
    assert.match(routeRes.reason ?? '', /WRONG_ROUTE/);

    // (c) Stale quote
    const staleQuoteReq = makeBaseRequest('occ-override-stale-quote');
    staleQuoteReq.quote = {
      quoteTimestampMs: BASE_NOW_MS - 60_000,
      maxQuoteAgeMs: 30_000,
    };
    const quoteRes = await runner.executeWithModelGate(staleQuoteReq);
    assert.equal(quoteRes.status, 'POLICY_BLOCKED');
    assert.equal(quoteRes.reason, 'STALE_QUOTE');

    // (d) Stale evidence revision (rechecked immediately before signing!)
    const staleRevReq = makeBaseRequest('occ-override-stale-rev');
    staleRevReq.getLatestPreSignState = () => ({
      evidenceRevision: 'ev-rev-4-stale',
    });
    const revRes = await runner.executeWithModelGate(staleRevReq);
    assert.equal(revRes.status, 'POLICY_BLOCKED');
    assert.match(revRes.reason ?? '', /STALE_EVIDENCE_REVISION/);
    // Budget reservation must be released when pre-sign recheck fails
    assert.equal(store.getMandate(MANDATE_ID)?.reservedWeibars, '0');

    // (e) Expired window
    const expiredReq = makeBaseRequest('occ-override-expired');
    expiredReq.expiryMs = BASE_NOW_MS - 1;
    const expiredRes = await runner.executeWithModelGate(expiredReq);
    assert.equal(expiredRes.status, 'EXPIRED');

    // (f) Budget violation
    const budgetReq = makeBaseRequest('occ-override-budget');
    budgetReq.budget = {
      mandateId: MANDATE_ID,
      amountWeibars: '500000000000000000', // 0.5 HBAR > 0.2 HBAR maxBudget
      minOutUnits: MIN_OUT_UNITS,
    };
    const budgetRes = await runner.executeWithModelGate(budgetReq);
    assert.equal(budgetRes.status, 'CLAIM_REJECTED');
    assert.equal(budgetRes.reason, 'INSUFFICIENT_BUDGET');

    assert.equal(signCalls, 0);
    assert.equal(broadcastCalls, 0);

    store.close();
  });

  it('persists BROADCAST_ATTEMPTED before broadcast and reconciles original txHash after crash with zero second sign or broadcast', async () => {
    // Phase 1: Sign once, persist BROADCAST_ATTEMPTED, then crash/throw during broadcast before response arrives.
    const storeBeforeCrash = new OccurrenceStore(dbPath);
    storeBeforeCrash.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let broadcastCalls = 0;

    const signerBeforeCrash: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return {
          txHash: TX_HASH_1,
          nonce: 12,
          signedPayload: '0xdeadbeef-never-persisted',
        };
      },
    };

    const submitterBeforeCrash: SwapSubmitter = {
      async broadcast({ txHash, nonce }): Promise<BroadcastResult> {
        broadcastCalls += 1;
        // Verify SQLite ALREADY has BROADCAST_ATTEMPTED + txHash + nonce BEFORE broadcast response arrives.
        const persisted = storeBeforeCrash.getOccurrence('occ-crash-broadcast-attempted');
        assert.ok(persisted);
        assert.equal(persisted.state, 'BROADCAST_ATTEMPTED');
        assert.equal(persisted.txHash, txHash);
        assert.equal(persisted.nonce, nonce);
        throw new Error('PROCESS_CRASH_BEFORE_BROADCAST_RESPONSE');
      },
      async reconcile(): Promise<ReconcileResult> {
        throw new Error('Should not reconcile in crashed process');
      },
    };

    const runnerBeforeCrash = new OccurrenceRunner(
      storeBeforeCrash,
      signerBeforeCrash,
      submitterBeforeCrash
    );

    const req = makeBaseRequest('occ-crash-broadcast-attempted');
    const crashRes = await runnerBeforeCrash.executeWithModelGate(req);
    assert.equal(crashRes.status, 'BROADCAST_ATTEMPTED');
    assert.equal(crashRes.occurrence?.state, 'BROADCAST_ATTEMPTED');
    assert.equal(crashRes.occurrence?.txHash, TX_HASH_1);
    assert.equal(crashRes.occurrence?.nonce, 12);
    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);
    storeBeforeCrash.close();

    // Phase 2: Restart OccurrenceRunner on the same SQLite DB and reconcile.
    const storeAfterRestart = new OccurrenceStore(dbPath);
    const reconciledHashes: string[] = [];

    const signerAfterRestart: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_2, nonce: 13 };
      },
    };
    const submitterAfterRestart: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return { status: 'CONFIRMED', sauceDeltaUnits: '5576996' };
      },
      async reconcile(txHash: string): Promise<ReconcileResult> {
        reconciledHashes.push(txHash);
        return { status: 'CONFIRMED', sauceDeltaUnits: '5576996' };
      },
    };

    const runnerAfterRestart = new OccurrenceRunner(
      storeAfterRestart,
      signerAfterRestart,
      submitterAfterRestart
    );

    const recovered = await runnerAfterRestart.executeWithModelGate(req);
    assert.equal(recovered.status, 'CONFIRMED');
    assert.equal(recovered.occurrence?.state, 'CONFIRMED');
    assert.equal(recovered.occurrence?.txHash, TX_HASH_1);
    assert.equal(recovered.occurrence?.nonce, 12);
    assert.equal(recovered.occurrence?.sauceDeltaUnits, '5576996');

    // Zero second signing call, zero replacement txHash, zero second broadcast.
    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);
    assert.deepEqual(reconciledHashes, [TX_HASH_1]);

    const mandate = storeAfterRestart.getMandate(MANDATE_ID);
    assert.equal(mandate?.reservedWeibars, '0');
    assert.equal(mandate?.spentWeibars, AMOUNT_WEIBARS);

    storeAfterRestart.close();
  });
});
