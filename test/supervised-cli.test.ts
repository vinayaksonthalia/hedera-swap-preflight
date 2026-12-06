import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { runSupervisedSettlementCli } from '../src/cli/supervisedSettlement.js';
import { proposedLiveHold, settlementApproval } from '../src/cli/supervisedLive.js';
import { SAUCE_TOKEN, SAUCERSWAP_V1_ROUTER, WHBAR_TOKEN } from '../src/preflight/constants.js';
import {
  loadWorkbenchPurchaseForSettlement, sha256Hex, SUPERVISED_PAYER_ACCOUNT_ID, SUPERVISED_TOPIC_ID,
} from '../src/testnet/supervisedSettlement.js';
import { comparePublishedKey, type SupervisedLiveAdapters } from '../src/testnet/supervisedLiveAdapters.js';
import { evaluateWorkbenchIntentUpdate, startWorkbenchDemoIntent } from '../src/web/workbenchIntent.js';

const MIN_OUT = '5462335';
const HASH = '0x' + 'a'.repeat(64);

async function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supervised-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'workbench.sqlite');
  const ledgerPath = path.join(dir, 'live.sqlite');
  let now = 1_796_500_000_000;
  const generation = String(now);
  startWorkbenchDemoIntent(dbPath, { scenario: 'two_incidents', nowMs: now });
  const update = async (kind: 'resolve_incident_1' | 'resolve_incident_2' | 'new_hold') =>
    evaluateWorkbenchIntentUpdate({
      dbPath, kind, nowMs: ++now,
      modelTransport: { complete: async () => JSON.stringify({
        recommendation: 'EXECUTE',
        relevantNoticeIds: ['demo-replay-inc-1-rev3'],
        affectedRoute: 'SaucerSwap V1 Testnet WHBAR -> SAUCE',
        incidentStatus: 'Resolved',
        clearedScope: 'SaucerSwap V1 Testnet',
        supportingText: ['SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.'],
      }) },
      quoteFetcher: async () => ({
        chainId: 296, routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
        path: [WHBAR_TOKEN.evmAddress, SAUCE_TOKEN.evmAddress] as const,
        tinybarsIn: 10_000_000n, expectedSauceOut: 5_517_511n, quotedAtMs: now,
      }),
      simulator: async () => ({
        attempted: true, supported: true, succeeded: true, simulatedAmounts: ['10000000', '5517511'],
        estimatedGas: '154699', gasPriceWei: '1790000000000',
        estimatedFeeWeibars: '276911210000000000', estimatedFeeHbar: '0.276911210000000000', reason: 'OK',
      }),
    });
  assert.equal((await update('resolve_incident_1')).status, 'HELD');
  function snapshot() {
    const current = loadWorkbenchPurchaseForSettlement(dbPath);
    assert.ok(current);
    return current;
  }
  const holdPayload = proposedLiveHold(snapshot());
  const holdApproval = sha256Hex(JSON.stringify(holdPayload));
  const state = {
    signs: 0, broadcasts: 0, quoteChecks: 0, gas: '0.34', credit: '5517511',
    holdVisible: true, settledVisible: true, swapVisible: true,
    afterSign: async () => {},
    afterPrepare: async () => {},
    auditSubmitAttempts: [] as string[], writes: new Map<string, string>(), reconciledSwapHashes: [] as string[], reconciledAuditIds: [] as string[],
  };
  const swapConfirmation = () => ({
    status: 'CONFIRMED' as const, recipient: SUPERVISED_PAYER_ACCOUNT_ID,
    creditedSauceUnits: state.credit, consensusTimestamp: '1796500002.000000000',
  });
  const adapters: SupervisedLiveAdapters = {
    checkKeys: async () => ({
      payerKey: 'MATCH', hcsSubmitKey: 'MATCH', payerEvmAddress: 'MATCH', immutableTopicWithoutCustomFees: true,
    }),
    hcs: {
      prepareTxId: ({ phase }) => phase,
      submit: async ({ txId, payloadJson, topicId }) => {
        state.auditSubmitAttempts.push(txId);
        assert.equal(topicId, SUPERVISED_TOPIC_ID);
        assert.ok(!state.writes.has(txId), 'must never replace an attempted HCS transaction');
        state.writes.set(txId, payloadJson);
        throw new Error('SDK_RESPONSE_LOST');
      },
      reconcile: async ({ txId, payloadSha256 }) => {
        state.reconciledAuditIds.push(txId);
        const payload = state.writes.get(txId);
        if (!payload || sha256Hex(payload) !== payloadSha256 ||
          !(txId === 'HOLD' ? state.holdVisible : state.settledVisible)) return { found: false };
        return txId === 'HOLD'
          ? { found: true, sequenceNumber: 10, consensusTimestamp: '1796500001.000000000' }
          : { found: true, sequenceNumber: 11, consensusTimestamp: '1796500003.000000000' };
      },
    },
    prepareSwap: async ({ minOutUnits, beforeSign }) => {
      assert.equal(minOutUnits, MIN_OUT);
      state.quoteChecks++;
      await state.afterPrepare();
      return {
        quotedAtMs: now, maximumGasHbar: state.gas,
        signer: { sign: async () => {
          beforeSign();
          state.signs++;
          await state.afterSign();
          return { txHash: HASH, nonce: '4' };
        } },
      };
    },
    swap: {
      broadcast: async ({ txHash }) => {
        assert.equal(txHash, HASH);
        state.broadcasts++;
        throw new Error('RELAY_RESPONSE_LOST');
      },
      reconcile: async ({ txHash }) => {
        state.reconciledSwapHashes.push(txHash);
        return state.swapVisible ? swapConfirmation() : { status: 'PENDING' };
      },
    },
  };
  const cli = (...args: string[]) => runSupervisedSettlementCli(['--db', dbPath, ...args], {
    ledgerPath, adapters, now: () => now,
  });
  const live = (action: string, ...args: string[]) => cli('--' + action,
    '--confirm', action, '--generation', generation, ...args);
  const hold = () => live('publish-hold', '--max-debit', '2.7', '--approval', holdApproval);
  const approve = () => settlementApproval(snapshot(), MIN_OUT);
  const settle = (approval = approve(), budget = '2.7') => live('settle',
    '--max-debit', budget, '--approval', approval, '--min-out', MIN_OUT);
  const recover = () => live('recover-audit', '--max-debit', '2.7');
  const clear = async () => assert.equal((await update('resolve_incident_2')).status, 'READY_FOR_REVIEW');
  return { cli, hold, clear, settle, approve, update, recover, state, holdPayload, generation, dbPath };
}

test('read-only simple key comparison classifies mismatches and unsupported structures', () => {
  assert.equal(comparePublishedKey('0a', { _type: 'ECDSA_SECP256K1', key: '0A' }), 'MATCH');
  assert.equal(comparePublishedKey('0a', { _type: 'ECDSA_SECP256K1', key: '0b' }), 'MISMATCH');
  assert.equal(comparePublishedKey(undefined, { _type: 'ECDSA_SECP256K1', key: '0a' }), 'UNAVAILABLE');
  assert.equal(comparePublishedKey('0a', { _type: 'ProtobufEncoded', key: '0a' }), 'UNSUPPORTED_KEY_STRUCTURE');
});

test('CLI rejects mock HOLD, unconfirmed actions, and mixed action flags', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.cli('--mock-hold')).ok, true);
  assert.equal((await f.cli('--publish-hold')).ok, false);
  assert.equal((await f.cli('--publish-hold', '--settle')).ok, false);
  await f.clear();
  assert.equal(Reflect.get((await f.settle()).output, 'reason'), 'LIVE_HOLD_NOT_MIRROR_CONFIRMED');
  assert.equal(f.state.writes.size, 0);
  assert.equal(f.state.signs, 0);
});

test('CLI recovers ambiguous HOLD, swap and SETTLED by their original identities', async (t) => {
  const f = await fixture(t);
  f.state.holdVisible = false;
  assert.equal(Reflect.get((await f.hold()).output, 'status'), 'RECONCILIATION_REQUIRED');
  assert.equal(Reflect.get((await f.hold()).output, 'status'), 'RECONCILIATION_REQUIRED');
  await f.clear();
  assert.equal(Reflect.get((await f.settle()).output, 'status'), 'RECONCILIATION_REQUIRED');
  assert.equal(f.state.signs, 0);
  f.state.holdVisible = true;
  f.state.swapVisible = false;
  f.state.settledVisible = false;

  assert.equal(Reflect.get((await f.settle()).output, 'status'), 'RECONCILIATION_REQUIRED');
  assert.equal(Reflect.get((await f.settle()).output, 'reason'), 'USE_AUDIT_RECOVERY_FOR_EXISTING_SWAP');
  f.state.swapVisible = true;
  assert.equal(Reflect.get((await f.recover()).output, 'status'), 'AUDIT_PENDING');
  const settled = JSON.parse(f.state.writes.get('SETTLED')!);
  assert.equal(settled.holdSequenceNumber, 10);
  assert.equal(settled.holdPayloadSha256, sha256Hex(JSON.stringify(f.holdPayload)));
  assert.equal(settled.evidenceDigest, f.holdPayload.evidenceDigest);
  assert.notEqual(settled.clearanceEvidenceDigest, settled.evidenceDigest);
  assert.equal(settled.purchaseCreatedAtMs, Number(f.generation));
  assert.equal(settled.minOutUnits, MIN_OUT);
  assert.equal(settled.txHash, HASH);
  assert.equal(settled.provenance, 'OPERATOR_REVIEWED_ADAPTED_REPLAY');

  f.state.settledVisible = true;
  assert.equal((await f.recover()).ok, true);
  assert.equal((await f.recover()).ok, true);
  assert.deepEqual([...f.state.writes.keys()], ['HOLD', 'SETTLED']);
  assert.deepEqual(f.state.reconciledSwapHashes, [HASH, HASH]);
  assert.equal(f.state.signs, 1);
  assert.equal(f.state.broadcasts, 1);
  assert.equal(f.state.quoteChecks, 1);
});

test('CLI rejects stale approval and over-budget signing exposure', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.hold()).ok, true);
  await f.clear();
  assert.equal(Reflect.get((await f.settle('stale')).output, 'reason'), 'APPROVAL_SUPERSEDED');
  assert.equal(Reflect.get((await f.settle(f.approve(), '2.6')).output, 'reason'), 'EXACT_2_7_HBAR_BUDGET_APPROVAL_REQUIRED');
  f.state.gas = '2.500000000000000001';
  assert.equal(Reflect.get((await f.settle()).output, 'reason'), 'SWAP_GAS_CAP_EXCEEDED');
  assert.equal(f.state.signs, 0);
  assert.equal(f.state.broadcasts, 0);
  assert.equal(f.state.writes.size, 1);
});

test('CLI rechecks intent after quote and simulation and again after signing', async (t) => {
  const fresh = await fixture(t);
  assert.equal((await fresh.hold()).ok, true);
  await fresh.clear();
  fresh.state.afterPrepare = async () => { await fresh.update('new_hold'); };
  assert.equal(Reflect.get((await fresh.settle()).output, 'reason'), 'APPROVAL_SUPERSEDED');
  assert.equal(fresh.state.signs, 0);

  const signed = await fixture(t);
  assert.equal((await signed.hold()).ok, true);
  await signed.clear();
  signed.state.afterSign = async () => { await signed.update('new_hold'); };
  assert.equal(Reflect.get((await signed.settle()).output, 'status'), 'WITHHELD_NEWER_HOLD');
  assert.equal(Reflect.get((await signed.recover()).output, 'reason'), 'NO_BROADCAST_TO_RECOVER');
  assert.equal(signed.state.signs, 1);
  assert.equal(signed.state.broadcasts, 0);
  assert.equal(signed.state.writes.size, 1);
});

test('CLI does not publish SETTLED below the original approved minOut', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.hold()).ok, true);
  await f.clear();
  f.state.credit = '1';
  assert.match(String(Reflect.get((await f.settle()).output, 'reason')), /^INSUFFICIENT_SAUCE_OUT/);
  assert.equal((await f.recover()).ok, false);
  assert.deepEqual([...f.state.writes.keys()], ['HOLD']);
  assert.equal(f.state.broadcasts, 1);
});

test('cumulative live budget survives a second workbench generation while a charge is unresolved', async (t) => {
  const f = await fixture(t);
  f.state.holdVisible = false;
  assert.equal(Reflect.get((await f.hold()).output, 'status'), 'RECONCILIATION_REQUIRED');
  const later = Number(f.generation) + 100;
  startWorkbenchDemoIntent(f.dbPath, { scenario: 'two_incidents', nowMs: later });
  await f.update('resolve_incident_1');
  const next = loadWorkbenchPurchaseForSettlement(f.dbPath);
  assert.ok(next);
  assert.equal(next.createdAtMs, later);
  assert.equal(Reflect.get((await f.cli('--publish-hold', '--confirm', 'publish-hold',
    '--max-debit', '2.7', '--generation', String(later),
    '--approval', sha256Hex(JSON.stringify(proposedLiveHold(next))))).output, 'reason'), 'LIVE_BUDGET_ALREADY_RESERVED');
  assert.deepEqual([...f.state.writes.keys()], ['HOLD']);
});

test('concurrent audit recovery submits at most one SETTLED transaction', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.hold()).ok, true);
  await f.clear();
  f.state.swapVisible = false;
  assert.equal(Reflect.get((await f.settle()).output, 'status'), 'RECONCILIATION_REQUIRED');
  f.state.swapVisible = true;
  const recoveries = await Promise.all([f.recover(), f.recover()]);
  assert.equal(recoveries.some((attempt) => attempt.ok), true);
  assert.deepEqual(f.state.auditSubmitAttempts, ['HOLD', 'SETTLED']);
  assert.deepEqual([...f.state.writes.keys()], ['HOLD', 'SETTLED']);
  assert.equal(f.state.signs, 1);
  assert.equal(f.state.broadcasts, 1);
});
