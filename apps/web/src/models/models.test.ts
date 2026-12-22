import * as THREE from 'three';
import { BASE_COLLISION_RADIUS, UNIT_CONFIGS } from '@tankscript/engine';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as textures from './textures';
import {
  ModelEffects,
  animateWeapon,
  createLaserModel,
  createProjectileModel,
  createHeadquartersModel,
  createResourceNodeModel,
  setHeadquartersWreck,
  setNodeProgress,
  createTankModel,
  setTankDetail,
  rollTracks,
  GroundMarks,
  Wrecks,
  WRECK_LIMIT,
  disposeModelAssets,
  disposeObject,
  footprintRadius,
} from './index';

// Vitest runs in Node. Only replace the CanvasTexture factories, retaining real Three.js geometry and materials.
beforeEach(() => {
  vi.spyOn(textures, 'atlasTexture').mockImplementation(() => new THREE.CanvasTexture());
  vi.spyOn(textures, 'shadowTexture').mockImplementation(() => new THREE.CanvasTexture());
});
afterEach(() => {
  disposeModelAssets();
  vi.restoreAllMocks();
});

function stats(model: THREE.Object3D) {
  let calls = 0,
    tris = 0;
  model.traverseVisible((m) => {
    if (!(m instanceof THREE.Mesh)) return;
    calls += Array.isArray(m.material) ? m.geometry.groups.length : 1;
    tris += (m.geometry.index?.count ?? m.geometry.getAttribute('position').count) / 3;
  });
  return { calls, tris };
}
for (const [type, min, max, ports] of [
  ['light', 1200, 2200, 2],
  ['medium', 1600, 2800, 1],
  ['heavy', 1800, 3200, 6],
] as const) {
  for (const team of ['red', 'blue'] as const)
    it(`${team} ${type} stays grounded and within budget through rotation and recoil`, () => {
      const m = createTankModel(type, team),
        d = m.userData;
      const scale = m.scale.x;
      expect(d.turret.name).toBe('turret');
      expect(d.muzzlePoints.length).toBe(ports);
      expect(d.footprintRadius).toBeLessThanOrEqual(UNIT_CONFIGS[type].radius);
      for (const near of [false, true]) {
        setTankDetail(m, near);
        const { calls, tris } = stats(m);
        expect(calls).toBeLessThanOrEqual(6);
        expect(tris).toBeGreaterThanOrEqual(near ? max : min);
        expect(tris).toBeLessThanOrEqual(near ? 9000 : max);
        expect(m.scale.x).toBe(scale);
        expect(new THREE.Box3().setFromObject(m, true).min.y).toBeCloseTo(0, 5);
        for (let i = 0; i < 24; i++) {
          d.turret.rotation.y = (i * Math.PI) / 12;
          if (d.radar) d.radar.rotation.y = i * 0.61;
          d.recoilGroup.position.z = d.baseZ + (i % 2) * d.recoilDist;
          expect(footprintRadius(m)).toBeLessThanOrEqual(UNIT_CONFIGS[type].radius);
        }
      }
    });
}
it('keeps shared buffers and materials alive until the pool is released', () => {
  const a = createTankModel('medium', 'red'),
    b = createTankModel('medium', 'red');
  const ma = a.getObjectByName('mantlet') as THREE.Mesh,
    mb = b.getObjectByName('mantlet') as THREE.Mesh;
  // Tracks roll independently, so each chassis owns its material but still shares the geometry.
  const ha = a.getObjectByName('chassis') as THREE.Mesh<THREE.BufferGeometry, THREE.Material>,
    hb = b.getObjectByName('chassis') as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
  expect(ha.geometry).toBe(hb.geometry);
  expect(ha.material).not.toBe(hb.material);
  expect(ha.material.customProgramCacheKey()).toBe(hb.material.customProgramCacheKey());
  const running = vi.spyOn(ha.material, 'dispose');
  expect(a.userData.turret).not.toBe(b.userData.turret);
  expect(ma.geometry).toBe(mb.geometry);
  expect(ma.material).toBe(mb.material);
  const geometry = vi.spyOn(ma.geometry, 'dispose'),
    material = vi.spyOn(ma.material as THREE.Material, 'dispose');
  disposeObject(a);
  disposeObject(b);
  expect(running).toHaveBeenCalledTimes(1);
  expect(geometry).not.toHaveBeenCalled();
  expect(material).not.toHaveBeenCalled();
  disposeModelAssets();
  expect(geometry).toHaveBeenCalledTimes(1);
  expect(material).toHaveBeenCalledTimes(1);
});

it('isolates HQ damage, warning lamps and ownership across destruction and restart', () => {
  const red = createHeadquartersModel('red'),
    blue = createHeadquartersModel('blue');
  const resource = createResourceNodeModel('red', 45, 'core');
  const lamp = blue.userData.lampMat,
    color = resource.userData.core.material.color.clone();
  expect(red.userData.lampMat).not.toBe(lamp);
  for (const destroyed of [false, true, false]) {
    setHeadquartersWreck(red, destroyed);
    expect(red.userData.intactGroup.visible).toBe(!destroyed);
    expect(red.userData.wreckGroup.visible).toBe(destroyed);
    expect(blue.userData.intactGroup.visible).toBe(true);
    expect(resource.userData.core.material.color).toEqual(color);
    expect(stats(red).calls).toBeLessThanOrEqual(12);
    expect(new THREE.Box3().setFromObject(red, true).min.y).toBeCloseTo(0, 5);
    for (let i = 0; i < 20; i++) {
      red.userData.radar.rotation.y = i * 0.47;
      red.userData.radar2.rotation.y = -i * 0.61;
      expect(footprintRadius(red)).toBeLessThanOrEqual(BASE_COLLISION_RADIUS);
    }
  }
  disposeObject(red);
  const next = createHeadquartersModel('red');
  expect(next.userData.destroyed).toBe(false);
  expect(next.userData.lampMat).not.toBe(red.userData.lampMat);
  for (const item of [blue, resource, next]) disposeObject(item);
});
it('grounds both node types and scales capture rings symmetrically', () => {
  for (const kind of ['safe', 'expansion', 'flank', 'front', 'core']) {
    const mine = createResourceNodeModel('blue', 0, kind);
    const min = mine.userData.ring.scale.x;
    setNodeProgress(mine, -100);
    expect(mine.userData.ring.scale.x).toBeGreaterThan(min);
    expect(mine.userData.ring.scale.x).toBe(1);
    expect(stats(mine).calls).toBeLessThanOrEqual(12);
    expect(new THREE.Box3().setFromObject(mine, true).min.y).toBeCloseTo(0, 5);
    disposeObject(mine);
  }
});

it('recoils only the weapon, flashes briefly at its muzzle and throttles smoke', () => {
  const scene = new THREE.Scene();
  const effects = new ModelEffects(scene);
  for (const type of ['light', 'medium', 'heavy'] as const) {
    const tank = createTankModel(type, 'blue');
    scene.add(tank);
    const d = tank.userData;
    const rest = d.turret.position.clone();
    const flashes = scene.getObjectByName('muzzle-flashes') as THREE.InstancedMesh;
    const smoke = scene.getObjectByName('damage-plumes') as THREE.InstancedMesh;
    effects.fire(tank, 100);
    effects.tank(tank, 125, 0.3);
    effects.update(125);
    expect(d.recoilGroup.position.z).toBeGreaterThan(d.baseZ);
    expect(d.turret.position).toEqual(rest);
    expect(flashes.count).toBe(type === 'light' ? 2 : 1);
    expect(smoke.count).toBe(1);
    effects.tank(tank, 340, 0.3);
    effects.update(340);
    expect(d.recoilGroup.position.z).toBe(d.baseZ);
    expect(flashes.count).toBe(0);
    expect(smoke.count).toBe(1);
    tank.visible = false;
    effects.update(350);
    expect(smoke.count).toBe(0);
    disposeObject(tank);
  }
  effects.dispose();
  expect(scene.children).toHaveLength(0);
});

it('seats the twin beams on separate live muzzle points and keeps their fading local to one shot', () => {
  const start = new THREE.Vector3(2, 0.6, 1);
  const end = new THREE.Vector3(8, 0.84, -2);
  const ports = [-0.1, 0.1].map((offset) => start.clone().add(new THREE.Vector3(0, 0, offset)));
  const burst = createLaserModel('red', start, end, ports);
  const next = createLaserModel('red', start, end, ports);
  expect(burst.children.map((m) => m.position)).toEqual(ports);
  animateWeapon(burst, 124, 0.32);
  for (const [i, beam] of burst.children.entries()) {
    const material = (beam as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material;
    const target = new THREE.Vector3(0, 0, -material.uniforms.reach.value)
      .applyQuaternion(beam.quaternion)
      .add(beam.position);
    expect(target.distanceTo(end)).toBeLessThan(0.05);
    expect(material.uniforms.intensity.value).toBe(0.32);
    expect(
      (next.children[i] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms.intensity.value,
    ).toBe(1);
  }
  disposeObject(burst);
  disposeObject(next);
});

it('shares projectile bodies across factions, with independent glows and a bounded smoke trail', () => {
  const scene = new THREE.Scene();
  const fx = new ModelEffects(scene);
  for (const kind of ['shell', 'missile'] as const) {
    const a = createProjectileModel(kind, 'blue');
    const b = createProjectileModel(kind, 'red');
    const armor = a.children[0] as THREE.Mesh;
    expect(armor.geometry).toBe((b.children[0] as THREE.Mesh).geometry);
    expect(armor.material).not.toBe((b.children[0] as THREE.Mesh).material);
    expect(stats(a).calls).toBe(2);
    const bounds = new THREE.Box3().setFromObject(armor);
    expect(bounds.min.z).toBeLessThan(-bounds.max.z);
    const light = a.children[1] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const dispose = vi.spyOn(light.material, 'dispose');
    expect(light.position.z).toBeCloseTo(bounds.max.z, 1);
    if (kind === 'missile') {
      const plumes = scene.getObjectByName('damage-plumes') as THREE.InstancedMesh;
      fx.trail(a, 50);
      a.position.z = -2.7;
      fx.trail(a, 100);
      fx.update(110);
      const count = plumes.count;
      expect(count).toBeGreaterThan(1);
      fx.trail(a, 120);
      fx.update(130);
      expect(plumes.count).toBe(count);
      for (let i = 0; i < 100; i++) fx.impact(a.position, 150, 1);
      fx.update(160);
      expect(plumes.count).toBeLessThanOrEqual(plumes.instanceMatrix.count);
      fx.update(1200);
      expect(plumes.count).toBe(0);
    }
    disposeObject(a);
    expect(dispose).toHaveBeenCalledTimes(1);
    disposeObject(b);
  }
  fx.dispose();
});

it('caps wrecks, keeps pooled tank assets alive and hides wrecks outside vision', () => {
  const scene = new THREE.Scene();
  const effects = new ModelEffects(scene);
  const wrecks = new Wrecks(effects);
  const survivor = createTankModel('medium', 'red');
  const geometry = vi.spyOn((survivor.getObjectByName('mantlet') as THREE.Mesh).geometry, 'dispose');
  for (let i = 0; i < WRECK_LIMIT + 6; i++) {
    const tank = createTankModel('medium', 'red');
    scene.add(tank);
    wrecks.add(tank, 0);
  }
  expect(wrecks.count).toBe(WRECK_LIMIT);
  wrecks.setVisibility(() => false);
  wrecks.update(1000);
  effects.update(1000);
  expect((scene.getObjectByName('damage-plumes') as THREE.InstancedMesh).count).toBe(0);
  wrecks.setVisibility(() => true);
  wrecks.update(1200);
  effects.update(1200);
  expect((scene.getObjectByName('damage-plumes') as THREE.InstancedMesh).count).toBeGreaterThan(0);
  wrecks.update(60000);
  expect(wrecks.count).toBe(0);
  expect(geometry).not.toHaveBeenCalled();
  effects.dispose();
  expect(scene.children).toHaveLength(0);
});

it('bounds explosions and ground marks, and leaves nothing behind after clearing', () => {
  const scene = new THREE.Scene();
  const effects = new ModelEffects(scene);
  const marks = new GroundMarks(scene);
  const at = new THREE.Vector3(1, 0, 2),
    flat = new THREE.Quaternion();
  for (let i = 0; i < 200; i++) effects.explode(at, 0, 1.7);
  for (let i = 0; i < 5000; i++) {
    marks.print(at, flat, 0.3, 0.4, i, 0.4);
    marks.scorch(at, 2, i);
  }
  effects.update(100);
  const batches = ['damage-plumes', 'debris', 'track-prints', 'scorch-marks'].map(
    (name) => scene.getObjectByName(name) as THREE.InstancedMesh,
  );
  for (const batch of batches) {
    expect(batch.count).toBeGreaterThan(0);
    expect(batch.count).toBeLessThanOrEqual(batch.instanceMatrix.count);
  }
  const lights = scene.children.filter((item) => item instanceof THREE.PointLight);
  expect(lights).toHaveLength(3);
  effects.clear();
  marks.clear();
  for (const batch of batches) expect(batch.count).toBe(0);
  for (const light of lights) expect(light.intensity).toBe(0);
  marks.dispose();
  effects.dispose();
  expect(scene.children).toHaveLength(0);
});

it('tags treads and wheels of both sides for the rolling shader', () => {
  const tank = createTankModel('light', 'blue');
  const motion = (tank.getObjectByName('chassis') as THREE.Mesh).geometry.getAttribute('motion');
  const parts = new Set<number>();
  for (let i = 0; i < motion.count; i++) parts.add(motion.getX(i));
  for (const part of [-2, -1, 0, 1, 2]) expect(parts.has(part)).toBe(true);
  rollTracks(tank, 1, -1);
  expect(tank.userData.travel.x).toBeGreaterThan(0);
  expect(tank.userData.travel.y).toBe(-tank.userData.travel.x);
  disposeObject(tank);
});
