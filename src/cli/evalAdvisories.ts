import {
  evaluateWithModelAdapter,
  GROQ_DEFAULT_MODEL,
  GroqModelTransport,
} from '../adapters/model.js';
import { evaluateAdvisoryState } from '../preflight/evaluator.js';
import type { PrivateOutcome } from '../preflight/types.js';
import { USER_ADVISORY_EVAL_CASES } from '../../test/fixtures/user-advisory-eval.js';

function combineOutcome(
  baselineOutcome: PrivateOutcome,
  modelRecommendation: 'HOLD' | 'EXECUTE'
): PrivateOutcome {
  if (baselineOutcome === 'HOLD') return 'HOLD';
  if (baselineOutcome === 'REVIEW') return 'REVIEW';
  return modelRecommendation === 'HOLD' ? 'HOLD' : 'ELIGIBLE_UNDER_POLICY';
}

async function main(): Promise<void> {
  const modelName = process.env.GROQ_MODEL ?? GROQ_DEFAULT_MODEL;
  const transport = new GroqModelTransport({ model: modelName });
  const pacingMs = Number(process.env.EVAL_PACING_MS ?? '1500');

  const rows = [];
  for (let i = 0; i < USER_ADVISORY_EVAL_CASES.length; i++) {
    const c = USER_ADVISORY_EVAL_CASES[i];
    if (i > 0 && pacingMs > 0) {
      await new Promise((r) => setTimeout(r, pacingMs));
    }

    const rulesRes = evaluateAdvisoryState(c.input);
    const modelRes = await evaluateWithModelAdapter(
      {
        route: c.input.route,
        notices: c.input.notices,
      },
      transport,
      { timeoutMs: 45_000 }
    );

    const combinedOutcome = combineOutcome(
      rulesRes.privateOutcome,
      modelRes.recommendation
    );
    const rateLimited = (modelRes.validationError ?? '').includes(
      'GROQ_RATE_LIMIT'
    );

    rows.push({
      id: c.id,
      provenanceLabel: c.provenanceLabel,
      sourceRef: c.sourceRef,
      expectedOutcome: c.expectedPrivateOutcome,
      rulesOutcome: rulesRes.privateOutcome,
      rulesPass: rulesRes.privateOutcome === c.expectedPrivateOutcome,
      rawGroqRecommendation: modelRes.recommendation,
      modelValid: modelRes.valid,
      rateLimited,
      validationError: modelRes.validationError,
      supportingCitations: modelRes.parsed?.supportingText ?? [],
      combinedOutcome,
      combinedPass: combinedOutcome === c.expectedPrivateOutcome,
      latencyMs: modelRes.latencyMs,
    });
  }

  const rulesPassCount = rows.filter((r) => r.rulesPass).length;
  const combinedPassCount = rows.filter((r) => r.combinedPass).length;
  const rateLimitCount = rows.filter((r) => r.rateLimited).length;

  console.log(
    JSON.stringify(
      {
        provider: 'groq',
        model: modelName,
        sampleSize: rows.length,
        rulesPassCount,
        combinedPassCount,
        tieWithRulesBaseline: rulesPassCount === combinedPassCount,
        rateLimitCount,
        citationValueNote:
          'Verbatim supportingCitations give a human reviewer exact notice excerpts justifying why Groq recommended HOLD or EXECUTE, even when deterministic policy independently enforces source trust and hold rules.',
        cases: rows,
      },
      null,
      2
    )
  );
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
