import { createRequire } from 'node:module';
import type {
  AdvisoryNotice,
  EvaluationInput,
  NoticeProvenance,
  PrivateOutcome,
  PublicResult,
  RouteIdentity,
} from '../../src/preflight/types.js';

const require = createRequire(import.meta.url);
const rawFixture = require('./advisory-cases.json') as {
  schemaVersion: string;
  frozenAtIso: string;
  pinnedRoute: RouteIdentity;
  trustedSources: string[];
  cases: Array<{
    id: string;
    split: 'development' | 'held-out';
    paraphraseGroup: string;
    provenance: NoticeProvenance;
    description: string;
    expectedPublicResult: PublicResult;
    expectedPrivateOutcome: PrivateOutcome;
    rationale: string;
    input: {
      occurrenceKey: string;
      evaluatedAtIso: string;
      expiresAtIso: string;
      staleAfterSeconds: number;
      notices: AdvisoryNotice[];
    };
  }>;
};

export interface FrozenAdvisoryCase {
  id: string;
  split: 'development' | 'held-out';
  paraphraseGroup: string;
  provenance: NoticeProvenance;
  description: string;
  expectedPublicResult: PublicResult;
  expectedPrivateOutcome: PrivateOutcome;
  rationale: string;
  input: EvaluationInput;
}

export const FROZEN_SCHEMA_VERSION = rawFixture.schemaVersion;
export const FROZEN_AT_ISO = rawFixture.frozenAtIso;
export const FROZEN_PINNED_ROUTE: RouteIdentity = rawFixture.pinnedRoute;
export const FROZEN_TRUSTED_SOURCES: readonly string[] = rawFixture.trustedSources;

export const FROZEN_ADVISORY_CASES: readonly FrozenAdvisoryCase[] =
  rawFixture.cases.map((c) => ({
    ...c,
    input: {
      ...c.input,
      route: rawFixture.pinnedRoute,
      trustedSources: rawFixture.trustedSources,
    },
  }));
