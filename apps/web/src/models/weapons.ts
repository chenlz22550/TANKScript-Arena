import * as THREE from 'three';
import type { TankTeam } from './constants';
import { Parts, sharedGeometry } from './geometry';
import { armorMaterial } from './materials';
import type { Surface } from './textures';

// Increasing Z runs from the nose to the exhaust. Adjacent sections can have different finishes
// without adding a material slot or a draw call per ring.
type Profile = [z: number, radius: number];
function turn(parts: Parts, surface: Surface, points: Profile[], segments = 16) {
  const profile = points.map(([z, r]) => new THREE.Vector2(r, z));
  parts.add(new THREE.LatheGeometry(profile, segments), surface, 0, 0, 0, Math.PI / 2);
}

function shell() {
  const parts = new Parts();
  turn(parts, 0x383e48, [
    [-0.44, 0],
    [-0.418, 0.028],
    [-0.332, 0.074],
    [-0.245, 0.1],
    [-0.19, 0.107],
  ]);
  turn(parts, 0xffcb65, [
    [-0.19, 0.107],
    [-0.16, 0.11],
  ]);
  turn(parts, 0xbb6222, [
    [-0.16, 0.11],
    [-0.132, 0.11],
    [-0.12, 0.104],
  ]);
  turn(parts, 0xd8a45c, [
    [-0.12, 0.104],
    [0.138, 0.105],
    [0.15, 0.11],
  ]);
  turn(parts, 'stripe', [
    [-0.065, 0.106],
    [-0.005, 0.106],
  ]);
  turn(parts, 0x352f2b, [
    [0.15, 0.11],
    [0.27, 0.11],
  ]);
  for (const z of [0.15, 0.214])
    turn(parts, 0xffb64c, [
      [z, 0.11],
      [z + 0.006, 0.116],
      [z + 0.042, 0.116],
      [z + 0.05, 0.11],
    ]);
  turn(parts, 0x745037, [
    [0.27, 0.11],
    [0.316, 0.093],
    [0.33, 0.088],
    [0.33, 0],
  ]);
  turn(parts, 'warm', [
    [0.33, 0.075],
    [0.342, 0.067],
    [0.342, 0],
  ]);
  return parts.build();
}

function missile() {
  const parts = new Parts();
  // Recessed seeker, ceramic radome, body bands and a flared engine bell.
  turn(parts, 'glass', [
    [-0.982, 0],
    [-0.97, 0.042],
    [-0.93, 0.077],
    [-0.9, 0.087],
  ]);
  turn(parts, 'lamp', [
    [-0.9, 0.087],
    [-0.874, 0.092],
  ]);
  turn(parts, 0x282e36, [
    [-0.874, 0.092],
    [-0.83, 0.111],
    [-0.78, 0.124],
  ]);
  turn(parts, 0xe8e9dc, [
    [-0.78, 0.124],
    [-0.69, 0.146],
    [-0.619, 0.153],
  ]);
  turn(parts, 'stripe', [
    [-0.619, 0.153],
    [-0.514, 0.155],
  ]);
  turn(parts, 0x2a2d33, [
    [-0.514, 0.155],
    [-0.49, 0.155],
  ]);
  turn(parts, 0xe4e6de, [
    [-0.49, 0.155],
    [0.02, 0.155],
    [0.03, 0.151],
    [0.052, 0.151],
    [0.061, 0.155],
    [0.28, 0.155],
  ]);
  turn(parts, 0x373d45, [
    [0.28, 0.155],
    [0.445, 0.155],
  ]);
  turn(parts, 'stripe', [
    [0.308, 0.156],
    [0.404, 0.156],
  ]);
  turn(parts, 0xb0b6b6, [
    [0.445, 0.155],
    [0.636, 0.155],
    [0.69, 0.142],
  ]);
  turn(parts, 0x292b32, [
    [0.69, 0.142],
    [0.727, 0.144],
    [0.758, 0.115],
    [0.801, 0.117],
    [0.83, 0.133],
    [0.85, 0.133],
    [0.85, 0.105],
    [0.799, 0.087],
    [0.799, 0],
  ]);
  turn(parts, 0xc4823c, [
    [0.805, 0.12],
    [0.822, 0.131],
  ]);
  turn(parts, 'warm', [
    [0.814, 0.094],
    [0.815, 0],
  ]);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI * (0.25 + i * 0.5);
    const foil = (surface: Surface, outline: [number, number][]) => {
      const shape = new THREE.Shape(outline.map(([r, z]) => new THREE.Vector2(r, z)));
      const g = new THREE.ExtrudeGeometry(shape, { depth: 0.02, bevelEnabled: false });
      parts.add(
        g
          .translate(0, 0, -0.01)
          .rotateX(Math.PI / 2)
          .rotateZ(a),
        surface,
      );
    };
    foil(0x3a4249, [
      [0.14, 0.33],
      [0.337, 0.623],
      [0.337, 0.796],
      [0.14, 0.69],
    ]);
    foil('stripe', [
      [0.337, 0.623],
      [0.37, 0.672],
      [0.37, 0.814],
      [0.337, 0.796],
    ]);
    foil(0x535d63, [
      [0.14, -0.45],
      [0.247, -0.279],
      [0.247, -0.218],
      [0.14, -0.261],
    ]);
    const x = Math.cos(a),
      y = Math.sin(a);
    parts.box(0x81888b, 0.038, 0.047, 0.38, x * 0.158, y * 0.158, 0.52, 0, 0, a);
    parts.box(0x282f3b, 0.012, 0.035, 0.48, x * 0.155, y * 0.155, 0.01, 0, 0, a);
    parts.box(0xffb33c, 0.014, 0.037, 0.08, x * 0.156, y * 0.156, -0.115, 0, 0, a);
  }
  return parts.build();
}

// Camera-facing axial strips keep the light falloff round from both the side and the overhead
// camera. The extended ends contain the emitter and impact flares, with depth testing intact.
const vertexShader = `
  uniform float radius;
  uniform float reach;
  varying vec2 coord;
  void main() {
    vec3 a = modelViewMatrix[3].xyz;
    vec3 axis = -modelViewMatrix[2].xyz;
    vec3 along = normalize(axis);
    vec3 width = cross(along, a);
    if(dot(width,width) < .000001) width = cross(along,vec3(0.,1.,0.));
    float r = radius*length(modelViewMatrix[0].xyz);
    float t = uv.x;
    vec3 pos = a + axis*(reach*t) + normalize(width)*position.y*r;
    pos += along * position.x * r;
    coord = vec2(t + position.x*radius/reach,position.y);
    gl_Position = projectionMatrix*vec4(pos,1.);
  }`;
const fragmentShader = `
  uniform vec3 tint;
  uniform float intensity;
  uniform float phase;
  uniform float reach;
  uniform float radius;
  varying vec2 coord;
  void main(){
    float x = coord.x;
    float d = abs(coord.y);
    float edge = max(.006, fwidth(coord.y)*.48);
    float l = reach/radius;
    float flare = length(vec2(min(abs(x),abs(1.-x))*l,d));
    float core, halo;
    #ifdef LASER
      float beam = step(0.,x)*step(x,1.);
      float wave = .89+.11*cos(phase*2.-x*22.);
      core = beam * (1.-smoothstep(.076-edge,.094+edge,d));
      core += .95*exp(-flare*flare*47.);
      halo = beam*wave*(.64*exp(-d*d*34.)+.24*exp(-d*d*5.));
      halo += .9*exp(-flare*flare*5.);
    #else
      float t = clamp(x,0.,1.);
      float behind = min(0.,x)*l;
      float dist = length(vec2(d,behind));
      float envelope = (1.-t);
      float diamonds = .9+.1*cos(t*49.-phase*2.);
      #ifdef THRUSTER
        float w = (.17+.12*sin(t*5.3))*diamonds*envelope;
      #else
        float w = .25*envelope;
      #endif
      core = (1.-smoothstep(w*.38-edge,w+edge,dist))*envelope;
      halo = exp(-dist*dist*6./(.12+envelope))*pow(envelope,.68);
      halo += .25*exp(-dist*dist*27.)*envelope;
    #endif
    float power = clamp(halo+core,0.,1.) * intensity;
    #ifdef LASER
      // Keep the faction hue as the burst fades; only a fresh beam burns white at its centre.
      vec3 color = mix(tint,vec3(1.),min(core,1.)*.75*intensity*intensity);
    #else
      vec3 color = mix(tint,vec3(1.),min(core*1.4,1.));
    #endif
    // Above display white, so beams and engine flames feed the bloom pass.
    gl_FragColor = vec4(color*(1.25+1.9*min(core,1.)), power);
    #include <colorspace_fragment>
  }`;

function light(kind: 'laser' | 'thruster' | 'tracer', tint: number, radius: number, length: number) {
  const geometry = sharedGeometry('weapon-strip', () => new THREE.PlaneGeometry(2, 2));
  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    defines: { [kind.toUpperCase()]: 1 },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      tint: { value: new THREE.Color(tint) },
      reach: { value: length },
      radius: { value: radius },
      phase: { value: 0 },
      intensity: { value: 1 },
    },
  });
  material.forceSinglePass = true;
  const strip = new THREE.Mesh(geometry, material);
  strip.name = kind;
  // The shader expands a unit plane down the local -Z axis.
  strip.frustumCulled = false;
  return strip;
}

const forward = new THREE.Vector3(0, 0, -1);
export function createProjectileModel(weapon: 'shell' | 'missile', team: TankTeam, highArc = false) {
  const group = new THREE.Group();
  group.name = weapon;
  const guided = weapon === 'missile';
  const body = new THREE.Mesh(
    sharedGeometry(`projectile-${weapon}`, guided ? missile : shell),
    armorMaterial(team, true),
  );
  body.name = `${weapon}-body`;
  const trail = guided
    ? light('thruster', 0xff6413, 0.44, 1.6)
    : light('tracer', highArc ? 0xffbc37 : 0xff7e0d, 0.29, 2.25);
  trail.rotation.y = Math.PI;
  trail.position.z = guided ? 0.842 : 0.34;
  group.add(body, trail);
  return group;
}

export function createLaserModel(team: TankTeam, from: THREE.Vector3, to: THREE.Vector3, ports?: THREE.Vector3[]) {
  const group = new THREE.Group();
  group.name = 'laser';
  const delta = to.clone().sub(from);
  const lateral = new THREE.Vector3(-delta.z, 0, delta.x);
  if (lateral.lengthSq() < 1e-8) lateral.set(1, 0, 0);
  lateral.setLength(0.14);
  for (const sign of [-1, 1]) {
    const start = ports?.[sign < 0 ? 0 : 1] ?? from.clone().addScaledVector(lateral, sign);
    // Keep both beams distinct down to the last hot spot, even when the turret is turning.
    const offset = ports?.length === 2 ? ports[1].clone().sub(ports[0]).multiplyScalar(0.5) : lateral;
    delta
      .copy(to)
      .addScaledVector(offset, sign * 0.45)
      .sub(start);
    const beam = light('laser', team === 'red' ? 0xff1426 : 0x009bff, 0.32, Math.max(0.001, delta.length()));
    beam.position.copy(start);
    beam.quaternion.setFromUnitVectors(forward, delta.normalize());
    group.add(beam);
  }
  return group;
}

export function animateWeapon(group: THREE.Group, now: number, intensity = 1) {
  for (const part of group.children) {
    if (!(part instanceof THREE.Mesh && part.material instanceof THREE.ShaderMaterial)) continue;
    const u = part.material.uniforms;
    u.phase.value = (now * 0.019) % (2 * Math.PI);
    u.intensity.value = THREE.MathUtils.clamp(intensity, 0, 1);
    if (part.name === 'thruster') u.reach.value = 1.53 + 0.13 * Math.sin(now * 0.037) + 0.07 * Math.cos(now * 0.063);
  }
}
