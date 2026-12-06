import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { validatePinnedRoute } from '../preflight/validation.js';
import { parseDecimalToUnits } from '../preflight/units.js';

export const SUPERVISED_LIVE_LEDGER_PATH = '.supervised-testnet.sqlite';
export const SUPERVISED_TOPIC_ID = '0.0.11752691';
export const SUPERVISED_PAYER_ACCOUNT_ID = '0.0.11745810';
export const SUPERVISED_DEFAULT_INTENT_ID = 'intent-workbench-v1-hbar-sauce-01';
export const SUPERVISED_SWAP_FEE_CEILING_HBAR = '2.5';
export const SUPERVISED_HCS_FEE_CEILING_HBAR = '0.1';
export const SUPERVISED_HCS_PER_TX_CAP_HBAR = '0.05';
export const SUPERVISED_TOTAL_FEE_CEILING_HBAR = '2.6';
export const SUPERVISED_SWAP_PRINCIPAL_HBAR = '0.1';
export const SUPERVISED_TOTAL_MAX_DEBIT_HBAR = '2.7';
export const SUPERVISED_EXPECTED_WRITE_COUNT = 3;

export type SupervisedExecutionMode = 'MOCK' | 'LIVE';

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

export type SupervisedProvenance =
  | 'DEMO_ADAPTED_REPLAY'
  | 'OPERATOR_REVIEWED_ADAPTED_REPLAY';

export interface WorkbenchPurchaseSettlementSnapshot {
  intentId: string;
  createdAtMs: number;
  stateVersion: number;
  state: string;
  advisoryCleared: boolean;
  activeIncidentIds: string[];
  clearedIncidentIds: string[];
  revisions: Record<string, number>;
  evidenceDigest: string;
  quoteQuotedAtMs: number | null;
  maxQuoteAgeMs: number | null;
  expiryMs: number;
  clearanceExpiryMs: number | null;
  routeValid: boolean;
  estimatedFeeHbar: string | null;
}

export interface SupervisedApprovalRecord {
  approvalId: string;
  intentId: string;
  mode: SupervisedExecutionMode;
  revisions: Record<string, number>;
  quoteExpiryMs: number;
  minOutUnits: string;
  purchaseCreatedAtMs: number | null;
  stateVersion: number | null;
  evidenceDigest: string | null;
  consumed: boolean;
  consumedAtMs: number | null;
}

export interface SupervisedAuditEventRecord {
  eventKey: string;
  intentId: string;
  mode: SupervisedExecutionMode;
  purchaseCreatedAtMs: number;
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
  swapKey: string;
  intentId: string;
  mode: SupervisedExecutionMode;
  purchaseCreatedAtMs: number;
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

export function auditEventKey(
  intentId: string,
  phase: SupervisedAuditPhase,
  purchaseCreatedAtMs: number = 0,
  mode: SupervisedExecutionMode = 'MOCK'
): string {
  const base =
    purchaseCreatedAtMs > 0
      ? `${intentId}:${purchaseCreatedAtMs}:${phase}`
      : `${intentId}:${phase}`;
  return mode === 'LIVE' ? `LIVE:${base}` : base;
}

export function swapRecordKey(
  intentId: string,
  purchaseCreatedAtMs: number = 0,
  mode: SupervisedExecutionMode = 'MOCK'
): string {
  const base = `${intentId}:${purchaseCreatedAtMs}`;
  return mode === 'LIVE' ? `LIVE:${base}` : base;
}

export function sha256Hex(text: string | Uint8Array): string {
  return crypto.createHash('sha256').update(text).digest('hex');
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
  provenance?: SupervisedProvenance;
  purchaseCreatedAtMs?: number;
  holdStateVersion?: number;
}): Record<string, unknown> {
  return {
    recordType: 'SUPERVISED_AUDIT_RECORD',
    phase: 'HOLD',
    provenance: params.provenance ?? 'DEMO_ADAPTED_REPLAY',
    intentId: params.intentId,
    topicId: SUPERVISED_TOPIC_ID,
    payer: SUPERVISED_PAYER_ACCOUNT_ID,
    clearedIncidentIds: [...params.clearedIncidentIds].sort(),
    activeIncidentIds: [...params.activeIncidentIds].sort(),
    revisions: JSON.parse(canonicalRevisionsJson(params.revisions)),
    evidenceDigest: params.evidenceDigest,
    ...(params.purchaseCreatedAtMs === undefined ? {} : { purchaseCreatedAtMs: params.purchaseCreatedAtMs }),
    ...(params.holdStateVersion === undefined ? {} : { holdStateVersion: params.holdStateVersion }),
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
  provenance?: SupervisedProvenance;
  liveReferences?: {
    purchaseCreatedAtMs: number;
    holdPayloadSha256: string;
    clearanceEvidenceDigest: string;
    clearanceStateVersion: number;
    minOutUnits: string;
  };
}): Record<string, unknown> {
  return {
    recordType: 'SUPERVISED_AUDIT_RECORD',
    phase: 'SETTLED',
    provenance: params.provenance ?? 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
    intentId: params.intentId,
    topicId: SUPERVISED_TOPIC_ID,
    payer: SUPERVISED_PAYER_ACCOUNT_ID,
    txHash: params.txHash,
    creditedSauceUnits: params.creditedSauceUnits,
    swapConsensusTimestamp: params.swapConsensusTimestamp,
    evidenceDigest: params.evidenceDigest,
    holdSequenceNumber: params.holdSequenceNumber,
    ...params.liveReferences,
  };
}

export function loadWorkbenchPurchaseForSettlement(
  dbPath: string,
  intentId: string = SUPERVISED_DEFAULT_INTENT_ID
): WorkbenchPurchaseSettlementSnapshot | null {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('BEGIN');
    const intentRow = db
      .prepare(
        `SELECT intent_id, created_at_ms, state, advisory_cleared, incident_revisions_json, expiry_ms,
                clearance_expires_at_ms, active_incident_id, route_json, amount_hbar, recipient
         FROM intents WHERE intent_id = ?`
      )
      .get(intentId) as
      | {
          intent_id: string;
          created_at_ms: number;
          state: string;
          advisory_cleared: number;
          incident_revisions_json?: string;
          expiry_ms: number;
          clearance_expires_at_ms: number | null;
          active_incident_id: string | null;
          route_json: string;
          amount_hbar: string;
          recipient: string;
        }
      | undefined;
    if (!intentRow) return null;

    const metaRow = db
      .prepare(
        `SELECT state_version, active_incident_ids_json, cleared_incident_ids_json,
                cleared_evidences_json, evidence_text, quote_quoted_at_ms, max_quote_age_ms,
                estimated_fee_hbar
         FROM workbench_intent_meta WHERE intent_id = ?`
      )
      .get(intentId) as
      | {
          state_version?: number;
          active_incident_ids_json?: string | null;
          cleared_incident_ids_json?: string | null;
          cleared_evidences_json?: string | null;
          evidence_text?: string | null;
          quote_quoted_at_ms?: number | null;
          max_quote_age_ms?: number | null;
          estimated_fee_hbar?: string | null;
        }
      | undefined;

    const parseList = (raw?: string | null): string[] => {
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw) as unknown;
        return Array.isArray(parsed)
          ? parsed.filter((x): x is string => typeof x === 'string')
          : [];
      } catch {
        return [];
      }
    };

    const revisions = intentRow.incident_revisions_json
      ? (JSON.parse(intentRow.incident_revisions_json) as Record<string, number>)
      : {};
    const activeIncidentIds = parseList(metaRow?.active_incident_ids_json);
    let routeValid = false;
    try {
      const route = JSON.parse(intentRow.route_json);
      validatePinnedRoute({ chainId: route.chainId, routerAddress: route.routerAddress,
        path: [route.inputToken, route.outputToken] });
      routeValid = route.environment === 'testnet' && route.venue === 'saucerswap' &&
        route.version === 'v1' && route.operation === 'swap' &&
        route.recipient === SUPERVISED_PAYER_ACCOUNT_ID && intentRow.recipient === SUPERVISED_PAYER_ACCOUNT_ID &&
        intentRow.amount_hbar === SUPERVISED_SWAP_PRINCIPAL_HBAR;
    } catch {
      // An invalid stored route cannot authorize live execution.
    }
    const clearedIncidentIds = parseList(metaRow?.cleared_incident_ids_json);
    const evidenceDigest = sha256Hex(
      JSON.stringify({
        clearedEvidences: metaRow?.cleared_evidences_json ?? '[]',
        evidenceText: metaRow?.evidence_text ?? null,
      })
    );

    return {
      intentId: intentRow.intent_id,
      createdAtMs: intentRow.created_at_ms,
      stateVersion: metaRow?.state_version ?? 1,
      state: intentRow.state,
      advisoryCleared: intentRow.advisory_cleared === 1 && intentRow.active_incident_id === null,
      activeIncidentIds,
      clearedIncidentIds,
      revisions,
      evidenceDigest,
      quoteQuotedAtMs: metaRow?.quote_quoted_at_ms ?? null,
      maxQuoteAgeMs: metaRow?.max_quote_age_ms ?? null,
      expiryMs: intentRow.expiry_ms,
      clearanceExpiryMs: intentRow.clearance_expires_at_ms,
      routeValid,
      estimatedFeeHbar: metaRow?.estimated_fee_hbar ?? null,
    };
  } finally {
    db.close();
  }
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
        mode TEXT NOT NULL DEFAULT 'MOCK' CHECK (mode IN ('MOCK', 'LIVE')),
        revisions_json TEXT NOT NULL,
        quote_expiry_ms INTEGER NOT NULL,
        min_out_units TEXT NOT NULL,
        purchase_created_at_ms INTEGER,
        state_version INTEGER,
        evidence_digest TEXT,
        consumed INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0, 1)),
        consumed_at_ms INTEGER
      );

      CREATE TABLE IF NOT EXISTS supervised_audit_events (
        event_key TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'MOCK' CHECK (mode IN ('MOCK', 'LIVE')),
        purchase_created_at_ms INTEGER NOT NULL DEFAULT 0,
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
        swap_key TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'MOCK' CHECK (mode IN ('MOCK', 'LIVE')),
        purchase_created_at_ms INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL CHECK (state IN ('NOT_STARTED', 'SIGNED_NOT_SENT', 'WITHHELD_NEWER_HOLD', 'BROADCAST_ATTEMPTED', 'CONFIRMED', 'FAILED')),
        tx_hash TEXT,
        nonce TEXT,
        recipient TEXT NOT NULL,
        credited_sauce_units TEXT,
        swap_consensus_timestamp TEXT,
        error TEXT
      );
    `);
    const cols = this.db
      .prepare('PRAGMA table_info(supervised_approvals)')
      .all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('purchase_created_at_ms')) {
      this.db.exec('ALTER TABLE supervised_approvals ADD COLUMN purchase_created_at_ms INTEGER');
    }
    if (!colNames.has('state_version')) {
      this.db.exec('ALTER TABLE supervised_approvals ADD COLUMN state_version INTEGER');
    }
    if (!colNames.has('evidence_digest')) {
      this.db.exec('ALTER TABLE supervised_approvals ADD COLUMN evidence_digest TEXT');
    }
    if (!colNames.has('mode')) {
      this.db.exec(
        "ALTER TABLE supervised_approvals ADD COLUMN mode TEXT NOT NULL DEFAULT 'MOCK'"
      );
    }

    const auditCols = this.db
      .prepare('PRAGMA table_info(supervised_audit_events)')
      .all() as Array<{ name: string }>;
    const auditColNames = new Set(auditCols.map((c) => c.name));
    if (!auditColNames.has('purchase_created_at_ms')) {
      this.db.exec(
        'ALTER TABLE supervised_audit_events ADD COLUMN purchase_created_at_ms INTEGER NOT NULL DEFAULT 0'
      );
    }
    if (!auditColNames.has('mode')) {
      this.db.exec(
        "ALTER TABLE supervised_audit_events ADD COLUMN mode TEXT NOT NULL DEFAULT 'MOCK'"
      );
    }

    const swapCols = this.db
      .prepare('PRAGMA table_info(supervised_swaps)')
      .all() as Array<{ name: string }>;
    const swapColNames = new Set(swapCols.map((c) => c.name));
    if (!swapColNames.has('mode')) {
      this.db.exec(
        "ALTER TABLE supervised_swaps ADD COLUMN mode TEXT NOT NULL DEFAULT 'MOCK'"
      );
    }
    if (!swapColNames.has('swap_key') || !swapColNames.has('purchase_created_at_ms')) {
      this.db.exec(`
        CREATE TABLE supervised_swaps_v2 (
          swap_key TEXT PRIMARY KEY,
          intent_id TEXT NOT NULL,
          purchase_created_at_ms INTEGER NOT NULL DEFAULT 0,
          state TEXT NOT NULL CHECK (state IN ('NOT_STARTED', 'SIGNED_NOT_SENT', 'WITHHELD_NEWER_HOLD', 'BROADCAST_ATTEMPTED', 'CONFIRMED', 'FAILED')),
          tx_hash TEXT,
          nonce TEXT,
          recipient TEXT NOT NULL,
          credited_sauce_units TEXT,
          swap_consensus_timestamp TEXT,
          error TEXT
        );
        INSERT INTO supervised_swaps_v2 (
          swap_key, intent_id, purchase_created_at_ms, state, tx_hash, nonce,
          recipient, credited_sauce_units, swap_consensus_timestamp, error
        )
        SELECT intent_id || ':0', intent_id, 0, state, tx_hash, nonce,
               recipient, credited_sauce_units, swap_consensus_timestamp, error
        FROM supervised_swaps;
        DROP TABLE supervised_swaps;
        ALTER TABLE supervised_swaps_v2 RENAME TO supervised_swaps;
      `);
    }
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
          mode?: SupervisedExecutionMode;
          revisions_json: string;
          quote_expiry_ms: number;
          min_out_units: string;
          purchase_created_at_ms: number | null;
          state_version: number | null;
          evidence_digest: string | null;
          consumed: number;
          consumed_at_ms: number | null;
        }
      | undefined;
    if (!row) return null;
    return {
      approvalId: row.approval_id,
      intentId: row.intent_id,
      mode: row.mode ?? 'MOCK',
      revisions: JSON.parse(row.revisions_json) as Record<string, number>,
      quoteExpiryMs: row.quote_expiry_ms,
      minOutUnits: row.min_out_units,
      purchaseCreatedAtMs: row.purchase_created_at_ms ?? null,
      stateVersion: row.state_version ?? null,
      evidenceDigest: row.evidence_digest ?? null,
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
          mode?: SupervisedExecutionMode;
          purchase_created_at_ms?: number;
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
      mode: row.mode ?? 'MOCK',
      purchaseCreatedAtMs: row.purchase_created_at_ms ?? 0,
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

  getSwap(
    intentId: string,
    purchaseCreatedAtMs: number = 0,
    mode: SupervisedExecutionMode = 'MOCK'
  ): SupervisedSwapRecord | null {
    const swapKey = swapRecordKey(intentId, purchaseCreatedAtMs, mode);
    const row = this.db
      .prepare('SELECT * FROM supervised_swaps WHERE swap_key = ?')
      .get(swapKey) as
      | {
          swap_key: string;
          intent_id: string;
          mode?: SupervisedExecutionMode;
          purchase_created_at_ms: number;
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
      swapKey: row.swap_key,
      intentId: row.intent_id,
      mode: row.mode ?? 'MOCK',
      purchaseCreatedAtMs: row.purchase_created_at_ms,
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
    mode?: SupervisedExecutionMode;
    revisions: Record<string, number>;
    quoteExpiryMs: number;
    minOutUnits: string;
    purchaseCreatedAtMs?: number;
    stateVersion?: number;
    evidenceDigest?: string;
  }): SupervisedApprovalRecord {
    const mode = params.mode ?? 'MOCK';
    return this.runImmediate(() => {
      this.db
        .prepare(
          `INSERT INTO supervised_approvals (
            approval_id, intent_id, mode, revisions_json, quote_expiry_ms, min_out_units,
            purchase_created_at_ms, state_version, evidence_digest, consumed, consumed_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
        )
        .run(
          params.approvalId,
          params.intentId,
          mode,
          canonicalRevisionsJson(params.revisions),
          params.quoteExpiryMs,
          params.minOutUnits,
          params.purchaseCreatedAtMs ?? null,
          params.stateVersion ?? null,
          params.evidenceDigest ?? null
        );
      return this.getApproval(params.approvalId)!;
    });
  }

  // One generation per live ledger. Retain each full phase reservation even
  // if the network rejects the transaction or the process loses its response.
  bindLiveBudget(intentId: string, purchaseCreatedAtMs: number, approvedDebit: string): boolean {
    const approved = parseDecimalToUnits(approvedDebit, 8);
    const maximum = parseDecimalToUnits(SUPERVISED_TOTAL_MAX_DEBIT_HBAR, 8);
    if (approved !== maximum) return false;
    return this.runImmediate(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS supervised_live_budget (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        intent_id TEXT NOT NULL,
        purchase_created_at_ms INTEGER NOT NULL,
        max_debit_tinybars INTEGER NOT NULL
      )`);
      this.db.prepare('INSERT OR IGNORE INTO supervised_live_budget VALUES (1, ?, ?, ?)')
        .run(intentId, purchaseCreatedAtMs, Number(maximum));
      return Boolean(this.db.prepare(`SELECT 1 FROM supervised_live_budget
        WHERE singleton = 1 AND intent_id = ? AND purchase_created_at_ms = ? AND max_debit_tinybars = ?`)
        .get(intentId, purchaseCreatedAtMs, Number(maximum)));
    });
  }

  async prepareHoldAudit(
    intentId: string,
    params: {
      revisions: Record<string, number>;
      clearedIncidentIds: string[];
      activeIncidentIds: string[];
      evidenceDigest: string;
      purchaseCreatedAtMs?: number;
      mode?: SupervisedExecutionMode;
      holdStateVersion?: number;
      estimatedHcsFeeHbar?: string;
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
    const mode = params.mode ?? 'MOCK';
    const purchaseCreatedAtMs = params.purchaseCreatedAtMs ?? 0;
    if (params.estimatedHcsFeeHbar !== undefined) {
      const hcsCeilingWei = parseDecimalToUnits(
        SUPERVISED_HCS_FEE_CEILING_HBAR,
        18
      );
      if (parseDecimalToUnits(params.estimatedHcsFeeHbar, 18) > hcsCeilingWei) {
        return { status: 'BLOCKED', reason: 'HCS_FEE_CEILING_EXCEEDED' };
      }
    }
    const eventKey = auditEventKey(intentId, 'HOLD', purchaseCreatedAtMs, mode);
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
      purchaseCreatedAtMs: mode === 'LIVE' ? purchaseCreatedAtMs : undefined,
      holdStateVersion: params.holdStateVersion,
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
            event_key, intent_id, mode, purchase_created_at_ms, phase, state, tx_id, sequence_number, consensus_timestamp,
            payload_json, payload_sha256, evidence_digest
          ) VALUES (?, ?, ?, ?, 'HOLD', 'NOT_SENT', NULL, NULL, NULL, ?, ?, ?)`
        )
        .run(
          eventKey,
          intentId,
          mode,
          purchaseCreatedAtMs,
          payloadJson,
          payloadSha256,
          params.evidenceDigest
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
    mode?: SupervisedExecutionMode;
    revisions: Record<string, number>;
    clearedIncidentIds: string[];
    activeIncidentIds: string[];
    routeValid: boolean;
    quoteQuotedAtMs: number;
    quoteMaxAgeMs: number;
    quoteExpiryMs: number;
    minOutUnits: string;
    estimatedFeeHbar: string;
    purchaseCreatedAtMs?: number;
    stateVersion?: number;
    evidenceDigest?: string;
    recipient?: string;
    nowMs?: number;
    holdPayloadSha256?: string;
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
    const mode = params.mode ?? 'MOCK';
    const purchaseCreatedAtMs = params.purchaseCreatedAtMs ?? 0;
    const recipient = params.recipient ?? SUPERVISED_PAYER_ACCOUNT_ID;
    const holdEvent = this.getAuditEvent(
      auditEventKey(params.intentId, 'HOLD', purchaseCreatedAtMs, mode)
    );
    let currentSwap = this.getSwap(params.intentId, purchaseCreatedAtMs, mode);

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
      const approval = this.getApproval(params.approvalId);
      if (
        approval &&
        (approval.mode !== mode ||
          (approval.purchaseCreatedAtMs !== null &&
            approval.purchaseCreatedAtMs !== params.purchaseCreatedAtMs) ||
          (approval.stateVersion !== null &&
            approval.stateVersion !== params.stateVersion) ||
          (approval.evidenceDigest !== null &&
            approval.evidenceDigest !== params.evidenceDigest))
      ) {
        return {
          status: 'BLOCKED',
          reason: 'APPROVAL_SUPERSEDED',
          swap: currentSwap,
          signingCalls: 0,
          broadcastCalls: 0,
        };
      }
    }

    if (
      !holdEvent ||
      holdEvent.mode !== mode ||
      holdEvent.state !== 'CONFIRMED' ||
      (mode === 'LIVE' &&
        (!holdEvent.consensusTimestamp ||
          holdEvent.sequenceNumber === null ||
          (params.holdPayloadSha256 !== undefined
            ? holdEvent.payloadSha256 !== params.holdPayloadSha256
            : params.evidenceDigest !== undefined && holdEvent.evidenceDigest !== params.evidenceDigest)))
    ) {
      return {
        status: 'BLOCKED',
        reason: holdEvent ? 'RECONCILIATION_REQUIRED' : 'HOLD_AUDIT_NOT_CONFIRMED',
        swap: currentSwap,
        signingCalls: 0,
        broadcastCalls: 0,
      };
    }

    let signingCalls = 0;
    let broadcastCalls = 0;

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
            purchaseCreatedAtMs,
            rec,
            params.minOutUnits,
            0,
            0,
            mode
          );
        }
        if (rec.status === 'FAILED') {
          const failed = this.updateSwapState(
            params.intentId,
            purchaseCreatedAtMs,
            'FAILED',
            { error: rec.error },
            mode
          );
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
              purchase_created_at_ms: number | null;
              state_version: number | null;
              evidence_digest: string | null;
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
          (row.purchase_created_at_ms !== null &&
            row.purchase_created_at_ms !== params.purchaseCreatedAtMs) ||
          (row.state_version !== null &&
            row.state_version !== params.stateVersion) ||
          (row.evidence_digest !== null &&
            row.evidence_digest !== params.evidenceDigest) ||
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

      const swapKey = swapRecordKey(params.intentId, purchaseCreatedAtMs, mode);
      currentSwap = this.runImmediate(() => {
        this.db
          .prepare(
            `INSERT INTO supervised_swaps (
              swap_key, intent_id, mode, purchase_created_at_ms, state, tx_hash, nonce, recipient, credited_sauce_units, swap_consensus_timestamp, error
            ) VALUES (?, ?, ?, ?, 'SIGNED_NOT_SENT', ?, ?, ?, NULL, NULL, NULL)
            ON CONFLICT(swap_key) DO UPDATE SET
              state = 'SIGNED_NOT_SENT',
              tx_hash = excluded.tx_hash,
              nonce = excluded.nonce,
              recipient = excluded.recipient,
              error = NULL`
          )
          .run(
            swapKey,
            params.intentId,
            mode,
            purchaseCreatedAtMs,
            signed.txHash,
            signed.nonce,
            recipient
          );
        return this.getSwap(params.intentId, purchaseCreatedAtMs, mode)!;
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
        purchaseCreatedAtMs,
        'WITHHELD_NEWER_HOLD',
        { error: reason },
        mode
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
    this.updateSwapState(
      params.intentId,
      purchaseCreatedAtMs,
      'BROADCAST_ATTEMPTED',
      undefined,
      mode
    );

    broadcastCalls += 1;
    const broadcastRes = await params.submitter.broadcast({
      intentId: params.intentId,
      txHash,
      nonce,
    });

    if (broadcastRes.status === 'CONFIRMED') {
      return this.finalizeSwapConfirmation(
        params.intentId,
        purchaseCreatedAtMs,
        broadcastRes,
        params.minOutUnits,
        signingCalls,
        broadcastCalls,
        mode
      );
    }

    if (broadcastRes.status === 'FAILED') {
      const failed = this.updateSwapState(
        params.intentId,
        purchaseCreatedAtMs,
        'FAILED',
        { error: broadcastRes.error },
        mode
      );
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
        purchaseCreatedAtMs,
        rec,
        params.minOutUnits,
        signingCalls,
        broadcastCalls,
        mode
      );
    }
    if (rec.status === 'FAILED') {
      const failed = this.updateSwapState(
        params.intentId,
        purchaseCreatedAtMs,
        'FAILED',
        { error: rec.error },
        mode
      );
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
      swap: this.getSwap(params.intentId, purchaseCreatedAtMs, mode),
      signingCalls,
      broadcastCalls,
    };
  }

  private updateSwapState(
    intentId: string,
    purchaseCreatedAtMs: number,
    state: SupervisedSwapState,
    extra?: {
      creditedSauceUnits?: string | null;
      swapConsensusTimestamp?: string | null;
      error?: string | null;
    },
    mode: SupervisedExecutionMode = 'MOCK'
  ): SupervisedSwapRecord {
    const swapKey = swapRecordKey(intentId, purchaseCreatedAtMs, mode);
    return this.runImmediate(() => {
      this.db
        .prepare(
          `UPDATE supervised_swaps
           SET state = ?,
               credited_sauce_units = COALESCE(?, credited_sauce_units),
               swap_consensus_timestamp = COALESCE(?, swap_consensus_timestamp),
               error = ?
           WHERE swap_key = ?`
        )
        .run(
          state,
          extra?.creditedSauceUnits ?? null,
          extra?.swapConsensusTimestamp ?? null,
          extra?.error ?? null,
          swapKey
        );
      return this.getSwap(intentId, purchaseCreatedAtMs, mode)!;
    });
  }

  private finalizeSwapConfirmation(
    intentId: string,
    purchaseCreatedAtMs: number,
    receipt: {
      recipient: string;
      creditedSauceUnits: string;
      consensusTimestamp: string;
    },
    minOutUnits: string,
    signingCalls: number,
    broadcastCalls: number,
    mode: SupervisedExecutionMode = 'MOCK'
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
      const failed = this.updateSwapState(
        intentId,
        purchaseCreatedAtMs,
        'FAILED',
        {
          creditedSauceUnits: receipt.creditedSauceUnits,
          swapConsensusTimestamp: receipt.consensusTimestamp,
          error: reason,
        },
        mode
      );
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
      const failed = this.updateSwapState(
        intentId,
        purchaseCreatedAtMs,
        'FAILED',
        {
          creditedSauceUnits: receipt.creditedSauceUnits,
          swapConsensusTimestamp: receipt.consensusTimestamp,
          error: reason,
        },
        mode
      );
      return {
        status: 'FAILED',
        reason,
        swap: failed,
        signingCalls,
        broadcastCalls,
      };
    }

    const confirmed = this.updateSwapState(
      intentId,
      purchaseCreatedAtMs,
      'CONFIRMED',
      {
        creditedSauceUnits: receipt.creditedSauceUnits,
        swapConsensusTimestamp: receipt.consensusTimestamp,
        error: null,
      },
      mode
    );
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
    clearance?: { evidenceDigest: string; stateVersion: number };
    purchaseCreatedAtMs?: number;
    mode?: SupervisedExecutionMode;
    estimatedHcsFeeHbar?: string;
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
    const mode = params.mode ?? 'MOCK';
    const purchaseCreatedAtMs = params.purchaseCreatedAtMs ?? 0;
    if (params.estimatedHcsFeeHbar !== undefined) {
      const hcsCeilingWei = parseDecimalToUnits(
        SUPERVISED_HCS_FEE_CEILING_HBAR,
        18
      );
      if (parseDecimalToUnits(params.estimatedHcsFeeHbar, 18) > hcsCeilingWei) {
        return { status: 'BLOCKED', reason: 'HCS_FEE_CEILING_EXCEEDED' };
      }
    }
    const swap = this.getSwap(params.intentId, purchaseCreatedAtMs, mode);
    if (
      !swap ||
      swap.mode !== mode ||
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

    const holdEvent = this.getAuditEvent(
      auditEventKey(params.intentId, 'HOLD', purchaseCreatedAtMs, mode)
    );
    if (
      !holdEvent ||
      holdEvent.mode !== mode ||
      holdEvent.state !== 'CONFIRMED' ||
      !holdEvent.consensusTimestamp ||
      holdEvent.evidenceDigest !== params.evidenceDigest
    ) {
      return {
        status: 'BLOCKED',
        reason: 'HOLD_AUDIT_MISSING_OR_DIGEST_MISMATCH',
      };
    }

    const eventKey = auditEventKey(
      params.intentId,
      'SETTLED',
      purchaseCreatedAtMs,
      mode
    );
    const existing = this.getAuditEvent(eventKey);
    if (existing?.state === 'CONFIRMED') {
      return {
        status: 'CONFIRMED',
        uiStatus: 'Confirmed & audited',
        event: existing,
        timelineLinked: true,
      };
    }

    if (mode === 'LIVE') {
      if (existing) return this.recoverAuditOnly(params);
      if (!params.clearance) return { status: 'BLOCKED', reason: 'CLEARANCE_EVIDENCE_REQUIRED' };
      const holdNs = parseConsensusTimestampNs(holdEvent.consensusTimestamp);
      const swapNs = parseConsensusTimestampNs(swap.swapConsensusTimestamp);
      if (holdNs === null || swapNs === null || holdNs >= swapNs) {
        return { status: 'BLOCKED', reason: 'INVALID_HOLD_SWAP_TIMESTAMP_ORDER' };
      }
    }

    const payload = buildSettledAuditPayload({
      intentId: params.intentId,
      txHash: swap.txHash,
      creditedSauceUnits: swap.creditedSauceUnits,
      swapConsensusTimestamp: swap.swapConsensusTimestamp,
      evidenceDigest: params.evidenceDigest,
      holdSequenceNumber: holdEvent.sequenceNumber,
      liveReferences: mode === 'LIVE' && params.clearance ? {
        purchaseCreatedAtMs,
        holdPayloadSha256: holdEvent.payloadSha256,
        clearanceEvidenceDigest: params.clearance.evidenceDigest,
        clearanceStateVersion: params.clearance.stateVersion,
        minOutUnits: params.minOutUnits,
      } : undefined,
    });
    const payloadJson = JSON.stringify(payload);
    const payloadSha256 = sha256Hex(payloadJson);

    const txId = await params.hcsSubmitter.prepareTxId({
      intentId: params.intentId,
      phase: 'SETTLED',
      payloadSha256,
    });

    const recorded = this.runImmediate(() => this.db
      .prepare(
        `INSERT INTO supervised_audit_events (
          event_key, intent_id, mode, purchase_created_at_ms, phase, state, tx_id, sequence_number, consensus_timestamp,
          payload_json, payload_sha256, evidence_digest
        ) VALUES (?, ?, ?, ?, 'SETTLED', 'SUBMIT_ATTEMPTED', ?, NULL, NULL, ?, ?, ?)
        ${mode === 'LIVE' ? 'ON CONFLICT(event_key) DO NOTHING' :
          "ON CONFLICT(event_key) DO UPDATE SET state = 'SUBMIT_ATTEMPTED', tx_id = excluded.tx_id"}`
      )
      .run(eventKey, params.intentId, mode, purchaseCreatedAtMs, txId, payloadJson, payloadSha256, params.evidenceDigest)
      .changes === 1);
    if (!recorded) return this.recoverAuditOnly(params);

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
    purchaseCreatedAtMs?: number;
    mode?: SupervisedExecutionMode;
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
    const mode = params.mode ?? 'MOCK';
    const purchaseCreatedAtMs = params.purchaseCreatedAtMs ?? 0;
    const eventKey = auditEventKey(
      params.intentId,
      'SETTLED',
      purchaseCreatedAtMs,
      mode
    );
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

    const swap = this.getSwap(params.intentId, purchaseCreatedAtMs, mode);
    const holdEvent = this.getAuditEvent(
      auditEventKey(params.intentId, 'HOLD', purchaseCreatedAtMs, mode)
    );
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
