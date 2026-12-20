import { describe, expect, it } from 'vitest';
import { OFFICIAL_LADDER_TACTICS } from '@tankscript/engine';
import {
  MAX_SCRIPT_CODE_BYTES,
  featuredModelSeedScripts,
  officialSeedScripts,
  utf8ByteLength,
} from '../src/index.js';

describe('seedScripts integrity', () => {
  it('combines featured model scripts and all official ladder scripts', () => {
    expect(featuredModelSeedScripts.length).toBeGreaterThan(0);
    expect(OFFICIAL_LADDER_TACTICS.length).toBe(10);
    expect(officialSeedScripts.length).toBe(
      featuredModelSeedScripts.length + OFFICIAL_LADDER_TACTICS.length,
    );
  });

  it('has strictly contiguous ranks starting from 1 and unique IDs', () => {
    const seenIds = new Set<string>();
    officialSeedScripts.forEach((entry, index) => {
      expect(entry.rank).toBe(index + 1);
      expect(entry.id.trim().length).toBeGreaterThan(0);
      expect(seenIds.has(entry.id)).toBe(false);
      seenIds.add(entry.id);
    });
  });

  it('has valid required fields and executable script bodies within 200KB', () => {
    for (const entry of officialSeedScripts) {
      expect(entry.playerName.trim().length).toBeGreaterThan(0);
      expect(entry.scriptName.trim().length).toBeGreaterThan(0);
      expect(entry.modelName.trim().length).toBeGreaterThan(0);
      expect(entry.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(Number.isInteger(entry.wins) && entry.wins >= 0).toBe(true);
      expect(Number.isInteger(entry.defenses) && entry.defenses >= 0).toBe(true);
      expect(entry.scriptCode).toContain('onTick');
      expect(utf8ByteLength(entry.scriptCode)).toBeLessThanOrEqual(MAX_SCRIPT_CODE_BYTES);
    }
  });

  it('orders official ladder entries after featured scripts from level 10 down to 1', () => {
    const ladderRows = officialSeedScripts.slice(featuredModelSeedScripts.length);
    expect(ladderRows).toHaveLength(10);
    ladderRows.forEach((row, index) => {
      const ladderNumber = index + 1;
      const expectedLevel = 11 - ladderNumber;
      expect(row.id).toBe(`official-${ladderNumber}`);
      expect(row.playerName).toBe('TANKScript 官方');
      expect(row.scriptName).toBe(`官方阶梯 AI ${ladderNumber}`);
      expect(row.note).toContain(`难度 ${expectedLevel}/10`);
    });
  });
});
