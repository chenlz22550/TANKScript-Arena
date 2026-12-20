import { describe, expect, it } from 'vitest';
import {
  classifyModelFamily,
  parseScriptMeta,
  resolveLeaderboardModel,
} from '../scriptMeta';

describe('parseScriptMeta', () => {
  it('parses standard @tag comment headers', () => {
    const code = `
      // @model: Claude Opus 4.6
      // @effort: high
      // @date: 2026-04-12
      // @script: Iron Spear v2
      self.onTick = () => ({});
    `;
    expect(parseScriptMeta(code)).toEqual({
      model: 'Claude Opus 4.6',
      effort: 'high',
      generatedDate: '2026-04-12',
      scriptName: 'Iron Spear v2',
    });
  });

  it('parses block comments and Chinese/English alias headers', () => {
    const code = `
      /**
       * 模型名称：「DeepSeek-R1」
       * 思考强度：ultra
       * 生成日期：2026-05-01
       * 脚本名称：《钢铁洪流》
       */
      function onTick() { return {}; }
    `;
    expect(parseScriptMeta(code)).toEqual({
      model: 'DeepSeek-R1',
      effort: 'ultra',
      generatedDate: '2026-05-01',
      scriptName: '钢铁洪流',
    });
  });

  it('parses JS constant declarations and self.MODEL_NAME', () => {
    const code = `
      self.MODEL_NAME = "GPT-5.2";
      const THINKING_EFFORT = 'medium';
      let GENERATED_DATE = '2026-06-15';
      const SCRIPT_NAME = 'Blitzkrieg Alpha';
      self.onTick = () => ({});
    `;
    expect(parseScriptMeta(code)).toEqual({
      model: 'GPT-5.2',
      effort: 'medium',
      generatedDate: '2026-06-15',
      scriptName: 'Blitzkrieg Alpha',
    });
  });

  it('parses SCRIPT_META / META objects and CFG.label fallback', () => {
    const code = `
      const SCRIPT_META = {
        model: 'Gemini 2.5 Pro',
        thinkingEffort: 'max',
        createdAt: '2026-07-01',
      };
      const CFG = { "label": "Solar Flank" };
      self.onTick = () => ({});
    `;
    expect(parseScriptMeta(code)).toEqual({
      model: 'Gemini 2.5 Pro',
      effort: 'max',
      generatedDate: '2026-07-01',
      scriptName: 'Solar Flank',
    });
  });

  it('ignores unedited template placeholders and example hints', () => {
    const code = `
      // @model: <你当前使用的真实模型名称>
      // @effort: <填写当前思考强度，例如 high>
      // @date: YYYY-MM-DD
      // @script: Script Name (e.g. Iron Spear)
      self.onTick = () => ({});
    `;
    expect(parseScriptMeta(code)).toEqual({
      model: null,
      effort: null,
      generatedDate: null,
      scriptName: null,
    });
  });

  it('truncates overly long values and only scans the first 4000 characters', () => {
    const longModel = 'A'.repeat(60);
    const longEffort = 'E'.repeat(40);
    const padding = ' '.repeat(4050);
    const code = `// @model ${longModel}\n// @effort ${longEffort}\n${padding}\n// @script TooLate`;
    const meta = parseScriptMeta(code);
    expect(meta.model).toBe('A'.repeat(40));
    expect(meta.effort).toBe('E'.repeat(24));
    expect(meta.scriptName).toBeNull();
  });

  it('returns all nulls when no metadata is present', () => {
    expect(parseScriptMeta('self.onTick = (s) => ({});')).toEqual({
      model: null,
      effort: null,
      generatedDate: null,
      scriptName: null,
    });
  });
});

describe('classifyModelFamily', () => {
  it('classifies each known model family accurately', () => {
    expect(classifyModelFamily('Claude 3.7 Sonnet')).toBe('claude');
    expect(classifyModelFamily('Opus 4.6')).toBe('claude');
    expect(classifyModelFamily('Haiku Fast')).toBe('claude');

    expect(classifyModelFamily('GPT-4o')).toBe('gpt');
    expect(classifyModelFamily('OpenAI Reasoning')).toBe('gpt');
    expect(classifyModelFamily('o1')).toBe('gpt');
    expect(classifyModelFamily('o3-mini')).toBe('gpt');
    expect(classifyModelFamily('o4-high')).toBe('gpt');

    expect(classifyModelFamily('Grok-3')).toBe('grok');
    expect(classifyModelFamily('DeepSeek-R1')).toBe('deepseek');
    expect(classifyModelFamily('Gemini 2.5 Pro')).toBe('gemini');
    expect(classifyModelFamily('官方基准 AI')).toBe('official');
    expect(classifyModelFamily('Official Bot')).toBe('official');
  });

  it('returns other for unknown, empty, or false-friend names', () => {
    expect(classifyModelFamily(null)).toBe('other');
    expect(classifyModelFamily(undefined)).toBe('other');
    expect(classifyModelFamily('')).toBe('other');
    expect(classifyModelFamily('Qwen 3 72B')).toBe('other');
    expect(classifyModelFamily('o2-pro')).toBe('other');
    expect(classifyModelFamily('hero3')).toBe('other');
  });
});

describe('resolveLeaderboardModel', () => {
  it('prefers explicit modelName when non-empty', () => {
    expect(
      resolveLeaderboardModel({
        modelName: '  Claude Sonnet 4  ',
        playerName: 'GPT Fan',
        scriptName: 'Gemini Rush',
      }),
    ).toEqual({
      label: 'Claude Sonnet 4',
      family: 'claude',
    });
  });

  it('infers official entries from playerName or scriptName', () => {
    expect(
      resolveLeaderboardModel({
        modelName: '   ',
        playerName: '官方指挥官',
        scriptName: 'Standard Guard',
      }),
    ).toEqual({
      label: 'OFFICIAL',
      family: 'official',
    });
  });

  it('extracts matched model token from playerName / scriptName when modelName is omitted', () => {
    expect(
      resolveLeaderboardModel({
        playerName: 'Commander',
        scriptName: 'DeepSeek-R1 强攻版',
      }),
    ).toEqual({
      label: 'DeepSeek-R1',
      family: 'deepseek',
    });

    expect(
      resolveLeaderboardModel({
        playerName: 'o3-mini pilot',
        scriptName: 'Flanker',
      }),
    ).toEqual({
      label: 'o3-mini',
      family: 'gpt',
    });

    expect(
      resolveLeaderboardModel({
        playerName: 'Bot',
        scriptName: 'Gemini 2.5 Pro 战术',
      }),
    ).toEqual({
      label: 'Gemini 2.5 Pro',
      family: 'gemini',
    });
  });

  it('falls back to uppercased family name when only an alias keyword matches', () => {
    expect(
      resolveLeaderboardModel({
        playerName: 'Opus Tactician',
        scriptName: 'Wall',
      }),
    ).toEqual({
      label: 'CLAUDE',
      family: 'claude',
    });
  });

  it('returns null when no model family can be identified', () => {
    expect(
      resolveLeaderboardModel({
        playerName: 'Anonymous',
        scriptName: 'Tank Rush v1',
      }),
    ).toBeNull();
  });
});
