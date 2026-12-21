import { BASE_COLLISION_RADIUS } from '@tankscript/engine';
import * as THREE from 'three';
import { type NodeKind, palette, seeded, type TankTeam } from './constants';
import { fitFootprint, mesh, Parts, safeMergeGeometries, sharedGeometry } from './geometry';
import { armorMaterial, contactShadow, sharedMaterial } from './materials';
import type { Surface } from './textures';

const TAU = Math.PI * 2;
const DARK = 0x252b2d;
const FRAME = 0x656d71;
const IVORY = 0xcac2af;
const BRASS = 0xc8893d;
const DECK = 0.66;

type Point = [number, number, number];

// In each radial frame +Z points outward and +X runs along the facade.
function radial(
  count: number,
  build: (angle: number, point: (radius: number, height: number, x?: number) => Point) => void,
  offset = 0,
) {
  for (let i = 0; i < count; i++) {
    const angle = offset + (i * TAU) / count;
    const s = Math.sin(angle),
      c = Math.cos(angle);
    build(angle, (radius, height, x = 0) => [s * radius + c * x, height, c * radius - s * x]);
  }
}

function octagon(p: Parts, finish: Surface, y: number, height: number, top: number, bottom = top) {
  p.cyl(finish, top, bottom, height, 8, 0, y + height / 2, 0, 0, Math.PI / 8);
}

function pipe(p: Parts, points: Point[], thickness: number, finish: Surface = 'steel') {
  const curve = new THREE.CatmullRomCurve3(points.map((point) => new THREE.Vector3(...point)));
  p.add(new THREE.TubeGeometry(curve, points.length * 2, thickness, 6), finish);
}

function hqBase() {
  const p = new Parts();
  octagon(p, 'concrete', 0, 0.14, 2.28, 2.35);
  octagon(p, DARK, 0.14, 0.06, 2.24);
  octagon(p, 'concrete', 0.2, 0.35, 2.04, 2.25);
  octagon(p, 'stripe', 0.55, 0.065, 2.06);
  octagon(p, FRAME, 0.615, DECK - 0.615, 2.08);
  // Four recessed blast doors, guide lights and sloped approach plates.
  radial(4, (a, at) => {
    p.box(DARK, 0.81, 0.52, 0.25, ...at(1.99, 0.38), 0, a);
    p.box('hazard', 0.78, 0.07, 0.27, ...at(1.99, 0.58), 0, a);
    for (const s of [-1, 1]) {
      p.box('steel', 0.28, 0.36, 0.04, ...at(2.11, 0.35, s * 0.15), 0, a);
      p.box('camo', 0.115, 0.53, 0.29, ...at(2, 0.38, s * 0.36), 0, a);
      p.box('warm', 0.048, 0.12, 0.025, ...at(2.15, 0.4, s * 0.36), 0, a);
    }
    for (let i = 0; i < 3; i++) p.box(FRAME, 0.61, 0.017, 0.02, ...at(2.13, 0.26 + i * 0.08), 0, a);
    p.add(new THREE.BoxGeometry(0.64, 0.053, 0.31).rotateX(0.48), 'steel', ...at(2.19, 0.0951), 0, a);
  });

  // Four fortified corner observation posts with a recessed slit and sensor shroud.
  radial(
    4,
    (a, at) => {
      p.cyl('concrete', 0.41, 0.49, 0.29, 8, ...at(1.45, 0.795), 0, a + Math.PI / 8);
      p.cyl(DARK, 0.385, 0.39, 0.105, 8, ...at(1.45, 0.99), 0, a + Math.PI / 8);
      p.box('warm', 0.275, 0.035, 0.022, ...at(1.811, 0.99), 0, a);
      p.cyl('camo', 0.34, 0.45, 0.15, 8, ...at(1.45, 1.1), 0, a + Math.PI / 8);
      p.cyl('stripe', 0.33, 0.35, 0.04, 8, ...at(1.45, 1.19), 0, a + Math.PI / 8);
      p.cyl('steel', 0.13, 0.17, 0.085, 8, ...at(1.45, 1.25));
      p.box(DARK, 0.21, 0.12, 0.2, ...at(1.45, 1.33), 0, a);
      p.box('lamp', 0.12, 0.043, 0.02, ...at(1.55, 1.34), 0, a);
    },
    Math.PI / 4,
  );

  // Armored ventilation bays and access lanes on the two free sides.
  for (const s of [-1, 1]) {
    p.box(DARK, 0.71, 0.074, 0.62, 0, 0.69, s * 1.39);
    p.box('vent', 0.634, 0.058, 0.54, 0, 0.717, s * 1.39);
    for (const x of [-0.44, 0.44]) {
      p.box(BRASS, 0.029, 0.01, 0.79, x, DECK, s * 1.415);
      p.box(IVORY, 0.138, 0.01, 0.029, x, DECK, s * 1.808);
    }
  }
  // West landing deck, east communications gantry.
  const padX = -1.48;
  for (const x of [-0.31, 0.31])
    for (const z of [-0.31, 0.31]) {
      p.cyl('steel', 0.046, 0.068, 0.42, 6, padX + x, 0.86, z);
    }
  p.cyl(DARK, 0.645, 0.54, 0.09, 12, padX, 1.05);
  p.cyl('steel', 0.65, 0.65, 0.045, 24, padX, 1.112);
  p.add(new THREE.CircleGeometry(0.614, 24), 'helipad', padX, 1.137, 0, -Math.PI / 2);
  for (let i = 0; i < 8; i++) {
    const a = ((i + 0.5) * TAU) / 8;
    const x = padX + Math.sin(a) * 0.62,
      z = Math.cos(a) * 0.62;
    p.cyl(FRAME, 0.026, 0.036, 0.08, 6, x, 1.17, z);
    p.cyl('warm', 0.026, 0.026, 0.04, 6, x, 1.23, z);
  }
  p.cyl('camo', 0.32, 0.45, 0.35, 8, 1.42, 0.83);
  p.cyl('stripe', 0.32, 0.32, 0.05, 8, 1.42, 1.03);
  p.cyl('steel', 0.16, 0.22, 0.44, 8, 1.42, 1.27);
  for (const x of [1.25, 1.59]) {
    p.beam(FRAME, 0.052, [x, 1.04, -0.17], [2.84 - x, 1.48, -0.17]);
    p.beam(FRAME, 0.052, [x, 1.04, 0.17], [2.84 - x, 1.48, 0.17]);
  }
  p.box(DARK, 0.49, 0.07, 0.49, 1.42, 1.49);
  return p.build();
}

// Local origin is the foot of the command tower, also its collapse pivot.
function commandTower() {
  const p = new Parts();
  octagon(p, 'concrete', 0, 0.31, 0.88, 0.96);
  octagon(p, 'camo', 0.31, 0.62, 0.75, 0.86);
  octagon(p, 'stripe', 0.93, 0.095, 0.89, 0.79);
  octagon(p, DARK, 1.025, 0.05, 0.9);
  octagon(p, 'glass', 1.075, 0.25, 0.875, 0.84);
  octagon(p, 'steel', 1.325, 0.075, 0.95);
  octagon(p, 'camo', 1.4, 0.095, 0.88, 0.94);
  radial(8, (a, at) => {
    for (const x of [-0.19, 0, 0.19]) {
      p.box('warm', 0.156, 0.063, 0.018, ...at(0.8, 1.18, x), 0, a);
      p.box(FRAME, 0.024, 0.245, 0.035, ...at(0.805, 1.2, x + 0.094), 0, a);
    }
    p.box('steel', 0.595, 0.021, 0.024, ...at(0.775, 1.6), 0, a);
    for (const s of [-1, 1]) p.box('steel', 0.023, 0.12, 0.024, ...at(0.775, 1.55, 0.27 * s), 0, a);
  });
  radial(4, (a, at) => {
    p.box(DARK, 0.575, 0.59, 0.15, ...at(0.73, 0.615), 0, a);
    p.box('stripe', 0.45, 0.395, 0.13, ...at(0.765, 0.695), 0, a);
    p.box('hazard', 0.455, 0.078, 0.035, ...at(0.8, 0.403), 0, a);
    for (const s of [-1, 1]) {
      p.beam(IVORY, 0.042, at(0.84, 0.755), at(0.84, 0.656, 0.13 * s));
      p.box('concrete', 0.096, 0.655, 0.12, ...at(0.767, 0.62, 0.29 * s), 0, a);
    }
  });
  radial(
    4,
    (a, at) => {
      p.box(DARK, 0.51, 0.58, 0.13, ...at(0.72, 0.615), 0, a);
      for (let j = 0; j < 6; j++) p.box(FRAME, 0.315, 0.035, 0.065, ...at(0.79, 0.42 + j * 0.077), 0, a);
      for (const s of [-1, 1]) {
        pipe(
          p,
          [
            at(0.788, 0.22, 0.219 * s),
            at(0.865, 0.31, 0.219 * s),
            at(0.82, 0.82, 0.219 * s),
            at(0.72, 0.93, 0.219 * s),
          ],
          0.038,
        );
      }
      p.cyl(DARK, 0.06, 0.06, 0.158, 8, ...at(0.81, 1.554));
    },
    Math.PI / 4,
  );
  for (const s of [-1, 1]) {
    p.cyl('steel', 0.012, 0.033, 0.45, 6, 0.496 * s, 1.707, 0.626);
    p.cyl(IVORY, 0.009, 0.015, 0.285, 6, 0.496 * s, 2.07, 0.626);
  }
  return p.build();
}

function commandArray() {
  const p = new Parts();
  p.cyl('steel', 0.2, 0.3, 0.14, 10, 0, 0.07);
  p.cyl('stripe', 0.185, 0.185, 0.052, 10, 0, 0.16);
  p.cyl(FRAME, 0.082, 0.105, 0.39, 8, 0, 0.34);
  for (const side of [-1, 1]) p.beam('steel', 0.052, [0, 0.225, 0], [0.42 * side, 0.5, 0]);
  const tilt = 0.23;
  p.box(IVORY, 1.27, 0.475, 0.095, 0, 0.63, 0, tilt);
  for (const s of [-1, 1]) {
    p.box(DARK, 1.213, 0.418, 0.02, 0, 0.63 - 0.012 * s, 0.05 * s, tilt);
    for (let i = -3; i <= 3; i++) p.box(FRAME, 0.012, 0.42, 0.022, i * 0.16, 0.63 - 0.014 * s, 0.061 * s, tilt);
    for (let i = -1; i <= 1; i++)
      p.box(FRAME, 1.2, 0.012, 0.022, 0, 0.63 - 0.014 * s + i * 0.105, 0.061 * s + i * 0.024, tilt);
    p.box('stripe', 0.052, 0.475, 0.11, s * 0.584, 0.63, 0, tilt);
  }
  return p.build();
}

function satelliteDish() {
  const p = new Parts();
  p.cyl(FRAME, 0.07, 0.145, 0.29, 8, 0, 0.145);
  p.cyl(DARK, 0.084, 0.084, 0.24, 8, 0, 0.29, 0, 0, 0, Math.PI / 2);
  const profile = [
    [0, -0.044],
    [0.18, -0.015],
    [0.365, 0.08],
    [0.365, 0.111],
    [0.22, 0.044],
    [0.12, 0.012],
    [0, 0],
  ];
  const dish = new THREE.LatheGeometry(
    profile.map(([r, h]) => new THREE.Vector2(r, h)),
    18,
  );
  const tilt = -0.85;
  p.add(dish, IVORY, 0, 0.34, 0, tilt);
  const point = (x: number, y: number, z: number): Point => [
    x,
    0.34 + y * Math.cos(tilt) - z * Math.sin(tilt),
    z * Math.cos(tilt) + y * Math.sin(tilt),
  ];
  for (let i = 0; i < 3; i++) {
    const a = (i * TAU) / 3;
    p.beam(FRAME, 0.018, point(0.32 * Math.sin(a), 0.085, 0.32 * Math.cos(a)), point(0, 0.375, 0));
  }
  p.cyl('steel', 0.036, 0.048, 0.11, 8, ...point(0, 0.36, 0), tilt);
  return p.build();
}

function rubble() {
  const p = new Parts();
  const random = seeded(1054);
  radial(30, (a, at) => {
    const size = 0.078 + 0.17 * random();
    const stone = new THREE.DodecahedronGeometry(size).scale(1.3, 0.8, 0.96);
    p.add(
      stone,
      random() < 0.48 ? 0x7c7568 : 0x383834,
      ...at(1.02 + random() * 0.69, DECK + size * 0.31),
      random(),
      a,
      random(),
    );
  });
  for (const s of [-1, 1]) {
    p.box('steel', 0.063, 0.087, 1.38, s * 0.61, 1.02, -0.96, -0.46, s * 0.62);
    p.box(DARK, 0.076, 0.65, 0.053, s * 0.96, 0.835, 0.22, -0.51, 0.21, 0.48);
  }
  // Fold the radar mast across the torn roof. Preserve the individual ribs in the charred finish.
  const array = commandArray().rotateX(-0.81).rotateZ(-0.72).translate(-0.47, 1.35, -0.14);
  return safeMergeGeometries([p.build(), array]);
}

export function createHeadquartersModel(team: TankTeam): THREE.Group {
  const group = new THREE.Group();
  group.name = `${team}-hq`;
  const intactGroup = new THREE.Group(),
    wreckGroup = new THREE.Group();
  const armor = armorMaterial(team);
  const base = sharedGeometry('hq-base', hqBase);
  const tower = sharedGeometry('hq-tower', commandTower);
  const radar = mesh(sharedGeometry('hq-array', commandArray), armor, DECK + 1.495);
  radar.name = 'radar';
  const radar2 = mesh(sharedGeometry('hq-dish', satelliteDish), armor, 1.525);
  radar2.name = 'radar2';
  radar2.position.x = 1.42;
  intactGroup.add(mesh(base, armor), mesh(tower, armor, DECK), radar, radar2);
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xffbf4b, emissive: 0xff6915, emissiveIntensity: 1.5 });
  const lamps: THREE.Mesh[] = [];
  radial(
    4,
    (_, at) => {
      const light = new THREE.Mesh(
        sharedGeometry('hq-beacon', () => new THREE.CylinderGeometry(0.039, 0.046, 0.087, 8)),
        lampMat,
      );
      light.position.set(...at(0.81, DECK + 1.67));
      lamps.push(light);
      intactGroup.add(light);
    },
    Math.PI / 4,
  );

  // Reuse both major castings without editing their live material, even when the match is rewound.
  const char = new THREE.MeshStandardMaterial({
    color: 0x4a423a,
    vertexColors: true,
    roughness: 0.94,
    bumpMap: armor.bumpMap,
    bumpScale: 0.02,
  });
  const collapsed = mesh(tower, char, DECK - 0.055);
  collapsed.rotation.set(0.11, -0.18, 0.49);
  collapsed.scale.y = 0.64;
  wreckGroup.add(mesh(base, char), collapsed, mesh(sharedGeometry('hq-rubble', rubble), char));
  wreckGroup.visible = false;
  group.add(intactGroup, wreckGroup, contactShadow(4.81, 4.81));
  fitFootprint(group, BASE_COLLISION_RADIUS, 0.995, true);
  Object.assign(group.userData, {
    team,
    collisionRadius: BASE_COLLISION_RADIUS,
    radar,
    radar2,
    lamps,
    lampMat,
    intactGroup,
    wreckGroup,
    destroyed: false,
  });
  return group;
}

export function setHeadquartersWreck(model: THREE.Group, wrecked: boolean) {
  const data = model.userData;
  data.destroyed = wrecked;
  data.intactGroup.visible = !wrecked;
  data.wreckGroup.visible = wrecked;
}

type Owner = TankTeam | 'neutral';

function foundation(p: Parts, reactor: boolean) {
  const r = reactor ? 2.3 : 1.78;
  octagon(p, DARK, 0, 0.065, r, r + 0.06);
  octagon(p, 'concrete', 0.065, 0.135, r - 0.045, r);
  octagon(p, FRAME, 0.2, 0.035, r - 0.035);
  if (!reactor) {
    radial(
      8,
      (a, at) => {
        p.box(DARK, 0.023, 0.01, 0.675, ...at(0.871, 0.236), 0, a);
        p.box(BRASS, 0.056, 0.012, 0.083, ...at(1.121, 0.236), 0, a);
      },
      Math.PI / 8,
    );
  }
  radial(32, (a, at) => {
    p.box(IVORY, 0.026, 0.009, 0.096, ...at(r * 0.87, 0.236), 0, a);
  });
  if (reactor) {
    octagon(p, 'concrete', 0.235, 0.13, 1.62, 1.67);
    radial(12, (a, at) => {
      p.box(DARK, 0.105, 0.023, 0.61, ...at(1.27, 0.37), 0, a);
      p.box(BRASS, 0.045, 0.017, 0.55, ...at(1.27, 0.383), 0, a);
    });
  }
}

function derrick(p: Parts) {
  // Solve each brace endpoint on the tapered leg so both ends touch at all levels.
  const span = (y: number) => 0.46 - (0.32 * (y - 0.25)) / 2.04;
  const levels = [0.94, 1.41, 1.88, 2.29];
  radial(4, (a, at) => {
    const corner = (y: number, side: number) => at(span(y), y, span(y) * side);
    p.beam('steel', 0.083, corner(0.25, 1), corner(2.29, 1));
    p.box(BRASS, 0.145, 0.16, 0.145, ...corner(0.3, 1));
    levels.forEach((h, i) => {
      p.box(BRASS, span(h) * 2 + 0.095, 0.053, 0.095, ...at(span(h), h), 0, a);
      if (!i) return;
      for (const s of [-1, 1]) p.beam(FRAME, 0.033, corner(h, s), corner(levels[i - 1], -s));
    });
    p.box(BRASS, 0.51, 0.022, 0.027, ...at(0.24, 2.49), 0, a);
    p.box(BRASS, 0.025, 0.165, 0.025, ...at(0.24, 2.42, 0.24));
  });
  p.box('steel', 0.55, 0.075, 0.55, 0, 2.31);
  p.box('hazard', 0.56, 0.054, 0.56, 0, 2.34);
  for (const x of [-0.081, 0.081]) {
    p.cyl(BRASS, 0.132, 0.132, 0.075, 10, x, 2.477, 0, 0, 0, Math.PI / 2);
    p.cyl(DARK, 0.011, 0.011, 1.45, 5, x, 1.61, -0.123);
  }
  p.cyl('steel', 0.044, 0.044, 0.305, 8, 0, 2.477, 0, 0, 0, Math.PI / 2);
  p.cyl(DARK, 0.038, 0.046, 0.35, 6, 0.23, 2.53, 0.23);
  p.cyl('steel', 0.285, 0.34, 0.139, 10, 0, 0.3);

  for (const s of [-1, 1]) {
    const x = 0.903 * s,
      z = 0.282;
    p.cyl(DARK, 0.295, 0.315, 0.078, 12, x, 0.273, z);
    p.cyl(IVORY, 0.28, 0.28, 0.71, 12, x, 0.66, z);
    p.add(new THREE.SphereGeometry(0.28, 12, 4, 0, TAU, 0, Math.PI / 2).scale(1, 0.48, 1), IVORY, x, 1.01, z);
    for (const y of [0.414, 1.01]) p.cyl('steel', 0.293, 0.293, 0.036, 12, x, y, z);
    for (const dx of [-0.061, 0.061]) p.box(FRAME, 0.014, 0.768, 0.018, x + dx, 0.665, -0.014);
    for (let j = 0; j < 7; j++) p.box(FRAME, 0.14, 0.016, 0.03, x, 0.35 + j * 0.109, -0.006);
    pipe(
      p,
      [
        [x, 1.13, z],
        [x, 1.236, z],
        [s * 0.764, 1.266, z],
        [s * 0.43, 1.266, z],
        [s * 0.348, 1.179, z],
        [s * 0.348, 1.1, z],
      ],
      0.039,
      BRASS,
    );
    pipe(
      p,
      [
        [x, 0.474, 0.058],
        [x, 0.474, -0.34],
        [s * 0.724, 0.474, -0.731],
        [s * 0.488, 0.474, -0.79],
      ],
      0.036,
    );
  }
  // Piston pump, ribbed motor and switch cabinet.
  p.box(DARK, 1.24, 0.11, 0.41, 0, 0.284, -0.796);
  p.cyl(BRASS, 0.146, 0.146, 0.503, 10, -0.302, 0.481, -0.797, 0, 0, Math.PI / 2);
  for (const x of [-0.454, -0.382, -0.31, -0.238])
    p.cyl('steel', 0.158, 0.158, 0.026, 10, x, 0.481, -0.797, 0, 0, Math.PI / 2);
  p.box(IVORY, 0.43, 0.41, 0.36, 0.385, 0.544, -0.803);
  p.box('vent', 0.288, 0.169, 0.022, 0.385, 0.469, -0.984);
}

function reactor(p: Parts) {
  p.cyl('steel', 1, 1.163, 0.31, 12, 0, 0.524);
  p.cyl(IVORY, 0.923, 1.035, 0.165, 12, 0, 0.747);
  p.cyl('vent', 0.74, 0.845, 1.39, 12, 0, 1.475);
  p.cyl('steel', 0.957, 0.76, 0.163, 12, 0, 2.17);
  p.cyl(IVORY, 0.812, 0.948, 0.134, 12, 0, 2.391);
  p.cyl(DARK, 0.634, 0.687, 0.07, 12, 0, 2.487);

  const outline = [
    [-0.11, -0.56],
    [0.215, -0.56],
    [0.244, -0.42],
    [0.098, 0.44],
    [0.007, 0.56],
    [-0.194, 0.56],
  ];
  const profile = new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y)));
  radial(12, (a, at) => {
    const fin = new THREE.ExtrudeGeometry(profile, {
      depth: 0.129,
      bevelThickness: 0.019,
      bevelSize: 0.02,
      bevelSegments: 1,
    });
    p.add(fin.translate(0, 0, -0.065).rotateY(-Math.PI / 2), IVORY, ...at(0.832, 1.51), 0, a);
    p.beam('steel', 0.053, at(1.074, 1.104), at(0.923, 1.99));
  });

  // The four field generators converge on the suspended crystal.
  radial(
    4,
    (a, at) => {
      p.box('steel', 0.41, 0.147, 0.388, ...at(1.482, 0.301), 0, a);
      p.box(DARK, 0.37, 0.22, 0.34, ...at(1.483, 0.465), 0, a);
      p.beam('steel', 0.262, at(1.492, 0.53), at(1.31, 2.22));
      p.beam(IVORY, 0.23, at(1.59, 0.49), at(1.441, 2.149));
      p.box('hazard', 0.318, 0.061, 0.367, ...at(1.38, 2.084), 0, a);
      p.beam(DARK, 0.257, at(1.363, 2.103), at(1.222, 2.41));
    },
    Math.PI / 4,
  );
}

// One extra draw for all the elements whose color depends on territory control.
function energyBands(central: boolean) {
  const p = new Parts();
  if (central) {
    p.cyl(0xffffff, 0.86, 0.906, 0.086, 12, 0, 0.882);
    p.cyl(0xffffff, 0.81, 0.82, 0.089, 12, 0, 1.62);
    p.cyl(0xffffff, 0.924, 0.924, 0.073, 12, 0, 2.288);
    p.cyl(0xffffff, 0.45, 0.47, 0.048, 16, 0, 2.54);
    radial(
      4,
      (_, at) => {
        p.beam(0xffffff, 0.067, at(1.699, 0.732), at(1.58, 1.938));
        p.beam(0xffffff, 0.15, at(1.236, 2.395), at(1.135, 2.582));
      },
      Math.PI / 4,
    );
  } else {
    p.cyl(0xffffff, 0.047, 0.062, 0.109, 8, 0.23, 2.75, 0.23);
    p.cyl(0xffffff, 0.29, 0.29, 0.04, 10, 0, 0.391);
    for (const x of [-0.903, 0.903]) p.cyl(0xffffff, 0.285, 0.285, 0.092, 12, x, 0.875, 0.282);
    p.box(0xffffff, 0.158, 0.05, 0.017, 0.357, 0.668, -0.989);
  }
  return p.build();
}

// Broken arcs and four broad index marks keep rotation visible from above.
function captureRing(radius: number) {
  const p = new Parts();
  p.add(new THREE.RingGeometry(radius - 0.049, radius - 0.018, 64), 0xffffff);
  for (let j = 0; j < 4; j++) {
    const a = (j * TAU) / 4;
    p.add(new THREE.RingGeometry(radius, radius + 0.027, 14, 1, a + 0.077, 1.417), 0xffffff);
    p.box(0xffffff, 0.11, 0.082, 0.022, radius * Math.cos(a), radius * Math.sin(a), 0, 0, 0, a);
  }
  return p.build();
}

export function setNodeProgress(model: THREE.Group, progress: number) {
  const data = model.userData;
  data.progress = progress;
  // Limit the inner radius to the outside of the fuel tanks and tower feet.
  data.ring.scale.setScalar(0.88 + 0.12 * Math.min(1, Math.abs(progress) / 100));
}

export function createResourceNodeModel(
  owner: Owner = 'neutral',
  progress = 0,
  kind: NodeKind = 'expansion',
): THREE.Group {
  const group = new THREE.Group();
  group.name = `node-${kind}`;
  const central = kind === 'core';
  const id = central ? 'reactor' : 'mine';
  const color = owner === 'neutral' ? 0xffb546 : palette[owner].light;
  const accent = sharedMaterial(
    `energy-${owner}`,
    () =>
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.69,
        metalness: 0.27,
        roughness: 0.32,
      }),
  );
  const body = sharedGeometry(`${id}-body`, () => {
    const p = new Parts();
    foundation(p, central);
    if (central) reactor(p);
    else derrick(p);
    return p.build();
  });
  const bands = mesh(
    sharedGeometry(`${id}-lights`, () => energyBands(central)),
    accent,
  );
  const ring = mesh(
    sharedGeometry(`${id}-ring`, () => captureRing(central ? 1.98 : 1.526)),
    accent,
    0.265,
  );
  ring.rotation.x = -Math.PI / 2;
  bands.castShadow = ring.castShadow = false;
  const diameter = central ? 5.55 : 4.27;
  group.add(contactShadow(diameter, diameter), mesh(body, armorMaterial('blue', true)), bands, ring);

  // Only the pulse intensity is animated per site. The structural parts and bands stay shared.
  const crystal = new THREE.MeshStandardMaterial({
    color,
    emissive: new THREE.Color(color).multiplyScalar(0.37),
    emissiveIntensity: 1.4,
    metalness: 0.27,
    roughness: 0.18,
    flatShading: true,
  });
  const core = mesh(
    sharedGeometry(`${id}-crystal`, () =>
      central
        ? new THREE.IcosahedronGeometry(0.442).scale(1, 1.22, 1)
        : new THREE.OctahedronGeometry(0.187).scale(1, 1.26, 1),
    ),
    crystal,
    central ? 3.205 : 0.681,
  );
  core.castShadow = false;
  group.add(core);
  if (central) {
    const halo = mesh(
      sharedGeometry('reactor-halo', () => new THREE.TorusGeometry(0.829, 0.029, 5, 36)),
      accent,
      core.position.y,
    );
    const halo2 = mesh(
      sharedGeometry('reactor-halo-inner', () => new THREE.TorusGeometry(0.731, 0.023, 5, 36)),
      accent,
      core.position.y,
    );
    halo.rotation.set(1.027, 0, 0, 'YXZ');
    halo2.rotation.set(2.229, 0.92, 0, 'YXZ');
    halo.castShadow = halo2.castShadow = false;
    group.add(halo, halo2);
    Object.assign(group.userData, { halo, halo2 });
  }
  Object.assign(group.userData, { owner, kind, ring, core });
  setNodeProgress(group, progress);
  return group;
}
