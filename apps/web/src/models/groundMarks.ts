import * as THREE from 'three';
import { disposeObject } from './geometry';

const TRACKS = 3072;
const SCORCH = 96;

/** Ring buffer of flat quads. Each stores its birth time, so aging costs one uniform instead of a buffer upload. */
function layer(capacity: number, life: number, fragment: string) {
  const geometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const birth = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 2).fill(-1e9), 2);
  geometry.setAttribute('birth', birth);
  const clock = { value: 0 };
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: { clock },
    vertexShader: `
      // birth time in seconds, strength
      attribute vec2 birth;
      uniform float clock;
      varying vec2 coord;
      varying float fade;
      varying float seed;
      void main(){
        coord = uv*2.-1.;
        seed = fract(birth.x*7.13);
        float age = (clock-birth.x)/${life.toFixed(1)};
        fade = birth.y*(1.-smoothstep(.35,1.,age));
        // Expired marks collapse outside the clip volume.
        gl_Position = age>1. ? vec4(2.,2.,2.,1.) : projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec2 coord;
      varying float fade;
      varying float seed;
      void main(){
        ${fragment}
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  let next = 0;
  const matrix = new THREE.Matrix4(),
    scale = new THREE.Vector3();
  return {
    mesh,
    add(
      position: THREE.Vector3,
      rotation: THREE.Quaternion,
      width: number,
      length: number,
      now: number,
      power: number,
    ) {
      mesh.setMatrixAt(next, matrix.compose(position, rotation, scale.set(width, 1, length)));
      birth.setXY(next, now / 1000, power);
      mesh.instanceMatrix.addUpdateRange(next * 16, 16);
      birth.addUpdateRange(next * 2, 2);
      mesh.instanceMatrix.needsUpdate = birth.needsUpdate = true;
      mesh.count = Math.max(mesh.count, next + 1);
      next = (next + 1) % capacity;
    },
    tick(now: number) {
      clock.value = now / 1000;
    },
    clear() {
      next = mesh.count = 0;
    },
  };
}

/** Track prints and blast scorches. Purely visual and bounded in number. */
export class GroundMarks {
  private tracks = layer(
    TRACKS,
    15,
    `float edge = 1.-smoothstep(.72,1.,abs(coord.x));
     float rib = .62+.38*smoothstep(-.25,.35,sin(coord.y*12.566));
     gl_FragColor = vec4(.045,.03,.018,fade*edge*rib);`,
  );
  private scorches = layer(
    SCORCH,
    38,
    `float d = length(coord);
     float a = atan(coord.y,coord.x)+seed*6.283;
     float rays = .5+.22*sin(a*7.)+.16*sin(a*13.+2.)+.12*sin(a*23.);
     float burn = (1.-smoothstep(.16,.5+.5*rays,d));
     gl_FragColor = vec4(.014,.01,.008,fade*burn*(1.-smoothstep(.85,1.,d)));`,
  );
  private flat = new THREE.Quaternion();
  constructor(scene: THREE.Object3D) {
    this.tracks.mesh.name = 'track-prints';
    this.scorches.mesh.name = 'scorch-marks';
    scene.add(this.scorches.mesh, this.tracks.mesh);
  }
  print(
    position: THREE.Vector3,
    rotation: THREE.Quaternion,
    width: number,
    length: number,
    now: number,
    power: number,
  ) {
    this.tracks.add(position, rotation, width, length, now, power);
  }
  scorch(position: THREE.Vector3, size: number, now: number) {
    this.flat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI * 2);
    this.scorches.add(position, this.flat, size, size, now, 0.8);
  }
  update(now: number) {
    this.tracks.tick(now);
    this.scorches.tick(now);
  }
  clear() {
    this.tracks.clear();
    this.scorches.clear();
  }
  dispose() {
    disposeObject(this.tracks.mesh);
    disposeObject(this.scorches.mesh);
  }
}
