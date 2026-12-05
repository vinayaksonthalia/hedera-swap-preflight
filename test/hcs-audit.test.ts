import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  GATE4_TX_HASH,
  HCS_AUDIT_PROVENANCE,
  HCS_AUDIT_RECORD_TYPE,
  HCS_AUDIT_SCHEMA_VERSION,
  buildGate4RetrospectiveAuditRecords,
  serializeAllowlistedAuditRecord,
} from '../src/hcs/auditRecord.js';
import {
  MockHcsPublisher,
  publishGate4AuditTrail,
  type HcsTopicPublisher,
} from '../src/hcs/publisher.js';

describe('Offline HCS retrospective decision audit trail', () => {
  it('builds HOLD (txHash: null) and EXECUTE (linked Gate 4 txHash) records with fixed allowlist', () => {
    const [holdRecord, executeRecord] = buildGate4RetrospectiveAuditRecords();

    assert.equal(holdRecord.schemaVersion, HCS_AUDIT_SCHEMA_VERSION);
    assert.equal(holdRecord.recordType, HCS_AUDIT_RECORD_TYPE);
    assert.equal(holdRecord.provenance, HCS_AUDIT_PROVENANCE);
    assert.equal(holdRecord.recordId, 'hcs-audit-gate4-demo-01-step1-hold');
    assert.equal(holdRecord.decision, 'HOLD');
    assert.equal(holdRecord.policyReason, 'PARTIAL_CLEARANCE_HOLD');
    assert.equal(holdRecord.txHash, null);

    assert.equal(executeRecord.recordId, 'hcs-audit-gate4-demo-01-step2-execute');
    assert.equal(executeRecord.decision, 'EXECUTE');
    assert.equal(executeRecord.policyReason, 'EXPLICIT_MATCHING_CLEARANCE');
    assert.equal(executeRecord.txHash, GATE4_TX_HASH);

    const holdJson = serializeAllowlistedAuditRecord(holdRecord);
    const execJson = serializeAllowlistedAuditRecord(executeRecord);
    assert.ok(Buffer.byteLength(holdJson, 'utf8') < 1024);
    assert.ok(Buffer.byteLength(execJson, 'utf8') < 1024);
  });

  it('rejects HOLD records with a txHash and rejects credentials or arbitrary pasted notice text', () => {
    const [holdRecord] = buildGate4RetrospectiveAuditRecords();

    assert.throws(
      () =>
        serializeAllowlistedAuditRecord({
          ...holdRecord,
          txHash: GATE4_TX_HASH,
        }),
      /txHash: null/
    );

    assert.throws(
      () =>
        serializeAllowlistedAuditRecord({
          ...holdRecord,
          privateKey: '0x0000000000000000000000000000000000000000000000000000000000000001',
        }),
      /Disallowed top-level key/
    );

    assert.throws(
      () =>
        serializeAllowlistedAuditRecord({
          ...holdRecord,
          evidenceReference: {
            ...holdRecord.evidenceReference,
            body: 'Arbitrary pasted notice body should never be serialized',
          },
        }),
      /Disallowed evidenceReference key/
    );

    assert.throws(
      () =>
        serializeAllowlistedAuditRecord({
          ...holdRecord,
          evidenceReference: {
            ...holdRecord.evidenceReference,
            noticeId: 'gsk_secret_token_leak',
          },
        }),
      /forbidden credential-like content/
    );
  });

  it('returns ALREADY_PUBLISHED on duplicate recordId without publishing a second message', async () => {
    const records = buildGate4RetrospectiveAuditRecords();
    const publisher = new MockHcsPublisher('0.0.999999');

    const first = await publishGate4AuditTrail(records, publisher);
    assert.equal(first.swapTriggered, false);
    assert.equal(first.results.length, 2);
    assert.equal(first.results[0].status, 'PUBLISHED');
    assert.equal(first.results[1].status, 'PUBLISHED');
    assert.equal(publisher.getPublishedCount(), 2);

    const second = await publishGate4AuditTrail(records, publisher);
    assert.equal(second.swapTriggered, false);
    assert.equal(second.results[0].status, 'ALREADY_PUBLISHED');
    assert.equal(second.results[1].status, 'ALREADY_PUBLISHED');
    if (second.results[0].status === 'ALREADY_PUBLISHED') {
      assert.equal(second.results[0].sequenceNumber, 1);
    }
    if (second.results[1].status === 'ALREADY_PUBLISHED') {
      assert.equal(second.results[1].sequenceNumber, 2);
    }
    assert.equal(publisher.getPublishedCount(), 2);
  });

  it('isolates publisher failure to PUBLISH_FAILED with zero swap/signer calls and leaves .agent-demo.sqlite untouched', async () => {
    const dbPath = path.resolve(process.cwd(), '.agent-demo.sqlite');
    const existedBefore = fs.existsSync(dbPath);
    const mtimeBefore = existedBefore ? fs.statSync(dbPath).mtimeMs : null;

    const records = buildGate4RetrospectiveAuditRecords();
    const failingPublisher: HcsTopicPublisher = {
      async publishAuditRecord() {
        throw new Error('HCS_MOCK_TRANSPORT_UNAVAILABLE');
      },
    };

    const outcome = await publishGate4AuditTrail(records, failingPublisher);
    assert.equal(outcome.swapTriggered, false);
    assert.equal(outcome.results.length, 2);
    assert.equal(outcome.results[0].status, 'PUBLISH_FAILED');
    assert.equal(outcome.results[1].status, 'PUBLISH_FAILED');
    if (outcome.results[0].status === 'PUBLISH_FAILED') {
      assert.equal(outcome.results[0].swapTriggered, false);
      assert.match(outcome.results[0].error, /HCS_MOCK_TRANSPORT_UNAVAILABLE/);
    }

    if (existedBefore) {
      assert.equal(fs.statSync(dbPath).mtimeMs, mtimeBefore);
    } else {
      assert.equal(fs.existsSync(dbPath), false);
    }
  });
});
