import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelTransport } from '../src/adapters/model.js';
import { createWorkbenchServer } from '../src/web/server.js';

describe('Wallet-Free Advisory Workbench (offline tests)', () => {
  let server: http.Server | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  async function startTestServer(modelTransport: ModelTransport): Promise<string> {
    server = createWorkbenchServer({ modelTransport });
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    return `http://127.0.0.1:${addr.port}`;
  }

  it('serves the landing page, workbench, and verified Gate 4 record', async () => {
    const baseUrl = await startTestServer({
      async complete() {
        return '{}';
      },
    });

    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Hedera Swap Preflight/);
    assert.match(html, /href="\/shared\.css"/);
    assert.match(html, /href="\/workbench"/);
    assert.match(html, /href="\/workbench#recorded-receipt"/);
    assert.doesNotMatch(html, /id="notice-form"/);

    const workbenchRes = await fetch(`${baseUrl}/workbench`);
    assert.equal(workbenchRes.status, 200);
    const workbenchHtml = await workbenchRes.text();
    assert.match(workbenchHtml, /href="\/shared\.css"/);
    assert.match(workbenchHtml, /id="notice-form"/);
    assert.match(workbenchHtml, /id="recorded-receipt"/);

    const cssRes = await fetch(new URL('/shared.css', baseUrl));
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('Content-Type') ?? '', /^text\/css/);
    assert.match(await cssRes.text(), /\.route-panel/);

    const infoRes = await fetch(`${baseUrl}/api/workbench-info`);
    assert.equal(infoRes.status, 200);
    const info = (await infoRes.json()) as Record<string, unknown>;
    const route = info.route as Record<string, unknown>;
    assert.equal(route.chainId, 296);
    assert.equal(route.routerAccountId, '0.0.19264');
    assert.equal(info.signerInvoked, false);
    assert.equal(info.privateKeyLoaded, false);
    assert.equal(info.occurrenceDbOpened, false);

    const examples = info.examples as Array<{
      id: string;
      notices: Array<{ revision: number; title: string; body: string }>;
    }>;
    const partial = examples.find((example) => example.id === 'demo-step1-partial');
    assert.deepEqual(partial?.notices.map((notice) => notice.revision), [1, 2]);
    assert.match(partial!.notices[0].body, /V1 .* and V2 .* are paused/);
    assert.match(partial!.notices[1].title, /V2-only clearance/);

    const g4 = info.verifiedGate4Execution as Record<string, unknown>;
    assert.equal(
      g4.txHash,
      '0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb'
    );
  });

  it('POST /api/check evaluates pasted text as USER_PROVIDED_UNTRUSTED and demo example as DEMO_ADAPTED_REPLAY', async () => {
    const mockTransport: ModelTransport = {
      async complete(_sys, userPrompt) {
        if (userPrompt.includes('demo-replay-inc-1-rev3')) {
          return JSON.stringify({
            recommendation: 'EXECUTE',
            relevantNoticeIds: ['demo-replay-inc-1-rev3'],
            affectedRoute: 'SaucerSwap V1 Testnet WHBAR -> SAUCE',
            incidentStatus: 'Resolved',
            clearedScope: 'SaucerSwap V1 Testnet',
            supportingText: [
              'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
            ],
          });
        }
        if (userPrompt.includes('demo-replay-inc-1-rev2')) {
          return JSON.stringify({
            recommendation: 'HOLD',
            relevantNoticeIds: ['demo-replay-inc-1-rev2'],
            affectedRoute: 'SaucerSwap V2 only',
            incidentStatus: 'PARTIAL_CLEARANCE',
            clearedScope: 'V2 only',
            supportingText: [
              'SaucerSwap V2 swaps on Hedera Testnet are restored; V1 swap routing on 0.0.19264 remains under investigation.',
            ],
          });
        }
        return JSON.stringify({
          recommendation: 'HOLD',
          relevantNoticeIds: ['user-notice-1'],
          affectedRoute: 'SaucerSwap V1 Testnet WHBAR -> SAUCE',
          incidentStatus: 'PARTIAL_CLEARANCE',
          clearedScope: 'V2 only',
          supportingText: ['V1 swaps still under investigation.'],
        });
      },
    };

    const baseUrl = await startTestServer(mockTransport);

    // 1. Pasted untrusted advisory
    const pasteRes = await fetch(`${baseUrl}/api/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'SaucerSwap V2 swaps restored; V1 swaps still under investigation.',
      }),
    });
    assert.equal(pasteRes.status, 200);
    const pasteJson = (await pasteRes.json()) as Record<string, unknown>;
    assert.equal(pasteJson.inputLabel, 'USER_PROVIDED_UNTRUSTED');
    assert.equal(pasteJson.modelRecommendation, 'HOLD');
    assert.equal(pasteJson.combinedOutcome, 'REVIEW');
    assert.equal(pasteJson.signerInvoked, false);
    assert.equal(pasteJson.privateKeyLoaded, false);
    assert.equal(pasteJson.occurrenceDbOpened, false);
    const pasteBreakdown = pasteJson.decisionBreakdown as Record<string, unknown>;
    assert.match(String(pasteBreakdown.affectedRoute), /0\.0\.19264/);
    assert.match(String(pasteBreakdown.missingEvidence), /allowlisted status feed/i);
    assert.equal(pasteBreakdown.modelUnavailable, false);

    // 2. Partial V2 clearance example -> PARTIAL_CLEARANCE_HOLD + missingEvidence
    const partialRes = await fetch(`${baseUrl}/api/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ exampleId: 'demo-step1-partial' }),
    });
    assert.equal(partialRes.status, 200);
    const partialJson = (await partialRes.json()) as Record<string, unknown>;
    assert.equal(partialJson.combinedOutcome, 'HOLD');
    const partialBreakdown = partialJson.decisionBreakdown as Record<string, unknown>;
    assert.match(String(partialBreakdown.affectedRoute), /0\.0\.19264/);
    assert.match(String(partialBreakdown.missingEvidence), /Explicit restoration notice for SaucerSwap V1/);
    assert.equal(partialBreakdown.modelUnavailable, false);

    // 3. Trusted demo example (Step 2 matching clearance)
    const demoRes = await fetch(`${baseUrl}/api/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ exampleId: 'demo-step2-matching' }),
    });
    assert.equal(demoRes.status, 200);
    const demoJson = (await demoRes.json()) as Record<string, unknown>;
    assert.equal(demoJson.inputLabel, 'DEMO_ADAPTED_REPLAY');
    assert.equal(demoJson.modelRecommendation, 'EXECUTE');
    assert.equal(demoJson.combinedOutcome, 'ELIGIBLE_UNDER_POLICY');
    assert.equal(demoJson.signerInvoked, false);
    assert.equal(demoJson.privateKeyLoaded, false);
    assert.equal(demoJson.occurrenceDbOpened, false);
    const demoBreakdown = demoJson.decisionBreakdown as Record<string, unknown>;
    assert.match(String(demoBreakdown.affectedRoute), /0\.0\.19264/);
    assert.match(String(demoBreakdown.missingEvidence), /^None/);
    assert.equal(demoBreakdown.modelUnavailable, false);

    // 4. Simulated Groq failure -> fail-closed HOLD + policyOutcome preserved + modelUnavailable: true
    const failRes = await fetch(`${baseUrl}/api/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        exampleId: 'demo-step2-matching',
        simulateFailure: true,
      }),
    });
    assert.equal(failRes.status, 200);
    const failJson = (await failRes.json()) as Record<string, unknown>;
    assert.equal(failJson.modelValid, false);
    assert.equal(failJson.modelRecommendation, 'HOLD');
    assert.equal(failJson.combinedOutcome, 'HOLD');
    const failPolicy = failJson.policyOutcome as Record<string, unknown>;
    assert.equal(failPolicy.privateOutcome, 'ELIGIBLE_UNDER_POLICY');
    const failBreakdown = failJson.decisionBreakdown as Record<string, unknown>;
    assert.match(String(failBreakdown.affectedRoute), /0\.0\.19264/);
    assert.match(String(failBreakdown.missingEvidence), /Model interpretation unavailable/);
    assert.equal(failBreakdown.modelUnavailable, true);
    assert.match(String(failJson.modelValidationError ?? ''), /GROQ_RATE_LIMIT/);
    assert.equal(failJson.signerInvoked, false);
  });
});
