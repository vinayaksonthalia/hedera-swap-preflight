import { DatabaseSync } from 'node:sqlite';

export type HcsTopicState =
  | 'NOT_CREATED'
  | 'CREATE_ATTEMPTED'
  | 'CREATED'
  | 'UNCERTAIN';

export type HcsMessageState =
  | 'NOT_SENT'
  | 'SUBMIT_ATTEMPTED'
  | 'PUBLISHED'
  | 'UNCERTAIN';

export interface HcsTopicRecord {
  runKey: string;
  state: HcsTopicState;
  txId: string | null;
  topicId: string | null;
  lastError: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface HcsMessageRecord {
  recordId: string;
  topicId: string;
  state: HcsMessageState;
  txId: string | null;
  sequenceNumber: number | null;
  consensusTimestamp: string | null;
  payloadSha256: string;
  lastError: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

interface RawTopicRow {
  run_key: string;
  state: HcsTopicState;
  tx_id: string | null;
  topic_id: string | null;
  last_error: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface RawMessageRow {
  record_id: string;
  topic_id: string;
  state: HcsMessageState;
  tx_id: string | null;
  sequence_number: number | null;
  consensus_timestamp: string | null;
  payload_sha256: string;
  last_error: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

function mapTopicRow(row: RawTopicRow): HcsTopicRecord {
  return {
    runKey: row.run_key,
    state: row.state,
    txId: row.tx_id,
    topicId: row.topic_id,
    lastError: row.last_error,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function mapMessageRow(row: RawMessageRow): HcsMessageRecord {
  return {
    recordId: row.record_id,
    topicId: row.topic_id,
    state: row.state,
    txId: row.tx_id,
    sequenceNumber: row.sequence_number,
    consensusTimestamp: row.consensus_timestamp,
    payloadSha256: row.payload_sha256,
    lastError: row.last_error,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

export const DEFAULT_HCS_AUDIT_DB_PATH = '.hcs-audit.sqlite';

export class HcsAuditStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string = DEFAULT_HCS_AUDIT_DB_PATH) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS hcs_topics (
        run_key TEXT PRIMARY KEY,
        state TEXT NOT NULL CHECK(state IN (
          'NOT_CREATED',
          'CREATE_ATTEMPTED',
          'CREATED',
          'UNCERTAIN'
        )),
        tx_id TEXT,
        topic_id TEXT,
        last_error TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hcs_messages (
        record_id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN (
          'NOT_SENT',
          'SUBMIT_ATTEMPTED',
          'PUBLISHED',
          'UNCERTAIN'
        )),
        tx_id TEXT,
        sequence_number INTEGER,
        consensus_timestamp TEXT,
        payload_sha256 TEXT NOT NULL,
        last_error TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
    `);
  }

  private withImmediateTx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if SQLite already rolled back.
      }
      throw err;
    }
  }

  getTopic(runKey: string): HcsTopicRecord | null {
    const row = this.db
      .prepare('SELECT * FROM hcs_topics WHERE run_key = ?')
      .get(runKey) as unknown as RawTopicRow | undefined;
    return row ? mapTopicRow(row) : null;
  }

  markTopicCreateAttempted(params: {
    runKey: string;
    txId: string;
    nowMs?: number;
  }): HcsTopicRecord {
    const nowMs = params.nowMs ?? Date.now();
    if (!params.txId.trim()) {
      throw new Error('txId must be non-empty');
    }

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM hcs_topics WHERE run_key = ?')
        .get(params.runKey) as unknown as RawTopicRow | undefined;

      if (existing && existing.state !== 'NOT_CREATED') {
        throw new Error(
          `Cannot mark topic ${params.runKey} CREATE_ATTEMPTED from state ${existing.state}`
        );
      }

      if (existing) {
        this.db
          .prepare(
            `UPDATE hcs_topics
             SET state = 'CREATE_ATTEMPTED', tx_id = ?, last_error = NULL, updated_at_ms = ?
             WHERE run_key = ?`
          )
          .run(params.txId, nowMs, params.runKey);
      } else {
        this.db
          .prepare(
            `INSERT INTO hcs_topics (
              run_key, state, tx_id, topic_id, last_error, created_at_ms, updated_at_ms
            ) VALUES (?, 'CREATE_ATTEMPTED', ?, NULL, NULL, ?, ?)`
          )
          .run(params.runKey, params.txId, nowMs, nowMs);
      }

      const updated = this.db
        .prepare('SELECT * FROM hcs_topics WHERE run_key = ?')
        .get(params.runKey) as unknown as RawTopicRow;
      return mapTopicRow(updated);
    });
  }

  markTopicCreated(params: {
    runKey: string;
    txId: string;
    topicId: string;
    nowMs?: number;
  }): HcsTopicRecord {
    const nowMs = params.nowMs ?? Date.now();

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM hcs_topics WHERE run_key = ?')
        .get(params.runKey) as unknown as RawTopicRow | undefined;
      if (!existing) {
        throw new Error(`Topic record not found: ${params.runKey}`);
      }
      if (existing.state === 'CREATED') {
        return mapTopicRow(existing);
      }

      this.db
        .prepare(
          `UPDATE hcs_topics
           SET state = 'CREATED', tx_id = ?, topic_id = ?, last_error = NULL, updated_at_ms = ?
           WHERE run_key = ?`
        )
        .run(params.txId, params.topicId, nowMs, params.runKey);

      const updated = this.db
        .prepare('SELECT * FROM hcs_topics WHERE run_key = ?')
        .get(params.runKey) as unknown as RawTopicRow;
      return mapTopicRow(updated);
    });
  }

  markTopicUncertain(params: {
    runKey: string;
    error: string;
    nowMs?: number;
  }): HcsTopicRecord {
    const nowMs = params.nowMs ?? Date.now();

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM hcs_topics WHERE run_key = ?')
        .get(params.runKey) as unknown as RawTopicRow | undefined;
      if (!existing) {
        throw new Error(`Topic record not found: ${params.runKey}`);
      }
      if (existing.state === 'CREATED') {
        throw new Error(`Cannot mark CREATED topic ${params.runKey} as UNCERTAIN`);
      }

      this.db
        .prepare(
          `UPDATE hcs_topics
           SET state = 'UNCERTAIN', last_error = ?, updated_at_ms = ?
           WHERE run_key = ?`
        )
        .run(params.error, nowMs, params.runKey);

      const updated = this.db
        .prepare('SELECT * FROM hcs_topics WHERE run_key = ?')
        .get(params.runKey) as unknown as RawTopicRow;
      return mapTopicRow(updated);
    });
  }

  getMessage(recordId: string): HcsMessageRecord | null {
    const row = this.db
      .prepare('SELECT * FROM hcs_messages WHERE record_id = ?')
      .get(recordId) as unknown as RawMessageRow | undefined;
    return row ? mapMessageRow(row) : null;
  }

  listMessages(topicId?: string): HcsMessageRecord[] {
    const rows = topicId
      ? (this.db
          .prepare(
            'SELECT * FROM hcs_messages WHERE topic_id = ? ORDER BY created_at_ms ASC'
          )
          .all(topicId) as unknown as RawMessageRow[])
      : (this.db
          .prepare('SELECT * FROM hcs_messages ORDER BY created_at_ms ASC')
          .all() as unknown as RawMessageRow[]);
    return rows.map(mapMessageRow);
  }

  ensureMessageNotSent(params: {
    recordId: string;
    topicId: string;
    payloadSha256: string;
    nowMs?: number;
  }): HcsMessageRecord {
    const nowMs = params.nowMs ?? Date.now();
    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM hcs_messages WHERE record_id = ?')
        .get(params.recordId) as unknown as RawMessageRow | undefined;
      if (existing) {
        return mapMessageRow(existing);
      }

      this.db
        .prepare(
          `INSERT INTO hcs_messages (
            record_id, topic_id, state, tx_id, sequence_number, consensus_timestamp,
            payload_sha256, last_error, created_at_ms, updated_at_ms
          ) VALUES (?, ?, 'NOT_SENT', NULL, NULL, NULL, ?, NULL, ?, ?)`
        )
        .run(
          params.recordId,
          params.topicId,
          params.payloadSha256,
          nowMs,
          nowMs
        );

      const inserted = this.db
        .prepare('SELECT * FROM hcs_messages WHERE record_id = ?')
        .get(params.recordId) as unknown as RawMessageRow;
      return mapMessageRow(inserted);
    });
  }

  markMessageSubmitAttempted(params: {
    recordId: string;
    topicId: string;
    txId: string;
    payloadSha256: string;
    nowMs?: number;
  }): HcsMessageRecord {
    const nowMs = params.nowMs ?? Date.now();
    if (!params.txId.trim()) {
      throw new Error('txId must be non-empty');
    }

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM hcs_messages WHERE record_id = ?')
        .get(params.recordId) as unknown as RawMessageRow | undefined;

      if (existing && existing.state !== 'NOT_SENT') {
        throw new Error(
          `Cannot mark message ${params.recordId} SUBMIT_ATTEMPTED from state ${existing.state}`
        );
      }

      if (existing) {
        this.db
          .prepare(
            `UPDATE hcs_messages
             SET topic_id = ?, state = 'SUBMIT_ATTEMPTED', tx_id = ?, payload_sha256 = ?,
                 last_error = NULL, updated_at_ms = ?
             WHERE record_id = ?`
          )
          .run(
            params.topicId,
            params.txId,
            params.payloadSha256,
            nowMs,
            params.recordId
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO hcs_messages (
              record_id, topic_id, state, tx_id, sequence_number, consensus_timestamp,
              payload_sha256, last_error, created_at_ms, updated_at_ms
            ) VALUES (?, ?, 'SUBMIT_ATTEMPTED', ?, NULL, NULL, ?, NULL, ?, ?)`
          )
          .run(
            params.recordId,
            params.topicId,
            params.txId,
            params.payloadSha256,
            nowMs,
            nowMs
          );
      }

      const updated = this.db
        .prepare('SELECT * FROM hcs_messages WHERE record_id = ?')
        .get(params.recordId) as unknown as RawMessageRow;
      return mapMessageRow(updated);
    });
  }

  markMessagePublished(params: {
    recordId: string;
    topicId: string;
    txId: string;
    sequenceNumber: number;
    consensusTimestamp: string | null;
    nowMs?: number;
  }): HcsMessageRecord {
    const nowMs = params.nowMs ?? Date.now();

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM hcs_messages WHERE record_id = ?')
        .get(params.recordId) as unknown as RawMessageRow | undefined;
      if (!existing) {
        throw new Error(`Message record not found: ${params.recordId}`);
      }
      if (existing.state === 'PUBLISHED') {
        return mapMessageRow(existing);
      }

      this.db
        .prepare(
          `UPDATE hcs_messages
           SET topic_id = ?, state = 'PUBLISHED', tx_id = ?, sequence_number = ?,
               consensus_timestamp = ?, last_error = NULL, updated_at_ms = ?
           WHERE record_id = ?`
        )
        .run(
          params.topicId,
          params.txId,
          params.sequenceNumber,
          params.consensusTimestamp,
          nowMs,
          params.recordId
        );

      const updated = this.db
        .prepare('SELECT * FROM hcs_messages WHERE record_id = ?')
        .get(params.recordId) as unknown as RawMessageRow;
      return mapMessageRow(updated);
    });
  }

  markMessageUncertain(params: {
    recordId: string;
    error: string;
    nowMs?: number;
  }): HcsMessageRecord {
    const nowMs = params.nowMs ?? Date.now();

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM hcs_messages WHERE record_id = ?')
        .get(params.recordId) as unknown as RawMessageRow | undefined;
      if (!existing) {
        throw new Error(`Message record not found: ${params.recordId}`);
      }
      if (existing.state === 'PUBLISHED') {
        throw new Error(
          `Cannot mark PUBLISHED message ${params.recordId} as UNCERTAIN`
        );
      }

      this.db
        .prepare(
          `UPDATE hcs_messages
           SET state = 'UNCERTAIN', last_error = ?, updated_at_ms = ?
           WHERE record_id = ?`
        )
        .run(params.error, nowMs, params.recordId);

      const updated = this.db
        .prepare('SELECT * FROM hcs_messages WHERE record_id = ?')
        .get(params.recordId) as unknown as RawMessageRow;
      return mapMessageRow(updated);
    });
  }

  close(): void {
    this.db.close();
  }
}
