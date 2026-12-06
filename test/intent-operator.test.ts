import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

  it('runs hold-init -> inspect -> fetch-network (stays HELD) -> untrusted paste (stays HELD) -> record-clearance --operator -> reevaluate (CONFIRMED) -> duplicate reevaluate (ALREADY_CONFIRMED)', async () => {
    // 1. hold-init
    const initRes = await runIntentOperatorCli({
      argv: ['hold-init'],
      dbPath,
      nowMs: BASE_NOW_MS,
    });
    assert.equal(initRes.status, 'HELD');
    assert.equal(initRes.activeIncidentId, 'DEMO-INC-V1-001');
    assert.equal(initRes.signingCalls, 0);

    // 2. inspect
    const inspectRes = await runIntentOperatorCli({
      argv: ['inspect'],
      dbPath,
      nowMs: BASE_NOW_MS + 1000,
    });
    assert.equal(inspectRes.signingCalls, 0);
    const intent = inspectRes.intent as Record<string, unknown>;
    assert.equal(intent.intentId, DEFAULT_OPERATOR_INTENT_ID);
    assert.equal(intent.state, 'HELD');

    // 3. fetch-network (operational / resolved Hedera network status cannot clear V1 route hold)
    const netRes = await runIntentOperatorCli({
      argv: ['fetch-network'],
      dbPath,
      fetchImpl: mockNetworkFetch,
      nowMs: BASE_NOW_MS + 2000,
    });
    assert.equal(netRes.fetchOk, true);
    assert.equal(netRes.routeSpecificClearancePresent, false);
    assert.equal(netRes.status, 'HELD');
    assert.equal(netRes.signingCalls, 0);
    assert.equal(netRes.broadcastCalls, 0);

    // 4. record-clearance WITHOUT --operator -> USER_PROVIDED_UNTRUSTED, stays HELD
    const untrustedRes = await runIntentOperatorCli({
      argv: [
        'record-clearance',
        '--text',
        'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
      ],
      dbPath,
      nowMs: BASE_NOW_MS + 3000,
    });
    assert.equal(untrustedRes.rejectedAsUntrusted, true);
    assert.equal(untrustedRes.status, 'HELD');
    assert.equal(untrustedRes.signingCalls, 0);

    // 5. record-clearance WITH --operator -> persists OPERATOR_REVIEWED, 0 sign calls
    const recRes = await runIntentOperatorCli({
      argv: [
        'record-clearance',
        '--operator',
        'vinayak',
        '--source',
        'https://t.me/SaucerStatus/33',
        '--text',
        'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        '--incident-id',
        'DEMO-INC-V1-001',
        '--revision',
        '3',
        '--timestamp',
        new Date(BASE_NOW_MS + 3500).toISOString(),
        '--ttl-ms',
        '300000',
      ],
      dbPath,
      nowMs: BASE_NOW_MS + 4000,
    });
    assert.equal(recRes.provenanceLabel, 'OPERATOR_REVIEWED');
    assert.equal(recRes.signingCalls, 0);

    // 6. reevaluate -> CONFIRMED (1 sign, 1 broadcast)
    const execRes = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      nowMs: BASE_NOW_MS + 5000,
    });
    assert.equal(execRes.status, 'CONFIRMED');
    assert.equal(execRes.signingCalls, 1);
    assert.equal(execRes.broadcastCalls, 1);

    // 7. duplicate reevaluate -> ALREADY_CONFIRMED (0 sign, 0 broadcast)
    const dupRes = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      nowMs: BASE_NOW_MS + 6000,
    });
    assert.equal(dupRes.status, 'ALREADY_CONFIRMED');
    assert.equal(dupRes.signingCalls, 0);
    assert.equal(dupRes.broadcastCalls, 0);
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

    // Reevaluate after ttl-ms (10_000ms) has elapsed
    const expiredRes = await runIntentOperatorCli({
      argv: ['reevaluate'],
      dbPath,
      nowMs: BASE_NOW_MS + 20_000,
    });
    assert.equal(expiredRes.status, 'HELD');
    assert.equal(expiredRes.state, 'HELD');
    assert.ok(
      (expiredRes.policyReasons as string[]).includes(
        'OPERATOR_CLEARANCE_EXPIRED'
      )
    );
    assert.equal(expiredRes.signingCalls, 0);
    assert.equal(expiredRes.broadcastCalls, 0);
  });
});
