import { createMap, MAP_SIZE, TERRAIN, TERRAIN_CONFIGS, type Terrain } from '@tankscript/engine';
import { expect, it } from 'vitest';
import * as THREE from 'three';
import { surfaceHeight, terrainGeometry } from './terrainArt3D';
import { createRidges } from './terrainRidges3D';
import { disposeObject } from './models/geometry';

it('keeps every walkable cell center at its simulation elevation across banks, roads and plateaus', () => {
  const terrain = createMap();
  const surface = terrainGeometry(terrain);
  const p = surface.getAttribute('position');
  const indices = surface.index!;
  const half = MAP_SIZE / 2;
  let error = 0;
  // Compare the sampler with the actual height of every triangle at its centroid.
  const point = new THREE.Vector3(),
    center = new THREE.Vector3();
  for (let n = 0; n < indices.count; n += 3) {
    center.setScalar(0);
    for (let i = 0; i < 3; i++) center.add(point.fromBufferAttribute(p, indices.getX(n + i)));
    center.divideScalar(3);
    error = Math.max(error, Math.abs(center.y - surfaceHeight(terrain, center.x + half, center.z + half)));
  }
  for (let i = 0; i < terrain.length; i++) {
    if (terrain[i] === TERRAIN.MOUNTAIN) continue;
    const height = surfaceHeight(terrain, (i % MAP_SIZE) + 0.5, Math.floor(i / MAP_SIZE) + 0.5);
    error = Math.max(error, Math.abs(height - TERRAIN_CONFIGS[terrain[i] as Terrain].elevation));
  }
  expect(error).toBeLessThan(0.00001);
  surface.dispose();
});

it('batches rock faces and bounds their overhang along all four edges', () => {
  const terrain = new Uint8Array(MAP_SIZE ** 2);
  const x = 64,
    z = 78;
  terrain[z * MAP_SIZE + x] = TERRAIN.MOUNTAIN;
  const rock = createRidges(terrain);
  expect(rock.children).toHaveLength(1);
  const { min, max } = new THREE.Box3().setFromObject(rock);
  expect(Math.max(x - min.x, z - min.z, max.x - x - 1, max.z - z - 1)).toBeLessThanOrEqual(0.22);
  expect(max.y).toBeGreaterThan(2);
  disposeObject(rock);
});
