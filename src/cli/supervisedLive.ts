import fs from 'node:fs';
import { parseDecimalToUnits } from '../preflight/units.js';
import {
  auditEventKey, buildHoldAuditPayload, canonicalRevisionsJson, loadWorkbenchPurchaseForSettlement,
  parseConsensusTimestampNs, sha256Hex, SUPERVISED_PAYER_ACCOUNT_ID, SUPERVISED_TOPIC_ID,
  SUPERVISED_SWAP_FEE_CEILING_HBAR, SUPERVISED_TOTAL_MAX_DEBIT_HBAR, SupervisedSettlementOrchestrator,
  type SupervisedHcsSubmitter, type SupervisedSwapSigner, type SupervisedAuditEventRecord, type WorkbenchPurchaseSettlementSnapshot,
} from '../testnet/supervisedSettlement.js';
import { createSupervisedLiveAdapters, type SupervisedLiveAdapters } from '../testnet/supervisedLiveAdapters.js';

export type LiveAction = 'publish-hold' | 'settle' | 'recover-audit';
export const LIVE_LEDGER = '.supervised-testnet.sqlite';
const QUOTE_MAX_AGE_MS = 30_000;

export function proposedLiveHold(snapshot: WorkbenchPurchaseSettlementSnapshot) {
  return buildHoldAuditPayload({
    ...snapshot,
    purchaseCreatedAtMs: snapshot.createdAtMs,
    holdStateVersion: snapshot.stateVersion,
  });
}

export function settlementApproval(snapshot: WorkbenchPurchaseSettlementSnapshot, minOutUnits: string) {
  return sha256Hex(JSON.stringify({
    intentId: snapshot.intentId,
    generation: snapshot.createdAtMs,
    stateVersion: snapshot.stateVersion,
    revisions: canonicalRevisionsJson(snapshot.revisions),
    evidenceDigest: snapshot.evidenceDigest,
    approvalExpiryMs: snapshot.clearanceExpiryMs,
    intentExpiryMs: snapshot.expiryMs,
    minOutUnits,
  }));
}

export interface LiveCliDependencies {
  adapters?: SupervisedLiveAdapters;
  ledgerPath?: string;
  now?: () => number;
}

export async function runSupervisedLive(options: {
  action: LiveAction; dbPath: string; intentId: string; confirm?: string;
  maxDebit?: string; approval?: string; minOut?: string; generation?: string;
}, deps: LiveCliDependencies = {}) {
  const { action, intentId } = options;
  const mode = 'LIVE' as const;
  const output = { mode, action, intentId, maximumDebitHbar: SUPERVISED_TOTAL_MAX_DEBIT_HBAR };
  const blocked = (reason: string) => ({ ok: false, output: { ...output, status: 'BLOCKED', reason } });
  const result = <T extends { status: string }>(value: T) => ({
    ok: value.status === 'CONFIRMED', output: { ...output, ...value },
  });
  if (options.confirm !== action) return blocked('EXPLICIT_ACTION_CONFIRMATION_REQUIRED');
  if (!options.maxDebit || !/^2\.70{0,7}$/.test(options.maxDebit)) return blocked('EXACT_2_7_HBAR_BUDGET_APPROVAL_REQUIRED');
  if (options.generation === undefined || !/^[1-9]\d*$/.test(options.generation) ||
    !Number.isSafeInteger(Number(options.generation))) return blocked('EXACT_PURCHASE_GENERATION_REQUIRED');

  const purchaseCreatedAtMs = Number(options.generation);
  const ledgerPath = deps.ledgerPath ?? LIVE_LEDGER;
  const now = deps.now ?? Date.now;
  const load = () => fs.existsSync(options.dbPath)
    ? loadWorkbenchPurchaseForSettlement(options.dbPath, intentId) : null;
  const snapshot = action === 'recover-audit' ? null : load();
  if (action !== 'recover-audit' && (!snapshot || snapshot.createdAtMs !== purchaseCreatedAtMs || !snapshot.routeValid)) {
    return blocked('PINNED_PURCHASE_GENERATION_REQUIRED');
  }
  if (action !== 'publish-hold' && !fs.existsSync(ledgerPath)) return blocked('LIVE_HOLD_NOT_MIRROR_CONFIRMED');
  if (fs.existsSync(ledgerPath) && fs.existsSync(options.dbPath)) {
    const ledgerFile = fs.statSync(ledgerPath);
    const workbenchFile = fs.statSync(options.dbPath);
    if (ledgerFile.dev === workbenchFile.dev && ledgerFile.ino === workbenchFile.ino) {
      return blocked('SEPARATE_LIVE_LEDGER_REQUIRED');
    }
  }

  const adapters = deps.adapters ?? createSupervisedLiveAdapters();
  const hcs: SupervisedHcsSubmitter = {
    ...adapters.hcs,
    submit: async (request) => {
      // The persisted transaction identity is authoritative even if submit throws.
      await adapters.hcs.submit(request).catch(() => {});
      return { status: 'UNCERTAIN', error: 'MIRROR_CONFIRMATION_REQUIRED' };
    },
  };
  const common = { intentId, purchaseCreatedAtMs, mode };
  const holdKey = auditEventKey(intentId, 'HOLD', purchaseCreatedAtMs, mode);
  const settledKey = auditEventKey(intentId, 'SETTLED', purchaseCreatedAtMs, mode);
  const approvalId = holdKey + ':approval';
  const orch = new SupervisedSettlementOrchestrator(ledgerPath);

  async function mirrorMatches(hold: SupervisedAuditEventRecord | null) {
    if (!hold?.txId || hold.mode !== mode || hold.state !== 'CONFIRMED' ||
      sha256Hex(hold.payloadJson) !== hold.payloadSha256) return false;
    const confirm = await adapters.hcs.reconcile({
      topicId: SUPERVISED_TOPIC_ID, txId: hold.txId, payloadSha256: hold.payloadSha256,
    });
    return confirm.found && confirm.sequenceNumber === hold.sequenceNumber &&
      confirm.consensusTimestamp === hold.consensusTimestamp &&
      parseConsensusTimestampNs(confirm.consensusTimestamp) !== null;
  }

  async function keysReady() {
    const keys = await adapters.checkKeys();
    return keys.payerKey === 'MATCH' && keys.payerEvmAddress === 'MATCH' &&
      keys.hcsSubmitKey === 'MATCH' && keys.immutableTopicWithoutCustomFees;
  }

  function checkClearance(minOut: string, approval: string) {
    const current = load();
    if (!current || current.createdAtMs !== purchaseCreatedAtMs || !current.routeValid ||
      current.state !== 'CREATED' || !current.advisoryCleared || current.activeIncidentIds.length ||
      !current.clearedIncidentIds.includes('DEMO-INC-V1-001') || !current.clearedIncidentIds.includes('DEMO-INC-V1-002') ||
      current.clearanceExpiryMs === null || now() >= Math.min(current.expiryMs, current.clearanceExpiryMs) ||
      settlementApproval(current, minOut) !== approval) {
      throw new Error('APPROVAL_SUPERSEDED');
    }
    return current;
  }

  try {
    if (action === 'publish-hold' && snapshot) {
      const hash = sha256Hex(JSON.stringify(proposedLiveHold(snapshot)));
      const existing = orch.getAuditEvent(holdKey);
      if (options.approval !== hash || (existing && existing.payloadSha256 !== hash)) {
        return blocked('HOLD_SNAPSHOT_APPROVAL_MISMATCH');
      }
      if (!existing) {
        if (snapshot.state !== 'HELD' || snapshot.advisoryCleared || now() >= snapshot.expiryMs ||
          !snapshot.clearedIncidentIds.includes('DEMO-INC-V1-001') ||
          !snapshot.activeIncidentIds.includes('DEMO-INC-V1-002')) return blocked('HOLD_PRECONDITION_FAILED');
        if (!(await keysReady())) return blocked('KEY_OR_TOPIC_CHECK_FAILED');
      }
      const current = load();
      if (!current || (!existing && (current.state !== 'HELD' || now() >= current.expiryMs || !current.routeValid)) ||
        hash !== sha256Hex(JSON.stringify(proposedLiveHold(current)))) {
        return blocked('HOLD_SNAPSHOT_APPROVAL_MISMATCH');
      }
      if (!orch.bindLiveBudget(intentId, purchaseCreatedAtMs, options.maxDebit)) return blocked('LIVE_BUDGET_ALREADY_RESERVED');
      return result(await orch.prepareHoldAudit(intentId, {
        ...snapshot, ...common, holdStateVersion: snapshot.stateVersion,
        hcsSubmitter: hcs,
      }));
    }

    if (action === 'recover-audit' && orch.getAuditEvent(settledKey)) {
      return result(await orch.recoverAuditOnly({ ...common, hcsSubmitter: hcs }));
    }

    let hold = orch.getAuditEvent(holdKey);
    if (!hold) return blocked('LIVE_HOLD_NOT_MIRROR_CONFIRMED');
    const holdSnapshot = JSON.parse(hold.payloadJson);
    if (holdSnapshot.purchaseCreatedAtMs !== purchaseCreatedAtMs ||
      !Number.isSafeInteger(holdSnapshot.holdStateVersion) ||
      holdSnapshot.provenance !== 'DEMO_ADAPTED_REPLAY') return blocked('LIVE_HOLD_SNAPSHOT_MISMATCH');
    if (hold.state !== 'CONFIRMED') {
      // Existing attempt only. The reconcile-only facade cannot create another HOLD.
      const reconciled = await orch.prepareHoldAudit(intentId, {
        ...common, revisions: {}, clearedIncidentIds: [], activeIncidentIds: [], evidenceDigest: '',
        hcsSubmitter: { ...adapters.hcs, prepareTxId: neverWrite, submit: neverWrite },
      });
      if (reconciled.status !== 'CONFIRMED') return result(reconciled);
      hold = reconciled.event;
    }
    if (!(await mirrorMatches(hold))) return blocked('LIVE_HOLD_NOT_MIRROR_CONFIRMED');
    if (!orch.bindLiveBudget(intentId, purchaseCreatedAtMs, options.maxDebit)) return blocked('LIVE_BUDGET_ALREADY_RESERVED');

    const existingSwap = orch.getSwap(intentId, purchaseCreatedAtMs, mode);
    let approved = orch.getApproval(approvalId);
    let signer: SupervisedSwapSigner = { sign: neverWrite };
    let quotedAtMs = now();
    let gasHbar = '0';
    let beforeBroadcast = () => ['RECONCILIATION_ONLY'];
    if (action === 'settle') {
      if (existingSwap) return blocked('USE_AUDIT_RECOVERY_FOR_EXISTING_SWAP');
      const minOut = options.minOut;
      if (!minOut || !/^[1-9]\d{0,18}$/.test(minOut) || !options.approval) return blocked('EXPLICIT_MIN_OUT_AND_APPROVAL_REQUIRED');
      const token = options.approval;
      const current = checkClearance(minOut, token);
      if (current.stateVersion <= holdSnapshot.holdStateVersion ||
        Object.entries(holdSnapshot.revisions as Record<string, number>).some(([id, revision]) =>
          (current.revisions[id] ?? 0) < revision) ||
        holdSnapshot.activeIncidentIds.some((id: string) =>
          !current.clearedIncidentIds.includes(id) || current.revisions[id] <= holdSnapshot.revisions[id])) {
        return blocked('LATER_CLEARANCE_REQUIRED');
      }
      if (!(await keysReady())) return blocked('KEY_OR_TOPIC_CHECK_FAILED');
      const expiryMs = Math.min(current.expiryMs, current.clearanceExpiryMs!);
      const ensureCurrent = () => {
        checkClearance(minOut, token);
        if (now() >= Math.floor(expiryMs / 1000) * 1000 || now() < quotedAtMs ||
          now() - quotedAtMs > QUOTE_MAX_AGE_MS) throw new Error('QUOTE_EXPIRED');
      };
      const prepared = await adapters.prepareSwap({ minOutUnits: minOut, expiryMs, beforeSign: ensureCurrent });
      quotedAtMs = prepared.quotedAtMs;
      gasHbar = prepared.maximumGasHbar;
      const gas = parseDecimalToUnits(gasHbar, 18);
      if (gas <= 0n || gas > parseDecimalToUnits(SUPERVISED_SWAP_FEE_CEILING_HBAR, 18)) {
        return blocked('SWAP_GAS_CAP_EXCEEDED');
      }
      ensureCurrent();
      if (approved) return blocked('APPROVAL_ALREADY_RESERVED');
      approved = orch.grantSingleUseApproval({
        ...common, approvalId, revisions: current.revisions, quoteExpiryMs: expiryMs, minOutUnits: minOut,
        stateVersion: current.stateVersion, evidenceDigest: current.evidenceDigest,
      });
      signer = { sign: async (params) => {
        ensureCurrent();
        return prepared.signer.sign(params);
      } };
      beforeBroadcast = () => {
        try {
          ensureCurrent();
          return [];
        } catch {
          return ['PURCHASE_CHANGED_OR_APPROVAL_EXPIRED'];
        }
      };
    } else if (!existingSwap || !['BROADCAST_ATTEMPTED', 'CONFIRMED'].includes(existingSwap.state)) {
      return blocked('NO_BROADCAST_TO_RECOVER');
    }

    if (!approved?.evidenceDigest || approved.stateVersion === null) return blocked('RECORDED_APPROVAL_REQUIRED');
    const swap = await orch.executeSupervisedSwap({
      ...common, approvalId, revisions: approved.revisions, clearedIncidentIds: ['DEMO-INC-V1-001', 'DEMO-INC-V1-002'],
      activeIncidentIds: [], routeValid: true, quoteQuotedAtMs: quotedAtMs,
      quoteMaxAgeMs: QUOTE_MAX_AGE_MS, quoteExpiryMs: approved.quoteExpiryMs,
      minOutUnits: approved.minOutUnits, estimatedFeeHbar: gasHbar, nowMs: now(),
      stateVersion: approved.stateVersion, evidenceDigest: approved.evidenceDigest,
      holdPayloadSha256: hold.payloadSha256, recipient: SUPERVISED_PAYER_ACCOUNT_ID,
      signer,
      submitter: {
        ...adapters.swap,
        broadcast: action === 'settle' ? async (request) => adapters.swap.broadcast(request).catch(() => ({
          status: 'UNCERTAIN', error: 'BROADCAST_RESPONSE_UNAVAILABLE',
        })) : neverWrite,
      },
      checkActiveHoldBeforeBroadcast: beforeBroadcast,
    });
    if (swap.status !== 'CONFIRMED') return result(swap);
    if (!orch.getAuditEvent(settledKey) && !(await keysReady())) {
      const value = { status: 'AUDIT_PENDING', reason: 'KEY_OR_TOPIC_CHECK_FAILED', swap };
      return result(value);
    }
    const audit = await orch.prepareAndPublishSettled({
      ...common, evidenceDigest: hold.evidenceDigest, minOutUnits: approved.minOutUnits,
      clearance: { evidenceDigest: approved.evidenceDigest, stateVersion: approved.stateVersion },
      hcsSubmitter: hcs,
    });
    const value = { ...audit, swap };
    return result(value);
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return blocked(/^[A-Z][A-Z0-9_]+$/.test(message) ? message : 'LIVE_OPERATION_INTERRUPTED_CHECK_LEDGER');
  } finally {
    orch.close();
  }
}

async function neverWrite(): Promise<never> {
  throw new Error('RECOVERY_WRITE_FORBIDDEN');
}
