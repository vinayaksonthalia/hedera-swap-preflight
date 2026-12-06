import { PrivateKey } from '@hashgraph/sdk';
import { privateKeyToAccount } from 'viem/accounts';
import {
  createHederaTestnetClient, fetchMirrorAccountStatus, fetchVerifiedQuote, simulateSwapReadOnly,
} from '../adapters/hedera.js';
import { HederaTestnetHcsAdapter } from '../hcs/testnetPublisher.js';
import { HEDERA_TESTNET_CHAIN_ID, HEDERA_TESTNET_MIRROR_URL } from '../preflight/constants.js';
import { calculateMinOut, convertHbarAmount, formatUnits, parseDecimalToUnits } from '../preflight/units.js';
import {
  LiveHederaSwapSigner, LiveHederaSwapSubmitter, loadPrivateKeyFromEnv,
} from './liveAdapter.js';
import {
  parseConsensusTimestampNs, sha256Hex, SUPERVISED_HCS_PER_TX_CAP_HBAR,
  SUPERVISED_PAYER_ACCOUNT_ID, SUPERVISED_SWAP_FEE_CEILING_HBAR,
  SUPERVISED_SWAP_PRINCIPAL_HBAR, SUPERVISED_TOPIC_ID, SUPERVISED_TOTAL_MAX_DEBIT_HBAR,
  type SupervisedHcsSubmitter, type SupervisedSwapSigner, type SupervisedSwapSubmitter,
} from './supervisedSettlement.js';

type PublishedKey = { _type?: string; key?: string } | null | undefined;
export type KeyCheck = 'MATCH' | 'MISMATCH' | 'UNAVAILABLE' | 'UNSUPPORTED_KEY_STRUCTURE';

export function comparePublishedKey(derivedRawKey: string | undefined, published: PublishedKey): KeyCheck {
  if (!published) return 'UNAVAILABLE';
  if (published._type !== 'ECDSA_SECP256K1' && published._type !== 'ED25519') {
    return 'UNSUPPORTED_KEY_STRUCTURE';
  }
  if (!derivedRawKey || !published.key) return 'UNAVAILABLE';
  return published._type === 'ECDSA_SECP256K1' && published.key.toLowerCase() === derivedRawKey.toLowerCase()
    ? 'MATCH' : 'MISMATCH';
}

async function readMirror<T>(path: string): Promise<T | null> {
  try {
    const response = await fetch(HEDERA_TESTNET_MIRROR_URL + path, { signal: AbortSignal.timeout(10_000) });
    return response.ok ? await response.json() as T : null;
  } catch {
    return null;
  }
}

export async function checkSupervisedKeys() {
  const [payer, topic] = await Promise.all([
    readMirror<{ account?: string; key?: PublishedKey; deleted?: boolean; evm_address?: string }>(
      '/accounts/' + SUPERVISED_PAYER_ACCOUNT_ID),
    readMirror<{
      topic_id?: string; submit_key?: PublishedKey; deleted?: boolean;
      admin_key?: unknown; fee_schedule_key?: unknown; custom_fees?: { fixed_fees?: unknown[] };
    }>('/topics/' + SUPERVISED_TOPIC_ID),
  ]);
  let rawKey: string | undefined;
  let evmAddress: string | undefined;
  try {
    const key = loadPrivateKeyFromEnv();
    rawKey = PrivateKey.fromStringECDSA(key).publicKey.toStringRaw();
    evmAddress = privateKeyToAccount(key).address.toLowerCase();
  } catch {
    // SDK errors can contain key material. Expose only the check outcome.
  }
  const payerKey = comparePublishedKey(rawKey, payer?.account === SUPERVISED_PAYER_ACCOUNT_ID &&
    payer.deleted === false ? payer.key : undefined);
  const hcsSubmitKey = comparePublishedKey(rawKey, topic?.topic_id === SUPERVISED_TOPIC_ID &&
    topic.deleted === false ? topic.submit_key : undefined);
  return {
    payerKey,
    hcsSubmitKey,
    payerEvmAddress: payerKey === 'MATCH' && evmAddress !== undefined &&
      payer?.evm_address?.toLowerCase() === evmAddress ? 'MATCH' : payerKey === 'MATCH' ? 'MISMATCH' : payerKey,
    immutableTopicWithoutCustomFees: topic?.admin_key === null && topic.fee_schedule_key === null &&
      Array.isArray(topic.custom_fees?.fixed_fees) && topic.custom_fees.fixed_fees.length === 0,
  };
}

export interface SupervisedLiveAdapters {
  checkKeys(): ReturnType<typeof checkSupervisedKeys>;
  hcs: SupervisedHcsSubmitter;
  prepareSwap(params: {
    minOutUnits: string; expiryMs: number; beforeSign: () => void;
  }): Promise<{
    quotedAtMs: number;
    maximumGasHbar: string;
    signer: SupervisedSwapSigner;
  }>;
  swap: SupervisedSwapSubmitter;
}

export function createSupervisedLiveAdapters(): SupervisedLiveAdapters {
  const client = createHederaTestnetClient(undefined, 0);
  const hcsNetwork = new HederaTestnetHcsAdapter(SUPERVISED_PAYER_ACCOUNT_ID);
  const swapNetwork = new LiveHederaSwapSubmitter({
    client, accountId: SUPERVISED_PAYER_ACCOUNT_ID, minOutUnits: 1n, requireTransactionCredit: true,
  });
  const amount = convertHbarAmount(SUPERVISED_SWAP_PRINCIPAL_HBAR);
  let signedPayload: string | undefined;
  let signedHash: string | undefined;

  const confirmedSwap = (txHash: string) => {
    const evidence = swapNetwork.getEvidence(txHash);
    if (evidence?.contractResultStatus !== 'SUCCESS' || !evidence.consensusTimestamp ||
      !evidence.transactionId || BigInt(evidence.sauceDeltaUnits) <= 0n) return null;
    return {
      status: 'CONFIRMED' as const,
      recipient: SUPERVISED_PAYER_ACCOUNT_ID,
      creditedSauceUnits: evidence.sauceDeltaUnits,
      consensusTimestamp: evidence.consensusTimestamp,
    };
  };

  return {
    checkKeys: checkSupervisedKeys,
    hcs: {
      prepareTxId: () => hcsNetwork.generateTransactionId(SUPERVISED_PAYER_ACCOUNT_ID),
      submit: async ({ txId, topicId, payloadJson }) => {
        if (topicId !== SUPERVISED_TOPIC_ID || !txId.startsWith(SUPERVISED_PAYER_ACCOUNT_ID + '@')) {
          throw new Error('UNPINNED_HCS_TRANSACTION');
        }
        const keys = await checkSupervisedKeys();
        if (keys.payerKey !== 'MATCH' || keys.hcsSubmitKey !== 'MATCH' || !keys.immutableTopicWithoutCustomFees) {
          throw new Error('HCS_KEY_OR_TOPIC_CHECK_FAILED');
        }
        await hcsNetwork.submitMessage({
          txId, topicId, messageJson: payloadJson,
          maxTransactionFeeHbar: SUPERVISED_HCS_PER_TX_CAP_HBAR, singleAttempt: true,
        });
        return { status: 'UNCERTAIN', error: 'MIRROR_CONFIRMATION_REQUIRED' };
      },
      reconcile: async ({ topicId, txId, payloadSha256 }) => {
        const tx = await hcsNetwork.reconcileTransaction(txId);
        if (tx.status !== 'CONFIRMED' || tx.topicId !== topicId || !tx.consensusTimestamp ||
          parseConsensusTimestampNs(tx.consensusTimestamp) === null) return { found: false };
        const message = await readMirror<{
          topic_id: string; sequence_number: number; consensus_timestamp: string; message: string;
        }>('/topics/messages/' + encodeURIComponent(tx.consensusTimestamp));
        if (!message || message.topic_id !== topicId || message.consensus_timestamp !== tx.consensusTimestamp ||
          !Number.isSafeInteger(message.sequence_number) || message.sequence_number <= 0 ||
          typeof message.message !== 'string' ||
          sha256Hex(Buffer.from(message.message, 'base64')) !== payloadSha256) return { found: false };
        return { found: true, sequenceNumber: message.sequence_number, consensusTimestamp: tx.consensusTimestamp };
      },
    },
    prepareSwap: async ({ minOutUnits, expiryMs, beforeSign }) => {
      const account = await fetchMirrorAccountStatus(SUPERVISED_PAYER_ACCOUNT_ID);
      if (account.accountId !== SUPERVISED_PAYER_ACCOUNT_ID || !account.evmAddress || !account.sauceAssociated ||
        BigInt(account.hbarBalanceTinybars ?? '0') < parseDecimalToUnits(SUPERVISED_TOTAL_MAX_DEBIT_HBAR, 8)) {
        throw new Error('PAYER_BALANCE_OR_ASSOCIATION_CHECK_FAILED');
      }
      if (await client.getChainId() !== HEDERA_TESTNET_CHAIN_ID) throw new Error('WRONG_CHAIN');
      const quote = await fetchVerifiedQuote(client, amount.tinybarsQuoteUnits);
      const minOut = BigInt(minOutUnits);
      if (calculateMinOut(quote.expectedSauceOut, 100) < minOut) throw new Error('APPROVED_MIN_OUT_NOT_MET');
      const simulation = await simulateSwapReadOnly(client, {
        account: account.evmAddress, recipient: account.evmAddress, minOut,
        weibarsTxValue: amount.weibarsTxValue, deadlineUnix: BigInt(Math.floor(expiryMs / 1000)),
      });
      if (!simulation.succeeded || !simulation.estimatedGas || !simulation.gasPriceWei) {
        throw new Error('FRESH_SIMULATION_REQUIRED');
      }
      const gasLimit = (BigInt(simulation.estimatedGas) * 120n + 99n) / 100n;
      const gasPriceWei = BigInt(simulation.gasPriceWei);
      const feeCeilingWei = parseDecimalToUnits(SUPERVISED_SWAP_FEE_CEILING_HBAR, 18);
      if (gasLimit <= 0n || gasPriceWei <= 0n || gasLimit * gasPriceWei > feeCeilingWei) {
        throw new Error('SWAP_GAS_CAP_EXCEEDED');
      }
      const signer = new LiveHederaSwapSigner({
        client, expectedRecipientEvm: account.evmAddress, gasLimit, gasPriceWei, feeCeilingWei,
      });
      return {
        quotedAtMs: quote.quotedAtMs,
        maximumGasHbar: formatUnits(gasLimit * gasPriceWei, 18),
        signer: {
          sign: async ({ intentId, minOutUnits: requestedMinOut, recipient }) => {
            if (requestedMinOut !== minOutUnits || recipient !== SUPERVISED_PAYER_ACCOUNT_ID) {
              throw new Error('UNAPPROVED_SWAP_PARAMETERS');
            }
            const signed = await signer.signSwap({
              occurrenceKey: intentId, mandateId: intentId, amountWeibars: amount.weibarsTxValue.toString(),
              minOutUnits, expiryMs, beforeSign,
            });
            signedPayload = signed.signedPayload;
            signedHash = signed.txHash;
            return { txHash: signed.txHash, nonce: String(signed.nonce) };
          },
        },
      };
    },
    swap: {
      broadcast: async ({ txHash, nonce }) => {
        if (!signedPayload || signedHash !== txHash) return { status: 'UNCERTAIN', error: 'SIGNED_BYTES_UNAVAILABLE' };
        const payload = signedPayload;
        signedPayload = undefined;
        const result = await swapNetwork.broadcast({ txHash, nonce: Number(nonce), signedPayload: payload });
        if (result.status === 'REVERTED') return { status: 'FAILED', error: result.reason };
        return confirmedSwap(txHash) ?? { status: 'UNCERTAIN', error: 'MIRROR_CONFIRMATION_REQUIRED' };
      },
      reconcile: async ({ txHash }) => {
        const result = await swapNetwork.reconcile(txHash);
        if (result.status === 'REVERTED' || result.status === 'FAILED') return { status: 'FAILED', error: result.reason };
        return confirmedSwap(txHash) ?? { status: 'PENDING' };
      },
    },
  };
}
