import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  evaluateWithModelAdapter,
  GROQ_DEFAULT_MODEL,
  GroqModelTransport,
  type ModelTransport,
} from '../adapters/model.js';
import {
  HEDERA_TESTNET_CHAIN_ID,
  SAUCERSWAP_V1_ROUTER,
  SAUCE_TOKEN,
  WHBAR_TOKEN,
} from '../preflight/constants.js';
import { evaluateAdvisoryState } from '../preflight/evaluator.js';
import type {
  AdvisoryNotice,
  PrivateOutcome,
  PublicResult,
  RouteIdentity,
} from '../preflight/types.js';

export const USER_ADVISORY_LABEL = 'USER_PROVIDED_UNTRUSTED' as const;
export const USER_UNTRUSTED_SOURCE_ID = 'user-provided-untrusted' as const;
export const POLICY_TRUSTED_SOURCES = [
  'saucerswap-status-feed',
  'hedera-status-feed',
] as const;

export const PINNED_TESTNET_V1_ROUTE: RouteIdentity = {
  environment: 'testnet',
  chainId: HEDERA_TESTNET_CHAIN_ID,
  venue: 'saucerswap',
  version: 'v1',
  operation: 'swap',
  routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
  inputToken: WHBAR_TOKEN.evmAddress,
  outputToken: SAUCE_TOKEN.evmAddress,
  recipient: '0.0.11745810',
};

export interface CheckAdvisoryArgs {
  text?: string;
  title?: string;
  file?: string;
  json: boolean;
}

export interface RunCheckAdvisoryOptions {
  argv?: string[];
  modelTransport?: ModelTransport;
  nowMs?: number;
}

export interface CheckAdvisoryOutput {
  mode: 'READ_ONLY_USER_ADVISORY';
  inputLabel: typeof USER_ADVISORY_LABEL;
  model: string;
  route: {
    environment: 'testnet';
    chainId: number;
    routerAccountId: string;
    routerAddress: string;
    pair: string;
  };
  notice: {
    noticeId: string;
    incidentId: string;
    revision: number;
    publishedAtIso: string;
    sourceId: typeof USER_UNTRUSTED_SOURCE_ID;
    spoofedSourceStripped: boolean;
    title: string;
    body: string;
  };
  modelRecommendation: 'HOLD' | 'EXECUTE';
  modelValid: boolean;
  modelValidationError: string | null;
  supportingCitations: string[];
  policyOutcome: {
    publicResult: PublicResult;
    privateOutcome: PrivateOutcome;
    reasons: string[];
  };
  combinedOutcome: PrivateOutcome;
  signerInvoked: false;
  privateKeyLoaded: false;
  occurrenceDbOpened: false;
}

export function parseCheckAdvisoryArgs(argv: string[]): CheckAdvisoryArgs {
  const args: CheckAdvisoryArgs = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--text' && argv[i + 1] !== undefined) {
      args.text = argv[++i];
    } else if (arg === '--title' && argv[i + 1] !== undefined) {
      args.title = argv[++i];
    } else if (arg === '--file' && argv[i + 1] !== undefined) {
      args.file = argv[++i];
    } else if (arg === '--json') {
      args.json = true;
    }
  }
  return args;
}

function loadUserNoticeFromArgs(
  args: CheckAdvisoryArgs,
  nowIso: string
): {
  notice: AdvisoryNotice;
  spoofedSourceStripped: boolean;
} {
  let rawTitle = args.title?.trim() || 'User-provided advisory notice';
  let rawBody = args.text?.trim() || '';
  let noticeId = 'user-notice-1';
  let incidentId = 'USER-ADVISORY-1';
  let revision = 1;
  let publishedAtIso = nowIso;
  let spoofedSourceStripped = false;

  if (args.file) {
    const fileContent = fs.readFileSync(args.file, 'utf8').trim();
    if (!fileContent) {
      throw new Error(`Advisory file is empty: ${args.file}`);
    }
    if (fileContent.startsWith('{')) {
      const parsed = JSON.parse(fileContent) as Record<string, unknown>;
      // Explicitly strip/ignore any source, sourceId, or trustedSources in user JSON
      if (
        'source' in parsed ||
        'sourceId' in parsed ||
        'trustedSources' in parsed
      ) {
        spoofedSourceStripped = true;
      }
      if (typeof parsed.title === 'string' && parsed.title.trim()) {
        rawTitle = parsed.title.trim();
      }
      if (typeof parsed.body === 'string' && parsed.body.trim()) {
        rawBody = parsed.body.trim();
      } else if (typeof parsed.text === 'string' && parsed.text.trim()) {
        rawBody = parsed.text.trim();
      }
      if (typeof parsed.noticeId === 'string' && parsed.noticeId.trim()) {
        noticeId = parsed.noticeId.trim();
      }
      if (typeof parsed.incidentId === 'string' && parsed.incidentId.trim()) {
        incidentId = parsed.incidentId.trim();
      }
      if (typeof parsed.revision === 'number' && Number.isInteger(parsed.revision)) {
        revision = parsed.revision;
      }
      if (
        typeof parsed.publishedAtIso === 'string' &&
        !Number.isNaN(Date.parse(parsed.publishedAtIso))
      ) {
        publishedAtIso = parsed.publishedAtIso;
      }
    } else {
      rawBody = fileContent;
    }
  }

  if (!rawBody) {
    throw new Error(
      'Provide advisory text via --text "<notice>" or --file <path>'
    );
  }

  return {
    spoofedSourceStripped,
    notice: {
      noticeId,
      incidentId,
      revision,
      publishedAtIso,
      sourceId: USER_UNTRUSTED_SOURCE_ID,
      provenance: 'synthetic',
      title: rawTitle,
      body: rawBody,
    },
  };
}

function combineOutcome(
  policyOutcome: PrivateOutcome,
  modelRecommendation: 'HOLD' | 'EXECUTE'
): PrivateOutcome {
  if (policyOutcome === 'HOLD') return 'HOLD';
  if (policyOutcome === 'REVIEW') return 'REVIEW';
  return modelRecommendation === 'HOLD' ? 'HOLD' : 'ELIGIBLE_UNDER_POLICY';
}

export async function runCheckAdvisory(
  options: RunCheckAdvisoryOptions = {}
): Promise<CheckAdvisoryOutput> {
  const args = parseCheckAdvisoryArgs(options.argv ?? process.argv.slice(2));
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(nowMs + 300_000).toISOString();

  const { notice, spoofedSourceStripped } = loadUserNoticeFromArgs(
    args,
    nowIso
  );

  const modelName = process.env.GROQ_MODEL ?? GROQ_DEFAULT_MODEL;
  const transport =
    options.modelTransport ?? new GroqModelTransport({ model: modelName });

  const policy = evaluateAdvisoryState({
    occurrenceKey: 'read-only-user-advisory-check',
    evaluatedAtIso: nowIso,
    expiresAtIso: expiresIso,
    staleAfterSeconds: 3600,
    route: PINNED_TESTNET_V1_ROUTE,
    trustedSources: POLICY_TRUSTED_SOURCES,
    notices: [notice],
  });

  const modelRes = await evaluateWithModelAdapter(
    {
      route: PINNED_TESTNET_V1_ROUTE,
      notices: [notice],
    },
    transport,
    { timeoutMs: 45_000 }
  );

  const combinedOutcome = combineOutcome(
    policy.privateOutcome,
    modelRes.recommendation
  );

  return {
    mode: 'READ_ONLY_USER_ADVISORY',
    inputLabel: USER_ADVISORY_LABEL,
    model: modelName,
    route: {
      environment: 'testnet',
      chainId: HEDERA_TESTNET_CHAIN_ID,
      routerAccountId: SAUCERSWAP_V1_ROUTER.accountId,
      routerAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
      pair: `${WHBAR_TOKEN.symbol} (${WHBAR_TOKEN.accountId}) -> ${SAUCE_TOKEN.symbol} (${SAUCE_TOKEN.accountId})`,
    },
    notice: {
      noticeId: notice.noticeId,
      incidentId: notice.incidentId,
      revision: notice.revision,
      publishedAtIso: notice.publishedAtIso,
      sourceId: USER_UNTRUSTED_SOURCE_ID,
      spoofedSourceStripped,
      title: notice.title,
      body: notice.body,
    },
    modelRecommendation: modelRes.recommendation,
    modelValid: modelRes.valid,
    modelValidationError: modelRes.validationError,
    supportingCitations: modelRes.parsed?.supportingText ?? [],
    policyOutcome: {
      publicResult: policy.publicResult,
      privateOutcome: policy.privateOutcome,
      reasons: policy.reasonCodes,
    },
    combinedOutcome,
    signerInvoked: false,
    privateKeyLoaded: false,
    occurrenceDbOpened: false,
  };
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runCheckAdvisory()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
