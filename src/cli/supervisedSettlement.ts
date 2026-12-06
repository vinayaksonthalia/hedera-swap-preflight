import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  proposedLiveHold, runSupervisedLive, settlementApproval, type LiveAction, type LiveCliDependencies,
} from './supervisedLive.js';
import { checkSupervisedKeys } from '../testnet/supervisedLiveAdapters.js';
import {
  createHederaTestnetClient,
  fetchMirrorAccountStatus,
  fetchVerifiedQuote,
  simulateSwapReadOnly,
} from '../adapters/hedera.js';
import {
  HEDERA_TESTNET_CHAIN_ID,
  HEDERA_TESTNET_MIRROR_URL,
  SAUCE_TOKEN,
  SAUCERSWAP_V1_ROUTER,
} from '../preflight/constants.js';
import {
  calculateMinOut,
  convertHbarAmount,
  formatUnits,
} from '../preflight/units.js';
import {
  auditEventKey,
  buildHoldAuditPayload,
  buildSettledAuditPayload,
  loadWorkbenchPurchaseForSettlement,
  parseConsensusTimestampNs,
  sha256Hex,
  SUPERVISED_DEFAULT_INTENT_ID,
  SUPERVISED_EXPECTED_WRITE_COUNT,
  SUPERVISED_HCS_FEE_CEILING_HBAR,
  SUPERVISED_HCS_PER_TX_CAP_HBAR,
  SUPERVISED_PAYER_ACCOUNT_ID,
  SUPERVISED_SWAP_FEE_CEILING_HBAR,
  SUPERVISED_SWAP_PRINCIPAL_HBAR,
  SUPERVISED_TOPIC_ID,
  SUPERVISED_TOTAL_FEE_CEILING_HBAR,
  SUPERVISED_TOTAL_MAX_DEBIT_HBAR,
  SupervisedSettlementOrchestrator,
  type SupervisedHcsSubmitter,
  type SupervisedSwapSigner,
  type SupervisedSwapSubmitter,
  type WorkbenchPurchaseSettlementSnapshot,
} from '../testnet/supervisedSettlement.js';

export interface SupervisedSettlementPreview {
  mode: 'MOCK_PREVIEW';
  liveNetworkWrites: 0;
  signingCalls: 0;
  broadcastCalls: 0;
  intentId: string;
  pinnedTopicId: string;
  payerAccountId: string;
  recipientAccountId: string;
  route: string;
  purchaseContext: {
    source: 'WORKBENCH_SQLITE' | 'STATIC_PREVIEW_DEFAULT';
    dbPath: string | null;
    createdAtMs: number | null;
    expiresAtIso: string | null;
    stateVersion: number | null;
    state: string | null;
    advisoryCleared: boolean | null;
    incidentRevisions: Record<string, number>;
    clearedIncidentIds: string[];
    activeIncidentIds: string[];
    evidenceDigest: string;
  };
  expectedWriteCount: number;
  writeBreakdown: readonly string[];
  feeCeiling: {
    swapHbar: string;
    hcsTwoMessagesHbar: string;
    totalTestnetHbar: string;
    principalHbar: string;
    maximumDebitHbar: string;
    hcsPerTransactionHbar: string;
  };
  proposedPayloads: {
    hold: {
      payload: Record<string, unknown>;
      payloadSha256: string;
      byteLength: number;
    };
    settled: {
      payload: Record<string, unknown>;
      payloadSha256: string;
      byteLength: number;
    };
  };
  abortConditions: readonly string[];
}

export function buildSupervisedSettlementPreview(options?: {
  dbPath?: string;
  intentId?: string;
}): SupervisedSettlementPreview {
  const intentId = options?.intentId ?? SUPERVISED_DEFAULT_INTENT_ID;
  let snapshot: WorkbenchPurchaseSettlementSnapshot | null = null;
  if (options?.dbPath && fs.existsSync(options.dbPath)) {
    snapshot = loadWorkbenchPurchaseForSettlement(options.dbPath, intentId);
  }

  const incidentRevisions = snapshot
    ? snapshot.revisions
    : { 'DEMO-INC-V1-001': 3, 'DEMO-INC-V1-002': 1 };
  const clearedIncidentIds = snapshot
    ? snapshot.clearedIncidentIds
    : ['DEMO-INC-V1-001'];
  const activeIncidentIds = snapshot
    ? snapshot.activeIncidentIds
    : ['DEMO-INC-V1-002'];
  const evidenceDigest = snapshot
    ? snapshot.evidenceDigest
    : sha256Hex(`${intentId}:DEMO-INC-V1-001=3,DEMO-INC-V1-002=1`);

  const holdPayload = buildHoldAuditPayload({
    intentId,
    revisions: incidentRevisions,
    clearedIncidentIds,
    activeIncidentIds,
    evidenceDigest,
    provenance: 'DEMO_ADAPTED_REPLAY',
  });
  const holdJson = JSON.stringify(holdPayload);

  const settledPayload = buildSettledAuditPayload({
    intentId,
    txHash: '<pending-swap-tx-hash>',
    creditedSauceUnits: '<verified-mirror-delta>=minOutUnits',
    swapConsensusTimestamp: '<verified-swap-consensus-ts>',
    evidenceDigest,
    holdSequenceNumber: null,
    provenance: 'OPERATOR_REVIEWED_ADAPTED_REPLAY',
  });
  const settledJson = JSON.stringify(settledPayload);

  return {
    mode: 'MOCK_PREVIEW',
    liveNetworkWrites: 0,
    signingCalls: 0,
    broadcastCalls: 0,
    intentId,
    pinnedTopicId: SUPERVISED_TOPIC_ID,
    payerAccountId: SUPERVISED_PAYER_ACCOUNT_ID,
    recipientAccountId: SUPERVISED_PAYER_ACCOUNT_ID,
    route: 'Hedera Testnet (296) · SaucerSwap V1 Router 0.0.19264 · 0.1 HBAR -> SAUCE',
    purchaseContext: {
      source: snapshot ? 'WORKBENCH_SQLITE' : 'STATIC_PREVIEW_DEFAULT',
      dbPath: options?.dbPath ?? null,
      createdAtMs: snapshot?.createdAtMs ?? null,
      expiresAtIso: snapshot ? new Date(snapshot.expiryMs).toISOString() : null,
      stateVersion: snapshot?.stateVersion ?? null,
      state: snapshot?.state ?? null,
      advisoryCleared: snapshot?.advisoryCleared ?? null,
      incidentRevisions,
      clearedIncidentIds,
      activeIncidentIds,
      evidenceDigest,
    },
    expectedWriteCount: SUPERVISED_EXPECTED_WRITE_COUNT,
    writeBreakdown: [
      `1. HCS HOLD audit message on topic ${SUPERVISED_TOPIC_ID} (cleared: ${clearedIncidentIds.join(', ') || 'none'}; active: ${activeIncidentIds.join(', ') || 'none'})`,
      `2. 0.1 HBAR -> SAUCE swap on SaucerSwap V1 Router 0.0.19264 (recipient ${SUPERVISED_PAYER_ACCOUNT_ID})`,
      `3. HCS SETTLED audit message on topic ${SUPERVISED_TOPIC_ID} (linked to HOLD sequenceNumber & swap txHash)`,
    ],
    feeCeiling: {
      swapHbar: SUPERVISED_SWAP_FEE_CEILING_HBAR,
      hcsTwoMessagesHbar: SUPERVISED_HCS_FEE_CEILING_HBAR,
      totalTestnetHbar: SUPERVISED_TOTAL_FEE_CEILING_HBAR,
      principalHbar: SUPERVISED_SWAP_PRINCIPAL_HBAR,
      maximumDebitHbar: SUPERVISED_TOTAL_MAX_DEBIT_HBAR,
      hcsPerTransactionHbar: SUPERVISED_HCS_PER_TX_CAP_HBAR,
    },
    proposedPayloads: {
      hold: {
        payload: holdPayload,
        payloadSha256: sha256Hex(holdJson),
        byteLength: Buffer.byteLength(holdJson, 'utf8'),
      },
      settled: {
        payload: settledPayload,
        payloadSha256: sha256Hex(settledJson),
        byteLength: Buffer.byteLength(settledJson, 'utf8'),
      },
    },
    abortConditions: [
      'HOLD audit is missing, unconfirmed, or stuck in RECONCILIATION_REQUIRED on Mirror Node',
      'Single-use approval is missing, already consumed, expired, or superseded (APPROVAL_SUPERSEDED)',
      'Newer active hold (e.g. DEMO-INC-V1-003) detected immediately before broadcast (WITHHELD_NEWER_HOLD, 0 broadcast calls)',
      'Route invalid, quote stale/expired, simulation failed, or buffered signed gas exposure > 2.5 HBAR',
      'Uncertain swap broadcast (BROADCAST_ATTEMPTED) reconciles original txHash only — never sends a replacement',
      'Swap recipient != 0.0.11745810 or creditedSauceUnits < minOutUnits blocks SETTLED audit',
      'Operator confirmation, exact purchase generation, snapshot approval, or 2.7 HBAR budget approval missing',
      'Payer key or topic submit key unavailable, unsupported or mismatched, or immutable topic fee policy unverified',
      'HCS audit attempt unresolved: reconcile its original transaction ID and payload hash',
      'Consensus timestamp ordering holdTs < swapTs < settledTs violated blocks SETTLED audit',
    ],
  };
}

function makeMockCliHcsSubmitter(baseSec: number): SupervisedHcsSubmitter {
  return {
    prepareTxId: ({ phase, payloadSha256 }) =>
      `${SUPERVISED_PAYER_ACCOUNT_ID}@${baseSec}.${phase === 'HOLD' ? '100000001' : '300000001'}-${payloadSha256.slice(0, 6)}`,
    submit: async ({ txId }) => {
      const isHold = txId.includes('.100000001');
      return {
        status: 'CONFIRMED',
        sequenceNumber: isHold ? 101 : 102,
        consensusTimestamp: isHold ? `${baseSec}.000000000` : `${baseSec + 2}.000000000`,
      };
    },
    reconcile: async () => ({ found: false, reason: 'MOCK_CLI_NO_MIRROR_POLL' }),
  };
}

export async function runMockHoldCli(options: {
  dbPath: string;
  intentId: string;
}): Promise<{ ok: boolean; output: Record<string, unknown> }> {
  if (!fs.existsSync(options.dbPath)) {
    return {
      ok: false,
      output: {
        mode: 'MOCK_SETTLEMENT',
        action: 'MOCK_HOLD',
        liveNetworkWrites: 0,
        error: `SQLite DB not found: ${options.dbPath}`,
      },
    };
  }
  const snapshot = loadWorkbenchPurchaseForSettlement(options.dbPath, options.intentId);
  if (!snapshot) {
    return {
      ok: false,
      output: {
        mode: 'MOCK_SETTLEMENT',
        action: 'MOCK_HOLD',
        liveNetworkWrites: 0,
        error: `Purchase not found: ${options.intentId}`,
      },
    };
  }

  const orch = new SupervisedSettlementOrchestrator(options.dbPath);
  try {
    const baseSec = Math.floor(Date.now() / 1000);
    const holdResult = await orch.prepareHoldAudit(snapshot.intentId, {
      revisions: snapshot.revisions,
      clearedIncidentIds: snapshot.clearedIncidentIds,
      activeIncidentIds: snapshot.activeIncidentIds,
      evidenceDigest: snapshot.evidenceDigest,
      purchaseCreatedAtMs: snapshot.createdAtMs,
      hcsSubmitter: makeMockCliHcsSubmitter(baseSec),
    });
    return {
      ok: holdResult.status === 'CONFIRMED',
      output: {
        mode: 'MOCK_SETTLEMENT',
        action: 'MOCK_HOLD',
        liveNetworkWrites: 0,
        dbPath: options.dbPath,
        intentId: snapshot.intentId,
        purchaseCreatedAtMs: snapshot.createdAtMs,
        holdResult,
      },
    };
  } finally {
    orch.close();
  }
}

export async function runMockSettleCli(options: {
  dbPath: string;
  intentId: string;
}): Promise<{ ok: boolean; output: Record<string, unknown> }> {
  if (!fs.existsSync(options.dbPath)) {
    return {
      ok: false,
      output: {
        mode: 'MOCK_SETTLEMENT',
        action: 'MOCK_SETTLE',
        liveNetworkWrites: 0,
        error: `SQLite DB not found: ${options.dbPath}`,
      },
    };
  }
  const snapshot = loadWorkbenchPurchaseForSettlement(options.dbPath, options.intentId);
  if (!snapshot) {
    return {
      ok: false,
      output: {
        mode: 'MOCK_SETTLEMENT',
        action: 'MOCK_SETTLE',
        liveNetworkWrites: 0,
        error: `Purchase not found: ${options.intentId}`,
      },
    };
  }
  if (!snapshot.advisoryCleared || snapshot.activeIncidentIds.length > 0) {
    return {
      ok: false,
      output: {
        mode: 'MOCK_SETTLEMENT',
        action: 'MOCK_SETTLE',
        liveNetworkWrites: 0,
        error: 'READY_FOR_REVIEW_REQUIRED: clear all active incidents before --mock-settle',
        state: snapshot.state,
        activeIncidentIds: snapshot.activeIncidentIds,
      },
    };
  }

  const orch = new SupervisedSettlementOrchestrator(options.dbPath);
  try {
    const holdEvent = orch.getAuditEvent(
      auditEventKey(snapshot.intentId, 'HOLD', snapshot.createdAtMs)
    );
    const holdNs = parseConsensusTimestampNs(holdEvent?.consensusTimestamp);
    const holdSec = holdNs !== null ? Number(holdNs / 1_000_000_000n) : 0;
    const nowMs = Date.now();
    const baseSec = Math.max(Math.floor(nowMs / 1000), holdSec + 1);

    const minOutUnits = '5462335';
    const approvalId = `mock-appr-${snapshot.createdAtMs}-v${snapshot.stateVersion}`;
    orch.grantSingleUseApproval({
      approvalId,
      intentId: snapshot.intentId,
      revisions: snapshot.revisions,
      quoteExpiryMs: snapshot.expiryMs,
      minOutUnits,
      purchaseCreatedAtMs: snapshot.createdAtMs,
      stateVersion: snapshot.stateVersion,
      evidenceDigest: snapshot.evidenceDigest,
    });

    const mockTxHash = `0xmock${sha256Hex(`${snapshot.intentId}:${snapshot.createdAtMs}`).slice(0, 60)}`;
    const mockSigner: SupervisedSwapSigner = {
      sign: async () => ({ txHash: mockTxHash, nonce: '1' }),
    };
    const mockSwapSubmitter: SupervisedSwapSubmitter = {
      broadcast: async () => ({
        status: 'CONFIRMED',
        recipient: SUPERVISED_PAYER_ACCOUNT_ID,
        creditedSauceUnits: '5517511',
        consensusTimestamp: `${baseSec + 1}.000000000`,
      }),
      reconcile: async () => ({
        status: 'CONFIRMED',
        recipient: SUPERVISED_PAYER_ACCOUNT_ID,
        creditedSauceUnits: '5517511',
        consensusTimestamp: `${baseSec + 1}.000000000`,
      }),
    };

    const swapResult = await orch.executeSupervisedSwap({
      approvalId,
      intentId: snapshot.intentId,
      revisions: snapshot.revisions,
      clearedIncidentIds: snapshot.clearedIncidentIds,
      activeIncidentIds: snapshot.activeIncidentIds,
      routeValid: true,
      quoteQuotedAtMs: snapshot.quoteQuotedAtMs ?? nowMs,
      quoteMaxAgeMs: snapshot.maxQuoteAgeMs ?? 300_000,
      quoteExpiryMs: snapshot.expiryMs,
      minOutUnits,
      estimatedFeeHbar: (snapshot.estimatedFeeHbar ?? '0.276911210000000000')
        .replace(/\s*HBAR$/i, '')
        .trim(),
      nowMs,
      purchaseCreatedAtMs: snapshot.createdAtMs,
      stateVersion: snapshot.stateVersion,
      evidenceDigest: snapshot.evidenceDigest,
      signer: mockSigner,
      submitter: mockSwapSubmitter,
    });

    if (swapResult.status !== 'CONFIRMED') {
      return {
        ok: false,
        output: {
          mode: 'MOCK_SETTLEMENT',
          action: 'MOCK_SETTLE',
          liveNetworkWrites: 0,
          dbPath: options.dbPath,
          intentId: snapshot.intentId,
          purchaseCreatedAtMs: snapshot.createdAtMs,
          swapResult,
        },
      };
    }

    const settledResult = await orch.prepareAndPublishSettled({
      intentId: snapshot.intentId,
      evidenceDigest: holdEvent?.evidenceDigest ?? snapshot.evidenceDigest,
      minOutUnits,
      purchaseCreatedAtMs: snapshot.createdAtMs,
      hcsSubmitter: makeMockCliHcsSubmitter(baseSec),
    });

    return {
      ok: settledResult.status === 'CONFIRMED',
      output: {
        mode: 'MOCK_SETTLEMENT',
        action: 'MOCK_SETTLE',
        liveNetworkWrites: 0,
        dbPath: options.dbPath,
        intentId: snapshot.intentId,
        purchaseCreatedAtMs: snapshot.createdAtMs,
        swapResult,
        settledResult,
      },
    };
  } finally {
    orch.close();
  }
}

export async function runLivePreviewCli(options: {
  dbPath?: string;
  intentId: string;
}): Promise<{ ok: boolean; output: Record<string, unknown> }> {
  const basePreview = buildSupervisedSettlementPreview({
    dbPath: options.dbPath,
    intentId: options.intentId,
  });

  const snapshot = options.dbPath && fs.existsSync(options.dbPath)
    ? loadWorkbenchPurchaseForSettlement(options.dbPath, options.intentId) : null;
  const client = createHederaTestnetClient();
  const hbarAmount = convertHbarAmount(SUPERVISED_SWAP_PRINCIPAL_HBAR);
  const [accountStatus, topicResp, quote, keys] = await Promise.all([
    fetchMirrorAccountStatus(SUPERVISED_PAYER_ACCOUNT_ID),
    fetch(`${HEDERA_TESTNET_MIRROR_URL}/topics/${SUPERVISED_TOPIC_ID}`),
    fetchVerifiedQuote(client, hbarAmount.tinybarsQuoteUnits),
    checkSupervisedKeys(),
  ]);

  const topicJson = topicResp.ok
    ? ((await topicResp.json()) as {
        topic_id?: string;
        submit_key?: { _type?: string; key?: string } | null;
        deleted?: boolean;
      })
    : null;

  const minOutUnits = calculateMinOut(quote.expectedSauceOut, 100);
  const nowMs = Date.now();
  const clearanceDeadline = snapshot?.clearanceExpiryMs === null || !snapshot
    ? 0 : Math.min(snapshot.expiryMs, snapshot.clearanceExpiryMs);
  const currentClearance = snapshot?.routeValid && snapshot.state === 'CREATED' &&
    snapshot.advisoryCleared && snapshot.activeIncidentIds.length === 0 && clearanceDeadline >= nowMs + 1000;
  const deadlineSeconds = Math.floor((currentClearance ? clearanceDeadline : nowMs + 600_000) / 1000);
  const expiryIso = new Date(deadlineSeconds * 1000).toISOString();

  const simulation = await simulateSwapReadOnly(client, {
    account: accountStatus.evmAddress,
    recipient: accountStatus.evmAddress,
    weibarsTxValue: hbarAmount.weibarsTxValue,
    minOut: minOutUnits,
    deadlineUnix: BigInt(deadlineSeconds),
  });

  const ok = Boolean(
    topicResp.ok &&
      topicJson?.deleted !== true &&
      accountStatus.sauceAssociated &&
      simulation.succeeded
  );

  const currentHold = snapshot?.routeValid && snapshot.state === 'HELD' && snapshot.expiryMs > nowMs &&
    snapshot.clearedIncidentIds.includes('DEMO-INC-V1-001') && snapshot.activeIncidentIds.includes('DEMO-INC-V1-002');
  const hold = currentHold && snapshot ? proposedLiveHold(snapshot) : null;
  const holdJson = hold ? JSON.stringify(hold) : null;
  const maxGasWei = simulation.estimatedGas && simulation.gasPriceWei
    ? ((BigInt(simulation.estimatedGas) * 120n + 99n) / 100n) * BigInt(simulation.gasPriceWei)
    : null;

  return {
    ok,
    output: {
      mode: 'LIVE_READONLY_PREVIEW',
      liveNetworkWrites: 0,
      signingCalls: 0,
      broadcastCalls: 0,
      intentId: basePreview.intentId,
      configuredKeyChecks: keys,
      pinnedChecks: {
        chainId: HEDERA_TESTNET_CHAIN_ID,
        routerAccountId: SAUCERSWAP_V1_ROUTER.accountId,
        routerEvmAddress: SAUCERSWAP_V1_ROUTER.evmAddress,
        topicId: SUPERVISED_TOPIC_ID,
        topicReachable: topicResp.ok,
        topicDeleted: topicJson?.deleted ?? null,
        topicHasSubmitKey: Boolean(topicJson?.submit_key),
        payerAccountId: accountStatus.accountId,
        recipientAccountId: accountStatus.accountId,
        recipientEvmAddress: accountStatus.evmAddress,
        availableHbar: `${formatUnits(BigInt(accountStatus.hbarBalanceTinybars ?? '0'), 8)} HBAR`,
        sauceAssociated: accountStatus.sauceAssociated,
      },
      quote: {
        inputHbar: SUPERVISED_SWAP_PRINCIPAL_HBAR,
        expectedSauceOut: `${formatUnits(quote.expectedSauceOut, SAUCE_TOKEN.decimals)} SAUCE`,
        expectedOutUnits: quote.expectedSauceOut.toString(),
        minOut: `${formatUnits(minOutUnits, SAUCE_TOKEN.decimals)} SAUCE (${minOutUnits.toString()} units)`,
        minOutUnits: minOutUnits.toString(),
        slippageBps: 100,
        expiryIso,
      },
      simulation: {
        attempted: simulation.attempted,
        supported: simulation.supported,
        succeeded: simulation.succeeded,
        estimatedGas: simulation.estimatedGas,
        estimatedFeeHbar: simulation.estimatedFeeHbar,
        bufferedGasExposureHbar: maxGasWei === null ? null : formatUnits(maxGasWei, 18),
        reason: simulation.reason,
      },
      proposedLimits: {
        hcsPerTransactionHbar: SUPERVISED_HCS_PER_TX_CAP_HBAR,
        swapPrincipalHbar: SUPERVISED_SWAP_PRINCIPAL_HBAR,
        swapFeeCeilingHbar: SUPERVISED_SWAP_FEE_CEILING_HBAR,
        hcsTwoMessagesFeeCeilingHbar: SUPERVISED_HCS_FEE_CEILING_HBAR,
        totalFeeCeilingHbar: SUPERVISED_TOTAL_FEE_CEILING_HBAR,
        totalMaxDebitHbar: SUPERVISED_TOTAL_MAX_DEBIT_HBAR,
      },
      purchaseContext: basePreview.purchaseContext,
      expectedWriteCount: basePreview.expectedWriteCount,
      writeBreakdown: basePreview.writeBreakdown,
      proposedPayloads: {
        hold: holdJson ? { payload: hold, payloadSha256: sha256Hex(holdJson), byteLength: Buffer.byteLength(holdJson) } : null,
        settled: {
          ...basePreview.proposedPayloads.settled.payload,
          evidenceDigest: '<original HOLD evidence digest>',
          holdSequenceNumber: '<Mirror-confirmed HOLD sequence>',
          purchaseCreatedAtMs: snapshot?.createdAtMs ?? '<generation>',
          holdPayloadSha256: '<original HOLD payload hash>',
          clearanceEvidenceDigest: snapshot?.advisoryCleared ? snapshot.evidenceDigest : '<later clearance digest>',
          clearanceStateVersion: snapshot?.advisoryCleared ? snapshot.stateVersion : '<later clearance revision>',
          minOutUnits: minOutUnits.toString(),
        },
      },
      approvals: snapshot ? {
        generation: snapshot.createdAtMs,
        hold: holdJson ? sha256Hex(holdJson) : null,
        settle: currentClearance && minOutUnits > 0n && simulation.succeeded
          ? settlementApproval(snapshot, minOutUnits.toString()) : null,
      } : null,
      abortConditions: basePreview.abortConditions,
      unverifiedReadOnly: [
        'Actual fees, nonce consumption, inclusion and transaction-specific SAUCE credit need a live receipt.',
        'The signed EVM and HCS fee caps bound transaction parameters. Relay or network charges outside those parameters have no separate client-side cap.',
        'The budget ledger covers this generation in this checkout. It cannot cap activity through other tools or a replaced ledger.',
      ],
    },
  };
}

type CliAction = 'preview' | 'live-preview' | 'mock-hold' | 'mock-settle' | 'check-keys' | LiveAction;
const ACTION_FLAGS = {
  '--preview': 'preview', '--live-preview': 'live-preview', '--mock-hold': 'mock-hold',
  '--mock-settle': 'mock-settle', '--check-keys': 'check-keys', '--publish-hold': 'publish-hold',
  '--settle': 'settle', '--recover-audit': 'recover-audit',
} as const satisfies Record<string, CliAction>;
const VALUE_FLAGS = ['--db', '--intent-id', '--confirm', '--max-debit', '--approval', '--min-out', '--generation'];

export async function runSupervisedSettlementCli(args: string[], deps: LiveCliDependencies = {}) {
  const values = new Map<string, string>();
  let action: CliAction | undefined;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--help' || flag === '-h') {
      return { ok: true, output: {
        usage: 'npm run supervised-settlement -- [--preview | --live-preview | --check-keys | --mock-hold | --mock-settle | --publish-hold | --settle | --recover-audit] [--db <path>] [--intent-id <id>]',
        liveOptions: 'Require --confirm <action-without-dashes> --max-debit 2.7 --generation <created-at-ms>. HOLD and settle require --approval <preview-hash>. Settle also requires --min-out <base-units>.',
      } };
    }
    if (Object.hasOwn(ACTION_FLAGS, flag)) {
      if (action) return { ok: false, output: { error: 'Choose a single action.' } };
      action = ACTION_FLAGS[flag as keyof typeof ACTION_FLAGS];
    } else if (VALUE_FLAGS.includes(flag) && args[index + 1] && !args[index + 1].startsWith('--') && !values.has(flag)) {
      values.set(flag, args[++index]);
    } else {
      return { ok: false, output: { error: 'Unknown, repeated or incomplete flag.' } };
    }
  }

  const dbPath = values.get('--db') ?? '.workbench-intent.sqlite';
  const intentId = values.get('--intent-id') ?? SUPERVISED_DEFAULT_INTENT_ID;
  switch (action) {
    case 'check-keys': {
      const keys = await (deps.adapters?.checkKeys ?? checkSupervisedKeys)();
      return {
        ok: keys.payerKey === 'MATCH' && keys.payerEvmAddress === 'MATCH' && keys.hcsSubmitKey === 'MATCH',
        output: { mode: 'READ_ONLY_KEY_CHECK', signingCalls: 0, liveNetworkWrites: 0, ...keys },
      };
    }
    case 'live-preview': return runLivePreviewCli({ dbPath, intentId });
    case 'mock-hold': return runMockHoldCli({ dbPath, intentId });
    case 'mock-settle': return runMockSettleCli({ dbPath, intentId });
    case 'publish-hold':
    case 'settle':
    case 'recover-audit':
      return runSupervisedLive({
        action, dbPath, intentId, confirm: values.get('--confirm'), maxDebit: values.get('--max-debit'),
        approval: values.get('--approval'), minOut: values.get('--min-out'), generation: values.get('--generation'),
      }, deps);
    default: return { ok: true, output: buildSupervisedSettlementPreview({ dbPath: values.get('--db'), intentId }) };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runSupervisedSettlementCli(process.argv.slice(2)).then(({ ok, output }) => {
    console.log(JSON.stringify(output, null, 2));
    if (!ok) process.exitCode = 1;
  }).catch(() => {
    console.error('Supervised settlement command failed. Check the local ledger before retrying.');
    process.exitCode = 1;
  });
}
