import { fileURLToPath } from 'node:url';
import {
  buildHoldAuditPayload,
  buildSettledAuditPayload,
  sha256Hex,
  SUPERVISED_DEFAULT_INTENT_ID,
  SUPERVISED_EXPECTED_WRITE_COUNT,
  SUPERVISED_HCS_FEE_CEILING_HBAR,
  SUPERVISED_PAYER_ACCOUNT_ID,
  SUPERVISED_SWAP_FEE_CEILING_HBAR,
  SUPERVISED_TOPIC_ID,
  SUPERVISED_TOTAL_FEE_CEILING_HBAR,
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

export function buildSupervisedSettlementPreview(): SupervisedSettlementPreview {
  const evidenceDigest = sha256Hex(
    `${SUPERVISED_DEFAULT_INTENT_ID}:DEMO-INC-V1-001=3,DEMO-INC-V1-002=1`
  );

  const holdPayload = buildHoldAuditPayload({
    intentId: SUPERVISED_DEFAULT_INTENT_ID,
    revisions: {
      'DEMO-INC-V1-001': 3,
      'DEMO-INC-V1-002': 1,
    },
    clearedIncidentIds: ['DEMO-INC-V1-001'],
    activeIncidentIds: ['DEMO-INC-V1-002'],
    evidenceDigest,
  });
  const holdJson = JSON.stringify(holdPayload);

  const settledPayload = buildSettledAuditPayload({
    intentId: SUPERVISED_DEFAULT_INTENT_ID,
    txHash: '<pending-swap-tx-hash>',
    creditedSauceUnits: '<verified-mirror-delta>=minOutUnits',
    swapConsensusTimestamp: '<verified-swap-consensus-ts>',
    evidenceDigest,
    holdSequenceNumber: null,
  });
  const settledJson = JSON.stringify(settledPayload);

  return {
    mode: 'MOCK_PREVIEW',
    liveNetworkWrites: 0,
    signingCalls: 0,
    broadcastCalls: 0,
    intentId: SUPERVISED_DEFAULT_INTENT_ID,
    pinnedTopicId: SUPERVISED_TOPIC_ID,
    payerAccountId: SUPERVISED_PAYER_ACCOUNT_ID,
    recipientAccountId: SUPERVISED_PAYER_ACCOUNT_ID,
    route: 'Hedera Testnet (296) · SaucerSwap V1 Router 0.0.19264 · 0.1 HBAR -> SAUCE',
    expectedWriteCount: SUPERVISED_EXPECTED_WRITE_COUNT,
    writeBreakdown: [
      '1. HCS HOLD audit message on topic 0.0.11752691 (DEMO-INC-V1-001 cleared, DEMO-INC-V1-002 active)',
      '2. 0.1 HBAR -> SAUCE swap on SaucerSwap V1 Router 0.0.19264 (recipient 0.0.11745810)',
      '3. HCS SETTLED audit message on topic 0.0.11752691 (linked to HOLD sequenceNumber & swap txHash)',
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

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      'Usage: npm run supervised-settlement -- [--preview]\n' +
        'Mock-only read-only preview of the supervised HOLD -> swap -> SETTLED plan (0 live writes).'
    );
    return;
  }

  const unsupported = args.filter((a) => a !== '--preview');
  if (unsupported.length > 0) {
    console.error(
      `Unsupported flag(s): ${unsupported.join(', ')}. This CLI is mock-only and only supports --preview.`
    );
    process.exitCode = 1;
    return;
  }

  const preview = buildSupervisedSettlementPreview();
  console.log(JSON.stringify(preview, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
