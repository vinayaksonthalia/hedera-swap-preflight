import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildGate4RetrospectiveAuditRecords,
  serializeAllowlistedAuditRecord,
} from '../src/hcs/auditRecord.js';
import { HcsAuditStore } from '../src/hcs/auditStore.js';
import type { HcsNetworkAdapter } from '../src/hcs/testnetPublisher.js';
import {
  HCS_AUDIT_RUN_KEY,
  runPublishHcsCli,
} from '../src/cli/publishHcs.js';

describe('Restart-safe HCS publisher & preview CLI (offline)', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hcs-pub-'));
    dbPath = path.join(tmpDir, 'hcs-audit.sqlite');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('--preview outputs exact payloads, byte sizes, funding account, permissions, fee cap, and 0 network writes', async () => {
    const res = await runPublishHcsCli({
      argv: ['--preview'],
      dbPath,
      accountStatus: {
        configured: true,
        queryInput: '0.0.11745810',
        accountId: '0.0.11745810',
        evmAddress: '0xa2aa7789bcd1d1bc1c401294f42d5bee58d2c113',
        hbarBalanceTinybars: '789183037',
        hbarBalanceFormatted: '7.89183037',
        sauceAssociated: true,
        sauceBalanceUnits: '11131395',
        sauceBalanceFormatted: '11.131395',
        error: null,
      },
    });

    assert.equal(res.mode, 'HCS_AUDIT_PREVIEW');
    assert.equal(res.networkWrites, 0);
    const perms = res.topicPermissions as Record<string, unknown>;
    assert.equal(perms.adminKey, 'none (immutable)');
    assert.match(String(perms.submitKey), /0\.0\.11745810/);

    const fee = res.feeEstimateAndCap as Record<string, unknown>;
    assert.equal(fee.feeCeilingHbar, '0.5 HBAR');

    const recs = res.records as Array<Record<string, unknown>>;
    assert.equal(recs.length, 2);
    assert.equal(recs[0].decision, 'HOLD');
    assert.equal(recs[0].txHash, null);
    assert.ok(Number(recs[0].utf8Bytes) > 100);
    assert.equal(recs[1].decision, 'EXECUTE');
    assert.equal(
      recs[1].txHash,
      '0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb'
    );
  });

  it('reconciles unresolved topic CREATE_ATTEMPTED -> CREATED or stops with RECONCILIATION_REQUIRED', async () => {
    const store = new HcsAuditStore(dbPath);
    store.markTopicCreateAttempted({
      runKey: HCS_AUDIT_RUN_KEY,
      txId: '0.0.11745810@1796500000.000000000',
      nowMs: 1000,
    });
    store.close();

    let createCalls = 0;
    const stillUnknownAdapter: HcsNetworkAdapter = {
      generateTransactionId: () => '0.0.11745810@1796500001.000000000',
      async createTopic() {
        createCalls += 1;
        return { status: 'CREATED', topicId: '0.0.99999' };
      },
      async submitMessage() {
        return { status: 'PUBLISHED', sequenceNumber: 1 };
      },
      async reconcileTransaction() {
        return { status: 'PENDING_OR_UNKNOWN' };
      },
      async fetchTopicMessages() {
        return [];
      },
    };

    const stopped = await runPublishHcsCli({
      argv: ['--publish', '--confirm-hcs-publish', '--fee-ceiling-hbar', '0.5'],
      dbPath,
      adapter: stillUnknownAdapter,
      nowMs: 2000,
    });
    assert.equal(stopped.status, 'RECONCILIATION_REQUIRED');
    assert.equal(createCalls, 0);

    // Now Mirror Node resolves the original txId -> CREATED, and proceeds to publish both messages
    let submitCalls = 0;
    const resolvedAdapter: HcsNetworkAdapter = {
      generateTransactionId: () => '0.0.11745810@1796500002.000000000',
      async createTopic() {
        createCalls += 1;
        return { status: 'CREATED', topicId: '0.0.99999' };
      },
      async submitMessage() {
        submitCalls += 1;
        return {
          status: 'PUBLISHED',
          sequenceNumber: submitCalls,
          consensusTimestamp: `179650000${submitCalls}.000`,
        };
      },
      async reconcileTransaction() {
        return { status: 'CONFIRMED', topicId: '0.0.777777' };
      },
      async fetchTopicMessages() {
        return [];
      },
    };

    const completed = await runPublishHcsCli({
      argv: ['--publish', '--confirm-hcs-publish', '--fee-ceiling-hbar', '0.5'],
      dbPath,
      adapter: resolvedAdapter,
      nowMs: 3000,
    });
    assert.equal(completed.status, 'PUBLISHED');
    assert.equal(createCalls, 0);
    assert.equal(submitCalls, 2);
    const topic = completed.topic as { topicId: string };
    assert.equal(topic.topicId, '0.0.777777');
  });

  it('reconciles unresolved message SUBMIT_ATTEMPTED and handles partial completion (HOLD published, EXECUTE not sent)', async () => {
    const records = buildGate4RetrospectiveAuditRecords();
    const holdJson = serializeAllowlistedAuditRecord(records[0]);
    const execJson = serializeAllowlistedAuditRecord(records[1]);

    const holdSha256 = crypto
      .createHash('sha256')
      .update(holdJson, 'utf8')
      .digest('hex');

    const store = new HcsAuditStore(dbPath);
    store.markTopicCreateAttempted({
      runKey: HCS_AUDIT_RUN_KEY,
      txId: '0.0.11745810@1.0',
      nowMs: 1000,
    });
    store.markTopicCreated({
      runKey: HCS_AUDIT_RUN_KEY,
      txId: '0.0.11745810@1.0',
      topicId: '0.0.888888',
      nowMs: 1100,
    });
    store.markMessageSubmitAttempted({
      recordId: records[0].recordId,
      topicId: '0.0.888888',
      txId: '0.0.11745810@2.0',
      payloadSha256: holdSha256,
      nowMs: 1200,
    });
    store.close();

    // 1. If HOLD txId is still unknown -> stops with RECONCILIATION_REQUIRED
    let submitCalls = 0;
    const pendingAdapter: HcsNetworkAdapter = {
      generateTransactionId: () => '0.0.11745810@3.0',
      async createTopic() {
        throw new Error('Must not create topic');
      },
      async submitMessage() {
        submitCalls += 1;
        return { status: 'PUBLISHED', sequenceNumber: 99 };
      },
      async reconcileTransaction() {
        return { status: 'PENDING_OR_UNKNOWN' };
      },
      async fetchTopicMessages() {
        return [];
      },
    };

    const blocked = await runPublishHcsCli({
      argv: ['--publish', '--confirm-hcs-publish', '--fee-ceiling-hbar', '0.5'],
      dbPath,
      adapter: pendingAdapter,
      nowMs: 1500,
    });
    assert.equal(blocked.status, 'RECONCILIATION_REQUIRED');
    assert.equal(submitCalls, 0);

    // 2. HOLD reconciles as PUBLISHED; EXECUTE (NOT_SENT) is submitted once to existing topic 0.0.888888
    const submittedPayloads: string[] = [];
    const partialAdapter: HcsNetworkAdapter = {
      generateTransactionId: () => '0.0.11745810@4.0',
      async createTopic() {
        throw new Error('Must not create a second topic');
      },
      async submitMessage(p) {
        submitCalls += 1;
        submittedPayloads.push(p.messageJson);
        return {
          status: 'PUBLISHED',
          sequenceNumber: 2,
          consensusTimestamp: '1796500002.000',
        };
      },
      async reconcileTransaction() {
        return {
          status: 'CONFIRMED',
          sequenceNumber: 1,
          consensusTimestamp: '1796500001.000',
        };
      },
      async fetchTopicMessages() {
        return [];
      },
    };

    const resumed = await runPublishHcsCli({
      argv: ['--publish', '--confirm-hcs-publish', '--fee-ceiling-hbar', '0.5'],
      dbPath,
      adapter: partialAdapter,
      nowMs: 2000,
    });
    assert.equal(resumed.status, 'PUBLISHED');
    assert.equal(submitCalls, 1);
    assert.deepEqual(submittedPayloads, [execJson]);
  });

  it('enforces feeCeilingHbar before any topic creation or message submission', async () => {
    let anyNetworkCall = 0;
    const adapter: HcsNetworkAdapter = {
      generateTransactionId: () => '0.0.11745810@1.0',
      async createTopic() {
        anyNetworkCall += 1;
        return { status: 'CREATED', topicId: '0.0.1' };
      },
      async submitMessage() {
        anyNetworkCall += 1;
        return { status: 'PUBLISHED', sequenceNumber: 1 };
      },
      async reconcileTransaction() {
        anyNetworkCall += 1;
        return { status: 'PENDING_OR_UNKNOWN' };
      },
      async fetchTopicMessages() {
        anyNetworkCall += 1;
        return [];
      },
    };

    const res = await runPublishHcsCli({
      argv: ['--publish', '--confirm-hcs-publish', '--fee-ceiling-hbar', '0.1'],
      dbPath,
      adapter,
      nowMs: 1000,
    });
    assert.equal(res.status, 'FEE_CEILING_EXCEEDED');
    assert.equal(anyNetworkCall, 0);
  });

  it('stops with RECONCILIATION_REQUIRED and leaves message UNCERTAIN if decoded Mirror Node SHA-256 mismatches stored payloadSha256', async () => {
    const records = buildGate4RetrospectiveAuditRecords();
    const holdJson = serializeAllowlistedAuditRecord(records[0]);
    const holdSha256 = crypto
      .createHash('sha256')
      .update(holdJson, 'utf8')
      .digest('hex');

    const store = new HcsAuditStore(dbPath);
    store.markTopicCreateAttempted({
      runKey: HCS_AUDIT_RUN_KEY,
      txId: '0.0.11745810@1.0',
      nowMs: 1000,
    });
    store.markTopicCreated({
      runKey: HCS_AUDIT_RUN_KEY,
      txId: '0.0.11745810@1.0',
      topicId: '0.0.888888',
      nowMs: 1100,
    });
    store.markMessageSubmitAttempted({
      recordId: records[0].recordId,
      topicId: '0.0.888888',
      txId: '0.0.11745810@2.0',
      payloadSha256: holdSha256,
      nowMs: 1200,
    });
    store.close();

    // Tampered/different payload with the same recordId
    const tamperedJson = JSON.stringify({
      ...records[0],
      policyReason: 'TAMPERED_OR_DIFFERENT_REASON',
    });

    let submitCalls = 0;
    const mismatchAdapter: HcsNetworkAdapter = {
      generateTransactionId: () => '0.0.11745810@3.0',
      async createTopic() {
        throw new Error('Must not create topic');
      },
      async submitMessage() {
        submitCalls += 1;
        return { status: 'PUBLISHED', sequenceNumber: 99 };
      },
      async reconcileTransaction() {
        return {
          status: 'CONFIRMED',
          sequenceNumber: 1,
          consensusTimestamp: '1796500001.000',
        };
      },
      async fetchTopicMessages() {
        return [
          {
            sequenceNumber: 1,
            consensusTimestamp: '1796500001.000',
            messageBase64: Buffer.from(tamperedJson, 'utf8').toString('base64'),
            decodedJson: tamperedJson,
          },
        ];
      },
    };

    const res = await runPublishHcsCli({
      argv: ['--publish', '--confirm-hcs-publish', '--fee-ceiling-hbar', '0.5'],
      dbPath,
      adapter: mismatchAdapter,
      nowMs: 2000,
    });

    assert.equal(res.status, 'RECONCILIATION_REQUIRED');
    assert.match(String(res.reason ?? ''), /PAYLOAD_SHA256_MISMATCH/);
    assert.equal(submitCalls, 0);

    const verifyStore = new HcsAuditStore(dbPath);
    const holdMsg = verifyStore.getMessage(records[0].recordId);
    verifyStore.close();
    assert.equal(holdMsg?.state, 'UNCERTAIN');
    assert.match(holdMsg?.lastError ?? '', /PAYLOAD_SHA256_MISMATCH/);
  });
});
