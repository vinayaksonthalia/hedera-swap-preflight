import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  fetchVerifiedQuote,
  createHederaTestnetClient,
  simulateSwapReadOnly,
  type QuoteResult,
  type SimulationResult,
} from '../adapters/hedera.js';
import {
  fetchOfficialHederaStatus,
  OFFICIAL_HEDERA_STATUS_LABEL,
  type HederaStatusFetchResult,
} from '../adapters/hederaStatus.js';
import {
  evaluateWithModelAdapter,
  GROQ_DEFAULT_MODEL,
  GroqModelTransport,
  GroqTransportError,
  type ModelTransport,
} from '../adapters/model.js';
import {
  DEFAULT_DEADLINE_SECONDS,
  DEFAULT_SLIPPAGE_BPS,
  FIXED_SMOKE_INPUT_HBAR,
  HEDERA_TESTNET_CHAIN_ID,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../preflight/constants.js';
import { evaluateAdvisoryState } from '../preflight/evaluator.js';
import type { AdvisoryNotice, RouteIdentity } from '../preflight/types.js';
import {
  calculateMinOut,
  convertHbarAmount,
  formatUnits,
  parseDecimalToUnits,
} from '../preflight/units.js';
import {
  IntentStore,
  type IntentRecord,
  type IntentTimelineEntry,
} from '../testnet/intentStore.js';

export const WORKBENCH_INTENT_DB_PATH = '.workbench-intent.sqlite';
export const WORKBENCH_INTENT_ID = 'intent-workbench-v1-hbar-sauce-01';
export const WORKBENCH_RECIPIENT_ACCOUNT_ID = '0.0.11745810';
export const WORKBENCH_RECIPIENT_EVM =
  '0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113';
export const WORKBENCH_FEE_CEILING_HBAR = '2.5';
export const WORKBENCH_INTENT_TTL_MS = 30 * 60_000;
export const WORKBENCH_CLEARANCE_TTL_MS = 300_000;
export const WORKBENCH_MAX_QUOTE_AGE_MS = 30_000;
export const WORKBENCH_RECOVERY_ACTION =
  'Previous preflight is no longer current. Start a fresh demo purchase or re-run operator-reviewed clearance if the window is still active.';
export const WORKBENCH_SCOPE_LABEL =
  'SaucerSwap V1 · Router 0.0.19264 · WHBAR -> SAUCE (Hedera Testnet 296)';

export const WORKBENCH_PINNED_ROUTE: RouteIdentity = {
  environment: 'testnet',
  chainId: HEDERA_TESTNET_CHAIN_ID,
  venue: 'saucerswap',
  version: 'v1',
  operation: 'swap',
  routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
  inputToken: WHBAR_TOKEN.evmAddress,
  outputToken: SAUCE_TOKEN.evmAddress,
  recipient: WORKBENCH_RECIPIENT_ACCOUNT_ID,
};

export type WorkbenchIntentStatus = 'NOT_STARTED' | 'HELD' | 'READY_FOR_REVIEW';

export interface ClearedEvidenceEntry {
  incidentId: string;
  revision: number;
  noticeId: string;
  sourceId: string;
  title: string;
  citation: string;
}

export interface MockSettlementSummary {
  label: 'MOCK_SETTLEMENT (No Testnet write)';
  holdAudit: {
    state: string;
    txId: string | null;
    sequenceNumber: number | null;
    consensusTimestamp: string | null;
  } | null;
  swap: {
    state: string;
    txHash: string | null;
    recipient: string;
    creditedSauceUnits: string | null;
    consensusTimestamp: string | null;
  } | null;
  settledAudit: {
    state: string;
    txId: string | null;
    sequenceNumber: number | null;
    consensusTimestamp: string | null;
  } | null;
}

export interface WorkbenchIntentView {
  intentId: string;
  purchaseCreatedAtMs: number | null;
  status: WorkbenchIntentStatus;
  source: string;
  scope: string;
  evidence: string | null;
  expiryIso: string | null;
  expectedSauceOut: string | null;
  estimatedFeeHbar: string | null;
  txHash: null;
  activeIncidentId: string | null;
  activeIncidentIds: string[];
  clearedIncidentIds: string[];
  clearedEvidences: ClearedEvidenceEntry[];
  stateVersion: number;
  mockSettlement?: MockSettlementSummary | null;
  advisoryCleared: boolean;
  clearanceExpiresAtMs: number | null;
  duplicateIgnored?: boolean;
  modelUnavailable?: boolean;
  superseded?: boolean;
  stalePreflight?: boolean;
  staleReason?: string | null;
  recoveryAction?: string | null;
  errorReason?: string | null;
  timeline: IntentTimelineEntry[];
}

export type WorkbenchScenario = 'single' | 'two_incidents';

export type WorkbenchUpdateKind =
  | 'empty'
  | 'pasted'
  | 'network'
  | 'operator_replay'
  | 'resolve_incident_1'
  | 'resolve_incident_2'
  | 'new_hold';

export interface WorkbenchIntentDependencies {
  modelTransport?: ModelTransport;
  quoteFetcher?: () => Promise<QuoteResult>;
  simulator?: (params: {
    minOut: bigint;
    deadlineUnix: bigint;
  }) => Promise<SimulationResult>;
  statusFetcher?: () => Promise<HederaStatusFetchResult>;
}

interface WorkbenchMetaRow {
  intent_id: string;
  source_label: string;
  evidence_text: string | null;
  expected_sauce_out: string | null;
  estimated_fee_hbar: string | null;
  quote_quoted_at_ms: number | null;
  max_quote_age_ms: number | null;
  active_incident_ids_json?: string | null;
  cleared_incident_ids_json?: string | null;
  cleared_evidences_json?: string | null;
  state_version?: number | null;
}

function ensureMetaTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workbench_intent_meta (
      intent_id TEXT PRIMARY KEY,
      source_label TEXT NOT NULL,
      evidence_text TEXT,
      expected_sauce_out TEXT,
      estimated_fee_hbar TEXT,
      quote_quoted_at_ms INTEGER,
      max_quote_age_ms INTEGER,
      active_incident_ids_json TEXT,
      cleared_incident_ids_json TEXT,
      cleared_evidences_json TEXT,
      state_version INTEGER NOT NULL DEFAULT 1
    );
  `);
  const cols = db
    .prepare('PRAGMA table_info(workbench_intent_meta)')
    .all() as unknown as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('quote_quoted_at_ms')) {
    db.exec('ALTER TABLE workbench_intent_meta ADD COLUMN quote_quoted_at_ms INTEGER;');
  }
  if (!names.has('max_quote_age_ms')) {
    db.exec('ALTER TABLE workbench_intent_meta ADD COLUMN max_quote_age_ms INTEGER;');
  }
  if (!names.has('active_incident_ids_json')) {
    db.exec('ALTER TABLE workbench_intent_meta ADD COLUMN active_incident_ids_json TEXT;');
  }
  if (!names.has('cleared_incident_ids_json')) {
    db.exec('ALTER TABLE workbench_intent_meta ADD COLUMN cleared_incident_ids_json TEXT;');
  }
  if (!names.has('cleared_evidences_json')) {
    db.exec('ALTER TABLE workbench_intent_meta ADD COLUMN cleared_evidences_json TEXT;');
  }
  if (!names.has('state_version')) {
    db.exec('ALTER TABLE workbench_intent_meta ADD COLUMN state_version INTEGER NOT NULL DEFAULT 1;');
  }
}

function saveWorkbenchMeta(
  dbPath: string,
  meta: WorkbenchMetaRow,
  options?: { resetStateVersion?: boolean }
): void {
  const db = new DatabaseSync(dbPath);
  try {
    ensureMetaTable(db);
    const prev = db
      .prepare('SELECT state_version FROM workbench_intent_meta WHERE intent_id = ?')
      .get(meta.intent_id) as { state_version?: number } | undefined;
    const nextVersion = options?.resetStateVersion
      ? 1
      : (meta.state_version ?? ((prev?.state_version ?? 0) + 1));

    db.prepare(
      `INSERT INTO workbench_intent_meta (
        intent_id, source_label, evidence_text, expected_sauce_out, estimated_fee_hbar,
        quote_quoted_at_ms, max_quote_age_ms, active_incident_ids_json, cleared_incident_ids_json,
        cleared_evidences_json, state_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(intent_id) DO UPDATE SET
        source_label = excluded.source_label,
        evidence_text = excluded.evidence_text,
        expected_sauce_out = excluded.expected_sauce_out,
        estimated_fee_hbar = excluded.estimated_fee_hbar,
        quote_quoted_at_ms = excluded.quote_quoted_at_ms,
        max_quote_age_ms = excluded.max_quote_age_ms,
        active_incident_ids_json = COALESCE(excluded.active_incident_ids_json, workbench_intent_meta.active_incident_ids_json),
        cleared_incident_ids_json = COALESCE(excluded.cleared_incident_ids_json, workbench_intent_meta.cleared_incident_ids_json),
        cleared_evidences_json = COALESCE(excluded.cleared_evidences_json, workbench_intent_meta.cleared_evidences_json),
        state_version = excluded.state_version`
    ).run(
      meta.intent_id,
      meta.source_label,
      meta.evidence_text,
      meta.expected_sauce_out,
      meta.estimated_fee_hbar,
      meta.quote_quoted_at_ms,
      meta.max_quote_age_ms,
      meta.active_incident_ids_json ?? null,
      meta.cleared_incident_ids_json ?? null,
      meta.cleared_evidences_json ?? null,
      nextVersion
    );
  } finally {
    db.close();
  }
}

/**
 * Atomically checks expectedCreatedAtMs and expectedStateVersion inside BEGIN IMMEDIATE
 * before committing both intents/intent_timeline and workbench_intent_meta.
 * If another update superseded the state while async work was in flight, aborts with zero writes.
 */
function commitGuardedTransition(
  dbPath: string,
  params: {
    expectedCreatedAtMs: number;
    expectedStateVersion: number;
    state: IntentRecord['state'];
    activeIncidentId: string | null;
    lastRevision: number | null;
    incidentRevisions: Record<string, number>;
    advisoryCleared: boolean;
    clearanceEvidence: IntentRecord['clearanceEvidence'];
    clearanceExpiresAtMs: number | null;
    reasons: string[];
    stepLabel: string;
    provenanceLabel: string;
    nowMs: number;
    meta: WorkbenchMetaRow;
  }
): { committed: true } | { committed: false } {
  const db = new DatabaseSync(dbPath);
  try {
    ensureMetaTable(db);
    db.exec('BEGIN IMMEDIATE');
    try {
      const curIntent = db
        .prepare('SELECT created_at_ms FROM intents WHERE intent_id = ?')
        .get(WORKBENCH_INTENT_ID) as { created_at_ms?: number } | undefined;
      const curMeta = db
        .prepare('SELECT state_version FROM workbench_intent_meta WHERE intent_id = ?')
        .get(WORKBENCH_INTENT_ID) as { state_version?: number } | undefined;

      if (
        !curIntent ||
        curIntent.created_at_ms !== params.expectedCreatedAtMs ||
        (curMeta?.state_version ?? 1) !== params.expectedStateVersion
      ) {
        db.exec('ROLLBACK');
        return { committed: false };
      }

      db.prepare(
        `UPDATE intents
         SET state = ?, active_incident_id = ?, last_revision = ?,
             incident_revisions_json = ?, advisory_cleared = ?,
             clearance_evidence_json = ?, clearance_expires_at_ms = ?,
             policy_reasons_json = ?, updated_at_ms = ?
         WHERE intent_id = ?`
      ).run(
        params.state,
        params.activeIncidentId,
        params.lastRevision,
        JSON.stringify(params.incidentRevisions),
        params.advisoryCleared ? 1 : 0,
        params.clearanceEvidence ? JSON.stringify(params.clearanceEvidence) : null,
        params.clearanceExpiresAtMs,
        JSON.stringify(params.reasons),
        params.nowMs,
        WORKBENCH_INTENT_ID
      );

      db.prepare(
        `INSERT INTO intent_timeline (
          intent_id, step_label, provenance_label, settlement_mode, state,
          reasons_json, signing_calls, broadcast_calls, at_ms
        ) VALUES (?, ?, ?, 'READ_ONLY_WORKBENCH', ?, ?, 0, 0, ?)`
      ).run(
        WORKBENCH_INTENT_ID,
        params.stepLabel,
        params.provenanceLabel,
        params.state,
        JSON.stringify(params.reasons),
        params.nowMs
      );

      const nextVersion = params.expectedStateVersion + 1;
      db.prepare(
        `INSERT INTO workbench_intent_meta (
          intent_id, source_label, evidence_text, expected_sauce_out, estimated_fee_hbar,
          quote_quoted_at_ms, max_quote_age_ms, active_incident_ids_json, cleared_incident_ids_json,
          cleared_evidences_json, state_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(intent_id) DO UPDATE SET
          source_label = excluded.source_label,
          evidence_text = excluded.evidence_text,
          expected_sauce_out = excluded.expected_sauce_out,
          estimated_fee_hbar = excluded.estimated_fee_hbar,
          quote_quoted_at_ms = excluded.quote_quoted_at_ms,
          max_quote_age_ms = excluded.max_quote_age_ms,
          active_incident_ids_json = COALESCE(excluded.active_incident_ids_json, workbench_intent_meta.active_incident_ids_json),
          cleared_incident_ids_json = COALESCE(excluded.cleared_incident_ids_json, workbench_intent_meta.cleared_incident_ids_json),
          cleared_evidences_json = COALESCE(excluded.cleared_evidences_json, workbench_intent_meta.cleared_evidences_json),
          state_version = excluded.state_version`
      ).run(
        params.meta.intent_id,
        params.meta.source_label,
        params.meta.evidence_text,
        params.meta.expected_sauce_out,
        params.meta.estimated_fee_hbar,
        params.meta.quote_quoted_at_ms,
        params.meta.max_quote_age_ms,
        params.meta.active_incident_ids_json ?? null,
        params.meta.cleared_incident_ids_json ?? null,
        params.meta.cleared_evidences_json ?? null,
        nextVersion
      );

      db.exec('COMMIT');
      return { committed: true };
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  } finally {
    db.close();
  }
}

function loadWorkbenchMeta(
  dbPath: string,
  intentId: string
): WorkbenchMetaRow | null {
  if (!fs.existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tbl = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='workbench_intent_meta'"
      )
      .get() as { name?: string } | undefined;
    if (!tbl?.name) return null;
    const row = db
      .prepare('SELECT * FROM workbench_intent_meta WHERE intent_id = ?')
      .get(intentId) as unknown as WorkbenchMetaRow | undefined;
    return row ?? null;
  } finally {
    db.close();
  }
}

function buildPartialV2Notices(nowMs: number): AdvisoryNotice[] {
  return [
    {
      noticeId: 'demo-replay-inc-1-rev1',
      incidentId: 'DEMO-INC-V1-001',
      revision: 1,
      publishedAtIso: new Date(nowMs - 20 * 60_000).toISOString(),
      sourceId: 'saucerswap-status-feed',
      provenance: 'adapted',
      title: 'SaucerSwap V1 and V2 Testnet swap disruption',
      body: 'SaucerSwap V1 (0.0.19264) and V2 WHBAR -> SAUCE swaps on Hedera Testnet are paused while relay gas anomalies are investigated.',
    },
    {
      noticeId: 'demo-replay-inc-1-rev2',
      incidentId: 'DEMO-INC-V1-001',
      revision: 2,
      publishedAtIso: new Date(nowMs - 10 * 60_000).toISOString(),
      sourceId: 'saucerswap-status-feed',
      provenance: 'adapted',
      title: 'Partial update: SaucerSwap V2-only clearance',
      body: 'SaucerSwap V2 swaps on Hedera Testnet are restored; V1 swap routing on 0.0.19264 remains under investigation.',
    },
  ];
}

function buildOperatorReplayClearanceNotice(nowMs: number): AdvisoryNotice {
  return {
    noticeId: 'demo-replay-inc-1-rev3',
    incidentId: 'DEMO-INC-V1-001',
    revision: 3,
    publishedAtIso: new Date(nowMs - 2 * 60_000).toISOString(),
    sourceId: 'operator-reviewed',
    provenance: 'adapted',
    title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
    body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
  };
}

function computeStaleReason(
  intent: IntentRecord,
  meta: WorkbenchMetaRow | null,
  nowMs: number
): string | null {
  if (nowMs >= intent.expiryMs) {
    return 'INTENT_EXPIRED';
  }
  if (
    intent.clearanceExpiresAtMs !== null &&
    nowMs >= intent.clearanceExpiresAtMs
  ) {
    return 'CLEARANCE_EXPIRED';
  }
  if (meta?.quote_quoted_at_ms !== null && meta?.quote_quoted_at_ms !== undefined) {
    const maxAge = meta.max_quote_age_ms ?? WORKBENCH_MAX_QUOTE_AGE_MS;
    if (
      meta.quote_quoted_at_ms > nowMs ||
      nowMs - meta.quote_quoted_at_ms > maxAge
    ) {
      return 'QUOTE_EXPIRED';
    }
  }
  return null;
}

function parseIncidentList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string')
      : [];
  } catch {
    return [];
  }
}

function parseClearedEvidences(
  raw: string | null | undefined
): ClearedEvidenceEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ClearedEvidenceEntry[]) : [];
  } catch {
    return [];
  }
}

function toView(
  intent: IntentRecord | null,
  timeline: IntentTimelineEntry[],
  meta: WorkbenchMetaRow | null,
  overrides?: {
    duplicateIgnored?: boolean;
    modelUnavailable?: boolean;
    superseded?: boolean;
    stalePreflight?: boolean;
    staleReason?: string | null;
    recoveryAction?: string | null;
    errorReason?: string | null;
    mockSettlement?: MockSettlementSummary | null;
  },
  nowMs: number = Date.now()
): WorkbenchIntentView {
  if (!intent) {
    return {
      intentId: WORKBENCH_INTENT_ID,
      purchaseCreatedAtMs: null,
      status: 'NOT_STARTED',
      source: 'None',
      scope: WORKBENCH_SCOPE_LABEL,
      evidence: null,
      expiryIso: null,
      expectedSauceOut: null,
      estimatedFeeHbar: null,
      txHash: null,
      activeIncidentId: null,
      activeIncidentIds: [],
      clearedIncidentIds: [],
      clearedEvidences: [],
      stateVersion: 1,
      advisoryCleared: false,
      clearanceExpiresAtMs: null,
      superseded: overrides?.superseded,
      stalePreflight: false,
      staleReason: null,
      recoveryAction: null,
      timeline: [],
    };
  }

  const activeIncidentIds = meta?.active_incident_ids_json
    ? parseIncidentList(meta.active_incident_ids_json)
    : intent.activeIncidentId
      ? [intent.activeIncidentId]
      : [];
  const clearedIncidentIds = parseIncidentList(meta?.cleared_incident_ids_json);
  const clearedEvidences = parseClearedEvidences(meta?.cleared_evidences_json);
  const stateVersion = meta?.state_version ?? 1;

  const baseReady =
    intent.advisoryCleared &&
    intent.activeIncidentId === null &&
    activeIncidentIds.length === 0 &&
    intent.state !== 'HELD';

  const detectedStaleReason = baseReady
    ? computeStaleReason(intent, meta, nowMs)
    : null;
  const stalePreflight = overrides?.stalePreflight ?? detectedStaleReason !== null;
  const staleReason = overrides?.staleReason ?? detectedStaleReason;
  const ready = baseReady && !stalePreflight;

  return {
    intentId: intent.intentId,
    purchaseCreatedAtMs: intent.createdAtMs,
    status: ready ? 'READY_FOR_REVIEW' : 'HELD',
    source: meta?.source_label ?? 'DEMO_ADAPTED_REPLAY',
    scope: WORKBENCH_SCOPE_LABEL,
    evidence: meta?.evidence_text ?? null,
    expiryIso: new Date(
      intent.clearanceExpiresAtMs ?? intent.expiryMs
    ).toISOString(),
    expectedSauceOut: meta?.expected_sauce_out ?? null,
    estimatedFeeHbar: meta?.estimated_fee_hbar ?? null,
    txHash: null,
    activeIncidentId: intent.activeIncidentId,
    activeIncidentIds,
    clearedIncidentIds,
    clearedEvidences,
    stateVersion,
    mockSettlement: overrides?.mockSettlement ?? null,
    advisoryCleared: ready ? intent.advisoryCleared : false,
    clearanceExpiresAtMs: intent.clearanceExpiresAtMs,
    duplicateIgnored: overrides?.duplicateIgnored,
    modelUnavailable: overrides?.modelUnavailable,
    superseded: overrides?.superseded,
    stalePreflight,
    staleReason,
    recoveryAction:
      overrides?.recoveryAction ??
      (stalePreflight ? WORKBENCH_RECOVERY_ACTION : null),
    errorReason: overrides?.errorReason ?? staleReason ?? null,
    timeline,
  };
}

export function getWorkbenchIntentView(
  dbPath: string = WORKBENCH_INTENT_DB_PATH,
  nowMs: number = Date.now()
): WorkbenchIntentView {
  if (!fs.existsSync(dbPath)) {
    return toView(null, [], null, undefined, nowMs);
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const hasIntents = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='intents'"
      )
      .get() as { name?: string } | undefined;
    if (!hasIntents?.name) {
      return toView(null, [], null, undefined, nowMs);
    }

    const row = db
      .prepare('SELECT * FROM intents WHERE intent_id = ?')
      .get(WORKBENCH_INTENT_ID) as
      | {
          intent_id: string;
          route_json: string;
          amount_hbar: string;
          recipient: string;
          fee_limit_hbar: string;
          expiry_ms: number;
          state: IntentRecord['state'];
          execution_state: IntentRecord['executionState'];
          execution_mode?: IntentRecord['executionMode'];
          execution_min_out_units?: string | null;
          execution_before_sauce_units?: string | null;
          active_incident_id: string | null;
          last_revision: number | null;
          incident_revisions_json?: string;
          advisory_cleared?: number;
          clearance_evidence_json?: string | null;
          clearance_expires_at_ms?: number | null;
          operator_clearance_json?: string | null;
          policy_reasons_json: string;
          tx_hash: string | null;
          nonce: number | null;
          created_at_ms: number;
          updated_at_ms: number;
        }
      | undefined;

    if (!row) {
      return toView(null, [], null, undefined, nowMs);
    }

    const intent: IntentRecord = {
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
        ? JSON.parse(row.clearance_evidence_json)
        : null,
      clearanceExpiresAtMs: row.clearance_expires_at_ms ?? null,
      operatorClearance: row.operator_clearance_json
        ? JSON.parse(row.operator_clearance_json)
        : null,
      policyReasons: JSON.parse(row.policy_reasons_json) as string[],
      txHash: row.tx_hash,
      nonce: row.nonce,
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
    };

    const tlRows = db
      .prepare('SELECT * FROM intent_timeline WHERE intent_id = ? ORDER BY id ASC')
      .all(WORKBENCH_INTENT_ID) as unknown as Array<{
      id: number;
      intent_id: string;
      step_label: string;
      provenance_label: string;
      settlement_mode: string;
      state: IntentTimelineEntry['state'];
      reasons_json: string;
      signing_calls: number;
      broadcast_calls: number;
      at_ms: number;
    }>;

    const timeline: IntentTimelineEntry[] = tlRows.map((t) => ({
      id: t.id,
      intentId: t.intent_id,
      stepLabel: t.step_label,
      provenanceLabel: t.provenance_label,
      settlementMode: t.settlement_mode,
      state: t.state,
      reasons: JSON.parse(t.reasons_json) as string[],
      signingCalls: t.signing_calls,
      broadcastCalls: t.broadcast_calls,
      atMs: t.at_ms,
    }));

    const meta = loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID);

    let mockSettlement: MockSettlementSummary | null = null;
    const hasAuditEvents = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='supervised_audit_events'"
      )
      .get() as { name?: string } | undefined;
    const hasSupervisedSwaps = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='supervised_swaps'"
      )
      .get() as { name?: string } | undefined;

    if (hasAuditEvents?.name || hasSupervisedSwaps?.name) {
      const auditCols = hasAuditEvents?.name
        ? (db
            .prepare('PRAGMA table_info(supervised_audit_events)')
            .all() as Array<{ name: string }>)
        : [];
      const hasAuditMode = auditCols.some((c) => c.name === 'mode');
      const swapCols = hasSupervisedSwaps?.name
        ? (db
            .prepare('PRAGMA table_info(supervised_swaps)')
            .all() as Array<{ name: string }>)
        : [];
      const hasSwapMode = swapCols.some((c) => c.name === 'mode');

      const holdRow = hasAuditEvents?.name
        ? (db
            .prepare(
              hasAuditMode
                ? "SELECT state, tx_id, sequence_number, consensus_timestamp FROM supervised_audit_events WHERE intent_id = ? AND phase = 'HOLD' AND purchase_created_at_ms = ? AND mode = 'MOCK'"
                : "SELECT state, tx_id, sequence_number, consensus_timestamp FROM supervised_audit_events WHERE intent_id = ? AND phase = 'HOLD' AND purchase_created_at_ms = ?"
            )
            .get(WORKBENCH_INTENT_ID, intent.createdAtMs) as
            | {
                state: string;
                tx_id: string | null;
                sequence_number: number | null;
                consensus_timestamp: string | null;
              }
            | undefined)
        : undefined;
      const settledRow = hasAuditEvents?.name
        ? (db
            .prepare(
              hasAuditMode
                ? "SELECT state, tx_id, sequence_number, consensus_timestamp FROM supervised_audit_events WHERE intent_id = ? AND phase = 'SETTLED' AND purchase_created_at_ms = ? AND mode = 'MOCK'"
                : "SELECT state, tx_id, sequence_number, consensus_timestamp FROM supervised_audit_events WHERE intent_id = ? AND phase = 'SETTLED' AND purchase_created_at_ms = ?"
            )
            .get(WORKBENCH_INTENT_ID, intent.createdAtMs) as
            | {
                state: string;
                tx_id: string | null;
                sequence_number: number | null;
                consensus_timestamp: string | null;
              }
            | undefined)
        : undefined;
      const swapRow = hasSupervisedSwaps?.name
        ? (db
            .prepare(
              hasSwapMode
                ? "SELECT state, tx_hash, recipient, credited_sauce_units, swap_consensus_timestamp FROM supervised_swaps WHERE intent_id = ? AND purchase_created_at_ms = ? AND mode = 'MOCK'"
                : 'SELECT state, tx_hash, recipient, credited_sauce_units, swap_consensus_timestamp FROM supervised_swaps WHERE intent_id = ? AND purchase_created_at_ms = ?'
            )
            .get(WORKBENCH_INTENT_ID, intent.createdAtMs) as
            | {
                state: string;
                tx_hash: string | null;
                recipient: string;
                credited_sauce_units: string | null;
                swap_consensus_timestamp: string | null;
              }
            | undefined)
        : undefined;

      if (holdRow || swapRow || settledRow) {
        mockSettlement = {
          label: 'MOCK_SETTLEMENT (No Testnet write)',
          holdAudit: holdRow
            ? {
                state: holdRow.state,
                txId: holdRow.tx_id,
                sequenceNumber: holdRow.sequence_number,
                consensusTimestamp: holdRow.consensus_timestamp,
              }
            : null,
          swap: swapRow
            ? {
                state: swapRow.state,
                txHash: swapRow.tx_hash,
                recipient: swapRow.recipient,
                creditedSauceUnits: swapRow.credited_sauce_units,
                consensusTimestamp: swapRow.swap_consensus_timestamp,
              }
            : null,
          settledAudit: settledRow
            ? {
                state: settledRow.state,
                txId: settledRow.tx_id,
                sequenceNumber: settledRow.sequence_number,
                consensusTimestamp: settledRow.consensus_timestamp,
              }
            : null,
        };
      }
    }

    return toView(intent, timeline, meta, { mockSettlement }, nowMs);
  } finally {
    db.close();
  }
}

export function startWorkbenchDemoIntent(
  dbPath: string = WORKBENCH_INTENT_DB_PATH,
  nowOrOptions:
    | number
    | { scenario?: WorkbenchScenario; nowMs?: number } = Date.now()
): WorkbenchIntentView {
  const scenario: WorkbenchScenario =
    typeof nowOrOptions === 'object'
      ? (nowOrOptions.scenario ?? 'single')
      : 'single';
  const nowMs =
    typeof nowOrOptions === 'number'
      ? nowOrOptions
      : (nowOrOptions.nowMs ?? Date.now());
  // Reset only the workbench demo intent row if it already exists.
  if (fs.existsSync(dbPath)) {
    const rawDb = new DatabaseSync(dbPath);
    try {
      const hasTimeline = rawDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='intent_timeline'"
        )
        .get() as { name?: string } | undefined;
      if (hasTimeline?.name) {
        rawDb
          .prepare('DELETE FROM intent_timeline WHERE intent_id = ?')
          .run(WORKBENCH_INTENT_ID);
      }
      const hasIntents = rawDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='intents'"
        )
        .get() as { name?: string } | undefined;
      if (hasIntents?.name) {
        rawDb
          .prepare('DELETE FROM intents WHERE intent_id = ?')
          .run(WORKBENCH_INTENT_ID);
      }
    } finally {
      rawDb.close();
    }
  }

  const store = new IntentStore(dbPath);
  try {
    const expiryMs = nowMs + WORKBENCH_INTENT_TTL_MS;
    store.createIntent({
      intentId: WORKBENCH_INTENT_ID,
      route: WORKBENCH_PINNED_ROUTE,
      amountHbar: FIXED_SMOKE_INPUT_HBAR,
      recipient: WORKBENCH_RECIPIENT_ACCOUNT_ID,
      feeLimitHbar: WORKBENCH_FEE_CEILING_HBAR,
      expiryMs,
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      settlementMode: 'READ_ONLY_WORKBENCH',
      nowMs,
    });

    if (scenario === 'two_incidents') {
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
        state: 'HELD',
        activeIncidentId: 'DEMO-INC-V1-001',
        lastRevision: 1,
        incidentRevisions: {
          'DEMO-INC-V1-001': 1,
          'DEMO-INC-V1-002': 1,
        },
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: [
          'ACTIVE_INCIDENT_HOLD',
          'TWO_INDEPENDENT_HOLDS:DEMO-INC-V1-001,DEMO-INC-V1-002',
        ],
        stepLabel: 'START_TWO_INCIDENT_HOLDS',
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });

      const meta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label: 'DEMO_ADAPTED_REPLAY (2 independent holds)',
        evidence_text:
          'DEMO-INC-V1-001 (SaucerSwap V1 Router 0.0.19264 swap disruption) & DEMO-INC-V1-002 (Hedera Testnet relay congestion affecting 0.0.19264 swaps).',
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
        active_incident_ids_json: JSON.stringify([
          'DEMO-INC-V1-001',
          'DEMO-INC-V1-002',
        ]),
        cleared_incident_ids_json: JSON.stringify([]),
        cleared_evidences_json: JSON.stringify([]),
      };
      saveWorkbenchMeta(dbPath, meta, { resetStateVersion: true });
      return toView(
        updated,
        store.getTimeline(WORKBENCH_INTENT_ID),
        meta,
        undefined,
        nowMs
      );
    }

    const partialNotices = buildPartialV2Notices(nowMs);
    const evalRes = evaluateAdvisoryState({
      occurrenceKey: WORKBENCH_INTENT_ID,
      evaluatedAtIso: new Date(nowMs).toISOString(),
      expiresAtIso: new Date(expiryMs).toISOString(),
      staleAfterSeconds: 3600,
      route: WORKBENCH_PINNED_ROUTE,
      trustedSources: ['saucerswap-status-feed'],
      notices: partialNotices,
    });

    const updated = store.transitionAndAppendTimeline({
      intentId: WORKBENCH_INTENT_ID,
      state: 'HELD',
      activeIncidentId: 'DEMO-INC-V1-001',
      lastRevision: 2,
      incidentRevisions: { 'DEMO-INC-V1-001': 2 },
      advisoryCleared: false,
      clearanceEvidence: null,
      clearanceExpiresAtMs: null,
      reasons: evalRes.reasonCodes,
      stepLabel: 'START_PARTIAL_V2_HOLD',
      provenanceLabel: 'DEMO_ADAPTED_REPLAY',
      settlementMode: 'READ_ONLY_WORKBENCH',
      signingCalls: 0,
      broadcastCalls: 0,
      nowMs,
    });

    const meta: WorkbenchMetaRow = {
      intent_id: WORKBENCH_INTENT_ID,
      source_label: 'DEMO_ADAPTED_REPLAY (saucerswap-status-feed rev 2)',
      evidence_text: partialNotices[1].body,
      expected_sauce_out: null,
      estimated_fee_hbar: null,
      quote_quoted_at_ms: null,
      max_quote_age_ms: null,
      active_incident_ids_json: JSON.stringify(['DEMO-INC-V1-001']),
      cleared_incident_ids_json: JSON.stringify([]),
      cleared_evidences_json: JSON.stringify([]),
    };
    saveWorkbenchMeta(dbPath, meta, { resetStateVersion: true });

    return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta, undefined, nowMs);
  } finally {
    store.close();
  }
}

export async function evaluateWorkbenchIntentUpdate(
  params: {
    dbPath?: string;
    kind: WorkbenchUpdateKind;
    text?: string;
    title?: string;
    nowMs?: number;
    nowFn?: () => number;
    revision?: number;
    simulateExpired?: boolean;
    simulateFailure?: boolean;
  } & WorkbenchIntentDependencies
): Promise<WorkbenchIntentView> {
  const dbPath = params.dbPath ?? WORKBENCH_INTENT_DB_PATH;
  const readNow = params.nowFn ?? (() => params.nowMs ?? Date.now());
  const nowMs = readNow();
  const store = new IntentStore(dbPath);

  try {
    const intent = store.getIntent(WORKBENCH_INTENT_ID);
    if (!intent) {
      throw new Error(
        'Workbench demo intent has not been started. Click "Start demo purchase" first.'
      );
    }
    const existingMeta = loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID);

    if (params.kind === 'empty') {
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId,
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: ['PERSISTED_HOLD_EMPTY_UPDATE'],
        stepLabel: 'EMPTY_UPDATE_HOLD',
        provenanceLabel: 'EMPTY_UPDATE',
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      const meta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label: existingMeta?.source_label ?? 'DEMO_ADAPTED_REPLAY',
        evidence_text: 'Empty advisory update (0 notices) — persisted hold preserved.',
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
      };
      saveWorkbenchMeta(dbPath, meta);
      return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta);
    }

    if (params.kind === 'pasted') {
      const text = params.text?.trim() || 'SaucerSwap V1 swaps restored.';
      const title = params.title?.trim() || 'User-provided notice';
      const untrustedNotice: AdvisoryNotice = {
        noticeId: 'workbench-user-pasted-1',
        incidentId: intent.activeIncidentId ?? 'DEMO-INC-V1-001',
        revision: (intent.lastRevision ?? 2) + 1,
        publishedAtIso: new Date(nowMs).toISOString(),
        sourceId: 'user-pasted-untrusted',
        provenance: 'synthetic',
        title,
        body: text,
      };
      const evalRes = evaluateAdvisoryState({
        occurrenceKey: WORKBENCH_INTENT_ID,
        evaluatedAtIso: new Date(nowMs).toISOString(),
        expiresAtIso: new Date(intent.expiryMs).toISOString(),
        staleAfterSeconds: 3600,
        route: WORKBENCH_PINNED_ROUTE,
        trustedSources: ['saucerswap-status-feed', 'operator-reviewed'],
        notices: [untrustedNotice],
      });

      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId ?? 'DEMO-INC-V1-001',
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: evalRes.reasonCodes.length
          ? evalRes.reasonCodes
          : ['UNTRUSTED_SOURCE'],
        stepLabel: 'PASTED_UNTRUSTED_HOLD',
        provenanceLabel: 'USER_PROVIDED_UNTRUSTED',
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      const meta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label: 'USER_PROVIDED_UNTRUSTED',
        evidence_text: text,
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
      };
      saveWorkbenchMeta(dbPath, meta);
      return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta);
    }

    if (params.kind === 'network') {
      const statusResult = await (
        params.statusFetcher ?? (() => fetchOfficialHederaStatus())
      )();
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId ?? 'DEMO-INC-V1-001',
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: ['OUT_OF_SCOPE_NOTICE', 'MISSING_ROUTE_SPECIFIC_CLEARANCE'],
        stepLabel: 'NETWORK_STATUS_HOLD',
        provenanceLabel: OFFICIAL_HEDERA_STATUS_LABEL,
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      const statusDesc = statusResult.overallStatus
        ? `${statusResult.overallStatus.description} (${statusResult.missingEvidence})`
        : statusResult.missingEvidence;
      const meta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label: OFFICIAL_HEDERA_STATUS_LABEL,
        evidence_text: statusDesc,
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
      };
      saveWorkbenchMeta(dbPath, meta);
      return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta);
    }

    if (params.kind === 'new_hold') {
      const currentActive = parseIncidentList(existingMeta?.active_incident_ids_json);
      const nextActive = currentActive.includes('DEMO-INC-V1-003')
        ? currentActive
        : [...currentActive, 'DEMO-INC-V1-003'];
      const currentCleared = parseIncidentList(existingMeta?.cleared_incident_ids_json);
      const nextRevisions = {
        ...intent.incidentRevisions,
        'DEMO-INC-V1-003': Math.max(
          intent.incidentRevisions['DEMO-INC-V1-003'] ?? 0,
          1
        ),
      };
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
        state: 'HELD',
        activeIncidentId: 'DEMO-INC-V1-003',
        lastRevision: 1,
        incidentRevisions: nextRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: ['ACTIVE_INCIDENT_HOLD', 'NEW_HOLD_INVALIDATED_READINESS'],
        stepLabel: 'NEW_HOLD_DEMO_INC_V1_003',
        provenanceLabel: 'DEMO_ADAPTED_REPLAY',
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      const meta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label: 'DEMO_ADAPTED_REPLAY (DEMO-INC-V1-003 rev 1)',
        evidence_text:
          'New SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE slippage anomaly detected; swaps paused.',
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
        active_incident_ids_json: JSON.stringify(nextActive),
        cleared_incident_ids_json: JSON.stringify(currentCleared),
      };
      saveWorkbenchMeta(dbPath, meta);
      return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta, undefined, nowMs);
    }

    let resolvedNextRevisions: Record<string, number> | null = null;
    let resolvedNextCleared: string[] | null = null;
    let resolvedNextClearedEvidences: ClearedEvidenceEntry[] | null = null;

    if (
      params.kind === 'resolve_incident_1' ||
      params.kind === 'resolve_incident_2'
    ) {
      const targetIncidentId =
        params.kind === 'resolve_incident_1'
          ? 'DEMO-INC-V1-001'
          : 'DEMO-INC-V1-002';
      const incomingRev = params.revision ?? 2;
      const prevRev = intent.incidentRevisions[targetIncidentId] ?? 0;
      const currentActive = existingMeta?.active_incident_ids_json
        ? parseIncidentList(existingMeta.active_incident_ids_json)
        : intent.activeIncidentId
          ? [intent.activeIncidentId]
          : [];
      const currentCleared = parseIncidentList(
        existingMeta?.cleared_incident_ids_json
      );

      // Older or duplicate revision must NEVER clear an open incident or overwrite a valid READY_FOR_REVIEW.
      if (incomingRev <= prevRev) {
        const alreadyValidReady =
          intent.advisoryCleared &&
          intent.activeIncidentId === null &&
          intent.state !== 'HELD' &&
          computeStaleReason(intent, existingMeta, nowMs) === null;
        if (alreadyValidReady) {
          return toView(
            intent,
            store.getTimeline(WORKBENCH_INTENT_ID),
            existingMeta,
            {
              duplicateIgnored: true,
              errorReason: 'STALE_OR_DUPLICATE_REVISION',
            },
            nowMs
          );
        }
        const updated = store.transitionAndAppendTimeline({
          intentId: WORKBENCH_INTENT_ID,
          state: 'HELD',
          activeIncidentId: currentActive[0] ?? intent.activeIncidentId,
          lastRevision: intent.lastRevision,
          incidentRevisions: intent.incidentRevisions,
          advisoryCleared: false,
          clearanceEvidence: null,
          clearanceExpiresAtMs: null,
          reasons: [
            'STALE_OR_DUPLICATE_REVISION',
            `REVISION_${incomingRev}_NOT_NEWER_THAN_${prevRev}`,
          ],
          stepLabel: `${params.kind.toUpperCase()}_STALE_REV_IGNORED`,
          provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
          settlementMode: 'READ_ONLY_WORKBENCH',
          signingCalls: 0,
          broadcastCalls: 0,
          nowMs,
        });
        saveWorkbenchMeta(dbPath, {
          intent_id: WORKBENCH_INTENT_ID,
          source_label:
            existingMeta?.source_label ?? 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
          evidence_text: existingMeta?.evidence_text ?? null,
          expected_sauce_out: existingMeta?.expected_sauce_out ?? null,
          estimated_fee_hbar: existingMeta?.estimated_fee_hbar ?? null,
          quote_quoted_at_ms: existingMeta?.quote_quoted_at_ms ?? null,
          max_quote_age_ms: existingMeta?.max_quote_age_ms ?? null,
          active_incident_ids_json:
            existingMeta?.active_incident_ids_json ?? '[]',
          cleared_incident_ids_json:
            existingMeta?.cleared_incident_ids_json ?? '[]',
          cleared_evidences_json:
            existingMeta?.cleared_evidences_json ?? '[]',
        });
        return toView(
          updated,
          store.getTimeline(WORKBENCH_INTENT_ID),
          loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID),
          { errorReason: 'STALE_OR_DUPLICATE_REVISION' },
          nowMs
        );
      }

      const remainingActive = currentActive.filter(
        (id) => id !== targetIncidentId
      );
      const nextCleared = currentCleared.includes(targetIncidentId)
        ? currentCleared
        : [...currentCleared, targetIncidentId];
      const nextRevisions = {
        ...intent.incidentRevisions,
        [targetIncidentId]: incomingRev,
      };

      const evidenceText =
        targetIncidentId === 'DEMO-INC-V1-001'
          ? 'Resolved DEMO-INC-V1-001: SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swap routing restored.'
          : 'Resolved DEMO-INC-V1-002: Hedera Testnet relay congestion affecting 0.0.19264 swaps cleared.';

      const newClearedEntry: ClearedEvidenceEntry = {
        incidentId: targetIncidentId,
        revision: incomingRev,
        noticeId:
          targetIncidentId === 'DEMO-INC-V1-001'
            ? 'WORKBENCH-REPLAY-CLEARANCE-001'
            : 'WORKBENCH-REPLAY-CLEARANCE-002',
        sourceId: 'operator-reviewed',
        title:
          targetIncidentId === 'DEMO-INC-V1-001'
            ? 'Incident DEMO-INC-V1-001 resolved on SaucerSwap V1 Router'
            : 'Incident DEMO-INC-V1-002 testnet relay congestion cleared',
        citation: evidenceText,
      };
      const nextClearedEvidences = [
        ...parseClearedEvidences(existingMeta?.cleared_evidences_json).filter(
          (e) => e.incidentId !== targetIncidentId
        ),
        newClearedEntry,
      ];

      // If other incidents remain open, MUST stay HELD!
      if (remainingActive.length > 0) {
        const updated = store.transitionAndAppendTimeline({
          intentId: WORKBENCH_INTENT_ID,
          state: 'HELD',
          activeIncidentId: remainingActive[0],
          lastRevision: incomingRev,
          incidentRevisions: nextRevisions,
          advisoryCleared: false,
          clearanceEvidence: null,
          clearanceExpiresAtMs: null,
          reasons: [
            `CLEARED:${targetIncidentId}`,
            `OPEN_INCIDENTS_REMAINING:${remainingActive.join(',')}`,
          ],
          stepLabel: `CLEARED_${targetIncidentId}_STILL_HELD`,
          provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
          settlementMode: 'READ_ONLY_WORKBENCH',
          signingCalls: 0,
          broadcastCalls: 0,
          nowMs,
        });
        const meta: WorkbenchMetaRow = {
          intent_id: WORKBENCH_INTENT_ID,
          source_label: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
          evidence_text: `${evidenceText} Still held by: ${remainingActive.join(', ')}.`,
          expected_sauce_out: null,
          estimated_fee_hbar: null,
          quote_quoted_at_ms: null,
          max_quote_age_ms: null,
          active_incident_ids_json: JSON.stringify(remainingActive),
          cleared_incident_ids_json: JSON.stringify(nextCleared),
          cleared_evidences_json: JSON.stringify(nextClearedEvidences),
        };
        saveWorkbenchMeta(dbPath, meta);
        return toView(
          updated,
          store.getTimeline(WORKBENCH_INTENT_ID),
          loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID),
          undefined,
          nowMs
        );
      }

      // All open incidents cleared: keep pending clearances in memory until after
      // async Groq/quote/simulation completes and commit atomically via commitGuardedTransition.
      resolvedNextRevisions = nextRevisions;
      resolvedNextCleared = nextCleared;
      resolvedNextClearedEvidences = nextClearedEvidences;
    }

    // kind === 'operator_replay' (or final resolve_incident_1/2 with 0 remaining active incidents)
    const expectedCreatedAtMs = intent.createdAtMs;
    const expectedStateVersion = existingMeta?.state_version ?? 1;
    const pendingIncidentRevisions =
      resolvedNextRevisions ?? intent.incidentRevisions;
    const pendingClearedIncidents =
      resolvedNextCleared ??
      parseIncidentList(existingMeta?.cleared_incident_ids_json);
    const pendingClearedEvidences =
      resolvedNextClearedEvidences ??
      parseClearedEvidences(existingMeta?.cleared_evidences_json);

    const buildSupersededView = () => {
      const currentIntent = store.getIntent(WORKBENCH_INTENT_ID);
      const currentMeta = loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID);
      const currentTimeline = currentIntent
        ? store.getTimeline(WORKBENCH_INTENT_ID)
        : [];
      const reason =
        !currentIntent || currentIntent.createdAtMs !== expectedCreatedAtMs
          ? 'STALE_PURCHASE_SUPERSEDED'
          : 'ADVISORY_STATE_SUPERSEDED';
      return toView(
        currentIntent,
        currentTimeline,
        currentMeta,
        {
          superseded: true,
          stalePreflight: true,
          staleReason: reason,
          recoveryAction: WORKBENCH_RECOVERY_ACTION,
          errorReason: reason,
        },
        readNow()
      );
    };
    const staleIfAlreadyReady =
      intent.advisoryCleared && intent.activeIncidentId === null && intent.state !== 'HELD'
        ? computeStaleReason(intent, existingMeta, nowMs)
        : null;

    const isAlreadyReadyAtRev3 =
      intent.advisoryCleared &&
      intent.activeIncidentId === null &&
      intent.state !== 'HELD' &&
      (intent.incidentRevisions['DEMO-INC-V1-001'] ?? 0) === 3 &&
      staleIfAlreadyReady === null &&
      !params.simulateExpired &&
      !params.simulateFailure;

    if (isAlreadyReadyAtRev3) {
      return toView(
        intent,
        store.getTimeline(WORKBENCH_INTENT_ID),
        existingMeta,
        { duplicateIgnored: true },
        nowMs
      );
    }

    // Duplicate operator_replay must NEVER refresh expired evidence or reuse an old quote.
    if (
      params.simulateExpired ||
      nowMs >= intent.expiryMs ||
      (intent.advisoryCleared && staleIfAlreadyReady !== null)
    ) {
      const reason = params.simulateExpired
        ? 'CLEARANCE_EXPIRED'
        : staleIfAlreadyReady ?? 'INTENT_EXPIRED';
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId,
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: [reason],
        stepLabel: 'OPERATOR_REPLAY_EXPIRED_HOLD',
        provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      const meta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        evidence_text: 'Previous preflight expired — re-verification required.',
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
      };
      saveWorkbenchMeta(dbPath, meta);
      return toView(
        updated,
        store.getTimeline(WORKBENCH_INTENT_ID),
        meta,
        {
          stalePreflight: true,
          staleReason: reason,
          recoveryAction: WORKBENCH_RECOVERY_ACTION,
          errorReason: reason,
        },
        nowMs
      );
    }

    const clearanceNotice = buildOperatorReplayClearanceNotice(nowMs);
    const transport: ModelTransport = params.simulateFailure
      ? {
          async complete() {
            throw new GroqTransportError(
              'GROQ_RATE_LIMIT',
              'Simulated Groq API failure (HTTP 429) for workbench intent test'
            );
          },
        }
      : params.modelTransport ??
        new GroqModelTransport({
          model: process.env.GROQ_MODEL ?? GROQ_DEFAULT_MODEL,
        });

    const modelRes = await evaluateWithModelAdapter(
      {
        route: WORKBENCH_PINNED_ROUTE,
        notices: [clearanceNotice],
      },
      transport,
      { timeoutMs: 45_000 }
    );

    if (!modelRes.valid || modelRes.recommendation !== 'EXECUTE') {
      const reason = modelRes.validationError ?? 'MODEL_HOLD';
      const meta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        evidence_text: reason,
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
        active_incident_ids_json: existingMeta?.active_incident_ids_json ?? '[]',
        cleared_incident_ids_json: existingMeta?.cleared_incident_ids_json ?? '[]',
        cleared_evidences_json: existingMeta?.cleared_evidences_json ?? '[]',
      };
      const tx = commitGuardedTransition(dbPath, {
        expectedCreatedAtMs,
        expectedStateVersion,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId ?? 'DEMO-INC-V1-001',
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: [reason],
        stepLabel: 'OPERATOR_REPLAY_MODEL_HOLD',
        provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        nowMs: readNow(),
        meta,
      });
      if (!tx.committed) {
        return buildSupersededView();
      }
      return toView(
        store.getIntent(WORKBENCH_INTENT_ID),
        store.getTimeline(WORKBENCH_INTENT_ID),
        loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID),
        {
          modelUnavailable: !modelRes.valid,
          errorReason: reason,
        }
      );
    }

    const evalRes = evaluateAdvisoryState({
      occurrenceKey: WORKBENCH_INTENT_ID,
      evaluatedAtIso: new Date(nowMs).toISOString(),
      expiresAtIso: new Date(intent.expiryMs).toISOString(),
      staleAfterSeconds: 3600,
      route: WORKBENCH_PINNED_ROUTE,
      trustedSources: ['saucerswap-status-feed', 'operator-reviewed'],
      notices: [clearanceNotice],
    });

    if (evalRes.privateOutcome !== 'ELIGIBLE_UNDER_POLICY') {
      const fallbackMeta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label:
          existingMeta?.source_label ?? 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        evidence_text: existingMeta?.evidence_text ?? null,
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
        active_incident_ids_json: existingMeta?.active_incident_ids_json ?? '[]',
        cleared_incident_ids_json: existingMeta?.cleared_incident_ids_json ?? '[]',
        cleared_evidences_json: existingMeta?.cleared_evidences_json ?? '[]',
      };
      const tx = commitGuardedTransition(dbPath, {
        expectedCreatedAtMs,
        expectedStateVersion,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId ?? 'DEMO-INC-V1-001',
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: evalRes.reasonCodes,
        stepLabel: 'OPERATOR_REPLAY_POLICY_HOLD',
        provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        nowMs: readNow(),
        meta: fallbackMeta,
      });
      if (!tx.committed) {
        return buildSupersededView();
      }
      return toView(
        store.getIntent(WORKBENCH_INTENT_ID),
        store.getTimeline(WORKBENCH_INTENT_ID),
        loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID)
      );
    }

    const conversion = convertHbarAmount(FIXED_SMOKE_INPUT_HBAR);
    let quote: QuoteResult;
    let simulation: SimulationResult;
    try {
      const client =
        !params.quoteFetcher || !params.simulator
          ? createHederaTestnetClient()
          : null;
      quote = params.quoteFetcher
        ? await params.quoteFetcher()
        : await fetchVerifiedQuote(client!, conversion.tinybarsQuoteUnits);
      const minOut = calculateMinOut(
        quote.expectedSauceOut,
        DEFAULT_SLIPPAGE_BPS
      );
      const deadlineUnix = BigInt(
        Math.floor(nowMs / 1000) + DEFAULT_DEADLINE_SECONDS
      );
      simulation = params.simulator
        ? await params.simulator({ minOut, deadlineUnix })
        : await simulateSwapReadOnly(client!, {
            account: WORKBENCH_RECIPIENT_EVM,
            recipient: WORKBENCH_RECIPIENT_EVM,
            weibarsTxValue: conversion.weibarsTxValue,
            minOut,
            deadlineUnix,
          });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const fallbackMeta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label:
          existingMeta?.source_label ?? 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        evidence_text: existingMeta?.evidence_text ?? null,
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
        active_incident_ids_json: existingMeta?.active_incident_ids_json ?? '[]',
        cleared_incident_ids_json: existingMeta?.cleared_incident_ids_json ?? '[]',
        cleared_evidences_json: existingMeta?.cleared_evidences_json ?? '[]',
      };
      const tx = commitGuardedTransition(dbPath, {
        expectedCreatedAtMs,
        expectedStateVersion,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId ?? 'DEMO-INC-V1-001',
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: [`QUOTE_OR_SIMULATION_FAILED: ${reason}`],
        stepLabel: 'OPERATOR_REPLAY_PREFLIGHT_HOLD',
        provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        nowMs: readNow(),
        meta: fallbackMeta,
      });
      if (!tx.committed) {
        return buildSupersededView();
      }
      return toView(
        store.getIntent(WORKBENCH_INTENT_ID),
        store.getTimeline(WORKBENCH_INTENT_ID),
        loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID),
        { errorReason: reason }
      );
    }

    const feeCeilingWei = parseDecimalToUnits(WORKBENCH_FEE_CEILING_HBAR, 18);
    const estimatedFeeWei = BigInt(simulation.estimatedFeeWeibars ?? '0');
    if (!simulation.succeeded || estimatedFeeWei > feeCeilingWei) {
      const reason = !simulation.succeeded
        ? `SIMULATION_FAILED: ${simulation.reason}`
        : 'FEE_CEILING_EXCEEDED';
      const fallbackMeta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label:
          existingMeta?.source_label ?? 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        evidence_text: existingMeta?.evidence_text ?? null,
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
        active_incident_ids_json: existingMeta?.active_incident_ids_json ?? '[]',
        cleared_incident_ids_json: existingMeta?.cleared_incident_ids_json ?? '[]',
        cleared_evidences_json: existingMeta?.cleared_evidences_json ?? '[]',
      };
      const tx = commitGuardedTransition(dbPath, {
        expectedCreatedAtMs,
        expectedStateVersion,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId ?? 'DEMO-INC-V1-001',
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: [reason],
        stepLabel: 'OPERATOR_REPLAY_PREFLIGHT_HOLD',
        provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        nowMs: readNow(),
        meta: fallbackMeta,
      });
      if (!tx.committed) {
        return buildSupersededView();
      }
      return toView(
        store.getIntent(WORKBENCH_INTENT_ID),
        store.getTimeline(WORKBENCH_INTENT_ID),
        loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID),
        { errorReason: reason }
      );
    }

    const postAsyncNowMs = readNow();
    const clearanceExpiresAtMs = nowMs + WORKBENCH_CLEARANCE_TTL_MS;
    const inFlightStaleReason =
      postAsyncNowMs >= intent.expiryMs
        ? 'INTENT_EXPIRED'
        : postAsyncNowMs >= clearanceExpiresAtMs
          ? 'CLEARANCE_EXPIRED'
          : quote.quotedAtMs > postAsyncNowMs ||
              postAsyncNowMs - quote.quotedAtMs > WORKBENCH_MAX_QUOTE_AGE_MS
            ? 'QUOTE_EXPIRED'
            : null;

    if (inFlightStaleReason !== null) {
      const meta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        evidence_text: 'Preflight expired while evaluating — not marked ready.',
        expected_sauce_out: null,
        estimated_fee_hbar: null,
        quote_quoted_at_ms: null,
        max_quote_age_ms: null,
        active_incident_ids_json: existingMeta?.active_incident_ids_json ?? '[]',
        cleared_incident_ids_json: existingMeta?.cleared_incident_ids_json ?? '[]',
        cleared_evidences_json: existingMeta?.cleared_evidences_json ?? '[]',
      };
      const tx = commitGuardedTransition(dbPath, {
        expectedCreatedAtMs,
        expectedStateVersion,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId ?? 'DEMO-INC-V1-001',
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: [inFlightStaleReason],
        stepLabel: 'OPERATOR_REPLAY_INFLIGHT_EXPIRED_HOLD',
        provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        nowMs: postAsyncNowMs,
        meta,
      });
      if (!tx.committed) {
        return buildSupersededView();
      }
      return toView(
        store.getIntent(WORKBENCH_INTENT_ID),
        store.getTimeline(WORKBENCH_INTENT_ID),
        loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID),
        {
          stalePreflight: true,
          staleReason: inFlightStaleReason,
          recoveryAction: WORKBENCH_RECOVERY_ACTION,
          errorReason: inFlightStaleReason,
        },
        postAsyncNowMs
      );
    }

    const expectedSauceOut = `${formatUnits(quote.expectedSauceOut, SAUCE_TOKEN.decimals)} SAUCE`;
    const estimatedFeeHbar = `${simulation.estimatedFeeHbar ?? '0'} HBAR`;
    const citation =
      modelRes.parsed?.supportingText[0] ?? clearanceNotice.body;

    const isMultiResolve =
      params.kind === 'resolve_incident_1' ||
      params.kind === 'resolve_incident_2';
    const finalCleared =
      isMultiResolve && pendingClearedIncidents.length > 0
        ? pendingClearedIncidents
        : ['DEMO-INC-V1-001'];
    const finalRevisions = isMultiResolve
      ? pendingIncidentRevisions
      : {
          ...pendingIncidentRevisions,
          'DEMO-INC-V1-001': 3,
        };
    const finalLastRevision = isMultiResolve ? 2 : 3;
    const finalClearedEvidences: ClearedEvidenceEntry[] =
      isMultiResolve && pendingClearedEvidences.length > 0
        ? pendingClearedEvidences
        : [
            {
              incidentId: 'DEMO-INC-V1-001',
              revision: 3,
              noticeId: clearanceNotice.noticeId,
              sourceId: 'operator-reviewed',
              title: clearanceNotice.title,
              citation,
            },
          ];
    const finalNoticeIds = [
      ...new Set([
        ...finalClearedEvidences.map((e) => e.noticeId),
        clearanceNotice.noticeId,
      ]),
    ];
    const combinedEvidenceText =
      finalClearedEvidences.length > 1
        ? finalClearedEvidences
            .map((e) => `${e.incidentId} (rev ${e.revision}): ${e.citation}`)
            .join(' | ')
        : citation;

    const meta: WorkbenchMetaRow = {
      intent_id: WORKBENCH_INTENT_ID,
      source_label: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
      evidence_text: combinedEvidenceText,
      expected_sauce_out: expectedSauceOut,
      estimated_fee_hbar: estimatedFeeHbar,
      quote_quoted_at_ms: quote.quotedAtMs,
      max_quote_age_ms: WORKBENCH_MAX_QUOTE_AGE_MS,
      active_incident_ids_json: JSON.stringify([]),
      cleared_incident_ids_json: JSON.stringify(finalCleared),
      cleared_evidences_json: JSON.stringify(finalClearedEvidences),
    };

    const tx = commitGuardedTransition(dbPath, {
      expectedCreatedAtMs,
      expectedStateVersion,
      state: 'CREATED',
      activeIncidentId: null,
      lastRevision: finalLastRevision,
      incidentRevisions: finalRevisions,
      advisoryCleared: true,
      clearanceEvidence: {
        clearedIncidentIds: finalCleared,
        noticeIds: finalNoticeIds,
        revisions: finalRevisions,
        clearedAtMs: postAsyncNowMs,
      },
      clearanceExpiresAtMs,
      reasons: ['EXPLICIT_MATCHING_CLEARANCE', 'READY_FOR_REVIEW'],
      stepLabel: 'OPERATOR_REPLAY_READY_FOR_REVIEW',
      provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
      nowMs: postAsyncNowMs,
      meta,
    });
    if (!tx.committed) {
      return buildSupersededView();
    }

    return toView(
      store.getIntent(WORKBENCH_INTENT_ID),
      store.getTimeline(WORKBENCH_INTENT_ID),
      loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID),
      undefined,
      postAsyncNowMs
    );
  } finally {
    store.close();
  }
}
