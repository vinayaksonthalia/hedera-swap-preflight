import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MISSING_ROUTE_CLEARANCE_MESSAGE,
  OFFICIAL_HEDERA_STATUS_LABEL,
} from '../src/adapters/hederaStatus.js';
import { runObserveStatusCli } from '../src/cli/observeStatus.js';

describe('Official Hedera Status Observe-Only CLI (offline)', () => {
  let tmpDir: string;
  let dbPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-status-'));
    dbPath = path.join(tmpDir, 'observe-status.sqlite');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps active HELD intent HELD with 0 sign/broadcast calls on status.hedera.com outage (HTTP 503 / fetch error)', async () => {
    const http503Fetch: typeof fetch = async () =>
      new Response('Service Unavailable', {
        status: 503,
        statusText: 'Service Unavailable',
      });

    const res503 = await runObserveStatusCli({
      dbPath,
      fetchImpl: http503Fetch,
      nowMs: Date.parse('2026-12-06T10:00:00Z'),
    });
    assert.equal(res503.fetchOk, false);
    assert.equal(res503.sourceProvenance, OFFICIAL_HEDERA_STATUS_LABEL);
    assert.equal(res503.routeSpecificClearancePresent, false);
    assert.equal(res503.missingEvidence, MISSING_ROUTE_CLEARANCE_MESSAGE);
    const dec503 = res503.decision as Record<string, unknown>;
    assert.equal(dec503.status, 'HELD');
    assert.equal(dec503.signingCalls, 0);
    assert.equal(dec503.broadcastCalls, 0);

    const networkErrFetch: typeof fetch = async () => {
      throw new Error('ECONNRESET');
    };
    const resErr = await runObserveStatusCli({
      dbPath,
      fetchImpl: networkErrFetch,
      nowMs: Date.parse('2026-12-06T10:00:00Z'),
    });
    assert.equal(resErr.fetchOk, false);
    const decErr = resErr.decision as Record<string, unknown>;
    assert.equal(decErr.status, 'HELD');
    assert.equal(decErr.signingCalls, 0);
    assert.equal(decErr.broadcastCalls, 0);
  });

  it('keeps active HELD intent HELD with 0 sign/broadcast calls on empty incidents response (incidents: [])', async () => {
    const emptyFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('summary.json')) {
        return new Response(
          JSON.stringify({
            status: { indicator: 'none', description: 'All Systems Operational' },
            components: [],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ incidents: [] }), { status: 200 });
    };

    const res = await runObserveStatusCli({
      dbPath,
      fetchImpl: emptyFetch,
      nowMs: Date.parse('2026-12-06T10:00:00Z'),
    });
    assert.equal(res.fetchOk, false);
    const dec = res.decision as Record<string, unknown>;
    assert.equal(dec.status, 'HELD');
    assert.equal(dec.signingCalls, 0);
    assert.equal(dec.broadcastCalls, 0);
  });

  it('keeps active HELD intent HELD with 0 sign/broadcast calls when status.hedera.com reports a resolved network-wide incident', async () => {
    const resolvedNetworkFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('summary.json')) {
        return new Response(
          JSON.stringify({
            status: { indicator: 'none', description: 'All Systems Operational' },
            components: [
              {
                id: 'comp-testnet',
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
                  id: 'upd-1',
                  status: 'resolved',
                  body: 'The issue affecting Hedera Testnet Smart Contracts has now been resolved.',
                  created_at: '2026-12-06T09:30:00Z',
                },
              ],
              components: [
                { name: 'Hedera Testnet (v0.79.3) | Network Uptime' },
              ],
            },
          ],
        }),
        { status: 200 }
      );
    };

    const res = await runObserveStatusCli({
      dbPath,
      fetchImpl: resolvedNetworkFetch,
      nowMs: Date.parse('2026-12-06T10:00:00Z'),
    });

    assert.equal(res.fetchOk, true);
    assert.equal(res.sourceProvenance, OFFICIAL_HEDERA_STATUS_LABEL);
    assert.equal(res.affectedScope, 'network-wide');
    assert.equal(res.routeSpecificScope, 'missing');
    assert.equal(res.routeSpecificClearancePresent, false);
    const dec = res.decision as Record<string, unknown>;
    assert.equal(dec.status, 'HELD');
    assert.equal(dec.intentState, 'HELD');
    assert.equal(dec.activeIncidentId, 'DEMO-INC-V1-001');
    assert.equal(dec.signingCalls, 0);
    assert.equal(dec.broadcastCalls, 0);
  });
});
