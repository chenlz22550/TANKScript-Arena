/**
 * Built-in leaderboard seeds:
 * - Ranks 1..3: Featured LLM tactical scripts (ordered by verified round-robin results)
 * - Ranks 4..13: Official ladder scripts (level 10 down to level 1)
 */
import { OFFICIAL_LADDER_TACTICS, createOfficialAiScript, officialLadderConfig } from '@tankscript/engine';
import { featuredModelSeedScripts, type SeedLeaderboardScript } from './featuredModelScripts.js';

const officialLadderSeedScripts: SeedLeaderboardScript[] = OFFICIAL_LADDER_TACTICS.map((_, index) => {
  const ladderNumber = index + 1;
  const rank = featuredModelSeedScripts.length + ladderNumber;
  const level = 11 - ladderNumber;
  const config = officialLadderConfig(level);
  const tactic = OFFICIAL_LADDER_TACTICS[level - 1];
  return {
    rank,
    id: `official-${ladderNumber}`,
    playerName: 'TANKScript 官方',
    scriptName: `官方阶梯 AI ${ladderNumber}`,
    modelName: 'TANKScript 官方',
    thinkingEffort: '',
    generatedDate: '2026-01-01',
    note: `${tactic}：前期分路抢点，${config.waveSize} 车一波滚动推进敌方基地（难度 ${level}/10）`,
    scriptCode: createOfficialAiScript(config),
    wins: 0,
    defenses: 0,
    createdAt: '2026-01-01T00:00:00.000Z'
  };
});

export const officialSeedScripts: SeedLeaderboardScript[] = [
  ...featuredModelSeedScripts,
  ...officialLadderSeedScripts
];
