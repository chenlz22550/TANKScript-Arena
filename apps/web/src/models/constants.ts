export type TankTeam = 'red' | 'blue';
export type TankModelType = 'light' | 'medium' | 'heavy';
export type UnitModelType = TankModelType | 'titan';
export type NodeKind = 'safe' | 'expansion' | 'flank' | 'front' | 'core' | string;

export const TITAN_DEFAULT_RADIUS = 1.32;

/** Faction camouflage, identification stripes and lamp colors. */
export const palette: Record<TankTeam, { camo: [string, string, string, string]; stripe: number; light: number }> = {
  red: { camo: ['#7c2a21', '#a33d2c', '#5a1f19', '#b8553a'], stripe: 0xd2533f, light: 0xff6a4a },
  blue: { camo: ['#34556f', '#4b6f8f', '#243a4e', '#6a8ba6'], stripe: 0x5a9fcf, light: 0x6cc4ff },
};

export function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
