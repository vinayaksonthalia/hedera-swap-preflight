import type { AdvisoryNotice } from '../preflight/types.js';

export const HEDERA_STATUS_SUMMARY_URL =
  'https://status.hedera.com/api/v2/summary.json';
export const HEDERA_STATUS_INCIDENTS_URL =
  'https://status.hedera.com/api/v2/incidents.json';
export const OFFICIAL_HEDERA_STATUS_LABEL =
  'OFFICIAL_HEDERA_STATUS_NETWORK_ONLY' as const;
export const MISSING_ROUTE_CLEARANCE_MESSAGE =
  'SaucerSwap V1 Testnet (0.0.19264) route-specific clearance is not published by status.hedera.com';

export interface HederaStatusComponentSummary {
  id: string;
  name: string;
  status: string;
}

export interface HederaStatusIncidentSummary {
  id: string;
  name: string;
  status: string;
  impact: string;
  createdAt: string;
  resolvedAt: string | null;
  updatesCount: number;
  latestUpdateAt: string | null;
  latestUpdateBody: string | null;
  components: string[];
}

export interface HederaStatusFetchResult {
  ok: boolean;
  provenanceLabel: typeof OFFICIAL_HEDERA_STATUS_LABEL;
  sourceUrl: string;
  fetchedAtIso: string;
  affectedScope: 'network-wide';
  routeSpecificScope: 'missing';
  routeSpecificClearancePresent: false;
  missingEvidence: string;
  overallStatus: {
    indicator: string;
    description: string;
  } | null;
  testnetComponents: HederaStatusComponentSummary[];
  recentIncidents: HederaStatusIncidentSummary[];
  notices: AdvisoryNotice[];
  error: string | null;
}

interface RawSummaryJson {
  status?: {
    indicator?: string;
    description?: string;
  };
  components?: Array<{
    id?: string;
    name?: string;
    status?: string;
  }>;
}

interface RawIncidentsJson {
  incidents?: Array<{
    id?: string;
    name?: string;
    status?: string;
    impact?: string;
    created_at?: string;
    resolved_at?: string | null;
    incident_updates?: Array<{
      id?: string;
      status?: string;
      body?: string;
      created_at?: string;
    }>;
    components?: Array<{
      name?: string;
    }>;
  }>;
}

export async function fetchOfficialHederaStatus(options?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxIncidents?: number;
  nowMs?: number;
}): Promise<HederaStatusFetchResult> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const maxIncidents = options?.maxIncidents ?? 5;
  const fetchedAtIso = new Date(options?.nowMs ?? Date.now()).toISOString();

  const makeFailure = (error: string): HederaStatusFetchResult => ({
    ok: false,
    provenanceLabel: OFFICIAL_HEDERA_STATUS_LABEL,
    sourceUrl: HEDERA_STATUS_INCIDENTS_URL,
    fetchedAtIso,
    affectedScope: 'network-wide',
    routeSpecificScope: 'missing',
    routeSpecificClearancePresent: false,
    missingEvidence: MISSING_ROUTE_CLEARANCE_MESSAGE,
    overallStatus: null,
    testnetComponents: [],
    recentIncidents: [],
    notices: [],
    error,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const [sumRes, incRes] = await Promise.all([
      fetchImpl(HEDERA_STATUS_SUMMARY_URL, { signal: controller.signal }),
      fetchImpl(HEDERA_STATUS_INCIDENTS_URL, { signal: controller.signal }),
    ]);

    if (!sumRes.ok) {
      return makeFailure(
        `Summary HTTP ${sumRes.status} ${sumRes.statusText}`.trim()
      );
    }
    if (!incRes.ok) {
      return makeFailure(
        `Incidents HTTP ${incRes.status} ${incRes.statusText}`.trim()
      );
    }

    const sumJson = (await sumRes.json()) as RawSummaryJson;
    const incJson = (await incRes.json()) as RawIncidentsJson;

    if (
      !sumJson ||
      typeof sumJson !== 'object' ||
      !incJson ||
      typeof incJson !== 'object' ||
      !Array.isArray(incJson.incidents)
    ) {
      return makeFailure('Malformed status.hedera.com JSON payload');
    }

    if (incJson.incidents.length === 0) {
      return makeFailure('Empty incidents array from status.hedera.com');
    }

    const overallStatus = {
      indicator: sumJson.status?.indicator ?? 'unknown',
      description: sumJson.status?.description ?? 'Unknown',
    };

    const testnetComponents: HederaStatusComponentSummary[] = (
      sumJson.components ?? []
    )
      .filter((c) => {
        const name = (c.name ?? '').toLowerCase();
        return name.includes('testnet') || name.includes('mirror node');
      })
      .map((c) => ({
        id: c.id ?? 'unknown',
        name: c.name ?? 'unknown',
        status: c.status ?? 'unknown',
      }));

    const recentIncidents: HederaStatusIncidentSummary[] = incJson.incidents
      .slice(0, maxIncidents)
      .map((inc) => {
        const updates = Array.isArray(inc.incident_updates)
          ? inc.incident_updates
          : [];
        const latest = updates[0];
        return {
          id: inc.id ?? 'unknown',
          name: inc.name ?? 'Untitled incident',
          status: inc.status ?? 'unknown',
          impact: inc.impact ?? 'unknown',
          createdAt: inc.created_at ?? fetchedAtIso,
          resolvedAt: inc.resolved_at ?? null,
          updatesCount: updates.length,
          latestUpdateAt: latest?.created_at ?? null,
          latestUpdateBody: latest?.body ?? null,
          components: (inc.components ?? [])
            .map((c) => c.name ?? '')
            .filter(Boolean),
        };
      });

    // Map recent incidents as network-level AdvisoryNotices (never route-specific clearances)
    const notices: AdvisoryNotice[] = recentIncidents.map((inc) => ({
      noticeId: `hedera-status-${inc.id}`,
      incidentId: `HEDERA-STATUS-${inc.id}`,
      revision: Math.max(1, inc.updatesCount),
      publishedAtIso: inc.latestUpdateAt ?? inc.createdAt,
      sourceId: 'hedera-status-feed',
      provenance: 'historical',
      title: `Hedera Network Status: ${inc.name} (${inc.status})`,
      body:
        inc.latestUpdateBody ??
        `Network-level status=${inc.status}, impact=${inc.impact}. Does not cover SaucerSwap V1 (0.0.19264).`,
    }));

    return {
      ok: true,
      provenanceLabel: OFFICIAL_HEDERA_STATUS_LABEL,
      sourceUrl: HEDERA_STATUS_INCIDENTS_URL,
      fetchedAtIso,
      affectedScope: 'network-wide',
      routeSpecificScope: 'missing',
      routeSpecificClearancePresent: false,
      missingEvidence: MISSING_ROUTE_CLEARANCE_MESSAGE,
      overallStatus,
      testnetComponents,
      recentIncidents,
      notices,
      error: null,
    };
  } catch (err) {
    return makeFailure(err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
  }
}
