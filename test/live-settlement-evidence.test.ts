import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { SAUCE_TOKEN, SAUCERSWAP_V1_ROUTER } from '../src/preflight/constants.js';
import {
  auditEventKey, buildHoldAuditPayload, buildSettledAuditPayload, sha256Hex,
  SUPERVISED_PAYER_ACCOUNT_ID, SUPERVISED_TOPIC_ID, SupervisedSettlementOrchestrator, swapRecordKey,
} from '../src/testnet/supervisedSettlement.js';
import { createWorkbenchServer } from '../src/web/server.js';
import { startWorkbenchDemoIntent, WORKBENCH_INTENT_ID } from '../src/web/workbenchIntent.js';
import { MIRROR_NODE_BASE_URL, type FetchLike } from '../src/web/receiptVerifier.js';

const generation = 1796500000000;
const holdTs = '1796500001.000000000';
const swapTs = '1796500002.000000000';
const settledTs = '1796500003.000000000';
const hash = '0x' + 'a'.repeat(64);
const swapId = '0.0.111-1796500001-000000001';
const payer = SUPERVISED_PAYER_ACCOUNT_ID;
const topic = SUPERVISED_TOPIC_ID;

async function fixture(t: TestContext, variant: 'complete' | 'missing' | 'pending' | 'unavailable' |
  'link-mismatch' | 'credit-mismatch' | 'order-mismatch' | 'old' = 'complete') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'live-settlement-evidence-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, 'purchase.sqlite');
  const ledgerPath = path.join(root, 'supervised.sqlite');
  const activeGeneration = variant === 'old' ? generation + 100 : generation;
  startWorkbenchDemoIntent(dbPath, { scenario: 'two_incidents', nowMs: activeGeneration });
  new SupervisedSettlementOrchestrator(ledgerPath).close();
  const mirror = new Map<string, unknown>();
  const calls: string[] = [];

  const db = new DatabaseSync(ledgerPath);
  const approvalDigest = sha256Hex('later clearance');
  const evidenceDigest = sha256Hex('original hold');
  const holdKey = auditEventKey(WORKBENCH_INTENT_ID, 'HOLD', generation, 'LIVE');
  const holdPayload = buildHoldAuditPayload({
    intentId: WORKBENCH_INTENT_ID, revisions: { 'DEMO-INC-V1-001': 2, 'DEMO-INC-V1-002': 1 },
    clearedIncidentIds: ['DEMO-INC-V1-001'], activeIncidentIds: ['DEMO-INC-V1-002'], evidenceDigest,
    purchaseCreatedAtMs: generation, holdStateVersion: 2,
  });
  function audit(phase: 'HOLD' | 'SETTLED', seq: number, ts: string, payload: Record<string, unknown>, state = 'CONFIRMED') {
    const txNs = String(seq).padStart(9, '0');
    const localTxId = `${payer}@1796500000.${txNs}`;
    const mirrorTxId = `${payer}-1796500000-${txNs}`;
    const json = JSON.stringify(payload);
    db.prepare(`INSERT INTO supervised_audit_events
      (event_key, intent_id, mode, purchase_created_at_ms, phase, state, tx_id, sequence_number,
       consensus_timestamp, payload_json, payload_sha256, evidence_digest)
      VALUES (?, ?, 'LIVE', ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      auditEventKey(WORKBENCH_INTENT_ID, phase, generation, 'LIVE'), WORKBENCH_INTENT_ID, generation,
      phase, state, localTxId, seq, ts, json, sha256Hex(json), evidenceDigest,
    );
    mirror.set('/transactions/' + mirrorTxId, { transactions: [{
      transaction_id: mirrorTxId, name: 'CONSENSUSSUBMITMESSAGE', entity_id: topic, result: 'SUCCESS', consensus_timestamp: ts,
    }] });
    mirror.set(`/topics/${topic}/messages/${seq}`, {
      topic_id: topic, message: Buffer.from(json).toString('base64'), sequence_number: seq, consensus_timestamp: ts,
    });
  }
  audit('HOLD', 10, holdTs, holdPayload);
  const settlement = buildSettledAuditPayload({
    intentId: WORKBENCH_INTENT_ID, txHash: hash, creditedSauceUnits: '5517511', swapConsensusTimestamp: swapTs,
    evidenceDigest, holdSequenceNumber: variant === 'link-mismatch' ? 9 : 10,
    liveReferences: {
      purchaseCreatedAtMs: generation, holdPayloadSha256: sha256Hex(JSON.stringify(holdPayload)),
      clearanceEvidenceDigest: approvalDigest, clearanceStateVersion: 3, minOutUnits: '5462335',
    },
  });
  if (variant !== 'missing') audit('SETTLED', 11, variant === 'order-mismatch' ? holdTs : settledTs,
    settlement, variant === 'pending' ? 'UNCERTAIN' : 'CONFIRMED');
  if (variant === 'unavailable') mirror.delete(`/topics/${topic}/messages/11`);
  db.prepare(`INSERT INTO supervised_swaps
    (swap_key,intent_id,mode,purchase_created_at_ms,state,tx_hash,nonce,recipient,credited_sauce_units,swap_consensus_timestamp)
    VALUES (?,?,'LIVE',?,'CONFIRMED',?,'1',?,'5517511',?)`).run(
    swapRecordKey(WORKBENCH_INTENT_ID, generation, 'LIVE'), WORKBENCH_INTENT_ID, generation, hash, payer, swapTs,
  );
  db.prepare(`INSERT INTO supervised_approvals
    (approval_id,intent_id,mode,revisions_json,quote_expiry_ms,min_out_units,purchase_created_at_ms,state_version,evidence_digest,consumed)
    VALUES (?,?,'LIVE','{}',?,'5462335',?,3,?,1)`).run(
    holdKey + ':approval', WORKBENCH_INTENT_ID, generation + 10000, generation, approvalDigest,
  );
  db.close();

  const parent = { transaction_id: swapId, name: 'ETHEREUMTRANSACTION', nonce: 0, consensus_timestamp: swapTs, result: 'SUCCESS' };
  mirror.set('/contracts/results/' + hash, { hash, to: SAUCERSWAP_V1_ROUTER.evmAddress, result: 'SUCCESS', timestamp: swapTs });
  mirror.set('/transactions?timestamp=' + swapTs, { transactions: [parent] });
  mirror.set('/transactions/' + swapId, { transactions: [
    parent, { ...parent, nonce: 1, name: 'CRYPTOTRANSFER', parent_consensus_timestamp: swapTs, token_transfers: [{
      token_id: SAUCE_TOKEN.accountId, account: payer, amount: variant === 'credit-mismatch' ? 1 : 5517511,
    }] },
  ] });
  const fetchMirror: FetchLike = async (input, init) => {
    assert.equal(init?.method, 'GET');
    const url = String(input);
    assert.ok(url.startsWith(MIRROR_NODE_BASE_URL));
    const key = url.slice(MIRROR_NODE_BASE_URL.length);
    calls.push(key);
    return mirror.has(key) ? Response.json(mirror.get(key)) : new Response(null, { status: 404 });
  };

  const server = createWorkbenchServer({ workbenchDbPath: dbPath, liveLedgerPath: ledgerPath,
    mirrorFetch: fetchMirror, nowFn: () => activeGeneration + 1000 });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const endpoint = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const response = await fetch(endpoint + '/api/live-settlement-evidence');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const evidence = await response.json();
  assert.equal(evidence.purchaseCreatedAtMs, activeGeneration);
  assert.equal(evidence.intentId, WORKBENCH_INTENT_ID);
  return { evidence, calls, endpoint };
}

test('workbench verifies the complete purchase chain with direct links and replay provenance', async (t) => {
  const { evidence, calls, endpoint } = await fixture(t);
  assert.deepEqual([evidence.hold.status, evidence.swap.status, evidence.settled.status], ['MATCH', 'MATCH', 'MATCH']);
  assert.equal(evidence.hold.provenance, 'DEMO_ADAPTED_REPLAY');
  assert.equal(evidence.settled.provenance, 'OPERATOR_REVIEWED_ADAPTED_REPLAY');
  assert.match(evidence.swap.detail, /5517511 SAUCE base units/);
  assert.equal(evidence.settled.links[0].url, MIRROR_NODE_BASE_URL + `/topics/${topic}/messages/11`);
  assert.ok(calls.includes('/transactions/' + swapId));
  const intent = await (await fetch(endpoint + '/api/workbench-intent')).json();
  assert.equal(intent.purchaseCreatedAtMs, generation);
  assert.equal(intent.mockSettlement, null);
});

for (const variant of ['missing', 'pending', 'unavailable'] as const) {
  test(`workbench distinguishes ${variant} SETTLED evidence`, async (t) => {
    const { evidence } = await fixture(t, variant);
    assert.equal(evidence.hold.status, 'MATCH');
    assert.equal(evidence.swap.status, 'MATCH');
    assert.equal(evidence.settled.status, variant === 'unavailable' ? 'UNAVAILABLE' : 'PENDING');
  });
}

for (const variant of ['link-mismatch', 'credit-mismatch', 'order-mismatch'] as const) {
  test(`workbench flags settlement ${variant}`, async (t) => {
    const { evidence } = await fixture(t, variant);
    assert.equal(evidence.settled.status, 'MISMATCH');
    if (variant === 'credit-mismatch') assert.equal(evidence.swap.status, 'MISMATCH');
  });
}

test('a new purchase does not show or query evidence from an old generation', async (t) => {
  const { evidence, calls } = await fixture(t, 'old');
  assert.deepEqual([evidence.hold.status, evidence.swap.status, evidence.settled.status], ['PENDING', 'PENDING', 'PENDING']);
  assert.equal(evidence.swap.links.length, 0);
  assert.deepEqual(calls, []);
});

test('recorded supervised evidence verifies without a purchase or ledger and rejects altered public payloads', async (t) => {
  const { RECORDED_SUPERVISED_RUN: reference } = await import('../src/web/recordedSupervisedRun.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recorded-supervised-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { hold, swap, settled, approval, intentId, purchaseCreatedAtMs, topicId } = reference;
  const payloads = [
    buildHoldAuditPayload({
      intentId, purchaseCreatedAtMs, holdStateVersion: 2, evidenceDigest: hold.evidence_digest,
      revisions: { 'DEMO-INC-V1-001': 2, 'DEMO-INC-V1-002': 1 },
      clearedIncidentIds: ['DEMO-INC-V1-001'], activeIncidentIds: ['DEMO-INC-V1-002'],
    }),
    buildSettledAuditPayload({
      intentId, txHash: swap.tx_hash, creditedSauceUnits: swap.credited_sauce_units,
      swapConsensusTimestamp: swap.swap_consensus_timestamp, evidenceDigest: hold.evidence_digest,
      holdSequenceNumber: hold.sequence_number, liveReferences: {
        purchaseCreatedAtMs, holdPayloadSha256: hold.payload_sha256,
        clearanceEvidenceDigest: approval.evidence_digest, clearanceStateVersion: approval.state_version,
        minOutUnits: approval.min_out_units,
      },
    }),
  ];
  const mirror = new Map<string, unknown>();
  for (const [index, audit] of [hold, settled].entries()) {
    const json = JSON.stringify(payloads[index]);
    assert.equal(sha256Hex(json), audit.payload_sha256);
    const id = audit.tx_id.replace('@', '-').replace(/\.(\d+)$/, '-$1');
    mirror.set('/transactions/' + id, { transactions: [{
      transaction_id: id, entity_id: topicId, name: 'CONSENSUSSUBMITMESSAGE', result: 'SUCCESS',
      consensus_timestamp: audit.consensus_timestamp,
    }] });
    mirror.set(`/topics/${topicId}/messages/${audit.sequence_number}`, {
      topic_id: topicId, sequence_number: audit.sequence_number, consensus_timestamp: audit.consensus_timestamp,
      message: Buffer.from(json).toString('base64'),
    });
  }
  const ts = swap.swap_consensus_timestamp;
  const parent = { transaction_id: swapId, name: 'ETHEREUMTRANSACTION', nonce: 0, result: 'SUCCESS', consensus_timestamp: ts };
  mirror.set('/contracts/results/' + swap.tx_hash, {
    hash: swap.tx_hash, to: SAUCERSWAP_V1_ROUTER.evmAddress, result: 'SUCCESS', timestamp: ts,
  });
  mirror.set('/transactions?timestamp=' + ts, { transactions: [parent] });
  mirror.set('/transactions/' + swapId, { transactions: [parent, {
    ...parent, name: 'CRYPTOTRANSFER', nonce: 1, parent_consensus_timestamp: ts,
    token_transfers: [{ token_id: SAUCE_TOKEN.accountId, account: swap.recipient, amount: Number(swap.credited_sauce_units) }],
  }] });
  const server = createWorkbenchServer({
    workbenchDbPath: path.join(root, 'missing-workbench.sqlite'),
    liveLedgerPath: path.join(root, 'missing-live.sqlite'),
    mirrorFetch: async (input, init) => {
      assert.equal(init?.method, 'GET');
      const url = String(input);
      assert.ok(url.startsWith(MIRROR_NODE_BASE_URL));
      const value = mirror.get(url.slice(MIRROR_NODE_BASE_URL.length));
      return value ? Response.json(value) : new Response(null, { status: 404 });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); });
  const base = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const read = async (route: string) => {
    const response = await fetch(base + route);
    assert.equal(response.status, 200);
    return response.json();
  };
  const evidence = await read('/api/recorded-supervised-run');
  assert.equal(evidence.purchaseCreatedAtMs, purchaseCreatedAtMs);
  assert.deepEqual([evidence.hold.status, evidence.swap.status, evidence.settled.status], ['MATCH', 'MATCH', 'MATCH']);
  assert.equal((await read('/api/live-settlement-evidence')).purchaseCreatedAtMs, null);
  const holdPath = `/topics/${topicId}/messages/${hold.sequence_number}`;
  mirror.set(holdPath, { ...(mirror.get(holdPath) as object), message: 'e30=' });
  const altered = await read('/api/recorded-supervised-run');
  assert.equal(altered.hold.status, 'MISMATCH');
  assert.equal(altered.settled.status, 'MISMATCH');
  assert.deepEqual(fs.readdirSync(root), []);
});
