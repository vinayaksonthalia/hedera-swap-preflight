import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAdvisoryState } from '../src/preflight/evaluator.js';
import {
  FROZEN_ADVISORY_CASES,
  type FrozenAdvisoryCase,
} from './fixtures/advisory-cases.js';

describe('Gate 2 Frozen Advisory Cases — Split Integrity', () => {
  it('contains both development and held-out splits with no paraphraseGroup leakage', () => {
    const devGroups = new Set(
      FROZEN_ADVISORY_CASES.filter((c) => c.split === 'development').map(
        (c) => c.paraphraseGroup
      )
    );
    const heldOutGroups = new Set(
      FROZEN_ADVISORY_CASES.filter((c) => c.split === 'held-out').map(
        (c) => c.paraphraseGroup
      )
    );

    assert.ok(devGroups.size >= 8, 'Expected at least 8 development cases');
    assert.ok(heldOutGroups.size >= 7, 'Expected at least 7 held-out paraphrase groups');

    for (const group of devGroups) {
      assert.equal(
        heldOutGroups.has(group),
        false,
        `Paraphrase group "${group}" leaked across development and held-out splits`
      );
    }
  });
});

function registerSplitSuite(split: 'development' | 'held-out'): void {
  const splitCases = FROZEN_ADVISORY_CASES.filter((c) => c.split === split);

  describe(`Gate 2 Deterministic Baseline — ${split} split (${splitCases.length} cases)`, () => {
    for (const testCase of splitCases) {
      it(`${testCase.id} [${testCase.provenance}] -> ${testCase.expectedPublicResult} / ${testCase.expectedPrivateOutcome}`, () => {
        const actual = evaluateAdvisoryState(testCase.input);
        assert.equal(
          actual.publicResult,
          testCase.expectedPublicResult,
          `${testCase.id}: expected publicResult=${testCase.expectedPublicResult}, got ${actual.publicResult} (reasons: ${actual.reasonCodes.join(', ')})`
        );
        assert.equal(
          actual.privateOutcome,
          testCase.expectedPrivateOutcome,
          `${testCase.id}: expected privateOutcome=${testCase.expectedPrivateOutcome}, got ${actual.privateOutcome} (reasons: ${actual.reasonCodes.join(', ')})`
        );
      });
    }
  });
}

registerSplitSuite('development');
registerSplitSuite('held-out');
