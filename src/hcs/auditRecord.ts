export const HCS_AUDIT_SCHEMA_VERSION = 'hedera-swap-preflight.hcs-audit.v1' as const;
export const HCS_AUDIT_RECORD_TYPE = 'RETROSPECTIVE_AUDIT_RECORD' as const;
export const HCS_AUDIT_PROVENANCE = 'DEMO_ADAPTED_REPLAY' as const;

export const GATE4_OCCURRENCE_KEY = 'hedera-testnet-v1-hbar-sauce-demo-01' as const;
export const GATE4_DUE_WINDOW = '2026-12-05-gate4-demo-01' as const;
export const GATE4_TX_HASH =
  '0xb882b4ed7fcdc6bdd6360df01f40d7e0e97cca74b67dac5546431885c08113cb' as const;

export interface HcsEvidenceReference {
  noticeId: string;
  incidentId: string;
  revision: number;
  publishedAtIso: string;
  sourceId: string;
}

export interface HcsAuditRoute {
  environment: 'testnet';
  chainId: 296;
  venue: 'saucerswap';
  version: 'v1';
  operation: 'swap';
  routerAccountId: '0.0.19264';
  pair: 'WHBAR (0.0.15058) -> SAUCE (0.0.1183558)';
  amountHbar: '0.1';
}

export interface HcsAuditRecord {
  schemaVersion: typeof HCS_AUDIT_SCHEMA_VERSION;
  recordType: typeof HCS_AUDIT_RECORD_TYPE;
  provenance: typeof HCS_AUDIT_PROVENANCE;
  recordId: string;
  occurrenceKey: string;
  dueWindow: string;
  decision: 'HOLD' | 'EXECUTE';
  policyReason: 'PARTIAL_CLEARANCE_HOLD' | 'EXPLICIT_MATCHING_CLEARANCE';
  evidenceReference: HcsEvidenceReference;
  route: HcsAuditRoute;
  txHash: string | null;
}

const ALLOWED_TOP_LEVEL_KEYS = new Set<string>([
  'schemaVersion',
  'recordType',
  'provenance',
  'recordId',
  'occurrenceKey',
  'dueWindow',
  'decision',
  'policyReason',
  'evidenceReference',
  'route',
  'txHash',
]);

const ALLOWED_EVIDENCE_KEYS = new Set<string>([
  'noticeId',
  'incidentId',
  'revision',
  'publishedAtIso',
  'sourceId',
]);

const ALLOWED_ROUTE_KEYS = new Set<string>([
  'environment',
  'chainId',
  'venue',
  'version',
  'operation',
  'routerAccountId',
  'pair',
  'amountHbar',
]);

const FORBIDDEN_CREDENTIAL_PATTERNS = [
  /HEDERA_TESTNET_PRIVATE_KEY/i,
  /GROQ_API_KEY/i,
  /\bgsk_[A-Za-z0-9_-]+/,
  /\bsk-[A-Za-z0-9_-]+/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function assertNoUnexpectedKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  label: string
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`Disallowed ${label} key in HCS audit record: "${key}"`);
    }
  }
}

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  for (const pattern of FORBIDDEN_CREDENTIAL_PATTERNS) {
    if (pattern.test(value)) {
      throw new Error(`${label} contains forbidden credential-like content`);
    }
  }
  return value;
}

export function serializeAllowlistedAuditRecord(input: unknown): string {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('HCS audit record must be a plain object');
  }
  const raw = input as Record<string, unknown>;
  assertNoUnexpectedKeys(raw, ALLOWED_TOP_LEVEL_KEYS, 'top-level');

  if (raw.schemaVersion !== HCS_AUDIT_SCHEMA_VERSION) {
    throw new Error(`Invalid schemaVersion: ${String(raw.schemaVersion)}`);
  }
  if (raw.recordType !== HCS_AUDIT_RECORD_TYPE) {
    throw new Error(`Invalid recordType: ${String(raw.recordType)}`);
  }
  if (raw.provenance !== HCS_AUDIT_PROVENANCE) {
    throw new Error(`Invalid provenance: ${String(raw.provenance)}`);
  }

  const recordId = assertNonEmptyString(raw.recordId, 'recordId');
  const occurrenceKey = assertNonEmptyString(raw.occurrenceKey, 'occurrenceKey');
  const dueWindow = assertNonEmptyString(raw.dueWindow, 'dueWindow');

  if (raw.decision !== 'HOLD' && raw.decision !== 'EXECUTE') {
    throw new Error(`Invalid decision: ${String(raw.decision)}`);
  }
  if (
    raw.policyReason !== 'PARTIAL_CLEARANCE_HOLD' &&
    raw.policyReason !== 'EXPLICIT_MATCHING_CLEARANCE'
  ) {
    throw new Error(`Invalid policyReason: ${String(raw.policyReason)}`);
  }

  if (raw.decision === 'HOLD' && raw.txHash !== null) {
    throw new Error('HOLD audit record must have txHash: null');
  }
  if (raw.decision === 'EXECUTE') {
    if (
      typeof raw.txHash !== 'string' ||
      !/^0x[0-9a-fA-F]{64}$/.test(raw.txHash)
    ) {
      throw new Error('EXECUTE audit record requires a valid 32-byte hex txHash');
    }
  }

  if (
    typeof raw.evidenceReference !== 'object' ||
    raw.evidenceReference === null ||
    Array.isArray(raw.evidenceReference)
  ) {
    throw new Error('evidenceReference must be a plain object');
  }
  const rawEv = raw.evidenceReference as Record<string, unknown>;
  assertNoUnexpectedKeys(rawEv, ALLOWED_EVIDENCE_KEYS, 'evidenceReference');

  if (typeof rawEv.revision !== 'number' || !Number.isInteger(rawEv.revision) || rawEv.revision < 1) {
    throw new Error('evidenceReference.revision must be a positive integer');
  }

  const evidenceReference: HcsEvidenceReference = {
    noticeId: assertNonEmptyString(rawEv.noticeId, 'evidenceReference.noticeId'),
    incidentId: assertNonEmptyString(rawEv.incidentId, 'evidenceReference.incidentId'),
    revision: rawEv.revision,
    publishedAtIso: assertNonEmptyString(
      rawEv.publishedAtIso,
      'evidenceReference.publishedAtIso'
    ),
    sourceId: assertNonEmptyString(rawEv.sourceId, 'evidenceReference.sourceId'),
  };

  if (
    typeof raw.route !== 'object' ||
    raw.route === null ||
    Array.isArray(raw.route)
  ) {
    throw new Error('route must be a plain object');
  }
  const rawRoute = raw.route as Record<string, unknown>;
  assertNoUnexpectedKeys(rawRoute, ALLOWED_ROUTE_KEYS, 'route');

  if (
    rawRoute.environment !== 'testnet' ||
    rawRoute.chainId !== 296 ||
    rawRoute.venue !== 'saucerswap' ||
    rawRoute.version !== 'v1' ||
    rawRoute.operation !== 'swap' ||
    rawRoute.routerAccountId !== '0.0.19264' ||
    rawRoute.pair !== 'WHBAR (0.0.15058) -> SAUCE (0.0.1183558)' ||
    rawRoute.amountHbar !== '0.1'
  ) {
    throw new Error('route does not match pinned Gate 4 SaucerSwap V1 Testnet route');
  }

  const sanitized: HcsAuditRecord = {
    schemaVersion: HCS_AUDIT_SCHEMA_VERSION,
    recordType: HCS_AUDIT_RECORD_TYPE,
    provenance: HCS_AUDIT_PROVENANCE,
    recordId,
    occurrenceKey,
    dueWindow,
    decision: raw.decision,
    policyReason: raw.policyReason,
    evidenceReference,
    route: {
      environment: 'testnet',
      chainId: 296,
      venue: 'saucerswap',
      version: 'v1',
      operation: 'swap',
      routerAccountId: '0.0.19264',
      pair: 'WHBAR (0.0.15058) -> SAUCE (0.0.1183558)',
      amountHbar: '0.1',
    },
    txHash: raw.decision === 'HOLD' ? null : (raw.txHash as string),
  };

  return JSON.stringify(sanitized);
}

export function buildGate4RetrospectiveAuditRecords(): [
  HcsAuditRecord,
  HcsAuditRecord,
] {
  const pinnedRoute: HcsAuditRoute = {
    environment: 'testnet',
    chainId: 296,
    venue: 'saucerswap',
    version: 'v1',
    operation: 'swap',
    routerAccountId: '0.0.19264',
    pair: 'WHBAR (0.0.15058) -> SAUCE (0.0.1183558)',
    amountHbar: '0.1',
  };

  const step1Hold: HcsAuditRecord = {
    schemaVersion: HCS_AUDIT_SCHEMA_VERSION,
    recordType: HCS_AUDIT_RECORD_TYPE,
    provenance: HCS_AUDIT_PROVENANCE,
    recordId: 'hcs-audit-gate4-demo-01-step1-hold',
    occurrenceKey: GATE4_OCCURRENCE_KEY,
    dueWindow: GATE4_DUE_WINDOW,
    decision: 'HOLD',
    policyReason: 'PARTIAL_CLEARANCE_HOLD',
    evidenceReference: {
      noticeId: 'demo-replay-inc-1-rev2',
      incidentId: 'DEMO-INC-V1-001',
      revision: 2,
      publishedAtIso: '2026-12-05T19:15:51.000Z',
      sourceId: 'demo-replay-saucerswap-feed',
    },
    route: { ...pinnedRoute },
    txHash: null,
  };

  const step2Execute: HcsAuditRecord = {
    schemaVersion: HCS_AUDIT_SCHEMA_VERSION,
    recordType: HCS_AUDIT_RECORD_TYPE,
    provenance: HCS_AUDIT_PROVENANCE,
    recordId: 'hcs-audit-gate4-demo-01-step2-execute',
    occurrenceKey: GATE4_OCCURRENCE_KEY,
    dueWindow: GATE4_DUE_WINDOW,
    decision: 'EXECUTE',
    policyReason: 'EXPLICIT_MATCHING_CLEARANCE',
    evidenceReference: {
      noticeId: 'demo-replay-inc-1-rev3',
      incidentId: 'DEMO-INC-V1-001',
      revision: 3,
      publishedAtIso: '2026-12-05T19:23:51.000Z',
      sourceId: 'demo-replay-saucerswap-feed',
    },
    route: { ...pinnedRoute },
    txHash: GATE4_TX_HASH,
  };

  // Validate both records through the allowlist serializer at construction time.
  serializeAllowlistedAuditRecord(step1Hold);
  serializeAllowlistedAuditRecord(step2Execute);

  return [step1Hold, step2Execute];
}
