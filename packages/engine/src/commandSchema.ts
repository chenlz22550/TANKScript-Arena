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

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const own = (obj: Record<string, unknown>, key: string): unknown => (hasOwn(obj, key) ? obj[key] : undefined);

/**
 * Strictly validates an untrusted onTick return value and returns a clean copy that only contains
 * primitives (safe to structured-clone and to hand to the engine). `undefined` / `null` mean "no commands".
 */
export function sanitizeScriptCommands(raw: unknown): ScriptCommands {
  if (absent(raw)) return {};
  if (!isPlainObject(raw)) throw new ScriptCommandError('必须返回普通对象 { spawns?, actions?, logs? }');
  const out: ScriptCommands = {};
  const rawSpawns = own(raw, 'spawns');
  if (!absent(rawSpawns)) {
    out.spawns = list(rawSpawns, 'spawns', COMMAND_LIMITS.spawns).map((s, i): SpawnCommand => {
      if (!isPlainObject(s)) throw new ScriptCommandError(`spawns[${i}] 必须是对象`);
      const unitType = own(s, 'unitType') as UnitType;
      if (!UNIT_TYPES.includes(unitType)) throw new ScriptCommandError(`spawns[${i}].unitType 必须是 light / medium / heavy`);
      return { nodeId: id(own(s, 'nodeId'), `spawns[${i}].nodeId`), unitType };
    });
  }
  const rawActions = own(raw, 'actions');
  if (!absent(rawActions)) {
    out.actions = list(rawActions, 'actions', COMMAND_LIMITS.actions).map((a, i): ActionCommand => {
      if (!isPlainObject(a)) throw new ScriptCommandError(`actions[${i}] 必须是对象`);
      const action: ActionCommand = { unitId: id(own(a, 'unitId'), `actions[${i}].unitId`) };
      const rawMove = own(a, 'move');
      if (!absent(rawMove)) {
        if (!isPlainObject(rawMove)) throw new ScriptCommandError(`actions[${i}].move 必须是 { dx, dy }`);
        action.move = { dx: finite(own(rawMove, 'dx'), `actions[${i}].move.dx`), dy: finite(own(rawMove, 'dy'), `actions[${i}].move.dy`) };
      }
      const rawFire = own(a, 'fire');
      if (!absent(rawFire)) {
        const f = rawFire;
        if (!isPlainObject(f)) throw new ScriptCommandError(`actions[${i}].fire 必须是 { targetId } 或 { x, y }`);
        const targetId = own(f, 'targetId');
        const fx = own(f, 'x');
        const fy = own(f, 'y');
        if (!absent(targetId)) action.fire = { targetId: id(targetId, `actions[${i}].fire.targetId`) };
        else if (!absent(fx) || !absent(fy)) action.fire = { x: finite(fx, `actions[${i}].fire.x`), y: finite(fy, `actions[${i}].fire.y`) };
        else throw new ScriptCommandError(`actions[${i}].fire 需要 targetId 或 x/y`);
        const highArc = own(f, 'highArc');
        if (!absent(highArc)) {
          if (typeof highArc !== 'boolean') throw new ScriptCommandError(`actions[${i}].fire.highArc 必须是布尔值`);
          if (highArc) action.fire.highArc = true;
        }
      }
      return action;
    });
  }
  const rawLogs = own(raw, 'logs');
  if (!absent(rawLogs)) {
    out.logs = list(rawLogs, 'logs', COMMAND_LIMITS.logs).map((l, i) => {
      if (typeof l !== 'string' && typeof l !== 'number' && typeof l !== 'boolean') throw new ScriptCommandError(`logs[${i}] 必须是字符串`);
      return String(l).slice(0, COMMAND_LIMITS.logLength);
    });
  }
  return out;
}
