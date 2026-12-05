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
  reconcile(txHash: string): Promise<ReconcileResult>;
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

export type RunnerStatus =
  | 'HELD'
  | 'NEEDS_REVIEW'
  | 'EXPIRED'
  | 'CLAIM_REJECTED'
  | 'ALREADY_CLAIMED'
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
    private readonly submitter: SwapSubmitter
  ) {}

  async execute(request: RunOccurrenceRequest): Promise<RunnerResult> {
    const nowMs = request.nowMs ?? Date.now();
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
      reconcileResult = await this.submitter.reconcile(existing.txHash);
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
