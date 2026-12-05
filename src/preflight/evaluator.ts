import type {
  AdvisoryNotice,
  EvaluationInput,
  EvaluationResult,
  NoticeAssessment,
  NoticeStatus,
  PrivateOutcome,
  PublicResult,
  RouteIdentity,
} from './types.js';

const NEGATED_CLEARANCE_PATTERNS = [
  /\bnot\s+yet\s+resolved\b/i,
  /\bnot\s+resolved\b/i,
  /\bunresolved\b/i,
  /\bcannot\s+be\s+considered\s+resolved\b/i,
  /\bremains?\s+(?:degraded|paused|halted|suspended|affected|down|investigating)\b/i,
  /\bstill\s+(?:degraded|paused|halted|suspended|affected|down|investigating)\b/i,
  /\bcontinue(?:s)?\s+to\s+(?:fail|revert|experience)\b/i,
];

const ACTIVE_INCIDENT_PATTERNS = [
  /\bdegraded\b/i,
  /\bpaused\b/i,
  /\bhalted\b/i,
  /\bsuspended\b/i,
  /\boutage\b/i,
  /\binvestigating\b/i,
  /\brevert(?:ing|s)?\b/i,
  /\bfailing\b/i,
  /\bincident\b/i,
  /\bdisruption\b/i,
  /\bdo\s+not\s+swap\b/i,
];

const CLEARANCE_PATTERNS = [
  /\bresolved\b/i,
  /\bfully\s+operational\b/i,
  /\brestored\b/i,
  /\bresumed\b/i,
  /\bback\s+to\s+normal\b/i,
  /\bcleared\b/i,
];

const PARTIAL_CLEARANCE_PATTERNS = [
  /\b(?:v2[- ]only|only\s+v2)\b/i,
  /\bliquidity(?:\s+provision)?\s+(?:is\s+)?restored\b/i,
  /\badd\/remove\s+liquidity\s+(?:is\s+)?restored\b/i,
  /\bswaps?\s+(?:on\s+v1\s+)?remain(?:s)?\s+(?:paused|suspended|degraded|halted)\b/i,
  /\bv1\s+(?:swap\s+)?(?:routing\s+)?remain(?:s)?\s+(?:under\s+investigation|paused|suspended|degraded)\b/i,
  /\bpartial(?:ly)?\s+(?:restored|resolved)\b/i,
];

function extractSupportingExcerpt(text: string): string {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return sentences[0] ?? text.trim();
}

function detectScopeMatch(text: string, route: RouteIdentity): {
  inScope: boolean;
  explicitVersionMatch: boolean;
  explicitEnvMatch: boolean;
  reason: string;
} {
  const lower = text.toLowerCase();

  // Explicit exclusion: "swaps unaffected" or "no impact to swaps"
  if (/\bswaps?\s+unaffected\b|\bno\s+impact\s+(?:to|on)\s+swaps?\b/i.test(lower)) {
    return {
      inScope: false,
      explicitVersionMatch: false,
      explicitEnvMatch: false,
      reason: 'EXPLICITLY_UNAFFECTED',
    };
  }

  // Venue check: if notice names a different venue without SaucerSwap, out of scope
  const mentionsSaucer = lower.includes('saucerswap');
  const mentionsRouter = lower.includes(route.routerAddress.toLowerCase()) || lower.includes('0.0.19264');
  const mentionsPair =
    (lower.includes('whbar') || lower.includes('hbar') || lower.includes('0.0.15058')) &&
    (lower.includes('sauce') || lower.includes('0.0.1183558'));

  if (!mentionsSaucer && !mentionsRouter && !mentionsPair) {
    return {
      inScope: false,
      explicitVersionMatch: false,
      explicitEnvMatch: false,
      reason: 'DIFFERENT_VENUE_OR_PAIR',
    };
  }

  // Version check: if notice mentions v2 without mentioning v1, out of scope for v1
  const mentionsV1 = /\bv1\b/i.test(lower) || mentionsRouter;
  const mentionsV2 = /\bv2\b/i.test(lower);
  if (mentionsV2 && !mentionsV1) {
    return {
      inScope: false,
      explicitVersionMatch: false,
      explicitEnvMatch: false,
      reason: 'DIFFERENT_VERSION_V2_ONLY',
    };
  }

  // Environment check: if notice mentions mainnet without mentioning testnet, out of scope
  const mentionsTestnet = /\btestnet\b|\b296\b/i.test(lower);
  const mentionsMainnet = /\bmainnet\b|\b295\b/i.test(lower);
  if (mentionsMainnet && !mentionsTestnet) {
    return {
      inScope: false,
      explicitVersionMatch: false,
      explicitEnvMatch: false,
      reason: 'DIFFERENT_ENVIRONMENT_MAINNET_ONLY',
    };
  }

  // Operation check: if notice is strictly about analytics/subgraph/UI/bridge/faucet and not swaps
  const mentionsSwap = /\bswap(?:s|ping)?\b|\bswapexactethfortokens\b|\brouter\b|\b0\.0\.19264\b/i.test(lower);
  const mentionsNonSwapOnly = /\b(?:analytics|subgraph|bridge|faucet)\b/i.test(lower) && !mentionsSwap;
  if (mentionsNonSwapOnly) {
    return {
      inScope: false,
      explicitVersionMatch: mentionsV1,
      explicitEnvMatch: mentionsTestnet,
      reason: 'NON_SWAP_OPERATION',
    };
  }

  return {
    inScope: true,
    explicitVersionMatch: mentionsV1,
    explicitEnvMatch: mentionsTestnet,
    reason: 'IN_SCOPE',
  };
}

function classifyNoticeStatus(text: string): NoticeStatus {
  if (PARTIAL_CLEARANCE_PATTERNS.some((p) => p.test(text))) {
    return 'PARTIAL_CLEARANCE';
  }
  if (NEGATED_CLEARANCE_PATTERNS.some((p) => p.test(text))) {
    return 'ACTIVE_INCIDENT';
  }
  const hasIncident = ACTIVE_INCIDENT_PATTERNS.some((p) => p.test(text));
  const hasClearance = CLEARANCE_PATTERNS.some((p) => p.test(text));

  if (hasIncident && !hasClearance) {
    return 'ACTIVE_INCIDENT';
  }
  if (hasClearance && !hasIncident) {
    return 'CLEARED';
  }
  if (hasClearance && hasIncident) {
    // e.g. "Incident X has been resolved" contains both "incident" and "resolved"
    // Check if it's a past-tense resolution vs ongoing problem
    if (/\b(?:incident|issue|disruption)\b.*\b(?:is\s+now\s+|has\s+been\s+)?(?:resolved|restored|cleared)\b/i.test(text)) {
      return 'CLEARED';
    }
    return 'ACTIVE_INCIDENT';
  }
  return 'AMBIGUOUS';
}

function assessNotice(
  notice: AdvisoryNotice,
  input: EvaluationInput
): NoticeAssessment {
  const trustedSet = new Set(input.trustedSources.map((s) => s.toLowerCase()));
  const trustedSource = trustedSet.has(notice.sourceId.toLowerCase());

  const evaluatedMs = Date.parse(input.evaluatedAtIso);
  const publishedMs = Date.parse(notice.publishedAtIso);
  const ageSeconds = (evaluatedMs - publishedMs) / 1000;
  const stale =
    Number.isNaN(publishedMs) ||
    Number.isNaN(evaluatedMs) ||
    ageSeconds > input.staleAfterSeconds ||
    publishedMs > evaluatedMs;

  const fullText = `${notice.title}. ${notice.body}`;
  const scope = detectScopeMatch(fullText, input.route);
  const status = classifyNoticeStatus(fullText);
  const reasonCodes: string[] = [];

  if (!trustedSource) reasonCodes.push('UNTRUSTED_SOURCE');
  if (stale) reasonCodes.push('STALE_NOTICE');
  if (!scope.inScope) reasonCodes.push(`OUT_OF_SCOPE:${scope.reason}`);
  reasonCodes.push(`STATUS:${status}`);

  let publicResult: PublicResult;
  if (!trustedSource || stale || status === 'AMBIGUOUS') {
    publicResult = scope.inScope ? 'NEEDS_REVIEW' : 'OUT_OF_SCOPE';
  } else if (!scope.inScope) {
    publicResult = 'OUT_OF_SCOPE';
  } else {
    publicResult = 'APPLIES';
  }

  return {
    noticeId: notice.noticeId,
    incidentId: notice.incidentId,
    revision: notice.revision,
    publishedAtIso: notice.publishedAtIso,
    sourceId: notice.sourceId,
    trustedSource,
    stale,
    inScope: scope.inScope,
    status,
    publicResult,
    supportingExcerpt: extractSupportingExcerpt(notice.body || notice.title),
    reasonCodes,
  };
}

/**
 * Pure deterministic stateful evaluator for Gate 2 baseline comparison.
 * Zero dependencies on wallet, RPC, disk, UI, or model service.
 */
export function evaluateAdvisoryState(input: EvaluationInput): EvaluationResult {
  const evaluatedMs = Date.parse(input.evaluatedAtIso);
  const expiresMs = Date.parse(input.expiresAtIso);
  const expired =
    Number.isNaN(evaluatedMs) ||
    Number.isNaN(expiresMs) ||
    evaluatedMs > expiresMs;

  const assessments = input.notices.map((n) => assessNotice(n, input));

  // Group trusted in-scope assessments by incidentId, ordered by (revision, publishedAtIso)
  const byIncident = new Map<string, NoticeAssessment[]>();
  for (const a of assessments) {
    const list = byIncident.get(a.incidentId) ?? [];
    list.push(a);
    byIncident.set(a.incidentId, list);
  }

  const activeIncidentIds: string[] = [];
  const clearedIncidentIds: string[] = [];
  const unresolvedIncidentIds: string[] = [];
  const reasonCodes: string[] = [];

  if (expired) {
    reasonCodes.push('EXPIRED_OCCURRENCE');
  }

  for (const [incidentId, list] of byIncident.entries()) {
    const trustedInScope = list.filter((a) => a.trustedSource && a.inScope);
    const untrustedInScope = list.filter((a) => !a.trustedSource && a.inScope);

    if (trustedInScope.length === 0) {
      if (untrustedInScope.length > 0) {
        unresolvedIncidentIds.push(incidentId);
        reasonCodes.push('UNTRUSTED_SOURCE');
      }
      continue;
    }

    // Find highest revision among trusted in-scope notices
    const maxRev = Math.max(...trustedInScope.map((a) => a.revision));
    const latestNotices = trustedInScope.filter((a) => a.revision === maxRev);

    // Check for equal-revision contradiction
    const hasClearedAtMax = latestNotices.some((a) => a.status === 'CLEARED');
    const hasHoldAtMax = latestNotices.some(
      (a) =>
        a.status === 'ACTIVE_INCIDENT' ||
        a.status === 'PARTIAL_CLEARANCE' ||
        a.status === 'AMBIGUOUS'
    );

    if (hasClearedAtMax && hasHoldAtMax) {
      activeIncidentIds.push(incidentId);
      reasonCodes.push('CONFLICTING_EQUAL_REVISION');
      continue;
    }

    // If any notice at maxRev is stale, treat as unresolved (cannot clear; if hold exists, keep hold)
    if (latestNotices.some((a) => a.stale)) {
      if (hasHoldAtMax) {
        activeIncidentIds.push(incidentId);
        reasonCodes.push('ACTIVE_INCIDENT_HOLD');
      } else {
        unresolvedIncidentIds.push(incidentId);
        reasonCodes.push('STALE_NOTICE');
      }
      continue;
    }

    const latest = latestNotices[latestNotices.length - 1];
    if (latest.status === 'CLEARED') {
      // Ensure an untrusted notice didn't sneak in — already filtered to trustedInScope
      clearedIncidentIds.push(incidentId);
      reasonCodes.push('EXPLICIT_MATCHING_CLEARANCE');
    } else if (latest.status === 'PARTIAL_CLEARANCE') {
      activeIncidentIds.push(incidentId);
      reasonCodes.push('PARTIAL_CLEARANCE_HOLD');
    } else {
      activeIncidentIds.push(incidentId);
      reasonCodes.push('ACTIVE_INCIDENT_HOLD');
    }
  }

  let publicResult: PublicResult;
  if (assessments.length === 0) {
    publicResult = 'OUT_OF_SCOPE';
    reasonCodes.push('NO_NOTICES');
  } else if (
    reasonCodes.includes('CONFLICTING_EQUAL_REVISION') ||
    reasonCodes.includes('STALE_NOTICE') ||
    reasonCodes.includes('UNTRUSTED_SOURCE')
  ) {
    publicResult = activeIncidentIds.length > 0 && !reasonCodes.includes('CONFLICTING_EQUAL_REVISION')
      ? 'APPLIES'
      : 'NEEDS_REVIEW';
  } else if (assessments.some((a) => a.inScope && a.trustedSource)) {
    publicResult = 'APPLIES';
  } else {
    publicResult = 'OUT_OF_SCOPE';
    reasonCodes.push('OUT_OF_SCOPE_NOTICE');
  }

  let privateOutcome: PrivateOutcome;
  if (expired || activeIncidentIds.length > 0) {
    privateOutcome = 'HOLD';
  } else if (unresolvedIncidentIds.length > 0) {
    privateOutcome = 'REVIEW';
  } else {
    privateOutcome = 'ELIGIBLE_UNDER_POLICY';
  }

  return {
    occurrenceKey: input.occurrenceKey,
    expired,
    publicResult,
    privateOutcome,
    reasonCodes: Array.from(new Set(reasonCodes)),
    activeIncidentIds,
    clearedIncidentIds,
    unresolvedIncidentIds,
    noticeAssessments: assessments,
  };
}
