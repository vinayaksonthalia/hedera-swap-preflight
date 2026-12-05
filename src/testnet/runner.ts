import {
  FIXED_SMOKE_INPUT_HBAR,
} from '../preflight/constants.js';
import { evaluateAdvisoryState } from '../preflight/evaluator.js';
import type { EvaluationInput, RouteIdentity } from '../preflight/types.js';
import { calculateMinOut, convertHbarAmount } from '../preflight/units.js';
import {
  PreflightValidationError,
  validatePinnedRoute,
} from '../preflight/validation.js';
import {
  OccurrenceStore,
  type ClaimFailureReason,
  type OccurrenceRecord,
} from './occurrenceStore.js';

export type PreflightOutcome = 'HOLD' | 'REVIEW' | 'ELIGIBLE_UNDER_POLICY';

export interface EvaluatedPreflightDecision {
  outcome: PreflightOutcome;
  policyRevision: string;
  evidenceRevision: string;
  reason?: string;
}

export interface SwapSigner {
  signSwap(params: {
    occurrenceKey: string;
    mandateId: string;
    amountWeibars: string;
    minOutUnits: string;
    expiryMs: number;
  }): Promise<{
    txHash: string;
    nonce: number;
    /** Ephemeral in-memory payload only; never persisted to SQLite or logs. */
    signedPayload?: string;
  }>;
}

export type BroadcastResult =
  | { status: 'PENDING' | 'UNKNOWN' }
  | { status: 'CONFIRMED'; sauceDeltaUnits: string }
  | { status: 'REJECTED' | 'REVERTED'; reason: string };

export type ReconcileResult =
  | { status: 'PENDING' | 'UNKNOWN' }
  | { status: 'CONFIRMED'; sauceDeltaUnits: string }
  | { status: 'FAILED' | 'REVERTED'; reason: string };

export interface SwapSubmitter {
  broadcast(params: {
    txHash: string;
    nonce: number;
    signedPayload?: string;
  }): Promise<BroadcastResult>;
  reconcile(
    txHash: string,
    expectedBeforeSauceUnits?: string
  ): Promise<ReconcileResult>;
}

export interface RunOccurrenceRequest {
  occurrenceKey: string;
  mandateId: string;
  dueWindow: string;
  expiryMs: number;
  amountWeibars: string;
  minOutUnits: string;
  decision: EvaluatedPreflightDecision;
  nowMs?: number;
}

export interface ModelDecisionInput {
  recommendation: 'HOLD' | 'EXECUTE';
  relevantNoticeIds?: readonly string[];
  supportingText?: readonly string[];
  reason?: string;
}

export interface QuoteFreshnessInput {
  quoteTimestampMs: number;
  maxQuoteAgeMs: number;
}

export interface BudgetCheckInput {
  mandateId: string;
  amountWeibars: string;
  minOutUnits: string;
}

export interface QuoteBoundSwapParams {
  freshExpectedOutUnits: string;
  slippageBps: number;
  preparedMinOutUnits: string;
  pinnedAmountWeibars: string;
  pinnedRecipient: string;
  estimatedFeeWei: string;
  feeCeilingWei: string;
}

export interface ModelGatedRunRequest {
  occurrenceKey: string;
  dueWindow: string;
  expiryMs: number;
  policyRevision: string;
  evidenceRevision: string;
  expectedEvidenceRevision: string;
  evaluationInput: EvaluationInput;
  getLatestPreSignState?: () => {
    evaluationInput?: EvaluationInput;
    evidenceRevision?: string;
    quoteTimestampMs?: number;
    quoteBinding?: Partial<QuoteBoundSwapParams>;
    expiryMs?: number;
    nowMs?: number;
  };
  modelDecision: ModelDecisionInput;
  quote: QuoteFreshnessInput;
  quoteBinding?: QuoteBoundSwapParams;
  route: RouteIdentity;
  budget: BudgetCheckInput;
  beforeBalanceSnapshot?: {
    sauceUnits: string;
    hbarTinybars: string;
  };
  clock?: () => number;
  nowMs?: number;
}

export type RunnerStatus =
  | 'HELD'
  | 'NEEDS_REVIEW'
  | 'EXPIRED'
  | 'POLICY_BLOCKED'
  | 'CLAIM_REJECTED'
  | 'ALREADY_CLAIMED'
  | 'BROADCAST_ATTEMPTED'
  | 'BROADCAST_PENDING'
  | 'CONFIRMED'
  | 'FAILED'
  | 'ALREADY_CONFIRMED'
  | 'BLOCKED_FAILED';

export interface RunnerResult {
  status: RunnerStatus;
  occurrence: OccurrenceRecord | null;
  signed: boolean;
  broadcast: boolean;
  reconciled: boolean;
  reason?: ClaimFailureReason | string;
}

export class OccurrenceRunner {
  constructor(
    private readonly store: OccurrenceStore,
    private readonly signer: SwapSigner,
    private readonly submitter: SwapSubmitter,
    private readonly clock?: () => number
  ) {}

  async execute(request: RunOccurrenceRequest): Promise<RunnerResult> {
    const nowMs = request.nowMs ?? (this.clock ?? Date.now)();
    const existing = this.store.getOccurrence(request.occurrenceKey);

    if (existing) {
      return this.handleExistingOccurrence(existing, nowMs);
    }

    if (request.decision.outcome === 'HOLD') {
      return {
        status: 'HELD',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: request.decision.reason ?? 'Preflight decision is HOLD',
      };
    }

    if (request.decision.outcome === 'REVIEW') {
      return {
        status: 'NEEDS_REVIEW',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: request.decision.reason ?? 'Preflight decision is REVIEW',
      };
    }

    if (nowMs >= request.expiryMs) {
      return {
        status: 'EXPIRED',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: 'Occurrence expired before claim',
      };
    }

    const claim = this.store.claimOccurrence({
      occurrenceKey: request.occurrenceKey,
      mandateId: request.mandateId,
      dueWindow: request.dueWindow,
      policyRevision: request.decision.policyRevision,
      evidenceRevision: request.decision.evidenceRevision,
      expiryMs: request.expiryMs,
      amountWeibars: request.amountWeibars,
      minOutUnits: request.minOutUnits,
      nowMs,
    });

    if (!claim.claimed) {
      if (
        claim.reason === 'ALREADY_CLAIMED' ||
        claim.reason === 'DUPLICATE_DUE_WINDOW'
      ) {
        return {
          status: 'ALREADY_CLAIMED',
          occurrence: claim.existing ?? null,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason: claim.reason,
        };
      }
      return {
        status: 'CLAIM_REJECTED',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: claim.reason,
      };
    }

    let signedTx: { txHash: string; nonce: number; signedPayload?: string };
    try {
      signedTx = await this.signer.signSwap({
        occurrenceKey: claim.occurrence.occurrenceKey,
        mandateId: claim.occurrence.mandateId,
        amountWeibars: claim.occurrence.amountWeibars,
        minOutUnits: claim.occurrence.minOutUnits,
        expiryMs: claim.occurrence.expiryMs,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unknown signing error';
      const failed = this.store.markFailed({
        occurrenceKey: claim.occurrence.occurrenceKey,
        reason: `SIGNING_ERROR: ${message}`,
        nowMs,
      });
      return {
        status: 'FAILED',
        occurrence: failed,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: failed.failureReason ?? undefined,
      };
    }

    // Persist txHash, nonce, and SIGNED_NOT_SENT BEFORE calling broadcast.
    // Never persist signedPayload / raw signed tx bytes.
    const signedRecord = this.store.markSignedNotSent({
      occurrenceKey: claim.occurrence.occurrenceKey,
      txHash: signedTx.txHash,
      nonce: signedTx.nonce,
      nowMs,
    });

    let broadcastResult: BroadcastResult;
    try {
      broadcastResult = await this.submitter.broadcast({
        txHash: signedRecord.txHash!,
        nonce: signedRecord.nonce!,
        signedPayload: signedTx.signedPayload,
      });
    } catch {
      const pending = this.store.markBroadcastPending({
        occurrenceKey: signedRecord.occurrenceKey,
        nowMs,
      });
      return {
        status: 'BROADCAST_PENDING',
        occurrence: pending,
        signed: true,
        broadcast: true,
        reconciled: false,
        reason: 'BROADCAST_TIMEOUT_OR_UNKNOWN',
      };
    }

    if (
      broadcastResult.status === 'PENDING' ||
      broadcastResult.status === 'UNKNOWN'
    ) {
      const pending = this.store.markBroadcastPending({
        occurrenceKey: signedRecord.occurrenceKey,
        nowMs,
      });
      return {
        status: 'BROADCAST_PENDING',
        occurrence: pending,
        signed: true,
        broadcast: true,
        reconciled: false,
        reason: broadcastResult.status,
      };
    }

    if (
      broadcastResult.status === 'REJECTED' ||
      broadcastResult.status === 'REVERTED'
    ) {
      const failed = this.store.markFailed({
        occurrenceKey: signedRecord.occurrenceKey,
        reason: broadcastResult.reason,
        nowMs,
      });
      return {
        status: 'FAILED',
        occurrence: failed,
        signed: true,
        broadcast: true,
        reconciled: false,
        reason: broadcastResult.reason,
      };
    }

    const confirmedResult = broadcastResult as Extract<
      BroadcastResult,
      { status: 'CONFIRMED' }
    >;
    if (
      BigInt(confirmedResult.sauceDeltaUnits) < BigInt(signedRecord.minOutUnits)
    ) {
      const failed = this.store.markFailed({
        occurrenceKey: signedRecord.occurrenceKey,
        reason: `SLIPPAGE_MIN_OUT_NOT_MET: delta ${confirmedResult.sauceDeltaUnits} < minOut ${signedRecord.minOutUnits}`,
        nowMs,
      });
      return {
        status: 'FAILED',
        occurrence: failed,
        signed: true,
        broadcast: true,
        reconciled: false,
        reason: failed.failureReason ?? undefined,
      };
    }

    const confirmed = this.store.markConfirmed({
      occurrenceKey: signedRecord.occurrenceKey,
      txHash: signedRecord.txHash!,
      sauceDeltaUnits: confirmedResult.sauceDeltaUnits,
      nowMs,
    });
    return {
      status: 'CONFIRMED',
      occurrence: confirmed,
      signed: true,
      broadcast: true,
      reconciled: false,
    };
  }

  async executeWithModelGate(
    request: ModelGatedRunRequest
  ): Promise<RunnerResult> {
    const activeClock = request.clock ?? this.clock;
    const nowMs = request.nowMs ?? (activeClock ?? Date.now)();
    const existing = this.store.getOccurrence(request.occurrenceKey);
    if (existing) {
      return this.handleExistingOccurrence(existing, nowMs);
    }

    const preClaimBlock = this.checkModelAndPolicyGate({
      modelDecision: request.modelDecision,
      evaluationInput: request.evaluationInput,
      route: request.route,
      quoteTimestampMs: request.quote.quoteTimestampMs,
      maxQuoteAgeMs: request.quote.maxQuoteAgeMs,
      quoteBinding: request.quoteBinding,
      evidenceRevision: request.evidenceRevision,
      expectedEvidenceRevision: request.expectedEvidenceRevision,
      expiryMs: request.expiryMs,
      budget: request.budget,
      nowMs,
    });
    if (preClaimBlock) {
      return preClaimBlock;
    }

    const claim = this.store.claimOccurrence({
      occurrenceKey: request.occurrenceKey,
      mandateId: request.budget.mandateId,
      dueWindow: request.dueWindow,
      policyRevision: request.policyRevision,
      evidenceRevision: request.evidenceRevision,
      expiryMs: request.expiryMs,
      amountWeibars: request.budget.amountWeibars,
      minOutUnits: request.budget.minOutUnits,
      beforeSauceUnits: request.beforeBalanceSnapshot?.sauceUnits,
      beforeHbarTinybars: request.beforeBalanceSnapshot?.hbarTinybars,
      nowMs,
    });

    if (!claim.claimed) {
      if (
        claim.reason === 'ALREADY_CLAIMED' ||
        claim.reason === 'DUPLICATE_DUE_WINDOW'
      ) {
        return {
          status: 'ALREADY_CLAIMED',
          occurrence: claim.existing ?? null,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason: claim.reason,
        };
      }
      return {
        status: 'CLAIM_REJECTED',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: claim.reason,
      };
    }

    // Recheck policy, quote freshness, revision, expiry, and budget immediately before signing.
    // Never reuse the initial nowMs when a clock (or Date.now in default mode) is active.
    const latest = request.getLatestPreSignState?.();
    const preSignNowMs =
      latest?.nowMs ??
      (activeClock
        ? activeClock()
        : request.nowMs !== undefined
          ? request.nowMs
          : Date.now());
    const preSignEvalInput = latest?.evaluationInput ?? request.evaluationInput;
    const preSignEvidenceRevision =
      latest?.evidenceRevision ?? request.evidenceRevision;
    const preSignQuoteTimestampMs =
      latest?.quoteTimestampMs ?? request.quote.quoteTimestampMs;
    const preSignExpiryMs = latest?.expiryMs ?? request.expiryMs;
    const preSignQuoteBinding =
      request.quoteBinding && latest?.quoteBinding
        ? { ...request.quoteBinding, ...latest.quoteBinding }
        : request.quoteBinding;

    const preSignBlock = this.checkModelAndPolicyGate({
      modelDecision: request.modelDecision,
      evaluationInput: preSignEvalInput,
      route: request.route,
      quoteTimestampMs: preSignQuoteTimestampMs,
      maxQuoteAgeMs: request.quote.maxQuoteAgeMs,
      quoteBinding: preSignQuoteBinding,
      evidenceRevision: preSignEvidenceRevision,
      expectedEvidenceRevision: request.expectedEvidenceRevision,
      expiryMs: preSignExpiryMs,
      budget: request.budget,
      nowMs: preSignNowMs,
      skipBudgetCapacityCheck: true,
    });

    if (preSignBlock) {
      const failed = this.store.markFailed({
        occurrenceKey: claim.occurrence.occurrenceKey,
        reason: preSignBlock.reason ?? preSignBlock.status,
        nowMs: preSignNowMs,
      });
      return {
        ...preSignBlock,
        occurrence: failed,
      };
    }

    let signedTx: { txHash: string; nonce: number; signedPayload?: string };
    try {
      signedTx = await this.signer.signSwap({
        occurrenceKey: claim.occurrence.occurrenceKey,
        mandateId: claim.occurrence.mandateId,
        amountWeibars: claim.occurrence.amountWeibars,
        minOutUnits: claim.occurrence.minOutUnits,
        expiryMs: claim.occurrence.expiryMs,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unknown signing error';
      const failed = this.store.markFailed({
        occurrenceKey: claim.occurrence.occurrenceKey,
        reason: `SIGNING_ERROR: ${message}`,
        nowMs: preSignNowMs,
      });
      return {
        status: 'FAILED',
        occurrence: failed,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: failed.failureReason ?? undefined,
      };
    }

    // Persist txHash, nonce, and BROADCAST_ATTEMPTED BEFORE calling submitter.broadcast.
    const attemptedRecord = this.store.markBroadcastAttempted({
      occurrenceKey: claim.occurrence.occurrenceKey,
      txHash: signedTx.txHash,
      nonce: signedTx.nonce,
      nowMs: preSignNowMs,
    });

    let broadcastResult: BroadcastResult;
    try {
      broadcastResult = await this.submitter.broadcast({
        txHash: attemptedRecord.txHash!,
        nonce: attemptedRecord.nonce!,
        signedPayload: signedTx.signedPayload,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Broadcast interrupted';
      return {
        status: 'BROADCAST_ATTEMPTED',
        occurrence: attemptedRecord,
        signed: true,
        broadcast: true,
        reconciled: false,
        reason: `BROADCAST_INTERRUPTED: ${message}`,
      };
    }

    return this.finalizeBroadcastResult(
      attemptedRecord,
      broadcastResult,
      preSignNowMs
    );
  }

  private checkModelAndPolicyGate(params: {
    modelDecision: ModelDecisionInput;
    evaluationInput: EvaluationInput;
    route: RouteIdentity;
    quoteTimestampMs: number;
    maxQuoteAgeMs: number;
    quoteBinding?: QuoteBoundSwapParams;
    evidenceRevision: string;
    expectedEvidenceRevision: string;
    expiryMs: number;
    budget: BudgetCheckInput;
    nowMs: number;
    skipBudgetCapacityCheck?: boolean;
  }): RunnerResult | null {
    if (params.modelDecision.recommendation === 'HOLD') {
      return {
        status: 'HELD',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: params.modelDecision.reason ?? 'MODEL_HOLD',
      };
    }

    try {
      validatePinnedRoute({
        chainId: params.route.chainId,
        routerAddress: params.route.routerAddress,
        path: [params.route.inputToken, params.route.outputToken],
      });
    } catch (err) {
      const reason =
        err instanceof PreflightValidationError
          ? `WRONG_ROUTE_${err.code}: ${err.message}`
          : 'WRONG_ROUTE';
      return {
        status: 'POLICY_BLOCKED',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason,
      };
    }

    if (
      params.route.environment !== 'testnet' ||
      params.route.version.toLowerCase() !== 'v1' ||
      params.route.operation !== 'swap' ||
      !params.route.venue.toLowerCase().includes('saucerswap') ||
      params.route.recipient.toLowerCase() !==
        params.evaluationInput.route.recipient.toLowerCase()
    ) {
      return {
        status: 'POLICY_BLOCKED',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: 'WRONG_ROUTE_SCOPE',
      };
    }

    if (
      params.quoteTimestampMs > params.nowMs ||
      params.nowMs - params.quoteTimestampMs > params.maxQuoteAgeMs
    ) {
      return {
        status: 'POLICY_BLOCKED',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: 'STALE_QUOTE',
      };
    }

    if (params.quoteBinding) {
      const fixedAmountWeibars = convertHbarAmount(
        FIXED_SMOKE_INPUT_HBAR
      ).weibarsTxValue.toString();
      if (
        params.budget.amountWeibars !== params.quoteBinding.pinnedAmountWeibars ||
        params.quoteBinding.pinnedAmountWeibars !== fixedAmountWeibars
      ) {
        return {
          status: 'POLICY_BLOCKED',
          occurrence: null,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason: `PINNED_AMOUNT_MISMATCH: expected ${fixedAmountWeibars}, got ${params.budget.amountWeibars}`,
        };
      }

      if (
        params.route.recipient.toLowerCase() !==
          params.quoteBinding.pinnedRecipient.toLowerCase() ||
        params.evaluationInput.route.recipient.toLowerCase() !==
          params.quoteBinding.pinnedRecipient.toLowerCase()
      ) {
        return {
          status: 'POLICY_BLOCKED',
          occurrence: null,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason: `PINNED_RECIPIENT_MISMATCH: expected ${params.quoteBinding.pinnedRecipient}`,
        };
      }

      let expectedMinOut: bigint;
      try {
        expectedMinOut = calculateMinOut(
          BigInt(params.quoteBinding.freshExpectedOutUnits),
          params.quoteBinding.slippageBps
        );
      } catch (err) {
        return {
          status: 'POLICY_BLOCKED',
          occurrence: null,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason:
            err instanceof Error
              ? `INVALID_QUOTE_BINDING: ${err.message}`
              : 'INVALID_QUOTE_BINDING',
        };
      }

      if (
        BigInt(params.quoteBinding.preparedMinOutUnits) !== expectedMinOut ||
        BigInt(params.budget.minOutUnits) !== expectedMinOut
      ) {
        return {
          status: 'POLICY_BLOCKED',
          occurrence: null,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason: `QUOTE_CHANGED: MIN_OUT_MISMATCH (prepared ${params.quoteBinding.preparedMinOutUnits}, expected ${expectedMinOut.toString()})`,
        };
      }

      if (
        BigInt(params.quoteBinding.feeCeilingWei) <= 0n ||
        BigInt(params.quoteBinding.estimatedFeeWei) >
          BigInt(params.quoteBinding.feeCeilingWei)
      ) {
        return {
          status: 'POLICY_BLOCKED',
          occurrence: null,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason: `FEE_CEILING_EXCEEDED: estimated ${params.quoteBinding.estimatedFeeWei} > ceiling ${params.quoteBinding.feeCeilingWei}`,
        };
      }
    }

    if (params.evidenceRevision !== params.expectedEvidenceRevision) {
      return {
        status: 'POLICY_BLOCKED',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: `STALE_EVIDENCE_REVISION: got ${params.evidenceRevision}, expected ${params.expectedEvidenceRevision}`,
      };
    }

    if (params.nowMs >= params.expiryMs) {
      return {
        status: 'EXPIRED',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: 'OCCURRENCE_EXPIRED',
      };
    }

    const evalResult = evaluateAdvisoryState(params.evaluationInput);
    if (evalResult.expired) {
      return {
        status: 'EXPIRED',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: evalResult.reasonCodes.join(', ') || 'EVALUATION_EXPIRED',
      };
    }
    if (evalResult.privateOutcome === 'HOLD') {
      return {
        status: 'HELD',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: evalResult.reasonCodes.join(', ') || 'POLICY_HOLD',
      };
    }
    if (evalResult.privateOutcome === 'REVIEW') {
      return {
        status: 'NEEDS_REVIEW',
        occurrence: null,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: evalResult.reasonCodes.join(', ') || 'POLICY_REVIEW',
      };
    }

    if (!params.skipBudgetCapacityCheck) {
      const mandate = this.store.getMandate(params.budget.mandateId);
      if (!mandate) {
        return {
          status: 'CLAIM_REJECTED',
          occurrence: null,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason: 'MANDATE_NOT_FOUND',
        };
      }
      const amount = BigInt(params.budget.amountWeibars);
      const reserved = BigInt(mandate.reservedWeibars);
      const spent = BigInt(mandate.spentWeibars);
      const maxBudget = BigInt(mandate.maxBudgetWeibars);
      if (amount <= 0n || reserved + spent + amount > maxBudget) {
        return {
          status: 'CLAIM_REJECTED',
          occurrence: null,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason: 'INSUFFICIENT_BUDGET',
        };
      }
    }

    return null;
  }

  private finalizeBroadcastResult(
    signedRecord: OccurrenceRecord,
    broadcastResult: BroadcastResult,
    nowMs: number
  ): RunnerResult {
    if (
      broadcastResult.status === 'PENDING' ||
      broadcastResult.status === 'UNKNOWN'
    ) {
      const pending = this.store.markBroadcastPending({
        occurrenceKey: signedRecord.occurrenceKey,
        nowMs,
      });
      return {
        status: 'BROADCAST_PENDING',
        occurrence: pending,
        signed: true,
        broadcast: true,
        reconciled: false,
        reason: broadcastResult.status,
      };
    }

    if (
      broadcastResult.status === 'REJECTED' ||
      broadcastResult.status === 'REVERTED'
    ) {
      const failed = this.store.markFailed({
        occurrenceKey: signedRecord.occurrenceKey,
        reason: broadcastResult.reason,
        nowMs,
      });
      return {
        status: 'FAILED',
        occurrence: failed,
        signed: true,
        broadcast: true,
        reconciled: false,
        reason: broadcastResult.reason,
      };
    }

    const confirmedResult = broadcastResult as Extract<
      BroadcastResult,
      { status: 'CONFIRMED' }
    >;
    if (
      BigInt(confirmedResult.sauceDeltaUnits) < BigInt(signedRecord.minOutUnits)
    ) {
      const failed = this.store.markFailed({
        occurrenceKey: signedRecord.occurrenceKey,
        reason: `SLIPPAGE_MIN_OUT_NOT_MET: delta ${confirmedResult.sauceDeltaUnits} < minOut ${signedRecord.minOutUnits}`,
        nowMs,
      });
      return {
        status: 'FAILED',
        occurrence: failed,
        signed: true,
        broadcast: true,
        reconciled: false,
        reason: failed.failureReason ?? undefined,
      };
    }

    const confirmed = this.store.markConfirmed({
      occurrenceKey: signedRecord.occurrenceKey,
      txHash: signedRecord.txHash!,
      sauceDeltaUnits: confirmedResult.sauceDeltaUnits,
      nowMs,
    });
    return {
      status: 'CONFIRMED',
      occurrence: confirmed,
      signed: true,
      broadcast: true,
      reconciled: false,
    };
  }

  async reconcile(
    occurrenceKey: string,
    nowMs: number = Date.now()
  ): Promise<RunnerResult> {
    const existing = this.store.getOccurrence(occurrenceKey);
    if (!existing) {
      throw new Error(`Occurrence not found: ${occurrenceKey}`);
    }
    return this.handleExistingOccurrence(existing, nowMs);
  }

  private async handleExistingOccurrence(
    existing: OccurrenceRecord,
    nowMs: number
  ): Promise<RunnerResult> {
    if (existing.state === 'CONFIRMED') {
      return {
        status: 'ALREADY_CONFIRMED',
        occurrence: existing,
        signed: false,
        broadcast: false,
        reconciled: false,
      };
    }

    if (existing.state === 'FAILED') {
      return {
        status: 'BLOCKED_FAILED',
        occurrence: existing,
        signed: false,
        broadcast: false,
        reconciled: false,
        reason: existing.failureReason ?? 'Already failed',
      };
    }

    if (existing.state === 'CLAIMED') {
      if (nowMs >= existing.expiryMs) {
        const failed = this.store.markFailed({
          occurrenceKey: existing.occurrenceKey,
          reason: 'OCCURRENCE_EXPIRED',
          nowMs,
        });
        return {
          status: 'EXPIRED',
          occurrence: failed,
          signed: false,
          broadcast: false,
          reconciled: false,
          reason: 'OCCURRENCE_EXPIRED',
        };
      }
      return {
        status: 'ALREADY_CLAIMED',
        occurrence: existing,
        signed: false,
        broadcast: false,
        reconciled: false,
      };
    }

    // SIGNED_NOT_SENT or BROADCAST_PENDING: reconcile by original txHash without re-signing.
    return this.reconcileByOriginalTxHash(existing, nowMs);
  }

  private async reconcileByOriginalTxHash(
    existing: OccurrenceRecord,
    nowMs: number
  ): Promise<RunnerResult> {
    if (!existing.txHash || existing.nonce === null) {
      throw new Error(
        `Cannot reconcile ${existing.occurrenceKey} in state ${existing.state} without txHash and nonce`
      );
    }

    let reconcileResult: ReconcileResult;
    try {
      reconcileResult = await this.submitter.reconcile(
        existing.txHash,
        existing.beforeSauceUnits ?? undefined
      );
    } catch {
      const pending = this.store.markBroadcastPending({
        occurrenceKey: existing.occurrenceKey,
        nowMs,
      });
      return {
        status: 'BROADCAST_PENDING',
        occurrence: pending,
        signed: false,
        broadcast: false,
        reconciled: true,
        reason: 'RECONCILE_TIMEOUT_OR_UNKNOWN',
      };
    }

    if (
      reconcileResult.status === 'PENDING' ||
      reconcileResult.status === 'UNKNOWN'
    ) {
      const pending = this.store.markBroadcastPending({
        occurrenceKey: existing.occurrenceKey,
        nowMs,
      });
      return {
        status: 'BROADCAST_PENDING',
        occurrence: pending,
        signed: false,
        broadcast: false,
        reconciled: true,
        reason: reconcileResult.status,
      };
    }

    if (
      reconcileResult.status === 'FAILED' ||
      reconcileResult.status === 'REVERTED'
    ) {
      const failed = this.store.markFailed({
        occurrenceKey: existing.occurrenceKey,
        reason: reconcileResult.reason,
        nowMs,
      });
      return {
        status: 'FAILED',
        occurrence: failed,
        signed: false,
        broadcast: false,
        reconciled: true,
        reason: reconcileResult.reason,
      };
    }

    const confirmedResult = reconcileResult as Extract<
      ReconcileResult,
      { status: 'CONFIRMED' }
    >;
    if (
      BigInt(confirmedResult.sauceDeltaUnits) < BigInt(existing.minOutUnits)
    ) {
      const failed = this.store.markFailed({
        occurrenceKey: existing.occurrenceKey,
        reason: `SLIPPAGE_MIN_OUT_NOT_MET: delta ${confirmedResult.sauceDeltaUnits} < minOut ${existing.minOutUnits}`,
        nowMs,
      });
      return {
        status: 'FAILED',
        occurrence: failed,
        signed: false,
        broadcast: false,
        reconciled: true,
        reason: failed.failureReason ?? undefined,
      };
    }

    const confirmed = this.store.markConfirmed({
      occurrenceKey: existing.occurrenceKey,
      txHash: existing.txHash,
      sauceDeltaUnits: confirmedResult.sauceDeltaUnits,
      nowMs,
    });
    return {
      status: 'CONFIRMED',
      occurrence: confirmed,
      signed: false,
      broadcast: false,
      reconciled: true,
    };
  }
}
