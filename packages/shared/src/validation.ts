import type { MatchStatsPayload, SubmitPayload } from './types.js';

export const MAX_MATCH_TICKS = 3000;
export const MAX_LEADERBOARD_SIZE = 100;
export const MAX_SCRIPT_CODE_BYTES = 200 * 1024;
export const MAX_MODEL_NAME_LENGTH = 40;
export const MAX_THINKING_EFFORT_LENGTH = 24;
export const MAX_GENERATED_DATE_LENGTH = 24;
export const MAX_CONTRIBUTOR_NAME_LENGTH = 40;
export const MAX_SCRIPT_NAME_LENGTH = 80;
export const MAX_NOTE_LENGTH = 240;

export class ValidationError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'ValidationError';
    this.status = status;
  }
}

export function slotKey(modelName: string, thinkingEffort: string): string {
  return `${modelName.trim().toLowerCase()}::${thinkingEffort.trim().toLowerCase()}`;
}

/**
 * Pure-JS UTF-8 byte length calculation matching TextEncoder.encode(str).byteLength
 * with zero Node/DOM runtime dependencies.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
          continue;
        }
      }
      // Unpaired high surrogate encodes as U+FFFD (3 UTF-8 bytes) in TextEncoder.
      bytes += 3;
    } else {
      // BMP code points (0x800..0xFFFF) and unpaired low surrogates (encoded as U+FFFD) are 3 bytes.
      bytes += 3;
    }
  }
  return bytes;
}

export function validateMatchStats(stats: SubmitPayload['matchStats']): asserts stats is MatchStatsPayload {
  if (!stats || typeof stats !== 'object') {
    throw new ValidationError('matchStats is required', 400);
  }
  if (stats.winner !== 'red') {
    throw new ValidationError('Only a challenge won by the red (player) side can be submitted', 400);
  }
  if (stats.draw === true) {
    throw new ValidationError('A draw cannot claim a leaderboard rank', 400);
  }
  const ticks = Number(stats.ticks);
  if (!Number.isInteger(ticks) || ticks <= 0 || ticks > MAX_MATCH_TICKS) {
    throw new ValidationError(`matchStats.ticks must be an integer between 1 and ${MAX_MATCH_TICKS}`, 400);
  }
  for (const key of ['redBaseHp', 'blueBaseHp'] as const) {
    if (stats[key] === undefined) continue;
    const hp = Number(stats[key]);
    if (!Number.isFinite(hp) || hp < 0) {
      throw new ValidationError(`matchStats.${key} must be a non-negative number`, 400);
    }
  }
  if (stats.redBaseHp !== undefined && Number(stats.redBaseHp) <= 0) {
    throw new ValidationError('A destroyed red HQ cannot be a winning result', 400);
  }
}

export interface ParsedSubmissionFields {
  modelName: string;
  thinkingEffort: string;
  generatedDate: string;
  scriptName: string;
  contributorName: string;
  note: string;
  scriptCode: string;
}

export function parseSubmissionFields(payload: SubmitPayload): ParsedSubmissionFields {
  const scriptCode = String(payload.scriptCode ?? '');
  const head = scriptCode.slice(0, 2000);
  const headerModel = head.match(/(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@model\b\s*[:：=]?\s*([^\n*]+)/i)?.[1]?.trim() ?? '';
  const headerEffort = head.match(/(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@(?:effort|thinking(?:[-_]?effort)?)\b\s*[:：=]?\s*([^\n*]+)/i)?.[1]?.trim() ?? '';
  const headerDate = head.match(/(?:^|\n)\s*(?:\/\/|\/\*+|\*)\s*@(?:date|generated(?:[-_]?at)?)\b\s*[:：=]?\s*([^\n*]+)/i)?.[1]?.trim() ?? '';
  const modelName = String(typeof payload.modelName === 'string' ? payload.modelName : headerModel).trim().slice(0, MAX_MODEL_NAME_LENGTH);
  const thinkingEffort = String(typeof payload.thinkingEffort === 'string' ? payload.thinkingEffort : headerEffort).trim().slice(0, MAX_THINKING_EFFORT_LENGTH);
  const generatedDate = String(typeof payload.generatedDate === 'string' ? payload.generatedDate : headerDate).trim().slice(0, MAX_GENERATED_DATE_LENGTH);
  const scriptName = String(payload.scriptName ?? '').trim();
  const contributorName = String(payload.contributorName ?? payload.playerName ?? '').trim();
  const note = String(payload.note ?? '').trim();

  if (!contributorName || contributorName.length > MAX_CONTRIBUTOR_NAME_LENGTH) {
    throw new ValidationError('contributorName / playerName is required and must be at most 40 characters', 400);
  }
  if (!scriptName || scriptName.length > MAX_SCRIPT_NAME_LENGTH) {
    throw new ValidationError('scriptName is required and must be at most 80 characters', 400);
  }
  if (scriptCode.trim().length === 0) {
    throw new ValidationError('scriptCode is required', 400);
  }
  if (utf8ByteLength(scriptCode) > MAX_SCRIPT_CODE_BYTES) {
    throw new ValidationError('scriptCode exceeds 200KB', 400);
  }
  if (note.length > MAX_NOTE_LENGTH) {
    throw new ValidationError('note must be at most 240 characters', 400);
  }

  return { modelName, thinkingEffort, generatedDate, scriptName, contributorName, note, scriptCode };
}
