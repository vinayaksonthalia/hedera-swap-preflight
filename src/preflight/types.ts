export type PublicResult = 'APPLIES' | 'OUT_OF_SCOPE' | 'NEEDS_REVIEW';

export type PrivateOutcome = 'HOLD' | 'REVIEW' | 'ELIGIBLE_UNDER_POLICY';

export type NoticeProvenance = 'historical' | 'adapted' | 'synthetic';

export type NoticeStatus =
  | 'ACTIVE_INCIDENT'
  | 'PARTIAL_CLEARANCE'
  | 'CLEARED'
  | 'AMBIGUOUS';

export interface RouteIdentity {
  environment: 'testnet' | 'mainnet';
  chainId: number;
  venue: string;
  version: string;
  operation: 'swap';
  routerAddress: string;
  inputToken: string;
  outputToken: string;
  recipient: string;
}

export interface AdvisoryNotice {
  noticeId: string;
  incidentId: string;
  revision: number;
  publishedAtIso: string;
  sourceId: string;
  provenance: NoticeProvenance;
  title: string;
  body: string;
}

export interface EvaluationInput {
  occurrenceKey: string;
  evaluatedAtIso: string;
  expiresAtIso: string;
  staleAfterSeconds: number;
  route: RouteIdentity;
  trustedSources: readonly string[];
  notices: readonly AdvisoryNotice[];
}

export interface NoticeAssessment {
  noticeId: string;
  incidentId: string;
  revision: number;
  publishedAtIso: string;
  sourceId: string;
  trustedSource: boolean;
  stale: boolean;
  inScope: boolean;
  status: NoticeStatus;
  publicResult: PublicResult;
  supportingExcerpt: string;
  reasonCodes: string[];
}

export interface EvaluationResult {
  occurrenceKey: string;
  expired: boolean;
  publicResult: PublicResult;
  privateOutcome: PrivateOutcome;
  reasonCodes: string[];
  activeIncidentIds: string[];
  clearedIncidentIds: string[];
  unresolvedIncidentIds: string[];
  noticeAssessments: NoticeAssessment[];
}
