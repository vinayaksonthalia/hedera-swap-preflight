import fs from 'node:fs';
import path from 'node:path';
import {
  encodeFunctionData,
  keccak256,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  createHederaTestnetClient,
  fetchMirrorAccountStatus,
  type AccountStatus,
} from '../adapters/hedera.js';
import {
  HEDERA_TESTNET_CHAIN_ID,
  HEDERA_TESTNET_MIRROR_URL,
  PINNED_SWAP_PATH,
  SAUCERSWAP_V1_ROUTER,
  SAUCERSWAP_V1_ROUTER_ABI,
  SAUCE_TOKEN,
} from '../preflight/constants.js';
import type {
  BroadcastResult,
  ReconcileResult,
  SwapSigner,
  SwapSubmitter,
} from './runner.js';

export type HederaPublicClient = ReturnType<typeof createHederaTestnetClient>;

export interface LiveReceiptEvidence {
  txHash: Hex;
  blockNumber: string;
  gasUsed: string;
  effectiveGasPriceWei: string;
  actualFeeWei: string;
  contractResultStatus: string | null;
  transactionId: string | null;
  consensusTimestamp: string | null;
  afterHbarTinybars: string | null;
  afterSauceUnits: string | null;
  sauceDeltaUnits: string;
}

/**
 * Loads HEDERA_TESTNET_PRIVATE_KEY from process.env or .env ONLY when live
 * signing is explicitly invoked. Never call in --dry-run, never log, and
 * never persist to SQLite.
 */
export function loadPrivateKeyFromEnv(): Hex {
  let pk = process.env.HEDERA_TESTNET_PRIVATE_KEY?.trim();
  if (!pk) {
    const dotEnvPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(dotEnvPath)) {
      const content = fs.readFileSync(dotEnvPath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        if (line.slice(0, eqIdx).trim() === 'HEDERA_TESTNET_PRIVATE_KEY') {
          pk = line.slice(eqIdx + 1).trim().replace(/^['"]|['"]$/g, '');
          break;
        }
      }
    }
  }
  if (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk)) {
    throw new Error(
      'Missing or invalid HEDERA_TESTNET_PRIVATE_KEY in environment or .env'
    );
  }
  return pk as Hex;
}

export class LiveHederaSwapSigner implements SwapSigner {
  private readonly client: HederaPublicClient;
  private readonly expectedRecipientEvm: Address;
  private readonly gasLimit: bigint;
  private readonly gasPriceWei: bigint;
  private readonly feeCeilingWei: bigint;

  constructor(params: {
    client: HederaPublicClient;
    expectedRecipientEvm: Address;
    gasLimit: bigint;
    gasPriceWei: bigint;
    feeCeilingWei: bigint;
  }) {
    this.client = params.client;
    this.expectedRecipientEvm = params.expectedRecipientEvm;
    this.gasLimit = params.gasLimit;
    this.gasPriceWei = params.gasPriceWei;
    this.feeCeilingWei = params.feeCeilingWei;
  }

  async signSwap(params: {
    occurrenceKey: string;
    mandateId: string;
    amountWeibars: string;
    minOutUnits: string;
    expiryMs: number;
    beforeSign?: () => void;
  }): Promise<{
    txHash: string;
    nonce: number;
    signedPayload?: string;
  }> {
    if (this.gasLimit * this.gasPriceWei > this.feeCeilingWei) {
      throw new Error(
        `Buffered gas limit fee (${(this.gasLimit * this.gasPriceWei).toString()} wei) exceeds ceiling (${this.feeCeilingWei.toString()} wei)`
      );
    }

    const account = privateKeyToAccount(loadPrivateKeyFromEnv());
    if (
      account.address.toLowerCase() !==
      this.expectedRecipientEvm.toLowerCase()
    ) {
      throw new Error(
        `Signer address ${account.address} does not match pinned recipient ${this.expectedRecipientEvm}`
      );
    }

    const nonce = await this.client.getTransactionCount({
      address: account.address,
    });
    const deadlineSec = BigInt(Math.floor(params.expiryMs / 1000));
    const calldata = encodeFunctionData({
      abi: SAUCERSWAP_V1_ROUTER_ABI,
      functionName: 'swapExactETHForTokens',
      args: [
        BigInt(params.minOutUnits),
        [...PINNED_SWAP_PATH],
        account.address,
        deadlineSec,
      ],
    });

    params.beforeSign?.();
    const signedTxHex = await account.signTransaction({
      to: SAUCERSWAP_V1_ROUTER.evmAddress,
      data: calldata,
      value: BigInt(params.amountWeibars),
      gas: this.gasLimit,
      gasPrice: this.gasPriceWei,
      nonce,
      chainId: HEDERA_TESTNET_CHAIN_ID,
      type: 'legacy',
    });

    const txHash = keccak256(signedTxHex);
    return {
      txHash,
      nonce,
      signedPayload: signedTxHex,
    };
  }
}

export class LiveHederaSwapSubmitter implements SwapSubmitter {
  private readonly client: HederaPublicClient;
  private readonly accountId: string;
  private readonly beforeSauceUnits: bigint | null;
  private readonly minOutUnits: bigint;
  private readonly receiptTimeoutMs: number;
  private readonly requireTransactionCredit: boolean;
  private readonly evidenceByTxHash = new Map<string, LiveReceiptEvidence>();

  constructor(params: {
    client: HederaPublicClient;
    accountId: string;
    beforeSauceUnits?: bigint;
    minOutUnits: bigint;
    receiptTimeoutMs?: number;
    requireTransactionCredit?: boolean;
  }) {
    this.client = params.client;
    this.accountId = params.accountId;
    this.beforeSauceUnits = params.beforeSauceUnits ?? null;
    this.minOutUnits = params.minOutUnits;
    this.requireTransactionCredit = params.requireTransactionCredit ?? false;
    this.receiptTimeoutMs = params.receiptTimeoutMs ?? 60_000;
  }

  getEvidence(txHash: string): LiveReceiptEvidence | null {
    return this.evidenceByTxHash.get(txHash.toLowerCase()) ?? null;
  }

  async broadcast(params: {
    txHash: string;
    nonce: number;
    signedPayload?: string;
  }): Promise<BroadcastResult> {
    if (!params.signedPayload || !params.signedPayload.startsWith('0x')) {
      throw new Error('Missing signedPayload hex for live broadcast');
    }

    try {
      const sentHash = await this.client.sendRawTransaction({
        serializedTransaction: params.signedPayload as Hex,
      });
      if (sentHash.toLowerCase() !== params.txHash.toLowerCase()) {
        return { status: 'UNKNOWN' };
      }

      const receipt = await this.client.waitForTransactionReceipt({
        hash: params.txHash as Hex,
        timeout: this.receiptTimeoutMs,
      });

      if (this.requireTransactionCredit && receipt.transactionHash.toLowerCase() !== params.txHash.toLowerCase()) {
        return { status: 'UNKNOWN' };
      }
      if (receipt.status === 'reverted') {
        return {
          status: 'REVERTED',
          reason: `RELAY_RECEIPT_REVERTED (block ${receipt.blockNumber.toString()})`,
        };
      }

      const mirror = await this.pollMirrorForConfirmedSwap(
        params.txHash as Hex
      );
      const effectiveGasPrice = receipt.effectiveGasPrice ?? 0n;
      const actualFeeWei = receipt.gasUsed * effectiveGasPrice;

      this.evidenceByTxHash.set(params.txHash.toLowerCase(), {
        txHash: params.txHash as Hex,
        blockNumber: receipt.blockNumber.toString(),
        gasUsed: receipt.gasUsed.toString(),
        effectiveGasPriceWei: effectiveGasPrice.toString(),
        actualFeeWei: actualFeeWei.toString(),
        contractResultStatus: mirror.contractResultStatus,
        transactionId: mirror.transactionId,
        consensusTimestamp: mirror.consensusTimestamp,
        afterHbarTinybars: mirror.afterStatus.hbarBalanceTinybars,
        afterSauceUnits: mirror.afterStatus.sauceBalanceUnits,
        sauceDeltaUnits: mirror.sauceDeltaUnits ?? '0',
      });

      return {
        status: 'CONFIRMED',
        sauceDeltaUnits: mirror.sauceDeltaUnits ?? '0',
      };
    } catch {
      // Uncertain broadcast/receipt: return UNKNOWN so OccurrenceRunner stays
      // BROADCAST_PENDING and reconciles by original txHash without retrying.
      return { status: 'UNKNOWN' };
    }
  }

  async reconcile(
    txHash: string,
    expectedBeforeSauceUnits?: string
  ): Promise<ReconcileResult> {
    try {
      const receipt = await this.client
        .getTransactionReceipt({ hash: txHash as Hex })
        .catch(() => null);

      if (!receipt || (this.requireTransactionCredit && receipt.transactionHash.toLowerCase() !== txHash.toLowerCase())) {
        return { status: 'PENDING' };
      }

      if (receipt.status === 'reverted') {
        return {
          status: 'REVERTED',
          reason: `RELAY_RECEIPT_REVERTED (block ${receipt.blockNumber.toString()})`,
        };
      }

      const mirror = await this.fetchMirrorOnce(
        txHash as Hex,
        expectedBeforeSauceUnits
      );
      if (
        mirror.contractResultStatus &&
        mirror.contractResultStatus !== 'SUCCESS'
      ) {
        return {
          status: 'FAILED',
          reason: `MIRROR_CONTRACT_RESULT_${mirror.contractResultStatus}`,
        };
      }

      if (mirror.sauceDeltaUnits === null) {
        return { status: 'PENDING' };
      }

      const effectiveGasPrice = receipt.effectiveGasPrice ?? 0n;
      const actualFeeWei = receipt.gasUsed * effectiveGasPrice;
      const delta = BigInt(mirror.sauceDeltaUnits);

      if (delta < this.minOutUnits && mirror.contractResultStatus === null) {
        return { status: 'PENDING' };
      }

      this.evidenceByTxHash.set(txHash.toLowerCase(), {
        txHash: txHash as Hex,
        blockNumber: receipt.blockNumber.toString(),
        gasUsed: receipt.gasUsed.toString(),
        effectiveGasPriceWei: effectiveGasPrice.toString(),
        actualFeeWei: actualFeeWei.toString(),
        contractResultStatus: mirror.contractResultStatus,
        transactionId: mirror.transactionId,
        consensusTimestamp: mirror.consensusTimestamp,
        afterHbarTinybars: mirror.afterStatus.hbarBalanceTinybars,
        afterSauceUnits: mirror.afterStatus.sauceBalanceUnits,
        sauceDeltaUnits: mirror.sauceDeltaUnits ?? '0',
      });

      return {
        status: 'CONFIRMED',
        sauceDeltaUnits: mirror.sauceDeltaUnits ?? '0',
      };
    } catch {
      return { status: 'UNKNOWN' };
    }
  }

  private async fetchTransactionCredit(consensusTimestamp: string): Promise<{
    transactionId: string | null; sauceDeltaUnits: string | null;
  }> {
    type MirrorTransaction = {
      transaction_id: string;
      consensus_timestamp: string;
      parent_consensus_timestamp: string | null;
      name: string;
      result: string;
      nonce: number;
      token_transfers?: { token_id: string; account: string; amount: number }[];
    };
    const readTransactions = async (path: string) => {
      const response = await fetch(HEDERA_TESTNET_MIRROR_URL + path);
      return response.ok ? (await response.json() as { transactions?: MirrorTransaction[] }).transactions : undefined;
    };
    const isParent = (row: MirrorTransaction) =>
      row.consensus_timestamp === consensusTimestamp && row.nonce === 0 &&
      row.name === 'ETHEREUMTRANSACTION' && row.result === 'SUCCESS';
    const atTimestamp = await readTransactions('/transactions?timestamp=' + encodeURIComponent(consensusTimestamp));
    const transactionId = atTimestamp?.find(isParent)?.transaction_id;
    if (!transactionId) return { transactionId: null, sauceDeltaUnits: null };
    const family = await readTransactions('/transactions/' + encodeURIComponent(transactionId));
    if (!family?.some((row) => row.transaction_id === transactionId && isParent(row))) {
      return { transactionId, sauceDeltaUnits: null };
    }

    // HTS credits normally appear in child records of the Ethereum transaction.
    let netCredit = 0n;
    const seen = new Set<number>();
    for (const row of family) {
      if (row.transaction_id !== transactionId || row.result !== 'SUCCESS' ||
        !(isParent(row) || row.parent_consensus_timestamp === consensusTimestamp)) continue;
      if (!Number.isSafeInteger(row.nonce) || seen.has(row.nonce)) return { transactionId, sauceDeltaUnits: null };
      seen.add(row.nonce);
      for (const transfer of row.token_transfers ?? []) {
        if (transfer.token_id !== SAUCE_TOKEN.accountId || transfer.account !== this.accountId) continue;
        if (!Number.isSafeInteger(transfer.amount)) return { transactionId, sauceDeltaUnits: null };
        netCredit += BigInt(transfer.amount);
      }
    }
    return { transactionId, sauceDeltaUnits: netCredit > 0n ? netCredit.toString() : null };
  }

  private async fetchMirrorOnce(
    txHash: Hex,
    expectedBeforeSauceUnits?: string
  ): Promise<{
    afterStatus: AccountStatus;
    contractResultStatus: string | null;
    transactionId: string | null;
    consensusTimestamp: string | null;
    sauceDeltaUnits: string | null;
  }> {
    const [afterStatus, crRes] = await Promise.all([
      fetchMirrorAccountStatus(this.accountId),
      fetch(`${HEDERA_TESTNET_MIRROR_URL}/contracts/results/${txHash}`).catch(
        () => null
      ),
    ]);

    let contractResultStatus: string | null = null;
    let transactionId: string | null = null;
    let consensusTimestamp: string | null = null;
    let txTokenTransferCredit = 0n;
    let hasTxTokenTransferEvidence = false;

    if (crRes && crRes.ok) {
      const crData = (await crRes.json()) as {
        result?: string;
        timestamp?: string;
        hash?: string;
        to?: string;
      };
      if (this.requireTransactionCredit) {
        const verified = crData.hash?.toLowerCase() === txHash.toLowerCase() &&
          crData.to?.toLowerCase() === SAUCERSWAP_V1_ROUTER.evmAddress.toLowerCase() &&
          crData.result === 'SUCCESS' && crData.timestamp;
        const credit = verified
          ? await this.fetchTransactionCredit(verified)
          : { transactionId: null, sauceDeltaUnits: null };
        return {
          afterStatus,
          contractResultStatus: verified ? 'SUCCESS' : null,
          consensusTimestamp: verified || null,
          ...credit,
        };
      }
      contractResultStatus = crData.result ?? null;
      consensusTimestamp = crData.timestamp ?? null;

      if (consensusTimestamp) {
        const txRes = await fetch(
          `${HEDERA_TESTNET_MIRROR_URL}/transactions?timestamp=${encodeURIComponent(consensusTimestamp)}`
        ).catch(() => null);
        if (txRes && txRes.ok) {
          const txData = (await txRes.json()) as {
            transactions?: Array<{
              transaction_id?: string;
              token_transfers?: Array<{
                token_id?: string;
                account?: string;
                amount?: number;
              }>;
            }>;
          };
          const txEntry = txData.transactions?.[0];
          transactionId = txEntry?.transaction_id ?? null;

          // Check /transactions/{transactionId} for authoritative tx-specific token_transfers.
          let transfers = txEntry?.token_transfers;
          if ((!transfers || transfers.length === 0) && transactionId) {
            const byIdRes = await fetch(
              `${HEDERA_TESTNET_MIRROR_URL}/transactions/${encodeURIComponent(transactionId)}`
            ).catch(() => null);
            if (byIdRes && byIdRes.ok) {
              const byIdData = (await byIdRes.json()) as {
                transactions?: Array<{
                  token_transfers?: Array<{
                    token_id?: string;
                    account?: string;
                    amount?: number;
                  }>;
                }>;
              };
              transfers = byIdData.transactions?.[0]?.token_transfers;
            }
          }

          if (transfers && transfers.length > 0) {
            for (const transfer of transfers) {
              if (
                transfer.token_id === SAUCE_TOKEN.accountId &&
                transfer.account === this.accountId &&
                typeof transfer.amount === 'number' &&
                transfer.amount > 0
              ) {
                txTokenTransferCredit += BigInt(transfer.amount);
                hasTxTokenTransferEvidence = true;
              }
            }
          }
        }
      }
    }

    let sauceDeltaUnits: string | null = null;
    if (hasTxTokenTransferEvidence) {
      sauceDeltaUnits = txTokenTransferCredit.toString();
    } else if (!this.requireTransactionCredit) {
      const baselineBefore =
        expectedBeforeSauceUnits !== undefined
          ? BigInt(expectedBeforeSauceUnits)
          : this.beforeSauceUnits;
      if (baselineBefore !== null && afterStatus.sauceBalanceUnits !== null) {
        const afterSauce = BigInt(afterStatus.sauceBalanceUnits);
        const delta = afterSauce - baselineBefore;
        sauceDeltaUnits = (delta >= 0n ? delta : 0n).toString();
      }
    }

    return {
      afterStatus,
      contractResultStatus,
      transactionId,
      consensusTimestamp,
      sauceDeltaUnits,
    };
  }

  private async pollMirrorForConfirmedSwap(txHash: Hex): Promise<{
    afterStatus: AccountStatus;
    contractResultStatus: string | null;
    transactionId: string | null;
    consensusTimestamp: string | null;
    sauceDeltaUnits: string | null;
  }> {
    const maxAttempts = 12;
    let last: Awaited<ReturnType<LiveHederaSwapSubmitter['fetchMirrorOnce']>> | null =
      null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      last = await this.fetchMirrorOnce(txHash);
      if (
        last.afterStatus.sauceAssociated === true &&
        last.sauceDeltaUnits !== null &&
        BigInt(last.sauceDeltaUnits) >= this.minOutUnits &&
        last.contractResultStatus !== null
      ) {
        return last;
      }
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 2500));
      }
    }

    if (!last) {
      throw new Error('Failed to fetch Mirror Node post-swap status');
    }
    return last;
  }
}
