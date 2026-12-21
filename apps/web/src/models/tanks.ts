import * as THREE from 'three';
import { UNIT_CONFIGS } from '@tankscript/engine';
import { palette, type TankTeam, type TankModelType } from './constants';
import { fitFootprint, mesh, Parts, sharedGeometry } from './geometry';
import { armorMaterial, contactShadow } from './materials';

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
  const n = 8;
  const face = -side * halfPi;
  p.add(
    turned(
      [
        [r, -0.038],
        [r, 0],
        [r * 0.76, 0.009],
        [r * 0.63, -0.007],
      ],
      n,
    ),
    end ? edge : rubber,
    x,
    y,
    z,
    0,
    0,
    face,
  );
  p.add(new THREE.CircleGeometry(r * 0.66, n), 'hub', x - side * 0.005, y, z, 0, side * halfPi);
  p.add(new THREE.CircleGeometry(r * 0.202, 6), end ? 'stripe' : edge, x + side * 0.005, y, z, 0, side * halfPi);
}

function chassis(type: TankModelType) {
  const p = new Parts();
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
    const belt = plate(path, track).rotateY(-halfPi);
    // Map the tread blocks along the perimeter, including the inclined front and rear sections.
    const uv = belt.getAttribute('uv'),
      pos = belt.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, pos.getX(i) / track + 0.5, pos.getY(i) / top);
    }
    const tread = new THREE.BufferGeometry();
    tread.copy(belt);
    p.add(tread, 'track', x);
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
  return p;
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
        8,
      ),
      'steel',
      x,
      0,
      0,
      -halfPi,
    );
    gun.add(new THREE.CircleGeometry(0.046, 8), 'lamp', x, 0, -0.609, 0, Math.PI);
    gun.add(new THREE.CylinderGeometry(0.067, 0.067, 0.038, 8, 1, true), 'stripe', x, 0, -0.564, halfPi);
    muzzles.push(new THREE.Vector3(x, 0, -0.617));
  }
  t.box(iron, 0.16, 0.078, 0.116, 0.017, 0.25, -0.146);
  t.box('lamp', 0.108, 0.041, 0.027, 0.017, 0.259, -0.212);
  t.beam(iron, 0.014, [-0.238, 0.198, 0.175], [-0.302, 0.552, 0.32]);
  t.cyl('steel', 0.094, 0.109, 0.06, 8, 0, 0.237, 0.118);
  radar.box(edge, 0.038, 0.112, 0.038, 0, 0.049, 0);
  radar.add(new THREE.TorusGeometry(0.111, 0.017, 4, 12), 'steel', 0, 0.165, 0, 0.3);
  radar.box('lamp', 0.086, 0.042, 0.043, 0, 0.165, 0);
  radar.box(iron, 0.029, 0.127, 0.025, 0, 0.108, 0);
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
      10,
    ),
    'steel',
    0,
    0,
    0,
    -halfPi,
  );
  gun.add(new THREE.CircleGeometry(0.055, 10), black, 0, 0, -0.926, 0, Math.PI);
  gun.add(new THREE.CylinderGeometry(0.099, 0.099, 0.056, 10, 1, true), 'stripe', 0, 0, -0.458, halfPi);
  for (const z of [-0.255, -0.757])
    gun.add(new THREE.CylinderGeometry(0.081, 0.081, 0.029, 10, 1, true), iron, 0, 0, z, halfPi);
  for (const z of [-0.878, -0.932]) gun.box(black, 0.192, 0.063, 0.029, 0, 0, z);
  muzzles.push(new THREE.Vector3(0, 0, -0.985));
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
          8,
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
}

const prototypes = new Map<string, THREE.Group>();
export function clearTankTemplates() {
  prototypes.clear();
}
function template(type: TankModelType, team: TankTeam) {
  const d = specs[type],
    root = new THREE.Group();
  const hull = chassis(type),
    upper = new Parts(),
    weapon = new Parts(),
    scanner = new Parts(),
    muzzles: THREE.Vector3[] = [];
  const turret = new THREE.Group(),
    recoil = new THREE.Group(),
    radar = new THREE.Group();
  root.name = `${team}-${type}-tank`;
  turret.name = 'turret';
  turret.position.set(0, d.deck + 0.09, d.pivot);
  recoil.name = 'recoilGroup';
  radar.name = 'radar';
  if (type === 'light') {
    scout(upper, weapon, scanner, muzzles);
    recoil.position.set(0, 0.097, -0.39);
    recoil.scale.z = 1.39;
    radar.position.set(0, 0.261, 0.118);
  } else if (type === 'medium') {
    mainBattle(upper, weapon, muzzles);
    recoil.position.set(0, 0.133, -0.536);
  } else {
    launcher(hull, upper, weapon, scanner, muzzles);
    recoil.position.y = 0.648;
    recoil.rotation.x = (16 * Math.PI) / 180;
    radar.position.set(0.729, 1.138, 0.207);
  }
  function assemble(name: string, parts: Parts, metal = false) {
    const m = mesh(
      sharedGeometry(`${type}-${name}`, () => parts.build()),
      armorMaterial(team, metal),
    );
    m.name = name;
    return m;
  }
  root.add(assemble('chassis', hull), turret, contactShadow(d.width * 1.46, d.length * 1.12));
  turret.add(assemble('mantlet', upper), recoil);
  recoil.add(assemble('weapon', weapon, true));
  if (type !== 'medium') {
    radar.add(assemble('sensor', scanner, true));
    turret.add(radar);
  }
  root.userData = {
    type,
    team,
    accentColor: palette[team].light,
    muzzles: muzzles.map((p) => p.toArray()),
    exhaust: [0, d.deck + 0.08, d.length * 0.39],
  };
  fitFootprint(root, UNIT_CONFIGS[type].radius);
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
  const recoilGroup = model.getObjectByName('recoilGroup')!;
  Object.assign(model.userData, {
    turret: model.getObjectByName('turret'),
    radar: model.getObjectByName('radar'),
    recoilGroup,
    baseY: recoilGroup.position.y,
    baseZ: recoilGroup.position.z,
    recoilDist: specs[type].recoil,
    muzzlePoints: model.userData.muzzles.map((xyz: number[]) => new THREE.Vector3().fromArray(xyz)),
  });
  return model;
}
