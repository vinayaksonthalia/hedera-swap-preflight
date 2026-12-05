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

export interface IntentRecord {
  intentId: string;
  route: RouteIdentity;
  amountHbar: string;
  recipient: string;
  feeLimitHbar: string;
  expiryMs: number;
  state: IntentState;
  activeIncidentId: string | null;
  lastRevision: number | null;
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
  active_incident_id: string | null;
  last_revision: number | null;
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
    activeIncidentId: row.active_incident_id,
    lastRevision: row.last_revision,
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
        active_incident_id TEXT,
        last_revision INTEGER,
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
            state, active_incident_id, last_revision, policy_reasons_json,
            tx_hash, nonce, created_at_ms, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, 'CREATED', NULL, NULL, '[]', NULL, NULL, ?, ?)`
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
    activeIncidentId: string | null;
    lastRevision: number | null;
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

      this.db
        .prepare(
          `UPDATE intents
           SET state = ?, active_incident_id = ?, last_revision = ?,
               policy_reasons_json = ?, tx_hash = ?, nonce = ?, updated_at_ms = ?
           WHERE intent_id = ?`
        )
        .run(
          params.state,
          params.activeIncidentId,
          params.lastRevision,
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
  nowMs?: number;
}

export type IntentStepStatus =
  | 'HELD'
  | 'CONFIRMED'
  | 'EXPIRED_BLOCKED'
  | 'ALREADY_CONFIRMED';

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

  constructor(
    private readonly store: IntentStore,
    private readonly signer: SwapSigner,
    private readonly submitter: SwapSubmitter,
    options?: {
      trustedSources?: readonly string[];
      staleAfterSeconds?: number;
      maxQuoteAgeMs?: number;
    }
  ) {
    this.trustedSources = options?.trustedSources ?? [
      'demo-replay-saucerswap-feed',
    ];
    this.staleAfterSeconds = options?.staleAfterSeconds ?? 3600;
    this.maxQuoteAgeMs = options?.maxQuoteAgeMs ?? 30_000;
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
    const nowMs = params.nowMs ?? Date.now();
    const intent = this.store.getIntent(intentId);
    if (!intent) {
      throw new Error(`Intent not found: ${intentId}`);
    }

    if (intent.state === 'CONFIRMED') {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'CONFIRMED',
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

    const evalResult = evaluateAdvisoryState({
      occurrenceKey: intent.intentId,
      evaluatedAtIso: new Date(nowMs).toISOString(),
      expiresAtIso: new Date(intent.expiryMs).toISOString(),
      staleAfterSeconds: params.staleAfterSeconds ?? this.staleAfterSeconds,
      route: intent.route,
      trustedSources: params.trustedSources ?? this.trustedSources,
      notices: params.notices,
    });

    const activeIncidentId =
      evalResult.activeIncidentIds[0] ??
      evalResult.unresolvedIncidentIds[0] ??
      null;
    const maxRevision =
      params.notices.length > 0
        ? Math.max(...params.notices.map((n) => n.revision))
        : intent.lastRevision;

    if (
      evalResult.privateOutcome === 'HOLD' ||
      evalResult.privateOutcome === 'REVIEW' ||
      params.modelDecision.recommendation === 'HOLD'
    ) {
      const reasons = [...evalResult.reasonCodes];
      if (params.modelDecision.recommendation === 'HOLD') {
        reasons.push(params.modelDecision.reason ?? 'MODEL_HOLD');
      }
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'HELD',
        activeIncidentId,
        lastRevision: maxRevision,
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

    const amountWeibars = convertHbarAmount(
      intent.amountHbar
    ).weibarsTxValue.toString();
    const signedTx = await this.signer.signSwap({
      occurrenceKey: intent.intentId,
      mandateId: intent.intentId,
      amountWeibars,
      minOutUnits: params.quote.minOutUnits,
      expiryMs: intent.expiryMs,
    });

    const broadcastRes = await this.submitter.broadcast({
      txHash: signedTx.txHash,
      nonce: signedTx.nonce,
      signedPayload: signedTx.signedPayload,
    });

    if (
      broadcastRes.status === 'CONFIRMED' &&
      BigInt(broadcastRes.sauceDeltaUnits) >= BigInt(params.quote.minOutUnits)
    ) {
      const updated = this.store.transitionAndAppendTimeline({
        intentId,
        state: 'CONFIRMED',
        activeIncidentId: null,
        lastRevision: maxRevision,
        reasons: [...evalResult.reasonCodes, 'MOCK_SETTLEMENT_CONFIRMED'],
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
}
