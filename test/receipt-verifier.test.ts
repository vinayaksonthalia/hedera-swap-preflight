import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  MIRROR_NODE_BASE_URL,
  RECORDED_GATE4_SWAP,
  RECORDED_HCS_TOPIC,
  RETROSPECTIVE_DISCLAIMER,
  verifyRecordedGate4Evidence,
  type FetchLike,
  type VerifyRecordedGate4Result,
} from '../src/web/receiptVerifier.js';
import { createWorkbenchServer } from '../src/web/server.js';

function b64Json(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

function makeMatchFetch(): FetchLike {
  return async (input) => {
    const url = String(input);
    if (url.startsWith(`${MIRROR_NODE_BASE_URL}/contracts/results/`)) {
      return new Response(
        JSON.stringify({
          hash: RECORDED_GATE4_SWAP.txHash,
          result: 'SUCCESS',
          status: '0x1',
          to: RECORDED_GATE4_SWAP.expectedRouterEvmAddress,
          timestamp: '1796499570.000000000',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith(`${MIRROR_NODE_BASE_URL}/transactions/`)) {
      return new Response(
        JSON.stringify({
          transactions: [
            {
              transaction_id: RECORDED_GATE4_SWAP.txId,
              consensus_timestamp: '1796499570.000000000',
              result: 'SUCCESS',
              token_transfers: [],
            },
            {
              transaction_id: RECORDED_GATE4_SWAP.txId,
              consensus_timestamp: '1796499570.000000001',
              result: 'SUCCESS',
              token_transfers: [
                {
                  token_id: RECORDED_GATE4_SWAP.expectedSauceTokenId,
                  account: RECORDED_GATE4_SWAP.expectedRecipientAccountId,
                  amount: 5554399,
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.startsWith(`${MIRROR_NODE_BASE_URL}/topics/`)) {
      return new Response(
        JSON.stringify({
          messages: [
            {
              sequence_number: 1,
              consensus_timestamp: '1796500100.000000000',
              message: b64Json({
                recordId: RECORDED_HCS_TOPIC.expectedSeq1Hold.recordId,
                decision: 'HOLD',
                recordType: 'RETROSPECTIVE_AUDIT_RECORD',
                provenance: 'DEMO_ADAPTED_REPLAY',
                txHash: null,
              }),
            },
            {
              sequence_number: 2,
              consensus_timestamp: '1796500105.000000000',
              message: b64Json({
                recordId: RECORDED_HCS_TOPIC.expectedSeq2Execute.recordId,
                decision: 'EXECUTE',
                recordType: 'RETROSPECTIVE_AUDIT_RECORD',
                provenance: 'DEMO_ADAPTED_REPLAY',
                txHash: RECORDED_GATE4_SWAP.txHash,
              }),
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  };
}

describe('Recorded Gate 4 Mirror Node Verification (offline mocks)', () => {
  let server: http.Server | null = null;

  afterEach(async () => {
    if (server) {
      const s = server;
      server = null;
      await new Promise<void>((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections?.();
      });
    }
  });

  it('returns MATCH for swap + child token_transfers, HCS seq 1 HOLD (txHash: null), and HCS seq 2 EXECUTE with post-swap retrospective disclaimer', async () => {
    const res = await verifyRecordedGate4Evidence({
      fetchImpl: makeMatchFetch(),
      nowFn: () => 1_796_600_000_000,
    });

    assert.equal(res.swapCheck.status, 'MATCH');
    assert.equal(res.hcsHoldCheck.status, 'MATCH');
    assert.equal(res.hcsExecuteCheck.status, 'MATCH');
    assert.equal(res.publishedAfterSwap, true);
    assert.equal(res.retrospectiveDisclaimer, RETROSPECTIVE_DISCLAIMER);
    assert.equal(res.hashscanTopicUrl, RECORDED_HCS_TOPIC.hashscanTopicUrl);
    assert.equal(res.swapCheck.observed?.creditedSauceUnits, '5554399');
    assert.equal(res.hcsHoldCheck.observed?.txHash, null);
    assert.equal(res.hcsExecuteCheck.observed?.txHash, RECORDED_GATE4_SWAP.txHash);
  });

  it('returns MISMATCH when SAUCE amount is wrong, HOLD carries swap txHash, or EXECUTE recordId mismatches', async () => {
    const mismatchFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.startsWith(`${MIRROR_NODE_BASE_URL}/contracts/results/`)) {
        return new Response(
          JSON.stringify({
            hash: RECORDED_GATE4_SWAP.txHash,
            result: 'SUCCESS',
            to: RECORDED_GATE4_SWAP.expectedRouterEvmAddress,
            timestamp: '1796499570.000000000',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith(`${MIRROR_NODE_BASE_URL}/transactions/`)) {
        return new Response(
          JSON.stringify({
            transactions: [
              {
                transaction_id: RECORDED_GATE4_SWAP.txId,
                consensus_timestamp: '1796499570.000000001',
                token_transfers: [
                  {
                    token_id: RECORDED_GATE4_SWAP.expectedSauceTokenId,
                    account: RECORDED_GATE4_SWAP.expectedRecipientAccountId,
                    amount: 1000,
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          messages: [
            {
              sequence_number: 1,
              consensus_timestamp: '1796500100.000000000',
              message: b64Json({
                recordId: RECORDED_HCS_TOPIC.expectedSeq1Hold.recordId,
                decision: 'HOLD',
                recordType: 'RETROSPECTIVE_AUDIT_RECORD',
                provenance: 'DEMO_ADAPTED_REPLAY',
                txHash: RECORDED_GATE4_SWAP.txHash,
              }),
            },
            {
              sequence_number: 2,
              consensus_timestamp: '1796500105.000000000',
              message: b64Json({
                recordId: 'wrong-record-id',
                decision: 'EXECUTE',
                recordType: 'RETROSPECTIVE_AUDIT_RECORD',
                provenance: 'DEMO_ADAPTED_REPLAY',
                txHash: RECORDED_GATE4_SWAP.txHash,
              }),
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const res = await verifyRecordedGate4Evidence({ fetchImpl: mismatchFetch });
    assert.equal(res.swapCheck.status, 'MISMATCH');
    assert.match(res.swapCheck.detail, /SAUCE credited=1000/);
    assert.equal(res.hcsHoldCheck.status, 'MISMATCH');
    assert.match(res.hcsHoldCheck.detail, /txHash=/);
    assert.equal(res.hcsExecuteCheck.status, 'MISMATCH');
    assert.match(res.hcsExecuteCheck.detail, /wrong-record-id/);
  });

  it('returns UNAVAILABLE on HTTP 503 and request timeout without throwing', async () => {
    const http503Fetch: FetchLike = async () =>
      new Response('Service Unavailable', { status: 503 });

    const res503 = await verifyRecordedGate4Evidence({ fetchImpl: http503Fetch });
    assert.equal(res503.swapCheck.status, 'UNAVAILABLE');
    assert.equal(res503.hcsHoldCheck.status, 'UNAVAILABLE');
    assert.equal(res503.hcsExecuteCheck.status, 'UNAVAILABLE');

    const timeoutFetch: FetchLike = async (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const resTimeout = await verifyRecordedGate4Evidence({
      fetchImpl: timeoutFetch,
      timeoutMs: 25,
    });
    assert.equal(resTimeout.swapCheck.status, 'UNAVAILABLE');
    assert.match(resTimeout.swapCheck.detail, /timed out/);
    assert.equal(resTimeout.hcsHoldCheck.status, 'UNAVAILABLE');
    assert.equal(resTimeout.hcsExecuteCheck.status, 'UNAVAILABLE');
  });

  it('serves GET /api/verify-recorded-receipt and exposes hashscanTopicUrl in GET /api/workbench-info', async () => {
    server = createWorkbenchServer({
      mirrorFetch: makeMatchFetch(),
      nowFn: () => 1_796_600_000_000,
    });
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const infoRes = await fetch(`${baseUrl}/api/workbench-info`);
    assert.equal(infoRes.status, 200);
    const info = (await infoRes.json()) as {
      verifiedGate4Execution: { hashscanTopicUrl: string };
    };
    assert.equal(
      info.verifiedGate4Execution.hashscanTopicUrl,
      RECORDED_HCS_TOPIC.hashscanTopicUrl
    );

    const verifyRes = await fetch(`${baseUrl}/api/verify-recorded-receipt`);
    assert.equal(verifyRes.status, 200);
    const body = (await verifyRes.json()) as VerifyRecordedGate4Result;
    assert.equal(body.swapCheck.status, 'MATCH');
    assert.equal(body.hcsHoldCheck.status, 'MATCH');
    assert.equal(body.hcsExecuteCheck.status, 'MATCH');
    assert.equal(body.publishedAfterSwap, true);
  });
});
