import { SAUCE_TOKEN } from '../preflight/constants.js';

export interface MirrorSwapTransaction {
  transaction_id: string;
  consensus_timestamp: string;
  parent_consensus_timestamp: string | null;
  name: string;
  result: string;
  nonce: number;
  token_transfers?: { token_id: string; account: string; amount: number }[];
}

export function isSuccessfulSwapParent(row: MirrorSwapTransaction, timestamp: string): boolean {
  return row.consensus_timestamp === timestamp && row.nonce === 0 &&
    row.name === 'ETHEREUMTRANSACTION' && row.result === 'SUCCESS';
}

export function creditFromSwapFamily(
  family: MirrorSwapTransaction[], transactionId: string, timestamp: string, recipient: string,
): bigint | null {
  if (!family.some((row) => row.transaction_id === transactionId && isSuccessfulSwapParent(row, timestamp))) return null;
  // HTS credits normally appear in child records of the Ethereum transaction.
  let credit = 0n;
  const seen = new Set<number>();
  for (const row of family) {
    if (row.transaction_id !== transactionId || row.result !== 'SUCCESS' ||
      !(isSuccessfulSwapParent(row, timestamp) || row.parent_consensus_timestamp === timestamp)) continue;
    if (!Number.isSafeInteger(row.nonce) || seen.has(row.nonce)) return null;
    seen.add(row.nonce);
    for (const transfer of row.token_transfers ?? []) {
      if (transfer.token_id !== SAUCE_TOKEN.accountId || transfer.account !== recipient) continue;
      if (!Number.isSafeInteger(transfer.amount)) return null;
      credit += BigInt(transfer.amount);
    }
  }
  return credit;
}
