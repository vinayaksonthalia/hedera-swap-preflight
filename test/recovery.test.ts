import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OccurrenceStore } from '../src/testnet/occurrenceStore.js';
import {
  OccurrenceRunner,
  type BroadcastResult,
  type EvaluatedPreflightDecision,
  type ReconcileResult,
  type SwapSigner,
  type SwapSubmitter,
} from '../src/testnet/runner.js';

const TX_HASH_1 =
  '0x1111111111111111111111111111111111111111111111111111111111111111';
const TX_HASH_2 =
  '0x2222222222222222222222222222222222222222222222222222222222222222';

const MANDATE_ID = 'mandate-hbar-sauce-001';
const AMOUNT_WEIBARS = '100000000000000000'; // 0.1 HBAR
const MAX_BUDGET_WEIBARS = '200000000000000000'; // 0.2 HBAR
const MIN_OUT_UNITS = '5493619'; // 5.493619 SAUCE
const BASE_NOW_MS = 1_796_500_000_000;
const EXPIRY_MS = BASE_NOW_MS + 300_000;

const ELIGIBLE_DECISION: EvaluatedPreflightDecision = {
  outcome: 'ELIGIBLE_UNDER_POLICY',
  policyRevision: 'policy-rev-1',
  evidenceRevision: 'evidence-rev-1',
};

describe('Gate 2 SQLite occurrence tracking and recovery', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hedera-recovery-'));
    dbPath = path.join(tmpDir, 'occurrences.sqlite');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('allows only one claim and at most one txHash/broadcast on competing simultaneous triggers', async () => {
    const storeA = new OccurrenceStore(dbPath);
    const storeB = new OccurrenceStore(dbPath);
    storeA.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let broadcastCalls = 0;

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          txHash: signCalls === 1 ? TX_HASH_1 : TX_HASH_2,
          nonce: signCalls - 1,
        };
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

    const runnerA = new OccurrenceRunner(storeA, signer, submitter);
    const runnerB = new OccurrenceRunner(storeB, signer, submitter);

    const request = {
      occurrenceKey: 'occ-2026-12-05T22:00Z',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:00Z',
      expiryMs: EXPIRY_MS,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      decision: ELIGIBLE_DECISION,
      nowMs: BASE_NOW_MS,
    };

    const [resA, resB] = await Promise.all([
      runnerA.execute(request),
      runnerB.execute(request),
    ]);

    const statuses = [resA.status, resB.status].sort();
    assert.deepEqual(statuses, ['ALREADY_CLAIMED', 'CONFIRMED']);
    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);

    // Different occurrenceKey for the same (mandateId, dueWindow) must also be blocked.
    const dupWindowClaim = storeA.claimOccurrence({
      occurrenceKey: 'occ-duplicate-key-same-window',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:00Z',
      policyRevision: 'policy-rev-1',
      evidenceRevision: 'evidence-rev-1',
      expiryMs: EXPIRY_MS,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      nowMs: BASE_NOW_MS,
    });
    assert.equal(dupWindowClaim.claimed, false);
    if (!dupWindowClaim.claimed) {
      assert.equal(dupWindowClaim.reason, 'DUPLICATE_DUE_WINDOW');
    }

    const mandate = storeA.getMandate(MANDATE_ID);
    assert.ok(mandate);
    assert.equal(mandate.reservedWeibars, '0');
    assert.equal(mandate.spentWeibars, AMOUNT_WEIBARS);

    storeA.close();
    storeB.close();
  });

  it('resumes and reconciles SIGNED_NOT_SENT after restart using original txHash without re-signing', async () => {
    // Phase 1: Claim and persist SIGNED_NOT_SENT (simulating crash right before broadcast).
    const storeBeforeRestart = new OccurrenceStore(dbPath);
    storeBeforeRestart.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);
    const claim = storeBeforeRestart.claimOccurrence({
      occurrenceKey: 'occ-restart-signed-not-sent',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:05Z',
      policyRevision: 'policy-rev-2',
      evidenceRevision: 'evidence-rev-9',
      expiryMs: EXPIRY_MS,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      nowMs: BASE_NOW_MS,
    });
    assert.equal(claim.claimed, true);

    const signed = storeBeforeRestart.markSignedNotSent({
      occurrenceKey: 'occ-restart-signed-not-sent',
      txHash: TX_HASH_1,
      nonce: 7,
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(signed.state, 'SIGNED_NOT_SENT');
    assert.equal(signed.txHash, TX_HASH_1);
    assert.equal(signed.nonce, 7);
    assert.equal(signed.policyRevision, 'policy-rev-2');
    assert.equal(signed.evidenceRevision, 'evidence-rev-9');
    assert.equal(signed.expiryMs, EXPIRY_MS);
    storeBeforeRestart.close();

    // Phase 2: Reopen SQLite store after process restart.
    const storeAfterRestart = new OccurrenceStore(dbPath);
    let signCalls = 0;
    let broadcastCalls = 0;
    const reconciledHashes: string[] = [];

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_2, nonce: 8 };
      },
    };

    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return { status: 'CONFIRMED', sauceDeltaUnits: '5549111' };
      },
      async reconcile(txHash: string): Promise<ReconcileResult> {
        reconciledHashes.push(txHash);
        return { status: 'CONFIRMED', sauceDeltaUnits: '5549111' };
      },
    };

    const runner = new OccurrenceRunner(storeAfterRestart, signer, submitter);
    const res = await runner.execute({
      occurrenceKey: 'occ-restart-signed-not-sent',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:05Z',
      expiryMs: EXPIRY_MS,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      decision: ELIGIBLE_DECISION,
      nowMs: BASE_NOW_MS + 5000,
    });

    assert.equal(res.status, 'CONFIRMED');
    assert.equal(signCalls, 0);
    assert.equal(broadcastCalls, 0);
    assert.deepEqual(reconciledHashes, [TX_HASH_1]);
    assert.equal(res.occurrence?.txHash, TX_HASH_1);
    assert.equal(res.occurrence?.nonce, 7);
    assert.equal(res.occurrence?.sauceDeltaUnits, '5549111');

    storeAfterRestart.close();
  });

  it('keeps BROADCAST_PENDING on timeout/UNKNOWN, reconciles by original txHash, and blocks replacement', async () => {
    const store = new OccurrenceStore(dbPath);
    store.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let broadcastCalls = 0;
    const reconciledHashes: string[] = [];

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return {
          txHash: TX_HASH_1,
          nonce: 3,
          signedPayload: '0xdeadbeef-ephemeral-never-persisted',
        };
      },
    };

    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        throw new Error('RPC_TIMEOUT: relay did not respond');
      },
      async reconcile(txHash: string): Promise<ReconcileResult> {
        reconciledHashes.push(txHash);
        return { status: 'UNKNOWN' };
      },
    };

    const runner = new OccurrenceRunner(store, signer, submitter);
    const request = {
      occurrenceKey: 'occ-timeout-unknown',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:10Z',
      expiryMs: EXPIRY_MS,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      decision: ELIGIBLE_DECISION,
      nowMs: BASE_NOW_MS,
    };

    const first = await runner.execute(request);
    assert.equal(first.status, 'BROADCAST_PENDING');
    assert.equal(first.occurrence?.state, 'BROADCAST_PENDING');
    assert.equal(first.occurrence?.txHash, TX_HASH_1);
    assert.equal(first.occurrence?.nonce, 3);
    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);

    // Subsequent trigger while unresolved must reconcile by original txHash and block replacement.
    const second = await runner.execute({
      ...request,
      nowMs: BASE_NOW_MS + 10_000,
    });
    assert.equal(second.status, 'BROADCAST_PENDING');
    assert.equal(second.occurrence?.txHash, TX_HASH_1);
    assert.equal(second.occurrence?.nonce, 3);
    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);
    assert.deepEqual(reconciledHashes, [TX_HASH_1]);

    // Verify ephemeral signedPayload was never persisted anywhere in SQLite.
    const rawRow = JSON.stringify(store.getOccurrence('occ-timeout-unknown'));
    assert.equal(rawRow.includes('deadbeef'), false);

    store.close();
  });

  it('transitions from pending to CONFIRMED on delayed receipt when SAUCE delta >= minOut', async () => {
    const store = new OccurrenceStore(dbPath);
    store.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let reconcileAttempt = 0;

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_1, nonce: 11 };
      },
    };

    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        return { status: 'PENDING' };
      },
      async reconcile(txHash: string): Promise<ReconcileResult> {
        assert.equal(txHash, TX_HASH_1);
        reconcileAttempt += 1;
        if (reconcileAttempt === 1) {
          return { status: 'PENDING' };
        }
        return { status: 'CONFIRMED', sauceDeltaUnits: '5576996' };
      },
    };

    const runner = new OccurrenceRunner(store, signer, submitter);
    const initial = await runner.execute({
      occurrenceKey: 'occ-delayed-receipt',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:15Z',
      expiryMs: EXPIRY_MS,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      decision: ELIGIBLE_DECISION,
      nowMs: BASE_NOW_MS,
    });
    assert.equal(initial.status, 'BROADCAST_PENDING');

    const poll1 = await runner.reconcile(
      'occ-delayed-receipt',
      BASE_NOW_MS + 5000
    );
    assert.equal(poll1.status, 'BROADCAST_PENDING');
    assert.equal(poll1.occurrence?.txHash, TX_HASH_1);

    const poll2 = await runner.reconcile(
      'occ-delayed-receipt',
      BASE_NOW_MS + 10000
    );
    assert.equal(poll2.status, 'CONFIRMED');
    assert.equal(poll2.occurrence?.state, 'CONFIRMED');
    assert.equal(poll2.occurrence?.txHash, TX_HASH_1);
    assert.equal(poll2.occurrence?.sauceDeltaUnits, '5576996');
    assert.equal(signCalls, 1);

    const mandate = store.getMandate(MANDATE_ID);
    assert.equal(mandate?.reservedWeibars, '0');
    assert.equal(mandate?.spentWeibars, AMOUNT_WEIBARS);

    store.close();
  });

  it('transitions to FAILED with reason on definitive revert/rejection and blocks silent duplicate retry', async () => {
    const store = new OccurrenceStore(dbPath);
    store.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let broadcastCalls = 0;

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_1, nonce: 4 };
      },
    };

    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return {
          status: 'REVERTED',
          reason: 'CONTRACT_REVERT_EXECUTED: INSUFFICIENT_OUTPUT_AMOUNT',
        };
      },
      async reconcile(): Promise<ReconcileResult> {
        throw new Error('reconcile should not be called after FAILED');
      },
    };

    const runner = new OccurrenceRunner(store, signer, submitter);
    const request = {
      occurrenceKey: 'occ-definitive-revert',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:20Z',
      expiryMs: EXPIRY_MS,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      decision: ELIGIBLE_DECISION,
      nowMs: BASE_NOW_MS,
    };

    const first = await runner.execute(request);
    assert.equal(first.status, 'FAILED');
    assert.equal(first.occurrence?.state, 'FAILED');
    assert.equal(
      first.occurrence?.failureReason,
      'CONTRACT_REVERT_EXECUTED: INSUFFICIENT_OUTPUT_AMOUNT'
    );

    // Budget reservation must be released on FAILED.
    const mandate = store.getMandate(MANDATE_ID);
    assert.equal(mandate?.reservedWeibars, '0');
    assert.equal(mandate?.spentWeibars, '0');

    // Silent duplicate retry must be blocked without signing or broadcasting again.
    const retry = await runner.execute({
      ...request,
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(retry.status, 'BLOCKED_FAILED');
    assert.equal(retry.signed, false);
    assert.equal(retry.broadcast, false);
    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);

    store.close();
  });

  it('makes zero signing calls when decision is HOLD, REVIEW, or expired', async () => {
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

    const holdRes = await runner.execute({
      occurrenceKey: 'occ-hold',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:25Z',
      expiryMs: EXPIRY_MS,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      decision: {
        outcome: 'HOLD',
        policyRevision: 'policy-rev-1',
        evidenceRevision: 'evidence-rev-1',
        reason: 'Active SaucerSwap V1 incident',
      },
      nowMs: BASE_NOW_MS,
    });
    assert.equal(holdRes.status, 'HELD');
    assert.equal(holdRes.occurrence, null);

    const reviewRes = await runner.execute({
      occurrenceKey: 'occ-review',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:30Z',
      expiryMs: EXPIRY_MS,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      decision: {
        outcome: 'REVIEW',
        policyRevision: 'policy-rev-1',
        evidenceRevision: 'evidence-rev-2',
        reason: 'Conflicting advisory updates',
      },
      nowMs: BASE_NOW_MS,
    });
    assert.equal(reviewRes.status, 'NEEDS_REVIEW');
    assert.equal(reviewRes.occurrence, null);

    const expiredRes = await runner.execute({
      occurrenceKey: 'occ-expired',
      mandateId: MANDATE_ID,
      dueWindow: '2026-12-05T22:35Z',
      expiryMs: BASE_NOW_MS - 1,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: MIN_OUT_UNITS,
      decision: ELIGIBLE_DECISION,
      nowMs: BASE_NOW_MS,
    });
    assert.equal(expiredRes.status, 'EXPIRED');
    assert.equal(expiredRes.occurrence, null);

    assert.equal(signCalls, 0);
    assert.equal(broadcastCalls, 0);
    assert.equal(store.listUnresolved().length, 0);

    store.close();
  });
});
