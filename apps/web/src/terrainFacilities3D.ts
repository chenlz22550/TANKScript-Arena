import { BASE_POSITIONS, MAP_SIZE, TERRAIN_CONFIGS, type Terrain } from '@tankscript/engine';
import * as THREE from 'three';
import { seeded } from './models/constants';
import { Parts, safeMergeGeometries, sharedGeometry } from './models/geometry';
import { armorMaterial } from './models/materials';

const HALF = MAP_SIZE / 2;
const TAU = Math.PI * 2;
const TOP = -0.35;
const sites = [
  { ...BASE_POSITIONS.red, radius: 5.56, paint: '#cf422d' },
  { ...BASE_POSITIONS.blue, radius: 5.56, paint: '#238dcc' },
  { x: HALF, y: HALF, radius: 5.22, paint: '#efae3e' },
];

// One sheet of worn deck panels. Road surfaces sit above it and retain their true footprint.
function apronTexture() {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size * sites.length;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const random = seeded(174);
  sites.forEach(({ paint }, index) => {
    const reactor = index === 2;
    ctx.save();
    ctx.translate((index + 0.5) * size, size / 2);
    ctx.fillStyle = '#303436';
    ctx.fillRect(-256, -256, size, size);
    const arc = (r: number, width: number, color: string, from = 0, to = TAU) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(0, 0, r, from, to);
      ctx.stroke();
    };
    const segments = reactor ? 16 : 20;
    const step = TAU / segments;
    for (let i = 0; i < segments; i++) {
      const shade = ['#8c8476', '#7b7871', '#90897b', '#79756b'][i % 4];
      arc(174, 108, shade, 0.006, step - 0.006);
      arc(241, 17, '#68635a', 0.006, step - 0.006);
      arc(214, 22, paint, 0.012, step - 0.012);
      arc(212, 2, '#e6d7bd', 0.014, step - 0.012);
      for (const r of [143, 192, 241]) {
        ctx.fillStyle = '#433f39';
        ctx.fillRect(r - 1, 4, 3, 3);
      }
      ctx.rotate(step);
    }
    arc(139, 6, '#373d3d');
    arc(147, 2, '#d5c8ab');
    arc(200, 3, '#393831');
    const ticks = reactor ? 72 : 60;
    for (let i = 0; i < ticks; i++) {
      if (reactor) {
        ctx.fillStyle = '#222729';
        ctx.beginPath();
        ctx.moveTo(203, -1);
        ctx.lineTo(225, 7);
        ctx.lineTo(225, 16);
        ctx.lineTo(203, 7);
        ctx.fill();
      }
      ctx.fillStyle = i % 3 ? '#d8cfb8' : '#f0b34d';
      ctx.fillRect(234, -1, i % 3 ? 6 : 14, i % 3 ? 2 : 5);
      ctx.rotate(TAU / ticks);
    }
    // Four inset maintenance lanes with split white chevrons and amber tie-down stripes.
    for (let j = 0; j < 4; j++) {
      ctx.fillStyle = '#45494a';
      ctx.fillRect(151, -24, 45, 48);
      for (const sign of [-1, 1]) {
        ctx.fillStyle = paint;
        ctx.fillRect(153, sign * 30 - 3, 41, 6);
        ctx.strokeStyle = '#e0d7c1';
        ctx.lineWidth = 4;
        for (const x of [161, 177]) {
          ctx.beginPath();
          ctx.moveTo(x, sign * 16);
          ctx.lineTo(x + 9, 0);
          ctx.stroke();
        }
      }
      ctx.rotate(Math.PI / 2);
    }
    ctx.restore();
  });
  const image = ctx.getImageData(0, 0, canvas.width, size);
  for (let i = 0; i < image.data.length; i += 4) {
    const grain = (random() - 0.5) * 25 + (random() < 0.023 ? 29 : 0);
    for (let c = 0; c < 3; c++) image.data[i + c] += grain;
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function apronMarkings() {
  return safeMergeGeometries(
    sites.map(({ x, y, radius }, index) => {
      const disc = new THREE.CircleGeometry(radius, 80).rotateX(-Math.PI / 2).translate(x, 0.008, y);
      const uv = disc.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setX(i, (index + uv.getX(i)) / sites.length);
      return disc;
    }),
  );
}

function supports(terrain: ArrayLike<number>) {
  const p = new Parts();
  for (const { x, y, radius } of sites) {
    const center = terrain[y * MAP_SIZE + x] as Terrain;
    const seat = TERRAIN_CONFIGS[center]?.elevation ?? 0;
    // Fill the step from the exact road height to the lower apron only under the building.
    if (seat > 0) {
      p.cyl('steel', 2.46, 2.75, seat + 0.03, 24, x, seat / 2 - 0.006, y);
      p.cyl(0x3a3937, 2.78, 2.79, 0.035, 24, x, 0.002, y);
    }
    // Recessed service grilles alternating with low marker lights on a beveled rim.
    p.add(new THREE.CylinderGeometry(radius - 0.05, radius + 0.1, 0.048, 80, 1, true), 0x443e37, x, -0.006, y);
    for (let i = 0; i < 16; i++) {
      const a = (i * TAU) / 16;
      const px = x + Math.sin(a) * radius,
        pz = y + Math.cos(a) * radius;
      if (terrain[Math.floor(pz) * MAP_SIZE + Math.floor(px)] !== 0) continue;
      p.box('steel', 0.76, 0.041, 0.29, px, 0.004, pz, 0, a);
      p.box(i % 2 ? 'vent' : 'warm', 0.53, 0.023, 0.114, px, 0.024, pz, 0, a);
    }
  }
  return p.build();
}

// A closed three-step chassis. Chamfers leave clearance for the four diagonal corner locks.
function chassis() {
  const p = new Parts();
  const tier = (w: number, height: number, top: number, color: number) => {
    const r = w / 2,
      d = r - 2.6;
    const shape = new THREE.Shape(
      [
        [-r, -d],
        [-d, -r],
        [d, -r],
        [r, -d],
        [r, d],
        [d, r],
        [-d, r],
        [-r, d],
      ].map(([x, z]) => new THREE.Vector2(x, z)),
    );
    const layer = new THREE.ExtrudeGeometry(shape, {
      depth: height - 0.24,
      bevelThickness: 0.12,
      bevelSize: 0.12,
      bevelSegments: 1,
    });
    p.add(layer.rotateX(-Math.PI / 2), color, HALF, top - height + 0.12, HALF);
  };
  tier(154.38, 0.7, TOP, 0x4e4b47);
  tier(153.45, 2.3, TOP - 0.7, 0x24272b);
  tier(154.2, 0.67, TOP - 3, 0x3a3734);
  return p.build();
}

// One edge and its clockwise corner, repeated four times with the same buffers.
function rim() {
  const p = new Parts();
  for (let i = 0; i < 15; i++) {
    const x = i * 10 - 70;
    const steel = i % 2 ? 0x484c50 : 0x535353;
    p.box(steel, 9.85, 0.115, 1.6, x, TOP + 0.048, 76.05);
    p.box(0x282c2c, 9.7, 0.09, 0.29, x, TOP + 0.104, 75.36);
    p.box('steel', 9.83, 1.99, 0.46, x, -2.2, 76.87);
    p.box(0x252627, 7.97, 0.96, 0.11, x, -2.2, 77.12);
    p.box('vent', 4.36, 0.74, 0.12, x, -2.2, 77.15);
    p.box(0x8c7454, 0.74, 2.85, 0.48, x - 4.52, -2.03, 77.13);
    for (let j = 0; j < 10; j++) {
      const major = j % 5 === 0;
      p.add(
        new THREE.PlaneGeometry(major ? 0.16 : 0.084, major ? 0.79 : 0.38),
        major ? 0xe6ac51 : 0xb3a285,
        x + j - 4.5,
        TOP + 0.124,
        major ? 76.36 : 76.56,
        -Math.PI / 2,
      );
    }
    if (i % 2 === 1) {
      p.box(0x17181a, 2.6, 0.165, 0.67, x, TOP + 0.14, 75.85);
      p.box('warm', 1.91, 0.083, 0.29, x, TOP + 0.237, 75.85);
    }
  }
  const angle = Math.PI / 4;
  p.box(0x4f5151, 3.48, 3.79, 1.03, 75.68, -2.03, 75.68, 0, angle);
  p.box(0x2a2b29, 3.33, 0.34, 1.59, 75.57, -0.233, 75.57, 0, angle);
  p.box('hazard', 2.92, 0.126, 0.86, 75.63, -0.052, 75.63, 0, angle);
  for (const offset of [-0.78, 0.78]) {
    p.cyl(0x888174, 0.143, 0.174, 0.086, 6, 75.1 + offset, -0.031, 75.1 - offset);
  }
  return p.build();
}

export function createFacilities(terrain: ArrayLike<number>): THREE.Group {
  const group = new THREE.Group();
  group.name = 'arena-facilities';
  const metal = armorMaterial('blue', true);
  const frame = new THREE.Mesh(sharedGeometry('map-chassis', chassis), metal);
  const trim = new THREE.InstancedMesh(sharedGeometry('map-rim', rim), metal, 4);
  for (let i = 0; i < 4; i++)
    trim.setMatrixAt(i, new THREE.Matrix4().makeRotationY((i * Math.PI) / 2).setPosition(HALF, 0, HALF));
  const foundations = new THREE.Mesh(supports(terrain), metal);
  const map = apronTexture();
  const paving = new THREE.MeshStandardMaterial({
    map,
    roughness: 0.79,
    metalness: 0.16,
    envMapIntensity: 0.35,
    polygonOffset: true,
    polygonOffsetFactor: -0.6,
    polygonOffsetUnits: -1,
  });
  paving.addEventListener('dispose', () => map.dispose());
  const markings = new THREE.Mesh(sharedGeometry('map-aprons', apronMarkings), paving);
  frame.receiveShadow = trim.receiveShadow = foundations.receiveShadow = markings.receiveShadow = true;
  group.add(frame, trim, foundations, markings);
  return group;
}
