export const MIRROR_NODE_BASE_URL = 'https://testnet.mirrornode.hedera.com/api/v1';

export const RECORDED_GATE4_SWAP = {
  txHash: '0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb',
  txId: '0.0.7314364-1796499566-012175933',
  expectedRouterAccountId: '0.0.19264',
  expectedRouterEvmAddress: '0x0000000000000000000000000000000000004b40',
  expectedRecipientAccountId: '0.0.11745810',
  expectedSauceTokenId: '0.0.1183558',
  expectedSauceCreditedUnits: '5554399',
  hashscanTxUrl:
    'https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb',
} as const;

export const RECORDED_HCS_TOPIC = {
  topicId: '0.0.11752691',
  hashscanTopicUrl: 'https://hashscan.io/testnet/topic/0.0.11752691',
  expectedSeq1Hold: {
    sequenceNumber: 1,
    recordId: 'hcs-audit-gate4-demo-01-step1-hold',
    decision: 'HOLD',
    recordType: 'RETROSPECTIVE_AUDIT_RECORD',
    provenance: 'DEMO_ADAPTED_REPLAY',
    txHash: null as string | null,
  },
  expectedSeq2Execute: {
    sequenceNumber: 2,
    recordId: 'hcs-audit-gate4-demo-01-step2-execute',
    decision: 'EXECUTE',
    recordType: 'RETROSPECTIVE_AUDIT_RECORD',
    provenance: 'DEMO_ADAPTED_REPLAY',
    txHash: '0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb' as string | null,
  },
} as const;

export const RETROSPECTIVE_DISCLAIMER =
  'These are retrospective HCS records of the replayed decisions; they do not establish that either decision was logged before execution.';

export type CheckStatus = 'MATCH' | 'MISMATCH' | 'UNAVAILABLE';

export interface ReceiptVerificationCheck {
  status: CheckStatus;
  detail: string;
  observed: Record<string, unknown> | null;
}

export interface VerifyRecordedGate4Result {
  verifiedAtIso: string;
  mirrorNodeBaseUrl: string;
  hashscanTxUrl: string;
  hashscanTopicUrl: string;
  retrospectiveDisclaimer: string;
  swapConsensusTimestamp: string | null;
  hcsSeq1ConsensusTimestamp: string | null;
  hcsSeq2ConsensusTimestamp: string | null;
  publishedAfterSwap: boolean | null;
  swapCheck: ReceiptVerificationCheck;
  hcsHoldCheck: ReceiptVerificationCheck;
  hcsExecuteCheck: ReceiptVerificationCheck;
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

interface MirrorContractResult {
  hash?: string;
  result?: string;
  status?: string;
  to?: string;
  timestamp?: string;
}

interface MirrorTokenTransfer {
  token_id?: string;
  account?: string;
  amount?: number | string;
}

interface MirrorTransactionRecord {
  transaction_id?: string;
  consensus_timestamp?: string;
  result?: string;
  token_transfers?: MirrorTokenTransfer[];
}

interface MirrorTransactionsResponse {
  transactions?: MirrorTransactionRecord[];
}

interface MirrorTopicMessage {
  sequence_number?: number;
  consensus_timestamp?: string;
  message?: string;
}

interface MirrorTopicMessagesResponse {
  messages?: MirrorTopicMessage[];
}

function parseConsensusTimestampNs(ts: string | null | undefined): bigint | null {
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

export async function fetchMirrorJson<T>(
  url: string,
  fetchImpl: FetchLike,
  timeoutMs: number
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, error: `Mirror Node HTTP ${res.status}` };
    }
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.name === 'AbortError'
          ? `Mirror Node request timed out after ${timeoutMs}ms`
          : err.message
        : String(err);
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

function verifyHcsMessage(
  msg: MirrorTopicMessage | undefined,
  expected: {
    sequenceNumber: number;
    recordId: string;
    decision: string;
    recordType: string;
    provenance: string;
    txHash: string | null;
  },
  swapTimestamp: string | null
): { check: ReceiptVerificationCheck; consensusTimestamp: string | null } {
  if (!msg) {
    return {
      check: {
        status: 'MISMATCH',
        detail: `Missing HCS sequence #${expected.sequenceNumber} on topic ${RECORDED_HCS_TOPIC.topicId}.`,
        observed: null,
      },
      consensusTimestamp: null,
    };
  }

  const consensusTimestamp = msg.consensus_timestamp ?? null;
  let parsed: Record<string, unknown>;
  try {
    const decoded = Buffer.from(msg.message ?? '', 'base64').toString('utf8');
    parsed = JSON.parse(decoded) as Record<string, unknown>;
  } catch (err) {
    return {
      check: {
        status: 'MISMATCH',
        detail: `HCS sequence #${expected.sequenceNumber} message is not valid base64 JSON (${err instanceof Error ? err.message : String(err)}).`,
        observed: { sequenceNumber: msg.sequence_number, consensusTimestamp },
      },
      consensusTimestamp,
    };
  }

  const mismatches: string[] = [];
  if (parsed.recordId !== expected.recordId) {
    mismatches.push(`recordId=${String(parsed.recordId)} (expected ${expected.recordId})`);
  }
  if (parsed.decision !== expected.decision) {
    mismatches.push(`decision=${String(parsed.decision)} (expected ${expected.decision})`);
  }
  if (parsed.recordType !== expected.recordType) {
    mismatches.push(`recordType=${String(parsed.recordType)} (expected ${expected.recordType})`);
  }
  if (parsed.provenance !== expected.provenance) {
    mismatches.push(`provenance=${String(parsed.provenance)} (expected ${expected.provenance})`);
  }
  const observedTxHash = parsed.txHash === undefined ? undefined : (parsed.txHash as string | null);
  if (observedTxHash !== expected.txHash) {
    mismatches.push(`txHash=${String(observedTxHash)} (expected ${String(expected.txHash)})`);
  }

  const swapNs = parseConsensusTimestampNs(swapTimestamp);
  const msgNs = parseConsensusTimestampNs(consensusTimestamp);
  const afterSwap =
    swapNs !== null && msgNs !== null ? msgNs > swapNs : null;

  const observed = {
    sequenceNumber: msg.sequence_number ?? expected.sequenceNumber,
    consensusTimestamp,
    publishedAfterSwap: afterSwap,
    recordId: parsed.recordId ?? null,
    decision: parsed.decision ?? null,
    recordType: parsed.recordType ?? null,
    provenance: parsed.provenance ?? null,
    txHash: observedTxHash ?? null,
  };

  if (mismatches.length > 0) {
    return {
      check: {
        status: 'MISMATCH',
        detail: `HCS seq #${expected.sequenceNumber} mismatch: ${mismatches.join('; ')}`,
        observed,
      },
      consensusTimestamp,
    };
  }

  const timingNote =
    afterSwap === true
      ? ' (published after swap consensus timestamp — retrospective)'
      : '';
  return {
    check: {
      status: 'MATCH',
      detail: `HCS seq #${expected.sequenceNumber} verified: ${expected.decision} (${expected.recordId}), txHash=${String(expected.txHash)}${timingNote}.`,
      observed,
    },
    consensusTimestamp,
  };
}

export async function verifyRecordedGate4Evidence(options?: {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  nowFn?: () => number;
}): Promise<VerifyRecordedGate4Result> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 8_000;
  const nowMs = (options?.nowFn ?? Date.now)();

  const contractUrl = `${MIRROR_NODE_BASE_URL}/contracts/results/${RECORDED_GATE4_SWAP.txHash}`;
  const txUrl = `${MIRROR_NODE_BASE_URL}/transactions/${RECORDED_GATE4_SWAP.txId}`;
  const topicUrl = `${MIRROR_NODE_BASE_URL}/topics/${RECORDED_HCS_TOPIC.topicId}/messages?order=asc`;

  const [contractRes, txRes, topicRes] = await Promise.all([
    fetchMirrorJson<MirrorContractResult>(contractUrl, fetchImpl, timeoutMs),
    fetchMirrorJson<MirrorTransactionsResponse>(txUrl, fetchImpl, timeoutMs),
    fetchMirrorJson<MirrorTopicMessagesResponse>(topicUrl, fetchImpl, timeoutMs),
  ]);

  let swapConsensusTimestamp: string | null = null;
  let swapCheck: ReceiptVerificationCheck;

  if (!contractRes.ok || !txRes.ok) {
    const errParts = [
      !contractRes.ok ? `contract result: ${contractRes.error}` : null,
      !txRes.ok ? `transaction: ${txRes.error}` : null,
    ].filter(Boolean);
    swapCheck = {
      status: 'UNAVAILABLE',
      detail: `Mirror Node swap verification unavailable (${errParts.join('; ')}).`,
      observed: null,
    };
  } else {
    const cr = contractRes.data;
    const txs = txRes.data.transactions ?? [];
    swapConsensusTimestamp =
      cr.timestamp ?? txs[0]?.consensus_timestamp ?? null;

    let creditedSauce = 0n;
    for (const tx of txs) {
      for (const tt of tx.token_transfers ?? []) {
        if (
          tt.token_id === RECORDED_GATE4_SWAP.expectedSauceTokenId &&
          tt.account === RECORDED_GATE4_SWAP.expectedRecipientAccountId &&
          tt.amount !== undefined
        ) {
          creditedSauce += BigInt(tt.amount);
        }
      }
    }

    const expectedSauce = BigInt(
      RECORDED_GATE4_SWAP.expectedSauceCreditedUnits
    );
    const contractOk =
      cr.result === 'SUCCESS' || cr.status === '0x1';
    const routerOk =
      typeof cr.to === 'string' &&
      cr.to.toLowerCase() ===
        RECORDED_GATE4_SWAP.expectedRouterEvmAddress.toLowerCase();
    const hashOk =
      !cr.hash ||
      cr.hash.toLowerCase() === RECORDED_GATE4_SWAP.txHash.toLowerCase();
    const amountOk = creditedSauce === expectedSauce;

    const observed = {
      txHash: cr.hash ?? RECORDED_GATE4_SWAP.txHash,
      txId: RECORDED_GATE4_SWAP.txId,
      result: cr.result ?? cr.status ?? null,
      to: cr.to ?? null,
      childTransactionsChecked: txs.length,
      creditedSauceUnits: creditedSauce.toString(),
      consensusTimestamp: swapConsensusTimestamp,
    };

    const mismatches: string[] = [];
    if (!contractOk) {
      mismatches.push(`result=${String(cr.result ?? cr.status)} (expected SUCCESS)`);
    }
    if (!routerOk) {
      mismatches.push(
        `router=${String(cr.to)} (expected ${RECORDED_GATE4_SWAP.expectedRouterEvmAddress})`
      );
    }
    if (!hashOk) {
      mismatches.push(`hash=${String(cr.hash)} (expected ${RECORDED_GATE4_SWAP.txHash})`);
    }
    if (!amountOk) {
      mismatches.push(
        `SAUCE credited=${creditedSauce.toString()} (expected ${expectedSauce.toString()})`
      );
    }

    swapCheck =
      mismatches.length === 0
        ? {
            status: 'MATCH',
            detail: `Verified on Mirror Node: contract SUCCESS on router ${RECORDED_GATE4_SWAP.expectedRouterAccountId}, +5.554399 SAUCE (${creditedSauce.toString()}) credited to ${RECORDED_GATE4_SWAP.expectedRecipientAccountId}.`,
            observed,
          }
        : {
            status: 'MISMATCH',
            detail: `Swap verification mismatch: ${mismatches.join('; ')}`,
            observed,
          };
  }

  let hcsHoldCheck: ReceiptVerificationCheck;
  let hcsExecuteCheck: ReceiptVerificationCheck;
  let hcsSeq1ConsensusTimestamp: string | null = null;
  let hcsSeq2ConsensusTimestamp: string | null = null;

  if (!topicRes.ok) {
    const unavailable: ReceiptVerificationCheck = {
      status: 'UNAVAILABLE',
      detail: `Mirror Node HCS topic ${RECORDED_HCS_TOPIC.topicId} unavailable (${topicRes.error}).`,
      observed: null,
    };
    hcsHoldCheck = unavailable;
    hcsExecuteCheck = { ...unavailable };
  } else {
    const messages = topicRes.data.messages ?? [];
    const seq1Msg = messages.find((m) => m.sequence_number === 1);
    const seq2Msg = messages.find((m) => m.sequence_number === 2);

    const holdVerified = verifyHcsMessage(
      seq1Msg,
      RECORDED_HCS_TOPIC.expectedSeq1Hold,
      swapConsensusTimestamp
    );
    hcsHoldCheck = holdVerified.check;
    hcsSeq1ConsensusTimestamp = holdVerified.consensusTimestamp;

    const execVerified = verifyHcsMessage(
      seq2Msg,
      RECORDED_HCS_TOPIC.expectedSeq2Execute,
      swapConsensusTimestamp
    );
    hcsExecuteCheck = execVerified.check;
    hcsSeq2ConsensusTimestamp = execVerified.consensusTimestamp;
  }

  const swapNs = parseConsensusTimestampNs(swapConsensusTimestamp);
  const seq1Ns = parseConsensusTimestampNs(hcsSeq1ConsensusTimestamp);
  const seq2Ns = parseConsensusTimestampNs(hcsSeq2ConsensusTimestamp);
  const publishedAfterSwap =
    swapNs !== null && seq1Ns !== null && seq2Ns !== null
      ? seq1Ns > swapNs && seq2Ns > swapNs
      : null;

  return {
    verifiedAtIso: new Date(nowMs).toISOString(),
    mirrorNodeBaseUrl: MIRROR_NODE_BASE_URL,
    hashscanTxUrl: RECORDED_GATE4_SWAP.hashscanTxUrl,
    hashscanTopicUrl: RECORDED_HCS_TOPIC.hashscanTopicUrl,
    retrospectiveDisclaimer: RETROSPECTIVE_DISCLAIMER,
    swapConsensusTimestamp,
    hcsSeq1ConsensusTimestamp,
    hcsSeq2ConsensusTimestamp,
    publishedAfterSwap,
    swapCheck,
    hcsHoldCheck,
    hcsExecuteCheck,
  };
}
