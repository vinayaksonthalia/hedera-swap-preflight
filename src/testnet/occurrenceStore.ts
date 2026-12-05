import { DatabaseSync } from 'node:sqlite';

export type SubmissionState =
  | 'CLAIMED'
  | 'SIGNED_NOT_SENT'
  | 'BROADCAST_ATTEMPTED'
  | 'BROADCAST_PENDING'
  | 'CONFIRMED'
  | 'FAILED';

export interface OccurrenceRecord {
  occurrenceKey: string;
  mandateId: string;
  dueWindow: string;
  policyRevision: string;
  evidenceRevision: string;
  expiryMs: number;
  state: SubmissionState;
  amountWeibars: string;
  minOutUnits: string;
  txHash: string | null;
  nonce: number | null;
  failureReason: string | null;
  sauceDeltaUnits: string | null;
  beforeSauceUnits: string | null;
  beforeHbarTinybars: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface MandateBudgetRecord {
  mandateId: string;
  maxBudgetWeibars: string;
  reservedWeibars: string;
  spentWeibars: string;
  updatedAtMs: number;
}

export interface ClaimOccurrenceInput {
  occurrenceKey: string;
  mandateId: string;
  dueWindow: string;
  policyRevision: string;
  evidenceRevision: string;
  expiryMs: number;
  amountWeibars: string;
  minOutUnits: string;
  beforeSauceUnits?: string;
  beforeHbarTinybars?: string;
  nowMs?: number;
}

export type ClaimFailureReason =
  | 'ALREADY_CLAIMED'
  | 'DUPLICATE_DUE_WINDOW'
  | 'EXPIRED'
  | 'MANDATE_NOT_FOUND'
  | 'INSUFFICIENT_BUDGET';

export type ClaimOccurrenceResult =
  | { claimed: true; occurrence: OccurrenceRecord }
  | {
      claimed: false;
      reason: ClaimFailureReason;
      existing?: OccurrenceRecord;
    };

interface RawOccurrenceRow {
  occurrence_key: string;
  mandate_id: string;
  due_window: string;
  policy_revision: string;
  evidence_revision: string;
  expiry_ms: number;
  state: SubmissionState;
  amount_weibars: string;
  min_out_units: string;
  tx_hash: string | null;
  nonce: number | null;
  failure_reason: string | null;
  sauce_delta_units: string | null;
  before_sauce_units: string | null;
  before_hbar_tinybars: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface RawMandateRow {
  mandate_id: string;
  max_budget_weibars: string;
  reserved_weibars: string;
  spent_weibars: string;
  updated_at_ms: number;
}

function mapOccurrenceRow(row: RawOccurrenceRow): OccurrenceRecord {
  return {
    occurrenceKey: row.occurrence_key,
    mandateId: row.mandate_id,
    dueWindow: row.due_window,
    policyRevision: row.policy_revision,
    evidenceRevision: row.evidence_revision,
    expiryMs: row.expiry_ms,
    state: row.state,
    amountWeibars: row.amount_weibars,
    minOutUnits: row.min_out_units,
    txHash: row.tx_hash,
    nonce: row.nonce,
    failureReason: row.failure_reason,
    sauceDeltaUnits: row.sauce_delta_units,
    beforeSauceUnits: row.before_sauce_units,
    beforeHbarTinybars: row.before_hbar_tinybars,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function mapMandateRow(row: RawMandateRow): MandateBudgetRecord {
  return {
    mandateId: row.mandate_id,
    maxBudgetWeibars: row.max_budget_weibars,
    reservedWeibars: row.reserved_weibars,
    spentWeibars: row.spent_weibars,
    updatedAtMs: row.updated_at_ms,
  };
}

function assertPositiveBigIntString(value: string, label: string): bigint {
  let parsed: bigint;
  try {
    parsed = BigInt(value);
  } catch {
    throw new Error(`${label} must be a valid integer string, got: ${value}`);
  }
  if (parsed <= 0n) {
    throw new Error(`${label} must be positive, got: ${value}`);
  }
  return parsed;
}

function assertNonNegativeBigIntString(value: string, label: string): bigint {
  let parsed: bigint;
  try {
    parsed = BigInt(value);
  } catch {
    throw new Error(`${label} must be a valid integer string, got: ${value}`);
  }
  if (parsed < 0n) {
    throw new Error(`${label} must be non-negative, got: ${value}`);
  }
  return parsed;
}

function assertValidTxHash(txHash: string): void {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new Error(`Invalid txHash format: ${txHash}`);
  }
}

export class OccurrenceStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mandates (
        mandate_id TEXT PRIMARY KEY,
        max_budget_weibars TEXT NOT NULL,
        reserved_weibars TEXT NOT NULL DEFAULT '0',
        spent_weibars TEXT NOT NULL DEFAULT '0',
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS occurrences (
        occurrence_key TEXT PRIMARY KEY,
        mandate_id TEXT NOT NULL,
        due_window TEXT NOT NULL,
        policy_revision TEXT NOT NULL,
        evidence_revision TEXT NOT NULL,
        expiry_ms INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN (
          'CLAIMED',
          'SIGNED_NOT_SENT',
          'BROADCAST_ATTEMPTED',
          'BROADCAST_PENDING',
          'CONFIRMED',
          'FAILED'
        )),
        amount_weibars TEXT NOT NULL,
        min_out_units TEXT NOT NULL,
        tx_hash TEXT,
        nonce INTEGER,
        failure_reason TEXT,
        sauce_delta_units TEXT,
        before_sauce_units TEXT,
        before_hbar_tinybars TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        FOREIGN KEY (mandate_id) REFERENCES mandates(mandate_id),
        UNIQUE (mandate_id, due_window)
      );

      CREATE INDEX IF NOT EXISTS idx_occurrences_state
        ON occurrences(state);
    `);

    // Migrate existing DBs that predate before_sauce_units / before_hbar_tinybars.
    const cols = this.db
      .prepare('PRAGMA table_info(occurrences)')
      .all() as unknown as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('before_sauce_units')) {
      this.db.exec('ALTER TABLE occurrences ADD COLUMN before_sauce_units TEXT;');
    }
    if (!colNames.has('before_hbar_tinybars')) {
      this.db.exec('ALTER TABLE occurrences ADD COLUMN before_hbar_tinybars TEXT;');
    }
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

  upsertMandate(
    mandateId: string,
    maxBudgetWeibars: string,
    nowMs: number = Date.now()
  ): MandateBudgetRecord {
    assertNonNegativeBigIntString(maxBudgetWeibars, 'maxBudgetWeibars');

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM mandates WHERE mandate_id = ?')
        .get(mandateId) as RawMandateRow | undefined;

      if (existing) {
        this.db
          .prepare(
            'UPDATE mandates SET max_budget_weibars = ?, updated_at_ms = ? WHERE mandate_id = ?'
          )
          .run(maxBudgetWeibars, nowMs, mandateId);
      } else {
        this.db
          .prepare(
            `INSERT INTO mandates (
              mandate_id, max_budget_weibars, reserved_weibars, spent_weibars, updated_at_ms
            ) VALUES (?, ?, '0', '0', ?)`
          )
          .run(mandateId, maxBudgetWeibars, nowMs);
      }

      const row = this.db
        .prepare('SELECT * FROM mandates WHERE mandate_id = ?')
        .get(mandateId) as unknown as RawMandateRow;
      return mapMandateRow(row);
    });
  }

  getMandate(mandateId: string): MandateBudgetRecord | null {
    const row = this.db
      .prepare('SELECT * FROM mandates WHERE mandate_id = ?')
      .get(mandateId) as RawMandateRow | undefined;
    return row ? mapMandateRow(row) : null;
  }

  getOccurrence(occurrenceKey: string): OccurrenceRecord | null {
    const row = this.db
      .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
      .get(occurrenceKey) as RawOccurrenceRow | undefined;
    return row ? mapOccurrenceRow(row) : null;
  }

  listUnresolved(): OccurrenceRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM occurrences
         WHERE state IN ('CLAIMED', 'SIGNED_NOT_SENT', 'BROADCAST_ATTEMPTED', 'BROADCAST_PENDING')
         ORDER BY created_at_ms ASC`
      )
      .all() as unknown as RawOccurrenceRow[];
    return rows.map(mapOccurrenceRow);
  }

  claimOccurrence(input: ClaimOccurrenceInput): ClaimOccurrenceResult {
    const nowMs = input.nowMs ?? Date.now();
    const amountWeibars = assertPositiveBigIntString(
      input.amountWeibars,
      'amountWeibars'
    );
    assertPositiveBigIntString(input.minOutUnits, 'minOutUnits');

    return this.withImmediateTx(() => {
      const existingByKey = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(input.occurrenceKey) as RawOccurrenceRow | undefined;
      if (existingByKey) {
        return {
          claimed: false,
          reason: 'ALREADY_CLAIMED',
          existing: mapOccurrenceRow(existingByKey),
        };
      }

      const existingByWindow = this.db
        .prepare(
          'SELECT * FROM occurrences WHERE mandate_id = ? AND due_window = ?'
        )
        .get(input.mandateId, input.dueWindow) as RawOccurrenceRow | undefined;
      if (existingByWindow) {
        return {
          claimed: false,
          reason: 'DUPLICATE_DUE_WINDOW',
          existing: mapOccurrenceRow(existingByWindow),
        };
      }

      if (nowMs >= input.expiryMs) {
        return { claimed: false, reason: 'EXPIRED' };
      }

      const mandate = this.db
        .prepare('SELECT * FROM mandates WHERE mandate_id = ?')
        .get(input.mandateId) as RawMandateRow | undefined;
      if (!mandate) {
        return { claimed: false, reason: 'MANDATE_NOT_FOUND' };
      }

      const maxBudget = BigInt(mandate.max_budget_weibars);
      const reserved = BigInt(mandate.reserved_weibars);
      const spent = BigInt(mandate.spent_weibars);

      if (reserved + spent + amountWeibars > maxBudget) {
        return { claimed: false, reason: 'INSUFFICIENT_BUDGET' };
      }

      const nextReserved = (reserved + amountWeibars).toString();
      this.db
        .prepare(
          'UPDATE mandates SET reserved_weibars = ?, updated_at_ms = ? WHERE mandate_id = ?'
        )
        .run(nextReserved, nowMs, input.mandateId);

      this.db
        .prepare(
          `INSERT INTO occurrences (
            occurrence_key, mandate_id, due_window, policy_revision, evidence_revision,
            expiry_ms, state, amount_weibars, min_out_units, tx_hash, nonce,
            failure_reason, sauce_delta_units, before_sauce_units, before_hbar_tinybars,
            created_at_ms, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, 'CLAIMED', ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`
        )
        .run(
          input.occurrenceKey,
          input.mandateId,
          input.dueWindow,
          input.policyRevision,
          input.evidenceRevision,
          input.expiryMs,
          input.amountWeibars,
          input.minOutUnits,
          input.beforeSauceUnits ?? null,
          input.beforeHbarTinybars ?? null,
          nowMs,
          nowMs
        );

      const inserted = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(input.occurrenceKey) as unknown as RawOccurrenceRow;

      return {
        claimed: true,
        occurrence: mapOccurrenceRow(inserted),
      };
    });
  }

  setBeforeBalanceSnapshot(
    occurrenceKey: string,
    snapshot: { sauceUnits: string; hbarTinybars: string; nowMs?: number }
  ): OccurrenceRecord {
    const nowMs = snapshot.nowMs ?? Date.now();
    assertNonNegativeBigIntString(snapshot.sauceUnits, 'sauceUnits');
    assertNonNegativeBigIntString(snapshot.hbarTinybars, 'hbarTinybars');

    return this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(occurrenceKey) as unknown as RawOccurrenceRow | undefined;
      if (!row) {
        throw new Error(`Occurrence not found: ${occurrenceKey}`);
      }
      if (row.state === 'CONFIRMED' || row.state === 'FAILED') {
        throw new Error(
          `Cannot set before-balance snapshot for terminal occurrence ${occurrenceKey} (${row.state})`
        );
      }

      this.db
        .prepare(
          `UPDATE occurrences
           SET before_sauce_units = ?, before_hbar_tinybars = ?, updated_at_ms = ?
           WHERE occurrence_key = ?`
        )
        .run(snapshot.sauceUnits, snapshot.hbarTinybars, nowMs, occurrenceKey);

      const updated = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(occurrenceKey) as unknown as RawOccurrenceRow;
      return mapOccurrenceRow(updated);
    });
  }

  markSignedNotSent(params: {
    occurrenceKey: string;
    txHash: string;
    nonce: number;
    nowMs?: number;
  }): OccurrenceRecord {
    const nowMs = params.nowMs ?? Date.now();
    assertValidTxHash(params.txHash);
    if (!Number.isInteger(params.nonce) || params.nonce < 0) {
      throw new Error(`Invalid nonce: ${params.nonce}`);
    }

    return this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as RawOccurrenceRow | undefined;
      if (!row) {
        throw new Error(`Occurrence not found: ${params.occurrenceKey}`);
      }
      if (row.state !== 'CLAIMED') {
        throw new Error(
          `Cannot transition ${params.occurrenceKey} to SIGNED_NOT_SENT from state ${row.state}`
        );
      }

      this.db
        .prepare(
          `UPDATE occurrences
           SET state = 'SIGNED_NOT_SENT', tx_hash = ?, nonce = ?, updated_at_ms = ?
           WHERE occurrence_key = ?`
        )
        .run(params.txHash, params.nonce, nowMs, params.occurrenceKey);

      const updated = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as unknown as RawOccurrenceRow;
      return mapOccurrenceRow(updated);
    });
  }

  markBroadcastAttempted(params: {
    occurrenceKey: string;
    txHash: string;
    nonce: number;
    nowMs?: number;
  }): OccurrenceRecord {
    const nowMs = params.nowMs ?? Date.now();
    assertValidTxHash(params.txHash);
    if (!Number.isInteger(params.nonce) || params.nonce < 0) {
      throw new Error(`Invalid nonce: ${params.nonce}`);
    }

    return this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as unknown as RawOccurrenceRow | undefined;
      if (!row) {
        throw new Error(`Occurrence not found: ${params.occurrenceKey}`);
      }
      if (row.state !== 'CLAIMED' && row.state !== 'SIGNED_NOT_SENT') {
        throw new Error(
          `Cannot transition ${params.occurrenceKey} to BROADCAST_ATTEMPTED from state ${row.state}`
        );
      }

      this.db
        .prepare(
          `UPDATE occurrences
           SET state = 'BROADCAST_ATTEMPTED', tx_hash = ?, nonce = ?, updated_at_ms = ?
           WHERE occurrence_key = ?`
        )
        .run(params.txHash, params.nonce, nowMs, params.occurrenceKey);

      const updated = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as unknown as RawOccurrenceRow;
      return mapOccurrenceRow(updated);
    });
  }

  markBroadcastPending(params: {
    occurrenceKey: string;
    nowMs?: number;
  }): OccurrenceRecord {
    const nowMs = params.nowMs ?? Date.now();

    return this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as unknown as RawOccurrenceRow | undefined;
      if (!row) {
        throw new Error(`Occurrence not found: ${params.occurrenceKey}`);
      }
      if (
        row.state !== 'SIGNED_NOT_SENT' &&
        row.state !== 'BROADCAST_ATTEMPTED' &&
        row.state !== 'BROADCAST_PENDING'
      ) {
        throw new Error(
          `Cannot transition ${params.occurrenceKey} to BROADCAST_PENDING from state ${row.state}`
        );
      }
      if (!row.tx_hash || row.nonce === null) {
        throw new Error(
          `Cannot mark ${params.occurrenceKey} BROADCAST_PENDING without persisted txHash and nonce`
        );
      }

      this.db
        .prepare(
          `UPDATE occurrences
           SET state = 'BROADCAST_PENDING', updated_at_ms = ?
           WHERE occurrence_key = ?`
        )
        .run(nowMs, params.occurrenceKey);

      const updated = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as unknown as RawOccurrenceRow;
      return mapOccurrenceRow(updated);
    });
  }

  markConfirmed(params: {
    occurrenceKey: string;
    txHash: string;
    sauceDeltaUnits: string;
    nowMs?: number;
  }): OccurrenceRecord {
    const nowMs = params.nowMs ?? Date.now();
    assertValidTxHash(params.txHash);
    const delta = assertNonNegativeBigIntString(
      params.sauceDeltaUnits,
      'sauceDeltaUnits'
    );

    return this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as RawOccurrenceRow | undefined;
      if (!row) {
        throw new Error(`Occurrence not found: ${params.occurrenceKey}`);
      }
      if (row.state === 'CONFIRMED') {
        if (row.tx_hash !== params.txHash) {
          throw new Error(
            `Occurrence ${params.occurrenceKey} already confirmed with different txHash ${row.tx_hash}`
          );
        }
        return mapOccurrenceRow(row);
      }
      if (
        row.state !== 'SIGNED_NOT_SENT' &&
        row.state !== 'BROADCAST_ATTEMPTED' &&
        row.state !== 'BROADCAST_PENDING'
      ) {
        throw new Error(
          `Cannot confirm ${params.occurrenceKey} from state ${row.state}`
        );
      }
      if (row.tx_hash !== params.txHash) {
        throw new Error(
          `txHash mismatch for ${params.occurrenceKey}: expected ${row.tx_hash}, got ${params.txHash}`
        );
      }
      if (delta < BigInt(row.min_out_units)) {
        throw new Error(
          `SAUCE delta ${delta.toString()} is below minOutUnits ${row.min_out_units}`
        );
      }

      const mandate = this.db
        .prepare('SELECT * FROM mandates WHERE mandate_id = ?')
        .get(row.mandate_id) as unknown as RawMandateRow;
      const amount = BigInt(row.amount_weibars);
      const nextReserved = BigInt(mandate.reserved_weibars) - amount;
      const nextSpent = BigInt(mandate.spent_weibars) + amount;
      if (nextReserved < 0n) {
        throw new Error(
          `Corrupt mandate reservation for ${row.mandate_id}: negative reserved balance`
        );
      }

      this.db
        .prepare(
          `UPDATE mandates
           SET reserved_weibars = ?, spent_weibars = ?, updated_at_ms = ?
           WHERE mandate_id = ?`
        )
        .run(
          nextReserved.toString(),
          nextSpent.toString(),
          nowMs,
          row.mandate_id
        );

      this.db
        .prepare(
          `UPDATE occurrences
           SET state = 'CONFIRMED', sauce_delta_units = ?, updated_at_ms = ?
           WHERE occurrence_key = ?`
        )
        .run(params.sauceDeltaUnits, nowMs, params.occurrenceKey);

      const updated = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as unknown as RawOccurrenceRow;
      return mapOccurrenceRow(updated);
    });
  }

  markFailed(params: {
    occurrenceKey: string;
    reason: string;
    nowMs?: number;
  }): OccurrenceRecord {
    const nowMs = params.nowMs ?? Date.now();
    if (!params.reason.trim()) {
      throw new Error('Failure reason must be non-empty');
    }

    return this.withImmediateTx(() => {
      const row = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as RawOccurrenceRow | undefined;
      if (!row) {
        throw new Error(`Occurrence not found: ${params.occurrenceKey}`);
      }
      if (row.state === 'CONFIRMED') {
        throw new Error(
          `Cannot mark confirmed occurrence ${params.occurrenceKey} as FAILED`
        );
      }
      if (row.state === 'FAILED') {
        return mapOccurrenceRow(row);
      }

      const mandate = this.db
        .prepare('SELECT * FROM mandates WHERE mandate_id = ?')
        .get(row.mandate_id) as unknown as RawMandateRow;
      const amount = BigInt(row.amount_weibars);
      const nextReserved = BigInt(mandate.reserved_weibars) - amount;
      if (nextReserved < 0n) {
        throw new Error(
          `Corrupt mandate reservation for ${row.mandate_id}: negative reserved balance`
        );
      }

      this.db
        .prepare(
          `UPDATE mandates
           SET reserved_weibars = ?, updated_at_ms = ?
           WHERE mandate_id = ?`
        )
        .run(nextReserved.toString(), nowMs, row.mandate_id);

      this.db
        .prepare(
          `UPDATE occurrences
           SET state = 'FAILED', failure_reason = ?, updated_at_ms = ?
           WHERE occurrence_key = ?`
        )
        .run(params.reason, nowMs, params.occurrenceKey);

      const updated = this.db
        .prepare('SELECT * FROM occurrences WHERE occurrence_key = ?')
        .get(params.occurrenceKey) as unknown as RawOccurrenceRow;
      return mapOccurrenceRow(updated);
    });
  }

  close(): void {
    this.db.close();
  }
}
