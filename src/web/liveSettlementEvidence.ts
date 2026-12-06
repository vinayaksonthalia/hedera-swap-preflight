import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { creditFromSwapFamily, isSuccessfulSwapParent, type MirrorSwapTransaction } from '../adapters/swapCredit.js';
import { SAUCERSWAP_V1_ROUTER } from '../preflight/constants.js';
import {
  auditEventKey, parseConsensusTimestampNs, sha256Hex, SUPERVISED_PAYER_ACCOUNT_ID, SUPERVISED_TOPIC_ID,
} from '../testnet/supervisedSettlement.js';
import { RECORDED_SUPERVISED_RUN } from './recordedSupervisedRun.js';
import { fetchMirrorJson, MIRROR_NODE_BASE_URL, type CheckStatus, type FetchLike } from './receiptVerifier.js';

type Audit = {
  phase: 'HOLD' | 'SETTLED';
  state: string;
  tx_id: string | null;
  sequence_number: number | null;
  consensus_timestamp: string | null;
  payload_json?: string;
  payload_sha256: string;
  evidence_digest: string;
};
type Swap = {
  state: string;
  tx_hash: string | null;
  recipient: string;
  credited_sauce_units: string | null;
  swap_consensus_timestamp: string | null;
};
type Approval = { min_out_units: string; evidence_digest: string | null; state_version: number | null };

type EvidenceLink = { label: string; url: string };
interface EvidenceStage {
  status: CheckStatus | 'PENDING';
  detail: string;
  consensusTimestamp: string | null;
  provenance: string | null;
  links: EvidenceLink[];
}

const hashPattern = /^0x[a-f0-9]{64}$/i;
const timestampPattern = /^\d+\.\d{1,9}$/;
const payer = SUPERVISED_PAYER_ACCOUNT_ID;
const mirrorLink = (label: string, path: string): EvidenceLink => ({ label, url: MIRROR_NODE_BASE_URL + path });

function stage(status: EvidenceStage['status'], detail: string, fields?: Partial<EvidenceStage>): EvidenceStage {
  return { status, detail, consensusTimestamp: null, provenance: null, links: [], ...fields };
}

function readLedger(path: string, intentId: string, purchaseCreatedAtMs: number) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('BEGIN');
    const scope = "WHERE mode = 'LIVE' AND intent_id = ? AND purchase_created_at_ms = ?";
    const exists = (table: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    const audits = exists('supervised_audit_events') ? db.prepare(`
      SELECT phase, state, tx_id, sequence_number, consensus_timestamp, payload_json, payload_sha256, evidence_digest
      FROM supervised_audit_events ${scope}`).all(intentId, purchaseCreatedAtMs) as Audit[] : [];
    const swap = exists('supervised_swaps') ? db.prepare(`
      SELECT state, tx_hash, recipient, credited_sauce_units, swap_consensus_timestamp FROM supervised_swaps ${scope}
    `).get(intentId, purchaseCreatedAtMs) as Swap | undefined : undefined;
    const approval = exists('supervised_approvals') ? db.prepare(`
      SELECT min_out_units, evidence_digest, state_version FROM supervised_approvals ${scope}
      AND approval_id = ? AND consumed = 1`).get(
      intentId, purchaseCreatedAtMs, auditEventKey(intentId, 'HOLD', purchaseCreatedAtMs, 'LIVE') + ':approval',
    ) as Approval | undefined : undefined;
    return { hold: audits.find((row) => row.phase === 'HOLD'), settled: audits.find((row) => row.phase === 'SETTLED'), swap, approval };
  } finally {
    db.close();
  }
}

function parsePayload(json: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(json);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export async function verifyLiveSettlementEvidence(options: {
  ledgerPath: string;
  intentId: string;
  purchaseCreatedAtMs: number | null;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}) {
  const { intentId, purchaseCreatedAtMs } = options;
  const identity = { intentId, purchaseCreatedAtMs };
  const pending = (label: string) => stage('PENDING', `Waiting for a live ${label} record for this purchase.`);
  if (purchaseCreatedAtMs === null || !fs.existsSync(options.ledgerPath)) {
    return { ...identity, hold: pending('HOLD'), swap: pending('swap'), settled: pending('SETTLED') };
  }

  let ledger: ReturnType<typeof readLedger>;
  try {
    ledger = readLedger(options.ledgerPath, intentId, purchaseCreatedAtMs);
  } catch {
    const unavailable = stage('UNAVAILABLE', 'Live settlement ledger could not be read.');
    return { ...identity, hold: unavailable, swap: unavailable, settled: unavailable };
  }

  return verifySettlementReferences({ ...options, purchaseCreatedAtMs, topicId: SUPERVISED_TOPIC_ID }, ledger);
}

export function verifyRecordedSupervisedRun(options?: { fetchImpl?: FetchLike; timeoutMs?: number }) {
  const { intentId, purchaseCreatedAtMs, topicId, hold, swap, settled, approval } = RECORDED_SUPERVISED_RUN;
  return verifySettlementReferences({ ...options, intentId, purchaseCreatedAtMs, topicId }, { hold, swap, settled, approval });
}

async function verifySettlementReferences(
  options: { intentId: string; purchaseCreatedAtMs: number; topicId: string; fetchImpl?: FetchLike; timeoutMs?: number },
  ledger: ReturnType<typeof readLedger>,
) {
  const { intentId, purchaseCreatedAtMs, topicId: topic } = options;
  const pending = (label: string) => stage('PENDING', `Waiting for a live ${label} record for this purchase.`);
  const verifiedPayloads = new Map<Audit['phase'], Record<string, unknown>>();
  const readMirror = <T>(path: string) =>
    fetchMirrorJson<T>(MIRROR_NODE_BASE_URL + path, options.fetchImpl ?? fetch, options.timeoutMs ?? 8_000);

  async function verifyAudit(record: Audit | undefined, phase: Audit['phase']): Promise<EvidenceStage> {
    if (!record) return pending(phase);
    const validId = record.tx_id?.match(/^(0\.0\.11745810)@(\d+)\.(\d{1,9})$/);
    const txId = validId ? `${validId[1]}-${validId[2]}-${validId[3].padStart(9, '0')}` : null;
    const txPath = txId ? '/transactions/' + txId : null;
    const timestamp = record.consensus_timestamp;
    const seq = record.sequence_number;
    const localPayload = record.payload_json === undefined ? null : parsePayload(record.payload_json);
    const expectedProvenance = phase === 'HOLD' ? 'DEMO_ADAPTED_REPLAY' : 'OPERATOR_REVIEWED_ADAPTED_REPLAY';
    const messagePath = Number.isSafeInteger(seq) && seq! > 0 ? `/topics/${topic}/messages/${seq}` : null;
    const links = [
      ...(messagePath ? [mirrorLink('Topic message #' + seq, messagePath)] : []),
      ...(txPath ? [mirrorLink('HCS transaction', txPath)] : []),
    ];
    const fields = { links, consensusTimestamp: timestamp, provenance: localPayload?.provenance === expectedProvenance ? expectedProvenance : null };
    if (record.state !== 'CONFIRMED') return stage('PENDING', `${phase} awaits reconciliation.`, fields);
    if (!txPath || !messagePath || !timestamp || !timestampPattern.test(timestamp) ||
      (record.payload_json !== undefined && sha256Hex(record.payload_json) !== record.payload_sha256)) {
      return stage('MISMATCH', `${phase} evidence reference is invalid.`, fields);
    }
    const [tx, message] = await Promise.all([
      readMirror<{ transactions?: {
        transaction_id: string; entity_id: string; name: string; result: string; consensus_timestamp: string;
      }[] }>(txPath),
      readMirror<{ topic_id: string; sequence_number: number; message: string; consensus_timestamp: string }>(messagePath),
    ]);
    if (!tx.ok || !message.ok || !tx.data?.transactions?.length) return stage('UNAVAILABLE', `${phase} transaction or topic message is unavailable on Mirror Node.`, fields);
    const match = tx.data?.transactions?.some((entry) => entry.transaction_id === txId &&
      entry.name === 'CONSENSUSSUBMITMESSAGE' && entry.result === 'SUCCESS' &&
      entry.entity_id === topic && entry.consensus_timestamp === timestamp);
    if (!match || message.data?.topic_id !== topic || message.data.sequence_number !== seq ||
      message.data.consensus_timestamp !== timestamp || typeof message.data.message !== 'string' ||
      sha256Hex(Buffer.from(message.data.message, 'base64')) !== record.payload_sha256) {
      return stage('MISMATCH', `${phase} Mirror Node transaction or message differs from the evidence reference.`, fields);
    }
    const payload = parsePayload(Buffer.from(message.data.message, 'base64').toString('utf8'));
    if (payload?.recordType !== 'SUPERVISED_AUDIT_RECORD' || payload.phase !== phase ||
      payload.provenance !== expectedProvenance || payload.intentId !== intentId ||
      payload.purchaseCreatedAtMs !== purchaseCreatedAtMs || payload.topicId !== topic ||
      payload.payer !== payer || payload.evidenceDigest !== record.evidence_digest ||
      (phase === 'HOLD' && (payload.txHash !== null || !Number.isSafeInteger(payload.holdStateVersion)))) {
      return stage('MISMATCH', `${phase} payload identity does not match this purchase.`, fields);
    }
    verifiedPayloads.set(phase, payload);
    return stage('MATCH', `Mirror Node verified ${phase} at topic sequence #${seq}.`, {
      ...fields, provenance: expectedProvenance,
    });
  }

  async function verifySwap(record: Swap | undefined): Promise<EvidenceStage> {
    if (!record) return pending('swap');
    const hash = record.tx_hash;
    const timestamp = record.swap_consensus_timestamp;
    const contractPath = hash && hashPattern.test(hash) ? '/contracts/results/' + hash : null;
    const fields = {
      consensusTimestamp: timestamp,
      links: contractPath && hash ? [
        mirrorLink('Mirror contract result', contractPath),
        { label: 'HashScan swap', url: 'https://hashscan.io/testnet/transaction/' + hash },
      ] : [],
    };
    if (record.state === 'FAILED') return stage('MISMATCH', 'The live swap failed verification in the settlement ledger.', fields);
    if (record.state !== 'CONFIRMED') return stage('PENDING', 'Swap awaits reconciliation.', fields);
    if (!contractPath || !timestamp || !timestampPattern.test(timestamp) || record.recipient !== payer ||
      !/^[1-9]\d*$/.test(record.credited_sauce_units ?? '')) {
      return stage('MISMATCH', 'Swap ledger identity, recipient, or credit is invalid.', fields);
    }
    const txsPath = '/transactions?timestamp=' + encodeURIComponent(timestamp);
    const [contract, txs] = await Promise.all([
      readMirror<{ hash: string; to: string; result: string; timestamp: string }>(contractPath),
      readMirror<{ transactions?: MirrorSwapTransaction[] }>(txsPath),
    ]);
    if (!contract.ok || !txs.ok || !txs.data?.transactions?.length) return stage('UNAVAILABLE', 'Swap result or transaction is unavailable on Mirror Node.', fields);
    const tx = txs.data?.transactions?.find((row) => isSuccessfulSwapParent(row, timestamp));
    if (contract.data?.hash?.toLowerCase() !== hash?.toLowerCase() || contract.data?.result !== 'SUCCESS' ||
      contract.data.to?.toLowerCase() !== SAUCERSWAP_V1_ROUTER.evmAddress.toLowerCase() ||
      contract.data.timestamp !== timestamp || !tx?.transaction_id) {
      return stage('MISMATCH', 'Mirror Node swap hash, router, result, or consensus timestamp differs.', fields);
    }
    const familyPath = '/transactions/' + encodeURIComponent(tx.transaction_id);
    fields.links.push(mirrorLink('Swap transaction and child transfers', familyPath));
    const family = await readMirror<{ transactions?: MirrorSwapTransaction[] }>(familyPath);
    if (!family.ok || !family.data?.transactions?.length) return stage('UNAVAILABLE', 'Swap child transfers are unavailable on Mirror Node.', fields);
    const credit = creditFromSwapFamily(family.data?.transactions ?? [], tx.transaction_id, timestamp, payer);
    if (credit?.toString() !== record.credited_sauce_units) {
      return stage('MISMATCH', 'Transaction-specific SAUCE credit differs from the evidence reference.', fields);
    }
    return stage('MATCH', `Mirror Node verified ${credit} SAUCE base units credited to ${payer}.`, fields);
  }

  const [hold, swap, settledMessage] = await Promise.all([
    verifyAudit(ledger.hold, 'HOLD'), verifySwap(ledger.swap), verifyAudit(ledger.settled, 'SETTLED'),
  ]);
  let settled = settledMessage;
  if (settled.status === 'MATCH') {
    const fields = { links: settled.links, provenance: settled.provenance, consensusTimestamp: settled.consensusTimestamp };
    const payload = verifiedPayloads.get('SETTLED');
    const holdPayload = verifiedPayloads.get('HOLD');
    const { approval } = ledger;
    if ((ledger.hold && (payload?.holdPayloadSha256 !== ledger.hold.payload_sha256 ||
      payload.holdSequenceNumber !== ledger.hold.sequence_number || payload.evidenceDigest !== ledger.hold.evidence_digest)) ||
      (ledger.swap && (payload?.txHash !== ledger.swap.tx_hash ||
        payload.creditedSauceUnits !== ledger.swap.credited_sauce_units ||
        payload.swapConsensusTimestamp !== ledger.swap.swap_consensus_timestamp)) ||
      (approval && (payload?.clearanceEvidenceDigest !== approval.evidence_digest ||
        payload.clearanceStateVersion !== approval.state_version || payload.minOutUnits !== approval.min_out_units))) {
      settled = stage('MISMATCH', 'SETTLED references a different HOLD, swap credit, or clearance approval.', fields);
    } else if (hold.status !== 'MATCH' || swap.status !== 'MATCH' || !approval) {
      const status = [hold.status, swap.status].includes('MISMATCH') ? 'MISMATCH' :
        [hold.status, swap.status].includes('UNAVAILABLE') ? 'UNAVAILABLE' : 'PENDING';
      settled = stage(status, 'SETTLED linkage requires a verified HOLD, verified swap, and recorded clearance approval.', fields);
    } else {
      const h = parseConsensusTimestampNs(hold.consensusTimestamp);
      const s = parseConsensusTimestampNs(swap.consensusTimestamp);
      const a = parseConsensusTimestampNs(settled.consensusTimestamp);
      if (h === null || s === null || a === null || !(h < s && s < a) ||
        !Number.isSafeInteger(approval.state_version) || approval.state_version! <= Number(holdPayload?.holdStateVersion) ||
        !/^[a-f0-9]{64}$/.test(approval.evidence_digest ?? '') || !/^[1-9]\d*$/.test(approval.min_out_units) ||
        BigInt(ledger.swap!.credited_sauce_units!) < BigInt(approval.min_out_units)) {
        settled = stage('MISMATCH', 'SETTLED consensus order, clearance revision, or minimum output check failed.', fields);
      } else {
        settled = stage('MATCH', 'SETTLED links the verified HOLD, swap credit, and later clearance. Consensus order verified.', fields);
      }
    }
  }
  return { intentId, purchaseCreatedAtMs, hold, swap, settled };
}
