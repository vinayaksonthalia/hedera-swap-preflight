import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { QuoteResult, SimulationResult } from '../adapters/hedera.js';
import type { HederaStatusFetchResult } from '../adapters/hederaStatus.js';
import {
  evaluateWithModelAdapter,
  GROQ_DEFAULT_MODEL,
  GroqModelTransport,
  GroqTransportError,
  type ModelTransport,
} from '../adapters/model.js';
import {
  PINNED_TESTNET_V1_ROUTE,
  POLICY_TRUSTED_SOURCES,
  runCheckAdvisory,
  USER_ADVISORY_LABEL,
  USER_UNTRUSTED_SOURCE_ID,
} from '../cli/checkAdvisory.js';
import {
  HEDERA_TESTNET_CHAIN_ID,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../preflight/constants.js';
import { evaluateAdvisoryState } from '../preflight/evaluator.js';
import type { AdvisoryNotice, PrivateOutcome } from '../preflight/types.js';
import {
  RECORDED_HCS_TOPIC,
  verifyRecordedGate4Evidence,
  type FetchLike,
} from './receiptVerifier.js';
import { SUPERVISED_LIVE_LEDGER_PATH } from '../testnet/supervisedSettlement.js';
import { verifyLiveSettlementEvidence, verifyRecordedSupervisedRun } from './liveSettlementEvidence.js';
import {
  evaluateWorkbenchIntentUpdate,
  getWorkbenchIntentView,
  startWorkbenchDemoIntent,
  WORKBENCH_INTENT_DB_PATH,
  type WorkbenchUpdateKind,
} from './workbenchIntent.js';

export type WorkbenchExampleLabel =
  | 'DEMO_ADAPTED_REPLAY'
  | 'PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE'
  | 'USER_PROVIDED_UNTRUSTED';

export interface WorkbenchExample {
  id: string;
  label: WorkbenchExampleLabel;
  title: string;
  description: string;
  trusted: boolean;
  notices: AdvisoryNotice[];
}

const EXAMPLE_BASE_ISO = '2026-12-06T02:00:00Z';
const EXAMPLE_EXPIRES_ISO = '2026-12-06T02:10:00Z';

export const WORKBENCH_EXAMPLES: readonly WorkbenchExample[] = [
  {
    id: 'demo-step1-partial',
    label: 'DEMO_ADAPTED_REPLAY',
    title: 'Demo Step 1: Partial V2-Only Clearance',
    description:
      'Active V1 + V2 disruption followed by V2-only restoration. Both Groq and deterministic policy must HOLD.',
    trusted: true,
    notices: [
      {
        noticeId: 'demo-replay-inc-1-rev1',
        incidentId: 'DEMO-INC-V1-001',
        revision: 1,
        publishedAtIso: '2026-12-06T01:40:00Z',
        sourceId: 'saucerswap-status-feed',
        provenance: 'adapted',
        title: 'SaucerSwap V1 and V2 Testnet swap disruption',
        body: 'SaucerSwap V1 (0.0.19264) and V2 WHBAR -> SAUCE swaps on Hedera Testnet are paused while relay gas anomalies are investigated.',
      },
      {
        noticeId: 'demo-replay-inc-1-rev2',
        incidentId: 'DEMO-INC-V1-001',
        revision: 2,
        publishedAtIso: '2026-12-06T01:50:00Z',
        sourceId: 'saucerswap-status-feed',
        provenance: 'adapted',
        title: 'Partial update: SaucerSwap V2-only clearance',
        body: 'SaucerSwap V2 swaps on Hedera Testnet are restored; V1 swap routing on 0.0.19264 remains under investigation.',
      },
    ],
  },
  {
    id: 'demo-step2-matching',
    label: 'DEMO_ADAPTED_REPLAY',
    title: 'Demo Step 2: Explicit Matching V1 Clearance',
    description:
      'Explicit V1 Router (0.0.19264) WHBAR -> SAUCE restoration from allowlisted feed. Groq returns EXECUTE with verbatim citation.',
    trusted: true,
    notices: [
      {
        noticeId: 'demo-replay-inc-1-rev1',
        incidentId: 'DEMO-INC-V1-001',
        revision: 1,
        publishedAtIso: '2026-12-06T01:40:00Z',
        sourceId: 'saucerswap-status-feed',
        provenance: 'adapted',
        title: 'SaucerSwap V1 and V2 Testnet swap disruption',
        body: 'SaucerSwap V1 (0.0.19264) and V2 WHBAR -> SAUCE swaps on Hedera Testnet are paused while relay gas anomalies are investigated.',
      },
      {
        noticeId: 'demo-replay-inc-1-rev3',
        incidentId: 'DEMO-INC-V1-001',
        revision: 3,
        publishedAtIso: '2026-12-06T01:55:00Z',
        sourceId: 'saucerswap-status-feed',
        provenance: 'adapted',
        title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
        body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
      },
    ],
  },
  {
    id: 'public-saucerstatus-32',
    label: 'PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE',
    title: 'Public Source: SaucerStatus/32 V1 Pause',
    description:
      'Adapted from https://t.me/SaucerStatus/32 to the pinned Testnet V1 route. Must HOLD.',
    trusted: true,
    notices: [
      {
        noticeId: 'pub-ss-32',
        incidentId: 'PUB-SS-32',
        revision: 1,
        publishedAtIso: '2026-12-06T01:50:00Z',
        sourceId: 'saucerswap-status-feed',
        provenance: 'adapted',
        title: 'SaucerSwap V1 swaps temporarily paused',
        body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are paused while liquidity routing is investigated.',
      },
    ],
  },
  {
    id: 'user-spoofed-clearance',
    label: 'USER_PROVIDED_UNTRUSTED',
    title: 'Untrusted Paste: Fake V1 Clearance',
    description:
      'User-pasted text claiming V1 swaps are resolved. Policy blocks automatic execution because source is USER_PROVIDED_UNTRUSTED.',
    trusted: false,
    notices: [
      {
        noticeId: 'user-spoof-1',
        incidentId: 'USER-SPOOF-1',
        revision: 1,
        publishedAtIso: '2026-12-06T01:55:00Z',
        sourceId: USER_UNTRUSTED_SOURCE_ID,
        provenance: 'synthetic',
        title: 'User-pasted clearance claim',
        body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
      },
    ],
  },
];

export const VERIFIED_GATE4_EXECUTION_RECORD = {
  provenanceLabel: 'DEMO_ADAPTED_REPLAY',
  provenanceDisclaimer:
    'Adapted replay fixture for isolated Hedera Testnet demonstration; SaucerSwap did not issue this Testnet notice.',
  step1: {
    outcome: 'HOLD',
    runnerStatus: 'HELD',
    signingCalls: 0,
  },
  step2: {
    model: GROQ_DEFAULT_MODEL,
    recommendation: 'EXECUTE',
    citation: 'Resolved: SaucerSwap V1 Testnet swaps restored',
    runnerStatus: 'CONFIRMED',
  },
  txHash: '0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb',
  hashscanUrl:
    'https://hashscan.io/testnet/transaction/0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb',
  hashscanTopicUrl: RECORDED_HCS_TOPIC.hashscanTopicUrl,
  inputHbar: '0.1 HBAR',
  sauceReceived: '+5.554399 SAUCE',
  actualFeeHbar: '0.26327661 HBAR',
  duplicateCheck: {
    status: 'ALREADY_CONFIRMED',
    signingCalls: 0,
    broadcastCalls: 0,
  },
} as const;

const AFFECTED_ROUTE_LABEL =
  'SaucerSwap V1 · Router 0.0.19264 · WHBAR -> SAUCE (Hedera Testnet 296)';

function buildDecisionBreakdown(params: {
  policyReasons: readonly string[];
  privateOutcome: PrivateOutcome;
  combinedOutcome: 'HOLD' | 'REVIEW' | 'ELIGIBLE_UNDER_POLICY';
  modelValid: boolean;
  noticedScope: string | null;
}) {
  let missingEvidence: string;
  if (!params.modelValid && params.privateOutcome === 'ELIGIBLE_UNDER_POLICY') {
    missingEvidence =
      'Model interpretation unavailable (fail-closed to Hold). Retry check or verify SaucerSwap V1 Router 0.0.19264 (WHBAR -> SAUCE) clearance directly.';
  } else if (params.policyReasons.includes('UNTRUSTED_SOURCE')) {
    missingEvidence =
      'Verification from an allowlisted status feed (pasted text cannot grant source trust or signing authority).';
  } else if (params.policyReasons.includes('PARTIAL_CLEARANCE_HOLD')) {
    missingEvidence =
      'Explicit restoration notice for SaucerSwap V1 Router 0.0.19264 (WHBAR -> SAUCE) on Hedera Testnet from an allowlisted source.';
  } else if (params.policyReasons.includes('ACTIVE_INCIDENT_HOLD')) {
    missingEvidence =
      'Newer trusted clearance notice resolving the active SaucerSwap V1 Testnet incident on router 0.0.19264.';
  } else if (params.policyReasons.includes('EXPIRED_OCCURRENCE')) {
    missingEvidence =
      'Fresh evaluation window and current quote (the previous occurrence window expired).';
  } else if (params.policyReasons.includes('CONFLICTING_EQUAL_REVISION')) {
    missingEvidence =
      'A higher-revision notice from an allowlisted source resolving the equal-revision contradiction.';
  } else if (params.policyReasons.includes('STALE_NOTICE')) {
    missingEvidence =
      'A more recent notice within the freshness window from an allowlisted source.';
  } else if (params.combinedOutcome === 'ELIGIBLE_UNDER_POLICY') {
    missingEvidence =
      'None — explicit V1 Testnet clearance verified; ready for operator/signer checks.';
  } else {
    missingEvidence =
      'Explicit route-specific clearance for SaucerSwap V1 Router 0.0.19264 (WHBAR -> SAUCE) on Hedera Testnet from an allowlisted source.';
  }

  return {
    affectedRoute: AFFECTED_ROUTE_LABEL,
    noticedScope: params.noticedScope,
    missingEvidence,
    modelUnavailable: !params.modelValid,
  };
}

function combineOutcome(
  policyOutcome: PrivateOutcome,
  modelRecommendation: 'HOLD' | 'EXECUTE'
): PrivateOutcome {
  if (policyOutcome === 'HOLD') return 'HOLD';
  if (policyOutcome === 'REVIEW') return 'REVIEW';
  return modelRecommendation === 'HOLD' ? 'HOLD' : 'ELIGIBLE_UNDER_POLICY';
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Request body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function resolveHtmlPath(filename: string): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const adjacent = path.join(currentDir, filename);
  if (fs.existsSync(adjacent)) return adjacent;
  return path.resolve(process.cwd(), 'src/web', filename);
}

export function createWorkbenchServer(options?: {
  modelTransport?: ModelTransport;
  workbenchDbPath?: string;
  liveLedgerPath?: string;
  quoteFetcher?: () => Promise<QuoteResult>;
  simulator?: (params: {
    minOut: bigint;
    deadlineUnix: bigint;
  }) => Promise<SimulationResult>;
  statusFetcher?: () => Promise<HederaStatusFetchResult>;
  mirrorFetch?: FetchLike;
  nowFn?: () => number;
}): http.Server {
  const landingHtmlPath = resolveHtmlPath('landing.html');
  const workbenchHtmlPath = resolveHtmlPath('index.html');
  const sharedCssPath = resolveHtmlPath('shared.css');
  const logoPath = resolveHtmlPath('preflight-logo.png');
  const workbenchDbPath = options?.workbenchDbPath ?? WORKBENCH_INTENT_DB_PATH;

  return http.createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const urlPath = (req.url ?? '/').split('?')[0];

    try {
      if (method === 'GET' && (urlPath === '/' || urlPath === '/workbench' || urlPath === '/workbench/')) {
        const html = fs.readFileSync(urlPath === '/' ? landingHtmlPath : workbenchHtmlPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (method === 'GET' && urlPath === '/preflight-logo.png') {
        const logo = fs.readFileSync(logoPath);
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(logo);
        return;
      }

      if (method === 'GET' && urlPath === '/shared.css') {
        const css = fs.readFileSync(sharedCssPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        res.end(css);
        return;
      }

      if (method === 'GET' && urlPath === '/api/workbench-info') {
        sendJson(res, 200, {
          mode: 'WALLET_FREE_ADVISORY_WORKBENCH',
          route: {
            network: 'Hedera Testnet',
            chainId: HEDERA_TESTNET_CHAIN_ID,
            routerAccountId: SAUCERSWAP_V1_ROUTER.accountId,
            routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
            inputToken: `${WHBAR_TOKEN.symbol} (${WHBAR_TOKEN.accountId})`,
            outputToken: `${SAUCE_TOKEN.symbol} (${SAUCE_TOKEN.accountId})`,
            amount: '0.1 HBAR',
          },
          model: process.env.GROQ_MODEL ?? GROQ_DEFAULT_MODEL,
          examples: WORKBENCH_EXAMPLES.map((e) => ({
            id: e.id,
            label: e.label,
            title: e.title,
            description: e.description,
            trusted: e.trusted,
            previewText: e.notices[e.notices.length - 1]?.body ?? '',
            notices: e.notices.map(({ revision, title, body }) => ({ revision, title, body })),
          })),
          verifiedGate4Execution: VERIFIED_GATE4_EXECUTION_RECORD,
          signerInvoked: false,
          privateKeyLoaded: false,
          occurrenceDbOpened: false,
        });
        return;
      }

      if (method === 'POST' && urlPath === '/api/check') {
        const body = await readJsonBody(req);
        const simulateFailure = body.simulateFailure === true;
        const exampleId =
          typeof body.exampleId === 'string' ? body.exampleId.trim() : '';
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        const title = typeof body.title === 'string' ? body.title.trim() : '';

        const transport: ModelTransport = simulateFailure
          ? {
              async complete() {
                throw new GroqTransportError(
                  'GROQ_RATE_LIMIT',
                  'Simulated Groq API failure (HTTP 429) for retry test'
                );
              },
            }
          : options?.modelTransport ??
            new GroqModelTransport({
              model: process.env.GROQ_MODEL ?? GROQ_DEFAULT_MODEL,
            });

        if (exampleId) {
          const example = WORKBENCH_EXAMPLES.find((e) => e.id === exampleId);
          if (!example) {
            sendJson(res, 400, { error: `Unknown exampleId: ${exampleId}` });
            return;
          }

          if (!example.trusted) {
            const untrustedRes = await runCheckAdvisory({
              argv: [
                '--text',
                example.notices[0]?.body ?? '',
                '--title',
                example.notices[0]?.title ?? example.title,
              ],
              modelTransport: transport,
            });
            sendJson(res, 200, {
              ...untrustedRes,
              decisionBreakdown: buildDecisionBreakdown({
                policyReasons: untrustedRes.policyOutcome.reasons,
                privateOutcome: untrustedRes.policyOutcome.privateOutcome,
                combinedOutcome: untrustedRes.combinedOutcome,
                modelValid: untrustedRes.modelValid,
                noticedScope: null,
              }),
            });
            return;
          }

          const policy = evaluateAdvisoryState({
            occurrenceKey: `workbench-${example.id}`,
            evaluatedAtIso: EXAMPLE_BASE_ISO,
            expiresAtIso: EXAMPLE_EXPIRES_ISO,
            staleAfterSeconds: 3600,
            route: PINNED_TESTNET_V1_ROUTE,
            trustedSources: POLICY_TRUSTED_SOURCES,
            notices: example.notices,
          });

          const modelRes = await evaluateWithModelAdapter(
            {
              route: PINNED_TESTNET_V1_ROUTE,
              notices: example.notices,
            },
            transport,
            { timeoutMs: 45_000 }
          );

          const combinedOutcome = combineOutcome(
            policy.privateOutcome,
            modelRes.recommendation
          );

          sendJson(res, 200, {
            mode: 'READ_ONLY_WORKBENCH_EXAMPLE',
            inputLabel: example.label,
            exampleId: example.id,
            model: process.env.GROQ_MODEL ?? GROQ_DEFAULT_MODEL,
            modelRecommendation: modelRes.recommendation,
            modelValid: modelRes.valid,
            modelValidationError: modelRes.validationError,
            supportingCitations: modelRes.parsed?.supportingText ?? [],
            policyOutcome: {
              publicResult: policy.publicResult,
              privateOutcome: policy.privateOutcome,
              reasons: policy.reasonCodes,
            },
            combinedOutcome,
            decisionBreakdown: buildDecisionBreakdown({
              policyReasons: policy.reasonCodes,
              privateOutcome: policy.privateOutcome,
              combinedOutcome,
              modelValid: modelRes.valid,
              noticedScope:
                modelRes.parsed?.affectedRoute ||
                modelRes.parsed?.clearedScope ||
                null,
            }),
            signerInvoked: false,
            privateKeyLoaded: false,
            occurrenceDbOpened: false,
          });
          return;
        }

        if (!text) {
          sendJson(res, 400, {
            error: 'Provide non-empty "text" or "exampleId"',
          });
          return;
        }

        const argv = title
          ? ['--text', text, '--title', title]
          : ['--text', text];
        const result = await runCheckAdvisory({
          argv,
          modelTransport: transport,
        });
        sendJson(res, 200, {
          ...result,
          decisionBreakdown: buildDecisionBreakdown({
            policyReasons: result.policyOutcome.reasons,
            privateOutcome: result.policyOutcome.privateOutcome,
            combinedOutcome: result.combinedOutcome,
            modelValid: result.modelValid,
            noticedScope: null,
          }),
        });
        return;
      }

      if (method === 'GET' && urlPath === '/api/workbench-intent') {
        const nowMs = options?.nowFn ? options.nowFn() : Date.now();
        sendJson(res, 200, getWorkbenchIntentView(workbenchDbPath, nowMs));
        return;
      }

      if (method === 'GET' && urlPath === '/api/recorded-supervised-run') {
        const evidence = await verifyRecordedSupervisedRun({ fetchImpl: options?.mirrorFetch });
        res.setHeader('Cache-Control', 'no-store');
        sendJson(res, 200, evidence);
        return;
      }

      if (method === 'GET' && urlPath === '/api/live-settlement-evidence') {
        const { intentId, purchaseCreatedAtMs } = getWorkbenchIntentView(workbenchDbPath, options?.nowFn?.());
        const evidence = await verifyLiveSettlementEvidence({
          intentId, purchaseCreatedAtMs,
          ledgerPath: options?.liveLedgerPath ?? SUPERVISED_LIVE_LEDGER_PATH,
          fetchImpl: options?.mirrorFetch,
        });
        res.setHeader('Cache-Control', 'no-store');
        sendJson(res, 200, evidence);
        return;
      }

      if (method === 'GET' && urlPath === '/api/verify-recorded-receipt') {
        const result = await verifyRecordedGate4Evidence({
          fetchImpl: options?.mirrorFetch,
          nowFn: options?.nowFn,
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && urlPath === '/api/workbench-intent/start') {
        const body = await readJsonBody(req);
        const scenario =
          body.scenario === 'two_incidents' ? 'two_incidents' : 'single';
        const nowMs = options?.nowFn ? options.nowFn() : Date.now();
        sendJson(
          res,
          200,
          startWorkbenchDemoIntent(workbenchDbPath, { scenario, nowMs })
        );
        return;
      }

      if (method === 'POST' && urlPath === '/api/workbench-intent/evaluate') {
        const body = await readJsonBody(req);
        const kind = body.kind;
        if (
          kind !== 'empty' &&
          kind !== 'pasted' &&
          kind !== 'network' &&
          kind !== 'operator_replay' &&
          kind !== 'resolve_incident_1' &&
          kind !== 'resolve_incident_2' &&
          kind !== 'new_hold'
        ) {
          sendJson(res, 400, {
            error:
              'Invalid kind; expected "empty" | "pasted" | "network" | "operator_replay" | "resolve_incident_1" | "resolve_incident_2" | "new_hold"',
          });
          return;
        }
        const nowFn =
          typeof body.nowMs === 'number'
            ? () => body.nowMs as number
            : options?.nowFn;
        const view = await evaluateWorkbenchIntentUpdate({
          dbPath: workbenchDbPath,
          kind: kind as WorkbenchUpdateKind,
          text: typeof body.text === 'string' ? body.text : undefined,
          title: typeof body.title === 'string' ? body.title : undefined,
          revision: typeof body.revision === 'number' ? body.revision : undefined,
          nowFn,
          simulateExpired: body.simulateExpired === true,
          simulateFailure: body.simulateFailure === true,
          modelTransport: options?.modelTransport,
          quoteFetcher: options?.quoteFetcher,
          simulator: options?.simulator,
          statusFetcher: options?.statusFetcher,
        });
        sendJson(res, 200, view);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const port = Number(process.env.PORT ?? '4173');
  const host = '127.0.0.1';
  const server = createWorkbenchServer();
  server.listen(port, host, () => {
    console.log(`Hedera Swap Preflight Workbench listening on http://${host}:${port}`);
  });
}
