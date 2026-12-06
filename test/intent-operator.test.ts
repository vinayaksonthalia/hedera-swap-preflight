import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { QuoteResult, SimulationResult } from '../src/adapters/hedera.js';
import {
  GroqTransportError,
  type ModelTransport,
} from '../src/adapters/model.js';
import {
  DEFAULT_OPERATOR_INTENT_ID,
  runIntentOperatorCli,
} from '../src/cli/intentOperator.js';

const BASE_NOW_MS = Date.parse('2026-12-06T10:20:00Z');

describe('Operator-Assisted Intent Resume CLI (offline)', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'intent-op-'));
    dbPath = path.join(tmpDir, 'intent-operator.sqlite');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const mockNetworkFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('summary.json')) {
      return new Response(
        JSON.stringify({
          status: { indicator: 'none', description: 'All Systems Operational' },
          components: [
            {
              id: 'comp-1',
              name: 'Hedera Testnet (v0.79.3) | Network Uptime',
              status: 'operational',
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({
        incidents: [
          {
            id: '5pw2p9yvbsg0',
            name: 'Hedera Testnet smart contracts',
            status: 'resolved',
            impact: 'minor',
            created_at: '2026-12-06T09:00:00Z',
            resolved_at: '2026-12-06T09:30:00Z',
            incident_updates: [
              {
                id: 'u1',
                status: 'resolved',
                body: 'The issue affecting Hedera Testnet Smart Contracts has now been resolved.',
                created_at: '2026-12-06T09:30:00Z',
              },
            ],
            components: [{ name: 'Hedera Testnet (v0.79.3) | Network Uptime' }],
          },
        ],
      }),
      { status: 200 }
    );
  };

  const validModelTransport: ModelTransport = {
    async complete() {
      return JSON.stringify({
        recommendation: 'EXECUTE',
        relevantNoticeIds: ['op-clearance-DEMO-INC-V1-001-rev3'],
        affectedRoute: 'SaucerSwap V1 Testnet WHBAR -> SAUCE',
        incidentStatus: 'Resolved',
        clearedScope: 'SaucerSwap V1 Testnet',
        supportingText: [
          'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        ],
      });
    },
  };

  const makeMockQuote = (quotedAtMs: number): QuoteResult => ({
    chainId: 296,
    routerAddress: '0x0000000000000000000000000000000000004b40',
    path: [
      '0x0000000000000000000000000000000000003ad2',
      '0x0000000000000000000000000000000000120f46',
    ],
    tinybarsIn: 10000000n,
    expectedSauceOut: 5554399n,
    quotedAtMs,
  });

  const okSimulation: SimulationResult = {
    attempted: true,
    supported: true,
    succeeded: true,
    simulatedAmounts: ['10000000', '5554399'],
    estimatedGas: '154699',
    gasPriceWei: '1920000000000',
    estimatedFeeWeibars: '297022080000000000',
    estimatedFeeHbar: '0.297022080000000000',
    reason: 'eth_call / simulateContract succeeded without revert.',
  };

  it('enforces HISTORICAL_MAINNET_V2_CONTEXT hold and allows OPERATOR_REVIEWED_ADAPTED_REPLAY + Groq + quote + sim -> CONFIRMED -> ALREADY_CONFIRMED', async () => {
    // 1. hold-init
    const initRes = await runIntentOperatorCli({
      argv: ['hold-init'],
      dbPath,
      nowMs: BASE_NOW_MS,
    });
    assert.equal(initRes.status, 'HELD');
    assert.equal(initRes.signingCalls, 0);

    // 2. inspect
    const inspectRes = await runIntentOperatorCli({
      argv: ['inspect'],
      dbPath,
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(
      (inspectRes.intent as Record<string, unknown>).intentId,
      DEFAULT_OPERATOR_INTENT_ID
    );

    // 3. fetch-network -> stays HELD
    const netRes = await runIntentOperatorCli({
      argv: ['fetch-network'],
      dbPath,
      fetchImpl: mockNetworkFetch,
      nowMs: BASE_NOW_MS + 2000,
    });
    assert.equal(netRes.status, 'HELD');
    assert.equal(netRes.signingCalls, 0);

    // 4. HISTORICAL_MAINNET_V2_CONTEXT (SaucerStatus/33 Mainnet/V2) -> reevaluate MUST stay HELD
    await runIntentOperatorCli({
      argv: [
        'record-clearance',
        '--operator',
        'vinayak',
        '--provenance',
        'HISTORICAL_MAINNET_V2_CONTEXT',
        '--source',
        'https://t.me/SaucerStatus/33',
        '--text',
        'SaucerSwap Mainnet V2 swaps have resumed.',
        '--incident-id',
        'DEMO-INC-V1-001',
        '--revision',
        '3',
        '--ttl-ms',
        '300000',
      ],
      dbPath,
      nowMs: BASE_NOW_MS + 3000,
    });

    const histEval = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      modelTransport: validModelTransport,
      quoteFetcher: async () => makeMockQuote(BASE_NOW_MS + 3500),
      simulator: async () => okSimulation,
      nowMs: BASE_NOW_MS + 3500,
    });
    assert.equal(histEval.status, 'HELD');
    assert.ok(
      (histEval.policyReasons as string[]).includes(
        'HISTORICAL_MAINNET_V2_OUT_OF_SCOPE'
      )
    );
    assert.equal(histEval.signingCalls, 0);
    assert.equal(histEval.broadcastCalls, 0);

    // 5. OPERATOR_REVIEWED_ADAPTED_REPLAY -> Groq + quote + sim -> CONFIRMED (1 sign, 1 broadcast)
    await runIntentOperatorCli({
      argv: [
        'record-clearance',
        '--operator',
        'vinayak',
        '--provenance',
        'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        '--source',
        'https://t.me/SaucerStatus/33',
        '--text',
        'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        '--incident-id',
        'DEMO-INC-V1-001',
        '--revision',
        '3',
        '--ttl-ms',
        '300000',
      ],
      dbPath,
      nowMs: BASE_NOW_MS + 4000,
    });

    const execRes = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      modelTransport: validModelTransport,
      quoteFetcher: async () => makeMockQuote(BASE_NOW_MS + 5000),
      simulator: async () => okSimulation,
      nowMs: BASE_NOW_MS + 5000,
    });
    assert.equal(execRes.status, 'CONFIRMED');
    assert.equal(execRes.signingCalls, 1);
    assert.equal(execRes.broadcastCalls, 1);
    assert.ok(execRes.provenanceSummary);

    // 6. duplicate reevaluate -> ALREADY_CONFIRMED (0 sign, 0 broadcast)
    const dupRes = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      nowMs: BASE_NOW_MS + 6000,
    });
    assert.equal(dupRes.status, 'ALREADY_CONFIRMED');
    assert.equal(dupRes.signingCalls, 0);
    assert.equal(dupRes.broadcastCalls, 0);
  });

  it('leaves intent HELD with 0 sign/broadcast calls on Groq failure, quote failure, and simulation failure', async () => {
    await runIntentOperatorCli({
      argv: ['hold-init'],
      dbPath,
      nowMs: BASE_NOW_MS,
    });
    await runIntentOperatorCli({
      argv: [
        'record-clearance',
        '--operator',
        'vinayak',
        '--provenance',
        'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        '--source',
        'https://t.me/SaucerStatus/33',
        '--text',
        'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        '--incident-id',
        'DEMO-INC-V1-001',
        '--revision',
        '3',
        '--ttl-ms',
        '300000',
      ],
      dbPath,
      nowMs: BASE_NOW_MS + 1000,
    });

    // 1. Groq failure -> HELD, 0 sign/broadcast
    const groqFailRes = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      modelTransport: {
        async complete() {
          throw new GroqTransportError('GROQ_RATE_LIMIT', 'HTTP 429');
        },
      },
      quoteFetcher: async () => makeMockQuote(BASE_NOW_MS + 2000),
      simulator: async () => okSimulation,
      nowMs: BASE_NOW_MS + 2000,
    });
    assert.equal(groqFailRes.status, 'HELD');
    assert.equal(groqFailRes.signingCalls, 0);
    assert.equal(groqFailRes.broadcastCalls, 0);

    // 2. Quote failure -> HELD, 0 sign/broadcast
    const quoteFailRes = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      modelTransport: validModelTransport,
      quoteFetcher: async () => {
        throw new Error('RPC relay timeout');
      },
      simulator: async () => okSimulation,
      nowMs: BASE_NOW_MS + 3000,
    });
    assert.equal(quoteFailRes.status, 'HELD');
    assert.equal(quoteFailRes.signingCalls, 0);
    assert.equal(quoteFailRes.broadcastCalls, 0);

    // 3. Simulation failure -> HELD, 0 sign/broadcast
    const simFailRes = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      modelTransport: validModelTransport,
      quoteFetcher: async () => makeMockQuote(BASE_NOW_MS + 4000),
      simulator: async () => ({
        ...okSimulation,
        succeeded: false,
        reason: 'CONTRACT_REVERT_EXECUTED',
      }),
      nowMs: BASE_NOW_MS + 4000,
    });
    assert.equal(simFailRes.status, 'HELD');
    assert.equal(simFailRes.signingCalls, 0);
    assert.equal(simFailRes.broadcastCalls, 0);
  });

  it('keeps intent HELD with 0 sign/broadcast calls when operatorClearance has expired', async () => {
    await runIntentOperatorCli({
      argv: ['hold-init'],
      dbPath,
      nowMs: BASE_NOW_MS,
    });

    await runIntentOperatorCli({
      argv: [
        'record-clearance',
        '--operator',
        'vinayak',
        '--provenance',
        'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        '--source',
        'https://t.me/SaucerStatus/33',
        '--text',
        'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        '--incident-id',
        'DEMO-INC-V1-001',
        '--revision',
        '3',
        '--ttl-ms',
        '10000',
      ],
      dbPath,
      nowMs: BASE_NOW_MS + 1000,
    });

    const expiredRes = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      nowMs: BASE_NOW_MS + 20_000,
    });
    assert.equal(expiredRes.status, 'HELD');
    assert.ok(
      (expiredRes.policyReasons as string[]).includes(
        'OPERATOR_CLEARANCE_EXPIRED'
      )
    );
    assert.equal(expiredRes.signingCalls, 0);
    assert.equal(expiredRes.broadcastCalls, 0);
  });

  it('aborts before signing with 0 sign/broadcast calls when simulation advances clock past intent expiry', async () => {
    let currentClockMs = BASE_NOW_MS;
    const advancingClock = () => currentClockMs;

    await runIntentOperatorCli({
      argv: ['hold-init'],
      dbPath,
      clock: advancingClock,
    });

    currentClockMs = BASE_NOW_MS + 1000;
    await runIntentOperatorCli({
      argv: [
        'record-clearance',
        '--operator',
        'vinayak',
        '--provenance',
        'OPERATOR_REVIEWED_ADAPTED_REPLAY',
        '--source',
        'https://t.me/SaucerStatus/33',
        '--text',
        'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        '--incident-id',
        'DEMO-INC-V1-001',
        '--revision',
        '3',
        '--ttl-ms',
        '7200000',
      ],
      dbPath,
      clock: advancingClock,
    });

    // Advance clock to BASE_NOW_MS + 2000 for reevaluate start, then during simulation advance past expiryMs (BASE_NOW_MS + 3_600_000)
    currentClockMs = BASE_NOW_MS + 2000;
    const quoteAtStart = makeMockQuote(BASE_NOW_MS + 2000);

    let signCalls = 0;
    let broadcastCalls = 0;
    const res = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      clock: advancingClock,
      modelTransport: validModelTransport,
      quoteFetcher: async () => quoteAtStart,
      simulator: async () => {
        // Simulation takes long enough that intent expires before pre-sign check
        currentClockMs = BASE_NOW_MS + 3_600_005;
        return okSimulation;
      },
      signer: {
        async signSwap() {
          signCalls += 1;
          return {
            txHash:
              '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
            nonce: 1,
          };
        },
      },
      submitter: {
        async broadcast() {
          broadcastCalls += 1;
          return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
        },
        async reconcile() {
          return { status: 'CONFIRMED', sauceDeltaUnits: '5554399' };
        },
      },
    });

    assert.equal(res.status, 'EXPIRED_BLOCKED');
    assert.equal(res.state, 'EXPIRED');
    assert.equal(signCalls, 0);
    assert.equal(broadcastCalls, 0);
    assert.equal(res.signingCalls, 0);
    assert.equal(res.broadcastCalls, 0);
  });

  it('fetch-network with HTTP 503 preserves LIVE BROADCAST_ATTEMPTED intent and original txHash with 0 sign/broadcast calls', async () => {
    const { IntentStore } = await import('../src/testnet/intentStore.js');
    const store = new IntentStore(dbPath);
    store.createIntent({
      intentId: 'intent-live-503',
      amountHbar: '0.1',
      recipient: '0.0.11745810',
      feeLimitHbar: '2.5',
      expiryMs: BASE_NOW_MS + 3_600_000,
      nowMs: BASE_NOW_MS,
      route: {
        environment: 'testnet',
        chainId: 296,
        venue: 'saucerswap',
        version: 'v1',
        operation: 'swap',
        routerAddress: '0x0000000000000000000000000000000000004b40',
        inputToken: '0x0000000000000000000000000000000000003ad2',
        outputToken: '0x0000000000000000000000000000000000120f46',
        recipient: '0.0.11745810',
      },
    });
    const deadTxHash =
      '0xdead000000000000000000000000000000000000000000000000000000000000';
    store.tryClaimExecution('intent-live-503', {
      mode: 'LIVE',
      minOutUnits: '5462335',
      beforeSauceUnits: '11131395',
      nowMs: BASE_NOW_MS + 100,
    });
    store.markExecutionSignedNotSent({
      intentId: 'intent-live-503',
      txHash: deadTxHash,
      nonce: 2,
      nowMs: BASE_NOW_MS + 200,
    });
    store.markExecutionBroadcastAttempted({
      intentId: 'intent-live-503',
      nowMs: BASE_NOW_MS + 300,
    });
    store.close();

    const http503Fetch: typeof fetch = async () =>
      new Response('Service Unavailable', {
        status: 503,
        statusText: 'Service Unavailable',
      });

    const res = await runIntentOperatorCli({
      argv: ['fetch-network', '--intent-id', 'intent-live-503'],
      dbPath,
      fetchImpl: http503Fetch,
      nowMs: BASE_NOW_MS + 1000,
    });

    assert.equal(res.fetchOk, false);
    assert.equal(res.executionPreserved, true);
    assert.equal(res.executionState, 'BROADCAST_ATTEMPTED');
    assert.equal(res.executionMode, 'LIVE');
    assert.equal(res.txHash, deadTxHash);
    assert.notEqual(res.state, 'CONFIRMED');
    assert.equal(res.signingCalls, 0);
    assert.equal(res.broadcastCalls, 0);

    const verifyStore = new IntentStore(dbPath);
    const saved = verifyStore.getIntent('intent-live-503');
    verifyStore.close();
    assert.equal(saved?.executionState, 'BROADCAST_ATTEMPTED');
    assert.equal(saved?.executionMode, 'LIVE');
    assert.equal(saved?.txHash, deadTxHash);
    assert.notEqual(saved?.state, 'CONFIRMED');
  });

  it('live restart with UNKNOWN receipt preserves original txHash and BROADCAST_PENDING with 0 new sign/broadcast calls', async () => {
    const { IntentStore } = await import('../src/testnet/intentStore.js');
    const store = new IntentStore(dbPath);
    store.createIntent({
      intentId: 'intent-live-pending',
      amountHbar: '0.1',
      recipient: '0.0.11745810',
      feeLimitHbar: '2.5',
      expiryMs: BASE_NOW_MS + 3_600_000,
      nowMs: BASE_NOW_MS,
      route: {
        environment: 'testnet',
        chainId: 296,
        venue: 'saucerswap',
        version: 'v1',
        operation: 'swap',
        routerAddress: '0x0000000000000000000000000000000000004b40',
        inputToken: '0x0000000000000000000000000000000000003ad2',
        outputToken: '0x0000000000000000000000000000000000120f46',
        recipient: '0.0.11745810',
      },
    });
    const beefTxHash =
      '0xbeef000000000000000000000000000000000000000000000000000000000000';
    store.tryClaimExecution('intent-live-pending', {
      mode: 'LIVE',
      minOutUnits: '5462335',
      beforeSauceUnits: '11131395',
      nowMs: BASE_NOW_MS + 100,
    });
    store.markExecutionSignedNotSent({
      intentId: 'intent-live-pending',
      txHash: beefTxHash,
      nonce: 2,
      nowMs: BASE_NOW_MS + 200,
    });
    store.markExecutionBroadcastAttempted({
      intentId: 'intent-live-pending',
      nowMs: BASE_NOW_MS + 300,
    });
    store.close();

    let liveSignCalls = 0;
    let liveBroadcastCalls = 0;
    let reconciledHash = '';
    let reconciledBeforeSauce: string | undefined;

    const res = await runIntentOperatorCli({
      argv: [
        'reevaluate',
        '--intent-id',
        'intent-live-pending',
        '--live-testnet',
        '--confirm-supervised-execution',
        '--fee-ceiling-hbar',
        '2.5',
      ],
      dbPath,
      nowMs: BASE_NOW_MS + 2000,
      liveSigner: {
        async signSwap() {
          liveSignCalls += 1;
          throw new Error('Must never sign on restart reconciliation');
        },
      },
      liveSubmitter: {
        async broadcast() {
          liveBroadcastCalls += 1;
          throw new Error('Must never broadcast on restart reconciliation');
        },
        async reconcile(txHash, expectedBeforeSauceUnits) {
          reconciledHash = txHash;
          reconciledBeforeSauce = expectedBeforeSauceUnits;
          return { status: 'PENDING' };
        },
      },
    });

    assert.equal(res.status, 'RECONCILIATION_PENDING');
    assert.equal(res.txHash, beefTxHash);
    assert.equal(res.executionState, 'BROADCAST_PENDING');
    assert.notEqual(res.state, 'CONFIRMED');
    assert.equal(reconciledHash, beefTxHash);
    assert.equal(reconciledBeforeSauce, '11131395');
    assert.equal(liveSignCalls, 0);
    assert.equal(liveBroadcastCalls, 0);
    assert.equal(res.signingCalls, 0);
    assert.equal(res.broadcastCalls, 0);
  });
});
