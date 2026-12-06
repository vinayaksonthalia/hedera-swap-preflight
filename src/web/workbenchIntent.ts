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

export interface WorkbenchIntentView {
  intentId: string;
  status: WorkbenchIntentStatus;
  source: string;
  scope: string;
  evidence: string | null;
  expiryIso: string | null;
  expectedSauceOut: string | null;
  estimatedFeeHbar: string | null;
  txHash: null;
  activeIncidentId: string | null;
  advisoryCleared: boolean;
  clearanceExpiresAtMs: number | null;
  duplicateIgnored?: boolean;
  modelUnavailable?: boolean;
  errorReason?: string | null;
  timeline: IntentTimelineEntry[];
}

export type WorkbenchUpdateKind =
  | 'empty'
  | 'pasted'
  | 'network'
  | 'operator_replay';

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
}

function saveWorkbenchMeta(
  dbPath: string,
  meta: WorkbenchMetaRow
): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workbench_intent_meta (
        intent_id TEXT PRIMARY KEY,
        source_label TEXT NOT NULL,
        evidence_text TEXT,
        expected_sauce_out TEXT,
        estimated_fee_hbar TEXT
      );
    `);
    db.prepare(
      `INSERT INTO workbench_intent_meta (
        intent_id, source_label, evidence_text, expected_sauce_out, estimated_fee_hbar
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(intent_id) DO UPDATE SET
        source_label = excluded.source_label,
        evidence_text = excluded.evidence_text,
        expected_sauce_out = excluded.expected_sauce_out,
        estimated_fee_hbar = excluded.estimated_fee_hbar`
    ).run(
      meta.intent_id,
      meta.source_label,
      meta.evidence_text,
      meta.expected_sauce_out,
      meta.estimated_fee_hbar
    );
  } finally {
    db.close();
  }
}

function loadWorkbenchMeta(
  dbPath: string,
  intentId: string
): WorkbenchMetaRow | null {
  if (!fs.existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath);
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

function toView(
  intent: IntentRecord | null,
  timeline: IntentTimelineEntry[],
  meta: WorkbenchMetaRow | null,
  overrides?: {
    duplicateIgnored?: boolean;
    modelUnavailable?: boolean;
    errorReason?: string | null;
  }
): WorkbenchIntentView {
  if (!intent) {
    return {
      intentId: WORKBENCH_INTENT_ID,
      status: 'NOT_STARTED',
      source: 'None',
      scope: WORKBENCH_SCOPE_LABEL,
      evidence: null,
      expiryIso: null,
      expectedSauceOut: null,
      estimatedFeeHbar: null,
      txHash: null,
      activeIncidentId: null,
      advisoryCleared: false,
      clearanceExpiresAtMs: null,
      timeline: [],
    };
  }

  const ready =
    intent.advisoryCleared &&
    intent.activeIncidentId === null &&
    intent.state !== 'HELD';

  return {
    intentId: intent.intentId,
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
    advisoryCleared: intent.advisoryCleared,
    clearanceExpiresAtMs: intent.clearanceExpiresAtMs,
    duplicateIgnored: overrides?.duplicateIgnored,
    modelUnavailable: overrides?.modelUnavailable,
    errorReason: overrides?.errorReason ?? null,
    timeline,
  };
}

export function getWorkbenchIntentView(
  dbPath: string = WORKBENCH_INTENT_DB_PATH
): WorkbenchIntentView {
  if (!fs.existsSync(dbPath)) {
    return toView(null, [], null);
  }
  const store = new IntentStore(dbPath);
  try {
    const intent = store.getIntent(WORKBENCH_INTENT_ID);
    const timeline = intent ? store.getTimeline(WORKBENCH_INTENT_ID) : [];
    const meta = loadWorkbenchMeta(dbPath, WORKBENCH_INTENT_ID);
    return toView(intent, timeline, meta);
  } finally {
    store.close();
  }
}

export function startWorkbenchDemoIntent(
  dbPath: string = WORKBENCH_INTENT_DB_PATH,
  nowMs: number = Date.now()
): WorkbenchIntentView {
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
    const expiryMs = nowMs + 30 * 60_000;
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
    };
    saveWorkbenchMeta(dbPath, meta);

    return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta);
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
    ttlMs?: number;
    nowMs?: number;
    simulateFailure?: boolean;
  } & WorkbenchIntentDependencies
): Promise<WorkbenchIntentView> {
  const dbPath = params.dbPath ?? WORKBENCH_INTENT_DB_PATH;
  const nowMs = params.nowMs ?? Date.now();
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
      };
      saveWorkbenchMeta(dbPath, meta);
      return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta);
    }

    // kind === 'operator_replay'
    const ttlMs = params.ttlMs ?? 300_000;
    const isAlreadyReadyAtRev3 =
      intent.advisoryCleared &&
      intent.activeIncidentId === null &&
      intent.state !== 'HELD' &&
      (intent.incidentRevisions['DEMO-INC-V1-001'] ?? 0) === 3 &&
      intent.clearanceExpiresAtMs !== null &&
      nowMs < intent.clearanceExpiresAtMs &&
      ttlMs > 0 &&
      !params.simulateFailure;

    if (isAlreadyReadyAtRev3) {
      return toView(
        intent,
        store.getTimeline(WORKBENCH_INTENT_ID),
        existingMeta,
        { duplicateIgnored: true }
      );
    }

    if (
      ttlMs <= 0 ||
      (intent.clearanceExpiresAtMs !== null &&
        nowMs >= intent.clearanceExpiresAtMs &&
        params.ttlMs === undefined)
    ) {
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
        state: 'HELD',
        activeIncidentId: intent.activeIncidentId,
        lastRevision: intent.lastRevision,
        incidentRevisions: intent.incidentRevisions,
        advisoryCleared: false,
        clearanceEvidence: null,
        clearanceExpiresAtMs: null,
        reasons: ['CLEARANCE_EXPIRED'],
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
        evidence_text: 'Clearance TTL expired — re-verification required.',
        expected_sauce_out: null,
        estimated_fee_hbar: null,
      };
      saveWorkbenchMeta(dbPath, meta);
      return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta, {
        errorReason: 'CLEARANCE_EXPIRED',
      });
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
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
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
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      const meta: WorkbenchMetaRow = {
        intent_id: WORKBENCH_INTENT_ID,
        source_label: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        evidence_text: reason,
        expected_sauce_out: null,
        estimated_fee_hbar: null,
      };
      saveWorkbenchMeta(dbPath, meta);
      return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta, {
        modelUnavailable: !modelRes.valid,
        errorReason: reason,
      });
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
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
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
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return toView(
        updated,
        store.getTimeline(WORKBENCH_INTENT_ID),
        existingMeta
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
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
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
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), existingMeta, {
        errorReason: reason,
      });
    }

    const feeCeilingWei = parseDecimalToUnits(WORKBENCH_FEE_CEILING_HBAR, 18);
    const estimatedFeeWei = BigInt(simulation.estimatedFeeWeibars ?? '0');
    if (!simulation.succeeded || estimatedFeeWei > feeCeilingWei) {
      const reason = !simulation.succeeded
        ? `SIMULATION_FAILED: ${simulation.reason}`
        : 'FEE_CEILING_EXCEEDED';
      const updated = store.transitionAndAppendTimeline({
        intentId: WORKBENCH_INTENT_ID,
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
        settlementMode: 'READ_ONLY_WORKBENCH',
        signingCalls: 0,
        broadcastCalls: 0,
        nowMs,
      });
      return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), existingMeta, {
        errorReason: reason,
      });
    }

    const clearanceExpiresAtMs = nowMs + ttlMs;
    const expectedSauceOut = `${formatUnits(quote.expectedSauceOut, SAUCE_TOKEN.decimals)} SAUCE`;
    const estimatedFeeHbar = `${simulation.estimatedFeeHbar ?? '0'} HBAR`;
    const citation =
      modelRes.parsed?.supportingText[0] ?? clearanceNotice.body;

    const updated = store.transitionAndAppendTimeline({
      intentId: WORKBENCH_INTENT_ID,
      state: 'CREATED',
      activeIncidentId: null,
      lastRevision: 3,
      incidentRevisions: {
        ...intent.incidentRevisions,
        'DEMO-INC-V1-001': 3,
      },
      advisoryCleared: true,
      clearanceEvidence: {
        clearedIncidentIds: ['DEMO-INC-V1-001'],
        noticeIds: [clearanceNotice.noticeId],
        revisions: { 'DEMO-INC-V1-001': 3 },
        clearedAtMs: nowMs,
      },
      clearanceExpiresAtMs,
      reasons: ['EXPLICIT_MATCHING_CLEARANCE', 'READY_FOR_REVIEW'],
      stepLabel: 'OPERATOR_REPLAY_READY_FOR_REVIEW',
      provenanceLabel: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
      settlementMode: 'READ_ONLY_WORKBENCH',
      signingCalls: 0,
      broadcastCalls: 0,
      nowMs,
    });

    const meta: WorkbenchMetaRow = {
      intent_id: WORKBENCH_INTENT_ID,
      source_label: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
      evidence_text: citation,
      expected_sauce_out: expectedSauceOut,
      estimated_fee_hbar: estimatedFeeHbar,
    };
    saveWorkbenchMeta(dbPath, meta);

    return toView(updated, store.getTimeline(WORKBENCH_INTENT_ID), meta);
  } finally {
    store.close();
  }
}
