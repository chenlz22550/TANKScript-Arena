/**
 * Shared API DTO contracts for TANKScript Arena (Browser + Cloudflare Workers).
 * Zero Node/DOM dependencies.
 */

export interface LeaderboardEntry {
  rank: number;
  id: string;
  playerName: string;
  scriptName: string;
  modelName: string;
  thinkingEffort: string;
  generatedDate: string;
  note: string;
  contributorName: string;
  historyCount: number;
  wins: number;
  defenses: number;
  leaguePoints: number | null;
  createdAt: string;
}

export interface ChallengeScript extends LeaderboardEntry {
  scriptCode: string;
}

export interface ChallengeScriptResponse extends ChallengeScript {
  challengeToken?: string;
  expiresAt?: number;
}

export interface ScriptHistoryEntry {
  id: string;
  entryId: string;
  modelName: string;
  thinkingEffort: string;
  playerName: string;
  scriptName: string;
  contributorName: string;
  generatedDate: string;
  note: string;
  rankAtArchive: number;
  wins: number;
  defenses: number;
  leaguePoints: number | null;
  createdAt: string;
  archivedAt: string;
  /** Present on admin history queries (/api/admin/history); omitted on public /api/leaderboard/:rank/history. */
  scriptCode?: string;
}

export interface SlotHistoryCurrentSummary {
  rank: number;
  id: string;
  playerName: string;
  scriptName: string;
  modelName: string;
  thinkingEffort: string;
  contributorName: string;
  generatedDate: string;
  createdAt: string;
}

export interface SlotHistoryResponse {
  current: SlotHistoryCurrentSummary;
  history: ScriptHistoryEntry[];
}

export interface MatchStatsPayload {
  ticks: number;
  winner: 'red' | 'blue' | null;
  draw?: boolean;
  reason?: string;
  redBaseHp?: number;
  blueBaseHp?: number;
  redResourceNodes?: number;
  blueResourceNodes?: number;
}

export type PendingSubmissionStatus = 'pending' | 'approved' | 'rejected';

export interface PendingSubmissionSlotSummary {
  rank: number;
  id: string;
  playerName: string;
  scriptName: string;
  contributorName: string;
  scriptCode: string;
}

export interface PendingSubmissionTargetSummary {
  rank: number;
  id: string;
  playerName: string;
  scriptName: string;
  scriptCode: string;
}

export interface PendingSubmissionItem {
  id: string;
  targetRank: number;
  modelName: string;
  thinkingEffort: string;
  scriptName: string;
  contributorName: string;
  generatedDate: string;
  note: string;
  scriptCode: string;
  codeHash: string;
  matchStats: MatchStatsPayload | null;
  anonId: string;
  anonSubmissionCount: number;
  fingerprintHash: string;
  ipHash: string;
  userAgent: string;
  turnstileVerified: boolean;
  status: PendingSubmissionStatus;
  reviewNote: string;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  existingSlot: PendingSubmissionSlotSummary | null;
  targetEntry: PendingSubmissionTargetSummary | null;
}

export interface SubmitPayload {
  targetRank: number;
  playerName?: string;
  contributorName?: string;
  scriptName: string;
  modelName?: string;
  thinkingEffort?: string;
  generatedDate?: string;
  note?: string;
  scriptCode: string;
  challengeToken?: string;
  matchStats?: MatchStatsPayload;
  turnstileToken?: string;
  'cf-turnstile-response'?: string;
  fingerprintHash?: string;
}

export interface SubmissionCreateResponse {
  ok: boolean;
  id: string;
  updated: boolean;
  slotExists: boolean;
  existingRank: number | null;
}

export interface LeagueStatsDeltaItem {
  id: string;
  winsDelta?: number;
  defensesDelta?: number;
}

export interface LeagueApplyPayload {
  orderedIds: string[];
  leaguePoints?: Record<string, number>;
  statsDelta?: LeagueStatsDeltaItem[];
}

export interface AdminStatusResponse {
  isAdmin: boolean;
  pendingCount: number;
  ok?: boolean;
  error?: string;
}

export interface AppConfigResponse {
  turnstileSiteKey: string | null;
  turnstileEnabled: boolean;
  anonIdShort: string;
}

export type AnalyticsEventType = 'page_view' | 'feature_use' | 'target_engage';

export type AnalyticsFeature =
  | 'battle_3d'
  | 'battle_headless'
  | 'duel'
  | 'challenge'
  | 'workbench'
  | 'gauntlet';

export type AnalyticsEngageKind = 'challenge' | 'duel';

export type AnalyticsDeviceType = 'desktop' | 'mobile' | 'tablet';

export type AnalyticsLanguage = 'zh' | 'en' | 'other';

export type AnalyticsRange = 'today' | '7d' | '30d' | 'all';

export interface AnalyticsEventPayload {
  eventType: AnalyticsEventType;
  visitorId: string;
  feature?: AnalyticsFeature;
  targetId?: string;
  targetLabel?: string;
  modelName?: string;
  engageKind?: AnalyticsEngageKind;
  deviceType?: AnalyticsDeviceType;
  language?: AnalyticsLanguage;
  referrerHost?: string;
}

export interface NormalizedAnalyticsEvent {
  eventType: AnalyticsEventType;
  visitorId: string;
  feature: AnalyticsFeature | '';
  targetId: string;
  targetLabel: string;
  modelName: string;
  engageKind: AnalyticsEngageKind | '';
  deviceType: AnalyticsDeviceType;
  language: AnalyticsLanguage;
  country: string;
  referrerHost: string;
}

export interface StatsTrendPoint {
  bucket: string;
  pv: number;
  uv: number;
  newUv: number;
}

export interface StatsFeatureItem {
  feature: AnalyticsFeature;
  count: number;
  share: number;
}

export interface StatsTargetItem {
  id: string;
  label: string;
  modelName: string;
  total: number;
  challenges: number;
  duels: number;
}

export interface StatsModelItem {
  modelName: string;
  total: number;
  challenges: number;
  duels: number;
}

export interface StatsBreakdownItem {
  key: string;
  count: number;
  share: number;
}

export interface AdminStatsOverview {
  totalPv: number;
  totalUv: number;
  newVisitors: number;
  returningVisitors: number;
  todayPv: number;
  todayUv: number;
  peakBucket: string | null;
  peakPv: number;
  totalFeatureEvents: number;
}

export interface AdminStatsResponse {
  range: AnalyticsRange;
  granularity: 'hour' | 'day';
  generatedAt: string;
  retentionDays: number;
  overview: AdminStatsOverview;
  trend: StatsTrendPoint[];
  features: StatsFeatureItem[];
  topTargets: StatsTargetItem[];
  topModels: StatsModelItem[];
  environment: {
    devices: StatsBreakdownItem[];
    languages: StatsBreakdownItem[];
    countries: StatsBreakdownItem[];
    referrers: StatsBreakdownItem[];
  };
}
