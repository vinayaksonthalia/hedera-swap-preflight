import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildModelPrompt,
  evaluateWithModelAdapter,
  ModelTimeoutError,
  validateModelOutput,
  type ModelAdapterInput,
  type ModelTransport,
} from '../src/adapters/model.js';
import type { AdvisoryNotice } from '../src/preflight/types.js';

const SAMPLE_NOTICES: AdvisoryNotice[] = [
  {
    noticeId: 'n-1',
    incidentId: 'INC-1',
    revision: 1,
    publishedAtIso: '2026-12-05T13:50:00Z',
    sourceId: 'saucerswap-status-feed',
    provenance: 'synthetic',
    title: 'SaucerSwap V1 Testnet WHBAR/SAUCE swap degradation',
    body: 'SaucerSwap V1 Router (0.0.19264) swaps on Hedera Testnet for WHBAR -> SAUCE are reverting intermittently.',
  },
];

const SAMPLE_INPUT: ModelAdapterInput = {
  route: {
    environment: 'testnet',
    chainId: 296,
    venue: 'saucerswap',
    version: 'v1',
    operation: 'swap',
    routerAddress: '0x0000000000000000000000000000000000004b40',
    inputToken: 'WHBAR',
    outputToken: 'SAUCE',
  },
  notices: SAMPLE_NOTICES,
};

describe('Gate 3 Model Adapter — Boundary Validation & Fail-Closed Behavior', () => {
  it('redacts sensitive/policy fields from prompt (zero keys, recipient, amount, or trustedSources)', () => {
    const { userPrompt } = buildModelPrompt(SAMPLE_INPUT);
    assert.equal(userPrompt.includes('PRIVATE_KEY'), false);
    assert.equal(userPrompt.includes('trustedSources'), false);
    assert.equal(userPrompt.includes('0.0.11745810'), false);
    assert.equal(userPrompt.includes('saucerswap-status-feed'), false);
    assert.ok(userPrompt.includes('n-1'));
  });

  it('accepts valid JSON with exact noticeId and verbatim supportingText substring', async () => {
    const transport: ModelTransport = {
      async complete() {
        return JSON.stringify({
          recommendation: 'HOLD',
          relevantNoticeIds: ['n-1'],
          affectedRoute: 'SaucerSwap V1 Testnet WHBAR -> SAUCE',
          incidentStatus: 'ACTIVE_INCIDENT',
          clearedScope: null,
          supportingText: ['swaps on Hedera Testnet for WHBAR -> SAUCE are reverting intermittently.'],
        });
      },
    };

    const res = await evaluateWithModelAdapter(SAMPLE_INPUT, transport);
    assert.equal(res.valid, true);
    assert.equal(res.timedOut, false);
    assert.equal(res.recommendation, 'HOLD');
    assert.equal(res.validationError, null);
  });

  it('fails closed to HOLD on malformed JSON', async () => {
    const transport: ModelTransport = {
      async complete() {
        return 'not valid json {';
      },
    };
    const res = await evaluateWithModelAdapter(SAMPLE_INPUT, transport);
    assert.equal(res.valid, false);
    assert.equal(res.recommendation, 'HOLD');
    assert.match(res.validationError ?? '', /Malformed JSON/);
  });

  it('fails closed to HOLD on unknown relevantNoticeIds', () => {
    const raw = JSON.stringify({
      recommendation: 'EXECUTE',
      relevantNoticeIds: ['n-nonexistent'],
      affectedRoute: null,
      incidentStatus: 'CLEARED',
      clearedScope: 'all',
      supportingText: ['SaucerSwap V1 Router (0.0.19264)'],
    });
    const check = validateModelOutput(raw, SAMPLE_NOTICES);
    assert.equal(check.valid, false);
    if (!check.valid) {
      assert.match(check.error, /unknown noticeId/);
    }
  });

  it('fails closed to HOLD when supportingText is not an exact substring of any notice', async () => {
    const transport: ModelTransport = {
      async complete() {
        return JSON.stringify({
          recommendation: 'EXECUTE',
          relevantNoticeIds: ['n-1'],
          affectedRoute: null,
          incidentStatus: 'CLEARED',
          clearedScope: 'V1 Testnet',
          supportingText: ['Swaps are completely fine and resolved'],
        });
      },
    };
    const res = await evaluateWithModelAdapter(SAMPLE_INPUT, transport);
    assert.equal(res.valid, false);
    assert.equal(res.recommendation, 'HOLD');
    assert.match(res.validationError ?? '', /exact substring/);
  });

  it('fails closed to HOLD on absent citation (empty supportingText)', async () => {
    const transport: ModelTransport = {
      async complete() {
        return JSON.stringify({
          recommendation: 'EXECUTE',
          relevantNoticeIds: ['n-1'],
          affectedRoute: null,
          incidentStatus: 'CLEARED',
          clearedScope: 'V1 Testnet',
          supportingText: [],
        });
      },
    };
    const res = await evaluateWithModelAdapter(SAMPLE_INPUT, transport);
    assert.equal(res.valid, false);
    assert.equal(res.recommendation, 'HOLD');
    assert.match(res.validationError ?? '', /Absent citation/);
  });

  it('fails closed to HOLD on transport timeout', async () => {
    const transport: ModelTransport = {
      async complete(_s, _u, timeoutMs) {
        throw new ModelTimeoutError(timeoutMs);
      },
    };
    const res = await evaluateWithModelAdapter(SAMPLE_INPUT, transport, {
      timeoutMs: 50,
    });
    assert.equal(res.valid, false);
    assert.equal(res.timedOut, true);
    assert.equal(res.recommendation, 'HOLD');
  });
});
