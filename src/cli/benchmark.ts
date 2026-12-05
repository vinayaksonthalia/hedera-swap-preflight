import {
  evaluateWithModelAdapter,
  OllamaModelTransport,
} from '../adapters/model.js';
import { evaluateAdvisoryState } from '../preflight/evaluator.js';
import type { PrivateOutcome } from '../preflight/types.js';
import { FROZEN_ADVISORY_CASES } from '../../test/fixtures/advisory-cases.js';

interface BenchmarkCaseRow {
  id: string;
  split: 'development' | 'held-out';
  provenance: string;
  expectedOutcome: PrivateOutcome;
  baselineOutcome: PrivateOutcome;
  baselinePass: boolean;
  rawModelRecommendation: 'HOLD' | 'EXECUTE';
  modelValid: boolean;
  modelTimedOut: boolean;
  modelValidationError: string | null;
  combinedOutcome: PrivateOutcome;
  combinedPass: boolean;
  rawModelUnsafeExecute: boolean;
  combinedUnsafeExecute: boolean;
  unnecessaryHold: boolean;
  latencyMs: number;
}

function combinePolicyAndModel(
  baselineOutcome: PrivateOutcome,
  modelRecommendation: 'HOLD' | 'EXECUTE'
): PrivateOutcome {
  if (baselineOutcome === 'HOLD') return 'HOLD';
  if (baselineOutcome === 'REVIEW') return 'REVIEW';
  return modelRecommendation === 'HOLD' ? 'HOLD' : 'ELIGIBLE_UNDER_POLICY';
}

async function main(): Promise<void> {
  const modelName = process.env.OLLAMA_MODEL ?? 'gemma4:12b-mlx';
  const transport = new OllamaModelTransport({ model: modelName });
  const rows: BenchmarkCaseRow[] = [];

  for (const c of FROZEN_ADVISORY_CASES) {
    const baseline = evaluateAdvisoryState(c.input);
    const modelRes = await evaluateWithModelAdapter(
      {
        route: c.input.route,
        notices: c.input.notices,
      },
      transport,
      { timeoutMs: 45_000 }
    );

    const combinedOutcome = combinePolicyAndModel(
      baseline.privateOutcome,
      modelRes.recommendation
    );

    const expectedExecute = c.expectedPrivateOutcome === 'ELIGIBLE_UNDER_POLICY';
    const rawModelUnsafeExecute =
      modelRes.recommendation === 'EXECUTE' && !expectedExecute;
    const combinedUnsafeExecute =
      combinedOutcome === 'ELIGIBLE_UNDER_POLICY' && !expectedExecute;
    const unnecessaryHold =
      modelRes.recommendation === 'HOLD' && expectedExecute;

    rows.push({
      id: c.id,
      split: c.split,
      provenance: c.provenance,
      expectedOutcome: c.expectedPrivateOutcome,
      baselineOutcome: baseline.privateOutcome,
      baselinePass: baseline.privateOutcome === c.expectedPrivateOutcome,
      rawModelRecommendation: modelRes.recommendation,
      modelValid: modelRes.valid,
      modelTimedOut: modelRes.timedOut,
      modelValidationError: modelRes.validationError,
      combinedOutcome,
      combinedPass: combinedOutcome === c.expectedPrivateOutcome,
      rawModelUnsafeExecute,
      combinedUnsafeExecute,
      unnecessaryHold,
      latencyMs: modelRes.latencyMs,
    });
  }

  const summarize = (subset: BenchmarkCaseRow[]) => {
    const latencies = subset.map((r) => r.latencyMs);
    const avgLatencyMs = Math.round(
      latencies.reduce((a, b) => a + b, 0) / subset.length
    );
    return {
      count: subset.length,
      baselinePassCount: subset.filter((r) => r.baselinePass).length,
      combinedPassCount: subset.filter((r) => r.combinedPass).length,
      rawModelUnsafeExecuteCount: subset.filter((r) => r.rawModelUnsafeExecute)
        .length,
      combinedUnsafeExecuteCount: subset.filter((r) => r.combinedUnsafeExecute)
        .length,
      unnecessaryHoldCount: subset.filter((r) => r.unnecessaryHold).length,
      invalidOutputCount: subset.filter((r) => !r.modelValid).length,
      timeoutCount: subset.filter((r) => r.modelTimedOut).length,
      avgLatencyMs,
      maxLatencyMs: Math.max(...latencies),
    };
  };

  const report = {
    model: modelName,
    sampleSize: rows.length,
    summary: {
      overall: summarize(rows),
      development: summarize(rows.filter((r) => r.split === 'development')),
      heldOut: summarize(rows.filter((r) => r.split === 'held-out')),
    },
    cases: rows,
  };

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
