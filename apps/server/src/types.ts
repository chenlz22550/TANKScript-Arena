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
