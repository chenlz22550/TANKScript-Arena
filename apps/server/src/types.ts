export interface LeaderboardEntry {
  rank: number;
  id: string;
  playerName: string;
  scriptName: string;
  modelName?: string;
  thinkingEffort?: string;
  generatedDate?: string;
  note: string;
  wins: number;
  defenses: number;
  leaguePoints: number | null;
  createdAt: string;
}

export interface ChallengeScript extends LeaderboardEntry {
  scriptCode: string;
}

export interface SubmitPayload {
  targetRank: number;
  playerName: string;
  scriptName: string;
  modelName?: string;
  thinkingEffort?: string;
  generatedDate?: string;
  note?: string;
  scriptCode: string;
  /** One-time token issued by GET /api/leaderboard/:rank/challenge-script. */
  challengeToken?: string;
  matchStats?: {
    ticks?: number;
    winner?: string | null;
    draw?: boolean;
    redBaseHp?: number;
    blueBaseHp?: number;
    [key: string]: unknown;
  };
}

export interface ChallengeScriptResponse extends ChallengeScript {
  challengeToken: string;
  expiresAt: number;
}

export interface LeagueApplyPayload {
  orderedIds: string[];
  leaguePoints?: Record<string, number>;
  statsDelta?: Array<{
    id: string;
    winsDelta?: number;
    defensesDelta?: number;
  }>;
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
  referrerHost: string;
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

export interface AdminStatsTrendPoint {
  bucket: string;
  pv: number;
  uv: number;
  newUv: number;
}

export interface AdminStatsFeatureItem {
  feature: AnalyticsFeature;
  count: number;
  share: number;
}

export interface AdminStatsTargetItem {
  id: string;
  label: string;
  modelName: string;
  total: number;
  challenges: number;
  duels: number;
}

export interface AdminStatsModelItem {
  modelName: string;
  total: number;
  challenges: number;
  duels: number;
}

export interface AdminStatsBreakdownItem {
  key: string;
  count: number;
  share: number;
}

export interface AdminStatsResponse {
  range: AnalyticsRange;
  granularity: 'hour' | 'day';
  generatedAt: string;
  retentionDays: number;
  overview: AdminStatsOverview;
  trend: AdminStatsTrendPoint[];
  features: AdminStatsFeatureItem[];
  topTargets: AdminStatsTargetItem[];
  topModels: AdminStatsModelItem[];
  environment: {
    devices: AdminStatsBreakdownItem[];
    languages: AdminStatsBreakdownItem[];
    countries: AdminStatsBreakdownItem[];
    referrers: AdminStatsBreakdownItem[];
  };
}
