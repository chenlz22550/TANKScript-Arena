import * as THREE from 'three';
import { atlasHeight, atlasTexture, shadowTexture, TREAD_RIB } from './textures';
import { sharedGeometry } from './geometry';
import type { TankTeam } from './constants';

const materials = new Map<string, THREE.Material>();
export function sharedMaterial<T extends THREE.Material>(key: string, make: () => T): T {
  let m = materials.get(key);
  if (!m) {
    m = make();
    m.userData.shared = true;
    materials.set(key, m);
  }
  return m as T;
}
export function disposeMaterials() {
  materials.forEach((m) => m.dispose());
  materials.clear();
}
function armor(team: TankTeam, metal: boolean) {
  const packed = atlasTexture(team, 'data');
  return new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: atlasTexture(team, 'color'),
    bumpMap: packed,
    bumpScale: 0.022,
    roughness: 1,
    roughnessMap: packed,
    metalness: 1,
    metalnessMap: packed,
    envMapIntensity: metal ? 1.15 : 0.75,
    emissive: 0xffffff,
    emissiveMap: atlasTexture(team, 'emission'),
    emissiveIntensity: 1.12,
  });
}
export function armorMaterial(team: TankTeam, metal = false) {
  return sharedMaterial(team + (metal ? '-metal' : '-armor'), () => armor(team, metal));
}

/**
 * Armor that also rolls the running gear. `motion` holds (part, a, b, c) per vertex; the sign of `part` is the side:
 * 1 = tread texture, 2 = wheel around the axle (y, z), 3 = grouser sliding along (y, z). `phase` is in track links.
 * Built-in materials only upload uniforms when the material changes, so every tank needs its own instance.
 */
export function runningGearMaterial(team: TankTeam, link: number) {
  const material = armor(team, false);
  const travel = { value: new THREE.Vector2() };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.travel = travel;
    shader.uniforms.link = { value: link };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 motion;
        uniform vec2 travel;
        uniform float link;
        vec3 rollWheel(vec3 v, float a) {
          float s = sin(a), c = cos(a);
          return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c);
        }`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
        float part = abs(motion.x);
        float rolled = motion.x < 0. ? travel.x : travel.y;
        if (part > .5 && part < 1.5) {
          vec2 slide = vec2(0., fract(-rolled / link) * ${(TREAD_RIB / atlasHeight).toFixed(8)});
          vMapUv += slide;
          vBumpMapUv += slide;
          vRoughnessMapUv += slide;
          vMetalnessMapUv += slide;
          vEmissiveMapUv += slide;
        }`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        bool wheel = part > 1.5 && part < 2.5;
        float turn = -mod(rolled * motion.w, 6.2831853);
        if (wheel) objectNormal = rollWheel(objectNormal, turn);`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        if (wheel) {
          vec3 axle = vec3(0., motion.yz);
          transformed = rollWheel(transformed - axle, turn) + axle;
        } else if (part > 2.5) transformed.yz += motion.yz * fract(rolled / link) * link;`,
      );
  };
  material.customProgramCacheKey = () => 'running-gear';
  return { material, travel: travel.value };
}

/** Burnt-out hulls. Dark and unlit by team colors so they never read as a live unit. */
export const charMaterial = () =>
  sharedMaterial('char', () => {
    const packed = atlasTexture('red', 'data');
    return new THREE.MeshStandardMaterial({
      color: 0x2b2521,
      roughness: 0.95,
      metalness: 0.12,
      bumpMap: packed,
      bumpScale: 0.03,
      envMapIntensity: 0.3,
    });
  });
export function contactShadow(width: number, length: number) {
  const g = sharedGeometry('contact', () => new THREE.CircleGeometry(0.5, 24).rotateX(-Math.PI / 2));
  const mat = sharedMaterial(
    'contact',
    () =>
      new THREE.MeshBasicMaterial({
        map: shadowTexture(),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      }),
  );
  const m = new THREE.Mesh(g, mat);
  m.name = 'contactShadow';
  m.position.y = 0.015;
  m.scale.set(width, 1, length);
  return m;
}

export function createDesertEnvMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const sky = new THREE.Scene();
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(24, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: `varying vec3 dir;
      void main(){ dir=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec3 dir;
      void main(){
        vec3 v=normalize(dir);
        vec3 sky=mix(vec3(1.18,.56,.27),vec3(.2,.31,.52),smoothstep(.0,.6,v.y));
        vec3 c=mix(vec3(.15,.085,.055),sky,smoothstep(-.26,.02,v.y));
        float sun=max(0.,dot(v,normalize(vec3(-.77,.44,.46))));
        c+=vec3(1.,.56,.25)*(pow(sun,18.)*1.5+pow(sun,490.)*13.);
        gl_FragColor=vec4(c,1.);
      }`,
    }),
  );
  sky.add(dome);
  const generator = new THREE.PMREMGenerator(renderer);
  const target = generator.fromScene(sky, 0.025, 0.1, 50);
  generator.dispose();
  dome.geometry.dispose();
  dome.material.dispose();
  const env = target.texture;
  // A render-target texture also owns a framebuffer and renderbuffers.
  const release = () => {
    env.removeEventListener('dispose', release);
    target.dispose();
  };
  env.addEventListener('dispose', release);
  return env;
}
export function configureRenderer(renderer: THREE.WebGLRenderer) {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
}
/** Unit vector from the ground towards the low evening sun. */
export const SUN = new THREE.Vector3(-88, 62, 53).normalize();
const SUN_DISTANCE = 140;

export function addDesertLights(scene: THREE.Scene, extent = 90) {
  const sun = new THREE.DirectionalLight(0xffc489, 3.05);
  sun.castShadow = true;
  const large = extent > 20;
  const size = large ? 2048 : 1024;
  sun.shadow.mapSize.set(size, size);
  sun.shadow.bias = large ? -0.0004 : -0.00004;
  aimSun(sun, sun.target.position, extent);
  const fill = new THREE.DirectionalLight(0x92b4ff, 0.78);
  fill.position.set(70, 48, -60);
  scene.add(new THREE.HemisphereLight(0xcfd4ee, 0x6a4b3a, 0.98), sun, sun.target, fill);
  return sun;
}

const shadowView = new THREE.Matrix4();
const shadowPoint = new THREE.Vector3();
/**
 * Centre the shadow map on what the camera shows. The centre moves in whole shadow texels and the
 * extent in coarse steps, so edges do not shimmer while panning or zooming.
 */
export function aimSun(sun: THREE.DirectionalLight, target: THREE.Vector3, reach: number) {
  const extent = reach > 20 ? Math.min(108, 1.25 ** Math.ceil(Math.log(reach) / Math.log(1.25))) : reach;
  const camera = sun.shadow.camera;
  if (camera.right !== extent) {
    Object.assign(camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 10, far: 290 });
    camera.updateProjectionMatrix();
    sun.shadow.normalBias = reach > 20 ? 0.0003 * extent + 0.006 : 0.005;
  }
  const texel = (2 * extent) / sun.shadow.mapSize.x;
  shadowView.lookAt(SUN, new THREE.Vector3(), THREE.Object3D.DEFAULT_UP);
  shadowPoint.copy(target).applyMatrix4(shadowView.clone().transpose());
  shadowPoint.x = Math.round(shadowPoint.x / texel) * texel;
  shadowPoint.y = Math.round(shadowPoint.y / texel) * texel;
  shadowPoint.applyMatrix4(shadowView);
  sun.target.position.copy(shadowPoint);
  sun.position.copy(shadowPoint).addScaledVector(SUN, SUN_DISTANCE);
}
