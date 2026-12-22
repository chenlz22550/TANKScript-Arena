import * as THREE from 'three';
import { UNIT_CONFIGS } from '@tankscript/engine';
import { palette, type TankTeam, type TankModelType } from './constants';
import { fitFootprint, mesh, Parts, sharedGeometry, sweptRadius } from './geometry';
import { armorMaterial, contactShadow, runningGearMaterial } from './materials';
import { atlas, type Surface, TREAD_RIB } from './textures';

const halfPi = Math.PI / 2;
const sides = [-1, 1];
const rubber = 0x222427,
  edge = 0x8d9394,
  iron = 0x45494b,
  black = 0x101318,
  ivory = 0xf4e1b4;
const specs = {
  light: { length: 2.08, width: 1.16, track: 0.235, deck: 0.46, wheels: 4, pivot: 0.055, recoil: 0.096 },
  medium: { length: 2.34, width: 1.57, track: 0.31, deck: 0.57, wheels: 5, pivot: -0.035, recoil: 0.175 },
  heavy: { length: 2.66, width: 1.86, track: 0.37, deck: 0.65, wheels: 6, pivot: 0.275, recoil: 0.105 },
};
type Profile = [number, number][];
/** Track pitch in model units. Every loop is stretched slightly to hold a whole number of links. */
const LINK = 0.086;

function tag(g: THREE.BufferGeometry, part: number, side: number, a = 0, b = 0, c = 0) {
  const n = g.getAttribute('position').count;
  const motion = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) motion.set([part * side, a, b, c], i * 4);
  return g.setAttribute('motion', new THREE.BufferAttribute(motion, 4));
}

/** Runs the tread texture around the whole loop. Local X is the width, (Y, Z) the outline. */
function tread(p: Parts, path: Profile, width: number, x: number, side: number) {
  const lengths = path.map(([z, y], i) => {
    const [nz, ny] = path[(i + 1) % path.length];
    return Math.hypot(nz - z, ny - y);
  });
  const total = lengths.reduce((a, b) => a + b);
  const links = Math.round(total / LINK);
  const rim = 0.052;
  const top = Math.max(...path.map(([, y]) => y));
  const midZ = path.reduce((sum, [z]) => sum + z, 0) / path.length,
    midY = path.reduce((sum, [, y]) => sum + y, 0) / path.length;
  const halfZ = Math.max(...path.map(([z]) => Math.abs(z - midZ))),
    halfY = Math.max(...path.map(([, y]) => Math.abs(y - midY)));
  const inner = path.map(([z, y]): [number, number] => [
    midZ + (z - midZ) * (1 - rim / halfZ),
    midY + (y - midY) * (1 - rim / halfY),
  ]);
  const positions: number[] = [],
    uvs: number[] = [];
  const outer = (width / 2) * side;
  // Parts.add insets every tile by 14 px. Express the rib positions in that mapping.
  const size = atlas.track[2];
  const v = (ribs: number) => (16 + ribs * TREAD_RIB - 14) / (size - 28);
  const quad = (points: number[][], coords: number[][], flip: boolean) => {
    for (const i of flip ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3]) {
      positions.push(...points[i]);
      uvs.push(...coords[i]);
    }
  };
  let start = 0;
  path.forEach(([z0, y0], i) => {
    const j = (i + 1) % path.length;
    const [z1, y1] = path[j];
    const [iz0, iy0] = inner[i],
      [iz1, iy1] = inner[j];
    const ribs = (lengths[i] / total) * links;
    // One quad spans at most five ribs, leaving room for the scroll inside the atlas tile.
    const count = Math.ceil(ribs / 5);
    for (let k = 0; k < count; k++) {
      const a = k / count,
        b = (k + 1) / count;
      const first = start + ribs * a;
      const v0 = v(first % 1),
        v1 = v((first % 1) + ribs / count);
      const mix = (from: number, to: number, t: number) => from + (to - from) * t;
      const za = mix(z0, z1, a),
        zb = mix(z0, z1, b),
        ya = mix(y0, y1, a),
        yb = mix(y0, y1, b);
      // The run under the fender and the contact patch are never visible.
      if (Math.abs(y1 - y0) > 1e-6)
        quad(
          [
            [-width / 2, ya, za],
            [width / 2, ya, za],
            [width / 2, yb, zb],
            [-width / 2, yb, zb],
          ],
          [
            [0, v0],
            [1, v0],
            [1, v1],
            [0, v1],
          ],
          false,
        );
      if (Math.min(y0, y1) < top - 1e-6)
        quad(
          [
            [outer, ya, za],
            [outer, mix(iy0, iy1, a), mix(iz0, iz1, a)],
            [outer, mix(iy0, iy1, b), mix(iz0, iz1, b)],
            [outer, yb, zb],
          ],
          [
            [0, v0],
            [0.2, v0],
            [0.2, v1],
            [0, v1],
          ],
          side > 0,
        );
    }
    start += ribs;
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.computeVertexNormals();
  p.add(tag(g, 1, side), 'track', x);
  // Dark backing behind the wheels.
  const backing = new THREE.Shape(inner.map(([z, y]) => new THREE.Vector2(z * -side, y)));
  p.add(new THREE.ShapeGeometry(backing), black, x + outer, 0, 0, 0, side * halfPi);
  if (!p.detail) return;
  // Raised grousers on the sloped runs, where the track is visible in profile.
  path.forEach(([z0, y0], i) => {
    const [z1, y1] = path[(i + 1) % path.length];
    const dz = (z1 - z0) / lengths[i],
      dy = (y1 - y0) / lengths[i];
    if (Math.abs(dy) < 0.2) return;
    const count = Math.max(1, Math.round(lengths[i] / LINK));
    for (let k = 0; k < count; k++) {
      const t = ((k + 0.45) * lengths[i]) / count;
      const tooth = new THREE.BoxGeometry(width * 0.92, 0.022, 0.03);
      p.add(tag(tooth, 3, side, dy, dz), 0x5b544b, x, y0 + dy * t, z0 + dz * t, Math.atan2(-dy, dz));
    }
  });
}
function plate(points: Profile, depth: number, bevel = 0) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  return new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
  }).translate(0, 0, -depth / 2);
}
function turned(points: Profile, n: number) {
  return new THREE.LatheGeometry(
    points.map(([r, y]) => new THREE.Vector2(r, y)),
    n,
  );
}
// A recessed hub and raised rim on the visible side only. The inner face is inside the track.
function wheel(p: Parts, x: number, y: number, z: number, r: number, side: number, end: boolean) {
  const n = p.detail ? 14 : 8;
  const face = -side * halfPi;
  // Bring each part into model space first so its vertices and axle share one frame.
  const add = (g: THREE.BufferGeometry, surface: Surface, dx: number, ry = 0, rz = 0) => {
    p.add(tag(g, 2, side, y, z, 1 / r), surface, x + dx, y, z, 0, ry, rz);
  };
  const tyre: Profile = p.detail
    ? [
        [r * 0.95, -0.044],
        [r, -0.03],
        [r * 0.97, 0.003],
        [r * 0.77, 0.01],
        [r * 0.63, -0.007],
      ]
    : [
        [r, -0.038],
        [r, 0],
        [r * 0.76, 0.009],
        [r * 0.63, -0.007],
      ];
  add(turned(tyre, n), end ? edge : rubber, 0, 0, face);
  add(new THREE.CircleGeometry(r * 0.66, n), 'hub', -side * 0.005, side * halfPi);
  add(new THREE.CircleGeometry(r * 0.202, 6), end ? 'stripe' : edge, side * 0.005, side * halfPi);
  if (!p.detail) return;
  add(new THREE.CylinderGeometry(r * 0.15, r * 0.24, 0.03, 10), end ? 'stripe' : 'steel', side * 0.008, 0, face);
  if (end)
    for (let i = 0; i < 8; i++) {
      // Sprocket teeth, seated in the rim.
      const a = (i * Math.PI * 2) / 8;
      const tooth = new THREE.BoxGeometry(0.026, r * 0.2, r * 0.2).translate(-side * 0.022, r * 1.02, 0).rotateX(a);
      add(tooth, edge, 0);
    }
}

function chassis(type: TankModelType, detail = false) {
  const p = new Parts(detail);
  const { length, width, track, deck, wheels, pivot } = specs[type];
  const light = type === 'light',
    heavy = type === 'heavy';
  const half = length / 2,
    outer = width / 2,
    top = deck * 0.78;
  const spacing = (length - 0.34) / (wheels + 1);
  for (const s of sides) {
    const x = (outer - track / 2) * s;
    // Extrude the YZ outline along X. Front idler and rear drive run higher than the road wheels.
    const path: Profile = [
      [-half + 0.27, 0],
      [half - 0.29, 0],
      [half - 0.04, 0.135],
      [half, top - 0.07],
      [half - 0.095, top],
      [-half + 0.08, top],
      [-half, top - 0.085],
      [-half + 0.035, 0.14],
    ];
    tread(p, path, track, x, s);
    for (let i = 0; i < wheels + 2; i++) {
      const end = i === 0 || i === wheels + 1;
      const r = spacing * (end ? 0.39 : 0.465);
      wheel(p, (outer + 0.012) * s, end ? top * 0.6 : r + 0.025, -half + 0.17 + spacing * i, r, s, end);
    }
    if (light)
      for (const z of [-0.34, 0.34])
        p.add(new THREE.CircleGeometry(0.055, 7), edge, s * (outer + 0.01), top - 0.065, z, 0, s * halfPi);
    // Fender, individual skirt plates and a continuous painted shoulder that remains visible from above.
    p.box('camo', track + 0.045, 0.074, length - 0.14, x, top + 0.017, 0);
    const count = light ? 3 : wheels,
      step = (length - 0.21) / count;
    for (let k = 0; k < count; k++) {
      const z = -half + 0.105 + step * (k + 0.5),
        h = light ? 0.114 : heavy ? 0.244 : 0.206;
      const b = step * 0.47;
      const skirt = plate(
        [
          [-b + 0.035, -h / 2],
          [b - 0.015, -h / 2],
          [b, h / 2],
          [-b, h / 2],
        ],
        k === 0 ? 0.079 : 0.055,
      );
      p.add(skirt, 'camo', s * (outer + 0.036), top + 0.034 - h / 2, z, 0, -halfPi, s * 0.09);
      if (!light) p.box(k === 1 ? 'stripe' : iron, 0.024, 0.044, b * 1.5, s * (outer + 0.072), top - 0.03, z);
    }
    p.box('stripe', track * 0.53, 0.013, length * 0.64, x, top + 0.06, -0.052);
    p.box(black, track * 0.8, 0.094, 0.095, x, top - 0.004, -half + 0.058);
    p.box('warm', track * 0.51, 0.043, 0.016, x, top + 0.005, -half + 0.005);
    p.box('steel', track * 0.72, 0.13, 0.19, x, top + 0.086, half - 0.187);
    p.box('lamp', 0.07, 0.038, 0.018, x, top + 0.083, half - 0.085);
    p.cyl('steel', 0.05, 0.066, 0.16, 6, s * (outer - track - 0.055), deck - 0.086, half - 0.035, halfPi);
    p.add(new THREE.CircleGeometry(0.037, 6), black, s * (outer - track - 0.055), deck - 0.086, half + 0.047);
    if (!heavy) {
      // Raised latch plates and paired ivory identification chevrons on the mudguards.
      p.box(iron, track * 0.91, 0.046, 0.157, x, top + 0.071, half - 0.378);
      for (const z of [-0.055, 0.055])
        p.box(ivory, track * 0.65, 0.012, 0.036, x, top + 0.071, -half + 0.53 + z, 0, -s * 0.32);
    }
    if (heavy) {
      p.cyl(edge, 0.044, 0.065, 0.34, 6, x, 0.275, half + 0.026, 0.18);
      p.box('steel', 0.27, 0.081, 0.15, x, 0.115, half + 0.009, 0.18);
      p.box('hazard', track + 0.02, 0.072, 0.31, x, top + 0.065, -0.68);
      p.cyl(iron, 0.033, 0.033, 1.36, 6, s * (outer - track), deck + 0.016, 0.21, halfPi);
    }
  }
  const bodyWidth = width - track * 1.74;
  const nose = -half - 0.025;
  const rise = light ? 0.62 : 0.46;
  p.add(
    plate(
      [
        [nose, 0.245],
        [nose + rise, deck],
        [half - 0.34, deck],
        [half - 0.082, deck - 0.047],
        [half - 0.049, 0.195],
        [half - 0.23, 0.13],
        [nose + 0.245, 0.13],
      ],
      bodyWidth,
      0.018,
    ),
    'camo',
    0,
    0,
    0,
    0,
    -halfPi,
  );
  const slope = -Math.atan2(deck - 0.245, rise);
  if (!heavy) {
    p.box(
      'stripe',
      bodyWidth * 0.27,
      0.012,
      Math.hypot(deck - 0.245, rise),
      0,
      (deck + 0.245) * 0.5 + 0.024,
      nose + rise * 0.5,
      slope,
    );
    p.box(iron, 0.23, 0.088, 0.15, 0, deck + 0.02, nose + rise + 0.061);
    p.box('glass', 0.186, 0.045, 0.027, 0, deck + 0.052, nose + rise - 0.016);
    for (const s of sides) p.box('steel', 0.072, 0.055, 0.12, s * bodyWidth * 0.37, 0.215, nose + 0.041, -0.36);
    if (!light) {
      for (let j = 0; j < 2; j++)
        for (let i = 0; i < 5; i++) {
          const t = 0.28 + j * 0.42;
          p.box(
            i === 2 ? 'stripe' : 'camo',
            0.182,
            0.074,
            0.223,
            (i - 2) * 0.202 + (j - 0.5) * 0.046,
            0.29 + (deck - 0.245) * t,
            nose + rise * t,
            slope,
          );
        }
    }
  }
  p.box('vent', bodyWidth * 0.8, 0.04, 0.36, 0, deck + 0.018, half - 0.27, 0.12);
  for (const s of sides) p.box(edge, 0.021, 0.04, 0.35, s * bodyWidth * 0.36, deck + 0.025, half - 0.27, 0.12);
  p.cyl('steel', bodyWidth * 0.413, bodyWidth * 0.46, 0.09, 12, 0, deck + 0.052, pivot);
  if (detail) stowage(p, type, bodyWidth, top);
  return p;
}

/** Fittings that only read at close range: tow cable, spare links, tool boxes, bolts, grab rails and welds. */
function stowage(p: Parts, type: TankModelType, bodyWidth: number, top: number) {
  const { length, width, track, deck, pivot } = specs[type];
  const half = length / 2;
  const heavy = type === 'heavy';
  const inner = width / 2 - track;
  const bolt = (x: number, y: number, z: number, rx = 0, rz = 0) =>
    p.add(new THREE.ConeGeometry(0.014, 0.012, 5, 1, true), edge, x, y, z, rx, 0, rz);
  for (const s of sides) {
    const x = s * (width / 2 - track / 2);
    // Bolted fender seams and a tool box with two latches behind the shoulder stripe.
    for (let i = 0; i < 6; i++) bolt(s * (width / 2 - 0.004), top + 0.058, -half + 0.32 + (i * (length - 0.6)) / 5);
    const z = heavy ? 0.52 : half - 0.61;
    p.box('camo', track * 0.76, 0.088, 0.24, x, top + 0.095, z);
    p.box(iron, track * 0.8, 0.012, 0.25, x, top + 0.142, z);
    for (const dz of [-0.07, 0.07]) p.box(edge, 0.012, 0.038, 0.026, x + s * track * 0.385, top + 0.112, z + dz);
    // Lamp guards.
    for (const dx of [-0.3, 0, 0.3]) p.box(iron, 0.012, 0.09, 0.012, x + dx * track, top - 0.002, -half + 0.004);
    p.box('warm', 0.03, 0.026, 0.016, s * bodyWidth * 0.42, deck - 0.03, half - 0.075);
    // Mud flap behind the drive sprocket.
    p.box(rubber, track * 0.86, 0.12, 0.014, x, top - 0.05, half - 0.034, -0.14);
  }
  // Coiled tow cable along the left flank, ending in two eyes.
  const run = heavy ? 0.42 : 0.5;
  const y = deck + 0.024,
    x = -inner + 0.045;
  const cable = new THREE.CatmullRomCurve3(
    [
      [x, y, pivot - run * 0.4],
      [x + 0.03, y + 0.004, pivot],
      [x, y, pivot + run * 0.5],
      [x + 0.055, y + 0.004, pivot + run],
      [x + 0.2, y, pivot + run + 0.05],
    ].map((v) => new THREE.Vector3().fromArray(v)),
  );
  if (!heavy) p.add(new THREE.TubeGeometry(cable, 18, 0.0125, 5), 0x6d6a62);
  // Spare track links on the rear plate, then the engine deck: hinges, filler caps and lifting eyes.
  for (let i = 0; i < 4; i++) {
    const at = (i - 1.5) * 0.115;
    p.box('track', 0.1, 0.075, 0.03, at, deck * 0.6, half - 0.05, 0.12);
    p.box(edge, 0.03, 0.022, 0.014, at, deck * 0.6, half - 0.03, 0.12);
  }
  const rear = half - 0.47;
  p.box(iron, bodyWidth * 0.76, 0.012, 0.016, 0, deck + 0.026, rear);
  for (const s of sides) {
    p.cyl(iron, 0.036, 0.04, 0.02, 7, s * bodyWidth * 0.31, deck + 0.026, rear - 0.07);
    p.add(new THREE.TorusGeometry(0.022, 0.006, 4, 8, Math.PI), edge, s * bodyWidth * 0.43, deck + 0.018, rear - 0.05);
    for (let i = 0; i < 4; i++) bolt(s * bodyWidth * 0.45, deck + 0.022, pivot - 0.24 + i * 0.16);
  }
  if (!heavy) {
    // Welded splash board ahead of the turret ring.
    for (const s of sides)
      p.beam(
        iron,
        0.024,
        [0, deck + 0.03, pivot - bodyWidth * 0.58],
        [s * bodyWidth * 0.36, deck + 0.03, pivot - bodyWidth * 0.42],
      );
  }
}

/** Ring of bolts around a hatch or cupola. */
function bolts(p: Parts, radius: number, count: number, x: number, y: number, z: number) {
  for (let i = 0; i < count; i++) {
    const a = (i * Math.PI * 2) / count;
    p.add(
      new THREE.ConeGeometry(0.014, 0.012, 5, 1, true),
      edge,
      x + Math.cos(a) * radius,
      y,
      z + Math.sin(a) * radius,
    );
  }
}

function scout(t: Parts, gun: Parts, radar: Parts, muzzles: THREE.Vector3[]) {
  t.add(
    plate(
      [
        [-0.164, -0.381],
        [0.164, -0.381],
        [0.33, -0.07],
        [0.293, 0.224],
        [0.177, 0.315],
        [-0.177, 0.315],
        [-0.293, 0.224],
        [-0.33, -0.07],
      ],
      0.15,
      0.041,
    ),
    'camo',
    0,
    0.105,
    0,
    halfPi,
  );
  t.box('steel', 0.394, 0.159, 0.18, 0, 0.09, -0.331);
  for (const s of sides) {
    t.box('stripe', 0.078, 0.015, 0.459, s * 0.166, 0.226, -0.021, 0, s * 0.29);
    t.box('glass', 0.078, 0.056, 0.148, s * 0.298, 0.161, -0.125, 0, s * 0.38);
    const x = s * 0.109;
    gun.add(
      turned(
        [
          [0.071, 0],
          [0.071, 0.149],
          [0.048, 0.162],
          [0.048, 0.22],
          [0.065, 0.225],
          [0.065, 0.254],
          [0.044, 0.259],
          [0.044, 0.51],
          [0.065, 0.55],
          [0.066, 0.616],
          [0.046, 0.616],
          [0.046, 0.59],
        ],
        gun.detail ? 18 : 8,
      ),
      'steel',
      x,
      0,
      0,
      -halfPi,
    );
    gun.add(new THREE.CircleGeometry(0.046, 8), 'lamp', x, 0, -0.609, 0, Math.PI);
    gun.add(
      new THREE.CylinderGeometry(0.067, 0.067, 0.038, gun.detail ? 18 : 8, 1, true),
      'stripe',
      x,
      0,
      -0.564,
      halfPi,
    );
    muzzles.push(new THREE.Vector3(x, 0, -0.617));
  }
  t.box(iron, 0.16, 0.078, 0.116, 0.017, 0.25, -0.146);
  t.box('lamp', 0.108, 0.041, 0.027, 0.017, 0.259, -0.212);
  t.beam(iron, 0.014, [-0.238, 0.198, 0.175], [-0.302, 0.552, 0.32]);
  t.cyl('steel', 0.094, 0.109, 0.06, 8, 0, 0.237, 0.118);
  radar.box(edge, 0.038, 0.112, 0.038, 0, 0.049, 0);
  radar.add(
    new THREE.TorusGeometry(0.111, 0.017, radar.detail ? 8 : 4, radar.detail ? 28 : 12),
    'steel',
    0,
    0.165,
    0,
    0.3,
  );
  radar.box('lamp', 0.086, 0.042, 0.043, 0, 0.165, 0);
  radar.box(iron, 0.029, 0.127, 0.025, 0, 0.108, 0);
  if (!t.detail) return;
  // Cooling jackets on both emitters, a roof hatch, smoke cups and grab rails.
  for (const s of sides) {
    for (let i = 0; i < 6; i++)
      gun.add(new THREE.CylinderGeometry(0.057, 0.057, 0.009, 14), iron, s * 0.109, 0, -0.29 - i * 0.034, halfPi);
    for (let i = 0; i < 3; i++)
      t.cyl('steel', 0.022, 0.026, 0.09, 5, s * 0.302, 0.2, 0.05 + i * 0.062, -0.5, 0, -s * 0.6);
    t.beam(edge, 0.012, [s * 0.23, 0.225, 0.13], [s * 0.2, 0.225, 0.25]);
    t.box(edge, 0.015, 0.02, 0.1, s * 0.324, 0.115, 0.02);
  }
  gun.box(iron, 0.15, 0.03, 0.05, 0, 0.01, -0.2);
  t.cyl('camo', 0.077, 0.085, 0.022, 9, -0.15, 0.232, -0.06);
  bolts(t, 0.066, 8, -0.15, 0.247, -0.06);
  t.box('vent', 0.21, 0.02, 0.09, 0, 0.226, 0.262);
}

function mainBattle(t: Parts, gun: Parts, muzzles: THREE.Vector3[]) {
  t.add(
    plate(
      [
        [-0.208, -0.51],
        [0.208, -0.51],
        [0.519, -0.074],
        [0.47, 0.36],
        [0.278, 0.471],
        [-0.278, 0.471],
        [-0.47, 0.36],
        [-0.519, -0.074],
      ],
      0.224,
      0.053,
    ),
    'camo',
    0,
    0.139,
    0,
    halfPi,
  );
  t.box(iron, 0.38, 0.24, 0.202, 0, 0.124, -0.488);
  for (const s of sides) {
    t.box('camo', 0.117, 0.214, 0.506, s * 0.445, 0.144, -0.28, 0, s * 0.607, s * 0.18);
    for (const x of [0.254, 0.339]) t.box('stripe', 0.061, 0.014, 0.567, s * x, 0.308, 0.044, 0, s * 0.071);
    t.box('stripe', 0.037, 0.154, 0.286, s * 0.541, 0.139, 0.126, 0, s * 0.116);
    for (let k = 0; k < 3; k++)
      t.cyl('steel', 0.037, 0.043, 0.161, 6, s * 0.546, 0.267, -0.058 + k * 0.089, -0.56, 0, -s * 0.63);
    t.beam(iron, 0.016, [s * 0.353, 0.247, 0.292], [s * 0.426, 0.739, 0.427]);
    t.box('steel', 0.031, 0.133, 0.214, s * 0.317, 0.144, 0.518);
  }
  t.box(iron, 0.671, 0.041, 0.2, 0, 0.057, 0.539);
  for (const y of [0.135, 0.213]) t.box(edge, 0.667, 0.019, 0.022, 0, y, 0.628);
  for (const x of [-0.19, 0, 0.19]) t.box(iron, 0.025, 0.175, 0.024, x, 0.138, 0.619);
  t.cyl('steel', 0.142, 0.164, 0.082, 10, -0.119, 0.342, 0.128);
  t.cyl('camo', 0.123, 0.134, 0.038, 10, -0.119, 0.396, 0.128);
  t.cyl(iron, 0.074, 0.083, 0.116, 8, 0.137, 0.35, 0.182);
  t.box('glass', 0.126, 0.059, 0.123, 0.137, 0.402, 0.171);
  t.box('steel', 0.182, 0.108, 0.141, 0.11, 0.347, -0.185);
  t.box('lamp', 0.131, 0.048, 0.032, 0.11, 0.357, -0.261);
  t.box(ivory, 0.098, 0.013, 0.104, -0.126, 0.312, -0.16, 0, 0.785);
  // Mantlet sleeve, fume extractor, thermal shroud, hollow slotted muzzle brake.
  gun.add(
    turned(
      [
        [0.119, 0],
        [0.119, 0.159],
        [0.078, 0.18],
        [0.072, 0.36],
        [0.098, 0.38],
        [0.098, 0.51],
        [0.062, 0.535],
        [0.062, 0.814],
        [0.094, 0.834],
        [0.094, 0.983],
        [0.054, 0.983],
        [0.054, 0.914],
      ],
      gun.detail ? 24 : 10,
    ),
    'steel',
    0,
    0,
    0,
    -halfPi,
  );
  gun.add(new THREE.CircleGeometry(0.055, 10), black, 0, 0, -0.926, 0, Math.PI);
  gun.add(new THREE.CylinderGeometry(0.1, 0.1, 0.056, gun.detail ? 24 : 10, 1, true), 'stripe', 0, 0, -0.458, halfPi);
  for (const z of [-0.255, -0.757])
    gun.add(new THREE.CylinderGeometry(0.081, 0.081, 0.029, gun.detail ? 24 : 10, 1, true), iron, 0, 0, z, halfPi);
  for (const z of [-0.878, -0.932]) gun.box(black, 0.192, 0.063, 0.029, 0, 0, z);
  muzzles.push(new THREE.Vector3(0, 0, -0.985));
  if (!t.detail) return;
  // Commander's periscope ring and machine gun, turret-roof bolts, stowed rolls and armor seams.
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    t.box('glass', 0.042, 0.03, 0.022, -0.119 + Math.sin(a) * 0.143, 0.392, 0.128 + Math.cos(a) * 0.143, 0, a);
  }
  bolts(t, 0.1, 9, -0.119, 0.42, 0.128);
  t.box(iron, 0.04, 0.05, 0.13, -0.235, 0.44, 0.07);
  t.cyl('steel', 0.012, 0.014, 0.3, 6, -0.235, 0.452, -0.13, halfPi);
  t.box('camo', 0.05, 0.06, 0.07, -0.285, 0.43, 0.09);
  t.cyl(0x8d7b56, 0.041, 0.041, 0.24, 7, -0.16, 0.12, 0.577, 0, 0, halfPi);
  t.cyl(0x6f6847, 0.045, 0.045, 0.2, 7, 0.13, 0.125, 0.577, 0, 0, halfPi);
  t.box(0x5d6048, 0.12, 0.1, 0.07, 0.27, 0.13, 0.575);
  for (const s of sides) {
    t.beam(edge, 0.014, [s * 0.4, 0.29, -0.02], [s * 0.4, 0.29, 0.2]);
    for (let i = 0; i < 4; i++) t.box(edge, 0.016, 0.016, 0.016, s * 0.21, 0.303, -0.33 + i * 0.05);
    for (let i = 0; i < 3; i++) t.box(iron, 0.012, 0.18, 0.012, s * 0.5, 0.15, -0.36 + i * 0.13, 0, s * 0.607);
  }
  for (let i = 0; i < 4; i++) gun.add(new THREE.TorusGeometry(0.064, 0.007, 5, 20), iron, 0, 0, -0.58 - i * 0.045);
}

function launcher(hull: Parts, t: Parts, gun: Parts, radar: Parts, muzzles: THREE.Vector3[]) {
  hull.add(
    plate(
      [
        [-1.27, 0.42],
        [-1.017, 0.846],
        [-0.54, 0.846],
        [-0.465, 0.549],
      ],
      1.06,
      0.033,
    ),
    'camo',
    0,
    0,
    0,
    0,
    -halfPi,
  );
  hull.box(iron, 1.45, 0.121, 0.11, 0, 0.273, -1.317);
  for (const s of sides) {
    hull.box('glass', 0.447, 0.173, 0.052, s * 0.247, 0.698, -1.149, -0.54);
    hull.box('warm', 0.352, 0.039, 0.021, s * 0.247, 0.697, -1.181, -0.54);
    hull.box('vent', 0.372, 0.025, 0.291, s * 0.247, 0.885, -0.78);
    t.box('camo', 0.149, 0.37, 0.68, s * 0.551, 0.207, 0.044);
    t.cyl('steel', 0.141, 0.141, 0.115, 8, s * 0.606, 0.28, 0.03, 0, 0, halfPi);
    t.box('hazard', 0.025, 0.068, 0.492, s * 0.641, 0.105, 0.035);
    gun.box('stripe', 0.115, 0.025, 1.17, s * 0.34, 0.362, 0);
    gun.box('stripe', 0.044, 0.213, 1.14, s * 0.51, 0, 0);
    for (const z of [-0.441, 0.405]) gun.box(edge, 0.049, 0.573, 0.063, s * 0.523, 0, z);
  }
  t.cyl(iron, 0.541, 0.565, 0.135, 12, 0, 0.066, 0);
  // The face plate has true bores. Recessed dark tubes, inset backing and seeker cones remain visible inside.
  const outline: Profile = [
    [-0.5, -0.237],
    [-0.398, -0.338],
    [0.398, -0.338],
    [0.5, -0.237],
    [0.5, 0.237],
    [0.398, 0.338],
    [-0.398, 0.338],
    [-0.5, 0.237],
  ];
  const face = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const x of [-0.307, 0, 0.307])
    for (const y of [-0.153, 0.153]) {
      const hole = new THREE.Path();
      hole.absarc(x, y, 0.128, 0, Math.PI * 2, true);
      face.holes.push(hole);
      gun.add(
        turned(
          [
            [0.124, 0],
            [0.144, 0.017],
            [0.144, 0.049],
            [0.114, 0.049],
            [0.114, -0.104],
          ],
          gun.detail ? 16 : 8,
        ),
        'steel',
        x,
        y,
        -0.604,
        -halfPi,
      );
      gun.add(new THREE.CircleGeometry(0.124, 8), black, x, y, -0.51, 0, Math.PI);
      gun.add(new THREE.CylinderGeometry(0.021, 0.083, 0.089, 8, 1, true), 0xe76c27, x, y, -0.557, -halfPi);
      gun.add(new THREE.CircleGeometry(0.023, 8), 'warm', x, y, -0.603, 0, Math.PI);
      muzzles.push(new THREE.Vector3(x, y, -0.662));
    }
  gun.add(new THREE.ShapeGeometry(face, 4), 'camo', 0, 0, -0.621, 0, Math.PI);
  // Close only the perimeter of the hollow face with a narrow octagonal sleeve.
  for (let i = 0; i < outline.length; i++) {
    const [x, y] = outline[i],
      [ex, ey] = outline[(i + 1) % outline.length];
    const panel = new THREE.PlaneGeometry(Math.hypot(ex - x, ey - y), 0.137)
      .rotateX(halfPi)
      .rotateZ(Math.atan2(ey - y, ex - x));
    gun.add(panel, 'steel', (x + ex) / 2, (y + ey) / 2, -0.553);
  }
  gun.add(plate(outline, 1.085, 0.014), 'camo', 0, 0, 0.046);
  gun.box('vent', 0.789, 0.457, 0.031, 0, 0, 0.608);
  gun.box('hazard', 0.712, 0.074, 0.021, 0, -0.28, 0.613);
  for (const z of [-0.438, 0.412]) gun.box('steel', 0.929, 0.043, 0.054, 0, 0.369, z);
  t.box(iron, 0.222, 0.156, 0.265, 0.666, 0.168, 0.21);
  for (const z of [0.134, 0.284]) t.beam('steel', 0.037, [0.729, 0.16, z], [0.729, 1.168, z]);
  for (let i = 0; i < 4; i++) {
    const y = 0.207 + i * 0.224;
    t.beam(edge, 0.018, [0.729, y, 0.134], [0.729, y + 0.224, 0.284]);
    t.beam(edge, 0.018, [0.729, y, 0.284], [0.729, y + 0.224, 0.134]);
  }
  radar.box(iron, 0.133, 0.112, 0.201, 0, 0, 0);
  radar.box('camo', 0.472, 0.268, 0.081, 0, 0.148, 0, 0.234);
  radar.box('vent', 0.424, 0.215, 0.018, 0, 0.16, -0.05, 0.234);
  radar.box('stripe', 0.409, 0.041, 0.022, 0, 0.17, 0.052, 0.234);
  radar.box('lamp', 0.083, 0.067, 0.067, 0, 0.303, 0.031);
  if (!t.detail) return;
  // Hydraulic elevation rams, cab door frames, launcher ribs and lifting points.
  for (const s of sides) {
    t.beam('steel', 0.052, [s * 0.36, 0.11, -0.28], [s * 0.36, 0.42, -0.02]);
    t.beam(edge, 0.03, [s * 0.36, 0.38, -0.05], [s * 0.36, 0.55, 0.1]);
    hull.box(iron, 0.012, 0.24, 0.2, s * 0.569, 0.62, -0.81);
    hull.box(edge, 0.016, 0.02, 0.07, s * 0.576, 0.62, -0.76);
    hull.box(edge, 0.02, 0.13, 0.085, s * 0.62, 0.78, -0.95, 0, s * 0.3);
    for (let i = 0; i < 5; i++) {
      gun.box(iron, 0.016, 0.42, 0.022, s * 0.525, 0, -0.29 + i * 0.145);
      gun.box(edge, 0.03, 0.016, 0.03, s * 0.22, 0.363, -0.36 + i * 0.18);
    }
    for (let i = 0; i < 6; i++) bolt(hull, s * 0.5, 0.868, -0.99 + i * 0.085);
  }
  for (const y of [-0.153, 0.153])
    for (const x of [-0.307, 0, 0.307]) gun.cyl(black, 0.088, 0.1, 0.04, 8, x, y, 0.624, halfPi);
  hull.box(0x5d6048, 0.3, 0.14, 0.15, 0.32, 0.74, -0.4);
  hull.cyl(0x8d7b56, 0.055, 0.055, 0.36, 7, -0.28, 0.72, -0.4, 0, 0, halfPi);
}
const bolt = (p: Parts, x: number, y: number, z: number) =>
  p.add(new THREE.ConeGeometry(0.014, 0.014, 5, 1, true), edge, x, y, z);

const prototypes = new Map<string, THREE.Group>();
export function clearTankTemplates() {
  prototypes.clear();
}

/** Builds the four assemblies once per level of detail. Teams share the geometry. */
function assemblies(type: TankModelType, detail: boolean) {
  const hull = chassis(type, detail),
    upper = new Parts(detail),
    weapon = new Parts(detail),
    scanner = new Parts(detail),
    muzzles: THREE.Vector3[] = [];
  if (type === 'light') scout(upper, weapon, scanner, muzzles);
  else if (type === 'medium') mainBattle(upper, weapon, muzzles);
  else launcher(hull, upper, weapon, scanner, muzzles);
  return { parts: { chassis: hull, mantlet: upper, weapon, sensor: scanner }, muzzles };
}
const geometryKey = (type: TankModelType, name: string, detail: boolean) => `${type}-${name}${detail ? '-near' : ''}`;

/** Swap every assembly between the battle mesh and the close-up mesh. Draw calls stay the same. */
export function setTankDetail(model: THREE.Object3D, detail: boolean) {
  const data = model.userData;
  if (data.detail === detail) return;
  data.detail = detail;
  model.traverse((item) => {
    if (!(item instanceof THREE.Mesh) || !['chassis', 'mantlet', 'weapon', 'sensor'].includes(item.name)) return;
    item.geometry = sharedGeometry(geometryKey(data.type, item.name, detail), () => {
      throw new Error(`Missing tank geometry ${data.type}-${item.name}`);
    });
  });
}

function template(type: TankModelType, team: TankTeam) {
  const d = specs[type],
    root = new THREE.Group();
  const near = assemblies(type, true),
    far = assemblies(type, false);
  const turret = new THREE.Group(),
    recoil = new THREE.Group(),
    radar = new THREE.Group();
  root.name = `${team}-${type}-tank`;
  turret.name = 'turret';
  turret.position.set(0, d.deck + 0.09, d.pivot);
  recoil.name = 'recoilGroup';
  radar.name = 'radar';
  if (type === 'light') {
    recoil.position.set(0, 0.097, -0.39);
    recoil.scale.z = 1.39;
    radar.position.set(0, 0.261, 0.118);
  } else if (type === 'medium') {
    recoil.position.set(0, 0.133, -0.536);
  } else {
    recoil.position.y = 0.648;
    recoil.rotation.x = (16 * Math.PI) / 180;
    radar.position.set(0.729, 1.138, 0.207);
  }
  function assemble(name: keyof typeof far.parts, metal = false) {
    sharedGeometry(geometryKey(type, name, true), () => near.parts[name].build());
    const m = mesh(
      sharedGeometry(geometryKey(type, name, false), () => far.parts[name].build()),
      armorMaterial(team, metal),
    );
    m.name = name;
    return m;
  }
  root.add(assemble('chassis'), turret, contactShadow(d.width * 1.46, d.length * 1.12));
  turret.add(assemble('mantlet'), recoil);
  recoil.add(assemble('weapon', true));
  if (type !== 'medium') {
    radar.add(assemble('sensor', true));
    turret.add(radar);
  }
  root.userData = {
    type,
    team,
    detail: false,
    accentColor: palette[team].light,
    muzzles: far.muzzles.map((p) => p.toArray()),
    exhaust: [0, d.deck + 0.08, d.length * 0.39],
    // Native dimensions: the scene turns world travel into track and wheel rotation with these.
    gauge: d.width - d.track,
    hullLength: d.length,
    hullWidth: d.width,
  };
  // Both levels share one scale, so the tank never changes size when the camera approaches.
  setTankDetail(root, true);
  const reach = sweptRadius(root);
  setTankDetail(root, false);
  fitFootprint(root, UNIT_CONFIGS[type].radius, 0.96, false, reach);
  return root;
}
export function createTankModel(type: TankModelType, team: TankTeam) {
  const key = type + team;
  let base = prototypes.get(key);
  if (!base) {
    base = template(type, team);
    prototypes.set(key, base);
  }
  // Clone transforms only. Never keep Object3D references in the serializable prototype's userData.
  const model = base.clone();
  // Pitch and roll follow the ground in the hull's own frame.
  model.rotation.order = 'YXZ';
  const recoilGroup = model.getObjectByName('recoilGroup')!;
  const gear = runningGearMaterial(team, LINK);
  (model.getObjectByName('chassis') as THREE.Mesh).material = gear.material;
  Object.assign(model.userData, {
    turret: model.getObjectByName('turret'),
    radar: model.getObjectByName('radar'),
    recoilGroup,
    travel: gear.travel,
    baseY: recoilGroup.position.y,
    baseZ: recoilGroup.position.z,
    recoilDist: specs[type].recoil,
    muzzlePoints: model.userData.muzzles.map((xyz: number[]) => new THREE.Vector3().fromArray(xyz)),
  });
  return model;
}

/** Advance the running gear. Distances are in world units; the shader works in model units. */
export function rollTracks(model: THREE.Object3D, left: number, right: number) {
  const { travel, modelScale } = model.userData;
  travel.x += left / modelScale;
  travel.y += right / modelScale;
}
