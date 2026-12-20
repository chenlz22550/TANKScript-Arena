import type { EndReason, Team } from './types.js';

export interface LeagueCandidate {
  id: string;
  rank: number;
  playerName: string;
  scriptName: string;
  modelName?: string;
  thinkingEffort?: string;
  generatedDate?: string;
  note?: string;
}

export interface LeagueEntrant extends LeagueCandidate {
  /** Rank on the ladder before the league began (1-based). */
  seedRank: number;
  scriptCode: string;
}

export interface LeagueFixture {
  matchIndex: number;
  round: number;
  leg: 1 | 2;
  redId: string;
  blueId: string;
}

export type LeagueOutcomeKind = 'ko' | 'decision' | 'draw';

export interface LeagueMatchScore {
  outcomeKind: LeagueOutcomeKind;
  redPoints: number;
  bluePoints: number;
  redPointsX2: number;
  bluePointsX2: number;
}

export interface LeagueMatchRecord {
  matchIndex: number;
  round: number;
  leg: 1 | 2;
  redId: string;
  blueId: string;
  winner: Team | null;
  draw: boolean;
  reason: EndReason;
  ticks: number;
  outcomeKind: LeagueOutcomeKind;
  redPoints: number;
  bluePoints: number;
  redBattleScore: number;
  blueBattleScore: number;
  redBaseHp: number;
  blueBaseHp: number;
  redKills: number;
  blueKills: number;
  durationMs?: number;
}

export type LeagueTiebreakReason = 'points' | 'h2h' | 'sb' | 'ko' | 'net-score' | 'speed' | 'seed';

export interface LeagueStandingRow {
  leagueRank: number;
  seedRank: number;
  /** Positive means climbed up compared to seedRank, negative means dropped. */
  rankDelta: number;
  id: string;
  playerName: string;
  scriptName: string;
  modelName?: string;
  thinkingEffort?: string;
  generatedDate?: string;
  played: number;
  points: number;
  koWins: number;
  decisionWins: number;
  draws: number;
  decisionLosses: number;
  koLosses: number;
  redPoints: number;
  bluePoints: number;
  sonnebornBerger: number;
  h2hPoints: number;
  h2hNetBattleScore: number;
  battleScoreFor: number;
  battleScoreAgainst: number;
  netBattleScore: number;
  avgKoWinTicks: number | null;
  /** When tied on points with the entrant immediately below, explains which rule broke the tie. */
  tiebreakOverNext?: LeagueTiebreakReason;
}

const KNOWN_MODEL_PATTERN = /\b(claude(?:[-_.\s]+(?:opus|sonnet|haiku|\d+(?:\.\d+)?))+|gpt[-_.\s]*\d+(?:\.\d+)?(?:[-_.\s]*(?:mini|nano|pro|codex|turbo))?|o[134](?:[-_.\s]*(?:mini|pro|high))?|grok[-_.\s]*\d+(?:\.\d+)?(?:[-_.\s]*(?:mini|beta))?|deepseek[-_.\s]*(?:r\d+|v\d+(?:\.\d+)?|coder|chat)|gemini[-_.\s]*\d+(?:\.\d+)?(?:[-_.\s]*(?:pro|flash|ultra))?|qwen[-_.\s]*\d+(?:\.\d+)?|kimi[-_.\s]*k\d+(?:\.\d+)?|glm[-_.\s]*\d+(?:\.\d+)?)/i;

/**
 * Normalizes a canonical model identity key for optional model-level deduplication.
 * Entries with an explicit `modelName` (or an identifiable LLM name in player/script title) share a key;
 * official ladder bots and untagged custom scripts retain distinct per-script keys so fresh ladders stay playable.
 */
export function normalizeModelDedupeKey(entry: Pick<LeagueCandidate, 'id' | 'playerName' | 'scriptName' | 'modelName'>): string {
  const explicit = entry.modelName?.trim();
  if (explicit) {
    return `model:${explicit.toLowerCase().replace(/[\s_-]+/g, ' ').trim()}`;
  }
  const combined = `${entry.playerName} ${entry.scriptName}`;
  const matched = combined.match(KNOWN_MODEL_PATTERN)?.[1];
  if (matched) {
    return `model:${matched.toLowerCase().replace(/[\s_-]+/g, ' ').trim()}`;
  }
  const fallback = (entry.scriptName || entry.playerName || entry.id).trim().toLowerCase();
  return `script:${fallback}`;
}

/**
 * Filters the Top-X qualified entrants from a ranked leaderboard list.
 * - Default (`deduplicateModels = false`): top X rank seats in ascending rank order.
 * - `deduplicateModels = true`: highest-ranked representative per distinct model up to X entrants.
 */
export function selectLeagueEntrants<T extends LeagueCandidate>(
  candidates: readonly T[],
  topX: number,
  options: { deduplicateModels?: boolean } = {}
): T[] {
  const sorted = [...candidates].sort((a, b) => a.rank - b.rank);
  const limit = Math.max(2, Math.min(sorted.length, Math.floor(Number.isFinite(topX) ? topX : 2)));
  if (!options.deduplicateModels) return sorted.slice(0, limit);

  const seen = new Set<string>();
  const picked: T[] = [];
  for (const item of sorted) {
    const key = normalizeModelDedupeKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(item);
    if (picked.length >= limit) break;
  }
  return picked;
}

/**
 * Constant-sum 3-2-1-0 match scoring tailored to TANKScript Arena:
 * - KO victory (`hq-destroyed`, `script-error`, `timeout`): 3 pts winner / 0 pts loser
 * - Time-limit decision (`time-limit`, both HQs survived 3000 ticks): 2 pts winner / 1 pt survivor
 * - Genuine draw (`draw === true` or `winner === null`): 1.5 pts each
 * Every match distributes a constant total of 3.0 points (6 half-points).
 */
export function scoreLeagueMatch(input: {
  winner: Team | null;
  draw?: boolean;
  reason?: EndReason;
}): LeagueMatchScore {
  if (input.draw || !input.winner) {
    return { outcomeKind: 'draw', redPoints: 1.5, bluePoints: 1.5, redPointsX2: 3, bluePointsX2: 3 };
  }
  if (input.reason === 'time-limit') {
    const redWin = input.winner === 'red';
    return {
      outcomeKind: 'decision',
      redPoints: redWin ? 2 : 1,
      bluePoints: redWin ? 1 : 2,
      redPointsX2: redWin ? 4 : 2,
      bluePointsX2: redWin ? 2 : 4,
    };
  }
  const redWin = input.winner === 'red';
  return {
    outcomeKind: 'ko',
    redPoints: redWin ? 3 : 0,
    bluePoints: redWin ? 0 : 3,
    redPointsX2: redWin ? 6 : 0,
    bluePointsX2: redWin ? 0 : 6,
  };
}

/**
 * Berger circle-method Double Round-Robin schedule generator.
 * Produces `N * (N - 1)` fixtures across `2 * (M - 1)` balanced rounds:
 * - Leg 1 pairs every unordered pair once with alternating Red/Blue assignments;
 * - Leg 2 mirrors Leg 1 with Red and Blue swapped, eliminating any side or mirror-coordinate bias.
 */
export function createDoubleRoundRobinSchedule(entrantIds: readonly string[]): LeagueFixture[] {
  const uniqueIds = Array.from(new Set(entrantIds));
  if (uniqueIds.length < 2) return [];

  // Place the BYE dummy on the fixed pivot slot (FIDE convention) so odd-N leagues give every entrant exact
  // (N-1)/2 Red + (N-1)/2 Blue balance even within Leg 1 alone.
  const slots: Array<string | null> = uniqueIds.length % 2 === 1 ? [null, ...uniqueIds] : [...uniqueIds];

  const m = slots.length;
  const roundsPerLeg = m - 1;
  const half = m / 2;
  const fixed = slots[0];
  const ring = slots.slice(1);

  const leg1Rounds: Array<Array<{ redId: string; blueId: string }>> = [];
  for (let r = 0; r < roundsPerLeg; r++) {
    const pairs: Array<{ redId: string; blueId: string }> = [];
    const top = ring[0];
    if (fixed !== null && top !== null) {
      pairs.push(r % 2 === 0 ? { redId: fixed, blueId: top } : { redId: top, blueId: fixed });
    }
    for (let k = 1; k < half; k++) {
      const a = ring[k];
      const b = ring[m - 1 - k];
      if (a === null || b === null) continue;
      pairs.push(k % 2 === 1 ? { redId: a, blueId: b } : { redId: b, blueId: a });
    }
    leg1Rounds.push(pairs);
    ring.unshift(ring.pop()!);
  }

  const fixtures: LeagueFixture[] = [];
  let matchIndex = 0;
  for (let r = 0; r < roundsPerLeg; r++) {
    for (const pair of leg1Rounds[r]) {
      fixtures.push({ matchIndex: matchIndex++, round: r + 1, leg: 1, redId: pair.redId, blueId: pair.blueId });
    }
  }
  for (let r = 0; r < roundsPerLeg; r++) {
    for (const pair of leg1Rounds[r]) {
      fixtures.push({
        matchIndex: matchIndex++,
        round: roundsPerLeg + r + 1,
        leg: 2,
        redId: pair.blueId,
        blueId: pair.redId,
      });
    }
  }
  return fixtures;
}

interface InternalStats {
  entrant: Pick<LeagueEntrant, 'id' | 'seedRank' | 'playerName' | 'scriptName' | 'modelName' | 'thinkingEffort' | 'generatedDate'>;
  played: number;
  pointsX2: number;
  redPointsX2: number;
  bluePointsX2: number;
  koWins: number;
  decisionWins: number;
  draws: number;
  decisionLosses: number;
  koLosses: number;
  sbX12: number;
  h2hPointsX2: number;
  h2hNetBattleScore: number;
  h2hKoWins: number;
  battleScoreFor: number;
  battleScoreAgainst: number;
  koWinTicksSum: number;
}

function compareInternalStats(a: InternalStats, b: InternalStats): { diff: number; reason: LeagueTiebreakReason } {
  if (b.pointsX2 !== a.pointsX2) return { diff: b.pointsX2 - a.pointsX2, reason: 'points' };
  const aNet = a.battleScoreFor - a.battleScoreAgainst;
  const bNet = b.battleScoreFor - b.battleScoreAgainst;
  if (bNet !== aNet) return { diff: bNet - aNet, reason: 'net-score' };
  if (b.h2hPointsX2 !== a.h2hPointsX2) return { diff: b.h2hPointsX2 - a.h2hPointsX2, reason: 'h2h' };
  if (b.h2hNetBattleScore !== a.h2hNetBattleScore) return { diff: b.h2hNetBattleScore - a.h2hNetBattleScore, reason: 'h2h' };
  if (b.h2hKoWins !== a.h2hKoWins) return { diff: b.h2hKoWins - a.h2hKoWins, reason: 'h2h' };
  if (b.sbX12 !== a.sbX12) return { diff: b.sbX12 - a.sbX12, reason: 'sb' };
  if (b.koWins !== a.koWins) return { diff: b.koWins - a.koWins, reason: 'ko' };
  const aTotalWins = a.koWins + a.decisionWins;
  const bTotalWins = b.koWins + b.decisionWins;
  if (bTotalWins !== aTotalWins) return { diff: bTotalWins - aTotalWins, reason: 'ko' };
  const aSpeed = a.koWins > 0 ? a.koWinTicksSum / a.koWins : Number.POSITIVE_INFINITY;
  const bSpeed = b.koWins > 0 ? b.koWinTicksSum / b.koWins : Number.POSITIVE_INFINITY;
  if (aSpeed !== bSpeed) return { diff: aSpeed - bSpeed, reason: 'speed' };
  return { diff: a.entrant.seedRank - b.entrant.seedRank, reason: 'seed' };
}

/**
 * Computes deterministic, exact-integer league standings with a 6-tier fairness tie-break chain:
 * 1) Total points (PTS)
 * 2) Overall Net BattleScore difference
 * 3) Mini-league Direct Head-to-Head among all entrants tied on total points (H2H pts -> H2H net BattleScore -> H2H KO wins)
 * 4) Sonneborn-Berger opponent-strength weighted score (`sum((pts_m / 3) * opponentTotalPts)`)
 * 5) KO wins (then total wins)
 * 6) Fastest average KO win ticks (then original seedRank fallback)
 */
export function computeLeagueStandings(
  entrants: ReadonlyArray<Pick<LeagueEntrant, 'id' | 'seedRank' | 'playerName' | 'scriptName' | 'modelName' | 'thinkingEffort' | 'generatedDate'>>,
  matches: readonly LeagueMatchRecord[]
): LeagueStandingRow[] {
  const byId = new Map<string, InternalStats>();
  for (const entrant of entrants) {
    byId.set(entrant.id, {
      entrant,
      played: 0,
      pointsX2: 0,
      redPointsX2: 0,
      bluePointsX2: 0,
      koWins: 0,
      decisionWins: 0,
      draws: 0,
      decisionLosses: 0,
      koLosses: 0,
      sbX12: 0,
      h2hPointsX2: 0,
      h2hNetBattleScore: 0,
      h2hKoWins: 0,
      battleScoreFor: 0,
      battleScoreAgainst: 0,
      koWinTicksSum: 0,
    });
  }

  for (const m of matches) {
    const red = byId.get(m.redId);
    const blue = byId.get(m.blueId);
    if (!red || !blue) continue;
    const scored = scoreLeagueMatch({ winner: m.winner, draw: m.draw, reason: m.reason });
    red.played += 1;
    blue.played += 1;
    red.pointsX2 += scored.redPointsX2;
    blue.pointsX2 += scored.bluePointsX2;
    red.redPointsX2 += scored.redPointsX2;
    blue.bluePointsX2 += scored.bluePointsX2;
    red.battleScoreFor += m.redBattleScore;
    red.battleScoreAgainst += m.blueBattleScore;
    blue.battleScoreFor += m.blueBattleScore;
    blue.battleScoreAgainst += m.redBattleScore;

    if (scored.outcomeKind === 'draw') {
      red.draws += 1;
      blue.draws += 1;
    } else if (scored.outcomeKind === 'decision') {
      if (m.winner === 'red') {
        red.decisionWins += 1;
        blue.decisionLosses += 1;
      } else {
        blue.decisionWins += 1;
        red.decisionLosses += 1;
      }
    } else {
      if (m.winner === 'red') {
        red.koWins += 1;
        red.koWinTicksSum += m.ticks;
        blue.koLosses += 1;
      } else {
        blue.koWins += 1;
        blue.koWinTicksSum += m.ticks;
        red.koLosses += 1;
      }
    }
  }

  // Exact integer Sonneborn-Berger (12 * SB = sum(ptsX2_match * opponent_totalPointsX2))
  // and mini-league H2H restricted to entrants sharing the exact same total points.
  for (const m of matches) {
    const red = byId.get(m.redId);
    const blue = byId.get(m.blueId);
    if (!red || !blue) continue;
    const scored = scoreLeagueMatch({ winner: m.winner, draw: m.draw, reason: m.reason });
    red.sbX12 += scored.redPointsX2 * blue.pointsX2;
    blue.sbX12 += scored.bluePointsX2 * red.pointsX2;

    if (red.pointsX2 === blue.pointsX2) {
      red.h2hPointsX2 += scored.redPointsX2;
      blue.h2hPointsX2 += scored.bluePointsX2;
      red.h2hNetBattleScore += m.redBattleScore - m.blueBattleScore;
      blue.h2hNetBattleScore += m.blueBattleScore - m.redBattleScore;
      if (scored.outcomeKind === 'ko') {
        if (m.winner === 'red') red.h2hKoWins += 1;
        else if (m.winner === 'blue') blue.h2hKoWins += 1;
      }
    }
  }

  const ordered = [...byId.values()].sort((a, b) => compareInternalStats(a, b).diff);

  return ordered.map((s, idx) => {
    const leagueRank = idx + 1;
    const next = ordered[idx + 1];
    let tiebreakOverNext: LeagueTiebreakReason | undefined;
    if (next && next.pointsX2 === s.pointsX2) {
      tiebreakOverNext = compareInternalStats(s, next).reason;
    }
    return {
      leagueRank,
      seedRank: s.entrant.seedRank,
      rankDelta: s.entrant.seedRank - leagueRank,
      id: s.entrant.id,
      playerName: s.entrant.playerName,
      scriptName: s.entrant.scriptName,
      modelName: s.entrant.modelName,
      thinkingEffort: s.entrant.thinkingEffort,
      generatedDate: s.entrant.generatedDate,
      played: s.played,
      points: s.pointsX2 / 2,
      koWins: s.koWins,
      decisionWins: s.decisionWins,
      draws: s.draws,
      decisionLosses: s.decisionLosses,
      koLosses: s.koLosses,
      redPoints: s.redPointsX2 / 2,
      bluePoints: s.bluePointsX2 / 2,
      sonnebornBerger: Math.round((s.sbX12 / 12) * 100) / 100,
      h2hPoints: s.h2hPointsX2 / 2,
      h2hNetBattleScore: s.h2hNetBattleScore,
      battleScoreFor: s.battleScoreFor,
      battleScoreAgainst: s.battleScoreAgainst,
      netBattleScore: s.battleScoreFor - s.battleScoreAgainst,
      avgKoWinTicks: s.koWins > 0 ? Math.round(s.koWinTicksSum / s.koWins) : null,
      ...(tiebreakOverNext ? { tiebreakOverNext } : {}),
    };
  });
}
