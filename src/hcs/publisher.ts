import {
  serializeAllowlistedAuditRecord,
  type HcsAuditRecord,
} from './auditRecord.js';

export type HcsPublishResult =
  | {
      status: 'PUBLISHED' | 'ALREADY_PUBLISHED';
      recordId: string;
      topicId: string;
      sequenceNumber: number;
      serializedBytes: number;
    }
  | {
      status: 'PUBLISH_FAILED';
      recordId: string;
      error: string;
      swapTriggered: false;
    };

export interface HcsTopicPublisher {
  publishAuditRecord(record: HcsAuditRecord): Promise<HcsPublishResult>;
}

/**
 * Offline mock HCS publisher. Tracks published recordIds in memory only
 * and never touches .agent-demo.sqlite or Hedera Testnet.
 */
export class MockHcsPublisher implements HcsTopicPublisher {
  private readonly topicId: string;
  private readonly published = new Map<
    string,
    { sequenceNumber: number; serialized: string }
  >();
  private nextSequenceNumber = 1;

  constructor(topicId: string = '0.0.0-mock-hcs-topic') {
    this.topicId = topicId;
  }

  async publishAuditRecord(record: HcsAuditRecord): Promise<HcsPublishResult> {
    const serialized = serializeAllowlistedAuditRecord(record);
    const serializedBytes = Buffer.byteLength(serialized, 'utf8');

    const existing = this.published.get(record.recordId);
    if (existing) {
      return {
        status: 'ALREADY_PUBLISHED',
        recordId: record.recordId,
        topicId: this.topicId,
        sequenceNumber: existing.sequenceNumber,
        serializedBytes: Buffer.byteLength(existing.serialized, 'utf8'),
      };
    }

    const sequenceNumber = this.nextSequenceNumber;
    this.nextSequenceNumber += 1;
    this.published.set(record.recordId, { sequenceNumber, serialized });

    return {
      status: 'PUBLISHED',
      recordId: record.recordId,
      topicId: this.topicId,
      sequenceNumber,
      serializedBytes,
    };
  }

  getPublishedCount(): number {
    return this.published.size;
  }

  getSerializedPayload(recordId: string): string | null {
    return this.published.get(recordId)?.serialized ?? null;
  }
}

/**
 * Publishes retrospective audit records while isolating any publisher failure
 * so it can never trigger or repeat a swap.
 */
export async function publishGate4AuditTrail(
  records: readonly HcsAuditRecord[],
  publisher: HcsTopicPublisher
): Promise<{
  results: HcsPublishResult[];
  swapTriggered: false;
}> {
  const results: HcsPublishResult[] = [];

  for (const record of records) {
    try {
      const res = await publisher.publishAuditRecord(record);
      results.push(res);
    } catch (err) {
      results.push({
        status: 'PUBLISH_FAILED',
        recordId: record.recordId,
        error: err instanceof Error ? err.message : String(err),
        swapTriggered: false,
      });
    }
  }

  return {
    results,
    swapTriggered: false,
  };
}
