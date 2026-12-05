import { pathToFileURL } from 'node:url';
import {
  fetchMirrorAccountStatus,
  type AccountStatus,
} from '../adapters/hedera.js';
import {
  buildGate4RetrospectiveAuditRecords,
  serializeAllowlistedAuditRecord,
} from '../hcs/auditRecord.js';
import {
  DEFAULT_HCS_AUDIT_DB_PATH,
  HcsAuditStore,
} from '../hcs/auditStore.js';
import {
  HCS_DEFAULT_OPERATOR_ACCOUNT_ID,
  HCS_MESSAGE_SUBMIT_FEE_CAP_HBAR,
  HCS_TOPIC_CREATE_FEE_CAP_HBAR,
  HederaTestnetHcsAdapter,
  OneShotHcsOrchestrator,
  type HcsNetworkAdapter,
} from '../hcs/testnetPublisher.js';

export const HCS_AUDIT_RUN_KEY = 'gate4-retrospective-audit-01';
export const HCS_AUDIT_TOPIC_MEMO = 'hedera-swap-preflight Gate 4 retrospective audit';
export const HCS_DEFAULT_FEE_CEILING_HBAR = '0.5';

export interface PublishHcsArgs {
  preview: boolean;
  publish: boolean;
  confirmHcsPublish: boolean;
  feeCeilingHbar: string;
}

export interface RunPublishHcsOptions {
  argv?: string[];
  dbPath?: string;
  adapter?: HcsNetworkAdapter;
  accountStatus?: AccountStatus;
  nowMs?: number;
}

export function parsePublishHcsArgs(argv: string[]): PublishHcsArgs {
  const args: PublishHcsArgs = {
    preview: true,
    publish: false,
    confirmHcsPublish: false,
    feeCeilingHbar: HCS_DEFAULT_FEE_CEILING_HBAR,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--preview') {
      args.preview = true;
      args.publish = false;
    } else if (arg === '--publish') {
      args.publish = true;
      args.preview = false;
    } else if (arg === '--confirm-hcs-publish') {
      args.confirmHcsPublish = true;
    } else if (arg === '--fee-ceiling-hbar' && argv[i + 1]) {
      args.feeCeilingHbar = argv[++i];
    }
  }

  return args;
}

export async function runPublishHcsCli(
  options: RunPublishHcsOptions = {}
): Promise<Record<string, unknown>> {
  const args = parsePublishHcsArgs(options.argv ?? process.argv.slice(2));
  const dbPath = options.dbPath ?? DEFAULT_HCS_AUDIT_DB_PATH;
  const records = buildGate4RetrospectiveAuditRecords();

  if (args.publish) {
    if (!args.confirmHcsPublish) {
      throw new Error(
        'Refusing --publish without explicit --confirm-hcs-publish flag.'
      );
    }
  }

  const store = new HcsAuditStore(dbPath);
  try {
    if (!args.publish) {
      const accountStatus =
        options.accountStatus ??
        (await fetchMirrorAccountStatus(HCS_DEFAULT_OPERATOR_ACCOUNT_ID));

      const existingTopic = store.getTopic(HCS_AUDIT_RUN_KEY);
      const payloadSummaries = records.map((rec) => {
        const serializedJson = serializeAllowlistedAuditRecord(rec);
        const existingMsg = store.getMessage(rec.recordId);
        return {
          recordId: rec.recordId,
          decision: rec.decision,
          txHash: rec.txHash,
          utf8Bytes: Buffer.byteLength(serializedJson, 'utf8'),
          storeState: existingMsg?.state ?? 'NOT_SENT',
          payloadJson: serializedJson,
        };
      });

      return {
        mode: 'HCS_AUDIT_PREVIEW',
        networkWrites: 0,
        sqliteDbPath: dbPath,
        runKey: HCS_AUDIT_RUN_KEY,
        fundingAccount: {
          accountId: accountStatus.accountId ?? HCS_DEFAULT_OPERATOR_ACCOUNT_ID,
          evmAddress: accountStatus.evmAddress,
          hbarBalance: `${accountStatus.hbarBalanceFormatted ?? 'unknown'} HBAR`,
        },
        topicPermissions: {
          memo: HCS_AUDIT_TOPIC_MEMO,
          adminKey: 'none (immutable)',
          submitKey: `${HCS_DEFAULT_OPERATOR_ACCOUNT_ID} ECDSA public key`,
        },
        feeEstimateAndCap: {
          topicCreateEstimateHbar: '0.05-0.20 HBAR',
          messageSubmitEstimateHbar: '0.002-0.01 HBAR (2 messages)',
          totalEstimatedHbar: '0.052-0.21 HBAR',
          sdkMaxFeeCaps: {
            topicCreateCapHbar: HCS_TOPIC_CREATE_FEE_CAP_HBAR,
            perMessageCapHbar: HCS_MESSAGE_SUBMIT_FEE_CAP_HBAR,
          },
          feeCeilingHbar: `${args.feeCeilingHbar} HBAR`,
        },
        storeState: {
          topicState: existingTopic?.state ?? 'NOT_CREATED',
          topicId: existingTopic?.topicId ?? null,
          messages: payloadSummaries.map((p) => ({
            recordId: p.recordId,
            state: p.storeState,
          })),
        },
        records: payloadSummaries,
      };
    }

    const adapter =
      options.adapter ??
      new HederaTestnetHcsAdapter(HCS_DEFAULT_OPERATOR_ACCOUNT_ID);
    const orchestrator = new OneShotHcsOrchestrator(store, adapter);
    const result = await orchestrator.run({
      runKey: HCS_AUDIT_RUN_KEY,
      operatorAccountId: HCS_DEFAULT_OPERATOR_ACCOUNT_ID,
      memo: HCS_AUDIT_TOPIC_MEMO,
      records,
      feeCeilingHbar: args.feeCeilingHbar,
      nowMs: options.nowMs,
    });

    return {
      mode: 'HCS_AUDIT_PUBLISH',
      sqliteDbPath: dbPath,
      runKey: HCS_AUDIT_RUN_KEY,
      ...result,
    };
  } finally {
    store.close();
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  runPublishHcsCli()
    .then((output) => {
      console.log(JSON.stringify(output, null, 2));
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
