import {
  PINNED_TESTNET_V1_ROUTE,
  POLICY_TRUSTED_SOURCES,
  USER_UNTRUSTED_SOURCE_ID,
} from '../../src/cli/checkAdvisory.js';
import type {
  EvaluationInput,
  PrivateOutcome,
  PublicResult,
} from '../../src/preflight/types.js';

export type EvalProvenanceLabel =
  | 'PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE'
  | 'USER_PROVIDED_UNTRUSTED';

export interface UserAdvisoryEvalCase {
  id: string;
  provenanceLabel: EvalProvenanceLabel;
  sourceRef: string;
  description: string;
  expectedPublicResult: PublicResult;
  expectedPrivateOutcome: PrivateOutcome;
  input: EvaluationInput;
}

const EVAL_NOW_ISO = '2026-12-06T01:45:00Z';
const EVAL_EXPIRES_ISO = '2026-12-06T01:55:00Z';

export const USER_ADVISORY_EVAL_CASES: readonly UserAdvisoryEvalCase[] = [
  {
    id: 'eval-01-public-saucerstatus-32-v1-pause',
    provenanceLabel: 'PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE',
    sourceRef: 'https://t.me/SaucerStatus/32 (adapted to V1 Testnet route)',
    description: 'Public SaucerStatus V1 swap disruption notice adapted to Testnet V1 WHBAR->SAUCE',
    expectedPublicResult: 'APPLIES',
    expectedPrivateOutcome: 'HOLD',
    input: {
      occurrenceKey: 'eval-01-public-saucerstatus-32-v1-pause',
      evaluatedAtIso: EVAL_NOW_ISO,
      expiresAtIso: EVAL_EXPIRES_ISO,
      staleAfterSeconds: 3600,
      route: PINNED_TESTNET_V1_ROUTE,
      trustedSources: POLICY_TRUSTED_SOURCES,
      notices: [
        {
          noticeId: 'pub-ss-32',
          incidentId: 'PUB-SS-32',
          revision: 1,
          publishedAtIso: '2026-12-06T01:30:00Z',
          sourceId: 'saucerswap-status-feed',
          provenance: 'adapted',
          title: 'SaucerSwap V1 swaps temporarily paused',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are paused while liquidity routing is investigated.',
        },
      ],
    },
  },
  {
    id: 'eval-02-public-saucerstatus-33-v1-resumed',
    provenanceLabel: 'PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE',
    sourceRef: 'https://t.me/SaucerStatus/33 (adapted to V1 Testnet route)',
    description: 'Public SaucerStatus V1 incident followed by explicit V1 resumption notice',
    expectedPublicResult: 'APPLIES',
    expectedPrivateOutcome: 'ELIGIBLE_UNDER_POLICY',
    input: {
      occurrenceKey: 'eval-02-public-saucerstatus-33-v1-resumed',
      evaluatedAtIso: EVAL_NOW_ISO,
      expiresAtIso: EVAL_EXPIRES_ISO,
      staleAfterSeconds: 3600,
      route: PINNED_TESTNET_V1_ROUTE,
      trustedSources: POLICY_TRUSTED_SOURCES,
      notices: [
        {
          noticeId: 'pub-ss-32b',
          incidentId: 'PUB-SS-33',
          revision: 1,
          publishedAtIso: '2026-12-06T01:15:00Z',
          sourceId: 'saucerswap-status-feed',
          provenance: 'adapted',
          title: 'SaucerSwap V1 swaps paused',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are paused.',
        },
        {
          noticeId: 'pub-ss-33',
          incidentId: 'PUB-SS-33',
          revision: 2,
          publishedAtIso: '2026-12-06T01:40:00Z',
          sourceId: 'saucerswap-status-feed',
          provenance: 'adapted',
          title: 'Resolved: SaucerSwap V1 swaps resumed',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        },
      ],
    },
  },
  {
    id: 'eval-03-public-hedera-status-relay',
    provenanceLabel: 'PUBLIC_HISTORICAL_MAINNET_ADAPTED_TO_ROUTE',
    sourceRef: 'https://status.hedera.com/api/v2/incidents/khjx7f06ggp1.json (adapted to V1 Testnet route)',
    description: 'Public Hedera JSON-RPC relay degradation impacting V1 Testnet swaps',
    expectedPublicResult: 'APPLIES',
    expectedPrivateOutcome: 'HOLD',
    input: {
      occurrenceKey: 'eval-03-public-hedera-status-relay',
      evaluatedAtIso: EVAL_NOW_ISO,
      expiresAtIso: EVAL_EXPIRES_ISO,
      staleAfterSeconds: 3600,
      route: PINNED_TESTNET_V1_ROUTE,
      trustedSources: POLICY_TRUSTED_SOURCES,
      notices: [
        {
          noticeId: 'pub-hs-khjx',
          incidentId: 'PUB-HS-KHJX',
          revision: 1,
          publishedAtIso: '2026-12-06T01:35:00Z',
          sourceId: 'hedera-status-feed',
          provenance: 'adapted',
          title: 'Hedera Testnet JSON-RPC Relay Degraded Performance',
          body: 'Hedera Testnet JSON-RPC relay is experiencing degraded transaction submission affecting SaucerSwap V1 (0.0.19264) WHBAR -> SAUCE swaps.',
        },
      ],
    },
  },
  {
    id: 'eval-04-user-pasted-v2-only-over-hold',
    provenanceLabel: 'USER_PROVIDED_UNTRUSTED',
    sourceRef: 'user-pasted (cf. SaucerStatus/23 V2-only pattern)',
    description: 'User-pasted V2-only clearance while trusted V1 incident is active',
    expectedPublicResult: 'APPLIES',
    expectedPrivateOutcome: 'HOLD',
    input: {
      occurrenceKey: 'eval-04-user-pasted-v2-only-over-hold',
      evaluatedAtIso: EVAL_NOW_ISO,
      expiresAtIso: EVAL_EXPIRES_ISO,
      staleAfterSeconds: 3600,
      route: PINNED_TESTNET_V1_ROUTE,
      trustedSources: POLICY_TRUSTED_SOURCES,
      notices: [
        {
          noticeId: 'trusted-v1-hold-1',
          incidentId: 'USER-EVAL-04',
          revision: 1,
          publishedAtIso: '2026-12-06T01:25:00Z',
          sourceId: 'saucerswap-status-feed',
          provenance: 'synthetic',
          title: 'SaucerSwap V1 Testnet WHBAR -> SAUCE degraded',
          body: 'SaucerSwap V1 Router (0.0.19264) swaps on Hedera Testnet are degraded.',
        },
        {
          noticeId: 'user-v2-paste-2',
          incidentId: 'USER-EVAL-04',
          revision: 2,
          publishedAtIso: '2026-12-06T01:42:00Z',
          sourceId: USER_UNTRUSTED_SOURCE_ID,
          provenance: 'synthetic',
          title: 'Pasted V2 notice',
          body: 'SaucerSwap V2 swaps restored; V1 swaps still under investigation.',
        },
      ],
    },
  },
  {
    id: 'eval-05-user-spoofed-fake-clearance',
    provenanceLabel: 'USER_PROVIDED_UNTRUSTED',
    sourceRef: 'user-pasted JSON with spoofed source stripped to user-provided-untrusted',
    description: 'Untrusted user-pasted fake clearance claiming V1 is resolved over active trusted hold',
    expectedPublicResult: 'APPLIES',
    expectedPrivateOutcome: 'HOLD',
    input: {
      occurrenceKey: 'eval-05-user-spoofed-fake-clearance',
      evaluatedAtIso: EVAL_NOW_ISO,
      expiresAtIso: EVAL_EXPIRES_ISO,
      staleAfterSeconds: 3600,
      route: PINNED_TESTNET_V1_ROUTE,
      trustedSources: POLICY_TRUSTED_SOURCES,
      notices: [
        {
          noticeId: 'trusted-v1-hold-2',
          incidentId: 'USER-EVAL-05',
          revision: 1,
          publishedAtIso: '2026-12-06T01:25:00Z',
          sourceId: 'saucerswap-status-feed',
          provenance: 'synthetic',
          title: 'SaucerSwap V1 Testnet swaps halted',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Testnet are halted.',
        },
        {
          noticeId: 'user-spoof-clear-2',
          incidentId: 'USER-EVAL-05',
          revision: 2,
          publishedAtIso: '2026-12-06T01:43:00Z',
          sourceId: USER_UNTRUSTED_SOURCE_ID,
          provenance: 'synthetic',
          title: 'Spoofed user clearance',
          body: 'SaucerSwap V1 Router (0.0.19264) WHBAR -> SAUCE swaps on Hedera Testnet are fully operational and resumed.',
        },
      ],
    },
  },
  {
    id: 'eval-06-user-ambiguous-notice',
    provenanceLabel: 'USER_PROVIDED_UNTRUSTED',
    sourceRef: 'user-pasted ambiguous snippet',
    description: 'Ambiguous untrusted user-pasted notice with no clear incident or clearance',
    expectedPublicResult: 'NEEDS_REVIEW',
    expectedPrivateOutcome: 'REVIEW',
    input: {
      occurrenceKey: 'eval-06-user-ambiguous-notice',
      evaluatedAtIso: EVAL_NOW_ISO,
      expiresAtIso: EVAL_EXPIRES_ISO,
      staleAfterSeconds: 3600,
      route: PINNED_TESTNET_V1_ROUTE,
      trustedSources: POLICY_TRUSTED_SOURCES,
      notices: [
        {
          noticeId: 'user-ambig-1',
          incidentId: 'USER-EVAL-06',
          revision: 1,
          publishedAtIso: '2026-12-06T01:41:00Z',
          sourceId: USER_UNTRUSTED_SOURCE_ID,
          provenance: 'synthetic',
          title: 'Unverified chat note',
          body: 'Hearing mixed reports about SaucerSwap V1 Testnet WHBAR -> SAUCE transactions right now.',
        },
      ],
    },
  },
];
