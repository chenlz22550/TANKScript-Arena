import * as THREE from 'three';
import { seeded } from './models/constants';
import { safeMergeGeometries } from './models/geometry';
import { addWind, type Clock } from './terrainDetail';

type Point = [number, number, number];
const tau = 2 * Math.PI;

function surface(points: Point[], triangles: number[], shades: number[]) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points.flat(), 3));
  geometry.setAttribute(
    'color',
    new THREE.Float32BufferAttribute(
      shades.flatMap((c) => [c, c, c]),
      3,
    ),
  );
  geometry.setIndex(triangles);
  geometry.computeVertexNormals();
  return geometry;
}

/** Join closed horizontal contours bottom to top. The footprint winds from +X toward +Z. */
function layers(rows: Point[][], brightness: number[]) {
  const n = rows[0].length,
    last = (rows.length - 1) * n;
  const triangles: number[] = [];
  for (let i = 0; i < last; i++) {
    const j = (i + 1) % n === 0 ? i + 1 - n : i + 1;
    triangles.push(i, i + n, j, j, i + n, j + n);
  }
  for (let i = 1; i < n - 1; i++) triangles.push(0, i, i + 1, last, last + i + 1, last + i);
  return surface(
    rows.flat(),
    triangles,
    rows.flatMap((row, i) => row.map(() => brightness[i])),
  );
}

/** Cut a low-poly sphere into off-centre strata. Every horizontal radius stays <= 1, including at the windward ledge. */
function rock(variant: number) {
  const random = seeded(418 + 31 * variant);
  const sides = 5 + variant;
  const phase = random() * tau;
  const meridians = Array.from({ length: sides }, (_, i) => ({
    angle: ((i + random() * 0.27) * tau) / sides,
    eroded: 0.88 + random() * 0.12,
  }));
  const ledge = -0.35 + variant * 0.27;
  const cuts = [
    [-1, 0.76],
    [ledge, 1],
    [ledge + 0.16, 0.86],
    [1, 0.54],
  ];
  const rows = cuts.map(([height, scale], k) =>
    meridians.map(({ angle, eroded }): Point => {
      const wind = Math.cos(angle - phase);
      const r = scale * eroded * (1 - (1 - wind) * k * 0.034);
      const y = k === 0 ? -1 : height - random() * 0.14 + wind * (k === 3 ? 0.18 : 0.05);
      return [Math.cos(angle) * r, y, Math.sin(angle) * r];
    }),
  );
  return layers(rows, [0.5, 0.86, 0.65, 1.13]);
}

function block(y: number, x: number, z: number, cut: number): Point[] {
  return [
    [-x + cut, y, -z],
    [x - cut, y, -z],
    [x, y, -z + cut],
    [x, y, z - cut],
    [x - cut, y, z],
    [-x + cut, y, z],
    [-x, y, z - cut],
    [-x, y, -z + cut],
  ];
}

function wall() {
  return layers(
    [
      block(0, 0.5, 0.57, 0.09),
      block(0.82, 0.47, 0.37, 0.09),
      block(0.85, 0.5, 0.6, 0.085),
      block(0.97, 0.5, 0.6, 0.085),
      block(1, 0.48, 0.52, 0.07),
    ],
    [0.56, 0.88, 0.62, 1.22, 1.36],
  );
}

function sandbag() {
  const rows = [
    block(-0.106, 0.208, 0.107, 0.04),
    block(-0.06, 0.24, 0.146, 0.06),
    block(0, 0.255, 0.16, 0.07),
    block(0.06, 0.24, 0.146, 0.06),
    block(0.105, 0.205, 0.103, 0.04),
  ];
  // Pinch the tied end, keeping both broad faces flat enough to stack.
  for (const row of rows)
    for (const p of row)
      if (p[0] > 0.2) {
        p[1] *= 0.78;
        p[2] *= 0.88;
      }
  return layers(rows, [0.52, 0.85, 1, 0.93, 1.13]);
}

function foliage() {
  const points: Point[] = [],
    faces: number[] = [],
    tones: number[] = [];
  const random = seeded(634);
  const n = 14;
  for (const [radius, base, height, tone] of [
    [0.55, 0.34, 0.62, 0.72],
    [0.49, 0.62, 0.62, 0.86],
    [0.4, 0.92, 0.6, 1],
    [0.3, 1.21, 0.52, 1.12],
    [0.185, 1.48, 0.44, 1.26],
  ]) {
    const k = points.length;
    const phase = random() * tau;
    points.push([0.05, base + height, -0.025], [0, base + 0.12, 0]);
    tones.push(tone * 1.1, tone * 0.32);
    for (let i = 0; i < n; i++) {
      const a = phase + ((i + random() * 0.2) * tau) / n;
      const r = radius * (i % 2 ? 0.67 : 1) * (0.86 + random() * 0.17);
      points.push([r * Math.cos(a), base + (i % 2 ? 0.11 : -0.06) + random() * 0.08, r * Math.sin(a)]);
      tones.push(tone * (i % 2 ? 0.56 : 1));
      const j = k + 2 + i,
        next = k + 2 + ((i + 1) % n);
      faces.push(k, next, j, k + 1, j, next);
    }
  }
  return surface(points, faces, tones);
}

function reeds() {
  const points: Point[] = [],
    faces: number[] = [],
    tones: number[] = [];
  const random = seeded(137);
  for (let i = 0; i < 9; i++) {
    const a = i * 2.4,
      x = Math.cos(a),
      z = Math.sin(a);
    const r = random() * 0.14,
      h = 0.15 + random() * 0.19,
      w = 0.019;
    const k = points.length;
    points.push(
      [r * x - w * z, 0, r * z + w * x],
      [r * x + w * z, 0, r * z - w * x],
      [(r + 0.04) * x - w * z, 0.55 * h, (r + 0.04) * z + w * x],
      [(r + 0.04) * x + w * z, 0.55 * h, (r + 0.04) * z - w * x],
      [(r + 0.13) * x, h, (r + 0.13) * z],
    );
    faces.push(k, k + 2, k + 1, k + 1, k + 2, k + 3, k + 2, k + 4, k + 3);
    tones.push(0.34, 0.34, 0.8, 0.8, 1.38);
  }
  return surface(points, faces, tones);
}

function tint(geometry: THREE.BufferGeometry, hex: number) {
  const color = new THREE.Color(hex);
  const colors = new THREE.Float32BufferAttribute(new Float32Array(geometry.getAttribute('position').count * 3), 3);
  for (let i = 0; i < colors.count; i++) colors.setXYZ(i, color.r, color.g, color.b);
  geometry.setAttribute('color', colors);
  return geometry;
}

function box(color: number, w: number, h: number, d: number, x: number, y: number, z: number) {
  return tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color);
}

function bridge() {
  const dark = 0x454447,
    steel = 0x989a96;
  return safeMergeGeometries([
    box(0x837663, 0.29, 0.11, 0.25, 0, -0.229, 0),
    box(0x665a4c, 0.19, 0.14, 0.17, 0, -0.14, 0),
    box(dark, 1.05, 0.12, 0.047, 0, -0.055, 0),
    box(0x6e7073, 1.05, 0.026, 0.14, 0, -0.111, 0),
    box(steel, 1.05, 0.033, 0.145, 0, 0.01, 0),
    box(dark, 0.075, 0.31, 0.08, 0, 0.17, 0),
    box(steel, 1.05, 0.065, 0.055, 0, 0.245, 0),
    box(0x393739, 0.095, 0.042, 0.095, 0, 0.32, 0),
  ]);
}

// One instanced steel panel per rail bay. Its local Z half-width scales to each lane.
function bridgeDeck() {
  const parts = [box(0x30333a, 1.05, 0.13, 2, 0, -0.06, 0), box(0x697078, 1.007, 0.014, 1.95, 0, 0.005, 0)];
  for (const side of [-1, 1]) {
    parts.push(
      box(0x44474a, 0.93, 0.009, 0.35, 0, 0.013, side * 0.52),
      box(0xd39032, 0.61, 0.012, 0.057, -0.15, 0.013, side * 0.863),
      box(0x393b41, 0.13, 0.021, 0.059, 0.37, 0.016, side * 0.863),
    );
    for (let j = -2; j <= 2; j++) {
      parts.push(box(0x868784, 0.047, 0.012, 0.32, 0.18 * j, 0.019, side * 0.52));
    }
  }
  return safeMergeGeometries(parts);
}

function hedgehog() {
  const web = box(0x49494a, 0.02, 0.69, 0.072, 0, 0, 0);
  const beam = safeMergeGeometries([web, ...[-1, 1].map((s) => box(0x787674, 0.079, 0.69, 0.016, 0, 0, s * 0.04))]);
  return safeMergeGeometries([
    beam.clone().rotateZ(Math.PI / 4),
    beam.clone().rotateZ(-Math.PI / 4),
    beam.rotateX(Math.PI / 2),
    box(0x8f6241, 0.135, 0.125, 0.124, 0, 0, 0),
  ]).translate(0, 0.272, 0);
}

function supplies() {
  const parts = [box(0x787150, 0.43, 0.27, 0.34, 0.16, 0.135, 0), box(0x99906c, 0.45, 0.049, 0.36, 0.16, 0.275, 0)];
  for (const x of [0.026, 0.294]) parts.push(box(0x46433d, 0.038, 0.307, 0.369, x, 0.154, 0));
  parts.push(box(0xffcc67, 0.105, 0.045, 0.009, 0.16, 0.149, -0.174));
  for (const [r, h, y, color] of [
    [0.136, 0.41, 0.205, 0xa04d2a],
    [0.139, 0.022, 0.4, 0x484442],
    [0.14, 0.027, 0.303, 0xedd193],
    [0.14, 0.027, 0.111, 0x453d37],
    [0.14, 0.017, 0.016, 0x453d37],
  ]) {
    parts.push(tint(new THREE.CylinderGeometry(r, r, h, 10).translate(-0.244, y, 0.012), color));
  }
  return safeMergeGeometries(parts);
}

/** Raised lip around a painted shell hole: steep inside, shallow outside, broken by slumps. */
function crater() {
  const random = seeded(812);
  const n = 20;
  const points: Point[] = [],
    tones: number[] = [],
    faces: number[] = [];
  const profile = [
    [0.66, -0.02, 0.36],
    [0.86, 0.075, 0.95],
    [1.02, 0.095, 1.22],
    [1.42, -0.015, 0.82],
  ];
  const lumps = Array.from({ length: n }, () => 0.55 + random() * 0.75);
  profile.forEach(([r, h, tone], row) => {
    for (let i = 0; i < n; i++) {
      const a = (i * tau) / n;
      const reach = r * (1 + (random() - 0.5) * 0.09);
      points.push([Math.cos(a) * reach, h > 0 ? h * lumps[i] : h, Math.sin(a) * reach]);
      tones.push(tone * (0.9 + random() * 0.2));
      if (!row) continue;
      const j = (i + 1) % n,
        inner = (row - 1) * n,
        outer = row * n;
      faces.push(inner + i, inner + j, outer + i, inner + j, outer + j, outer + i);
    }
  });
  return surface(points, faces, tones);
}

function limb(from: Point, to: Point, r0: number, r1: number, color: number) {
  const a = new THREE.Vector3(...from),
    delta = new THREE.Vector3(...to).sub(a);
  const g = new THREE.CylinderGeometry(r1, r0, delta.length(), 5, 1);
  g.translate(0, delta.length() / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize()));
  return tint(g.translate(a.x, a.y, a.z), color);
}

function deadTree() {
  const random = seeded(2291);
  const parts: THREE.BufferGeometry[] = [];
  function grow(from: Point, direction: THREE.Vector3, length: number, radius: number, depth: number) {
    const end: Point = [from[0] + direction.x * length, from[1] + direction.y * length, from[2] + direction.z * length];
    parts.push(limb(from, end, radius, radius * 0.6, depth ? 0xe8dccd : 0xc7b8a6));
    if (depth === 3) return;
    for (let i = 0; i < (depth ? 2 : 3); i++) {
      const a = random() * tau;
      const next = direction
        .clone()
        .multiplyScalar(0.8)
        .add(new THREE.Vector3(Math.cos(a) * 0.75, 0.2 + random() * 0.25, Math.sin(a) * 0.75))
        .normalize();
      grow(end, next, length * (0.55 + random() * 0.18), radius * 0.6, depth + 1);
    }
  }
  grow([0, -0.03, 0], new THREE.Vector3(0.12, 1, 0.05).normalize(), 0.5, 0.075, 0);
  for (let i = 0; i < 4; i++) {
    const a = (i * tau) / 4 + 0.4;
    parts.push(limb([0, 0.09, 0], [Math.cos(a) * 0.2, -0.02, Math.sin(a) * 0.2], 0.036, 0.015, 0xb5a693));
  }
  return safeMergeGeometries(parts);
}

/** Corner of a shelled building: stepped break line, window gap, exposed bars and fallen blocks. */
function ruin() {
  const random = seeded(6121);
  const parts: THREE.BufferGeometry[] = [];
  const brick = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
    const shade = 0.78 + random() * 0.26;
    const g = new THREE.BoxGeometry(w, h, d).rotateY(yaw).translate(x, y, z);
    parts.push(tint(g, new THREE.Color(shade, shade * 0.98, shade * 0.95).getHex()));
  };
  const course = 0.15;
  [5, 5, 4, 3, 3, 1].forEach((count, row) => {
    for (let i = 0; i < count; i++) {
      if ((row === 2 || row === 3) && i === 1) continue;
      brick(0.225, course - 0.012, 0.13, -0.52 + i * 0.235 + (row % 2) * 0.03, course * (row + 0.5), 0.34);
    }
    for (let i = 0; i < Math.max(1, count - 2); i++)
      brick(0.13, course - 0.012, 0.225, -0.57, course * (row + 0.5), 0.17 - i * 0.235);
  });
  brick(1.24, 0.05, 0.92, 0, 0.012, 0);
  for (let i = 0; i < 9; i++) {
    const s = 0.05 + random() * 0.09;
    brick(s * 1.6, s, s * 1.2, -0.3 + random() * 0.85, s * 0.5 + 0.03, -0.4 + random() * 0.6, random() * 3);
  }
  for (const x of [-0.4, -0.12, 0.2])
    parts.push(limb([x, 0.5, 0.34], [x + 0.05, 0.86 + random() * 0.14, 0.3], 0.011, 0.008, 0x54382a));
  return safeMergeGeometries(parts);
}

function pipes() {
  const parts: THREE.BufferGeometry[] = [];
  const tube = (r: number, length: number, y: number, z: number, color: number) => {
    parts.push(tint(new THREE.CylinderGeometry(r, r, length, 9).rotateZ(Math.PI / 2).translate(0, y, z), color));
    for (const s of [-1, 1]) {
      const flange = new THREE.CylinderGeometry(r * 1.28, r * 1.28, 0.05, 9).rotateZ(Math.PI / 2);
      parts.push(tint(flange.translate((s * length) / 2, y, z), 0x5a5652));
      const bore = new THREE.CircleGeometry(r * 0.8, 9).rotateY((s * Math.PI) / 2);
      parts.push(tint(bore.translate(s * (length / 2 + 0.027), y, z), 0x14110f));
    }
  };
  tube(0.125, 1.3, 0.16, -0.16, 0x8c5a3a);
  tube(0.125, 1.2, 0.16, 0.16, 0x7a6f62);
  tube(0.12, 1.25, 0.39, 0, 0x9a6a42);
  for (const x of [-0.42, 0.42]) parts.push(box(0x4a3b2d, 0.09, 0.05, 0.74, x, 0.02, 0));
  return safeMergeGeometries(parts);
}

function crates() {
  const parts: THREE.BufferGeometry[] = [];
  const crate = (w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number) => {
    const pieces = [box(color, w, h, d, 0, h / 2, 0), box(0x3f3a30, w + 0.012, 0.025, d + 0.012, 0, h * 0.8, 0)];
    for (const s of [-1, 1]) pieces.push(box(0x4b4538, 0.026, h + 0.01, d + 0.014, s * w * 0.32, h / 2, 0));
    parts.push(safeMergeGeometries(pieces).rotateY(yaw).translate(x, y, z));
  };
  crate(0.36, 0.17, 0.2, 0, 0, 0, 0.2, 0x5f6440);
  crate(0.3, 0.15, 0.18, 0.03, 0.17, 0.01, -0.25, 0x6d6b46);
  crate(0.28, 0.14, 0.2, -0.32, 0, 0.17, 1.1, 0x76653f);
  for (let i = 0; i < 3; i++)
    parts.push(
      tint(
        new THREE.CylinderGeometry(0.026, 0.026, 0.24, 6)
          .rotateZ(Math.PI / 2)
          .rotateY(0.5 + i * 0.2)
          .translate(0.24 + i * 0.03, 0.026, -0.2 + i * 0.07),
        0xb98d42,
      ),
    );
  return safeMergeGeometries(parts);
}

// Mast with one arm along +X, matching the placement yaw in terrainArt3D.
function lampPost() {
  return safeMergeGeometries([
    box(0x5c5750, 0.2, 0.08, 0.2, 0, 0.04, 0),
    limb([0, 0.06, 0], [0, 1.52, 0], 0.036, 0.022, 0x57585a),
    limb([0, 1.5, 0], [0.42, 1.62, 0], 0.02, 0.015, 0x57585a),
    box(0x3c3e40, 0.2, 0.04, 0.1, 0.47, 1.62, 0),
  ]);
}

function mast() {
  const parts = [box(0x6a645a, 0.36, 0.09, 0.36, 0, 0.045, 0)];
  const span = (y: number) => 0.12 - y * 0.03;
  for (let i = 0; i < 4; i++) {
    const a = (i * tau) / 4 + tau / 8;
    const p = (y: number, k = 0): Point => {
      const b = a + (k * tau) / 4;
      return [Math.cos(b) * span(y), y, Math.sin(b) * span(y)];
    };
    parts.push(limb(p(0.08), p(2.5), 0.016, 0.012, 0x6d7072));
    for (let k = 0; k < 6; k++) parts.push(limb(p(0.1 + k * 0.4), p(0.5 + k * 0.4, 1), 0.008, 0.008, 0x808285));
  }
  parts.push(limb([0, 2.45, 0], [0, 3, 0], 0.014, 0.006, 0x8d8f92));
  parts.push(
    tint(new THREE.CylinderGeometry(0.13, 0.05, 0.05, 10).rotateX(Math.PI / 2).translate(0, 2.1, 0.13), 0xb7b2a4),
  );
  return safeMergeGeometries(parts);
}

const shapes = {
  crater,
  deadTree,
  ruin,
  pipes,
  crates,
  lampPost,
  mast,
  lampGlow: () => new THREE.BoxGeometry(0.25, 0.026, 0.15).translate(0.47, 1.612, 0),
  beacon: () => new THREE.SphereGeometry(0.045, 8, 6).translate(0, 3.02, 0),
  ridge: () => rock(0),
  outcrop: () => rock(1),
  ledge: () => rock(2),
  wall,
  sandbag,
  foliage,
  reeds,
  trunk: () =>
    new THREE.LatheGeometry(
      [new THREE.Vector2(0.124, 0), new THREE.Vector2(0.075, 0.13), new THREE.Vector2(0.041, 0.74)],
      6,
    ),
  bridge,
  bridgeDeck,
  marking: () => new THREE.BoxGeometry(0.98, 0.014, 0.124),
  reflector: () => new THREE.BoxGeometry(0.084, 0.046, 0.084).translate(0, 0.364, 0),
  hedgehog,
  supplies,
};
type Kind = keyof typeof shapes;
type Placement = {
  x: number;
  y: number;
  z: number;
  yaw: number;
  tint: number;
  sx: number;
  sy: number;
  sz: number;
  lean: number;
};

/** One instance batch per template. Both the battle map and inspection stand use the same dimensions. */
export class TerrainProps {
  private batches = new Map<Kind, Placement[]>();
  private random = seeded(2024);

  constructor(private clock: Clock = { value: 0 }) {}

  add(kind: Kind, x: number, y: number, z: number, yaw = 0, tint = 0xffffff, sx = 1, sy = sx, sz = sx, lean = 0) {
    let batch = this.batches.get(kind);
    if (!batch) {
      batch = [];
      this.batches.set(kind, batch);
    }
    batch.push({ x, y, z, yaw, tint, sx, sy, sz, lean });
  }

  rock(x: number, y: number, z: number, yaw: number, sx: number, sy: number, sz: number) {
    const kinds = ['ridge', 'outcrop', 'ledge'] as const;
    const tones = [0x82634a, 0x6f5948, 0x50473f, 0x746458, 0x645447, 0x615048];
    this.add(
      kinds[Math.floor(this.random() * 3)],
      x,
      y,
      z,
      yaw,
      tones[Math.floor(this.random() * tones.length)],
      sx,
      sy,
      sz,
    );
  }

  pine(x: number, y: number, z: number, size: number) {
    const tones = [0x375830, 0x465f38, 0x576635, 0x344c2c, 0x545d3a];
    const yaw = this.random() * tau;
    this.add('trunk', x, y, z, yaw, 0x5c412c, size);
    this.add(
      'foliage',
      x,
      y,
      z,
      yaw,
      tones[Math.floor(this.random() * tones.length)],
      size,
      size,
      size,
      (this.random() - 0.5) * 0.14,
    );
  }

  bridge(x: number, y: number, z: number, yaw: number) {
    this.add('bridge', x, y, z, yaw);
    this.add('reflector', x, y, z, yaw, 0xffb43d);
  }

  lamp(x: number, y: number, z: number, yaw: number) {
    this.add('lampPost', x, y, z, yaw);
    this.add('lampGlow', x, y, z, yaw, 0xffc472);
  }

  mast(x: number, y: number, z: number, yaw: number, color: number) {
    this.add('mast', x, y, z, yaw);
    this.add('beacon', x, y, z, yaw, color);
  }

  bag(x: number, y: number, z: number, angle: number) {
    const tones = [0xad9064, 0x9c8359, 0xb39a72, 0x978057];
    this.add(
      'sandbag',
      x,
      y + 0.104,
      z,
      angle + (this.random() - 0.5) * 0.1,
      tones[Math.floor(this.random() * tones.length)],
      1,
      1,
      1,
      (this.random() - 0.5) * 0.075,
    );
  }

  build() {
    const group = new THREE.Group();
    const dummy = new THREE.Object3D(),
      color = new THREE.Color();
    for (const [kind, items] of this.batches) {
      const geometry = shapes[kind]();
      const steel =
        kind === 'bridge' || kind === 'bridgeDeck' || kind === 'hedgehog' || kind === 'supplies' || kind === 'mast';
      const glow = kind === 'reflector' || kind === 'lampGlow' || kind === 'beacon';
      const material = new THREE.MeshStandardMaterial({
        vertexColors: geometry.hasAttribute('color'),
        flatShading: kind !== 'sandbag',
        roughness: steel ? 0.49 : 0.94,
        metalness: steel ? 0.57 : 0.02,
        envMapIntensity: 0.35,
        side: kind === 'reeds' ? THREE.DoubleSide : THREE.FrontSide,
        emissive: kind === 'reflector' ? 0xf19422 : 0,
        emissiveIntensity: 0.83,
      });
      if (kind === 'foliage' || kind === 'reeds') addWind(material, this.clock, kind === 'reeds' ? 0.55 : 0.022);
      const mesh = new THREE.InstancedMesh(
        geometry,
        // Lamps take their instance color straight into HDR, bright enough to bloom.
        glow && kind !== 'reflector'
          ? new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 3.4, 3.4) })
          : material,
        items.length,
      );
      mesh.name = kind;
      items.forEach((item, i) => {
        dummy.position.set(item.x, item.y, item.z);
        dummy.rotation.set(0, item.yaw, item.lean);
        dummy.scale.set(item.sx, item.sy, item.sz);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        mesh.setColorAt(i, color.setHex(item.tint));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.castShadow = !glow && kind !== 'crater' && kind !== 'reeds' && kind !== 'marking';
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  }
}

/** A cutaway river crossing for the inspection stand. All surfaces use baked vertex colours. */
export function createTerrainDiorama() {
  const props = new TerrainProps(),
    random = seeded(926);
  const bank = (z: number) => 0.2 * Math.sin(1.7 * z) - 0.1 * Math.sin(3.4 * z);
  const ground = 0.4;
  const plinth = layers(
    [
      block(0, 4.38, 2.88, 0.16),
      block(0.08, 4.5, 3, 0.18),
      block(0.14, 4.5, 3, 0.18),
      block(0.15, 4.46, 2.96, 0.17),
      block(0.18, 4.46, 2.96, 0.17),
    ],
    [0.4, 0.95, 0.95, 1.3, 0.85],
  );
  const base = [tint(plinth, 0x4a4440)];
  const sand = new THREE.PlaneGeometry(8.7, 5.7, 128, 80).rotateX(-Math.PI / 2);
  const positions = sand.getAttribute('position'),
    colors: number[] = [];
  const dry = new THREE.Color(0xc59963),
    damp = new THREE.Color(0x777049);
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i),
      z = positions.getZ(i);
    const distance = Math.abs(x - bank(z)) + (random() - 0.5) * 0.09;
    const dryMix = THREE.MathUtils.smoothstep(distance, 0.89, 1.39);
    const h = ground - 0.217 * (1 - dryMix) + (random() - 0.5) * 0.014;
    positions.setY(i, h);
    const shade = 0.84 + random() * 0.26 + 0.08 * Math.sin(x * 5 + z);
    colors.push(...damp.clone().lerp(dry, dryMix).multiplyScalar(shade).toArray());
  }
  sand.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  sand.computeVertexNormals();
  base.push(sand);
  base.push(box(0x4d565c, 4.2, 0.096, 1.67, 0, 0.403, 0));
  for (const side of [-1, 1]) {
    base.push(box(0x977348, 0.085, 0.222, 5.8, 4.39 * side, 0.291, 0));
    base.push(box(0x977348, 8.7, 0.22, 0.055, 0, 0.29, 2.877 * side));
    base.push(box(0xe0d7b4, 4.2, 0.01, 0.035, 0, 0.454, side * 0.7));
    for (let i = 0; i < 4; i++) props.bridge((i - 1.5) * 1.05, 0.45, 0.834 * side, 0);
    for (let i = 0; i < 21; i++) {
      const z = (random() - 0.5) * 5.42;
      if (Math.abs(z) < 1) continue;
      props.add(
        'reeds',
        bank(z) + side * (0.83 + random() * 0.21),
        0.2,
        z,
        random() * tau,
        random() < 0.36 ? 0xc3a668 : 0x607340,
        1.2,
      );
    }
  }
  for (let i = -10; i <= 10; i++) base.push(box(0x363942, 0.013, 0.008, 1.67, i * 0.196, 0.452, 0));
  for (let i = -3; i <= 3; i++) base.push(box(0xffc05a, 0.34, 0.009, 0.043, i * 0.58, 0.457, 0));
  base.push(box(0xbe9865, 2.39, 0.81, 1.4, 2.84, 0.805, 1.91));
  for (const side of [-1, 1]) {
    for (let i = -2; i <= 2; i++)
      props.add('wall', 2.84 + i * 0.49, ground, 1.91 + side * 0.735, 0, 0xb69361, 0.48, 0.847, 0.18);
    for (let i = -1; i <= 1; i++)
      props.add('wall', 2.84 + side * 1.22, ground, 1.91 + i * 0.425, Math.PI / 2, 0xb89769, 0.42, 0.847, 0.18);
  }
  props.pine(2.14, 1.21, 1.84, 0.73);
  props.pine(2.98, 1.21, 2.17, 0.95);
  props.pine(3.62, 1.21, 1.64, 0.66);
  props.pine(-3.6, ground, -0.68, 1.04);
  props.pine(-3.74, ground, -1.75, 0.72);
  props.pine(-2.85, ground, -1.45, 0.87);
  for (const [x, z, r, h] of [
    [-3.45, 1.78, 0.94, 0.72],
    [-2.57, 1.96, 0.96, 0.97],
    [-1.94, 1.62, 0.63, 0.61],
    [-2.68, 1.17, 0.59, 0.51],
    [-3.56, 0.9, 0.65, 0.45],
    [-1.98, 1.07, 0.5, 0.33],
    [-3.33, -2.23, 0.46, 0.23],
  ]) {
    props.rock(x, ground + h * 0.86, z, random() * tau, r, h, r * 0.83);
  }
  for (let i = 0; i < 71; i++) {
    const x = (i % 2 ? 1 : -1) * (1.63 + 2.48 * random()),
      z = (random() - 0.5) * 5.3;
    if ((Math.abs(x) < 2.3 && Math.abs(z) < 1.1) || (x > 0 && Math.abs(z) > 1)) continue;
    const r = 0.055 + random() * 0.132;
    props.rock(x, ground + r * 0.35, z, random() * tau, r, r * 0.5, r * 0.86);
  }
  for (let row = 0; row < 2; row++)
    for (let i = 0; i < 5 - row; i++) {
      const angle = (i - 2 + row * 0.5) * 0.216;
      props.bag(2.83 + Math.sin(angle) * 2.32, ground + row * 0.19, -0.07 - Math.cos(angle) * 2.32, -angle);
    }
  props.add('supplies', 3.49, ground, -1.5, -0.24);
  props.add('hedgehog', 2.35, ground, -1.55, 0.32);
  props.add('hedgehog', -1.94, ground, -1.97, -0.68);
  const group = props.build();
  const tray = new THREE.Mesh(
    safeMergeGeometries(base),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, envMapIntensity: 0.35 }),
  );
  tray.receiveShadow = tray.castShadow = true;
  const river = new THREE.Mesh(
    new THREE.BoxGeometry(2.99, 0.058, 5.69),
    new THREE.MeshStandardMaterial({
      color: 0x39655e,
      roughness: 0.13,
      metalness: 0.31,
      envMapIntensity: 0.35,
      transparent: true,
      opacity: 0.84,
      depthWrite: false,
    }),
  );
  river.position.y = 0.274;
  river.receiveShadow = true;
  group.add(tray, river);
  group.name = 'terrain-diorama';
  return group;
}
