import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parseDecimalToUnits } from '../preflight/units.js';

export const SUPERVISED_TOPIC_ID = '0.0.11752691';
export const SUPERVISED_PAYER_ACCOUNT_ID = '0.0.11745810';
export const SUPERVISED_DEFAULT_INTENT_ID = 'intent-workbench-v1-hbar-sauce-01';
export const SUPERVISED_SWAP_FEE_CEILING_HBAR = '2.5';
export const SUPERVISED_HCS_FEE_CEILING_HBAR = '0.1';
export const SUPERVISED_TOTAL_FEE_CEILING_HBAR = '2.6';
export const SUPERVISED_EXPECTED_WRITE_COUNT = 3;

export type SupervisedAuditPhase = 'HOLD' | 'SETTLED';
export type SupervisedAuditState =
  | 'NOT_SENT'
  | 'SUBMIT_ATTEMPTED'
  | 'CONFIRMED'
  | 'UNCERTAIN';

export type SupervisedSwapState =
  | 'NOT_STARTED'
  | 'SIGNED_NOT_SENT'
  | 'WITHHELD_NEWER_HOLD'
  | 'BROADCAST_ATTEMPTED'
  | 'CONFIRMED'
  | 'FAILED';

export interface SupervisedApprovalRecord {
  approvalId: string;
  intentId: string;
  revisions: Record<string, number>;
  quoteExpiryMs: number;
  minOutUnits: string;
  consumed: boolean;
  consumedAtMs: number | null;
}

export interface SupervisedAuditEventRecord {
  eventKey: string;
  intentId: string;
  phase: SupervisedAuditPhase;
  state: SupervisedAuditState;
  txId: string | null;
  sequenceNumber: number | null;
  consensusTimestamp: string | null;
  payloadJson: string;
  payloadSha256: string;
  evidenceDigest: string;
}

export interface SupervisedSwapRecord {
  intentId: string;
  state: SupervisedSwapState;
  txHash: string | null;
  nonce: string | null;
  recipient: string;
  creditedSauceUnits: string | null;
  swapConsensusTimestamp: string | null;
  error: string | null;
}

export interface SupervisedHcsSubmitter {
  prepareTxId(params: {
    intentId: string;
    phase: SupervisedAuditPhase;
    payloadSha256: string;
  }): Promise<string> | string;
  submit(params: {
    topicId: string;
    txId: string;
    payloadJson: string;
  }): Promise<
    | {
        status: 'CONFIRMED';
        sequenceNumber: number;
        consensusTimestamp: string;
      }
    | { status: 'UNCERTAIN'; error: string }
  >;
  reconcile(params: {
    topicId: string;
    txId: string;
    payloadSha256: string;
  }): Promise<
    | { found: true; sequenceNumber: number; consensusTimestamp: string }
    | { found: false; reason?: string }
  >;
}

export interface SupervisedSwapSigner {
  sign(params: {
    intentId: string;
    minOutUnits: string;
    recipient: string;
    nonce?: string;
  }): Promise<{ txHash: string; nonce: string }>;
}

export interface SupervisedSwapSubmitter {
  broadcast(params: {
    intentId: string;
    txHash: string;
    nonce: string;
  }): Promise<
    | {
        status: 'CONFIRMED';
        recipient: string;
        creditedSauceUnits: string;
        consensusTimestamp: string;
      }
    | { status: 'UNCERTAIN'; error: string }
    | { status: 'FAILED'; error: string }
  >;
  reconcile(params: { txHash: string }): Promise<
    | {
        status: 'CONFIRMED';
        recipient: string;
        creditedSauceUnits: string;
        consensusTimestamp: string;
      }
    | { status: 'PENDING' }
    | { status: 'FAILED'; error: string }
  >;
}

export function canonicalRevisionsJson(revisions: Record<string, number>): string {
  const sorted: Record<string, number> = {};
  for (const key of Object.keys(revisions).sort()) {
    sorted[key] = revisions[key];
  }
  return JSON.stringify(sorted);
}

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function parseConsensusTimestampNs(
  ts: string | null | undefined
): bigint | null {
  if (!ts || typeof ts !== 'string') return null;
  const parts = ts.split('.');
  if (parts.length !== 2) return null;
  try {
    const secs = BigInt(parts[0]);
    const nanos = BigInt(parts[1].padEnd(9, '0').slice(0, 9));
    return secs * 1_000_000_000n + nanos;
  } catch {
    return null;
  }
}

export function buildHoldAuditPayload(params: {
  intentId: string;
  revisions: Record<string, number>;
  clearedIncidentIds: string[];
  activeIncidentIds: string[];
  evidenceDigest: string;
}): Record<string, unknown> {
  return {
    recordType: 'SUPERVISED_AUDIT_RECORD',
    phase: 'HOLD',
    intentId: params.intentId,
    topicId: SUPERVISED_TOPIC_ID,
    payer: SUPERVISED_PAYER_ACCOUNT_ID,
    clearedIncidentIds: [...params.clearedIncidentIds].sort(),
    activeIncidentIds: [...params.activeIncidentIds].sort(),
    revisions: JSON.parse(canonicalRevisionsJson(params.revisions)),
    evidenceDigest: params.evidenceDigest,
    txHash: null,
  };
}

export function buildSettledAuditPayload(params: {
  intentId: string;
  txHash: string;
  creditedSauceUnits: string;
  swapConsensusTimestamp: string;
  evidenceDigest: string;
  holdSequenceNumber: number | null;
}): Record<string, unknown> {
  return {
    recordType: 'SUPERVISED_AUDIT_RECORD',
    phase: 'SETTLED',
    intentId: params.intentId,
    topicId: SUPERVISED_TOPIC_ID,
    payer: SUPERVISED_PAYER_ACCOUNT_ID,
    txHash: params.txHash,
    creditedSauceUnits: params.creditedSauceUnits,
    swapConsensusTimestamp: params.swapConsensusTimestamp,
    evidenceDigest: params.evidenceDigest,
    holdSequenceNumber: params.holdSequenceNumber,
  };
}

export class SupervisedSettlementOrchestrator {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS supervised_approvals (
        approval_id TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL,
        revisions_json TEXT NOT NULL,
        quote_expiry_ms INTEGER NOT NULL,
        min_out_units TEXT NOT NULL,
        consumed INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0, 1)),
        consumed_at_ms INTEGER
      );

      CREATE TABLE IF NOT EXISTS supervised_audit_events (
        event_key TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL,
        phase TEXT NOT NULL CHECK (phase IN ('HOLD', 'SETTLED')),
        state TEXT NOT NULL CHECK (state IN ('NOT_SENT', 'SUBMIT_ATTEMPTED', 'CONFIRMED', 'UNCERTAIN')),
        tx_id TEXT,
        sequence_number INTEGER,
        consensus_timestamp TEXT,
        payload_json TEXT NOT NULL,
        payload_sha256 TEXT NOT NULL,
        evidence_digest TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS supervised_swaps (
        intent_id TEXT PRIMARY KEY,
        state TEXT NOT NULL CHECK (state IN ('NOT_STARTED', 'SIGNED_NOT_SENT', 'WITHHELD_NEWER_HOLD', 'BROADCAST_ATTEMPTED', 'CONFIRMED', 'FAILED')),
        tx_hash TEXT,
        nonce TEXT,
        recipient TEXT NOT NULL,
        credited_sauce_units TEXT,
        swap_consensus_timestamp TEXT,
        error TEXT
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  private runImmediate<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  }

  getApproval(approvalId: string): SupervisedApprovalRecord | null {
    const row = this.db
      .prepare('SELECT * FROM supervised_approvals WHERE approval_id = ?')
      .get(approvalId) as
      | {
          approval_id: string;
          intent_id: string;
          revisions_json: string;
          quote_expiry_ms: number;
          min_out_units: string;
          consumed: number;
          consumed_at_ms: number | null;
        }
      | undefined;
    if (!row) return null;
    return {
      approvalId: row.approval_id,
      intentId: row.intent_id,
      revisions: JSON.parse(row.revisions_json) as Record<string, number>,
      quoteExpiryMs: row.quote_expiry_ms,
      minOutUnits: row.min_out_units,
      consumed: row.consumed === 1,
      consumedAtMs: row.consumed_at_ms,
    };
  }

  getAuditEvent(eventKey: string): SupervisedAuditEventRecord | null {
    const row = this.db
      .prepare('SELECT * FROM supervised_audit_events WHERE event_key = ?')
      .get(eventKey) as
      | {
          event_key: string;
          intent_id: string;
          phase: SupervisedAuditPhase;
          state: SupervisedAuditState;
          tx_id: string | null;
          sequence_number: number | null;
          consensus_timestamp: string | null;
          payload_json: string;
          payload_sha256: string;
          evidence_digest: string;
        }
      | undefined;
    if (!row) return null;
    return {
      eventKey: row.event_key,
      intentId: row.intent_id,
      phase: row.phase,
      state: row.state,
      txId: row.tx_id,
      sequenceNumber: row.sequence_number,
      consensusTimestamp: row.consensus_timestamp,
      payloadJson: row.payload_json,
      payloadSha256: row.payload_sha256,
      evidenceDigest: row.evidence_digest,
    };
  }

  getSwap(intentId: string): SupervisedSwapRecord | null {
    const row = this.db
      .prepare('SELECT * FROM supervised_swaps WHERE intent_id = ?')
      .get(intentId) as
      | {
          intent_id: string;
          state: SupervisedSwapState;
          tx_hash: string | null;
          nonce: string | null;
          recipient: string;
          credited_sauce_units: string | null;
          swap_consensus_timestamp: string | null;
          error: string | null;
        }
      | undefined;
    if (!row) return null;
    return {
      intentId: row.intent_id,
      state: row.state,
      txHash: row.tx_hash,
      nonce: row.nonce,
      recipient: row.recipient,
      creditedSauceUnits: row.credited_sauce_units,
      swapConsensusTimestamp: row.swap_consensus_timestamp,
      error: row.error,
    };
  }

  grantSingleUseApproval(params: {
    approvalId: string;
    intentId: string;
    revisions: Record<string, number>;
    quoteExpiryMs: number;
    minOutUnits: string;
  }): SupervisedApprovalRecord {
    return this.runImmediate(() => {
      this.db
        .prepare(
          `INSERT INTO supervised_approvals (
            approval_id, intent_id, revisions_json, quote_expiry_ms, min_out_units, consumed, consumed_at_ms
          ) VALUES (?, ?, ?, ?, ?, 0, NULL)`
        )
        .run(
          params.approvalId,
          params.intentId,
          canonicalRevisionsJson(params.revisions),
          params.quoteExpiryMs,
          params.minOutUnits
        );
      return this.getApproval(params.approvalId)!;
    });
  }

  async prepareHoldAudit(
    intentId: string,
    params: {
      revisions: Record<string, number>;
      clearedIncidentIds: string[];
      activeIncidentIds: string[];
      evidenceDigest: string;
      hcsSubmitter: SupervisedHcsSubmitter;
    }
  ): Promise<
    | { status: 'CONFIRMED'; event: SupervisedAuditEventRecord; reused?: boolean }
    | {
        status: 'RECONCILIATION_REQUIRED';
        reason: 'RECONCILIATION_REQUIRED';
        event: SupervisedAuditEventRecord;
      }
    | { status: 'BLOCKED'; reason: string }
  > {
    const eventKey = `${intentId}:HOLD`;
    const existing = this.getAuditEvent(eventKey);

    if (existing) {
      if (existing.state === 'CONFIRMED') {
        return { status: 'CONFIRMED', event: existing, reused: true };
      }
      if (
        (existing.state === 'SUBMIT_ATTEMPTED' || existing.state === 'UNCERTAIN') &&
        existing.txId
      ) {
        const rec = await params.hcsSubmitter.reconcile({
          topicId: SUPERVISED_TOPIC_ID,
          txId: existing.txId,
          payloadSha256: existing.payloadSha256,
        });
        if (rec.found) {
          const updated = this.runImmediate(() => {
            this.db
              .prepare(
                `UPDATE supervised_audit_events
                 SET state = 'CONFIRMED', sequence_number = ?, consensus_timestamp = ?
                 WHERE event_key = ?`
              )
              .run(rec.sequenceNumber, rec.consensusTimestamp, eventKey);
            return this.getAuditEvent(eventKey)!;
          });
          return { status: 'CONFIRMED', event: updated };
        }
        const uncertain = this.runImmediate(() => {
          this.db
            .prepare(
              `UPDATE supervised_audit_events SET state = 'UNCERTAIN' WHERE event_key = ?`
            )
            .run(eventKey);
          return this.getAuditEvent(eventKey)!;
        });
        return {
          status: 'RECONCILIATION_REQUIRED',
          reason: 'RECONCILIATION_REQUIRED',
          event: uncertain,
        };
      }
    }

    if (
      !params.clearedIncidentIds.includes('DEMO-INC-V1-001') ||
      !params.activeIncidentIds.includes('DEMO-INC-V1-002')
    ) {
      return {
        status: 'BLOCKED',
        reason:
          'HOLD_PRECONDITION_FAILED: requires DEMO-INC-V1-001 cleared and DEMO-INC-V1-002 active',
      };
    }

    const payload = buildHoldAuditPayload({
      intentId,
      revisions: params.revisions,
      clearedIncidentIds: params.clearedIncidentIds,
      activeIncidentIds: params.activeIncidentIds,
      evidenceDigest: params.evidenceDigest,
    });
    const payloadJson = JSON.stringify(payload);
    const payloadSha256 = sha256Hex(payloadJson);

    const txId = await params.hcsSubmitter.prepareTxId({
      intentId,
      phase: 'HOLD',
      payloadSha256,
    });

    this.runImmediate(() => {
      this.db
        .prepare(
          `INSERT INTO supervised_audit_events (
            event_key, intent_id, phase, state, tx_id, sequence_number, consensus_timestamp,
            payload_json, payload_sha256, evidence_digest
          ) VALUES (?, ?, 'HOLD', 'NOT_SENT', NULL, NULL, NULL, ?, ?, ?)`
        )
        .run(eventKey, intentId, payloadJson, payloadSha256, params.evidenceDigest);

      this.db
        .prepare(
          `UPDATE supervised_audit_events
           SET state = 'SUBMIT_ATTEMPTED', tx_id = ?
           WHERE event_key = ?`
        )
        .run(txId, eventKey);
    });

    const submitRes = await params.hcsSubmitter.submit({
      topicId: SUPERVISED_TOPIC_ID,
      txId,
      payloadJson,
    });

    if (submitRes.status === 'CONFIRMED') {
      const confirmed = this.runImmediate(() => {
        this.db
          .prepare(
            `UPDATE supervised_audit_events
             SET state = 'CONFIRMED', sequence_number = ?, consensus_timestamp = ?
             WHERE event_key = ?`
          )
          .run(submitRes.sequenceNumber, submitRes.consensusTimestamp, eventKey);
        return this.getAuditEvent(eventKey)!;
      });
      return { status: 'CONFIRMED', event: confirmed };
    }

    const rec = await params.hcsSubmitter.reconcile({
      topicId: SUPERVISED_TOPIC_ID,
      txId,
      payloadSha256,
    });
    if (rec.found) {
      const confirmed = this.runImmediate(() => {
        this.db
          .prepare(
            `UPDATE supervised_audit_events
             SET state = 'CONFIRMED', sequence_number = ?, consensus_timestamp = ?
             WHERE event_key = ?`
          )
          .run(rec.sequenceNumber, rec.consensusTimestamp, eventKey);
        return this.getAuditEvent(eventKey)!;
      });
      return { status: 'CONFIRMED', event: confirmed };
    }

    const uncertain = this.runImmediate(() => {
      this.db
        .prepare(
          `UPDATE supervised_audit_events SET state = 'UNCERTAIN' WHERE event_key = ?`
        )
        .run(eventKey);
      return this.getAuditEvent(eventKey)!;
    });
    return {
      status: 'RECONCILIATION_REQUIRED',
      reason: 'RECONCILIATION_REQUIRED',
      event: uncertain,
    };
  }

  async executeSupervisedSwap(params: {
    approvalId: string;
    intentId: string;
    revisions: Record<string, number>;
    clearedIncidentIds: string[];
    activeIncidentIds: string[];
    routeValid: boolean;
    quoteQuotedAtMs: number;
    quoteMaxAgeMs: number;
    quoteExpiryMs: number;
    minOutUnits: string;
    estimatedFeeHbar: string;
    recipient?: string;
    nowMs?: number;
    checkActiveHoldBeforeBroadcast?: () => Promise<string[]> | string[];
    signer: SupervisedSwapSigner;
    submitter: SupervisedSwapSubmitter;
  }): Promise<
    | {
        status: 'CONFIRMED';
        swap: SupervisedSwapRecord;
        reused?: boolean;
        signingCalls: number;
        broadcastCalls: number;
      }
    | {
        status: 'WITHHELD_NEWER_HOLD' | 'FAILED' | 'BLOCKED' | 'RECONCILIATION_REQUIRED';
        reason: string;
        swap: SupervisedSwapRecord | null;
        signingCalls: number;
        broadcastCalls: number;
      }
  > {
    const nowMs = params.nowMs ?? Date.now();
    const recipient = params.recipient ?? SUPERVISED_PAYER_ACCOUNT_ID;
    const holdEvent = this.getAuditEvent(`${params.intentId}:HOLD`);

    if (!holdEvent || holdEvent.state !== 'CONFIRMED') {
      return {
        status: 'BLOCKED',
        reason: holdEvent ? 'RECONCILIATION_REQUIRED' : 'HOLD_AUDIT_NOT_CONFIRMED',
        swap: this.getSwap(params.intentId),
        signingCalls: 0,
        broadcastCalls: 0,
      };
    }

    let signingCalls = 0;
    let broadcastCalls = 0;
    let currentSwap = this.getSwap(params.intentId);

    if (currentSwap) {
      if (currentSwap.state === 'CONFIRMED') {
        return {
          status: 'CONFIRMED',
          swap: currentSwap,
          reused: true,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }
      if (
        currentSwap.state === 'WITHHELD_NEWER_HOLD' ||
        currentSwap.state === 'FAILED'
      ) {
        return {
          status: currentSwap.state,
          reason: currentSwap.error ?? currentSwap.state,
          swap: currentSwap,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }
      if (currentSwap.state === 'BROADCAST_ATTEMPTED' && currentSwap.txHash) {
        const rec = await params.submitter.reconcile({
          txHash: currentSwap.txHash,
        });
        if (rec.status === 'CONFIRMED') {
          return this.finalizeSwapConfirmation(
            params.intentId,
            rec,
            params.minOutUnits,
            0,
            0
          );
        }
        if (rec.status === 'FAILED') {
          const failed = this.updateSwapState(params.intentId, 'FAILED', {
            error: rec.error,
          });
          return {
            status: 'FAILED',
            reason: rec.error,
            swap: failed,
            signingCalls: 0,
            broadcastCalls: 0,
          };
        }
        return {
          status: 'RECONCILIATION_REQUIRED',
          reason: 'SWAP_BROADCAST_PENDING_RECONCILIATION',
          swap: currentSwap,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }
    }

    if (!currentSwap || currentSwap.state === 'NOT_STARTED') {
      if (
        !params.clearedIncidentIds.includes('DEMO-INC-V1-001') ||
        !params.clearedIncidentIds.includes('DEMO-INC-V1-002') ||
        params.activeIncidentIds.length > 0
      ) {
        return {
          status: 'BLOCKED',
          reason: 'ADVISORY_HOLD_ACTIVE',
          swap: currentSwap,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }
      if (!params.routeValid) {
        return {
          status: 'BLOCKED',
          reason: 'INVALID_ROUTE',
          swap: currentSwap,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }
      if (
        nowMs > params.quoteExpiryMs ||
        params.quoteQuotedAtMs > nowMs ||
        nowMs - params.quoteQuotedAtMs > params.quoteMaxAgeMs
      ) {
        return {
          status: 'BLOCKED',
          reason: 'QUOTE_EXPIRED',
          swap: currentSwap,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }
      const feeCeilingWei = parseDecimalToUnits(
        SUPERVISED_SWAP_FEE_CEILING_HBAR,
        18
      );
      const estimatedFeeWei = parseDecimalToUnits(params.estimatedFeeHbar, 18);
      if (estimatedFeeWei > feeCeilingWei) {
        return {
          status: 'BLOCKED',
          reason: 'FEE_CEILING_EXCEEDED',
          swap: currentSwap,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }

      const approvalCheck = this.runImmediate(() => {
        const row = this.db
          .prepare('SELECT * FROM supervised_approvals WHERE approval_id = ?')
          .get(params.approvalId) as
          | {
              approval_id: string;
              intent_id: string;
              revisions_json: string;
              quote_expiry_ms: number;
              min_out_units: string;
              consumed: number;
            }
          | undefined;

        if (
          !row ||
          row.consumed !== 0 ||
          row.intent_id !== params.intentId ||
          row.revisions_json !== canonicalRevisionsJson(params.revisions) ||
          row.quote_expiry_ms !== params.quoteExpiryMs ||
          row.min_out_units !== params.minOutUnits ||
          nowMs > row.quote_expiry_ms
        ) {
          return { ok: false as const };
        }

        const res = this.db
          .prepare(
            `UPDATE supervised_approvals
             SET consumed = 1, consumed_at_ms = ?
             WHERE approval_id = ? AND consumed = 0`
          )
          .run(nowMs, params.approvalId);
        if (res.changes !== 1) {
          return { ok: false as const };
        }
        return { ok: true as const };
      });

      if (!approvalCheck.ok) {
        return {
          status: 'BLOCKED',
          reason: 'APPROVAL_SUPERSEDED',
          swap: currentSwap,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }

      signingCalls += 1;
      const signed = await params.signer.sign({
        intentId: params.intentId,
        minOutUnits: params.minOutUnits,
        recipient,
      });

      currentSwap = this.runImmediate(() => {
        this.db
          .prepare(
            `INSERT INTO supervised_swaps (
              intent_id, state, tx_hash, nonce, recipient, credited_sauce_units, swap_consensus_timestamp, error
            ) VALUES (?, 'SIGNED_NOT_SENT', ?, ?, ?, NULL, NULL, NULL)
            ON CONFLICT(intent_id) DO UPDATE SET
              state = 'SIGNED_NOT_SENT',
              tx_hash = excluded.tx_hash,
              nonce = excluded.nonce,
              recipient = excluded.recipient,
              error = NULL`
          )
          .run(params.intentId, signed.txHash, signed.nonce, recipient);
        return this.getSwap(params.intentId)!;
      });
    }

    // Re-check for any newer hold (e.g., DEMO-INC-V1-003) immediately before broadcast
    const preBroadcastHolds = params.checkActiveHoldBeforeBroadcast
      ? await params.checkActiveHoldBeforeBroadcast()
      : [];
    if (preBroadcastHolds.length > 0) {
      const reason = `NEWER_HOLD_DETECTED:${preBroadcastHolds.join(',')}`;
      const withheld = this.updateSwapState(
        params.intentId,
        'WITHHELD_NEWER_HOLD',
        { error: reason }
      );
      return {
        status: 'WITHHELD_NEWER_HOLD',
        reason,
        swap: withheld,
        signingCalls,
        broadcastCalls: 0,
      };
    }

    const txHash = currentSwap.txHash!;
    const nonce = currentSwap.nonce!;
    this.updateSwapState(params.intentId, 'BROADCAST_ATTEMPTED');

    broadcastCalls += 1;
    const broadcastRes = await params.submitter.broadcast({
      intentId: params.intentId,
      txHash,
      nonce,
    });

    if (broadcastRes.status === 'CONFIRMED') {
      return this.finalizeSwapConfirmation(
        params.intentId,
        broadcastRes,
        params.minOutUnits,
        signingCalls,
        broadcastCalls
      );
    }

    if (broadcastRes.status === 'FAILED') {
      const failed = this.updateSwapState(params.intentId, 'FAILED', {
        error: broadcastRes.error,
      });
      return {
        status: 'FAILED',
        reason: broadcastRes.error,
        swap: failed,
        signingCalls,
        broadcastCalls,
      };
    }

    // UNCERTAIN -> reconcile original txHash without sending a replacement
    const rec = await params.submitter.reconcile({ txHash });
    if (rec.status === 'CONFIRMED') {
      return this.finalizeSwapConfirmation(
        params.intentId,
        rec,
        params.minOutUnits,
        signingCalls,
        broadcastCalls
      );
    }
    if (rec.status === 'FAILED') {
      const failed = this.updateSwapState(params.intentId, 'FAILED', {
        error: rec.error,
      });
      return {
        status: 'FAILED',
        reason: rec.error,
        swap: failed,
        signingCalls,
        broadcastCalls,
      };
    }
    return {
      status: 'RECONCILIATION_REQUIRED',
      reason: 'SWAP_BROADCAST_UNCERTAIN',
      swap: this.getSwap(params.intentId),
      signingCalls,
      broadcastCalls,
    };
  }

  private updateSwapState(
    intentId: string,
    state: SupervisedSwapState,
    extra?: {
      creditedSauceUnits?: string | null;
      swapConsensusTimestamp?: string | null;
      error?: string | null;
    }
  ): SupervisedSwapRecord {
    return this.runImmediate(() => {
      this.db
        .prepare(
          `UPDATE supervised_swaps
           SET state = ?,
               credited_sauce_units = COALESCE(?, credited_sauce_units),
               swap_consensus_timestamp = COALESCE(?, swap_consensus_timestamp),
               error = ?
           WHERE intent_id = ?`
        )
        .run(
          state,
          extra?.creditedSauceUnits ?? null,
          extra?.swapConsensusTimestamp ?? null,
          extra?.error ?? null,
          intentId
        );
      return this.getSwap(intentId)!;
    });
  }

  private finalizeSwapConfirmation(
    intentId: string,
    receipt: {
      recipient: string;
      creditedSauceUnits: string;
      consensusTimestamp: string;
    },
    minOutUnits: string,
    signingCalls: number,
    broadcastCalls: number
  ):
    | {
        status: 'CONFIRMED';
        swap: SupervisedSwapRecord;
        signingCalls: number;
        broadcastCalls: number;
      }
    | {
        status: 'FAILED';
        reason: string;
        swap: SupervisedSwapRecord;
        signingCalls: number;
        broadcastCalls: number;
      } {
    if (receipt.recipient !== SUPERVISED_PAYER_ACCOUNT_ID) {
      const reason = `RECIPIENT_MISMATCH:${receipt.recipient}`;
      const failed = this.updateSwapState(intentId, 'FAILED', {
        creditedSauceUnits: receipt.creditedSauceUnits,
        swapConsensusTimestamp: receipt.consensusTimestamp,
        error: reason,
      });
      return {
        status: 'FAILED',
        reason,
        swap: failed,
        signingCalls,
        broadcastCalls,
      };
    }

    if (BigInt(receipt.creditedSauceUnits) < BigInt(minOutUnits)) {
      const reason = `INSUFFICIENT_SAUCE_OUT:${receipt.creditedSauceUnits}<${minOutUnits}`;
      const failed = this.updateSwapState(intentId, 'FAILED', {
        creditedSauceUnits: receipt.creditedSauceUnits,
        swapConsensusTimestamp: receipt.consensusTimestamp,
        error: reason,
      });
      return {
        status: 'FAILED',
        reason,
        swap: failed,
        signingCalls,
        broadcastCalls,
      };
    }

    const confirmed = this.updateSwapState(intentId, 'CONFIRMED', {
      creditedSauceUnits: receipt.creditedSauceUnits,
      swapConsensusTimestamp: receipt.consensusTimestamp,
      error: null,
    });
    return {
      status: 'CONFIRMED',
      swap: confirmed,
      signingCalls,
      broadcastCalls,
    };
  }

  async prepareAndPublishSettled(params: {
    intentId: string;
    evidenceDigest: string;
    minOutUnits: string;
    hcsSubmitter: SupervisedHcsSubmitter;
  }): Promise<
    | {
        status: 'CONFIRMED';
        uiStatus: 'Confirmed & audited';
        event: SupervisedAuditEventRecord;
        timelineLinked: true;
      }
    | {
        status: 'AUDIT_PENDING';
        uiStatus: 'Swap confirmed · audit pending';
        event: SupervisedAuditEventRecord;
      }
    | { status: 'BLOCKED'; reason: string }
  > {
    const swap = this.getSwap(params.intentId);
    if (
      !swap ||
      swap.state !== 'CONFIRMED' ||
      !swap.txHash ||
      !swap.creditedSauceUnits ||
      !swap.swapConsensusTimestamp ||
      swap.recipient !== SUPERVISED_PAYER_ACCOUNT_ID ||
      BigInt(swap.creditedSauceUnits) < BigInt(params.minOutUnits)
    ) {
      return {
        status: 'BLOCKED',
        reason: 'SWAP_NOT_CONFIRMED_OR_INSUFFICIENT_SAUCE',
      };
    }

    const holdEvent = this.getAuditEvent(`${params.intentId}:HOLD`);
    if (
      !holdEvent ||
      holdEvent.state !== 'CONFIRMED' ||
      !holdEvent.consensusTimestamp ||
      holdEvent.evidenceDigest !== params.evidenceDigest
    ) {
      return {
        status: 'BLOCKED',
        reason: 'HOLD_AUDIT_MISSING_OR_DIGEST_MISMATCH',
      };
    }

    const eventKey = `${params.intentId}:SETTLED`;
    const existing = this.getAuditEvent(eventKey);
    if (existing?.state === 'CONFIRMED') {
      return {
        status: 'CONFIRMED',
        uiStatus: 'Confirmed & audited',
        event: existing,
        timelineLinked: true,
      };
    }

    const payload = buildSettledAuditPayload({
      intentId: params.intentId,
      txHash: swap.txHash,
      creditedSauceUnits: swap.creditedSauceUnits,
      swapConsensusTimestamp: swap.swapConsensusTimestamp,
      evidenceDigest: params.evidenceDigest,
      holdSequenceNumber: holdEvent.sequenceNumber,
    });
    const payloadJson = JSON.stringify(payload);
    const payloadSha256 = sha256Hex(payloadJson);

    const txId = await params.hcsSubmitter.prepareTxId({
      intentId: params.intentId,
      phase: 'SETTLED',
      payloadSha256,
    });

    this.runImmediate(() => {
      this.db
        .prepare(
          `INSERT INTO supervised_audit_events (
            event_key, intent_id, phase, state, tx_id, sequence_number, consensus_timestamp,
            payload_json, payload_sha256, evidence_digest
          ) VALUES (?, ?, 'SETTLED', 'NOT_SENT', NULL, NULL, NULL, ?, ?, ?)
          ON CONFLICT(event_key) DO UPDATE SET
            state = 'SUBMIT_ATTEMPTED',
            tx_id = ?`
        )
        .run(
          eventKey,
          params.intentId,
          payloadJson,
          payloadSha256,
          params.evidenceDigest,
          txId
        );

      this.db
        .prepare(
          `UPDATE supervised_audit_events
           SET state = 'SUBMIT_ATTEMPTED', tx_id = ?
           WHERE event_key = ?`
        )
        .run(txId, eventKey);
    });

    const submitRes = await params.hcsSubmitter.submit({
      topicId: SUPERVISED_TOPIC_ID,
      txId,
      payloadJson,
    });

    if (submitRes.status === 'CONFIRMED') {
      return this.finalizeSettledConfirmation(
        eventKey,
        holdEvent.consensusTimestamp,
        swap.swapConsensusTimestamp,
        submitRes.sequenceNumber,
        submitRes.consensusTimestamp
      );
    }

    const rec = await params.hcsSubmitter.reconcile({
      topicId: SUPERVISED_TOPIC_ID,
      txId,
      payloadSha256,
    });
    if (rec.found) {
      return this.finalizeSettledConfirmation(
        eventKey,
        holdEvent.consensusTimestamp,
        swap.swapConsensusTimestamp,
        rec.sequenceNumber,
        rec.consensusTimestamp
      );
    }

    const uncertain = this.runImmediate(() => {
      this.db
        .prepare(
          `UPDATE supervised_audit_events SET state = 'UNCERTAIN' WHERE event_key = ?`
        )
        .run(eventKey);
      return this.getAuditEvent(eventKey)!;
    });
    return {
      status: 'AUDIT_PENDING',
      uiStatus: 'Swap confirmed · audit pending',
      event: uncertain,
    };
  }

  async recoverAuditOnly(params: {
    intentId: string;
    hcsSubmitter: SupervisedHcsSubmitter;
  }): Promise<
    | {
        status: 'CONFIRMED';
        uiStatus: 'Confirmed & audited';
        event: SupervisedAuditEventRecord;
        timelineLinked: true;
      }
    | {
        status: 'AUDIT_PENDING';
        uiStatus: 'Swap confirmed · audit pending';
        event: SupervisedAuditEventRecord;
      }
    | { status: 'BLOCKED'; reason: string }
  > {
    const eventKey = `${params.intentId}:SETTLED`;
    const settled = this.getAuditEvent(eventKey);
    if (!settled || !settled.txId) {
      return { status: 'BLOCKED', reason: 'NO_SETTLED_AUDIT_TX_TO_RECOVER' };
    }
    if (settled.state === 'CONFIRMED') {
      return {
        status: 'CONFIRMED',
        uiStatus: 'Confirmed & audited',
        event: settled,
        timelineLinked: true,
      };
    }

    const swap = this.getSwap(params.intentId);
    const holdEvent = this.getAuditEvent(`${params.intentId}:HOLD`);
    if (
      !swap?.swapConsensusTimestamp ||
      !holdEvent?.consensusTimestamp
    ) {
      return { status: 'BLOCKED', reason: 'MISSING_SWAP_OR_HOLD_TIMESTAMP' };
    }

    const rec = await params.hcsSubmitter.reconcile({
      topicId: SUPERVISED_TOPIC_ID,
      txId: settled.txId,
      payloadSha256: settled.payloadSha256,
    });
    if (rec.found) {
      return this.finalizeSettledConfirmation(
        eventKey,
        holdEvent.consensusTimestamp,
        swap.swapConsensusTimestamp,
        rec.sequenceNumber,
        rec.consensusTimestamp
      );
    }

    return {
      status: 'AUDIT_PENDING',
      uiStatus: 'Swap confirmed · audit pending',
      event: settled,
    };
  }

  private finalizeSettledConfirmation(
    eventKey: string,
    holdTs: string,
    swapTs: string,
    sequenceNumber: number,
    settledTs: string
  ):
    | {
        status: 'CONFIRMED';
        uiStatus: 'Confirmed & audited';
        event: SupervisedAuditEventRecord;
        timelineLinked: true;
      }
    | { status: 'BLOCKED'; reason: string } {
    const holdNs = parseConsensusTimestampNs(holdTs);
    const swapNs = parseConsensusTimestampNs(swapTs);
    const settledNs = parseConsensusTimestampNs(settledTs);
    if (
      holdNs === null ||
      swapNs === null ||
      settledNs === null ||
      !(holdNs < swapNs && swapNs < settledNs)
    ) {
      return {
        status: 'BLOCKED',
        reason: `INVALID_TIMESTAMP_ORDER: hold=${holdTs}, swap=${swapTs}, settled=${settledTs}`,
      };
    }

    const confirmed = this.runImmediate(() => {
      this.db
        .prepare(
          `UPDATE supervised_audit_events
           SET state = 'CONFIRMED', sequence_number = ?, consensus_timestamp = ?
           WHERE event_key = ?`
        )
        .run(sequenceNumber, settledTs, eventKey);
      return this.getAuditEvent(eventKey)!;
    });
    return {
      status: 'CONFIRMED',
      uiStatus: 'Confirmed & audited',
      event: confirmed,
      timelineLinked: true,
    };
  }
}
