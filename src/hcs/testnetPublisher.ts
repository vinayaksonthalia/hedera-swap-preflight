import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
  TransactionId,
} from '@hashgraph/sdk';
import { HEDERA_TESTNET_MIRROR_URL } from '../preflight/constants.js';
import { parseDecimalToUnits } from '../preflight/units.js';
import {
  serializeAllowlistedAuditRecord,
  type HcsAuditRecord,
} from './auditRecord.js';
import {
  HcsAuditStore,
  type HcsMessageRecord,
  type HcsTopicRecord,
} from './auditStore.js';

export const HCS_DEFAULT_OPERATOR_ACCOUNT_ID = '0.0.11745810';
export const HCS_TOPIC_CREATE_FEE_CAP_HBAR = '0.46';
export const HCS_MESSAGE_SUBMIT_FEE_CAP_HBAR = '0.018';

export interface HcsTopicMessageEntry {
  sequenceNumber: number;
  consensusTimestamp: string;
  messageBase64: string;
  decodedJson: string | null;
}

export interface HcsNetworkAdapter {
  generateTransactionId(operatorAccountId: string): string;
  createTopic(params: {
    txId: string;
    memo: string;
    maxTransactionFeeHbar: string;
  }): Promise<{
    status: 'CREATED' | 'UNCERTAIN';
    topicId?: string;
    error?: string;
  }>;
  submitMessage(params: {
    txId: string;
    topicId: string;
    messageJson: string;
    maxTransactionFeeHbar: string;
  }): Promise<{
    status: 'PUBLISHED' | 'UNCERTAIN';
    sequenceNumber?: number;
    consensusTimestamp?: string | null;
    error?: string;
  }>;
  reconcileTransaction(txId: string): Promise<{
    status: 'CONFIRMED' | 'PENDING_OR_UNKNOWN' | 'FAILED';
    topicId?: string;
    sequenceNumber?: number;
    consensusTimestamp?: string | null;
    error?: string;
  }>;
  fetchTopicMessages(topicId: string): Promise<HcsTopicMessageEntry[]>;
}

function loadOperatorPrivateKeyHex(): string {
  let pk = process.env.HEDERA_TESTNET_PRIVATE_KEY?.trim();
  if (!pk) {
    const dotEnvPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(dotEnvPath)) {
      const content = fs.readFileSync(dotEnvPath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        if (line.slice(0, eqIdx).trim() === 'HEDERA_TESTNET_PRIVATE_KEY') {
          pk = line.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
          break;
        }
      }
    }
  }
  if (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk)) {
    throw new Error(
      'Missing or invalid HEDERA_TESTNET_PRIVATE_KEY in environment or .env'
    );
  }
  return pk;
}

export function toMirrorTransactionId(sdkTxId: string): string {
  const atIdx = sdkTxId.indexOf('@');
  if (atIdx < 0) return sdkTxId;
  const account = sdkTxId.slice(0, atIdx);
  const ts = sdkTxId.slice(atIdx + 1).replace('.', '-');
  return `${account}-${ts}`;
}

export class HederaTestnetHcsAdapter implements HcsNetworkAdapter {
  private readonly operatorAccountId: string;

  constructor(operatorAccountId: string = HCS_DEFAULT_OPERATOR_ACCOUNT_ID) {
    this.operatorAccountId = operatorAccountId;
  }

  generateTransactionId(operatorAccountId: string): string {
    return TransactionId.generate(
      AccountId.fromString(operatorAccountId)
    ).toString();
  }

  private createClientWithOperator(): {
    client: Client;
    operatorKey: PrivateKey;
  } {
    const pkHex = loadOperatorPrivateKeyHex();
    const operatorKey = PrivateKey.fromStringECDSA(pkHex);
    const client = Client.forTestnet();
    client.setOperator(
      AccountId.fromString(this.operatorAccountId),
      operatorKey
    );
    return { client, operatorKey };
  }

  async createTopic(params: {
    txId: string;
    memo: string;
    maxTransactionFeeHbar: string;
  }): Promise<{
    status: 'CREATED' | 'UNCERTAIN';
    topicId?: string;
    error?: string;
  }> {
    const { client, operatorKey } = this.createClientWithOperator();
    try {
      const tx = new TopicCreateTransaction()
        .setTransactionId(TransactionId.fromString(params.txId))
        .setTopicMemo(params.memo)
        .setSubmitKey(operatorKey.publicKey)
        .setMaxTransactionFee(Hbar.fromString(params.maxTransactionFeeHbar))
        .freezeWith(client);

      const signedTx = await tx.sign(operatorKey);
      const response = await signedTx.execute(client);
      const receipt = await response.getReceipt(client);
      const topicId = receipt.topicId?.toString();
      if (!topicId) {
        return {
          status: 'UNCERTAIN',
          error: 'TopicCreateTransaction receipt missing topicId',
        };
      }
      return { status: 'CREATED', topicId };
    } catch (err) {
      return {
        status: 'UNCERTAIN',
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      client.close();
    }
  }

  async submitMessage(params: {
    txId: string;
    topicId: string;
    messageJson: string;
    singleAttempt?: boolean;
    maxTransactionFeeHbar: string;
  }): Promise<{
    status: 'PUBLISHED' | 'UNCERTAIN';
    sequenceNumber?: number;
    consensusTimestamp?: string | null;
    error?: string;
  }> {
    if (params.singleAttempt && Buffer.byteLength(params.messageJson) > 1024) {
      throw new Error('HCS_SINGLE_MESSAGE_SIZE_EXCEEDED');
    }
    const { client, operatorKey } = this.createClientWithOperator();
    try {
      const tx = new TopicMessageSubmitTransaction()
        .setTransactionId(TransactionId.fromString(params.txId))
        .setTopicId(params.topicId)
        .setMessage(params.messageJson)
        .setMaxTransactionFee(Hbar.fromString(params.maxTransactionFeeHbar));
      if (params.singleAttempt) {
        tx.setChunkSize(1024).setMaxChunks(1).setRegenerateTransactionId(false).setMaxAttempts(1);
      }
      tx.freezeWith(client);

      const signedTx = await tx.sign(operatorKey);
      const response = await signedTx.execute(client);
      const receipt = await response.getReceipt(client);
      const seq = receipt.topicSequenceNumber?.toNumber();
      if (seq === undefined) {
        return {
          status: 'UNCERTAIN',
          error: 'TopicMessageSubmitTransaction receipt missing sequenceNumber',
        };
      }
      return {
        status: 'PUBLISHED',
        sequenceNumber: seq,
        consensusTimestamp: null,
      };
    } catch (err) {
      return {
        status: 'UNCERTAIN',
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      client.close();
    }
  }

  async reconcileTransaction(txId: string): Promise<{
    status: 'CONFIRMED' | 'PENDING_OR_UNKNOWN' | 'FAILED';
    topicId?: string;
    sequenceNumber?: number;
    consensusTimestamp?: string | null;
    error?: string;
  }> {
    const mirrorTxId = toMirrorTransactionId(txId);
    try {
      const res = await fetch(
        `${HEDERA_TESTNET_MIRROR_URL}/transactions/${encodeURIComponent(mirrorTxId)}`
      );
      if (res.status === 404) {
        return { status: 'PENDING_OR_UNKNOWN' };
      }
      if (!res.ok) {
        return {
          status: 'PENDING_OR_UNKNOWN',
          error: `Mirror Node HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as {
        transactions?: Array<{
          result?: string;
          entity_id?: string | null;
          consensus_timestamp?: string | null;
        }>;
      };
      const entry = data.transactions?.[0];
      if (!entry) {
        return { status: 'PENDING_OR_UNKNOWN' };
      }
      if (entry.result !== 'SUCCESS') {
        return {
          status: 'FAILED',
          error: `Mirror Node transaction result: ${entry.result ?? 'UNKNOWN'}`,
        };
      }
      return {
        status: 'CONFIRMED',
        topicId: entry.entity_id ?? undefined,
        consensusTimestamp: entry.consensus_timestamp ?? null,
      };
    } catch (err) {
      return {
        status: 'PENDING_OR_UNKNOWN',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async fetchTopicMessages(topicId: string): Promise<HcsTopicMessageEntry[]> {
    const res = await fetch(
      `${HEDERA_TESTNET_MIRROR_URL}/topics/${encodeURIComponent(topicId)}/messages`
    );
    if (!res.ok) {
      return [];
    }
    const data = (await res.json()) as {
      messages?: Array<{
        sequence_number?: number;
        consensus_timestamp?: string;
        message?: string;
      }>;
    };
    return (data.messages ?? []).map((m) => {
      const messageBase64 = m.message ?? '';
      let decodedJson: string | null = null;
      try {
        decodedJson = Buffer.from(messageBase64, 'base64').toString('utf8');
      } catch {
        decodedJson = null;
      }
      return {
        sequenceNumber: m.sequence_number ?? 0,
        consensusTimestamp: m.consensus_timestamp ?? '',
        messageBase64,
        decodedJson,
      };
    });
  }
}

export type HcsOrchestratorResult =
  | {
      status: 'PUBLISHED';
      topic: HcsTopicRecord;
      messages: HcsMessageRecord[];
    }
  | {
      status: 'RECONCILIATION_REQUIRED' | 'FEE_CEILING_EXCEEDED';
      reason: string;
      topic: HcsTopicRecord | null;
      messages: HcsMessageRecord[];
    };

export class OneShotHcsOrchestrator {
  constructor(
    private readonly store: HcsAuditStore,
    private readonly adapter: HcsNetworkAdapter
  ) {}

  async run(params: {
    runKey: string;
    operatorAccountId: string;
    memo: string;
    records: readonly HcsAuditRecord[];
    feeCeilingHbar: string;
    nowMs?: number;
  }): Promise<HcsOrchestratorResult> {
    const nowMs = params.nowMs ?? Date.now();

    let feeCeilingTinybars: bigint;
    try {
      feeCeilingTinybars = parseDecimalToUnits(params.feeCeilingHbar, 8);
    } catch {
      return {
        status: 'FEE_CEILING_EXCEEDED',
        reason: `Invalid feeCeilingHbar: ${params.feeCeilingHbar}`,
        topic: this.store.getTopic(params.runKey),
        messages: this.store.listMessages(),
      };
    }

    const createCapTinybars = parseDecimalToUnits(
      HCS_TOPIC_CREATE_FEE_CAP_HBAR,
      8
    );
    const submitCapTinybars = parseDecimalToUnits(
      HCS_MESSAGE_SUBMIT_FEE_CAP_HBAR,
      8
    );
    const requiredCapTinybars =
      createCapTinybars + submitCapTinybars * BigInt(params.records.length);

    if (feeCeilingTinybars <= 0n || feeCeilingTinybars < requiredCapTinybars) {
      return {
        status: 'FEE_CEILING_EXCEEDED',
        reason: `feeCeilingHbar (${params.feeCeilingHbar} HBAR) is below required max transaction fee cap sum (${HCS_TOPIC_CREATE_FEE_CAP_HBAR} + ${params.records.length} * ${HCS_MESSAGE_SUBMIT_FEE_CAP_HBAR} HBAR)`,
        topic: this.store.getTopic(params.runKey),
        messages: this.store.listMessages(),
      };
    }

    // 1. Resolve or create topic (never create a second topic if unresolved).
    let topic = this.store.getTopic(params.runKey);
    if (
      topic &&
      (topic.state === 'CREATE_ATTEMPTED' || topic.state === 'UNCERTAIN')
    ) {
      if (!topic.txId) {
        return {
          status: 'RECONCILIATION_REQUIRED',
          reason: 'TOPIC_CREATE_UNRESOLVED_MISSING_TXID',
          topic,
          messages: this.store.listMessages(),
        };
      }
      const reconciled = await this.adapter.reconcileTransaction(topic.txId);
      if (reconciled.status === 'CONFIRMED' && reconciled.topicId) {
        topic = this.store.markTopicCreated({
          runKey: params.runKey,
          txId: topic.txId,
          topicId: reconciled.topicId,
          nowMs,
        });
      } else {
        return {
          status: 'RECONCILIATION_REQUIRED',
          reason: `TOPIC_CREATE_UNRESOLVED: ${reconciled.error ?? reconciled.status}`,
          topic,
          messages: this.store.listMessages(),
        };
      }
    } else if (!topic || topic.state === 'NOT_CREATED') {
      const txId = this.adapter.generateTransactionId(params.operatorAccountId);
      topic = this.store.markTopicCreateAttempted({
        runKey: params.runKey,
        txId,
        nowMs,
      });

      const created = await this.adapter.createTopic({
        txId,
        memo: params.memo,
        maxTransactionFeeHbar: HCS_TOPIC_CREATE_FEE_CAP_HBAR,
      });

      if (created.status === 'CREATED' && created.topicId) {
        topic = this.store.markTopicCreated({
          runKey: params.runKey,
          txId,
          topicId: created.topicId,
          nowMs,
        });
      } else {
        topic = this.store.markTopicUncertain({
          runKey: params.runKey,
          error: created.error ?? 'TOPIC_CREATE_UNCERTAIN',
          nowMs,
        });
        return {
          status: 'RECONCILIATION_REQUIRED',
          reason: `TOPIC_CREATE_UNCERTAIN: ${topic.lastError}`,
          topic,
          messages: this.store.listMessages(),
        };
      }
    }

    const topicId = topic.topicId;
    if (!topicId) {
      return {
        status: 'RECONCILIATION_REQUIRED',
        reason: 'TOPIC_ID_MISSING_AFTER_CREATE',
        topic,
        messages: this.store.listMessages(),
      };
    }

    // 2. Resolve or submit each message (supporting partial completion).
    for (const record of params.records) {
      const messageJson = serializeAllowlistedAuditRecord(record);
      const payloadSha256 = crypto
        .createHash('sha256')
        .update(messageJson, 'utf8')
        .digest('hex');

      let msg = this.store.getMessage(record.recordId);
      if (msg?.state === 'PUBLISHED') {
        continue;
      }

      if (
        msg &&
        (msg.state === 'SUBMIT_ATTEMPTED' || msg.state === 'UNCERTAIN')
      ) {
        if (!msg.txId) {
          return {
            status: 'RECONCILIATION_REQUIRED',
            reason: `MESSAGE_SUBMIT_UNRESOLVED_MISSING_TXID:${record.recordId}`,
            topic,
            messages: this.store.listMessages(topicId),
          };
        }

        const reconciled = await this.adapter.reconcileTransaction(msg.txId);
        let sequenceNumber = reconciled.sequenceNumber;
        let consensusTimestamp = reconciled.consensusTimestamp ?? null;

        if (reconciled.status === 'CONFIRMED') {
          const topicMsgs = await this.adapter.fetchTopicMessages(topicId);
          const matched = topicMsgs.find((entry) => {
            if (
              sequenceNumber !== undefined &&
              entry.sequenceNumber === sequenceNumber
            ) {
              return true;
            }
            if (!entry.decodedJson) return false;
            try {
              const parsed = JSON.parse(entry.decodedJson) as {
                recordId?: string;
              };
              return parsed.recordId === record.recordId;
            } catch {
              return false;
            }
          });

          if (matched) {
            if (matched.decodedJson === null) {
              const error =
                'PAYLOAD_SHA256_MISMATCH: decoded Mirror Node message is missing or invalid UTF-8';
              this.store.markMessageUncertain({
                recordId: record.recordId,
                error,
                nowMs,
              });
              return {
                status: 'RECONCILIATION_REQUIRED',
                reason: error,
                topic,
                messages: this.store.listMessages(topicId),
              };
            }

            const decodedSha256 = crypto
              .createHash('sha256')
              .update(matched.decodedJson, 'utf8')
              .digest('hex');

            if (decodedSha256 !== msg.payloadSha256) {
              const error =
                'PAYLOAD_SHA256_MISMATCH: decoded Mirror Node message hash does not match stored payloadSha256';
              this.store.markMessageUncertain({
                recordId: record.recordId,
                error,
                nowMs,
              });
              return {
                status: 'RECONCILIATION_REQUIRED',
                reason: error,
                topic,
                messages: this.store.listMessages(topicId),
              };
            }

            sequenceNumber = matched.sequenceNumber;
            consensusTimestamp =
              matched.consensusTimestamp || consensusTimestamp;
          }
        }

        if (
          reconciled.status === 'CONFIRMED' &&
          sequenceNumber !== undefined
        ) {
          this.store.markMessagePublished({
            recordId: record.recordId,
            topicId,
            txId: msg.txId,
            sequenceNumber,
            consensusTimestamp,
            nowMs,
          });
          continue;
        }

        return {
          status: 'RECONCILIATION_REQUIRED',
          reason: `MESSAGE_SUBMIT_UNRESOLVED:${record.recordId}`,
          topic,
          messages: this.store.listMessages(topicId),
        };
      }

      const txId = this.adapter.generateTransactionId(params.operatorAccountId);
      this.store.markMessageSubmitAttempted({
        recordId: record.recordId,
        topicId,
        txId,
        payloadSha256,
        nowMs,
      });

      const submitted = await this.adapter.submitMessage({
        txId,
        topicId,
        messageJson,
        maxTransactionFeeHbar: HCS_MESSAGE_SUBMIT_FEE_CAP_HBAR,
      });

      if (
        submitted.status === 'PUBLISHED' &&
        submitted.sequenceNumber !== undefined
      ) {
        this.store.markMessagePublished({
          recordId: record.recordId,
          topicId,
          txId,
          sequenceNumber: submitted.sequenceNumber,
          consensusTimestamp: submitted.consensusTimestamp ?? null,
          nowMs,
        });
      } else {
        this.store.markMessageUncertain({
          recordId: record.recordId,
          error: submitted.error ?? 'MESSAGE_SUBMIT_UNCERTAIN',
          nowMs,
        });
        return {
          status: 'RECONCILIATION_REQUIRED',
          reason: `MESSAGE_SUBMIT_UNCERTAIN:${record.recordId}`,
          topic,
          messages: this.store.listMessages(topicId),
        };
      }
    }

    return {
      status: 'PUBLISHED',
      topic,
      messages: this.store.listMessages(topicId),
    };
  }
}
