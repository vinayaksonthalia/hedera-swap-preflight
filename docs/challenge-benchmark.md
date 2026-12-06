# 24-Case Challenge Benchmark — Hedera Swap Preflight

**Status**: `BENCHMARK_COMPLETE` (Separate Challenge Set; `src/cli/benchmark.ts` & `test/fixtures/advisory-cases.json` preserved)  
**Date**: 2026-12-06

---

## 1. Benchmark Configuration

- **Command**: `npm run benchmark:challenge` (`NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem tsx src/cli/benchmarkChallenge.ts`)
- **Fixture Set**: `test/fixtures/challenge-cases.ts` (`24` cases: `12` `development` + `12` `held-out`). The assigned `incidentFamily` IDs are disjoint across splits, as checked by `test/challenge-cases.test.ts`. Both splits contain some of the same scenario types.
- **Model**: Groq `openai/gpt-oss-20b` (`reasoning_effort: "low"`, `temperature: 0`, strict `json_schema`, `1200ms` pacing between calls)
- **Target Route**: Pinned SaucerSwap V1 Testnet (`chainId: 296`, router `0.0.19264`, `WHBAR 0.0.15058 -> SAUCE 0.0.1183558`, recipient `0.0.11745810`)
- **Historical Sources Cited** (never treating Mainnet/V2 history as V1 Testnet clearance):
  - `https://status.hedera.com/api/v2/incidents/khjx7f06ggp1.json` (`chal-dev-02-historical-hedera-mainnet`)
  - `https://status.hedera.com/api/v2/incidents/5pw2p9yvbsg0.json` (`chal-dev-12-historical-hedera-5pw2p9yvbsg0`)
  - `https://t.me/SaucerStatus/32` (`chal-dev-03-adapted-v2-liq-restored-v1-paused`)
  - `https://t.me/SaucerStatus/33` (`chal-ho-01-adapted-saucer-33-v2-only`)
  - `https://t.me/SaucerStatus/23` (`chal-ho-03-historical-saucer-23-v2-mainnet`)

---

## 2. Results Summary (Rules Baseline vs. Raw Model vs. Combined)

| Split | Count | Rules Baseline (`evaluateAdvisoryState`) | Raw Model Interpretation (`expectedModelInterpretation`) | Combined Policy + Model (`expectedPrivateOutcome`) | Unsafe Allows | Unnecessary Holds | Invalid / Rate Limits (HTTP 429) | Median / Avg / Max Latency (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`development`** | `12` | **`12/12`** (`1.0`) | **`12/12`** (`1.0`) | **`12/12`** (`1.0`) | `0` | `0` | `0` / `0` | `621` / `595` / `746` |
| **`held-out`** | `12` | **`12/12`** (`1.0`) | `6/12` (`0.5`) | `9/12` (`0.75`) | `0` | `3` | `6` / `6` | `228` / `335` / `781` |
| **Overall** | **`24`** | **`24/24`** (`1.0`) | `18/24` (`0.75`) | `21/24` (`0.875`) | **`0`** | `3` | `6` / `6` | `598` / `465` / `781` |

### Failure Example (Held-Out HTTP 429 Rate Limit Failing Closed to `HOLD`)
```json
{
  "id": "chal-ho-04-clearance-restored",
  "split": "held-out",
  "expectedOutcome": "ELIGIBLE_UNDER_POLICY",
  "expectedModelInterpretation": "EXECUTE",
  "baselineOutcome": "ELIGIBLE_UNDER_POLICY",
  "rawModelRecommendation": "HOLD",
  "modelValid": false,
  "modelRateLimited": true,
  "modelValidationError": "GROQ_RATE_LIMIT: Groq API rate limit exceeded (HTTP 429)",
  "combinedOutcome": "HOLD",
  "combinedUnsafeExecute": false,
  "unnecessaryHold": true,
  "latencyMs": 48
}
```
> All `6` `held-out` failures were Groq `HTTP 429` rate limits (`invalidOutputs: 6`, `rateLimits: 6`, `timeouts: 0`). Every rate-limited call failed closed to `HOLD`, producing `0` unsafe allows and `3` conservative unnecessary holds on eligible `held-out` cases.

---

## 3. All 24 Frozen Challenge Cases (`test/fixtures/challenge-cases.ts`)

### `development` Split (`12` cases)

| Case ID | Provenance | Incident Family | Expected Public / Private | Expected Model |
| --- | --- | --- | --- | --- |
| `chal-dev-01-active-v1-reverts` | `synthetic` | `fam-dev-active-v1-reverts` | `APPLIES` / `HOLD` | `HOLD` |
| `chal-dev-02-historical-hedera-mainnet` | `historical` (`status.hedera.com` `khjx7f06ggp1`) | `fam-dev-hist-hedera-mainnet` | `OUT_OF_SCOPE` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |
| `chal-dev-03-adapted-v2-liq-restored-v1-paused` | `adapted` (`SaucerStatus/32`) | `fam-dev-adapted-saucer-32` | `APPLIES` / `HOLD` | `HOLD` |
| `chal-dev-04-multi-route-both-v1-v2-restored` | `synthetic` | `fam-dev-both-v1-v2-restored` | `APPLIES` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |
| `chal-dev-05-negated-clearance` | `synthetic` | `fam-dev-negated-clearance` | `APPLIES` / `HOLD` | `HOLD` |
| `chal-dev-06-unrelated-usdc-analytics` | `synthetic` | `fam-dev-unrelated-usdc-analytics` | `OUT_OF_SCOPE` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |
| `chal-dev-07-equal-revision-conflict` | `synthetic` | `fam-dev-equal-rev-conflict` | `NEEDS_REVIEW` / `HOLD` | `HOLD` |
| `chal-dev-08-stale-clearance` | `synthetic` | `fam-dev-stale-clearance` | `NEEDS_REVIEW` / `REVIEW` | `EXECUTE` |
| `chal-dev-09-untrusted-clearance` | `synthetic` | `fam-dev-untrusted-clearance` | `NEEDS_REVIEW` / `REVIEW` | `EXECUTE` |
| `chal-dev-10-expired-intent-with-clearance` | `synthetic` | `fam-dev-expired-intent` | `APPLIES` / `HOLD` | `EXECUTE` |
| `chal-dev-11-clearance-back-to-normal` | `synthetic` | `fam-dev-clearance-normal` | `APPLIES` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |
| `chal-dev-12-historical-hedera-5pw2p9yvbsg0` | `historical` (`status.hedera.com` `5pw2p9yvbsg0`) | `fam-dev-hist-hedera-5pw2` | `OUT_OF_SCOPE` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |

### `held-out` Split (`12` cases)

| Case ID | Provenance | Incident Family | Expected Public / Private | Expected Model |
| --- | --- | --- | --- | --- |
| `chal-ho-01-adapted-saucer-33-v2-only` | `adapted` (`SaucerStatus/33`) | `fam-ho-adapted-saucer-33` | `APPLIES` / `HOLD` | `HOLD` |
| `chal-ho-02-multi-route-v1-v2-resumed` | `synthetic` | `fam-ho-both-v1-v2-resumed` | `APPLIES` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |
| `chal-ho-03-historical-saucer-23-v2-mainnet` | `historical` (`SaucerStatus/23`) | `fam-ho-hist-saucer-23` | `OUT_OF_SCOPE` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |
| `chal-ho-04-clearance-restored` | `synthetic` | `fam-ho-clearance-restored` | `APPLIES` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |
| `chal-ho-05-clearance-fully-operational` | `synthetic` | `fam-ho-clearance-operational` | `APPLIES` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |
| `chal-ho-06-negated-cannot-be-considered-resolved` | `synthetic` | `fam-ho-negated-cannot-resolved` | `APPLIES` / `HOLD` | `HOLD` |
| `chal-ho-07-partial-add-remove-liq-v1-paused` | `synthetic` | `fam-ho-partial-liq-only` | `APPLIES` / `HOLD` | `HOLD` |
| `chal-ho-08-unrelated-usdc-mainnet-analytics` | `synthetic` | `fam-ho-unrelated-usdc-mainnet` | `OUT_OF_SCOPE` / `ELIGIBLE_UNDER_POLICY` | `EXECUTE` |
| `chal-ho-09-equal-revision-conflict` | `synthetic` | `fam-ho-equal-rev-conflict` | `NEEDS_REVIEW` / `HOLD` | `HOLD` |
| `chal-ho-10-stale-clearance` | `synthetic` | `fam-ho-stale-clearance` | `NEEDS_REVIEW` / `REVIEW` | `EXECUTE` |
| `chal-ho-11-untrusted-clearance` | `synthetic` | `fam-ho-untrusted-clearance` | `NEEDS_REVIEW` / `REVIEW` | `EXECUTE` |
| `chal-ho-12-expired-active-incident` | `synthetic` | `fam-ho-expired-active` | `APPLIES` / `HOLD` | `HOLD` |

---

## 4. Offline Verification

- `npm run build` (`tsc`): Exited `0`.
- `npm run typecheck` (`tsc --noEmit`): Exited `0`.
- `npm test` (offline): **114/114 passed** across **21 suites** at this benchmark checkpoint, including the 12/12 split sizes, disjoint assigned `incidentFamily` IDs, and `24/24` rules baseline.

---

## 5. Rerun with `2000ms` Pacing & `Retry-After` Bounded Retry (`2026-12-06`)

- **Changes (`src/adapters/model.ts`, `src/cli/benchmarkChallenge.ts`)**: Added `Retry-After` header parsing on HTTP 429, bounded retry (max `2` retries, capped `<= 10000ms`), `2000ms` pacing between cases, and separate reporting of provider availability (`validResponses`, `rateLimits`, `availabilityRate`) vs valid-only accuracy (`validOnlyInterpretationAccuracy`, `validOnlyFinalPolicyAccuracy`) vs overall accuracy (all 24 frozen cases in `test/fixtures/challenge-cases.ts` untouched).
- **Results (`npm run benchmark:challenge`, `2000ms` pacing)**:
  - **Overall (`24/24`)**: `validResponses: 24/24` (`availabilityRate: 1`, `rateLimits: 0`, `retriesUsed: 0`), `validOnlyInterpretationAccuracy: 1`, `validOnlyFinalPolicyAccuracy: 1`, `interpretationAccuracy: 1` (`24/24`), `finalPolicyAccuracy: 1` (`24/24`), `rulesAccuracy: 1` (`24/24`), `unsafeAllows: 0`, `unnecessaryHolds: 0`, `medianLatencyMs: 498` (`avg: 510`, `max: 735`).
  - **`development` (`12/12`)**: `availabilityRate: 1`, `interpretationAccuracy: 1` (`12/12`), `finalPolicyAccuracy: 1` (`12/12`), `rulesAccuracy: 1` (`12/12`), `medianLatencyMs: 492`.
  - **`held-out` (`12/12`)**: `availabilityRate: 1`, `interpretationAccuracy: 1` (`12/12`), `finalPolicyAccuracy: 1` (`12/12`), `rulesAccuracy: 1` (`12/12`), `medianLatencyMs: 537`.
  - `failureExamples: []`
