import * as THREE from 'three';
import { palette, seeded, type TankTeam } from './constants';

// One UV set for the whole vehicle. The linear atlas packs height, roughness and metalness into RGB.
export const atlas = {
  camo: [0, 0, 512],
  concrete: [512, 0, 512],
  helipad: [0, 512, 512],
  hazard: [512, 512, 512],
  track: [1024, 0, 256],
  steel: [1280, 0, 256],
  paint: [1152, 384, 128],
  hub: [1024, 256, 128],
  stripe: [1280, 256, 256],
  lamp: [1024, 512, 256],
  warm: [1280, 512, 256],
  vent: [1024, 768, 256],
  glass: [1280, 768, 256],
} as const;
export type Surface = keyof typeof atlas | number;
/** Height in pixels of one repeating rib in the 256 px track tile. */
export const TREAD_RIB = 32;
export const atlasWidth = 1536,
  atlasHeight = 1024;
const textures = new Map<string, THREE.CanvasTexture>();
type Brush = CanvasRenderingContext2D;
function cachedTexture(
  key: string,
  draw: (ctx: Brush, size: number) => void,
  width = 128,
  height = width,
  linear = false,
) {
  let texture = textures.get(key);
  if (texture) return texture;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext('2d')!, width);
  texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = linear ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.userData.shared = true;
  textures.set(key, texture);
  return texture;
}
export function disposeTextures() {
  textures.forEach((t) => t.dispose());
  textures.clear();
}
function weather(ctx: Brush, size: number, strength: number, seed = 73) {
  const rnd = seeded(seed),
    img = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    const dust = (rnd() - 0.42) * strength;
    for (let j = 0; j < 3; j++) img.data[i + j] += dust;
  }
  ctx.putImageData(img, 0, 0);
}
function disk(ctx: Brush, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function paintArmor(ctx: Brush, team: TankTeam, data: boolean) {
  const [base, ...tones] = palette[team].camo,
    rnd = seeded(117);
  ctx.fillStyle = data ? '#80c06b' : base;
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 48; i++) {
    ctx.fillStyle = data ? ['#80b06b', '#80c96b', '#80b96b'][i % 3] : tones[i % 3];
    const x = rnd() * 512,
      y = rnd() * 512,
      r = 28 + rnd() * 75;
    ctx.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = (k * Math.PI) / 5,
        l = r * (0.48 + rnd() * 0.53);
      ctx.lineTo(x + l * Math.cos(a), y + l * Math.sin(a) * 0.73);
    }
    ctx.closePath();
    ctx.fill();
  }
  // Recessed access doors, bright scuffed edges and shallow fasteners share the same seed.
  for (const [x, y, w, h] of [
    [0, 0, 512, 512],
    [0, 0, 323, 246],
    [323, 0, 189, 246],
    [48, 305, 143, 112],
    [265, 246, 247, 266],
  ]) {
    ctx.strokeStyle = data ? '#4583ad' : 'rgba(23,18,15,.5)';
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = data ? '#9368c5' : 'rgba(230,209,184,.5)';
    for (let i = 0; i < 55; i++) {
      ctx.fillRect(x + rnd() * w, rnd() < 0.5 ? y + 2 : y + h - 4, rnd() * 6 + 1, 1 + rnd() * 2);
      ctx.fillRect(rnd() < 0.5 ? x + 2 : x + w - 4, y + rnd() * h, 1 + rnd() * 2, rnd() * 5);
    }
    for (const dx of [10, w - 10])
      for (const dy of [10, h - 10]) {
        ctx.fillStyle = data ? '#407977' : 'rgba(25,21,19,.66)';
        disk(ctx, x + dx, y + dy, 4.4);
        ctx.fillStyle = data ? '#b879a2' : 'rgba(228,217,201,.76)';
        disk(ctx, x + dx, y + dy - 1, 3);
      }
  }
}
export const camoTexture = (team: TankTeam) =>
  cachedTexture(
    `armor-${team}`,
    (ctx, size) => {
      paintArmor(ctx, team, false);
      weather(ctx, size, 22);
    },
    512,
  );
export const hazardTexture = () =>
  cachedTexture(
    'hazard',
    (ctx, size) => {
      ctx.fillStyle = '#e9aa37';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#242322';
      for (let i = -size; i < size; i += 86) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + 42, 0);
        ctx.lineTo(i + 42 + size, size);
        ctx.lineTo(i + size, size);
        ctx.fill();
      }
      weather(ctx, size, 32);
    },
    512,
  );
function pad(ctx: Brush) {
  ctx.fillStyle = '#3d4346';
  ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = '#505559';
  for (let y = 0; y < 512; y += 8) for (let x = 0; x < 512; x += 12) ctx.fillRect(x + (y % 16), y, 6, 2);
  ctx.strokeStyle = '#f3ac31';
  ctx.lineWidth = 13;
  ctx.beginPath();
  ctx.arc(256, 256, 201, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#eadfc8';
  ctx.fillRect(164, 138, 46, 236);
  ctx.fillRect(302, 138, 46, 236);
  ctx.fillRect(195, 233, 124, 46);
  ctx.save();
  ctx.translate(256, 256);
  for (let i = 0; i < 32; i++) {
    ctx.rotate(Math.PI / 16);
    ctx.fillRect(-4, -235, 8, i % 4 ? 12 : 42);
  }
  ctx.restore();
  const rnd = seeded(171);
  ctx.fillStyle = 'rgba(51,44,40,.48)';
  for (let i = 0; i < 2600; i++) ctx.fillRect(rnd() * 512, rnd() * 512, 2 + rnd() * 7, 1 + rnd() * 2);
}
function slab(ctx: Brush, data: boolean) {
  ctx.fillStyle = data ? '#80e013' : '#aba090';
  ctx.fillRect(0, 0, 512, 512);
  const rnd = seeded(154);
  for (let y = 0; y < 512; y += 128)
    for (let x = 0; x < 512; x += 256) {
      ctx.strokeStyle = data ? '#47cc0d' : '#6b635c';
      ctx.lineWidth = 3;
      ctx.strokeRect(x, y, 256, 128);
      ctx.fillStyle = data ? '#739e10' : 'rgba(73,62,51,.15)';
      for (let i = 0; i < 26; i++) ctx.fillRect(x + 256 * rnd(), y, 2 + rnd() * 6, rnd() ** 3 * 103);
      for (const dx of [15, 241]) for (const dy of [15, 113]) disk(ctx, x + dx, y + dy, 4);
    }
  const dust = ctx.createLinearGradient(0, 390, 0, 512);
  dust.addColorStop(0, 'transparent');
  dust.addColorStop(1, data ? '#88f610' : '#a78363');
  ctx.fillStyle = dust;
  ctx.fillRect(0, 390, 512, 122);
}
function metal(ctx: Brush, part: 'track' | 'steel' | 'vent', data: boolean) {
  const rnd = seeded(323);
  ctx.fillStyle = data ? '#8085bc' : '#555f69';
  ctx.fillRect(0, 0, 256, 256);
  if (part === 'steel') {
    ctx.fillStyle = data ? '#7959ee' : 'rgba(226,224,212,.16)';
    for (let i = 0; i < 600; i++) ctx.fillRect(256 * rnd(), 256 * rnd(), 75 * rnd(), 1);
  } else {
    const track = part === 'track';
    ctx.fillStyle = data ? '#50ae74' : '#1d1c1b';
    ctx.fillRect(0, 0, 256, 256);
    for (let y = 0; y < 256; y += track ? 32 : 20) {
      ctx.fillStyle = data ? '#8c938d' : track ? '#49443f' : '#3a3f42';
      ctx.fillRect(5, y + 2, 246, track ? 25 : 9);
      ctx.fillStyle = data ? '#b87db4' : track ? '#85776a' : '#889094';
      ctx.fillRect(18, y + 4, 220, track ? 5 : 2);
      if (track) for (const x of [25, 231]) disk(ctx, x, y + 17, 5);
    }
  }
}
function hub(ctx: Brush, data: boolean) {
  ctx.fillStyle = data ? '#6e80a1' : '#60676b';
  ctx.fillRect(0, 0, 128, 128);
  for (const [radius, albedo, height] of [
    [56, '#30343a', '#57749b'],
    [51, '#8b9394', '#9766bf'],
    [48, '#464c52', '#787aae'],
    [30, '#9aa1a4', '#a46acd'],
  ] as const) {
    ctx.fillStyle = data ? height : albedo;
    disk(ctx, 64, 64, radius);
  }
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const x = 64 + 38 * Math.cos(a),
      y = 64 + 38 * Math.sin(a);
    ctx.fillStyle = data ? '#47709b' : '#17191b';
    disk(ctx, x, y, 7);
    ctx.fillStyle = data ? '#ad60bb' : '#acaca7';
    disk(ctx, x, y - 1, 4);
  }
}
export function atlasTexture(team: TankTeam, channel: 'color' | 'data' | 'emission') {
  const data = channel === 'data',
    glow = channel === 'emission';
  const key = data ? 'data' : team + channel;
  const scale = glow ? 16 : 1;
  return cachedTexture(
    key,
    (ctx) => {
      ctx.scale(1 / scale, 1 / scale);
      const p = palette[team];
      const hex = (value: number) => `#${value.toString(16).padStart(6, '0')}`;
      ctx.fillStyle = glow ? '#000' : data ? '#809798' : '#fff';
      ctx.fillRect(0, 0, atlasWidth, atlasHeight);
      for (const [name, [x, y, size]] of Object.entries(atlas)) {
        ctx.save();
        ctx.translate(x, y);
        if (glow) {
          ctx.fillStyle =
            name === 'lamp'
              ? hex(p.light)
              : name === 'warm'
                ? '#ffad55'
                : name === 'stripe'
                  ? team === 'red'
                    ? '#6d1309'
                    : '#053465'
                  : '#000';
          ctx.fillRect(0, 0, size, size);
        } else if (name === 'camo' && !data) ctx.drawImage(camoTexture(team).image, 0, 0);
        else if (name === 'hazard' && !data) ctx.drawImage(hazardTexture().image, 0, 0);
        else if (name === 'camo') paintArmor(ctx, team, true);
        else if (name === 'concrete') slab(ctx, data);
        else if (name === 'hub') hub(ctx, data);
        else if (name === 'helipad' && !data) pad(ctx);
        else if (name === 'steel' || name === 'track' || name === 'vent') metal(ctx, name, data);
        else {
          const swatches: Record<string, [string, string]> = {
            stripe: [team === 'red' ? '#ee3623' : '#128ddc', '#809451'],
            lamp: [hex(p.light), '#80351e'],
            warm: ['#fff2c9', '#80351e'],
            glass: ['#173443', '#802fb5'],
            paint: ['#fff', '#809798'],
            hazard: ['#fff', '#80b741'],
            helipad: ['#fff', '#80c736'],
          };
          ctx.fillStyle = swatches[name][data ? 1 : 0];
          ctx.fillRect(0, 0, size, size);
        }
        ctx.restore();
      }
      if (!glow) {
        const rnd = seeded(21),
          image = ctx.getImageData(0, 0, atlasWidth, atlasHeight);
        for (let i = 0; i < image.data.length; i += 4) {
          const grain = (rnd() - 0.5) * (data ? 7 : 19);
          image.data[i] += grain;
          image.data[i + 1] += grain;
          image.data[i + 2] += grain;
        }
        ctx.putImageData(image, 0, 0);
      }
    },
    atlasWidth / scale,
    atlasHeight / scale,
    data,
  );
}
export const shadowTexture = () =>
  cachedTexture('shadow', (ctx) => {
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, 'rgba(14,10,6,.55)');
    g.addColorStop(0.58, 'rgba(14,10,6,.48)');
    g.addColorStop(1, 'rgba(14,10,6,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  });
