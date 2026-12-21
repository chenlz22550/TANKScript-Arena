import * as THREE from 'three';
import { atlasTexture, shadowTexture } from './textures';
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
export function armorMaterial(team: TankTeam, metal = false) {
  return sharedMaterial(team + (metal ? '-metal' : '-armor'), () => {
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
  });
}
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
        vec3 sky=mix(vec3(1.02,.69,.41),vec3(.29,.51,.68),smoothstep(.02,.78,v.y));
        vec3 c=mix(vec3(.18,.105,.061),sky,smoothstep(-.26,.02,v.y));
        float sun=max(0.,dot(v,normalize(vec3(-.78,.46,.58))));
        c+=vec3(1.,.68,.38)*(pow(sun,32.)*1.6+pow(sun,490.)*10.);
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
export function addDesertLights(scene: THREE.Scene, extent = 90) {
  const sun = new THREE.DirectionalLight(0xffdfb4, 2.36);
  sun.position.set(-78, 92, 58);
  sun.castShadow = true;
  const size = extent > 20 ? 2048 : 1024;
  sun.shadow.mapSize.set(size, size);
  sun.shadow.bias = extent > 20 ? -0.00055 : -0.00004;
  sun.shadow.normalBias = extent > 20 ? 0.025 : 0.005;
  Object.assign(sun.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 10, far: 260 });
  sun.shadow.camera.updateProjectionMatrix();
  const fill = new THREE.DirectionalLight(0xc3dcff, 0.83);
  fill.position.set(70, 48, -60);
  scene.add(new THREE.HemisphereLight(0xffedd2, 0x665043, 1.02), sun, sun.target, fill);
}
