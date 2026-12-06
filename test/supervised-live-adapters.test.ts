import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HederaTestnetHcsAdapter } from '../src/hcs/testnetPublisher.js';
import { SAUCE_TOKEN, SAUCERSWAP_V1_ROUTER } from '../src/preflight/constants.js';
import { LiveHederaSwapSigner, LiveHederaSwapSubmitter, type HederaPublicClient } from '../src/testnet/liveAdapter.js';
import { SUPERVISED_PAYER_ACCOUNT_ID, SUPERVISED_TOPIC_ID } from '../src/testnet/supervisedSettlement.js';

const hash = '0x' + 'a'.repeat(64);
const timestamp = '1796500002.000000000';
const transactionId = '0.0.111-1796500001-000000000';

test('strict swap adapter credits only the original Ethereum transaction and its successful child records', async (t) => {
  const original = {
    transaction_id: transactionId, nonce: 0, name: 'ETHEREUMTRANSACTION',
    consensus_timestamp: timestamp, parent_consensus_timestamp: null, result: 'SUCCESS',
  };
  const child = {
    ...original, nonce: 1, name: 'CRYPTOTRANSFER', parent_consensus_timestamp: timestamp,
    consensus_timestamp: '1796500002.000000001',
  };
  const credit = (amount: number) => ({ account: SUPERVISED_PAYER_ACCOUNT_ID, token_id: SAUCE_TOKEN.accountId, amount });
  let family: unknown[] = [
    original,
    { ...child, token_transfers: [credit(12), credit(-2)] },
    { ...child, nonce: 2, result: 'REVERTED_SUCCESS', token_transfers: [credit(50)] },
    { ...child, nonce: 3, parent_consensus_timestamp: '1796500003.000000000', token_transfers: [credit(60)] },
  ];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    if (input.includes('/accounts/') && input.includes('/tokens?')) {
      return Response.json({ tokens: [{ token_id: SAUCE_TOKEN.accountId, balance: 1234567 }] });
    }
    if (input.includes('/accounts/')) {
      return Response.json({ account: SUPERVISED_PAYER_ACCOUNT_ID, balance: { balance: 1_000_000_000 } });
    }
    if (input.includes('/contracts/results/')) {
      return Response.json({ hash, to: SAUCERSWAP_V1_ROUTER.evmAddress, result: 'SUCCESS', timestamp });
    }
    if (input.includes('/transactions?timestamp=')) return Response.json({ transactions: [original] });
    assert.ok(input.endsWith('/transactions/' + transactionId));
    return Response.json({ transactions: family });
  });
  const client = { getTransactionReceipt: async () => ({
    status: 'success', transactionHash: hash, blockNumber: 1n, gasUsed: 2n, effectiveGasPrice: 3n,
  }) } as unknown as HederaPublicClient;
  const adapter = new LiveHederaSwapSubmitter({
    client, accountId: SUPERVISED_PAYER_ACCOUNT_ID, minOutUnits: 10n,
    requireTransactionCredit: true, beforeSauceUnits: 0n,
  });
  assert.deepEqual(await adapter.reconcile(hash), { status: 'CONFIRMED', sauceDeltaUnits: '10' });
  assert.equal(adapter.getEvidence(hash)?.transactionId, transactionId);
  const strictUnknown = new LiveHederaSwapSubmitter({
    client, accountId: SUPERVISED_PAYER_ACCOUNT_ID, minOutUnits: 10n,
    requireTransactionCredit: true, beforeSauceUnits: 0n,
  });
  family = [original];
  assert.deepEqual(await strictUnknown.reconcile(hash), { status: 'PENDING' });
});

test('live adapters reject an over-cap swap and oversized HCS message before signing', async () => {
  const signer = new LiveHederaSwapSigner({
    client: {} as HederaPublicClient, expectedRecipientEvm: SAUCERSWAP_V1_ROUTER.evmAddress,
    gasLimit: 100n, gasPriceWei: 20n, feeCeilingWei: 1999n,
  });
  await assert.rejects(signer.signSwap({
    occurrenceKey: 'test', mandateId: 'test', minOutUnits: '1', amountWeibars: '100', expiryMs: 1,
  }), /exceeds ceiling/);
  await assert.rejects(new HederaTestnetHcsAdapter().submitMessage({
    txId: 'unused', topicId: SUPERVISED_TOPIC_ID, messageJson: 'a'.repeat(1025),
    maxTransactionFeeHbar: '0.05', singleAttempt: true,
  }), /HCS_SINGLE_MESSAGE_SIZE_EXCEEDED/);
});
