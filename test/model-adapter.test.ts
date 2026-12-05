import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildModelPrompt,
  evaluateWithModelAdapter,
  GROQ_DEFAULT_ENDPOINT,
  GROQ_DEFAULT_MODEL,
  GroqModelTransport,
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

describe('GroqModelTransport (offline mock tests)', () => {
  it('sends exact Groq payload (openai/gpt-oss-20b, reasoning_effort low, strict json_schema, Bearer auth) and validates response', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const mockFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  recommendation: 'HOLD',
                  relevantNoticeIds: ['n-1'],
                  affectedRoute: 'SaucerSwap V1 Testnet WHBAR -> SAUCE',
                  incidentStatus: 'ACTIVE_INCIDENT',
                  clearedScope: null,
                  supportingText: [
                    'SaucerSwap V1 Router (0.0.19264) swaps on Hedera Testnet for WHBAR -> SAUCE are reverting intermittently.',
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const transport = new GroqModelTransport({
      apiKey: 'gsk_test_mock_key',
      fetchImpl: mockFetch,
    });

    const res = await evaluateWithModelAdapter(SAMPLE_INPUT, transport);
    assert.equal(res.valid, true);
    assert.equal(res.recommendation, 'HOLD');
    assert.equal(capturedUrl, GROQ_DEFAULT_ENDPOINT);
    assert.equal(capturedInit?.method, 'POST');

    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer gsk_test_mock_key');

    const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
    assert.equal(body.model, GROQ_DEFAULT_MODEL);
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.temperature, 0);
    const rf = body.response_format as { type: string; json_schema: { strict: boolean } };
    assert.equal(rf.type, 'json_schema');
    assert.equal(rf.json_schema.strict, true);

    const messages = body.messages as Array<{ role: string; content: string }>;
    assert.equal(messages.length, 2);
    assert.equal(messages[1].content.includes('trustedSources'), false);
    assert.equal(messages[1].content.includes('0.0.11745810'), false);
  });

  it('fails closed to HOLD on missing GROQ_API_KEY', async () => {
    const transport = new GroqModelTransport({
      apiKey: null,
      fetchImpl: async () => {
        throw new Error('fetch should not be called');
      },
    });
    const res = await evaluateWithModelAdapter(SAMPLE_INPUT, transport);
    assert.equal(res.valid, false);
    assert.equal(res.recommendation, 'HOLD');
    assert.match(res.validationError ?? '', /GROQ_API_KEY_MISSING/);
  });

  it('fails closed to HOLD on HTTP 429 rate limit and HTTP 500 API error', async () => {
    const rateLimitTransport = new GroqModelTransport({
      apiKey: 'gsk_test_mock_key',
      fetchImpl: async () => new Response('rate limited', { status: 429 }),
    });
    const rlRes = await evaluateWithModelAdapter(SAMPLE_INPUT, rateLimitTransport);
    assert.equal(rlRes.valid, false);
    assert.equal(rlRes.recommendation, 'HOLD');
    assert.match(rlRes.validationError ?? '', /GROQ_RATE_LIMIT/);

    const serverErrTransport = new GroqModelTransport({
      apiKey: 'gsk_test_mock_key',
      fetchImpl: async () => new Response('server error', { status: 500, statusText: 'Internal Server Error' }),
    });
    const errRes = await evaluateWithModelAdapter(SAMPLE_INPUT, serverErrTransport);
    assert.equal(errRes.valid, false);
    assert.equal(errRes.recommendation, 'HOLD');
    assert.match(errRes.validationError ?? '', /GROQ_API_ERROR/);
  });

  it('fails closed to HOLD on Groq timeout, malformed JSON, and absent citation', async () => {
    const timeoutTransport = new GroqModelTransport({
      apiKey: 'gsk_test_mock_key',
      fetchImpl: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    });
    const toRes = await evaluateWithModelAdapter(SAMPLE_INPUT, timeoutTransport, {
      timeoutMs: 25,
    });
    assert.equal(toRes.valid, false);
    assert.equal(toRes.timedOut, true);
    assert.equal(toRes.recommendation, 'HOLD');

    const badJsonTransport = new GroqModelTransport({
      apiKey: 'gsk_test_mock_key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: '{bad json' } }] }),
          { status: 200 }
        ),
    });
    const badRes = await evaluateWithModelAdapter(SAMPLE_INPUT, badJsonTransport);
    assert.equal(badRes.valid, false);
    assert.equal(badRes.recommendation, 'HOLD');
    assert.match(badRes.validationError ?? '', /Malformed JSON/);

    const noCiteTransport = new GroqModelTransport({
      apiKey: 'gsk_test_mock_key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    recommendation: 'EXECUTE',
                    relevantNoticeIds: ['n-1'],
                    affectedRoute: null,
                    incidentStatus: 'CLEARED',
                    clearedScope: 'V1',
                    supportingText: [],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        ),
    });
    const ncRes = await evaluateWithModelAdapter(SAMPLE_INPUT, noCiteTransport);
    assert.equal(ncRes.valid, false);
    assert.equal(ncRes.recommendation, 'HOLD');
    assert.match(ncRes.validationError ?? '', /Absent citation/);
  });
});
