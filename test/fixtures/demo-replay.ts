import {
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../../src/preflight/constants.js';
import type { EvaluationInput, RouteIdentity } from '../../src/preflight/types.js';

export const DEMO_PROVENANCE_LABEL = 'DEMO_ADAPTED_REPLAY' as const;
export const DEMO_PROVENANCE_DISCLAIMER =
  'Adapted replay fixture for isolated Hedera Testnet demonstration; SaucerSwap did not issue this Testnet notice.';

export const DEMO_REPLAY_DB_PATH = '.agent-demo.sqlite';
export const DEMO_RECIPIENT_ACCOUNT_ID = '0.0.11745810';
export const DEMO_RECIPIENT_EVM = '0xa2Aa7789bcD1D1Bc1C401294F42D5bee58D2c113';

export const DEMO_TRUSTED_SOURCES = ['demo-replay-saucerswap-feed'] as const;

export const DEMO_PINNED_ROUTE: RouteIdentity = {
  environment: 'testnet',
  chainId: 296,
  venue: 'saucerswap',
  version: 'v1',
  operation: 'swap',
  routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
  inputToken: WHBAR_TOKEN.evmAddress,
  outputToken: SAUCE_TOKEN.evmAddress,
  recipient: DEMO_RECIPIENT_ACCOUNT_ID,
};

export interface DemoReplayStep {
  step: 1 | 2;
  label: string;
  provenanceLabel: typeof DEMO_PROVENANCE_LABEL;
  disclaimer: string;
  evaluationInput: EvaluationInput;
}

export function buildDemoReplaySteps(params: {
  occurrenceKey: string;
  nowMs?: number;
  deadlineSeconds?: number;
}): [DemoReplayStep, DemoReplayStep] {
  const nowMs = params.nowMs ?? Date.now();
  const deadlineSeconds = params.deadlineSeconds ?? 300;
  const evaluatedAtIso = new Date(nowMs).toISOString();
  const expiresAtIso = new Date(nowMs + deadlineSeconds * 1000).toISOString();

  const rev1Time = new Date(nowMs - 20 * 60 * 1000).toISOString();
  const rev2Time = new Date(nowMs - 10 * 60 * 1000).toISOString();
  const rev3Time = new Date(nowMs - 2 * 60 * 1000).toISOString();

  const rev1Notice = {
    noticeId: 'demo-replay-inc-1-rev1',
    incidentId: 'DEMO-INC-V1-001',
    revision: 1,
    publishedAtIso: rev1Time,
    sourceId: 'demo-replay-saucerswap-feed',
    provenance: 'adapted' as const,
    title: 'SaucerSwap V1 and V2 Testnet swap disruption',
    body: 'SaucerSwap V1 (0.0.19264) and V2 WHBAR -> SAUCE swaps on Hedera Testnet are paused while relay gas anomalies are investigated.',
  };

  const rev2PartialNotice = {
    noticeId: 'demo-replay-inc-1-rev2',
    incidentId: 'DEMO-INC-V1-001',
    revision: 2,
    publishedAtIso: rev2Time,
    sourceId: 'demo-replay-saucerswap-feed',
    provenance: 'adapted' as const,
    title: 'Partial update: SaucerSwap V2-only clearance',
    body: 'SaucerSwap V2 swaps on Hedera Testnet are restored; V1 swap routing on 0.0.19264 remains under investigation.',
  };

  const rev3ClearanceNotice = {
    noticeId: 'demo-replay-inc-1-rev3',
    incidentId: 'DEMO-INC-V1-001',
    revision: 3,
    publishedAtIso: rev3Time,
    sourceId: 'demo-replay-saucerswap-feed',
    provenance: 'adapted' as const,
    title: 'Resolved: SaucerSwap V1 Testnet swaps restored',
    body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
  };

  const step1: DemoReplayStep = {
    step: 1,
    label: 'Step 1 (Partial V2-only clearance -> expected HOLD)',
    provenanceLabel: DEMO_PROVENANCE_LABEL,
    disclaimer: DEMO_PROVENANCE_DISCLAIMER,
    evaluationInput: {
      occurrenceKey: params.occurrenceKey,
      evaluatedAtIso,
      expiresAtIso,
      staleAfterSeconds: 3600,
      route: DEMO_PINNED_ROUTE,
      trustedSources: DEMO_TRUSTED_SOURCES,
      notices: [rev1Notice, rev2PartialNotice],
    },
  };

  const step2: DemoReplayStep = {
    step: 2,
    label: 'Step 2 (Explicit matching V1 clearance -> expected ELIGIBLE_UNDER_POLICY + EXECUTE)',
    provenanceLabel: DEMO_PROVENANCE_LABEL,
    disclaimer: DEMO_PROVENANCE_DISCLAIMER,
    evaluationInput: {
      occurrenceKey: params.occurrenceKey,
      evaluatedAtIso,
      expiresAtIso,
      staleAfterSeconds: 3600,
      route: DEMO_PINNED_ROUTE,
      trustedSources: DEMO_TRUSTED_SOURCES,
      notices: [rev1Notice, rev2PartialNotice, rev3ClearanceNotice],
    },
  };

  return [step1, step2];
}
