import { describe, expect, it } from 'vitest';
import {
  MAX_CONTRIBUTOR_NAME_LENGTH,
  MAX_GENERATED_DATE_LENGTH,
  MAX_LEADERBOARD_SIZE,
  MAX_MATCH_TICKS,
  MAX_MODEL_NAME_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_SCRIPT_CODE_BYTES,
  MAX_SCRIPT_NAME_LENGTH,
  MAX_THINKING_EFFORT_LENGTH,
  ValidationError,
  parseSubmissionFields,
  slotKey,
  utf8ByteLength,
  validateMatchStats,
} from '../src/validation.js';
import type { SubmitPayload } from '../src/types.js';

describe('validation constants & helpers', () => {
  it('exposes expected protocol constants', () => {
    expect(MAX_MATCH_TICKS).toBe(3000);
    expect(MAX_LEADERBOARD_SIZE).toBe(100);
    expect(MAX_SCRIPT_CODE_BYTES).toBe(200 * 1024);
    expect(MAX_MODEL_NAME_LENGTH).toBe(40);
    expect(MAX_THINKING_EFFORT_LENGTH).toBe(24);
    expect(MAX_GENERATED_DATE_LENGTH).toBe(24);
    expect(MAX_CONTRIBUTOR_NAME_LENGTH).toBe(40);
    expect(MAX_SCRIPT_NAME_LENGTH).toBe(80);
    expect(MAX_NOTE_LENGTH).toBe(240);
  });

  it('normalizes slotKey consistently', () => {
    expect(slotKey('  GPT-5.2  ', ' High ')).toBe('gpt-5.2::high');
    expect(slotKey('DeepSeek V4.1 Flash', '')).toBe('deepseek v4.1 flash::');
    expect(slotKey('Claude Opus', '  XHIGH')).toBe('claude opus::xhigh');
  });

  it('computes UTF-8 byte length identically to TextEncoder', () => {
    const encoder = new TextEncoder();
    const samples = [
      '',
      'hello world',
      'café naïve',
      '坦克脚本竞技场 2026',
      '🚀🔥⚔️ tanks',
      `unpaired high \ud800 and low \udc00 surrogates`,
    ];
    for (const sample of samples) {
      expect(utf8ByteLength(sample)).toBe(encoder.encode(sample).byteLength);
    }
  });
});

describe('validateMatchStats', () => {
  it('accepts valid winning red match stats', () => {
    expect(() =>
      validateMatchStats({
        ticks: 1,
        winner: 'red',
        draw: false,
        redBaseHp: 3000,
        blueBaseHp: 0,
      }),
    ).not.toThrow();

    expect(() =>
      validateMatchStats({
        ticks: MAX_MATCH_TICKS,
        winner: 'red',
      }),
    ).not.toThrow();
  });

  it('rejects missing or non-object matchStats', () => {
    expect(() => validateMatchStats(undefined)).toThrowError(ValidationError);
    expect(() => validateMatchStats(null as unknown as SubmitPayload['matchStats'])).toThrow('matchStats is required');
  });

  it('rejects non-red winner or draw', () => {
    expect(() => validateMatchStats({ ticks: 500, winner: 'blue' })).toThrow('Only a challenge won by the red');
    expect(() => validateMatchStats({ ticks: 500, winner: null })).toThrow('Only a challenge won by the red');
    expect(() => validateMatchStats({ ticks: 500, winner: 'red', draw: true })).toThrow('A draw cannot claim');
  });

  it('rejects invalid ticks values', () => {
    for (const ticks of [0, -1, 1.5, Number.NaN, MAX_MATCH_TICKS + 1]) {
      expect(() => validateMatchStats({ ticks, winner: 'red' })).toThrow(
        `matchStats.ticks must be an integer between 1 and ${MAX_MATCH_TICKS}`,
      );
    }
  });

  it('rejects invalid base HP values and destroyed red HQ', () => {
    expect(() => validateMatchStats({ ticks: 100, winner: 'red', redBaseHp: -1 })).toThrow(
      'matchStats.redBaseHp must be a non-negative number',
    );
    expect(() => validateMatchStats({ ticks: 100, winner: 'red', blueBaseHp: Number.POSITIVE_INFINITY })).toThrow(
      'matchStats.blueBaseHp must be a non-negative number',
    );
    expect(() => validateMatchStats({ ticks: 100, winner: 'red', redBaseHp: 0 })).toThrow(
      'A destroyed red HQ cannot be a winning result',
    );
  });
});

describe('parseSubmissionFields', () => {
  const basePayload: SubmitPayload = {
    targetRank: 1,
    contributorName: 'Alice',
    scriptName: 'Iron Vanguard',
    scriptCode: 'function onTick() { return { spawns: [], actions: [] }; }',
  };

  it('parses metadata from // and block comment headers when payload fields are omitted', () => {
    const code = [
      '/*',
      ' * @model: Gemini 2.5 Pro',
      ' * @thinking-effort = xhigh',
      ' * @generated-at：2026-12-20',
      ' */',
      'function onTick() { return {}; }',
    ].join('\n');

    const parsed = parseSubmissionFields({
      targetRank: 3,
      playerName: '  Bob  ',
      scriptName: '  Skyline Rush  ',
      note: '  fast expand  ',
      scriptCode: code,
    });

    expect(parsed).toEqual({
      modelName: 'Gemini 2.5 Pro',
      thinkingEffort: 'xhigh',
      generatedDate: '2026-12-20',
      scriptName: 'Skyline Rush',
      contributorName: 'Bob',
      note: 'fast expand',
      scriptCode: code,
    });
  });

  it('prefers explicit string payload fields over header comments and truncates to max lengths', () => {
    const code = '// @model HeaderModel\n// @effort low\n// @date 2026-01-01\nfunction onTick() {}';
    const parsed = parseSubmissionFields({
      ...basePayload,
      modelName: '  ' + 'M'.repeat(60) + '  ',
      thinkingEffort: '  ' + 'E'.repeat(40) + '  ',
      generatedDate: '  ' + 'D'.repeat(40) + '  ',
      scriptCode: code,
    });

    expect(parsed.modelName).toBe('M'.repeat(MAX_MODEL_NAME_LENGTH));
    expect(parsed.thinkingEffort).toBe('E'.repeat(MAX_THINKING_EFFORT_LENGTH));
    expect(parsed.generatedDate).toBe('D'.repeat(MAX_GENERATED_DATE_LENGTH));
  });

  it('uses explicit empty string instead of falling back to header metadata', () => {
    const code = '// @model HeaderModel\n// @effort high\nfunction onTick() {}';
    const parsed = parseSubmissionFields({
      ...basePayload,
      modelName: '',
      thinkingEffort: '',
      scriptCode: code,
    });

    expect(parsed.modelName).toBe('');
    expect(parsed.thinkingEffort).toBe('');
  });

  it('prefers contributorName over playerName', () => {
    const parsed = parseSubmissionFields({
      ...basePayload,
      contributorName: '  Carol  ',
      playerName: 'LegacyName',
    });
    expect(parsed.contributorName).toBe('Carol');
  });

  it('rejects missing or overlong required fields', () => {
    expect(() =>
      parseSubmissionFields({ ...basePayload, contributorName: '   ', playerName: '' }),
    ).toThrow('contributorName / playerName is required');

    expect(() =>
      parseSubmissionFields({ ...basePayload, contributorName: 'A'.repeat(41) }),
    ).toThrow('contributorName / playerName is required');

    expect(() => parseSubmissionFields({ ...basePayload, scriptName: '   ' })).toThrow(
      'scriptName is required',
    );

    expect(() =>
      parseSubmissionFields({ ...basePayload, scriptName: 'S'.repeat(81) }),
    ).toThrow('scriptName is required');

    expect(() => parseSubmissionFields({ ...basePayload, scriptCode: '   \n\t  ' })).toThrow(
      'scriptCode is required',
    );

    expect(() =>
      parseSubmissionFields({ ...basePayload, note: 'N'.repeat(241) }),
    ).toThrow('note must be at most 240 characters');
  });

  it('enforces 200KB UTF-8 byte limit on scriptCode including multi-byte characters', () => {
    // 70,000 Chinese chars = 210,000 UTF-8 bytes (> 204,800), even though .length < 204,800
    const multiByteCode = `// ${'战'.repeat(70000)}\nfunction onTick() {}`;
    expect(multiByteCode.length).toBeLessThan(MAX_SCRIPT_CODE_BYTES);
    expect(() => parseSubmissionFields({ ...basePayload, scriptCode: multiByteCode })).toThrow(
      'scriptCode exceeds 200KB',
    );
  });
});
