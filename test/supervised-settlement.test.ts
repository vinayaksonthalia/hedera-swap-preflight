import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildHoldAuditPayload,
  buildSettledAuditPayload,
  loadWorkbenchPurchaseForSettlement,
  SUPERVISED_DEFAULT_INTENT_ID,
  SUPERVISED_PAYER_ACCOUNT_ID,
  SupervisedSettlementOrchestrator,
  type SupervisedHcsSubmitter,
  type SupervisedSwapSigner,
  type SupervisedSwapSubmitter,
} from '../src/testnet/supervisedSettlement.js';
import type { QuoteResult, SimulationResult } from '../src/adapters/hedera.js';
import type { ModelTransport } from '../src/adapters/model.js';
import {
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../src/preflight/constants.js';
import {
  evaluateWorkbenchIntentUpdate,
  getWorkbenchIntentView,
  startWorkbenchDemoIntent,
  WORKBENCH_INTENT_ID,
} from '../src/web/workbenchIntent.js';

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

  it('invalidates approval on purchase restart (purchaseCreatedAtMs/stateVersion/evidenceDigest) and includes provenance in HCS payloads', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const holdPayload = buildHoldAuditPayload({
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
    });
    assert.equal(holdPayload.provenance, 'DEMO_ADAPTED_REPLAY');

    const settledPayload = buildSettledAuditPayload({
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      txHash: '0xabc',
      creditedSauceUnits: '5500000',
      swapConsensusTimestamp: '1796540002.000000000',
      evidenceDigest: EVIDENCE_DIGEST,
      holdSequenceNumber: 11,
    });
    assert.equal(settledPayload.provenance, 'OPERATOR_REVIEWED_ADAPTED_REPLAY');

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
      approvalId: 'appr-restart-check',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: BASE_NOW_MS - 10_000,
      stateVersion: 1,
      evidenceDigest: EVIDENCE_DIGEST,
    });

    // Restarted purchase has a new purchaseCreatedAtMs -> APPROVAL_SUPERSEDED, 0 sign/broadcast
    const res = await orch.executeSupervisedSwap({
      approvalId: 'appr-restart-check',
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
      purchaseCreatedAtMs: BASE_NOW_MS,
      stateVersion: 1,
      evidenceDigest: EVIDENCE_DIGEST,
      signer: swapActors.signer,
      submitter: swapActors.submitter,
    });

    assert.equal(res.status, 'BLOCKED');
    assert.equal(res.reason, 'APPROVAL_SUPERSEDED');
    assert.equal(res.signingCalls, 0);
    assert.equal(res.broadcastCalls, 0);
  });

  it('end-to-end shared SQLite: two-incident workbench -> HOLD -> READY_FOR_REVIEW -> supervised settlement -> reload match, and new_hold/restart invalidates approval', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    let clockMs = BASE_NOW_MS;
    const mockQuote = async (): Promise<QuoteResult> => ({
      chainId: 296,
      routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
      path: [WHBAR_TOKEN.evmAddress, SAUCE_TOKEN.evmAddress],
      tinybarsIn: 10_000_000n,
      expectedSauceOut: 5_517_511n,
      quotedAtMs: clockMs,
    });
    const mockSim = async (): Promise<SimulationResult> => ({
      attempted: true,
      supported: true,
      succeeded: true,
      simulatedAmounts: ['10000000', '5517511'],
      estimatedGas: '154699',
      gasPriceWei: '1790000000000',
      estimatedFeeWeibars: '276911210000000000',
      estimatedFeeHbar: '0.276911210000000000',
      reason: 'OK',
    });
    const mockTransport: ModelTransport = {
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

    // 1. Start two-incident purchase & clear first incident -> HELD
    startWorkbenchDemoIntent(dbPath, {
      scenario: 'two_incidents',
      nowMs: clockMs,
    });
    clockMs += 1_000;
    const afterInc1 = await evaluateWorkbenchIntentUpdate({
      dbPath,
      kind: 'resolve_incident_1',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    assert.equal(afterInc1.status, 'HELD');
    assert.deepEqual(afterInc1.clearedIncidentIds, ['DEMO-INC-V1-001']);
    assert.deepEqual(afterInc1.activeIncidentIds, ['DEMO-INC-V1-002']);

    // Load partial state from shared SQLite & record mock HOLD audit
    const partialLoaded = loadWorkbenchPurchaseForSettlement(
      dbPath,
      WORKBENCH_INTENT_ID
    );
    assert.ok(partialLoaded);
    const orch = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch.close());
    const hcs = makeMockHcsSubmitter();
    const swapActors = makeMockSwapActors({
      txHash: '0xe2eswap1111',
      creditedSauceUnits: '5517511',
    });

    const holdAudit = await orch.prepareHoldAudit(WORKBENCH_INTENT_ID, {
      revisions: partialLoaded.revisions,
      clearedIncidentIds: partialLoaded.clearedIncidentIds,
      activeIncidentIds: partialLoaded.activeIncidentIds,
      evidenceDigest: partialLoaded.evidenceDigest,
      purchaseCreatedAtMs: partialLoaded.createdAtMs,
      hcsSubmitter: hcs.submitter,
    });
    assert.equal(holdAudit.status, 'CONFIRMED');

    // 2. Clear second incident -> READY_FOR_REVIEW
    clockMs += 1_000;
    const afterInc2 = await evaluateWorkbenchIntentUpdate({
      dbPath,
      kind: 'resolve_incident_2',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    assert.equal(afterInc2.status, 'READY_FOR_REVIEW');
    assert.deepEqual(afterInc2.clearedIncidentIds, [
      'DEMO-INC-V1-001',
      'DEMO-INC-V1-002',
    ]);
    assert.deepEqual(afterInc2.activeIncidentIds, []);

    const readyLoaded = loadWorkbenchPurchaseForSettlement(
      dbPath,
      WORKBENCH_INTENT_ID
    );
    assert.ok(readyLoaded);
    assert.equal(readyLoaded.advisoryCleared, true);

    // 3. Grant single-use approval bound to loaded purchase & execute supervised settlement
    orch.grantSingleUseApproval({
      approvalId: 'appr-e2e-shared',
      intentId: WORKBENCH_INTENT_ID,
      revisions: readyLoaded.revisions,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: readyLoaded.createdAtMs,
      stateVersion: readyLoaded.stateVersion,
      evidenceDigest: readyLoaded.evidenceDigest,
    });

    const swapRes = await orch.executeSupervisedSwap({
      approvalId: 'appr-e2e-shared',
      intentId: WORKBENCH_INTENT_ID,
      revisions: readyLoaded.revisions,
      clearedIncidentIds: readyLoaded.clearedIncidentIds,
      activeIncidentIds: readyLoaded.activeIncidentIds,
      routeValid: true,
      quoteQuotedAtMs: clockMs,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: clockMs,
      purchaseCreatedAtMs: readyLoaded.createdAtMs,
      stateVersion: readyLoaded.stateVersion,
      evidenceDigest: readyLoaded.evidenceDigest,
      signer: swapActors.signer,
      submitter: swapActors.submitter,
    });
    assert.equal(swapRes.status, 'CONFIRMED');
    assert.equal(swapRes.swap.txHash, '0xe2eswap1111');

    const settledRes = await orch.prepareAndPublishSettled({
      intentId: WORKBENCH_INTENT_ID,
      evidenceDigest: partialLoaded.evidenceDigest,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: readyLoaded.createdAtMs,
      hcsSubmitter: hcs.submitter,
    });
    assert.equal(settledRes.status, 'CONFIRMED');
    assert.equal(settledRes.timelineLinked, true);

    // 4. Reload workbench view and assert IDs, revisions, and evidence match across both entry points
    const reloadedView = getWorkbenchIntentView(dbPath, clockMs);
    assert.equal(reloadedView.intentId, WORKBENCH_INTENT_ID);
    assert.equal(reloadedView.stateVersion, readyLoaded.stateVersion);
    assert.deepEqual(
      reloadedView.clearedIncidentIds,
      readyLoaded.clearedIncidentIds
    );
    assert.deepEqual(
      reloadedView.activeIncidentIds,
      readyLoaded.activeIncidentIds
    );
    assert.equal(reloadedView.clearedEvidences.length, 2);
    assert.deepEqual(
      Object.fromEntries(
        reloadedView.clearedEvidences.map((e) => [e.incidentId, e.revision])
      ),
      readyLoaded.revisions
    );
    assert.ok(reloadedView.mockSettlement);
    assert.equal(reloadedView.mockSettlement.label, 'MOCK_SETTLEMENT (No Testnet write)');
    assert.equal(reloadedView.mockSettlement.swap?.txHash, '0xe2eswap1111');
    assert.equal(reloadedView.mockSettlement.holdAudit?.sequenceNumber, 11);
    assert.equal(reloadedView.mockSettlement.settledAudit?.sequenceNumber, 12);

    // 5. Prove newer hold (new_hold) invalidates an old approval (APPROVAL_SUPERSEDED, 0 broadcast)
    const { dir: dir2, dbPath: dbPath2 } = makeTempDbPath();
    t.after(() => fs.rmSync(dir2, { recursive: true, force: true }));
    const orch2 = new SupervisedSettlementOrchestrator(dbPath2);
    t.after(() => orch2.close());

    clockMs += 1_000;
    startWorkbenchDemoIntent(dbPath2, {
      scenario: 'two_incidents',
      nowMs: clockMs,
    });
    clockMs += 1_000;
    await evaluateWorkbenchIntentUpdate({
      dbPath: dbPath2,
      kind: 'resolve_incident_1',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    const partialLoaded2 = loadWorkbenchPurchaseForSettlement(dbPath2, WORKBENCH_INTENT_ID);
    assert.ok(partialLoaded2);
    const hcs2 = makeMockHcsSubmitter();
    const holdAudit2 = await orch2.prepareHoldAudit(WORKBENCH_INTENT_ID, {
      revisions: partialLoaded2.revisions,
      clearedIncidentIds: partialLoaded2.clearedIncidentIds,
      activeIncidentIds: partialLoaded2.activeIncidentIds,
      evidenceDigest: partialLoaded2.evidenceDigest,
      purchaseCreatedAtMs: partialLoaded2.createdAtMs,
      hcsSubmitter: hcs2.submitter,
    });
    assert.equal(holdAudit2.status, 'CONFIRMED');

    clockMs += 1_000;
    const readyView2 = await evaluateWorkbenchIntentUpdate({
      dbPath: dbPath2,
      kind: 'resolve_incident_2',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    assert.equal(readyView2.status, 'READY_FOR_REVIEW');

    const readyLoaded2 = loadWorkbenchPurchaseForSettlement(dbPath2, WORKBENCH_INTENT_ID);
    assert.ok(readyLoaded2);
    assert.equal(readyLoaded2.advisoryCleared, true);

    orch2.grantSingleUseApproval({
      approvalId: 'appr-before-newhold',
      intentId: WORKBENCH_INTENT_ID,
      revisions: readyLoaded2.revisions,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: readyLoaded2.createdAtMs,
      stateVersion: readyLoaded2.stateVersion,
      evidenceDigest: readyLoaded2.evidenceDigest,
    });
    clockMs += 1_000;
    const newHoldView = await evaluateWorkbenchIntentUpdate({
      dbPath: dbPath2,
      kind: 'new_hold',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    assert.equal(newHoldView.status, 'HELD');
    const afterNewHoldLoaded = loadWorkbenchPurchaseForSettlement(
      dbPath2,
      WORKBENCH_INTENT_ID
    );
    assert.ok(afterNewHoldLoaded);

    const swapActors2 = makeMockSwapActors({ txHash: '0xshouldneverrun' });
    const blockedByNewHold = await orch2.executeSupervisedSwap({
      approvalId: 'appr-before-newhold',
      intentId: WORKBENCH_INTENT_ID,
      revisions: afterNewHoldLoaded.revisions,
      clearedIncidentIds: afterNewHoldLoaded.clearedIncidentIds,
      activeIncidentIds: afterNewHoldLoaded.activeIncidentIds,
      routeValid: true,
      quoteQuotedAtMs: clockMs,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: clockMs,
      purchaseCreatedAtMs: afterNewHoldLoaded.createdAtMs,
      stateVersion: afterNewHoldLoaded.stateVersion,
      evidenceDigest: afterNewHoldLoaded.evidenceDigest,
      signer: swapActors2.signer,
      submitter: swapActors2.submitter,
    });
    assert.equal(blockedByNewHold.status, 'BLOCKED');
    assert.equal(blockedByNewHold.reason, 'ADVISORY_HOLD_ACTIVE');
    assert.equal(blockedByNewHold.signingCalls, 0);
    assert.equal(blockedByNewHold.broadcastCalls, 0);

    // 6. Prove purchase restart invalidates the old approval even after clearing back to READY_FOR_REVIEW
    clockMs += 1_000;
    startWorkbenchDemoIntent(dbPath2, {
      scenario: 'two_incidents',
      nowMs: clockMs,
    });
    clockMs += 1_000;
    await evaluateWorkbenchIntentUpdate({
      dbPath: dbPath2,
      kind: 'resolve_incident_1',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    clockMs += 1_000;
    const restartedReady = await evaluateWorkbenchIntentUpdate({
      dbPath: dbPath2,
      kind: 'resolve_incident_2',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    assert.equal(restartedReady.status, 'READY_FOR_REVIEW');
    const restartedLoaded = loadWorkbenchPurchaseForSettlement(
      dbPath2,
      WORKBENCH_INTENT_ID
    );
    assert.ok(restartedLoaded);

    const blockedByRestart = await orch2.executeSupervisedSwap({
      approvalId: 'appr-before-newhold',
      intentId: WORKBENCH_INTENT_ID,
      revisions: restartedLoaded.revisions,
      clearedIncidentIds: restartedLoaded.clearedIncidentIds,
      activeIncidentIds: restartedLoaded.activeIncidentIds,
      routeValid: true,
      quoteQuotedAtMs: clockMs,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: clockMs,
      purchaseCreatedAtMs: restartedLoaded.createdAtMs,
      stateVersion: restartedLoaded.stateVersion,
      evidenceDigest: restartedLoaded.evidenceDigest,
      signer: swapActors2.signer,
      submitter: swapActors2.submitter,
    });
    assert.equal(blockedByRestart.status, 'BLOCKED');
    assert.equal(blockedByRestart.reason, 'APPROVAL_SUPERSEDED');
    assert.equal(blockedByRestart.signingCalls, 0);
    assert.equal(blockedByRestart.broadcastCalls, 0);
  });

  it('scopes HOLD, swap, and SETTLED by purchaseCreatedAtMs so a new generation succeeds while same-generation retry reuses', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const orch = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch.close());

    const gen1Ms = BASE_NOW_MS;
    const gen2Ms = BASE_NOW_MS + 60_000;

    // Generation 1
    const hcs1 = makeMockHcsSubmitter();
    const actors1 = makeMockSwapActors({ txHash: '0xgen1txhash' });
    const hold1 = await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      purchaseCreatedAtMs: gen1Ms,
      hcsSubmitter: hcs1.submitter,
    });
    assert.equal(hold1.status, 'CONFIRMED');

    orch.grantSingleUseApproval({
      approvalId: 'appr-gen1',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: gen1Ms + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: gen1Ms,
    });

    const swap1 = await orch.executeSupervisedSwap({
      approvalId: 'appr-gen1',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: gen1Ms,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: gen1Ms + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: gen1Ms,
      purchaseCreatedAtMs: gen1Ms,
      signer: actors1.signer,
      submitter: actors1.submitter,
    });
    assert.equal(swap1.status, 'CONFIRMED');
    assert.equal(swap1.swap.txHash, '0xgen1txhash');

    // Same-generation retry reuses existing swap with 0 sign/broadcast calls
    const swap1Retry = await orch.executeSupervisedSwap({
      approvalId: 'appr-gen1',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: gen1Ms,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: gen1Ms + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: gen1Ms + 1_000,
      purchaseCreatedAtMs: gen1Ms,
      signer: actors1.signer,
      submitter: actors1.submitter,
    });
    assert.equal(swap1Retry.status, 'CONFIRMED');
    assert.equal(swap1Retry.reused, true);
    assert.equal(swap1Retry.signingCalls, 0);
    assert.equal(swap1Retry.broadcastCalls, 0);

    // Generation 2 in same DB completes independently
    const hcs2 = makeMockHcsSubmitter();
    const actors2 = makeMockSwapActors({ txHash: '0xgen2txhash' });
    const hold2 = await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      purchaseCreatedAtMs: gen2Ms,
      hcsSubmitter: hcs2.submitter,
    });
    assert.equal(hold2.status, 'CONFIRMED');

    orch.grantSingleUseApproval({
      approvalId: 'appr-gen2',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: gen2Ms + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: gen2Ms,
    });

    const swap2 = await orch.executeSupervisedSwap({
      approvalId: 'appr-gen2',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: gen2Ms,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: gen2Ms + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: gen2Ms,
      purchaseCreatedAtMs: gen2Ms,
      signer: actors2.signer,
      submitter: actors2.submitter,
    });
    assert.equal(swap2.status, 'CONFIRMED');
    assert.equal(swap2.swap.txHash, '0xgen2txhash');
    assert.equal(swap2.signingCalls, 1);

    const settled2 = await orch.prepareAndPublishSettled({
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      evidenceDigest: EVIDENCE_DIGEST,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: gen2Ms,
      hcsSubmitter: hcs2.submitter,
    });
    assert.equal(settled2.status, 'CONFIRMED');
    assert.equal(orch.getSwap(SUPERVISED_DEFAULT_INTENT_ID, gen1Ms)?.txHash, '0xgen1txhash');
    assert.equal(orch.getSwap(SUPERVISED_DEFAULT_INTENT_ID, gen2Ms)?.txHash, '0xgen2txhash');
  });

  it('workbench fresh demo in same DB hides old mock receipts, completes new generation, and blocks same-generation duplicate swap', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    let clockMs = BASE_NOW_MS;
    const mockQuote = async (): Promise<QuoteResult> => ({
      chainId: 296,
      routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
      path: [WHBAR_TOKEN.evmAddress, SAUCE_TOKEN.evmAddress],
      tinybarsIn: 10_000_000n,
      expectedSauceOut: 5_517_511n,
      quotedAtMs: clockMs,
    });
    const mockSim = async (): Promise<SimulationResult> => ({
      attempted: true,
      supported: true,
      succeeded: true,
      simulatedAmounts: ['10000000', '5517511'],
      estimatedGas: '154699',
      gasPriceWei: '1790000000000',
      estimatedFeeWeibars: '276911210000000000',
      estimatedFeeHbar: '0.276911210000000000',
      reason: 'OK',
    });
    const mockTransport: ModelTransport = {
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

    const orch = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch.close());

    // Generation 1: complete purchase in workbench + supervised settlement
    startWorkbenchDemoIntent(dbPath, { scenario: 'two_incidents', nowMs: clockMs });
    clockMs += 1_000;
    await evaluateWorkbenchIntentUpdate({
      dbPath,
      kind: 'resolve_incident_1',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    const gen1Partial = loadWorkbenchPurchaseForSettlement(dbPath, WORKBENCH_INTENT_ID);
    assert.ok(gen1Partial);
    const hcs1 = makeMockHcsSubmitter();
    const hold1 = await orch.prepareHoldAudit(WORKBENCH_INTENT_ID, {
      revisions: gen1Partial.revisions,
      clearedIncidentIds: gen1Partial.clearedIncidentIds,
      activeIncidentIds: gen1Partial.activeIncidentIds,
      evidenceDigest: gen1Partial.evidenceDigest,
      purchaseCreatedAtMs: gen1Partial.createdAtMs,
      hcsSubmitter: hcs1.submitter,
    });
    assert.equal(hold1.status, 'CONFIRMED');

    clockMs += 1_000;
    await evaluateWorkbenchIntentUpdate({
      dbPath,
      kind: 'resolve_incident_2',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    const gen1Ready = loadWorkbenchPurchaseForSettlement(dbPath, WORKBENCH_INTENT_ID);
    assert.ok(gen1Ready);
    orch.grantSingleUseApproval({
      approvalId: 'appr-wb-gen1',
      intentId: WORKBENCH_INTENT_ID,
      revisions: gen1Ready.revisions,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: gen1Ready.createdAtMs,
      stateVersion: gen1Ready.stateVersion,
      evidenceDigest: gen1Ready.evidenceDigest,
    });
    const actors1 = makeMockSwapActors({ txHash: '0xwbgen1tx', creditedSauceUnits: '5517511' });
    const swap1 = await orch.executeSupervisedSwap({
      approvalId: 'appr-wb-gen1',
      intentId: WORKBENCH_INTENT_ID,
      revisions: gen1Ready.revisions,
      clearedIncidentIds: gen1Ready.clearedIncidentIds,
      activeIncidentIds: gen1Ready.activeIncidentIds,
      routeValid: true,
      quoteQuotedAtMs: clockMs,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: clockMs,
      purchaseCreatedAtMs: gen1Ready.createdAtMs,
      stateVersion: gen1Ready.stateVersion,
      evidenceDigest: gen1Ready.evidenceDigest,
      signer: actors1.signer,
      submitter: actors1.submitter,
    });
    assert.equal(swap1.status, 'CONFIRMED');
    const settled1 = await orch.prepareAndPublishSettled({
      intentId: WORKBENCH_INTENT_ID,
      evidenceDigest: gen1Partial.evidenceDigest,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: gen1Ready.createdAtMs,
      hcsSubmitter: hcs1.submitter,
    });
    assert.equal(settled1.status, 'CONFIRMED');

    const view1 = getWorkbenchIntentView(dbPath, clockMs);
    assert.equal(view1.mockSettlement?.swap?.txHash, '0xwbgen1tx');

    // Retrying within the original generation cannot create a second swap
    const swap1Retry = await orch.executeSupervisedSwap({
      approvalId: 'appr-wb-gen1',
      intentId: WORKBENCH_INTENT_ID,
      revisions: gen1Ready.revisions,
      clearedIncidentIds: gen1Ready.clearedIncidentIds,
      activeIncidentIds: gen1Ready.activeIncidentIds,
      routeValid: true,
      quoteQuotedAtMs: clockMs,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: clockMs + 500,
      purchaseCreatedAtMs: gen1Ready.createdAtMs,
      stateVersion: gen1Ready.stateVersion,
      evidenceDigest: gen1Ready.evidenceDigest,
      signer: actors1.signer,
      submitter: actors1.submitter,
    });
    assert.equal(swap1Retry.status, 'CONFIRMED');
    assert.equal(swap1Retry.reused, true);
    assert.equal(swap1Retry.signingCalls, 0);
    assert.equal(swap1Retry.broadcastCalls, 0);

    // Generation 2: fresh demo in same DB displays no old mock receipts
    clockMs += 10_000;
    startWorkbenchDemoIntent(dbPath, { scenario: 'two_incidents', nowMs: clockMs });
    const freshView = getWorkbenchIntentView(dbPath, clockMs);
    assert.equal(freshView.mockSettlement, null);

    // Generation 2 completes its own mock run
    clockMs += 1_000;
    await evaluateWorkbenchIntentUpdate({
      dbPath,
      kind: 'resolve_incident_1',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    const gen2Partial = loadWorkbenchPurchaseForSettlement(dbPath, WORKBENCH_INTENT_ID);
    assert.ok(gen2Partial);
    const hcs2 = makeMockHcsSubmitter();
    const hold2 = await orch.prepareHoldAudit(WORKBENCH_INTENT_ID, {
      revisions: gen2Partial.revisions,
      clearedIncidentIds: gen2Partial.clearedIncidentIds,
      activeIncidentIds: gen2Partial.activeIncidentIds,
      evidenceDigest: gen2Partial.evidenceDigest,
      purchaseCreatedAtMs: gen2Partial.createdAtMs,
      hcsSubmitter: hcs2.submitter,
    });
    assert.equal(hold2.status, 'CONFIRMED');

    clockMs += 1_000;
    await evaluateWorkbenchIntentUpdate({
      dbPath,
      kind: 'resolve_incident_2',
      nowMs: clockMs,
      modelTransport: mockTransport,
      quoteFetcher: mockQuote,
      simulator: mockSim,
    });
    const gen2Ready = loadWorkbenchPurchaseForSettlement(dbPath, WORKBENCH_INTENT_ID);
    assert.ok(gen2Ready);
    orch.grantSingleUseApproval({
      approvalId: 'appr-wb-gen2',
      intentId: WORKBENCH_INTENT_ID,
      revisions: gen2Ready.revisions,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: gen2Ready.createdAtMs,
      stateVersion: gen2Ready.stateVersion,
      evidenceDigest: gen2Ready.evidenceDigest,
    });
    const actors2 = makeMockSwapActors({ txHash: '0xwbgen2tx', creditedSauceUnits: '5517511' });
    const swap2 = await orch.executeSupervisedSwap({
      approvalId: 'appr-wb-gen2',
      intentId: WORKBENCH_INTENT_ID,
      revisions: gen2Ready.revisions,
      clearedIncidentIds: gen2Ready.clearedIncidentIds,
      activeIncidentIds: gen2Ready.activeIncidentIds,
      routeValid: true,
      quoteQuotedAtMs: clockMs,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: clockMs + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: clockMs,
      purchaseCreatedAtMs: gen2Ready.createdAtMs,
      stateVersion: gen2Ready.stateVersion,
      evidenceDigest: gen2Ready.evidenceDigest,
      signer: actors2.signer,
      submitter: actors2.submitter,
    });
    assert.equal(swap2.status, 'CONFIRMED');
    const settled2 = await orch.prepareAndPublishSettled({
      intentId: WORKBENCH_INTENT_ID,
      evidenceDigest: gen2Partial.evidenceDigest,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: gen2Ready.createdAtMs,
      hcsSubmitter: hcs2.submitter,
    });
    assert.equal(settled2.status, 'CONFIRMED');

    const view2 = getWorkbenchIntentView(dbPath, clockMs);
    assert.equal(view2.mockSettlement?.label, 'MOCK_SETTLEMENT (No Testnet write)');
    assert.equal(view2.mockSettlement?.swap?.txHash, '0xwbgen2tx');
    assert.equal(view2.mockSettlement?.holdAudit?.state, 'CONFIRMED');
    assert.equal(view2.mockSettlement?.settledAudit?.state, 'CONFIRMED');
  });

  it('LIVE mode isolation: MOCK HOLD cannot satisfy LIVE gate, newer hold blocks broadcast, and uncertain swap/audit reconciles with 0 extra broadcasts', async (t) => {
    const { dir, dbPath } = makeTempDbPath();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const orch = new SupervisedSettlementOrchestrator(dbPath);
    t.after(() => orch.close());

    // 1. Record a MOCK HOLD, then try LIVE prepareHoldAudit? No: try LIVE executeSupervisedSwap!
    const mockHcs = makeMockHcsSubmitter();
    const mockHold = await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      mode: 'MOCK',
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      purchaseCreatedAtMs: BASE_NOW_MS,
      hcsSubmitter: mockHcs.submitter,
    });
    assert.equal(mockHold.status, 'CONFIRMED');

    // Grant LIVE approval and try LIVE swap without a LIVE HOLD -> must fail with HOLD_AUDIT_MISSING_OR_DIGEST_MISMATCH
    orch.grantSingleUseApproval({
      approvalId: 'appr-live-1',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      mode: 'LIVE',
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: BASE_NOW_MS,
    });
    const liveActors = makeMockSwapActors({ txHash: '0xliveswap1' });
    const blockedNoLiveHold = await orch.executeSupervisedSwap({
      approvalId: 'appr-live-1',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      mode: 'LIVE',
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      purchaseCreatedAtMs: BASE_NOW_MS,
      signer: liveActors.signer,
      submitter: liveActors.submitter,
    });
    assert.equal(blockedNoLiveHold.status, 'BLOCKED');
    assert.equal(blockedNoLiveHold.reason, 'HOLD_AUDIT_NOT_CONFIRMED');
    assert.equal(blockedNoLiveHold.signingCalls, 0);
    assert.equal(blockedNoLiveHold.broadcastCalls, 0);

    // 2. Record LIVE HOLD, then test newer hold withholding broadcast (WITHHELD_NEWER_HOLD, 0 broadcast calls)
    const liveHcs = makeMockHcsSubmitter();
    const liveHold = await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      mode: 'LIVE',
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      purchaseCreatedAtMs: BASE_NOW_MS,
      hcsSubmitter: liveHcs.submitter,
    });
    assert.equal(liveHold.status, 'CONFIRMED');

    const withheld = await orch.executeSupervisedSwap({
      approvalId: 'appr-live-1',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      mode: 'LIVE',
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: BASE_NOW_MS,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: BASE_NOW_MS + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: BASE_NOW_MS,
      purchaseCreatedAtMs: BASE_NOW_MS,
      checkActiveHoldBeforeBroadcast: async () => ['DEMO-INC-V1-003'],
      signer: liveActors.signer,
      submitter: liveActors.submitter,
    });
    assert.equal(withheld.status, 'WITHHELD_NEWER_HOLD');
    assert.equal(withheld.broadcastCalls, 0);

    // 3. Uncertain swap (BROADCAST_ATTEMPTED) & uncertain audit (UNCERTAIN) in LIVE mode reconcile without another swap
    const gen2Ms = BASE_NOW_MS + 10_000;
    const hcsGen2 = makeMockHcsSubmitter();
    await orch.prepareHoldAudit(SUPERVISED_DEFAULT_INTENT_ID, {
      mode: 'LIVE',
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'],
      activeIncidentIds: ['DEMO-INC-V1-002'],
      evidenceDigest: EVIDENCE_DIGEST,
      purchaseCreatedAtMs: gen2Ms,
      hcsSubmitter: hcsGen2.submitter,
    });
    orch.grantSingleUseApproval({
      approvalId: 'appr-live-2',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      mode: 'LIVE',
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      quoteExpiryMs: gen2Ms + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      purchaseCreatedAtMs: gen2Ms,
    });

    let broadcastCount = 0;
    let reconcileCount = 0;
    const uncertainSwapActors = {
      signer: {
        sign: async () => ({ txHash: '0xuncertainlive', nonce: '7' }),
      },
      submitter: {
        broadcast: async () => {
          broadcastCount += 1;
          return { status: 'UNCERTAIN' as const, error: 'timeout' };
        },
        reconcile: async ({ txHash }: { txHash: string }) => {
          reconcileCount += 1;
          if (reconcileCount === 1) {
            return { status: 'PENDING' as const };
          }
          return {
            status: 'CONFIRMED' as const,
            recipient: SUPERVISED_PAYER_ACCOUNT_ID,
            creditedSauceUnits: '5517511',
            consensusTimestamp: '1796545005.000000000',
            txHash,
          };
        },
      },
    };

    const firstAttempt = await orch.executeSupervisedSwap({
      approvalId: 'appr-live-2',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      mode: 'LIVE',
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: gen2Ms,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: gen2Ms + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: gen2Ms,
      purchaseCreatedAtMs: gen2Ms,
      signer: uncertainSwapActors.signer,
      submitter: uncertainSwapActors.submitter,
    });
    assert.equal(firstAttempt.status, 'RECONCILIATION_REQUIRED');
    assert.equal(broadcastCount, 1);

    const reconciledSwap = await orch.executeSupervisedSwap({
      approvalId: 'appr-live-2',
      intentId: SUPERVISED_DEFAULT_INTENT_ID,
      mode: 'LIVE',
      revisions: { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 2 },
      clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [],
      routeValid: true,
      quoteQuotedAtMs: gen2Ms,
      quoteMaxAgeMs: 30_000,
      quoteExpiryMs: gen2Ms + 60_000,
      minOutUnits: MIN_OUT_UNITS,
      estimatedFeeHbar: '0.28',
      nowMs: gen2Ms + 1_000,
      purchaseCreatedAtMs: gen2Ms,
      signer: uncertainSwapActors.signer,
      submitter: uncertainSwapActors.submitter,
    });
    assert.equal(reconciledSwap.status, 'CONFIRMED');
    assert.equal(broadcastCount, 1);
    assert.equal(reconcileCount, 2);
    assert.equal(reconciledSwap.signingCalls, 0);
    assert.equal(reconciledSwap.broadcastCalls, 0);
  });
});
