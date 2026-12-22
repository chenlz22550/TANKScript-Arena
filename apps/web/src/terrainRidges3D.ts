import { fbmNoise, MAP_SIZE, TERRAIN, TERRAIN_CONFIGS, type Terrain } from '@tankscript/engine';
import * as THREE from 'three';
import { addSurfaceDetail } from './terrainDetail';

const { MOUNTAIN, HIGHLAND } = TERRAIN;
const plinth = -0.35;
const step = 0.5;
const stride = MAP_SIZE / step + 1;

// Horizontal beds. Heights are relative to the local scarp; setbacks are in tiles.
// Thin recessed beds sit below resistant, lighter ledges. The top is added separately.
const sandstone = [
  [0.035, 0.19, 0x6d594b],
  [0.155, 0.09, 0x79533c],
  [0.29, 0.045, 0x64432f],
  [0.34, 0.018, 0x523826],
  [0.39, 0.118, 0x895c43],
  [0.53, 0.09, 0x946448],
  [0.61, 0.072, 0x986f51],
  [0.68, 0.025, 0x705441],
  [0.7, 0.018, 0x634735],
  [0.73, 0.095, 0xa27554],
  [0.89, 0.045, 0x74523e],
] as const;
const terrace = [
  [0.05, 0.185, 0x805d41],
  [0.26, 0.103, 0xac7854],
  [0.34, 0.055, 0x71452d],
  [0.4, 0.137, 0xc1946a],
  [0.62, 0.078, 0xb6865c],
  [0.77, 0.054, 0x8e6245],
  [0.82, 0.14, 0xe1b486],
  [0.94, 0.14, 0xbc9062],
] as const;

/** A continuous rock shell, built in map coordinates. The caller retains the walkable terrace tops. */
export function createRidges(terrain: ArrayLike<number>, sheet?: THREE.Texture): THREE.Group {
  const group = new THREE.Group();
  group.name = 'canyon';
  const positions: number[] = [],
    colors: number[] = [],
    indices: number[] = [];
  const paint = new THREE.Color();
  const vertex = (x: number, y: number, z: number, color: number, shade: number) => {
    const id = positions.length / 3;
    positions.push(THREE.MathUtils.clamp(x, 0, MAP_SIZE), y, THREE.MathUtils.clamp(z, 0, MAP_SIZE));
    paint.setHex(color).multiplyScalar(shade);
    colors.push(paint.r, paint.g, paint.b);
    return id;
  };
  const kindAt = (x: number, z: number) =>
    x < 0 || z < 0 || x >= MAP_SIZE || z >= MAP_SIZE ? -1 : terrain[Math.floor(z) * MAP_SIZE + Math.floor(x)];

  function build(kind: typeof MOUNTAIN | typeof HIGHLAND) {
    const mountain = kind === MOUNTAIN;
    const beds = mountain ? sandstone : terrace;
    const level = TERRAIN_CONFIGS[kind].elevation;
    // Shared edge columns keep the strata continuous across tile joins and inside corners.
    const columns = new Map<number, number[]>();
    function column(x: number, z: number) {
      const key = (z * stride + x) / step;
      const cached = columns.get(key);
      if (cached) return cached;
      const stack: number[] = [];
      columns.set(key, stack);

      let count = 0,
        nx = 0,
        nz = 0,
        foot = plinth;
      for (const dx of [-1, 1])
        for (const dz of [-1, 1]) {
          const adjacent = kindAt(x + dx * 0.1, z + dz * 0.1);
          if (adjacent === kind) {
            count++;
            nx -= dx;
            nz -= dz;
          } else if (adjacent >= 0 && adjacent !== MOUNTAIN) {
            foot = Math.max(foot, TERRAIN_CONFIGS[adjacent as Terrain].elevation);
          }
        }
      if (!mountain && count === 4) return stack;
      const length = Math.hypot(nx, nz) || 1;
      nx /= length;
      nz /= length;

      // Long folds and oblique fractures run across the crest and continue down the cliff.
      const fold = fbmNoise(x, z, 713, 3, 0.185);
      const bed = fbmNoise(x, z, 751, 2, 0.39);
      const crack =
        1 - THREE.MathUtils.smoothstep(Math.abs(fbmNoise(x + 0.43 * z, z - 0.37 * x, 31, 2, 0.46)), 0.018, 0.14);
      const fault = fbmNoise(x + z * 0.63, z - x * 0.52, 127, 3, 0.22);
      const slip = Math.tanh(fault * 8);
      const fissure = 1 - THREE.MathUtils.smoothstep(Math.abs(fault), 0.016, 0.107);
      const tint = (mountain ? 0.76 : 0.9) * (1 + 0.41 * fold + 0.32 * bed) * (1 - 0.38 * crack) * (1 - 0.49 * fissure);
      const rim = level + (mountain ? 0.41 * fold + 0.165 * bed - 0.18 * crack - 0.24 * fissure : 0);

      if (count === 4) {
        // The lip is lower than the ridge line; broad peaks build up away from the toe.
        let depth = 0;
        for (const dx of [-1.2, 0, 1.2]) for (const dz of [-1.2, 0, 1.2]) if (kindAt(x + dx, z + dz) === kind) depth++;
        // Reserve the tallest silhouettes for the outer massif, away from combat.
        const outer = 1 - THREE.MathUtils.smoothstep(Math.min(x, z, MAP_SIZE - x, MAP_SIZE - z), 4, 15);
        const uplift = (depth / 9) * (0.86 + 0.41 * fold + 0.28 * bed - 0.26 * crack - 0.27 * fissure + outer * 0.57);
        const peak = Math.min(level + 1.1 + outer * 0.94, Math.max(level, rim + uplift));
        const px = x + 0.105 * Math.sin(8.7 * x + 3.3 * z),
          pz = z + 0.105 * Math.cos(4.3 * x - 9.2 * z);
        stack.push(vertex(px, peak, pz, slip > 0.46 ? 0x9c7456 : slip < -0.39 ? 0x806255 : 0x715649, tint));
        return stack;
      }

      stack.push(vertex(x, plinth, z, 0x473226, 0.75));
      // Make the first joint at least as high as both neighbouring ground planes.
      const toe = Math.max(foot, plinth + 0.02);
      stack.push(vertex(x, toe, z, 0x593d2b, 0.73 * tint));
      const width = 0.78 + 0.18 * Math.sin(7.41 * x + 4.7 * z) - 0.24 * crack - 0.24 * fissure;
      // Soften sharp turns in the grid outline as the ledges recede towards the crest.
      const lip = count === 1 ? -0.36 : count === 3 ? 0.16 : -0.155 + 0.125 * bed - 0.041 * fissure;
      for (const [t, projection, color] of beds) {
        const erosion = mountain ? t * (2 - t) * lip : 0;
        const offset = projection * width + erosion * (lip > 0 ? 0.46 : 1);
        const slope = t + t * (1 - t) * (bed * 0.22 + slip * 0.74);
        const y = THREE.MathUtils.lerp(toe, rim, slope);
        stack.push(vertex(x + nx * offset, y, z + nz * offset, color, tint));
      }
      const offset = mountain ? lip : 0;
      stack.push(vertex(x + nx * offset, rim, z + nz * offset, mountain ? 0x88644e : 0xc49b69, tint));
      return stack;
    }

    function cliff(a: number[], b: number[]) {
      for (let j = 1; j < a.length; j++) indices.push(a[j - 1], b[j - 1], b[j], a[j - 1], b[j], a[j]);
    }

    const h = (i: number) => positions[3 * i + 1];
    const exposed = (i: number, j: number) => {
      const next = kindAt(i, j);
      return next !== kind && next !== MOUNTAIN;
    };
    for (let z = 0; z < MAP_SIZE; z++)
      for (let x = 0; x < MAP_SIZE; x++) {
        if (kindAt(x, z) !== kind) continue;
        for (let dz = 0; dz < 1; dz += step)
          for (let dx = 0; dx < 1; dx += step) {
            const u = x + dx,
              v = z + dz;
            const a = column(u, v),
              b = column(u, v + step),
              c = column(u + step, v + step),
              d = column(u + step, v);
            if (dx === 0 && exposed(x - 1, z)) cliff(a, b);
            if (dz + step === 1 && exposed(x, z + 1)) cliff(b, c);
            if (dx + step === 1 && exposed(x + 1, z)) cliff(c, d);
            if (dz === 0 && exposed(x, z - 1)) cliff(d, a);
            if (!mountain) continue;
            const p = a[a.length - 1],
              q = b[b.length - 1],
              r = c[c.length - 1],
              s = d[d.length - 1];
            // Prefer the less abrupt diagonal so adjacent faces form longer plates.
            if (Math.abs(h(p) - h(r)) < Math.abs(h(q) - h(s))) indices.push(p, q, r, p, r, s);
            else indices.push(p, q, s, q, r, s);
          }
      }
  }
  build(MOUNTAIN);
  build(HIGHLAND);
  if (indices.length) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.96,
      metalness: 0.02,
      envMapIntensity: 0.35,
    });
    if (sheet) addSurfaceDetail(material, sheet, true);
    const rock = new THREE.Mesh(geometry, material);
    rock.name = 'stratified-rock';
    rock.castShadow = rock.receiveShadow = true;
    group.add(rock);
  }
  return group;
}
