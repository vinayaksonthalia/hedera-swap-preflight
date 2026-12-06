import { DatabaseSync } from 'node:sqlite';
import {
  HEDERA_TESTNET_CHAIN_ID,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../preflight/constants.js';
import { evaluateAdvisoryState } from '../preflight/evaluator.js';
import type { AdvisoryNotice, RouteIdentity } from '../preflight/types.js';
import { convertHbarAmount, parseDecimalToUnits } from '../preflight/units.js';
import { validatePinnedRoute } from '../preflight/validation.js';
import type { SwapSigner, SwapSubmitter } from './runner.js';

export const DEFAULT_INTENT_DB_PATH = '.intent-lifecycle.sqlite';

export type IntentState = 'CREATED' | 'HELD' | 'CONFIRMED' | 'EXPIRED';

export type IntentExecutionMode = 'MOCK' | 'LIVE';

export type IntentExecutionState =
  | 'IDLE'
  | 'CLAIMED'
  | 'SIGNED_NOT_SENT'
  | 'BROADCAST_ATTEMPTED'
  | 'BROADCAST_PENDING'
  | 'CONFIRMED'
  | 'FAILED';

export interface ClearanceEvidence {
  clearedIncidentIds: string[];
  noticeIds: string[];
  revisions: Record<string, number>;
  clearedAtMs: number;
}

export type OperatorClearanceLabel =
  | 'OPERATOR_REVIEWED'
  | 'OPERATOR_REVIEWED_ADAPTED_REPLAY'
  | 'HISTORICAL_MAINNET_V2_CONTEXT';

export interface OperatorClearanceRecord {
  label: OperatorClearanceLabel;
  operator: string;
  source: string;
  text: string;
  incidentId: string;
  revision: number;
  recordedAtIso: string;
  expiresAtMs: number;
}

export interface IntentRecord {
  intentId: string;
  route: RouteIdentity;
  amountHbar: string;
  recipient: string;
  feeLimitHbar: string;
  expiryMs: number;
  state: IntentState;
  executionState: IntentExecutionState;
  executionMode: IntentExecutionMode | null;
  executionMinOutUnits: string | null;
  executionBeforeSauceUnits: string | null;
  activeIncidentId: string | null;
  lastRevision: number | null;
  incidentRevisions: Record<string, number>;
  advisoryCleared: boolean;
  clearanceEvidence: ClearanceEvidence | null;
  clearanceExpiresAtMs: number | null;
  operatorClearance: OperatorClearanceRecord | null;
  policyReasons: string[];
  txHash: string | null;
  nonce: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface IntentTimelineEntry {
  id: number;
  intentId: string;
  stepLabel: string;
  provenanceLabel: string;
  settlementMode: string;
  state: IntentState;
  reasons: string[];
  signingCalls: number;
  broadcastCalls: number;
  atMs: number;
}

interface RawIntentRow {
  intent_id: string;
  route_json: string;
  amount_hbar: string;
  recipient: string;
  fee_limit_hbar: string;
  expiry_ms: number;
  state: IntentState;
  execution_state: IntentExecutionState;
  execution_mode: IntentExecutionMode | null;
  execution_min_out_units: string | null;
  execution_before_sauce_units: string | null;
  active_incident_id: string | null;
  last_revision: number | null;
  incident_revisions_json: string;
  advisory_cleared: number;
  clearance_evidence_json: string | null;
  clearance_expires_at_ms: number | null;
  operator_clearance_json: string | null;
  policy_reasons_json: string;
  tx_hash: string | null;
  nonce: number | null;
  created_at_ms: number;
  updated_at_ms: number;
}

interface RawTimelineRow {
  id: number;
  intent_id: string;
  step_label: string;
  provenance_label: string;
  settlement_mode: string;
  state: IntentState;
  reasons_json: string;
  signing_calls: number;
  broadcast_calls: number;
  at_ms: number;
}

function mapIntentRow(row: RawIntentRow): IntentRecord {
  return {
    intentId: row.intent_id,
    route: JSON.parse(row.route_json) as RouteIdentity,
    amountHbar: row.amount_hbar,
    recipient: row.recipient,
    feeLimitHbar: row.fee_limit_hbar,
    expiryMs: row.expiry_ms,
    state: row.state,
    executionState: row.execution_state,
    executionMode: row.execution_mode ?? null,
    executionMinOutUnits: row.execution_min_out_units ?? null,
    executionBeforeSauceUnits: row.execution_before_sauce_units ?? null,
    activeIncidentId: row.active_incident_id,
    lastRevision: row.last_revision,
    incidentRevisions: JSON.parse(
      row.incident_revisions_json || '{}'
    ) as Record<string, number>,
    advisoryCleared: row.advisory_cleared === 1,
    clearanceEvidence: row.clearance_evidence_json
      ? (JSON.parse(row.clearance_evidence_json) as ClearanceEvidence)
      : null,
    clearanceExpiresAtMs: row.clearance_expires_at_ms ?? null,
    operatorClearance: row.operator_clearance_json
      ? (JSON.parse(row.operator_clearance_json) as OperatorClearanceRecord)
      : null,
    policyReasons: JSON.parse(row.policy_reasons_json) as string[],
    txHash: row.tx_hash,
    nonce: row.nonce,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function mapTimelineRow(row: RawTimelineRow): IntentTimelineEntry {
  return {
    id: row.id,
    intentId: row.intent_id,
    stepLabel: row.step_label,
    provenanceLabel: row.provenance_label,
    settlementMode: row.settlement_mode,
    state: row.state,
    reasons: JSON.parse(row.reasons_json) as string[],
    signingCalls: row.signing_calls,
    broadcastCalls: row.broadcast_calls,
    atMs: row.at_ms,
  };
}

export class IntentStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string = DEFAULT_INTENT_DB_PATH) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS intents (
        intent_id TEXT PRIMARY KEY,
        route_json TEXT NOT NULL,
        amount_hbar TEXT NOT NULL,
        recipient TEXT NOT NULL,
        fee_limit_hbar TEXT NOT NULL,
        expiry_ms INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN (
          'CREATED',
          'HELD',
          'CONFIRMED',
          'EXPIRED'
        )),
        execution_state TEXT NOT NULL DEFAULT 'IDLE' CHECK(execution_state IN (
          'IDLE',
          'CLAIMED',
          'SIGNED_NOT_SENT',
          'BROADCAST_ATTEMPTED',
          'BROADCAST_PENDING',
          'CONFIRMED',
          'FAILED'
        )),
        execution_mode TEXT CHECK(execution_mode IS NULL OR execution_mode IN ('MOCK', 'LIVE')),
        execution_min_out_units TEXT,
        execution_before_sauce_units TEXT,
        active_incident_id TEXT,
        last_revision INTEGER,
        incident_revisions_json TEXT NOT NULL DEFAULT '{}',
        advisory_cleared INTEGER NOT NULL DEFAULT 0,
        clearance_evidence_json TEXT,
        clearance_expires_at_ms INTEGER,
        operator_clearance_json TEXT,
        policy_reasons_json TEXT NOT NULL,
        tx_hash TEXT,
        nonce INTEGER,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS intent_timeline (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        intent_id TEXT NOT NULL,
        step_label TEXT NOT NULL,
        provenance_label TEXT NOT NULL,
        settlement_mode TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN (
          'CREATED',
          'HELD',
          'CONFIRMED',
          'EXPIRED'
        )),
        reasons_json TEXT NOT NULL,
        signing_calls INTEGER NOT NULL,
        broadcast_calls INTEGER NOT NULL,
        at_ms INTEGER NOT NULL,
        FOREIGN KEY (intent_id) REFERENCES intents(intent_id)
      );
    `);

    const cols = this.db
      .prepare('PRAGMA table_info(intents)')
      .all() as unknown as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('execution_state')) {
      this.db.exec(
        "ALTER TABLE intents ADD COLUMN execution_state TEXT NOT NULL DEFAULT 'IDLE';"
      );
    }
    if (!colNames.has('incident_revisions_json')) {
      this.db.exec(
        "ALTER TABLE intents ADD COLUMN incident_revisions_json TEXT NOT NULL DEFAULT '{}';"
      );
    }
    if (!colNames.has('advisory_cleared')) {
      this.db.exec(
        'ALTER TABLE intents ADD COLUMN advisory_cleared INTEGER NOT NULL DEFAULT 0;'
      );
    }
    if (!colNames.has('clearance_evidence_json')) {
      this.db.exec(
        'ALTER TABLE intents ADD COLUMN clearance_evidence_json TEXT;'
      );
    }
    if (!colNames.has('clearance_expires_at_ms')) {
      this.db.exec(
        'ALTER TABLE intents ADD COLUMN clearance_expires_at_ms INTEGER;'
      );
    }
    if (!colNames.has('operator_clearance_json')) {
      this.db.exec(
        'ALTER TABLE intents ADD COLUMN operator_clearance_json TEXT;'
      );
    }
    if (!colNames.has('execution_mode')) {
      this.db.exec('ALTER TABLE intents ADD COLUMN execution_mode TEXT;');
    }
    if (!colNames.has('execution_min_out_units')) {
      this.db.exec(
        'ALTER TABLE intents ADD COLUMN execution_min_out_units TEXT;'
      );
    }
    if (!colNames.has('execution_before_sauce_units')) {
      this.db.exec(
        'ALTER TABLE intents ADD COLUMN execution_before_sauce_units TEXT;'
      );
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

  createIntent(params: {
    intentId: string;
    route: RouteIdentity;
    amountHbar: string;
    recipient: string;
    feeLimitHbar: string;
    expiryMs: number;
    provenanceLabel?: string;
    settlementMode?: string;
    nowMs?: number;
  }): IntentRecord {
    const nowMs = params.nowMs ?? Date.now();
    const provenanceLabel = params.provenanceLabel ?? 'DEMO_ADAPTED_REPLAY';
    const settlementMode = params.settlementMode ?? 'MOCK_SETTLEMENT';

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(params.intentId) as unknown as RawIntentRow | undefined;
      if (existing) {
        return mapIntentRow(existing);
      }

      this.db
        .prepare(
          `INSERT INTO intents (
            intent_id, route_json, amount_hbar, recipient, fee_limit_hbar, expiry_ms,
            state, execution_state, active_incident_id, last_revision,
            incident_revisions_json, advisory_cleared,
            clearance_evidence_json, clearance_expires_at_ms,
            operator_clearance_json, policy_reasons_json,
            tx_hash, nonce, created_at_ms, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, 'CREATED', 'IDLE', NULL, NULL, '{}', 0, NULL, NULL, NULL, '[]', NULL, NULL, ?, ?)`
        )
        .run(
          params.intentId,
          JSON.stringify(params.route),
          params.amountHbar,
          params.recipient,
          params.feeLimitHbar,
          params.expiryMs,
          nowMs,
          nowMs
        );

      this.db
        .prepare(
          `INSERT INTO intent_timeline (
            intent_id, step_label, provenance_label, settlement_mode, state,
            reasons_json, signing_calls, broadcast_calls, at_ms
          ) VALUES (?, 'INTENT_CREATED', ?, ?, 'CREATED', '[]', 0, 0, ?)`
        )
        .run(params.intentId, provenanceLabel, settlementMode, nowMs);

      const inserted = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(params.intentId) as unknown as RawIntentRow;
      return mapIntentRow(inserted);
    });
  }

  getIntent(intentId: string): IntentRecord | null {
    const row = this.db
      .prepare('SELECT * FROM intents WHERE intent_id = ?')
      .get(intentId) as unknown as RawIntentRow | undefined;
    return row ? mapIntentRow(row) : null;
  }

  getTimeline(intentId: string): IntentTimelineEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM intent_timeline WHERE intent_id = ? ORDER BY id ASC')
      .all(intentId) as unknown as RawTimelineRow[];
    return rows.map(mapTimelineRow);
  }

  transitionAndAppendTimeline(params: {
    intentId: string;
    state: IntentState;
    executionState?: IntentExecutionState;
    activeIncidentId: string | null;
    lastRevision: number | null;
    incidentRevisions?: Record<string, number>;
    advisoryCleared?: boolean;
    clearanceEvidence?: ClearanceEvidence | null;
    clearanceExpiresAtMs?: number | null;
    reasons: string[];
    txHash?: string | null;
    nonce?: number | null;
    stepLabel: string;
    provenanceLabel: string;
    settlementMode: string;
    signingCalls: number;
    broadcastCalls: number;
    nowMs: number;
  }): IntentRecord {
    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(params.intentId) as unknown as RawIntentRow | undefined;
      if (!existing) {
        throw new Error(`Intent not found: ${params.intentId}`);
      }

      const nextTxHash =
        params.txHash !== undefined ? params.txHash : existing.tx_hash;
      const nextNonce =
        params.nonce !== undefined ? params.nonce : existing.nonce;
      const nextExecState =
        params.executionState !== undefined
          ? params.executionState
          : existing.execution_state;
      const nextIncidentRevisions =
        params.incidentRevisions !== undefined
          ? JSON.stringify(params.incidentRevisions)
          : existing.incident_revisions_json;
      const nextAdvisoryCleared =
        params.advisoryCleared !== undefined
          ? params.advisoryCleared
            ? 1
            : 0
          : existing.advisory_cleared;
      const nextClearanceEvidence =
        params.clearanceEvidence !== undefined
          ? params.clearanceEvidence
            ? JSON.stringify(params.clearanceEvidence)
            : null
          : existing.clearance_evidence_json;
      const nextClearanceExpiresAtMs =
        params.clearanceExpiresAtMs !== undefined
          ? params.clearanceExpiresAtMs
          : existing.clearance_expires_at_ms;

      this.db
        .prepare(
          `UPDATE intents
           SET state = ?, execution_state = ?, active_incident_id = ?, last_revision = ?,
               incident_revisions_json = ?, advisory_cleared = ?,
               clearance_evidence_json = ?, clearance_expires_at_ms = ?,
               policy_reasons_json = ?, tx_hash = ?, nonce = ?, updated_at_ms = ?
           WHERE intent_id = ?`
        )
        .run(
          params.state,
          nextExecState,
          params.activeIncidentId,
          params.lastRevision,
          nextIncidentRevisions,
          nextAdvisoryCleared,
          nextClearanceEvidence,
          nextClearanceExpiresAtMs,
          JSON.stringify(params.reasons),
          nextTxHash,
          nextNonce,
          params.nowMs,
          params.intentId
        );

      this.db
        .prepare(
          `INSERT INTO intent_timeline (
            intent_id, step_label, provenance_label, settlement_mode, state,
            reasons_json, signing_calls, broadcast_calls, at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          params.intentId,
          params.stepLabel,
          params.provenanceLabel,
          params.settlementMode,
          params.state,
          JSON.stringify(params.reasons),
          params.signingCalls,
          params.broadcastCalls,
          params.nowMs
        );

      const updated = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(params.intentId) as unknown as RawIntentRow;
      return mapIntentRow(updated);
    });
  }

  tryClaimExecution(
    intentId: string,
    options?:
      | number
      | {
          mode?: IntentExecutionMode;
          minOutUnits?: string;
          beforeSauceUnits?: string | null;
          nowMs?: number;
        }
  ): { claimed: true; intent: IntentRecord } | { claimed: false; intent: IntentRecord } {
    const resolved =
      typeof options === 'number'
        ? { nowMs: options }
        : (options ?? {});
    const nowMs = resolved.nowMs ?? Date.now();
    const mode = resolved.mode ?? null;
    const minOutUnits = resolved.minOutUnits ?? null;
    const beforeSauceUnits = resolved.beforeSauceUnits ?? null;

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(intentId) as unknown as RawIntentRow | undefined;
      if (!existing) {
        throw new Error(`Intent not found: ${intentId}`);
      }

      if (
        existing.state === 'CONFIRMED' ||
        existing.state === 'EXPIRED' ||
        existing.execution_state !== 'IDLE'
      ) {
        return { claimed: false, intent: mapIntentRow(existing) };
      }

      this.db
        .prepare(
          `UPDATE intents
           SET execution_state = 'CLAIMED',
               execution_mode = COALESCE(?, execution_mode),
               execution_min_out_units = COALESCE(?, execution_min_out_units),
               execution_before_sauce_units = COALESCE(?, execution_before_sauce_units),
               updated_at_ms = ?
           WHERE intent_id = ?`
        )
        .run(mode, minOutUnits, beforeSauceUnits, nowMs, intentId);

      const updated = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(intentId) as unknown as RawIntentRow;
      return { claimed: true, intent: mapIntentRow(updated) };
    });
  }

  markExecutionSignedNotSent(params: {
    intentId: string;
    txHash: string;
    nonce: number;
    nowMs?: number;
  }): IntentRecord {
    const nowMs = params.nowMs ?? Date.now();
    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(params.intentId) as unknown as RawIntentRow | undefined;
      if (!existing) {
        throw new Error(`Intent not found: ${params.intentId}`);
      }
      if (existing.execution_state !== 'CLAIMED') {
        throw new Error(
          `Cannot mark ${params.intentId} SIGNED_NOT_SENT from execution_state ${existing.execution_state}`
        );
      }
      this.db
        .prepare(
          `UPDATE intents
           SET execution_state = 'SIGNED_NOT_SENT', tx_hash = ?, nonce = ?, updated_at_ms = ?
           WHERE intent_id = ?`
        )
        .run(params.txHash, params.nonce, nowMs, params.intentId);
      const updated = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(params.intentId) as unknown as RawIntentRow;
      return mapIntentRow(updated);
    });
  }

  markExecutionBroadcastAttempted(params: {
    intentId: string;
    nowMs?: number;
  }): IntentRecord {
    const nowMs = params.nowMs ?? Date.now();
    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(params.intentId) as unknown as RawIntentRow | undefined;
      if (!existing) {
        throw new Error(`Intent not found: ${params.intentId}`);
      }
      if (existing.execution_state !== 'SIGNED_NOT_SENT') {
        throw new Error(
          `Cannot mark ${params.intentId} BROADCAST_ATTEMPTED from execution_state ${existing.execution_state}`
        );
      }
      this.db
        .prepare(
          `UPDATE intents
           SET execution_state = 'BROADCAST_ATTEMPTED', updated_at_ms = ?
           WHERE intent_id = ?`
        )
        .run(nowMs, params.intentId);
      const updated = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(params.intentId) as unknown as RawIntentRow;
      return mapIntentRow(updated);
    });
  }

  releaseClaimToIdle(intentId: string, nowMs: number = Date.now()): IntentRecord {
    return this.withImmediateTx(() => {
      this.db
        .prepare(
          `UPDATE intents
           SET execution_state = 'IDLE', updated_at_ms = ?
           WHERE intent_id = ? AND execution_state = 'CLAIMED'`
        )
        .run(nowMs, intentId);
      const updated = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(intentId) as unknown as RawIntentRow;
      return mapIntentRow(updated);
    });
  }

  recordOperatorClearance(
    intentId: string,
    record: OperatorClearanceRecord,
    nowMs: number = Date.now()
  ): IntentRecord {
    const validLabels: readonly OperatorClearanceLabel[] = [
      'OPERATOR_REVIEWED',
      'OPERATOR_REVIEWED_ADAPTED_REPLAY',
      'HISTORICAL_MAINNET_V2_CONTEXT',
    ];
    if (!validLabels.includes(record.label)) {
      throw new Error(
        `Invalid operator clearance label: ${String(record.label)}`
      );
    }
    if (!record.operator.trim()) {
      throw new Error('Operator clearance requires non-empty operator');
    }
    if (!record.source.trim()) {
      throw new Error('Operator clearance requires non-empty source');
    }
    if (!record.text.trim()) {
      throw new Error('Operator clearance requires non-empty text');
    }
    if (!record.incidentId.trim()) {
      throw new Error('Operator clearance requires non-empty incidentId');
    }
    if (!Number.isInteger(record.revision) || record.revision < 1) {
      throw new Error(
        `Operator clearance revision must be a positive integer, got ${record.revision}`
      );
    }
    if (!Number.isFinite(record.expiresAtMs)) {
      throw new Error('Operator clearance requires finite expiresAtMs');
    }

    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(intentId) as unknown as RawIntentRow | undefined;
      if (!existing) {
        throw new Error(`Intent not found: ${intentId}`);
      }

      const normalized: OperatorClearanceRecord = {
        label: record.label,
        operator: record.operator.trim(),
        source: record.source.trim(),
        text: record.text.trim(),
        incidentId: record.incidentId.trim(),
        revision: record.revision,
        recordedAtIso: record.recordedAtIso,
        expiresAtMs: record.expiresAtMs,
      };

      this.db
        .prepare(
          `UPDATE intents
           SET operator_clearance_json = ?, updated_at_ms = ?
           WHERE intent_id = ?`
        )
        .run(JSON.stringify(normalized), nowMs, intentId);

      this.db
        .prepare(
          `INSERT INTO intent_timeline (
            intent_id, step_label, provenance_label, settlement_mode, state,
            reasons_json, signing_calls, broadcast_calls, at_ms
          ) VALUES (?, 'OPERATOR_CLEARANCE_RECORDED', 'OPERATOR_REVIEWED', 'MOCK_SETTLEMENT', ?, ?, 0, 0, ?)`
        )
        .run(
          intentId,
          existing.state,
          JSON.stringify([
            `OPERATOR:${normalized.operator}`,
            `SOURCE:${normalized.source}`,
            `INCIDENT:${normalized.incidentId}@rev${normalized.revision}`,
          ]),
          nowMs
        );

      const updated = this.db
        .prepare('SELECT * FROM intents WHERE intent_id = ?')
        .get(intentId) as unknown as RawIntentRow;
      return mapIntentRow(updated);
    });
  }

  close(): void {
    this.db.close();
  }
}

export interface ProcessAdvisoryUpdateParams {
  notices: readonly AdvisoryNotice[];
  provenanceLabel: string;
  stepLabel?: string;
  quote: {
    expectedOutUnits: string;
    minOutUnits: string;
    quotedAtMs: number;
    estimatedFeeHbar: string;
  };
  modelDecision: {
    recommendation: 'HOLD' | 'EXECUTE';
    reason?: string;
  };
  trustedSources?: readonly string[];
  staleAfterSeconds?: number;
  maxQuoteAgeMs?: number;
  clearanceTtlMs?: number;
  beforeSauceUnits?: string;
  clock?: () => number;
  nowMs?: number;
}

export type IntentStepStatus =
  | 'HELD'
  | 'CONFIRMED'
  | 'EXPIRED_BLOCKED'
  | 'ALREADY_CONFIRMED'
  | 'IN_FLIGHT_BLOCKED'
  | 'BROADCAST_PENDING'
  | 'RECONCILIATION_PENDING'
  | 'LIVE_RECONCILIATION_REQUIRED';

export function isInFlightOrPending(intent: IntentRecord): boolean {
  return (
    intent.executionState === 'CLAIMED' ||
    intent.executionState === 'SIGNED_NOT_SENT' ||
    intent.executionState === 'BROADCAST_ATTEMPTED' ||
    intent.executionState === 'BROADCAST_PENDING'
  );
}

export interface IntentStepResult {
  status: IntentStepStatus;
  intent: IntentRecord;
  signingCalls: number;
  broadcastCalls: number;
  timeline: IntentTimelineEntry[];
}

export const DEFAULT_INTENT_ROUTE: RouteIdentity = {
  environment: 'testnet',
  chainId: HEDERA_TESTNET_CHAIN_ID,
  venue: 'saucerswap',
  version: 'v1',
  operation: 'swap',
  routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
  inputToken: WHBAR_TOKEN.evmAddress,
  outputToken: SAUCE_TOKEN.evmAddress,
  recipient: '0.0.11745810',
};

export class IntentLifecycleRunner {
  private readonly trustedSources: readonly string[];
  private readonly staleAfterSeconds: number;
  private readonly maxQuoteAgeMs: number;
  private readonly clearanceTtlMs: number;
  private readonly mode: IntentExecutionMode;
  private readonly clock?: () => number;

  constructor(
    private readonly store: IntentStore,
    private readonly signer: SwapSigner,
    private readonly submitter: SwapSubmitter,
    options?: {
      trustedSources?: readonly string[];
      staleAfterSeconds?: number;
      maxQuoteAgeMs?: number;
      clearanceTtlMs?: number;
      mode?: IntentExecutionMode;
      clock?: () => number;
    }
  ) {
    this.trustedSources = options?.trustedSources ?? [
      'demo-replay-saucerswap-feed',
    ];
    this.staleAfterSeconds = options?.staleAfterSeconds ?? 3600;
    this.maxQuoteAgeMs = options?.maxQuoteAgeMs ?? 30_000;
    this.clearanceTtlMs = options?.clearanceTtlMs ?? 300_000;
    this.mode = options?.mode ?? 'MOCK';
    this.clock = options?.clock;
  }

  createIntent(params: {
    intentId: string;
    expiryMs: number;
    amountHbar?: string;
    recipient?: string;
    feeLimitHbar?: string;
    route?: RouteIdentity;
    provenanceLabel?: string;
    nowMs?: number;
  }): IntentRecord {
    const recipient = params.recipient ?? '0.0.11745810';
    const route = params.route ?? {
      ...DEFAULT_INTENT_ROUTE,
      recipient,
    };
    return this.store.createIntent({
      intentId: params.intentId,
      route,
      amountHbar: params.amountHbar ?? '0.1',
      recipient,
      feeLimitHbar: params.feeLimitHbar ?? '2.5',
      expiryMs: params.expiryMs,
      provenanceLabel: params.provenanceLabel ?? 'DEMO_ADAPTED_REPLAY',
      settlementMode: 'MOCK_SETTLEMENT',
      nowMs: params.nowMs,
    });
  }

  async processAdvisoryUpdate(
    intentId: string,
    params: ProcessAdvisoryUpdateParams
  ): Promise<IntentStepResult> {
    const injectedClock = params.clock ?? this.clock;
    const nowMs = params.nowMs ?? (injectedClock ?? Date.now)();
    const intent = this.store.getIntent(intentId);
    if (!intent) {
      throw new Error(`Intent not found: ${intentId}`);
    }

    if (
      intent.state === 'CONFIRMED' ||
      intent.executionState === 'CONFIRMED'
    ) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'CONFIRMED',
        executionState: 'CONFIRMED',
        activeIncidentId: null,
        lastRevision: intent.lastRevision,
        reasons: ['ALREADY_CONFIRMED', 'DUPLICATE_REPLAY_IGNORED'],
        stepLabel: params.stepLabel ?? 'DUPLICATE_REPLAY_IGNORED',
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'ALREADY_CONFIRMED',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    if (
      intent.executionState === 'SIGNED_NOT_SENT' ||
      intent.executionState === 'BROADCAST_ATTEMPTED' ||
      intent.executionState === 'BROADCAST_PENDING'
    ) {
      return this.reconcileExistingExecution(intent, params, nowMs);
    }

    if (intent.executionState === 'CLAIMED') {
      return {
        status: 'IN_FLIGHT_BLOCKED',
        intent,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    if (intent.state === 'EXPIRED' || nowMs >= intent.expiryMs) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'EXPIRED',
        activeIncidentId: intent.activeIncidentId,
        lastRevision: intent.lastRevision,
        reasons: ['EXPIRED_BLOCKED'],
        stepLabel: params.stepLabel ?? 'EXPIRED_BLOCKED',
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'EXPIRED_BLOCKED',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    let activeIncidentId: string | null = intent.activeIncidentId;
    let maxRevision: number | null = intent.lastRevision;
    let nextIncidentRevisions: Record<string, number> = {
      ...intent.incidentRevisions,
    };
    let evalReasonCodes: string[] = [];

    let clearanceEvidence: ClearanceEvidence | null = intent.clearanceEvidence;
    let clearanceExpiresAtMs: number | null = intent.clearanceExpiresAtMs;

    if (params.notices.length === 0) {
      // Empty update on an unresolved held intent keeps HELD & activeIncidentId.
      // Empty update on an already-cleared intent (activeIncidentId === null && advisoryCleared)
      // checks clearance TTL first, then proceeds to execution-readiness checks.
      if (
        intent.activeIncidentId !== null ||
        (!intent.advisoryCleared && intent.state === 'HELD')
      ) {
        const updated = this.store.transitionAndAppendTimeline({
          intentId,
          state: 'HELD',
          activeIncidentId: intent.activeIncidentId,
          lastRevision: intent.lastRevision,
          incidentRevisions: nextIncidentRevisions,
          advisoryCleared: false,
          clearanceEvidence: null,
          clearanceExpiresAtMs: null,
          reasons: ['PERSISTED_HOLD_EMPTY_UPDATE'],
          stepLabel: params.stepLabel ?? 'PERSISTED_HOLD_PRESERVED',
          provenanceLabel: params.provenanceLabel,
          settlementMode: 'MOCK_SETTLEMENT',
          signingCalls: 0,
          broadcastCalls: 0,
          nowMs,
        });
        return {
          status: 'HELD',
          intent: updated,
          signingCalls: 0,
          broadcastCalls: 0,
          timeline: this.store.getTimeline(intentId),
        };
      }
      if (
        intent.advisoryCleared &&
        intent.clearanceExpiresAtMs !== null &&
        nowMs >= intent.clearanceExpiresAtMs
      ) {
        const updated = this.store.transitionAndAppendTimeline({
          intentId,
          state: 'HELD',
          activeIncidentId: null,
          lastRevision: intent.lastRevision,
          incidentRevisions: nextIncidentRevisions,
          advisoryCleared: false,
          clearanceEvidence: intent.clearanceEvidence,
          clearanceExpiresAtMs: null,
          reasons: ['CLEARANCE_EXPIRED'],
          stepLabel: params.stepLabel ?? 'CLEARANCE_EXPIRED_HOLD',
          provenanceLabel: params.provenanceLabel,
          settlementMode: 'MOCK_SETTLEMENT',
          signingCalls: 0,
          broadcastCalls: 0,
          nowMs,
        });
        return {
          status: 'HELD',
          intent: updated,
          signingCalls: 0,
          broadcastCalls: 0,
          timeline: this.store.getTimeline(intentId),
        };
      }
      if (params.modelDecision.recommendation === 'HOLD') {
        const updated = this.store.transitionAndAppendTimeline({
          intentId,
          state: 'HELD',
          activeIncidentId: null,
          lastRevision: intent.lastRevision,
          incidentRevisions: nextIncidentRevisions,
          advisoryCleared: intent.advisoryCleared,
          clearanceEvidence: intent.clearanceEvidence,
          clearanceExpiresAtMs: intent.clearanceExpiresAtMs,
          reasons: [params.modelDecision.reason ?? 'MODEL_HOLD'],
          stepLabel: params.stepLabel ?? 'ADVISORY_HOLD',
          provenanceLabel: params.provenanceLabel,
          settlementMode: 'MOCK_SETTLEMENT',
          signingCalls: 0,
          broadcastCalls: 0,
          nowMs,
        });
        return {
          status: 'HELD',
          intent: updated,
          signingCalls: 0,
          broadcastCalls: 0,
          timeline: this.store.getTimeline(intentId),
        };
      }
    } else {
      const trustedSources = params.trustedSources ?? this.trustedSources;
      const evalResult = evaluateAdvisoryState({
        occurrenceKey: intent.intentId,
        evaluatedAtIso: new Date(nowMs).toISOString(),
        expiresAtIso: new Date(intent.expiryMs).toISOString(),
        staleAfterSeconds: params.staleAfterSeconds ?? this.staleAfterSeconds,
        route: intent.route,
        trustedSources,
        notices: params.notices,
      });

      evalReasonCodes = evalResult.reasonCodes;
      const trustedSet = new Set(trustedSources);
      for (const notice of params.notices) {
        if (trustedSet.has(notice.sourceId)) {
          const prev = nextIncidentRevisions[notice.incidentId] ?? 0;
          if (notice.revision > prev) {
            nextIncidentRevisions[notice.incidentId] = notice.revision;
          }
        }
      }

      const incomingActiveIncidentId =
        evalResult.activeIncidentIds[0] ??
        evalResult.unresolvedIncidentIds[0] ??
        null;
      const maxIncomingTrustedRev = params.notices
        .filter((n) => trustedSet.has(n.sourceId))
        .reduce<number | null>(
          (acc, n) => (acc === null || n.revision > acc ? n.revision : acc),
          null
        );

      // If an active incident was persisted on this held intent, it can ONLY clear
      // via a trusted, newer (revision > incidentRevisions[activeIncidentId]) notice
      // that explicitly clears that specific activeIncidentId.
      let persistedHoldBlockedReason: string | null = null;
      if (intent.activeIncidentId !== null) {
        const prevActiveRev =
          intent.incidentRevisions[intent.activeIncidentId] ?? 0;
        const hasNewerTrustedClearance =
          params.notices.some(
            (n) =>
              trustedSet.has(n.sourceId) &&
              n.incidentId === intent.activeIncidentId &&
              n.revision > prevActiveRev
          ) && evalResult.clearedIncidentIds.includes(intent.activeIncidentId);

        if (!hasNewerTrustedClearance) {
          persistedHoldBlockedReason =
            'PERSISTED_HOLD_NOT_CLEARED_BY_NEWER_TRUSTED_REVISION';
        }
      }

      const preservedIncidentId =
        incomingActiveIncidentId ?? intent.activeIncidentId;
      const preservedRevision =
        maxIncomingTrustedRev !== null &&
        (intent.lastRevision === null ||
          maxIncomingTrustedRev > intent.lastRevision)
          ? maxIncomingTrustedRev
          : intent.lastRevision;

      if (
        evalResult.privateOutcome === 'HOLD' ||
        evalResult.privateOutcome === 'REVIEW' ||
        params.modelDecision.recommendation === 'HOLD' ||
        persistedHoldBlockedReason !== null
      ) {
        const reasons = [...evalResult.reasonCodes];
        if (params.modelDecision.recommendation === 'HOLD') {
          reasons.push(params.modelDecision.reason ?? 'MODEL_HOLD');
        }
        if (persistedHoldBlockedReason) {
          reasons.push(persistedHoldBlockedReason);
        }
        const updated = this.store.transitionAndAppendTimeline({
          intentId,
          state: 'HELD',
          activeIncidentId: preservedIncidentId,
          lastRevision: preservedRevision,
          incidentRevisions: nextIncidentRevisions,
          advisoryCleared: false,
          clearanceEvidence: null,
          clearanceExpiresAtMs: null,
          reasons,
          stepLabel: params.stepLabel ?? 'ADVISORY_HOLD',
          provenanceLabel: params.provenanceLabel,
          settlementMode: 'MOCK_SETTLEMENT',
          signingCalls: 0,
          broadcastCalls: 0,
          nowMs,
        });
        return {
          status: 'HELD',
          intent: updated,
          signingCalls: 0,
          broadcastCalls: 0,
          timeline: this.store.getTimeline(intentId),
        };
      }

      // Verified clearance: clear activeIncidentId and record clearanceEvidence + TTL
      // BEFORE checking quote freshness / fee / expiry.
      activeIncidentId = null;
      maxRevision = preservedRevision;
      const clearanceTtlMs = params.clearanceTtlMs ?? this.clearanceTtlMs;
      clearanceExpiresAtMs = nowMs + clearanceTtlMs;
      clearanceEvidence = {
        clearedIncidentIds: [...evalResult.clearedIncidentIds],
        noticeIds: params.notices
          .filter((n) => trustedSet.has(n.sourceId))
          .map((n) => n.noticeId),
        revisions: { ...nextIncidentRevisions },
        clearedAtMs: nowMs,
      };
    }

    const advisoryCleared = true;

    // Verify route, fresh quote, and fee ceiling before signing.
    try {
      validatePinnedRoute({
        chainId: intent.route.chainId,
        routerAddress: intent.route.routerAddress,
        path: [intent.route.inputToken, intent.route.outputToken],
      });
    } catch (err) {
      const reason =
        err instanceof Error ? err.message : 'INVALID_PINNED_ROUTE';
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        activeIncidentId,
        lastRevision: maxRevision,
        incidentRevisions: nextIncidentRevisions,
        advisoryCleared,
        clearanceEvidence,
        clearanceExpiresAtMs,
        reasons: [reason],
        stepLabel: params.stepLabel ?? 'ROUTE_CHECK_BLOCKED',
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'HELD',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    const maxQuoteAgeMs = params.maxQuoteAgeMs ?? this.maxQuoteAgeMs;
    if (
      params.quote.quotedAtMs > nowMs ||
      nowMs - params.quote.quotedAtMs > maxQuoteAgeMs
    ) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        activeIncidentId,
        lastRevision: maxRevision,
        incidentRevisions: nextIncidentRevisions,
        advisoryCleared,
        clearanceEvidence,
        clearanceExpiresAtMs,
        reasons: ['STALE_QUOTE'],
        stepLabel: params.stepLabel ?? 'STALE_QUOTE_BLOCKED',
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'HELD',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    const estimatedFeeWei = parseDecimalToUnits(
      params.quote.estimatedFeeHbar,
      18
    );
    const feeLimitWei = parseDecimalToUnits(intent.feeLimitHbar, 18);
    if (estimatedFeeWei > feeLimitWei) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        activeIncidentId,
        lastRevision: maxRevision,
        incidentRevisions: nextIncidentRevisions,
        advisoryCleared,
        clearanceEvidence,
        clearanceExpiresAtMs,
        reasons: ['FEE_CEILING_EXCEEDED'],
        stepLabel: params.stepLabel ?? 'FEE_CEILING_BLOCKED',
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'HELD',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    // Atomic SQLite BEGIN IMMEDIATE claim before signing.
    const claim = this.store.tryClaimExecution(intentId, {
      mode: this.mode,
      minOutUnits: params.quote.minOutUnits,
      beforeSauceUnits: params.beforeSauceUnits ?? null,
      nowMs,
    });
    if (!claim.claimed) {
      if (
        claim.intent.state === 'CONFIRMED' ||
        claim.intent.executionState === 'CONFIRMED'
      ) {
        return {
          status: 'ALREADY_CONFIRMED',
          intent: claim.intent,
          signingCalls: 0,
          broadcastCalls: 0,
          timeline: this.store.getTimeline(intentId),
        };
      }
      if (
        claim.intent.executionState === 'SIGNED_NOT_SENT' ||
        claim.intent.executionState === 'BROADCAST_ATTEMPTED' ||
        claim.intent.executionState === 'BROADCAST_PENDING'
      ) {
        return this.reconcileExistingExecution(claim.intent, params, nowMs);
      }
      return {
        status: 'IN_FLIGHT_BLOCKED',
        intent: claim.intent,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    // Immediately before calling signer.signSwap, re-read clock and recheck all gates.
    const preSignNowMs = injectedClock
      ? injectedClock()
      : params.nowMs !== undefined
        ? params.nowMs
        : Date.now();

    const failPreSign = (
      state: 'HELD' | 'EXPIRED',
      reason: string,
      stepLabel: string,
      opts?: { clearAdvisory?: boolean }
    ): IntentStepResult => {
      this.store.releaseClaimToIdle(intentId, preSignNowMs);
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state,
        activeIncidentId: state === 'EXPIRED' ? intent.activeIncidentId : activeIncidentId,
        lastRevision: maxRevision,
        incidentRevisions: nextIncidentRevisions,
        advisoryCleared: opts?.clearAdvisory ? false : advisoryCleared,
        clearanceEvidence: opts?.clearAdvisory ? null : clearanceEvidence,
        clearanceExpiresAtMs: opts?.clearAdvisory ? null : clearanceExpiresAtMs,
        reasons: [reason],
        stepLabel,
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs: preSignNowMs,
      });
      return {
        status: state === 'EXPIRED' ? 'EXPIRED_BLOCKED' : 'HELD',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    };

    if (preSignNowMs >= intent.expiryMs) {
      return failPreSign('EXPIRED', 'INTENT_EXPIRED_PRE_SIGN', 'EXPIRED_BLOCKED');
    }

    if (
      params.quote.quotedAtMs > preSignNowMs ||
      preSignNowMs - params.quote.quotedAtMs > maxQuoteAgeMs
    ) {
      return failPreSign('HELD', 'QUOTE_STALE_PRE_SIGN', 'STALE_QUOTE_BLOCKED');
    }

    if (clearanceExpiresAtMs !== null && preSignNowMs >= clearanceExpiresAtMs) {
      return failPreSign(
        'HELD',
        'CLEARANCE_EXPIRED_PRE_SIGN',
        'CLEARANCE_EXPIRED_HOLD',
        { clearAdvisory: true }
      );
    }

    if (
      intent.operatorClearance !== null &&
      preSignNowMs >= intent.operatorClearance.expiresAtMs
    ) {
      return failPreSign(
        'HELD',
        'OPERATOR_CLEARANCE_EXPIRED_PRE_SIGN',
        'OPERATOR_CLEARANCE_EXPIRED',
        { clearAdvisory: true }
      );
    }

    try {
      validatePinnedRoute({
        chainId: intent.route.chainId,
        routerAddress: intent.route.routerAddress,
        path: [intent.route.inputToken, intent.route.outputToken],
      });
    } catch {
      return failPreSign('HELD', 'ROUTE_MISMATCH_PRE_SIGN', 'ROUTE_CHECK_BLOCKED');
    }

    if (estimatedFeeWei > feeLimitWei) {
      return failPreSign(
        'HELD',
        'FEE_CEILING_EXCEEDED_PRE_SIGN',
        'FEE_CEILING_BLOCKED'
      );
    }

    const amountWeibars = convertHbarAmount(
      intent.amountHbar
    ).weibarsTxValue.toString();

    let signedTx: { txHash: string; nonce: number; signedPayload?: string };
    try {
      signedTx = await this.signer.signSwap({
        occurrenceKey: intent.intentId,
        mandateId: intent.intentId,
        amountWeibars,
        minOutUnits: params.quote.minOutUnits,
        expiryMs: intent.expiryMs,
      });
    } catch (err) {
      this.store.releaseClaimToIdle(intentId, nowMs);
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        executionState: 'FAILED',
        activeIncidentId,
        lastRevision: maxRevision,
        reasons: [
          `SIGNING_ERROR: ${err instanceof Error ? err.message : String(err)}`,
        ],
        stepLabel: params.stepLabel ?? 'SIGNING_FAILED',
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'HELD',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    // Persist txHash, nonce, SIGNED_NOT_SENT -> BROADCAST_ATTEMPTED BEFORE calling broadcast.
    this.store.markExecutionSignedNotSent({
      intentId,
      txHash: signedTx.txHash,
      nonce: signedTx.nonce,
      nowMs,
    });
    this.store.markExecutionBroadcastAttempted({
      intentId,
      nowMs,
    });

    let broadcastRes: Awaited<ReturnType<SwapSubmitter['broadcast']>>;
    try {
      broadcastRes = await this.submitter.broadcast({
        txHash: signedTx.txHash,
        nonce: signedTx.nonce,
        signedPayload: signedTx.signedPayload,
      });
    } catch {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        executionState: 'BROADCAST_PENDING',
        activeIncidentId,
        lastRevision: maxRevision,
        reasons: ['BROADCAST_TIMEOUT_OR_UNKNOWN'],
        txHash: signedTx.txHash,
        nonce: signedTx.nonce,
        stepLabel: params.stepLabel ?? 'BROADCAST_PENDING',
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 1,
        broadcastCalls: 1,
        nowMs,
      });
      return {
        status: 'BROADCAST_PENDING',
        intent: updated,
        signingCalls: 1,
        broadcastCalls: 1,
        timeline: this.store.getTimeline(intentId),
      };
    }

    if (
      broadcastRes.status === 'PENDING' ||
      broadcastRes.status === 'UNKNOWN'
    ) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        executionState: 'BROADCAST_PENDING',
        activeIncidentId,
        lastRevision: maxRevision,
        reasons: [`BROADCAST_${broadcastRes.status}`],
        txHash: signedTx.txHash,
        nonce: signedTx.nonce,
        stepLabel: params.stepLabel ?? 'BROADCAST_PENDING',
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 1,
        broadcastCalls: 1,
        nowMs,
      });
      return {
        status: 'BROADCAST_PENDING',
        intent: updated,
        signingCalls: 1,
        broadcastCalls: 1,
        timeline: this.store.getTimeline(intentId),
      };
    }

    if (
      broadcastRes.status === 'CONFIRMED' &&
      BigInt(broadcastRes.sauceDeltaUnits) >= BigInt(params.quote.minOutUnits)
    ) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'CONFIRMED',
        executionState: 'CONFIRMED',
        activeIncidentId: null,
        lastRevision: maxRevision,
        reasons: [...evalReasonCodes, 'MOCK_SETTLEMENT_CONFIRMED'],
        incidentRevisions: nextIncidentRevisions,
        advisoryCleared: true,
        clearanceEvidence,
        clearanceExpiresAtMs,
        txHash: signedTx.txHash,
        nonce: signedTx.nonce,
        stepLabel: params.stepLabel ?? 'MOCK_EXECUTION_CONFIRMED',
        provenanceLabel: params.provenanceLabel,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 1,
        broadcastCalls: 1,
        nowMs,
      });
      return {
        status: 'CONFIRMED',
        intent: updated,
        signingCalls: 1,
        broadcastCalls: 1,
        timeline: this.store.getTimeline(intentId),
      };
    }

    const updated = this.store.transitionAndAppendTimeline({
      intentId,
      state: 'HELD',
      executionState: 'FAILED',
      activeIncidentId,
      lastRevision: maxRevision,
      reasons: [`BROADCAST_${broadcastRes.status}`],
      txHash: signedTx.txHash,
      nonce: signedTx.nonce,
      stepLabel: params.stepLabel ?? 'MOCK_EXECUTION_INCOMPLETE',
      provenanceLabel: params.provenanceLabel,
      settlementMode: 'MOCK_SETTLEMENT',
      signingCalls: 1,
      broadcastCalls: 1,
      nowMs,
    });
    return {
      status: 'HELD',
      intent: updated,
      signingCalls: 1,
      broadcastCalls: 1,
      timeline: this.store.getTimeline(intentId),
    };
  }

  private async reconcileExistingExecution(
    intent: IntentRecord,
    params: ProcessAdvisoryUpdateParams,
    nowMs: number
  ): Promise<IntentStepResult> {
    if (!intent.txHash) {
      return {
        status: 'IN_FLIGHT_BLOCKED',
        intent,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intent.intentId),
      };
    }

    // Never allow a MOCK runner to reconcile or confirm a LIVE execution!
    if (intent.executionMode === 'LIVE' && this.mode !== 'LIVE') {
      return {
        status: 'LIVE_RECONCILIATION_REQUIRED',
        intent,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intent.intentId),
      };
    }

    const settlementMode =
      intent.executionMode === 'LIVE' ? 'LIVE_TESTNET' : 'MOCK_SETTLEMENT';

    let reconcileRes: Awaited<ReturnType<SwapSubmitter['reconcile']>>;
    try {
      reconcileRes = await this.submitter.reconcile(
        intent.txHash,
        intent.executionBeforeSauceUnits ?? undefined
      );
    } catch {
      reconcileRes = { status: 'UNKNOWN' };
    }

    const requiredMinOut = BigInt(
      intent.executionMinOutUnits ?? params.quote.minOutUnits
    );

    if (
      reconcileRes.status === 'CONFIRMED' &&
      BigInt(reconcileRes.sauceDeltaUnits) >= requiredMinOut
    ) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId: intent.intentId,
        state: 'CONFIRMED',
        executionState: 'CONFIRMED',
        activeIncidentId: null,
        lastRevision: intent.lastRevision,
        reasons: ['RECONCILED_CONFIRMED', `${settlementMode}_CONFIRMED`],
        stepLabel: params.stepLabel ?? 'RESTART_RECONCILE_CONFIRMED',
        provenanceLabel: params.provenanceLabel,
        settlementMode,
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'CONFIRMED',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intent.intentId),
      };
    }

    if (
      reconcileRes.status === 'PENDING' ||
      reconcileRes.status === 'UNKNOWN'
    ) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId: intent.intentId,
        state: intent.state,
        executionState: 'BROADCAST_PENDING',
        activeIncidentId: intent.activeIncidentId,
        lastRevision: intent.lastRevision,
        reasons: [`RECONCILE_${reconcileRes.status}`],
        stepLabel: params.stepLabel ?? 'RESTART_RECONCILE_PENDING',
        provenanceLabel: params.provenanceLabel,
        settlementMode,
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'RECONCILIATION_PENDING',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intent.intentId),
      };
    }

    const failureReason =
      reconcileRes.status === 'FAILED' || reconcileRes.status === 'REVERTED'
        ? reconcileRes.reason
        : 'SLIPPAGE_MIN_OUT_NOT_MET';

    const updated = this.store.transitionAndAppendTimeline({
      intentId: intent.intentId,
      state: 'HELD',
      executionState: 'FAILED',
      activeIncidentId: intent.activeIncidentId,
      lastRevision: intent.lastRevision,
      reasons: [failureReason],
      stepLabel: params.stepLabel ?? 'RESTART_RECONCILE_FAILED',
      provenanceLabel: params.provenanceLabel,
      settlementMode,
      signingCalls: 0,
      broadcastCalls: 0,
      nowMs,
    });
    return {
      status: 'HELD',
      intent: updated,
      signingCalls: 0,
      broadcastCalls: 0,
      timeline: this.store.getTimeline(intent.intentId),
    };
  }

  async reevaluateWithOperatorClearance(
    intentId: string,
    params: {
      quote: ProcessAdvisoryUpdateParams['quote'];
      modelDecision: ProcessAdvisoryUpdateParams['modelDecision'];
      provenanceLabel?: string;
      stepLabel?: string;
      maxQuoteAgeMs?: number;
      beforeSauceUnits?: string;
      clock?: () => number;
      nowMs?: number;
    }
  ): Promise<IntentStepResult> {
    const nowMs = params.nowMs ?? (params.clock ?? this.clock ?? Date.now)();
    const intent = this.store.getIntent(intentId);
    if (!intent) {
      throw new Error(`Intent not found: ${intentId}`);
    }

    if (
      intent.state === 'CONFIRMED' ||
      intent.executionState === 'CONFIRMED'
    ) {
      return this.processAdvisoryUpdate(intentId, {
        notices: [],
        provenanceLabel: params.provenanceLabel ?? 'OPERATOR_REVIEWED',
        stepLabel: params.stepLabel ?? 'DUPLICATE_REPLAY_IGNORED',
        quote: params.quote,
        modelDecision: params.modelDecision,
        maxQuoteAgeMs: params.maxQuoteAgeMs,
        nowMs,
      });
    }

    if (
      intent.executionState === 'SIGNED_NOT_SENT' ||
      intent.executionState === 'BROADCAST_ATTEMPTED' ||
      intent.executionState === 'BROADCAST_PENDING'
    ) {
      return this.reconcileExistingExecution(
        intent,
        {
          notices: [],
          provenanceLabel: params.provenanceLabel ?? 'OPERATOR_REVIEWED',
          stepLabel: params.stepLabel,
          quote: params.quote,
          modelDecision: params.modelDecision,
          maxQuoteAgeMs: params.maxQuoteAgeMs,
          beforeSauceUnits: params.beforeSauceUnits,
          clock: params.clock,
          nowMs,
        },
        nowMs
      );
    }

    const op = intent.operatorClearance;
    if (op === null) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId,
        lastRevision: intent.lastRevision,
        reasons: ['MISSING_ROUTE_SPECIFIC_CLEARANCE'],
        stepLabel: params.stepLabel ?? 'OPERATOR_CLEARANCE_MISSING',
        provenanceLabel: params.provenanceLabel ?? 'OPERATOR_REVIEWED',
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'HELD',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    if (op.label === 'HISTORICAL_MAINNET_V2_CONTEXT') {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId,
        lastRevision: intent.lastRevision,
        reasons: ['HISTORICAL_MAINNET_V2_OUT_OF_SCOPE'],
        stepLabel: params.stepLabel ?? 'HISTORICAL_MAINNET_V2_BLOCKED',
        provenanceLabel: op.label,
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'HELD',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    if (nowMs >= op.expiresAtMs) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId,
        lastRevision: intent.lastRevision,
        advisoryCleared: false,
        clearanceExpiresAtMs: null,
        reasons: ['OPERATOR_CLEARANCE_EXPIRED'],
        stepLabel: params.stepLabel ?? 'OPERATOR_CLEARANCE_EXPIRED',
        provenanceLabel: params.provenanceLabel ?? 'OPERATOR_REVIEWED',
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'HELD',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    if (
      (op.label !== 'OPERATOR_REVIEWED' &&
        op.label !== 'OPERATOR_REVIEWED_ADAPTED_REPLAY') ||
      !op.operator.trim()
    ) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId,
        lastRevision: intent.lastRevision,
        reasons: ['UNTRUSTED_OPERATOR_CLEARANCE'],
        stepLabel: params.stepLabel ?? 'OPERATOR_CLEARANCE_UNTRUSTED',
        provenanceLabel: params.provenanceLabel ?? 'USER_PROVIDED_UNTRUSTED',
        settlementMode: 'MOCK_SETTLEMENT',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return {
        status: 'HELD',
        intent: updated,
        signingCalls: 0,
        broadcastCalls: 0,
        timeline: this.store.getTimeline(intentId),
      };
    }

    const operatorNotice: AdvisoryNotice = {
      noticeId: `operator-clearance-${op.incidentId}-rev${op.revision}`,
      incidentId: op.incidentId,
      revision: op.revision,
      publishedAtIso: op.recordedAtIso,
      sourceId: 'operator-reviewed',
      provenance: 'adapted',
      title: `Operator-reviewed clearance (${op.source})`,
      body: op.text,
    };

    return this.processAdvisoryUpdate(intentId, {
      notices: [operatorNotice],
      provenanceLabel: params.provenanceLabel ?? 'OPERATOR_REVIEWED',
      stepLabel: params.stepLabel ?? 'OPERATOR_CLEARANCE_REEVALUATE',
      quote: params.quote,
      modelDecision: params.modelDecision,
      trustedSources: ['operator-reviewed', ...this.trustedSources],
      maxQuoteAgeMs: params.maxQuoteAgeMs,
      clearanceTtlMs: Math.max(1, op.expiresAtMs - nowMs),
      beforeSauceUnits: params.beforeSauceUnits,
      clock: params.clock,
      nowMs: params.nowMs,
    });
  }
}
