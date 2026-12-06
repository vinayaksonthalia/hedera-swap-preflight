import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAdvisoryState } from '../src/preflight/evaluator.js';
import { CHALLENGE_CASES } from './fixtures/challenge-cases.js';

describe('Challenge Benchmark Frozen Cases — Split Integrity', () => {
  it('contains 24 cases (>= 20) with 12 development and 12 held-out and zero incidentFamily leakage', () => {
    assert.ok(CHALLENGE_CASES.length >= 20);
    assert.equal(CHALLENGE_CASES.length, 24);

    const devCases = CHALLENGE_CASES.filter((c) => c.split === 'development');
    const heldOutCases = CHALLENGE_CASES.filter((c) => c.split === 'held-out');
    assert.equal(devCases.length, 12);
    assert.equal(heldOutCases.length, 12);

    const devFamilies = new Set(devCases.map((c) => c.incidentFamily));
    const heldOutFamilies = new Set(heldOutCases.map((c) => c.incidentFamily));
    assert.equal(devFamilies.size, 12);
    assert.equal(heldOutFamilies.size, 12);

    for (const fam of devFamilies) {
      assert.equal(
        heldOutFamilies.has(fam),
        false,
        `incidentFamily "${fam}" leaked across development and held-out splits`
      );
    }

    const devGroups = new Set(devCases.map((c) => c.paraphraseGroup));
    const heldOutGroups = new Set(heldOutCases.map((c) => c.paraphraseGroup));
    for (const grp of devGroups) {
      assert.equal(
        heldOutGroups.has(grp),
        false,
        `paraphraseGroup "${grp}" leaked across development and held-out splits`
      );
    }
  });
});

function registerChallengeSplit(split: 'development' | 'held-out'): void {
  const splitCases = CHALLENGE_CASES.filter((c) => c.split === split);

  describe(`Challenge Benchmark Rules Baseline — ${split} split (${splitCases.length} cases)`, () => {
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

registerChallengeSplit('development');
registerChallengeSplit('held-out');
