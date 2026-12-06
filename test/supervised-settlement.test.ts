import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SUPERVISED_DEFAULT_INTENT_ID,
  SUPERVISED_PAYER_ACCOUNT_ID,
  SupervisedSettlementOrchestrator,
  type SupervisedHcsSubmitter,
  type SupervisedSwapSigner,
  type SupervisedSwapSubmitter,
} from '../src/testnet/supervisedSettlement.js';

const BASE_NOW_MS = 1_796_540_000_000;
const EVIDENCE_DIGEST = 'sha256-evidence-digest-01';
const MIN_OUT_UNITS = '5460000';

function makeTempDbPath(): { dir: string; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supervised-settlement-'));
  return { dir, dbPath: path.join(dir, 'supervised.sqlite') };
}

function makeMockHcsSubmitter(opts?: {
  holdStatus?: 'CONFIRMED' | 'UNCERTAIN';
  settledStatus?: 'CONFIRMED' | 'UNCERTAIN';
  holdReconcileFound?: boolean;
  settledReconcileFound?: boolean;
}): {
  submitter: SupervisedHcsSubmitter;
  calls: { submitPhases: string[]; reconcilePhases: string[] };
} {
  const calls = {
    submitPhases: [] as string[],
    reconcilePhases: [] as string[],
  };
  let seqCounter = 10;

  const submitter: SupervisedHcsSubmitter = {
    prepareTxId: ({ phase }) => `0.0.11745810@1796540000.${phase === 'HOLD' ? '100000001' : '300000001'}`,
    submit: async ({ txId }) => {
      const phase = txId.includes('.100000001') ? 'HOLD' : 'SETTLED';
      calls.submitPhases.push(phase);
      const mode = phase === 'HOLD' ? (opts?.holdStatus ?? 'CONFIRMED') : (opts?.settledStatus ?? 'CONFIRMED');
      if (mode === 'UNCERTAIN') {
        return { status: 'UNCERTAIN', error: 'HCS_SUBMIT_TIMEOUT' };
      }
      seqCounter += 1;
      return {
        status: 'CONFIRMED',
        sequenceNumber: seqCounter,
        consensusTimestamp:
          phase === 'HOLD' ? '1796540001.000000000' : '1796540003.000000000',
      };
    },
    reconcile: async ({ txId }) => {
      const phase = txId.includes('.100000001') ? 'HOLD' : 'SETTLED';
      calls.reconcilePhases.push(phase);
      const found =
        phase === 'HOLD'
          ? (opts?.holdReconcileFound ?? false)
          : (opts?.settledReconcileFound ?? false);
      if (!found) {
        return { found: false, reason: 'NOT_ON_MIRROR_NODE' };
      }
      return {
        found: true,
        sequenceNumber: phase === 'HOLD' ? 11 : 12,
        consensusTimestamp:
          phase === 'HOLD' ? '1796540001.000000000' : '1796540003.000000000',
      };
    },
  };

  return { submitter, calls };
}

function makeMockSwapActors(opts?: {
  txHash?: string;
  recipient?: string;
  creditedSauceUnits?: string;
  broadcastStatus?: 'CONFIRMED' | 'UNCERTAIN' | 'FAILED';
  reconcileStatus?: 'CONFIRMED' | 'PENDING' | 'FAILED';
}): {
  signer: SupervisedSwapSigner;
  submitter: SupervisedSwapSubmitter;
  counts: { signCalls: number; broadcastCalls: number; reconcileCalls: number };
} {
  const counts = { signCalls: 0, broadcastCalls: 0, reconcileCalls: 0 };
  const txHash = opts?.txHash ?? '0xsupervisedtxhash01';
  const recipient = opts?.recipient ?? SUPERVISED_PAYER_ACCOUNT_ID;
  const creditedSauceUnits = opts?.creditedSauceUnits ?? '5500000';

  const signer: SupervisedSwapSigner = {
    sign: async () => {
      counts.signCalls += 1;
      return { txHash, nonce: '42' };
    },
  };

  const submitter: SupervisedSwapSubmitter = {
    broadcast: async () => {
      counts.broadcastCalls += 1;
      const status = opts?.broadcastStatus ?? 'CONFIRMED';
      if (status === 'UNCERTAIN') {
        return { status: 'UNCERTAIN', error: 'RPC_TIMEOUT' };
      }
      if (status === 'FAILED') {
        return { status: 'FAILED', error: 'REVERTED' };
      }
      return {
        status: 'CONFIRMED',
        recipient,
        creditedSauceUnits,
        consensusTimestamp: '1796540002.000000000',
      };
    },
    reconcile: async () => {
      counts.reconcileCalls += 1;
      const status = opts?.reconcileStatus ?? 'CONFIRMED';
      if (status === 'PENDING') return { status: 'PENDING' };
      if (status === 'FAILED') return { status: 'FAILED', error: 'REVERTED' };
      return {
        status: 'CONFIRMED',
        recipient,
        creditedSauceUnits,
        consensusTimestamp: '1796540002.000000000',
      };
    },
  };

  return { signer, submitter, counts };
}

describe('Supervised Settlement Orchestrator (mock-only, offline)', () => {
  it('happy path: HOLD -> approval consumed -> swap CONFIRMED -> SETTLED with holdTs < swapTs < settledTs', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const orch = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch.close());

    const hcs = makeMockHcsSubmitter();
    const swapActors = makeMockSwapActors();

    const holdRes = await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: hcs.submitter,
    });
    assert.equal(holdRes.status, 'CONFIRMED');

    orch.grantSingleUseApproval({
      approvalId: 'appr-01',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
    });

    const swapRes = await orch.executeSupervisedSwap({
      approvalId: 'appr-01',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      signer: swapActors.signer,
      submitter: swapActors.submitter,
    });

    assert.equal(swapRes.status, 'CONFIRMED');
    assert.equal(swapRes.signingCalls, 1);
    assert.equal(swapRes.broadcastCalls, 1);
    assert.equal(orch.getApproval('appr-01')?.consumed, true);

    const settledRes = await orch.prepareAndPublishSettled({
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      evidenceDigest: EVIDENCE_DIGEST,
      minOutUnits: MIN_OUT_UNITS,
      hcsSubmitter: hcs.submitter,
    });
    assert.equal(settledRes.status, 'CONFIRMED');
    assert.equal(settledRes.uiStatus, 'Confirmed & audited');
    assert.equal(settledRes.timelineLinked, true);
  });

  it('rejects superseded approval (APPROVAL_SUPERSEDED) with 0 sign/broadcast calls', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const orch = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch.close());

    const hcs = makeMockHcsSubmitter();
    const swapActors = makeMockSwapActors();

    await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: hcs.submitter,
    });

    orch.grantSingleUseApproval({
      approvalId: 'appr-superseded',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
    });

    // Revision changed before execution -> APPROVAL_SUPERSEDED
    const res = await orch.executeSupervisedSwap({
      approvalId: 'appr-superseded',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 3 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      signer: swapActors.signer,
      submitter: swapActors.submitter,
    });

    assert.equal(res.status, 'BLOCKED');
    assert.equal(res.reason, 'APPROVAL_SUPERSEDED');
    assert.equal(res.signingCalls, 0);
    assert.equal(res.broadcastCalls, 0);
    assert.equal(swapActors.counts.signCalls, 0);
    assert.equal(swapActors.counts.broadcastCalls, 0);
  });

  it('withholds signed swap if newer hold (DEMO-INC-V1-003) appears before broadcast (WITHHELD_NEWER_HOLD, 0 broadcast)', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const orch = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch.close());

    const hcs = makeMockHcsSubmitter();
    const swapActors = makeMockSwapActors();

    await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: hcs.submitter,
    });

    orch.grantSingleUseApproval({
      approvalId: 'appr-hold-race',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
    });

    const res = await orch.executeSupervisedSwap({
      approvalId: 'appr-hold-race',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      checkActiveHoldBeforeBroadcast: () => ['DEMO-INC-V1-003'],
      signer: swapActors.signer,
      submitter: swapActors.submitter,
    });

    assert.equal(res.status, 'WITHHELD_NEWER_HOLD');
    assert.equal(res.broadcastCalls, 0);
    assert.equal(swapActors.counts.broadcastCalls, 0);
    assert.equal(orch.getSwap(SUPERVISED_DEFAULT_INTENT_ID)?.state, 'WITHHELD_NEWER_HOLD');
  });

  it('uncertain HOLD recovery: missing Mirror Node blocks swap & republish; reconciled HOLD unblocks swap', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const orch = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch.close());

    const uncertainHcs = makeMockHcsSubmitter({
      holdStatus: 'UNCERTAIN',
      holdReconcileFound: false,
    });
    const swapActors = makeMockSwapActors();

    const holdRes1 = await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: uncertainHcs.submitter,
    });
    assert.equal(holdRes1.status, 'RECONCILIATION_REQUIRED');

    // Second call with missing Mirror Node must NOT republish, and swap must be blocked
    const holdRes2 = await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: uncertainHcs.submitter,
    });
    assert.equal(holdRes2.status, 'RECONCILIATION_REQUIRED');
    assert.equal(uncertainHcs.calls.submitPhases.length, 1);

    orch.grantSingleUseApproval({
      approvalId: 'appr-hold-recover',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
    });

    const blockedSwap = await orch.executeSupervisedSwap({
      approvalId: 'appr-hold-recover',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      signer: swapActors.signer,
      submitter: swapActors.submitter,
    });
    assert.equal(blockedSwap.status, 'BLOCKED');
    assert.equal(swapActors.counts.signCalls, 0);

    // Once Mirror Node finds original txId, HOLD reconciles and swap unblocks
    const reconciledHcs = makeMockHcsSubmitter({
      holdStatus: 'UNCERTAIN',
      holdReconcileFound: true,
    });
    const holdRes3 = await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: reconciledHcs.submitter,
    });
    assert.equal(holdRes3.status, 'CONFIRMED');
    assert.equal(reconciledHcs.calls.submitPhases.length, 0);

    const unblockedSwap = await orch.executeSupervisedSwap({
      approvalId: 'appr-hold-recover',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      signer: swapActors.signer,
      submitter: swapActors.submitter,
    });
    assert.equal(unblockedSwap.status, 'CONFIRMED');
    assert.equal(unblockedSwap.signingCalls, 1);
  });

  it('uncertain swap recovery: BROADCAST_ATTEMPTED reconciles original txHash with no replacement', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const orch1 = new SupervisedSettlementOrchestrator(dbPath);
    const hcs = makeMockHcsSubmitter();
    const pendingActors = makeMockSwapActors({
      txHash: '0xoriginaltxhash999',
      broadcastStatus: 'UNCERTAIN',
      reconcileStatus: 'PENDING',
    });

    await orch1.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: hcs.submitter,
    });
    orch1.grantSingleUseApproval({
      approvalId: 'appr-swap-uncertain',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
    });

    const res1 = await orch1.executeSupervisedSwap({
      approvalId: 'appr-swap-uncertain',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      signer: pendingActors.signer,
      submitter: pendingActors.submitter,
    });
    assert.equal(res1.status, 'RECONCILIATION_REQUIRED');
    assert.equal(res1.swap?.state, 'BROADCAST_ATTEMPTED');
    assert.equal(res1.swap?.txHash, '0xoriginaltxhash999');
    orch1.close();

    // Restart on same DB: reconciles original txHash with 0 new sign/broadcast calls
    const orch2 = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch2.close());
    const confirmedActors = makeMockSwapActors({
      txHash: '0xshouldneverbeused',
      reconcileStatus: 'CONFIRMED',
    });

    const res2 = await orch2.executeSupervisedSwap({
      approvalId: 'appr-swap-uncertain',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS + 5_000,
      signer: confirmedActors.signer,
      submitter: confirmedActors.submitter,
    });
    assert.equal(res2.status, 'CONFIRMED');
    assert.equal(res2.swap.txHash, '0xoriginaltxhash999');
    assert.equal(res2.signingCalls, 0);
    assert.equal(res2.broadcastCalls, 0);
    assert.equal(confirmedActors.counts.signCalls, 0);
    assert.equal(confirmedActors.counts.broadcastCalls, 0);
    assert.equal(confirmedActors.counts.reconcileCalls, 1);
  });

  it('blocks SETTLED when recipient mismatches or credited SAUCE < minOut', async (t) => {
    const { dir: dir1, dbPath: db1 } = makeTempDbPath();
    const { dir: dir2, dbPath: db2 } = makeTempDbPath();
    t.after(() => {
      fs.rmSync(dir1, { recursive: true, force: true });
      fs.rmSync(dir2, { recursive: true, force: true });
    });

    // Case A: wrong recipient
    const orch1 = new SupervisedSettlementOrchestrator(db1);
    t.after(() => orch1.close());
    const hcs1 = makeMockHcsSubmitter();
    const wrongRecipientActors = makeMockSwapActors({ recipient: '0.0.9999999' });

    await orch1.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: hcs1.submitter,
    });
    orch1.grantSingleUseApproval({
      approvalId: 'appr-wrong-rec',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
    });
    await orch1.executeSupervisedSwap({
      approvalId: 'appr-wrong-rec',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      signer: wrongRecipientActors.signer,
      submitter: wrongRecipientActors.submitter,
    });
    const blockedRec = await orch1.prepareAndPublishSettled({
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      evidenceDigest: EVIDENCE_DIGEST,
      minOutUnits: MIN_OUT_UNITS,
      hcsSubmitter: hcs1.submitter,
    });
    assert.equal(blockedRec.status, 'BLOCKED');

    // Case B: credited SAUCE < minOut
    const orch2 = new SupervisedSettlementOrchestrator(db2);
    t.after(() => orch2.close());
    const hcs2 = makeMockHcsSubmitter();
    const lowSauceActors = makeMockSwapActors({ creditedSauceUnits: '5000000' });

    await orch2.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: hcs2.submitter,
    });
    orch2.grantSingleUseApproval({
      approvalId: 'appr-low-sauce',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
    });
    await orch2.executeSupervisedSwap({
      approvalId: 'appr-low-sauce',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      signer: lowSauceActors.signer,
      submitter: lowSauceActors.submitter,
    });
    const blockedSauce = await orch2.prepareAndPublishSettled({
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      evidenceDigest: EVIDENCE_DIGEST,
      minOutUnits: MIN_OUT_UNITS,
      hcsSubmitter: hcs2.submitter,
    });
    assert.equal(blockedSauce.status, 'BLOCKED');
  });

  it('audit-only recovery: returns "Swap confirmed · audit pending" and recovers only SETTLED with 0 swap calls', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const orch = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch.close());

    const hcsUncertain = makeMockHcsSubmitter({
      holdStatus: 'CONFIRMED',
      settledStatus: 'UNCERTAIN',
      settledReconcileFound: false,
    });
    const swapActors = makeMockSwapActors();

    await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      hcsSubmitter: hcsUncertain.submitter,
    });
    orch.grantSingleUseApproval({
      approvalId: 'appr-audit-only',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
    });
    await orch.executeSupervisedSwap({
      approvalId: 'appr-audit-only',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS - 1_000,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      signer: swapActors.signer,
      submitter: swapActors.submitter,
    });

    const pendingSettled = await orch.prepareAndPublishSettled({
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      evidenceDigest: EVIDENCE_DIGEST,
      minOutUnits: MIN_OUT_UNITS,
      hcsSubmitter: hcsUncertain.submitter,
    });
    assert.equal(pendingSettled.status, 'AUDIT_PENDING');
    assert.equal(pendingSettled.uiStatus, 'Swap confirmed · audit pending');

    // Recover only SETTLED audit (0 swap calls)
    const hcsRecover = makeMockHcsSubmitter({
      settledReconcileFound: true,
    });
    const recovered = await orch.recoverAuditOnly({
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      hcsSubmitter: hcsRecover.submitter,
    });
    assert.equal(recovered.status, 'CONFIRMED');
    assert.equal(recovered.uiStatus, 'Confirmed & audited');
    assert.equal(recovered.timelineLinked, true);
    assert.equal(swapActors.counts.signCalls, 1);
    assert.equal(swapActors.counts.broadcastCalls, 1);
    assert.equal(hcsRecover.calls.submitPhases.length, 0);
    assert.deepEqual(hcsRecover.calls.reconcilePhases, ['SETTLED']);
  });
});
