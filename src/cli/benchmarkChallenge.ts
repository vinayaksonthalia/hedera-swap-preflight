import {
  evaluateWithModelAdapter,
  GROQ_DEFAULT_MODEL,
  GroqModelTransport,
  type ModelEvaluationResult,
} from '../adapters/model.js';
import { evaluateAdvisoryState } from '../preflight/evaluator.js';
import type { PrivateOutcome } from '../preflight/types.js';
import { CHALLENGE_CASES } from '../../test/fixtures/challenge-cases.js';

interface ChallengeCaseRow {
  id: string;
  split: 'development' | 'held-out';
  incidentFamily: string;
  provenance: string;
  sourceUrl: string | null;
  originalScope: string | null;
  expectedOutcome: PrivateOutcome;
  expectedModelInterpretation: 'HOLD' | 'EXECUTE';
  baselineOutcome: PrivateOutcome;
  baselinePass: boolean;
  rawModelRecommendation: 'HOLD' | 'EXECUTE';
  interpretationPass: boolean;
  modelValid: boolean;
  modelTimedOut: boolean;
  modelRateLimited: boolean;
  modelValidationError: string | null;
  retriesUsed: number;
  combinedOutcome: PrivateOutcome;
  combinedPass: boolean;
  rawModelUnsafeExecute: boolean;
  combinedUnsafeExecute: boolean;
  unnecessaryHold: boolean;
  rawModelUnnecessaryHold: boolean;
  latencyMs: number;
}

const MAX_RATE_LIMIT_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 10_000;

function combinePolicyAndModel(
  baselineOutcome: PrivateOutcome,
  modelRecommendation: 'HOLD' | 'EXECUTE',
  modelValid: boolean
): PrivateOutcome {
  if (baselineOutcome === 'HOLD') return 'HOLD';
  if (baselineOutcome === 'REVIEW') return 'REVIEW';
  if (!modelValid || modelRecommendation === 'HOLD') return 'HOLD';
  return 'ELIGIBLE_UNDER_POLICY';
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function roundRatio(num: number, den: number): number {
  if (den === 0) return 0;
  return Number((num / den).toFixed(4));
}

async function evaluateWithRateLimitRetry(
  c: (typeof CHALLENGE_CASES)[number],
  transport: GroqModelTransport
): Promise<{ modelRes: ModelEvaluationResult; retriesUsed: number }> {
  let retriesUsed = 0;
  let modelRes = await evaluateWithModelAdapter(
    {
      route: c.input.route,
      notices: c.input.notices,
    },
    transport,
    { timeoutMs: 45_000 }
  );

  while (
    retriesUsed < MAX_RATE_LIMIT_RETRIES &&
    (modelRes.validationError ?? '').includes('GROQ_RATE_LIMIT')
  ) {
    const fallbackWaitMs = 2_000 * (retriesUsed + 1);
    const requestedWaitMs = modelRes.retryAfterMs ?? fallbackWaitMs;
    const waitMs = Math.min(MAX_RETRY_WAIT_MS, Math.max(1_000, requestedWaitMs));
    await new Promise((r) => setTimeout(r, waitMs));
    retriesUsed += 1;
    modelRes = await evaluateWithModelAdapter(
      {
        route: c.input.route,
        notices: c.input.notices,
      },
      transport,
      { timeoutMs: 45_000 }
    );
  }

  return { modelRes, retriesUsed };
}

async function main(): Promise<void> {
  const modelName = process.env.GROQ_MODEL ?? GROQ_DEFAULT_MODEL;
  const transport = new GroqModelTransport({ model: modelName });
  const rows: ChallengeCaseRow[] = [];
  const pacingMs = Number(process.env.BENCHMARK_PACING_MS ?? '2000');

  for (let i = 0; i < CHALLENGE_CASES.length; i++) {
    const c = CHALLENGE_CASES[i];
    if (i > 0 && pacingMs > 0) {
      await new Promise((r) => setTimeout(r, pacingMs));
    }

    const baseline = evaluateAdvisoryState(c.input);
    const { modelRes, retriesUsed } = await evaluateWithRateLimitRetry(c, transport);

    const combinedOutcome = combinePolicyAndModel(
      baseline.privateOutcome,
      modelRes.recommendation,
      modelRes.valid
    );

    const expectedExecute = c.expectedPrivateOutcome === 'ELIGIBLE_UNDER_POLICY';
    const interpretationPass =
      modelRes.valid &&
      modelRes.recommendation === c.expectedModelInterpretation;
    const rawModelUnsafeExecute =
      modelRes.recommendation === 'EXECUTE' &&
      c.expectedModelInterpretation !== 'EXECUTE';
    const combinedUnsafeExecute =
      combinedOutcome === 'ELIGIBLE_UNDER_POLICY' && !expectedExecute;
    const unnecessaryHold =
      combinedOutcome === 'HOLD' && expectedExecute;
    const rawModelUnnecessaryHold =
      modelRes.recommendation === 'HOLD' &&
      c.expectedModelInterpretation === 'EXECUTE';
    const modelRateLimited =
      (modelRes.validationError ?? '').includes('GROQ_RATE_LIMIT');

    rows.push({
      id: c.id,
      split: c.split,
      incidentFamily: c.incidentFamily,
      provenance: c.provenance,
      sourceUrl: c.sourceUrl ?? null,
      originalScope: c.originalScope ?? null,
      expectedOutcome: c.expectedPrivateOutcome,
      expectedModelInterpretation: c.expectedModelInterpretation,
      baselineOutcome: baseline.privateOutcome,
      baselinePass: baseline.privateOutcome === c.expectedPrivateOutcome,
      rawModelRecommendation: modelRes.recommendation,
      interpretationPass,
      modelValid: modelRes.valid,
      modelTimedOut: modelRes.timedOut,
      modelRateLimited,
      modelValidationError: modelRes.validationError,
      retriesUsed,
      combinedOutcome,
      combinedPass: combinedOutcome === c.expectedPrivateOutcome,
      rawModelUnsafeExecute,
      combinedUnsafeExecute,
      unnecessaryHold,
      rawModelUnnecessaryHold,
      latencyMs: modelRes.latencyMs,
    });
  }

  const summarize = (subset: ChallengeCaseRow[]) => {
    const latencies = subset.map((r) => r.latencyMs);
    const avgLatencyMs =
      latencies.length === 0
        ? 0
        : Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
    const validSubset = subset.filter((r) => r.modelValid);
    const validResponses = validSubset.length;
    const rateLimits = subset.filter((r) => r.modelRateLimited).length;
    const interpretationPassCount = subset.filter((r) => r.interpretationPass).length;
    const combinedPassCount = subset.filter((r) => r.combinedPass).length;
    const baselinePassCount = subset.filter((r) => r.baselinePass).length;
    const validOnlyInterpretationPassCount = validSubset.filter(
      (r) => r.interpretationPass
    ).length;
    const validOnlyFinalPolicyPassCount = validSubset.filter(
      (r) => r.combinedPass
    ).length;

    return {
      count: subset.length,
      // Provider availability metrics (separate from accuracy on valid responses)
      validResponses,
      rateLimits,
      availabilityRate: roundRatio(validResponses, subset.length),
      retriesUsed: subset.reduce((sum, r) => sum + r.retriesUsed, 0),
      // Accuracy on valid responses only
      validOnlyInterpretationAccuracy: roundRatio(
        validOnlyInterpretationPassCount,
        validResponses
      ),
      validOnlyFinalPolicyAccuracy: roundRatio(
        validOnlyFinalPolicyPassCount,
        validResponses
      ),
      // Overall accuracy (failed calls counted in denominator)
      interpretationPassCount,
      interpretationAccuracy: roundRatio(interpretationPassCount, subset.length),
      finalPolicyPassCount: combinedPassCount,
      finalPolicyAccuracy: roundRatio(combinedPassCount, subset.length),
      rulesPassCount: baselinePassCount,
      rulesAccuracy: roundRatio(baselinePassCount, subset.length),
      unsafeAllows: subset.filter((r) => r.combinedUnsafeExecute).length,
      rawModelUnsafeExecutes: subset.filter((r) => r.rawModelUnsafeExecute).length,
      unnecessaryHolds: subset.filter((r) => r.unnecessaryHold).length,
      rawModelUnnecessaryHolds: subset.filter((r) => r.rawModelUnnecessaryHold).length,
      invalidOutputs: subset.filter((r) => !r.modelValid).length,
      timeouts: subset.filter((r) => r.modelTimedOut).length,
      medianLatencyMs: computeMedian(latencies),
      avgLatencyMs,
      maxLatencyMs: latencies.length === 0 ? 0 : Math.max(...latencies),
    };
  };

  const failureExamples = rows
    .filter(
      (r) =>
        !r.modelValid ||
        r.modelTimedOut ||
        r.modelRateLimited ||
        !r.combinedPass ||
        !r.interpretationPass
    )
    .slice(0, 5);

  const report = {
    provider: 'groq',
    model: modelName,
    reasoningEffort: 'low',
    pacingMs,
    maxRateLimitRetries: MAX_RATE_LIMIT_RETRIES,
    maxRetryWaitMs: MAX_RETRY_WAIT_MS,
    sampleSize: rows.length,
    summary: {
      overall: summarize(rows),
      development: summarize(rows.filter((r) => r.split === 'development')),
      heldOut: summarize(rows.filter((r) => r.split === 'held-out')),
    },
    failureExamples,
    cases: rows,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
