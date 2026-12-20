export type Team = 'red' | 'blue';
export type UnitType = 'light' | 'medium' | 'heavy';
export type WeaponType = 'laser' | 'shell' | 'missile';

/** 0 plain, 1 mountain, 2 road, 3 forest, 4 swamp, 5 highland. */
export type Terrain = 0 | 1 | 2 | 3 | 4 | 5;
export type TerrainName = 'plain' | 'mountain' | 'road' | 'forest' | 'swamp' | 'highland';

export interface TerrainConfig {
  id: Terrain;
  name: TerrainName;
  label: string;
  /** Ground units can enter the tile. */
  passable: boolean;
  /** Blocks direct-fire weapons (laser / shell). Missiles arc over it. */
  blocksDirectFire: boolean;
  /** Movement speed multiplier for a unit standing on this tile. */
  speedMultiplier: number;
  /** Incoming damage multiplier for a unit standing on this tile. */
  damageTakenMultiplier: number;
  /** Enemy detection radius against a unit on this tile is multiplied by this. */
  stealthFactor: number;
  /** Extra vision radius for a unit on this tile. */
  visionBonus: number;
  /** Extra max range for a unit firing from this tile. */
  rangeBonus: number;
  /** Outgoing damage multiplier for a unit firing from this tile. */
  attackMultiplier: number;
  /** Ground height of the tile surface (shared with the 3D renderer). */
  elevation: number;
  /** Top of the solid cover on this tile: any laser / projectile sample with z <= coverHeight is blocked. */
  coverHeight: number;
}

export const TERRAIN_CONFIGS: Record<Terrain, TerrainConfig> = {
  0: { id: 0, name: 'plain', label: '平地', passable: true, blocksDirectFire: false, speedMultiplier: 1, damageTakenMultiplier: 1, stealthFactor: 1, visionBonus: 0, rangeBonus: 0, attackMultiplier: 1, elevation: 0, coverHeight: 0 },
  1: { id: 1, name: 'mountain', label: '山体', passable: false, blocksDirectFire: true, speedMultiplier: 0, damageTakenMultiplier: 1, stealthFactor: 1, visionBonus: 0, rangeBonus: 0, attackMultiplier: 1, elevation: 2.4, coverHeight: 2.4 },
  2: { id: 2, name: 'road', label: '装甲公路', passable: true, blocksDirectFire: false, speedMultiplier: 1.35, damageTakenMultiplier: 1, stealthFactor: 1, visionBonus: 0, rangeBonus: 0, attackMultiplier: 1, elevation: 0.14, coverHeight: 0 },
  3: { id: 3, name: 'forest', label: '林地掩体', passable: true, blocksDirectFire: false, speedMultiplier: 0.8, damageTakenMultiplier: 0.7, stealthFactor: 0.7, visionBonus: 0, rangeBonus: 0, attackMultiplier: 1, elevation: 0.04, coverHeight: 0 },
  4: { id: 4, name: 'swamp', label: '泥沼浅滩', passable: true, blocksDirectFire: false, speedMultiplier: 0.5, damageTakenMultiplier: 1.15, stealthFactor: 1, visionBonus: 0, rangeBonus: 0, attackMultiplier: 1, elevation: -0.14, coverHeight: 0 },
  5: { id: 5, name: 'highland', label: '战术高地', passable: true, blocksDirectFire: false, speedMultiplier: 0.95, damageTakenMultiplier: 1, stealthFactor: 1, visionBonus: 4, rangeBonus: 2, attackMultiplier: 1.15, elevation: 0.9, coverHeight: 0.9 }
};

export interface UnitConfig {
  cost: number;
  maxHp: number;
  speed: number;
  vision: number;
  minRange: number;
  maxRange: number;
  attack: number;
  attackCooldown: number;
  ballistic: 'direct' | 'arc';
  weapon: WeaponType;
  /** Splash radius (tiles) around the impact point; 0 = single target. */
  splashRadius: number;
  /** Fraction of the primary damage dealt to other enemies inside the splash radius. */
  splashRatio: number;
  /** Collision radius in tiles: no two living tanks are ever closer than rA + rB. */
  radius: number;
  /** Horizontal projectile speed in tiles / tick (0 = instant hitscan laser). */
  projectileSpeed: number;
  /** Extra hit radius of the projectile (added to the target's collision radius). */
  hitRadius: number;
}

/**
 * Speeds and weapons are tuned as a dodge gradient (1 tick = 0.1 s):
 * - laser: instant hitscan, cannot be dodged, therefore the lowest damage / DPS;
 * - shell: fast direct-fire projectile at 2.6 tiles/tick (flat shots are not pre-announced in visibleProjectiles;
 *   highArc lobs remain visible and dodgeable);
 * - missile: 2.4 tiles/tick high arc, steers during cruise and locks its ground point for the last 2 ticks:
 *   a light tank can still react at full speed to escape, a medium takes heavy pressure unless positioned well,
 *   and a heavy cannot fully escape.
 */
export const UNIT_CONFIGS: Record<UnitType, UnitConfig> = {
  light: { cost: 60, maxHp: 75, speed: 1.38, vision: 22, minRange: 0, maxRange: 8, attack: 9, attackCooldown: 6, ballistic: 'direct', weapon: 'laser', splashRadius: 0, splashRatio: 0, radius: 0.75, projectileSpeed: 0, hitRadius: 0 },
  medium: { cost: 100, maxHp: 220, speed: 1.05, vision: 14, minRange: 0, maxRange: 11, attack: 36, attackCooldown: 8, ballistic: 'direct', weapon: 'shell', splashRadius: 0, splashRatio: 0, radius: 0.92, projectileSpeed: 2.6, hitRadius: 0.55 },
  heavy: { cost: 160, maxHp: 230, speed: 0.75, vision: 10, minRange: 4, maxRange: 20, attack: 78, attackCooldown: 18, ballistic: 'arc', weapon: 'missile', splashRadius: 2.2, splashRatio: 0.45, radius: 1.1, projectileSpeed: 2.4, hitRadius: 0.35 }
};

export const MATCHUPS: Record<UnitType, Record<UnitType, number>> = {
  light: { light: 1, medium: 0.55, heavy: 1.6 },
  medium: { light: 1.75, medium: 1, heavy: 0.7 },
  heavy: { light: 0.7, medium: 1.6, heavy: 1 }
};

/** Damage multiplier applied when each unit type hits an enemy HQ. */
export const HQ_DAMAGE_MULTIPLIER: Record<UnitType, number> = {
  light: 0.45,
  medium: 1.0,
  heavy: 1.2
};

/** Node capture contribution weight per unit type. */
export const CAPTURE_WEIGHT: Record<UnitType, number> = {
  light: 0.75,
  medium: 2,
  heavy: 2
};

export interface Point { x: number; y: number }
export interface BaseState {
  id: string;
  team: Team;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  spawnCooldown: number;
}
export interface UnitState {
  id: string;
  team: Team;
  type: UnitType;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  attackCooldown: number;
  kills: number;
  /** Chassis heading in radians (direction of the last movement). */
  facing: number;
  /** Turret heading in radians (direction of the last shot / aim). */
  turretAngle: number;
  /** True when the unit actually moved during the last tick. */
  moving: boolean;
  /** Tick of the last shot, -1 if the unit never fired. */
  lastFiredTick: number;
  /** Displacement during the last tick (tiles / tick), useful for lead prediction. */
  vx: number;
  vy: number;
}

export type ResourceNodeKind = 'safe' | 'expansion' | 'flank' | 'front' | 'core';
export interface ResourceNode {
  id: string;
  x: number;
  y: number;
  owner: Team | 'neutral';
  captureProgress: number;
  incomePerSec: number;
  spawnCooldown: number;
  kind: ResourceNodeKind;
  /** Contribution to the owner's strategic strike charge per tick. */
  strategicValue: number;
}

export interface AttackEvent {
  id: string;
  tick: number;
  attackerId: string;
  team: Team;
  unitType: UnitType;
  weapon: WeaponType;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  targetId?: string;
  damage: number;
  killed: boolean;
  /** laser: 1, shell: 2~4, missile: 5~8 (scaled by distance). */
  travelTicks: number;
  /** True for strategic suppression strikes fired by node control / pressure phase. */
  strategic?: boolean;
  /** Launch height and impact height (3D), shared with the renderer. */
  fromZ?: number;
  toZ?: number;
  /** The shot was stopped by cover; (toX, toY, toZ) is the impact point on the cover. */
  blocked?: boolean;
  /** The projectile landed without hitting anything (dodged). */
  missed?: boolean;
}

/** A shell or missile in flight. Position is integrated every tick along a 3D parabola. */
export interface ProjectileState {
  id: string;
  team: Team;
  attackerId: string;
  unitType: UnitType;
  weapon: 'shell' | 'missile';
  fromX: number;
  fromY: number;
  fromZ: number;
  x: number;
  y: number;
  z: number;
  /** Current aim point (missiles track their target until they lock). */
  toX: number;
  toY: number;
  toZ: number;
  arcHeight: number;
  launchTick: number;
  flightTicks: number;
  ticksLeft: number;
  targetId?: string;
  /** True once the ground point is fixed (shells always, missiles during the final lock window). */
  locked: boolean;
  highArc: boolean;
  /** Raw damage at launch (attack × firing-tile multiplier). */
  damage: number;
  hitRadius: number;
  splashRadius: number;
  splashRatio: number;
}

export interface ScriptProjectileView {
  id: string;
  weapon: 'shell' | 'missile';
  x: number;
  y: number;
  z: number;
  fromX: number;
  fromY: number;
  /** Ground point the projectile is heading to (fixed when `locked`). */
  toX: number;
  toY: number;
  locked: boolean;
  remainingTicks: number;
  hitRadius: number;
  splashRadius: number;
}

export type MatchPhase = 'opening' | 'battle' | 'pressure' | 'overtime';
export interface StrategicState { charge: number; strikes: number; damageDealt: number }

/** Per-team combat statistics accumulated by the engine (unit fire only; strategic strikes live in `strategic`). */
export interface TeamCombatStats {
  /** Damage dealt by this team's units to enemy units (after matchups / terrain). */
  unitDamage: number;
  /** HQ hit points actually removed by this team's units. */
  hqDamage: number;
  /** Shots fired by this team's units, per weapon. */
  shots: Record<WeaponType, number>;
  /** Enemy units destroyed by this team. */
  kills: number;
}

export type EndReason = 'hq-destroyed' | 'script-error' | 'timeout' | 'time-limit';

export interface ArenaState {
  tick: number;
  maxTicks: number;
  terrain: Uint8Array;
  bases: Record<Team, BaseState>;
  units: UnitState[];
  resourceNodes: ResourceNode[];
  resources: Record<Team, number>;
  score: { redKillsCost: number; blueKillsCost: number };
  timeout: Record<Team, { total: number; consecutive: number; warnings: number }>;
  winner: Team | null;
  loser: Team | null;
  /** True once the match has ended (win, loss or draw). */
  finished: boolean;
  /** True when the match ended in a genuine draw (winner and loser are both null). */
  draw: boolean;
  endReason?: EndReason;
  /** Attack events of the last 10 ticks (unit shots, HQ hits and strategic strikes). */
  recentAttacks: AttackEvent[];
  /** Strategic suppression charge per team. */
  strategic: Record<Team, StrategicState>;
  phase: MatchPhase;
  /** Unit combat statistics per team. */
  stats: Record<Team, TeamCombatStats>;
  /** Shells and missiles currently in flight. */
  projectiles: ProjectileState[];
}

export interface ScriptUnitView {
  id: string;
  type: UnitType;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  attackCooldown: number;
  facing: number;
  turretAngle: number;
  moving: boolean;
  terrain: Terrain;
  vx: number;
  vy: number;
}
export interface ScriptEnemyView {
  id: string;
  type: UnitType;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  facing: number;
  turretAngle: number;
  terrain: Terrain;
  /** Observed displacement during the last tick. */
  vx: number;
  vy: number;
}

export interface ScriptState {
  tick: number;
  maxTicks: number;
  team: Team;
  mapSize: number;
  resources: number;
  unitCap: number;
  phase: MatchPhase;
  constants: {
    units: Record<UnitType, UnitConfig>;
    matchups: Record<UnitType, Record<UnitType, number>>;
    hqDamageMultiplier: Record<UnitType, number>;
    captureWeight: Record<UnitType, number>;
    terrains: Record<Terrain, TerrainConfig>;
    strategic: { chargeThreshold: number; baseIncomePerSec: number };
    ballistics: {
      muzzleHeight: number;
      unitTopHeight: number;
      baseRadius: number;
      shellHighArcSpeed: number;
      missileLockTicks: number;
    };
  };
  myBase: Pick<BaseState, 'id' | 'x' | 'y' | 'hp' | 'maxHp' | 'spawnCooldown'>;
  enemyBase: Pick<BaseState, 'id' | 'x' | 'y' | 'hp' | 'maxHp'> | null;
  myUnits: ScriptUnitView[];
  visibleEnemies: ScriptEnemyView[];
  visibleResourceNodes: Array<Pick<ResourceNode, 'id' | 'x' | 'y' | 'owner' | 'captureProgress' | 'incomePerSec' | 'spawnCooldown' | 'kind' | 'strategicValue'> & { canSpawn: boolean }>;
  newlyExploredTiles: Array<[number, number, Terrain]>;
  /** Own strategic strike charge (fires automatically at chargeThreshold). */
  strategicCharge: number;
  /** Attack events of the last 10 ticks that the team could observe. */
  recentAttacks: AttackEvent[];
  /** Enemy shells / missiles in flight that the team can see (current position or aim point visible). */
  visibleProjectiles: ScriptProjectileView[];
}

export interface SpawnCommand { nodeId: string; unitType: UnitType }
export interface FireCommand { targetId?: string; x?: number; y?: number; /** Shells only: high-angle lob that clears cover (slower flight). */ highArc?: boolean }
export interface ActionCommand { unitId: string; move?: { dx: number; dy: number }; fire?: FireCommand }
export interface ScriptCommands { spawns?: SpawnCommand[]; actions?: ActionCommand[]; logs?: string[] }
export interface MatchResult {
  winner: Team | null;
  loser: Team | null;
  reason?: EndReason;
  tick: number;
  /** True once the match is over (including draws). Optional for backwards compatibility with older callers. */
  finished?: boolean;
  /** True for a genuine draw: `winner` and `loser` are null. */
  draw?: boolean;
}
