import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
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
      'Route invalid, quote stale/expired, simulation failed, or estimated swap fee > 2.5 HBAR',
      'Uncertain swap broadcast (BROADCAST_ATTEMPTED) reconciles original txHash only — never sends a replacement',
      'Swap recipient != 0.0.11745810 or creditedSauceUnits < minOutUnits blocks SETTLED audit',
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

  const client = createHederaTestnetClient();
  const hbarAmount = convertHbarAmount(SUPERVISED_SWAP_PRINCIPAL_HBAR);
  const [accountStatus, topicResp, quote] = await Promise.all([
    fetchMirrorAccountStatus(SUPERVISED_PAYER_ACCOUNT_ID),
    fetch(`${HEDERA_TESTNET_MIRROR_URL}/topics/${SUPERVISED_TOPIC_ID}`),
    fetchVerifiedQuote(client, hbarAmount.tinybarsQuoteUnits),
  ]);

  const topicJson = topicResp.ok
    ? ((await topicResp.json()) as {
        topic_id?: string;
        submit_key?: { _type?: string; key?: string } | null;
        deleted?: boolean;
      })
    : null;

  const minOutUnits = calculateMinOut(quote.expectedSauceOut, 100);
  const deadlineSeconds = Math.floor(Date.now() / 1000) + 600;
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

  return {
    ok,
    output: {
      mode: 'LIVE_READONLY_PREVIEW',
      liveNetworkWrites: 0,
      signingCalls: 0,
      broadcastCalls: 0,
      intentId: basePreview.intentId,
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
        reason: simulation.reason,
      },
      enforcedLimits: {
        swapPrincipalHbar: SUPERVISED_SWAP_PRINCIPAL_HBAR,
        swapFeeCeilingHbar: SUPERVISED_SWAP_FEE_CEILING_HBAR,
        hcsTwoMessagesFeeCeilingHbar: SUPERVISED_HCS_FEE_CEILING_HBAR,
        totalFeeCeilingHbar: SUPERVISED_TOTAL_FEE_CEILING_HBAR,
        totalMaxDebitHbar: SUPERVISED_TOTAL_MAX_DEBIT_HBAR,
      },
      purchaseContext: basePreview.purchaseContext,
      expectedWriteCount: basePreview.expectedWriteCount,
      writeBreakdown: basePreview.writeBreakdown,
      proposedPayloads: basePreview.proposedPayloads,
      abortConditions: basePreview.abortConditions,
      unverifiedReadOnly: [
        'Exact charged HCS submission fee and EVM swap gas cost require live execution/receipt (only fee caps are enforced read-only).',
        'Whether HEDERA_TESTNET_PRIVATE_KEY matches topic 0.0.11752691 submit_key requires signing/submission.',
        'Actual nonce consumption, consensus inclusion, and post-swap SAUCE balance delta require live signing & broadcast.',
      ],
      liveCommandsForLaterReview: [
        `npm run supervised-settlement -- --live-preview --db ${options.dbPath ?? '.workbench-intent.sqlite'} --intent-id ${options.intentId}`,
      ],
    },
  };
}

function parseCliArgs(args: string[]): {
  help: boolean;
  action: 'preview' | 'live-preview' | 'mock-hold' | 'mock-settle';
  dbPath?: string;
  intentId?: string;
  error?: string;
} {
  let help = false;
  let action: 'preview' | 'live-preview' | 'mock-hold' | 'mock-settle' = 'preview';
  let dbPath: string | undefined;
  let intentId: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--preview') {
      action = 'preview';
    } else if (arg === '--live-preview') {
      action = 'live-preview';
    } else if (arg === '--mock-hold') {
      action = 'mock-hold';
    } else if (arg === '--mock-settle') {
      action = 'mock-settle';
    } else if (arg === '--db') {
      const val = args[i + 1];
      if (!val || val.startsWith('--')) {
        return { help, action, error: 'Missing value for --db' };
      }
      dbPath = val;
      i += 1;
    } else if (arg === '--intent-id') {
      const val = args[i + 1];
      if (!val || val.startsWith('--')) {
        return { help, action, error: 'Missing value for --intent-id' };
      }
      intentId = val;
      i += 1;
    } else {
      return {
        help,
        action,
        error: `Unsupported flag(s): ${arg}. This CLI supports --preview, --live-preview, --mock-hold, --mock-settle, --db <path>, --intent-id <id>.`,
      };
    }
  }

  return { help, action, dbPath, intentId };
}

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(
      'Usage: npm run supervised-settlement -- [--preview | --live-preview | --mock-hold | --mock-settle] [--db <path>] [--intent-id <id>]\n' +
        'Supervised HOLD -> swap -> SETTLED CLI (0 live network writes).'
    );
    return;
  }

  if (parsed.error) {
    console.error(parsed.error);
    process.exitCode = 1;
    return;
  }

  const dbPath = parsed.dbPath ?? '.workbench-intent.sqlite';
  const intentId = parsed.intentId ?? SUPERVISED_DEFAULT_INTENT_ID;

  if (parsed.action === 'live-preview') {
    const res = await runLivePreviewCli({ dbPath: parsed.dbPath, intentId });
    console.log(JSON.stringify(res.output, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (parsed.action === 'mock-hold') {
    const res = await runMockHoldCli({ dbPath, intentId });
    console.log(JSON.stringify(res.output, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (parsed.action === 'mock-settle') {
    const res = await runMockSettleCli({ dbPath, intentId });
    console.log(JSON.stringify(res.output, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  const preview = buildSupervisedSettlementPreview({
    dbPath: parsed.dbPath,
    intentId,
  });
  console.log(JSON.stringify(preview, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
