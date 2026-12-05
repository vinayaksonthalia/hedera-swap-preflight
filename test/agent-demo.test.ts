import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHederaTestnetClient } from '../src/adapters/hedera.js';
import {
  evaluateWithModelAdapter,
  type ModelTransport,
} from '../src/adapters/model.js';
import {
  LiveHederaSwapSigner,
  LiveHederaSwapSubmitter,
} from '../src/testnet/liveAdapter.js';
import {
  DEFAULT_SLIPPAGE_BPS,
  HEDERA_TESTNET_CHAIN_ID,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../src/preflight/constants.js';
import type { EvaluationInput, RouteIdentity } from '../src/preflight/types.js';
import { calculateMinOut, parseDecimalToUnits } from '../src/preflight/units.js';
import { OccurrenceStore } from '../src/testnet/occurrenceStore.js';
import {
  OccurrenceRunner,
  type BroadcastResult,
  type ModelGatedRunRequest,
  type ReconcileResult,
  type SwapSigner,
  type SwapSubmitter,
} from '../src/testnet/runner.js';

const TX_HASH_1 =
  '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';

const MANDATE_ID = 'mandate-agent-demo-001';
const PINNED_RECIPIENT = '0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113';
const AMOUNT_WEIBARS = '100000000000000000'; // 0.1 HBAR
const MAX_BUDGET_WEIBARS = '200000000000000000'; // 0.2 HBAR
const FRESH_EXPECTED_OUT = '5549111';
const EXPECTED_MIN_OUT = calculateMinOut(
  BigInt(FRESH_EXPECTED_OUT),
  DEFAULT_SLIPPAGE_BPS
).toString();
const ESTIMATED_FEE_WEI = parseDecimalToUnits('1.65', 18).toString();
const FEE_CEILING_WEI = parseDecimalToUnits('2.5', 18).toString();

const BASE_NOW_MS = 1_796_500_000_000;
const EXPIRY_MS = BASE_NOW_MS + 300_000;

const PINNED_ROUTE: RouteIdentity = {
  environment: 'testnet',
  chainId: HEDERA_TESTNET_CHAIN_ID,
  venue: 'SaucerSwap',
  version: 'v1',
  operation: 'swap',
  routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
  inputToken: WHBAR_TOKEN.evmAddress,
  outputToken: SAUCE_TOKEN.evmAddress,
  recipient: PINNED_RECIPIENT,
};

function makePartialReplayEvaluationInput(occurrenceKey: string): EvaluationInput {
  return {
    occurrenceKey,
    evaluatedAtIso: new Date(BASE_NOW_MS).toISOString(),
    expiresAtIso: new Date(EXPIRY_MS).toISOString(),
    staleAfterSeconds: 3600,
    route: PINNED_ROUTE,
    trustedSources: ['saucerswap-status-official'],
    notices: [
      {
        noticeId: 'demo-notice-v1-incident',
        incidentId: 'inc-demo-v1',
        revision: 1,
        publishedAtIso: new Date(BASE_NOW_MS - 120_000).toISOString(),
        sourceId: 'saucerswap-status-official',
        provenance: 'adapted',
        title: 'SaucerSwap V1 Testnet WHBAR/SAUCE swaps paused',
        body: 'SaucerSwap V1 swaps on router 0.0.19264 for WHBAR/SAUCE are paused while routing is investigated.',
      },
      {
        noticeId: 'demo-notice-v2-only-clearance',
        incidentId: 'inc-demo-v2',
        revision: 2,
        publishedAtIso: new Date(BASE_NOW_MS - 60_000).toISOString(),
        sourceId: 'saucerswap-status-official',
        provenance: 'adapted',
        title: 'SaucerSwap V2-only swaps restored',
        body: 'V2-only swaps are restored; SaucerSwap V1 swaps remain paused.',
      },
    ],
  };
}

function makeClearedReplayEvaluationInput(occurrenceKey: string): EvaluationInput {
  return {
    occurrenceKey,
    evaluatedAtIso: new Date(BASE_NOW_MS).toISOString(),
    expiresAtIso: new Date(EXPIRY_MS).toISOString(),
    staleAfterSeconds: 3600,
    route: PINNED_ROUTE,
    trustedSources: ['saucerswap-status-official'],
    notices: [
      {
        noticeId: 'demo-notice-v1-cleared',
        incidentId: 'inc-demo-v1',
        revision: 3,
        publishedAtIso: new Date(BASE_NOW_MS - 30_000).toISOString(),
        sourceId: 'saucerswap-status-official',
        provenance: 'adapted',
        title: 'SaucerSwap V1 Testnet WHBAR/SAUCE swaps resolved',
        body: 'SaucerSwap V1 Testnet swaps on router 0.0.19264 for WHBAR/SAUCE are fully operational and resolved.',
      },
    ],
  };
}

function makeQuoteBoundRequest(occurrenceKey: string): ModelGatedRunRequest {
  return {
    occurrenceKey,
    dueWindow: `demo-${occurrenceKey}`,
    expiryMs: EXPIRY_MS,
    policyRevision: 'policy-v1',
    evidenceRevision: 'ev-rev-10',
    expectedEvidenceRevision: 'ev-rev-10',
    evaluationInput: makeClearedReplayEvaluationInput(occurrenceKey),
    modelDecision: {
      recommendation: 'EXECUTE',
      relevantNoticeIds: ['demo-notice-v1-cleared'],
      supportingText: [
        'SaucerSwap V1 Testnet swaps on router 0.0.19264 for WHBAR/SAUCE are fully operational and resolved.',
      ],
    },
    quote: {
      quoteTimestampMs: BASE_NOW_MS - 2_000,
      maxQuoteAgeMs: 30_000,
    },
    quoteBinding: {
      freshExpectedOutUnits: FRESH_EXPECTED_OUT,
      slippageBps: DEFAULT_SLIPPAGE_BPS,
      preparedMinOutUnits: EXPECTED_MIN_OUT,
      pinnedAmountWeibars: AMOUNT_WEIBARS,
      pinnedRecipient: PINNED_RECIPIENT,
      estimatedFeeWei: ESTIMATED_FEE_WEI,
      feeCeilingWei: FEE_CEILING_WEI,
    },
    route: PINNED_ROUTE,
    budget: {
      mandateId: MANDATE_ID,
      amountWeibars: AMOUNT_WEIBARS,
      minOutUnits: EXPECTED_MIN_OUT,
    },
    nowMs: BASE_NOW_MS,
  };
}

describe('Gate 4 agent-demo quote binding & mock safety tests', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hedera-agent-demo-'));
    dbPath = path.join(tmpDir, 'agent-demo.sqlite');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects changed quote before signing so old minOut is never signed (zero signing calls)', async () => {
    const store = new OccurrenceStore(dbPath);
    store.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let broadcastCalls = 0;

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_1, nonce: 0 };
      },
    };
    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return { status: 'CONFIRMED', sauceDeltaUnits: FRESH_EXPECTED_OUT };
      },
      async reconcile(): Promise<ReconcileResult> {
        return { status: 'CONFIRMED', sauceDeltaUnits: FRESH_EXPECTED_OUT };
      },
    };

    const runner = new OccurrenceRunner(store, signer, submitter);

    // Case A: quote changed right before signing (via getLatestPreSignState).
    const changedPreSignReq = makeQuoteBoundRequest('occ-quote-changed-presign');
    changedPreSignReq.getLatestPreSignState = () => ({
      quoteBinding: {
        freshExpectedOutUnits: '5100000', // Lower live quote -> preparedMinOutUnits is now stale!
      },
    });
    const resA = await runner.executeWithModelGate(changedPreSignReq);
    assert.equal(resA.status, 'POLICY_BLOCKED');
    assert.match(resA.reason ?? '', /QUOTE_CHANGED: MIN_OUT_MISMATCH/);
    assert.equal(store.getMandate(MANDATE_ID)?.reservedWeibars, '0');

    // Case B: estimated fee exceeds fee ceiling.
    const feeExceededReq = makeQuoteBoundRequest('occ-fee-ceiling-exceeded');
    feeExceededReq.quoteBinding = {
      ...feeExceededReq.quoteBinding!,
      estimatedFeeWei: parseDecimalToUnits('2.6', 18).toString(),
    };
    const resB = await runner.executeWithModelGate(feeExceededReq);
    assert.equal(resB.status, 'POLICY_BLOCKED');
    assert.match(resB.reason ?? '', /FEE_CEILING_EXCEEDED/);

    assert.equal(signCalls, 0);
    assert.equal(broadcastCalls, 0);

    store.close();
  });

  it('prevents duplicate execution when the same occurrenceKey is re-triggered', async () => {
    const store = new OccurrenceStore(dbPath);
    store.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let broadcastCalls = 0;

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_1, nonce: 1 };
      },
    };
    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return { status: 'CONFIRMED', sauceDeltaUnits: FRESH_EXPECTED_OUT };
      },
      async reconcile(): Promise<ReconcileResult> {
        return { status: 'CONFIRMED', sauceDeltaUnits: FRESH_EXPECTED_OUT };
      },
    };

    const runner = new OccurrenceRunner(store, signer, submitter);
    const req = makeQuoteBoundRequest('occ-dup-prevention');

    const first = await runner.executeWithModelGate(req);
    assert.equal(first.status, 'CONFIRMED');
    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);

    const second = await runner.executeWithModelGate({
      ...req,
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(second.status, 'ALREADY_CONFIRMED');
    assert.equal(second.signed, false);
    assert.equal(second.broadcast, false);
    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);

    store.close();
  });

  it('fails closed to HOLD on model failure or invalid output with zero signing calls', async () => {
    const store = new OccurrenceStore(dbPath);
    store.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_1, nonce: 0 };
      },
    };
    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        return { status: 'CONFIRMED', sauceDeltaUnits: FRESH_EXPECTED_OUT };
      },
      async reconcile(): Promise<ReconcileResult> {
        return { status: 'CONFIRMED', sauceDeltaUnits: FRESH_EXPECTED_OUT };
      },
    };

    const brokenTransport: ModelTransport = {
      async complete() {
        return 'not-valid-json{{{';
      },
    };

    const evalInput = makeClearedReplayEvaluationInput('occ-model-invalid');
    const modelResult = await evaluateWithModelAdapter(
      { route: PINNED_ROUTE, notices: evalInput.notices },
      brokenTransport
    );
    assert.equal(modelResult.valid, false);
    assert.equal(modelResult.recommendation, 'HOLD');

    const runner = new OccurrenceRunner(store, signer, submitter);
    const req = makeQuoteBoundRequest('occ-model-invalid');
    req.evaluationInput = evalInput;
    req.modelDecision = {
      recommendation: modelResult.recommendation,
      reason: modelResult.validationError ?? 'MODEL_INVALID',
    };

    const res = await runner.executeWithModelGate(req);
    assert.equal(res.status, 'HELD');
    assert.equal(signCalls, 0);

    store.close();
  });

  it('holds on partial/unrelated replay and executes mock swap on matching clearance', async () => {
    const store = new OccurrenceStore(dbPath);
    store.upsertMandate(MANDATE_ID, MAX_BUDGET_WEIBARS, BASE_NOW_MS);

    let signCalls = 0;
    let broadcastCalls = 0;

    const signer: SwapSigner = {
      async signSwap() {
        signCalls += 1;
        return { txHash: TX_HASH_1, nonce: 2 };
      },
    };
    const submitter: SwapSubmitter = {
      async broadcast(): Promise<BroadcastResult> {
        broadcastCalls += 1;
        return { status: 'CONFIRMED', sauceDeltaUnits: FRESH_EXPECTED_OUT };
      },
      async reconcile(): Promise<ReconcileResult> {
        return { status: 'CONFIRMED', sauceDeltaUnits: FRESH_EXPECTED_OUT };
      },
    };

    const runner = new OccurrenceRunner(store, signer, submitter);

    // Step 1: Partial/unrelated replay (V2-only clearance while V1 paused) -> HOLD, 0 sign calls.
    const step1Req = makeQuoteBoundRequest('occ-replay-step-1');
    step1Req.evaluationInput = makePartialReplayEvaluationInput('occ-replay-step-1');
    step1Req.modelDecision = {
      recommendation: 'HOLD',
      relevantNoticeIds: ['demo-notice-v1-incident', 'demo-notice-v2-only-clearance'],
      supportingText: ['V2-only swaps are restored; SaucerSwap V1 swaps remain paused.'],
    };

    const step1Res = await runner.executeWithModelGate(step1Req);
    assert.equal(step1Res.status, 'HELD');
    assert.equal(signCalls, 0);
    assert.equal(broadcastCalls, 0);

    // Step 2: Matching clearance -> model EXECUTE + policy checks + quote binding -> mock execution succeeds.
    const step2Req = makeQuoteBoundRequest('occ-replay-step-2');
    const step2Res = await runner.executeWithModelGate(step2Req);
    assert.equal(step2Res.status, 'CONFIRMED');
    assert.equal(step2Res.occurrence?.txHash, TX_HASH_1);
    assert.equal(signCalls, 1);
    assert.equal(broadcastCalls, 1);

    store.close();
  });

  it('LiveHederaSwapSigner enforces buffered gas ceiling before loading key or signing, and LiveHederaSwapSubmitter requires signedPayload', async () => {
    const client = createHederaTestnetClient();
    const signer = new LiveHederaSwapSigner({
      client,
      expectedRecipientEvm: PINNED_RECIPIENT,
      gasLimit: 200_000n,
      gasPriceWei: 20_000_000_000_000n, // 4.0 HBAR > 2.5 HBAR ceiling
      feeCeilingWei: BigInt(FEE_CEILING_WEI),
    });

    await assert.rejects(
      () =>
        signer.signSwap({
          occurrenceKey: 'occ-live-guard',
          mandateId: MANDATE_ID,
          amountWeibars: AMOUNT_WEIBARS,
          minOutUnits: EXPECTED_MIN_OUT,
          expiryMs: EXPIRY_MS,
        }),
      /exceeds ceiling/
    );

    const submitter = new LiveHederaSwapSubmitter({
      client,
      accountId: '0.0.11745810',
      beforeSauceUnits: 0n,
      minOutUnits: BigInt(EXPECTED_MIN_OUT),
    });

    await assert.rejects(
      () =>
        submitter.broadcast({
          txHash: TX_HASH_1,
          nonce: 0,
        }),
      /Missing signedPayload/
    );
  });
});
