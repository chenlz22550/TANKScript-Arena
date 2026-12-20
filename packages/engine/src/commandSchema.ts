import type { ActionCommand, ScriptCommands, SpawnCommand, UnitType } from './types.js';

/** Thrown when a script's onTick return value does not match the ScriptCommands schema. */
export class ScriptCommandError extends Error {
  constructor(message: string) { super(`非法的 onTick 返回值: ${message}`); this.name = 'ScriptCommandError'; }
}

export const COMMAND_LIMITS = { spawns: 64, actions: 600, logs: 20, idLength: 80, logLength: 300 } as const;
const UNIT_TYPES: readonly UnitType[] = ['light', 'medium', 'heavy'];

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const absent = (v: unknown) => v === undefined || v === null;
const finite = (v: unknown, path: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ScriptCommandError(`${path} 必须是有限数字`);
  return v;
};
const id = (v: unknown, path: string): string => {
  if (typeof v !== 'string' || v.length === 0 || v.length > COMMAND_LIMITS.idLength) throw new ScriptCommandError(`${path} 必须是 1~${COMMAND_LIMITS.idLength} 字符的字符串`);
  return v;
};
const list = (v: unknown, path: string, max: number): unknown[] => {
  if (!Array.isArray(v)) throw new ScriptCommandError(`${path} 必须是数组`);
  if (v.length > max) throw new ScriptCommandError(`${path} 最多 ${max} 项`);
  return v;
};

/**
 * Strictly validates an untrusted onTick return value and returns a clean copy that only contains
 * primitives (safe to structured-clone and to hand to the engine). `undefined` / `null` mean "no commands".
 */
export function sanitizeScriptCommands(raw: unknown): ScriptCommands {
  if (absent(raw)) return {};
  if (!isPlainObject(raw)) throw new ScriptCommandError('必须返回普通对象 { spawns?, actions?, logs? }');
  const out: ScriptCommands = {};
  if (!absent(raw.spawns)) {
    out.spawns = list(raw.spawns, 'spawns', COMMAND_LIMITS.spawns).map((s, i): SpawnCommand => {
      if (!isPlainObject(s)) throw new ScriptCommandError(`spawns[${i}] 必须是对象`);
      const unitType = s.unitType as UnitType;
      if (!UNIT_TYPES.includes(unitType)) throw new ScriptCommandError(`spawns[${i}].unitType 必须是 light / medium / heavy`);
      return { nodeId: id(s.nodeId, `spawns[${i}].nodeId`), unitType };
    });
  }
  if (!absent(raw.actions)) {
    out.actions = list(raw.actions, 'actions', COMMAND_LIMITS.actions).map((a, i): ActionCommand => {
      if (!isPlainObject(a)) throw new ScriptCommandError(`actions[${i}] 必须是对象`);
      const action: ActionCommand = { unitId: id(a.unitId, `actions[${i}].unitId`) };
      if (!absent(a.move)) {
        if (!isPlainObject(a.move)) throw new ScriptCommandError(`actions[${i}].move 必须是 { dx, dy }`);
        action.move = { dx: finite(a.move.dx, `actions[${i}].move.dx`), dy: finite(a.move.dy, `actions[${i}].move.dy`) };
      }
      if (!absent(a.fire)) {
        const f = a.fire;
        if (!isPlainObject(f)) throw new ScriptCommandError(`actions[${i}].fire 必须是 { targetId } 或 { x, y }`);
        if (!absent(f.targetId)) action.fire = { targetId: id(f.targetId, `actions[${i}].fire.targetId`) };
        else if (!absent(f.x) || !absent(f.y)) action.fire = { x: finite(f.x, `actions[${i}].fire.x`), y: finite(f.y, `actions[${i}].fire.y`) };
        else throw new ScriptCommandError(`actions[${i}].fire 需要 targetId 或 x/y`);
        if (!absent(f.highArc)) {
          if (typeof f.highArc !== 'boolean') throw new ScriptCommandError(`actions[${i}].fire.highArc 必须是布尔值`);
          if (f.highArc) action.fire.highArc = true;
        }
      }
      return action;
    });
  }
  if (!absent(raw.logs)) {
    out.logs = list(raw.logs, 'logs', COMMAND_LIMITS.logs).map((l, i) => {
      if (typeof l !== 'string' && typeof l !== 'number' && typeof l !== 'boolean') throw new ScriptCommandError(`logs[${i}] 必须是字符串`);
      return String(l).slice(0, COMMAND_LIMITS.logLength);
    });
  }
  return out;
}
