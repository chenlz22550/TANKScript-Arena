import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { atlas, atlasHeight, atlasWidth, type Surface } from './textures';

const geometries = new Map<string, THREE.BufferGeometry>();
export function sharedGeometry(key: string, make: () => THREE.BufferGeometry) {
  let g = geometries.get(key);
  if (!g) {
    g = make();
    g.userData.shared = true;
    geometries.set(key, g);
  }
  return g;
}
export function disposeGeometries() {
  geometries.forEach((g) => g.dispose());
  geometries.clear();
}
export function mesh(geometry: THREE.BufferGeometry, mat: THREE.Material, y = 0) {
  const m = new THREE.Mesh(geometry, mat);
  m.position.y = y;
  m.castShadow = m.receiveShadow = true;
  return m;
}
export function disposeObject(object: THREE.Object3D, keep?: THREE.Material) {
  const owned = new Set<THREE.Material | THREE.BufferGeometry>();
  object.traverse((item) => {
    if (item instanceof THREE.InstancedMesh) item.dispose();
    if (item instanceof THREE.DirectionalLight) item.shadow.dispose();
    const m = item as THREE.Mesh;
    if (m.geometry && !(item instanceof THREE.Sprite) && !m.geometry.userData.shared) owned.add(m.geometry);
    for (const mat of Array.isArray(m.material) ? m.material : [m.material])
      if (mat && mat !== keep && !mat.userData.shared) owned.add(mat);
  });
  owned.forEach((resource) => resource.dispose());
  object.removeFromParent();
}

export function safeMergeGeometries(parts: THREE.BufferGeometry[]) {
  if (!parts.length) throw new Error('Cannot merge empty geometry list');
  const colored = parts.some((g) => g.hasAttribute('color'));
  const normalized = parts.map((source) => {
    const g = source.index ? source.toNonIndexed() : source.clone();
    const count = g.getAttribute('position')?.count;
    if (!count || count % 3 !== 0) throw new Error('Invalid triangle list');
    if (!g.hasAttribute('normal')) g.computeVertexNormals();
    if (!g.hasAttribute('uv')) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    if (colored && !g.hasAttribute('color'))
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
    for (const [key, attr] of Object.entries(g.attributes)) {
      if (!['position', 'normal', 'uv', 'color'].includes(key)) {
        g.deleteAttribute(key);
        continue;
      }
      if (attr.count !== count || attr.itemSize !== (key === 'uv' ? 2 : 3))
        throw new Error(`Invalid geometry attribute ${key}`);
      if (!(attr.array instanceof Float32Array) || attr.normalized) {
        const floats = new Float32Array(count * attr.itemSize);
        for (let i = 0; i < count; i++)
          for (let k = 0; k < attr.itemSize; k++) floats[i * attr.itemSize + k] = attr.getComponent(i, k);
        g.setAttribute(key, new THREE.BufferAttribute(floats, attr.itemSize));
      }
    }
    return g;
  });
  const result = mergeGeometries(normalized);
  if (!result) throw new Error('Model geometry merge failed');
  return result;
}

type Point = [number, number, number];
/** Each part is consumed once. Bake transforms and UV tiles into one mesh per moving assembly. */
export class Parts {
  private parts: THREE.BufferGeometry[] = [];
  add(g: THREE.BufferGeometry, surface: Surface, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const [u, v, size] = atlas[typeof surface === 'number' ? 'paint' : surface];
    const tint = new THREE.Color(typeof surface === 'number' ? surface : 0xffffff);
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z));
    const position = g.getAttribute('position');
    const colors = new Float32Array(position.count * 3);
    if (!g.hasAttribute('uv')) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(position.count * 2), 2));
    const uv = g.getAttribute('uv');
    const inset =
      surface === 'helipad' || surface === 'hub' ? 3 : surface === 'camo' || surface === 'concrete' ? 7 : 14;
    // Extrusions use model-space UVs. Planar projection keeps texel density consistent across facets.
    if (surface === 'camo' || g instanceof THREE.ExtrudeGeometry) {
      const normal = g.getAttribute('normal');
      for (let i = 0; i < uv.count; i++) {
        const a = Math.abs(normal.getX(i)),
          b = Math.abs(normal.getY(i)),
          c = Math.abs(normal.getZ(i));
        const s = a > Math.max(b, c) ? position.getZ(i) : position.getX(i);
        const t = b > Math.max(a, c) ? position.getZ(i) : position.getY(i);
        // Keep camouflage continuous at the joints between small armor plates.
        const centerS = a > Math.max(b, c) ? z : x;
        const centerT = b > Math.max(a, c) ? z : y;
        uv.setXY(
          i,
          0.5 + s * 0.34 - Math.floor(0.5 + centerS * 0.34),
          0.5 + t * 0.34 - Math.floor(0.5 + centerT * 0.34),
        );
      }
    }
    const coord = (t: number) => inset + THREE.MathUtils.clamp(t, 0, 1) * (size - 2 * inset);
    for (let i = 0; i < uv.count; i++) {
      tint.toArray(colors, i * 3);
      uv.setXY(i, (u + coord(uv.getX(i))) / atlasWidth, 1 - (v + size - coord(uv.getY(i))) / atlasHeight);
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.parts.push(g);
  }
  box(s: Surface, w: number, h: number, d: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    this.add(new THREE.BoxGeometry(w, h, d), s, x, y, z, rx, ry, rz);
  }
  cyl(s: Surface, rt: number, rb: number, h: number, segments: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    this.add(new THREE.CylinderGeometry(rt, rb, h, segments), s, x, y, z, rx, ry, rz);
  }
  beam(s: Surface, width: number, start: Point, end: Point) {
    const a = new THREE.Vector3(...start),
      b = new THREE.Vector3(...end),
      delta = b.clone().sub(a);
    const g = new THREE.BoxGeometry(width, delta.length(), width);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize()));
    const mid = a.lerp(b, 0.5);
    this.add(g, s, mid.x, mid.y, mid.z);
  }
  build() {
    return safeMergeGeometries(this.parts);
  }
}

// Work in the parent's frame to ignore the model's position in the arena. An off-centre turret
// can swing farther than a muzzle in its rest pose, so include the entire swept disk when fitting.
function measure(object: THREE.Object3D, sweep: boolean) {
  let max = 0;
  const p = new THREE.Vector3();
  function visit(child: THREE.Object3D, matrix: THREE.Matrix4, offset: number) {
    child.updateMatrix();
    const transform = matrix.clone().multiply(child.matrix);
    if (sweep && (child.name === 'turret' || child.name === 'radar')) {
      offset += Math.hypot(transform.elements[12], transform.elements[14]);
      transform.elements[12] = transform.elements[14] = 0;
    }
    if (child instanceof THREE.Mesh) {
      const pos = child.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(transform);
        max = Math.max(max, offset + Math.hypot(p.x, p.z));
      }
    }
    for (const sub of child.children) visit(sub, transform, offset);
  }
  visit(object, new THREE.Matrix4().makeTranslation(-object.position.x, -object.position.y, -object.position.z), 0);
  return max;
}
export function footprintRadius(object: THREE.Object3D, _round = false) {
  return measure(object, false);
}
export function fitFootprint(group: THREE.Group, radius: number, margin = 0.96, _round = false) {
  group.scale.setScalar(1);
  let native = measure(group, true);
  // Preserve the original Titan scale, including its animated limbs' clearance.
  if (group.name.endsWith('-titan-mech')) {
    const { min, max } = new THREE.Box3().setFromObject(group);
    native = Math.hypot(Math.max(-min.x, max.x), Math.max(-min.z, max.z));
  }
  const scale = native > 0 ? (radius * margin) / native : 1;
  group.scale.setScalar(scale);
  Object.assign(group.userData, { modelScale: scale, footprintRadius: native * scale, collisionRadius: radius });
}
