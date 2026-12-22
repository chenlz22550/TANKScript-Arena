import * as THREE from 'three';
import { disposeObject } from './geometry';

export function animateNode(model: THREE.Group, now: number) {
  const { ring, core, halo, halo2 } = model.userData;
  ring.rotation.z = now * 0.00075;
  core.rotation.y = now * 0.00165;
  const pulse = Math.sin(now * 0.004 + model.position.x);
  core.scale.setScalar(1 + 0.08 * pulse);
  core.material.emissiveIntensity = 1.4 + 0.6 * pulse;
  if (halo) halo.rotation.y = now * 0.0013;
  if (halo2) halo2.rotation.y = 0.92 - now * 0.0016;
}

interface Puff {
  origin: THREE.Vector3;
  start: number;
  radius: number;
  spark: boolean;
  drift: number;
  source?: THREE.Group;
  tint?: THREE.Color;
  lifetime?: number;
  /** Burning gas is self-lit and shifts to soot; smoke and dust take light from the sun. */
  glow?: number;
  velocity?: THREE.Vector3;
  opacity?: number;
  growth?: number;
}
const capacity = 1280;
/** Decorative puffs stop here so that explosions always find room in the pool. */
const softLimit = 880;
const chunkLimit = 192;
const LIGHTS = 3;
const vapor = new THREE.Color(0xb6c0c2),
  dust = new THREE.Color(0xab8361);
const flame = new THREE.Color(0xff5612),
  hot = new THREE.Color(0xffe59d);
const flashLimit = 160;
const fireColor = new THREE.Color(0xffa031),
  smokeColor = new THREE.Color(0x29262a),
  soot = new THREE.Color(0x3a332e),
  gunSmoke = new THREE.Color(0xa79c8c);
const dustColors = {
  sand: new THREE.Color(0xb08a5c),
  road: new THREE.Color(0x857c70),
  grass: new THREE.Color(0x77704a),
  mud: new THREE.Color(0x4b5847),
};
export type DustKind = keyof typeof dustColors;

// One billboard batch for smoke and embers. The quad is expanded in view space to face all camera angles.
function plume() {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const state = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
  state.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('state', state);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `
      // opacity, seed, glow, age
      attribute vec4 state;
      varying vec2 coord;
      varying vec3 tint;
      varying vec4 puff;
      varying vec3 sun;
      void main(){
        coord = uv*2.-1.;
        tint = instanceColor;
        puff = state;
        float a = state.y*6.283+state.w*(state.y-.5)*2.2;
        mat2 spin = mat2(cos(a),-sin(a),sin(a),cos(a));
        sun = normalize((viewMatrix*vec4(-.74,.52,.42,0.)).xyz);
        vec4 center = modelViewMatrix*instanceMatrix[3];
        center.xy += position.xy * instanceMatrix[0].x;
        coord = spin*coord;
        sun.xy = spin*sun.xy;
        gl_Position=projectionMatrix*center;
      }`,
    fragmentShader: `
      varying vec2 coord;
      varying vec3 tint;
      varying vec4 puff;
      varying vec3 sun;
      float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
      float noise(vec2 p){
        vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y);
      }
      void main(){
        float d=length(coord);
        if(d>1.) discard;
        vec2 q=coord*2.1+puff.y*37.;
        float n=noise(q)*.62+noise(q*2.3+9.)*.38;
        // Noise eats inwards from the rim as the puff ages, leaving ragged lobes instead of a soft disk.
        float body=1.-smoothstep(.22,1.,d+(n-.5)*(.75+puff.w*.55));
        float alpha=puff.x*smoothstep(0.,.55,body);
        vec3 normal=normalize(vec3(coord+(n-.5)*.7,sqrt(max(.06,1.-d*d))));
        float lit=.56+.62*max(0.,dot(normal,sun));
        vec3 smoke=tint*lit*(.8+.4*n);
        float heat=puff.z*clamp(body*1.5-puff.w*1.05+n*.35,0.,1.);
        vec3 fire=mix(tint*.9,vec3(1.,.6,.2),heat*heat)*(.62+1.75*heat);
        gl_FragColor=vec4(mix(smoke,fire,step(.01,puff.z)*smoothstep(0.,.22,heat)),alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'damage-plumes';
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.setColorAt(0, smokeColor);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  return { mesh, state };
}

/** Splinters on ballistic arcs. They rest where they land and shrink away. */
interface Chunk {
  origin: THREE.Vector3;
  velocity: THREE.Vector3;
  spin: THREE.Vector3;
  start: number;
  life: number;
  size: number;
  hot: boolean;
}
interface Flash {
  light: THREE.PointLight;
  start: number;
  life: number;
  power: number;
}

/** Shared by matches and the inspection stand. All event times are monotonic milliseconds. */
export class ModelEffects {
  private smoke = plume();
  private flashes = new THREE.InstancedMesh(
    new THREE.OctahedronGeometry(1).translate(0, 0, -0.78),
    new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    }),
    flashLimit,
  );
  private chunks = new THREE.InstancedMesh(
    new THREE.TetrahedronGeometry(1).scale(1, 0.55, 0.8),
    new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.35, flatShading: true, envMapIntensity: 0.4 }),
    chunkLimit,
  );
  private pieces: Chunk[] = [];
  // A constant number of lights keeps every lit shader program valid for the whole match.
  private lights: Flash[] = Array.from({ length: LIGHTS }, () => ({
    light: new THREE.PointLight(0xffa04a, 0, 13, 1.35),
    start: 0,
    life: 1,
    power: 0,
  }));
  private euler = new THREE.Euler();
  private rotation = new THREE.Quaternion();
  private scale = new THREE.Vector3();
  private point = new THREE.Vector3();
  private puffs: Puff[] = [];
  private transform = new THREE.Matrix4();
  private tint = new THREE.Color();
  private flashCount = 0;
  constructor(scene: THREE.Scene) {
    this.flashes.setColorAt(0, fireColor);
    this.flashes.name = 'muzzle-flashes';
    this.flashes.count = 0;
    this.flashes.frustumCulled = false;
    this.flashes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.chunks.name = 'debris';
    this.chunks.setColorAt(0, smokeColor);
    this.chunks.count = 0;
    this.chunks.frustumCulled = false;
    this.chunks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.smoke.mesh, this.flashes, this.chunks, ...this.lights.map(({ light }) => light));
  }
  fire(model: THREE.Group, now: number) {
    const d = model.userData;
    d.fireAt = now;
    d.salvo = ((d.salvo ?? -1) + 1) % d.muzzlePoints.length;
  }
  tank(model: THREE.Group, now: number, hpRatio: number) {
    const d = model.userData;
    const { radar, type, recoilGroup, muzzlePoints } = d;
    const heavy = type === 'heavy';
    if (radar) radar.rotation.y = heavy ? Math.sin(now * 0.00155) * 0.87 : now * 0.0026;
    const age = now - (d.fireAt ?? -1000);
    const kick = age < 25 ? age / 25 : Math.max(0, 1 - (age - 25) / 205) ** 2;
    recoilGroup.position.z = d.baseZ + d.recoilDist * kick;
    if (heavy) recoilGroup.position.y = d.baseY - Math.tan(recoilGroup.rotation.x) * d.recoilDist * kick;
    if (age >= 0 && age < 110) {
      recoilGroup.updateWorldMatrix(true, false);
      const fade = 1 - age / 110;
      const tint = this.tint.setHex(type === 'light' ? d.accentColor : 0xffb138).multiplyScalar(1.65 * fade);
      for (let i = 0; i < muzzlePoints.length && this.flashCount < flashLimit; i++) {
        if (heavy && i !== d.salvo) continue;
        const tip = muzzlePoints[i];
        const r = (type === 'light' ? 0.11 : 0.245) * Math.sqrt(fade);
        this.transform
          .makeScale(r, r, r * 2.18)
          .setPosition(tip)
          .premultiply(recoilGroup.matrixWorld);
        this.flashes.setMatrixAt(this.flashCount, this.transform);
        this.flashes.setColorAt(this.flashCount++, tint);
      }
    }
    if (hpRatio > 0 && hpRatio < 0.4 && now >= (d.nextPuff ?? 0)) {
      d.nextPuff = now + 320 + Math.random() * 160;
      this.emit(
        model,
        now,
        model.localToWorld(new THREE.Vector3().fromArray(d.exhaust)),
        0.29,
        hpRatio < 0.2 && Math.random() < 0.42,
      );
    }
  }
  headquarters(model: THREE.Group, now: number, hpRatio: number) {
    const d = model.userData;
    if (!d.destroyed) {
      d.radar.rotation.y = now * 0.0011;
      d.radar2.rotation.y = -now * 0.0019;
      d.lampMat.emissiveIntensity = 1.1 + 1.45 * Math.max(0, Math.sin(now * (hpRatio < 0.55 ? 0.016 : 0.005)));
    }
    if (hpRatio < 0.55 && now >= (d.nextPuff ?? 0)) {
      const wrecked = hpRatio <= 0;
      d.nextPuff = now + (wrecked ? 115 : 420 + Math.random() * 210);
      const pos = model.localToWorld(
        new THREE.Vector3(
          (Math.random() - 0.5) * (wrecked ? 1.97 : 0.5),
          wrecked ? 1.27 : 1.77,
          wrecked ? Math.random() - 0.5 : -0.63,
        ),
      );
      this.emit(model, now, pos, wrecked ? 1.45 : 0.85, wrecked && Math.random() < 0.67);
    }
  }
  private emit(source: THREE.Group, start: number, origin: THREE.Vector3, radius: number, sparks: boolean) {
    if (this.puffs.length >= capacity) return;
    this.puffs.push({ source, start, origin, radius, spark: false, drift: Math.random() - 0.5 });
    if (sparks && this.puffs.length < capacity)
      this.puffs.push({ source, start, origin, radius, spark: true, drift: Math.random() - 0.5 });
  }
  // Stamp the nozzle path at even distances. Slow frames still leave a connected trail,
  // and a stationary projectile during a pause does not accumulate particles.
  trail(model: THREE.Group, now: number) {
    const pos = model.position;
    const last = model.userData.lastTrail as THREE.Vector3 | undefined;
    if (!last) {
      model.userData.lastTrail = pos.clone();
      return;
    }
    const distance = pos.distanceTo(last);
    const spacing = Math.min(0.45, model.scale.z * 0.64);
    if (distance < spacing || spacing <= 0) return;
    const samples = Math.min(6, Math.floor(distance / spacing));
    const exhaust = new THREE.Vector3(0, 0, 1.3 * model.scale.z).applyQuaternion(model.quaternion);
    for (let i = 0; i < samples && this.puffs.length < capacity; i++) {
      const origin = last
        .clone()
        .lerp(pos, (i + 1) / samples)
        .add(exhaust);
      this.puffs.push({
        origin,
        start: now,
        radius: spacing * 1.65,
        spark: false,
        drift: Math.random() - 0.5,
        tint: vapor,
        lifetime: 470,
      });
    }
    last.copy(pos);
  }
  impact(position: THREE.Vector3, now: number, radius: number, missed = false) {
    for (let i = 0; i < 8 && this.puffs.length < capacity; i++) {
      const angle = i * 2.4;
      const r = (i === 0 ? 0 : 0.23 + 0.24 * Math.random()) * radius;
      const origin = position
        .clone()
        .add(new THREE.Vector3(Math.cos(angle) * r, r * Math.random(), Math.sin(angle) * r));
      const fire = !missed && i < 5;
      this.puffs.push({
        origin,
        start: now,
        radius: radius * (fire ? 1.08 : 0.72),
        drift: Math.cos(angle),
        spark: false,
        tint: fire ? (i === 0 ? hot : flame) : missed ? dust : smokeColor,
        lifetime: fire ? 170 + i * 38 : 530 + i * 24,
      });
    }
  }
  /** Reuse the dimmest light. Strong flashes may cut short a fading one. */
  light(position: THREE.Vector3, now: number, power: number, life: number, color = 0xffa04a) {
    const left = (f: Flash) => f.power * Math.max(0, 1 - (now - f.start) / f.life);
    const slot = this.lights.reduce((a, b) => (left(b) < left(a) ? b : a));
    if (left(slot) > power) return;
    slot.light.position.copy(position);
    slot.light.color.setHex(color);
    Object.assign(slot, { start: now, life, power });
  }
  /** Fireball, rolling soot column, splinters and a light. `size` 1 is a shell hit; about 1.7 a missile or HQ blast. */
  explode(position: THREE.Vector3, now: number, size: number) {
    const add = (puff: Puff) => this.puffs.length < capacity && this.puffs.push(puff);
    for (let i = 0; i < 13; i++) {
      const a = i * 2.4,
        r = (i ? 0.16 + Math.random() * 0.36 : 0) * size;
      const direction = new THREE.Vector3(Math.cos(a), 0.35 + Math.random() * 0.9, Math.sin(a));
      add({
        origin: position.clone().addScaledVector(direction, r),
        start: now,
        radius: size * (i ? 0.52 + Math.random() * 0.34 : 1.02),
        spark: false,
        drift: 0,
        tint: i ? flame : hot,
        glow: 1,
        velocity: direction.multiplyScalar(size * (0.35 + Math.random() * 0.5)),
        lifetime: 330 + Math.random() * 300,
        growth: 0.85,
        opacity: 0.95,
      });
    }
    // Soot starts inside the fireball and outlives it.
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4 + 1;
      const spread = 0.28 * size * Math.random();
      add({
        origin: position
          .clone()
          .add(new THREE.Vector3(Math.cos(a) * spread, (0.1 + i * 0.09) * size, Math.sin(a) * spread)),
        start: now + 70 + i * 26,
        radius: size * (0.5 + Math.random() * 0.3),
        spark: false,
        drift: 0,
        tint: i % 3 ? soot : gunSmoke,
        velocity: new THREE.Vector3(0.28 + Math.cos(a) * 0.24, 0.55 + i * 0.1, Math.sin(a) * 0.24).multiplyScalar(size),
        lifetime: 950 + Math.random() * 700,
        growth: 1.15,
        opacity: 0.58,
      });
    }
    // Dust skirt hugging the ground.
    for (let i = 0; i < 8 && this.puffs.length < softLimit; i++) {
      const a = (i * Math.PI) / 4;
      add({
        origin: position.clone().add(new THREE.Vector3(Math.cos(a) * 0.3 * size, 0.04, Math.sin(a) * 0.3 * size)),
        start: now,
        radius: size * 0.4,
        spark: false,
        drift: 0,
        tint: dustColors.sand,
        velocity: new THREE.Vector3(Math.cos(a), 0.12, Math.sin(a)).multiplyScalar(size * 1.35),
        lifetime: 760 + Math.random() * 260,
        growth: 1.7,
        opacity: 0.5,
      });
    }
    this.shatter(position, now, size, 8 + Math.round(size * 7));
    this.light(position.clone().add(this.point.set(0, 0.6 + 1.1 * size, 0)), now, 7 * size, 420);
  }
  shatter(position: THREE.Vector3, now: number, size: number, count: number) {
    for (let i = 0; i < count && this.pieces.length < chunkLimit; i++) {
      const a = Math.random() * Math.PI * 2,
        out = (0.8 + Math.random() * 2.6) * size;
      this.pieces.push({
        origin: position.clone(),
        velocity: new THREE.Vector3(
          Math.cos(a) * out,
          (2.2 + Math.random() * 3.6) * Math.sqrt(size),
          Math.sin(a) * out,
        ),
        spin: new THREE.Vector3(Math.random() * 14, Math.random() * 14, Math.random() * 9),
        start: now,
        life: 1000 + Math.random() * 900,
        size: (0.022 + Math.random() * 0.05) * size,
        hot: Math.random() < 0.55,
      });
    }
  }
  /** Side jets from the muzzle brake and a rolling cloud ahead of it. Lasers only light the hull. */
  muzzleBlast(model: THREE.Group, now: number) {
    const { type, recoilGroup, muzzlePoints, salvo, accentColor } = model.userData;
    recoilGroup.updateWorldMatrix(true, false);
    const tip = (muzzlePoints[type === 'heavy' ? (salvo ?? 0) : 0] as THREE.Vector3)
      .clone()
      .applyMatrix4(recoilGroup.matrixWorld);
    if (type === 'light') {
      this.light(tip, now, 9, 130, accentColor);
      return;
    }
    const ahead = new THREE.Vector3(0, 0, -1).transformDirection(recoilGroup.matrixWorld);
    const side = new THREE.Vector3(-ahead.z, 0, ahead.x).normalize();
    const heavy = type === 'heavy';
    this.light(tip, now, heavy ? 26 : 20, heavy ? 240 : 150);
    for (let i = 0; i < 7 && this.puffs.length < softLimit; i++) {
      const sign = i % 2 ? 1 : -1;
      // Launch tubes vent backwards; the gun vents through its brake.
      const velocity = heavy
        ? ahead.clone().multiplyScalar(-1.5 - i * 0.22)
        : i < 4
          ? side.clone().multiplyScalar(sign * (0.9 + i * 0.2))
          : ahead.clone().multiplyScalar(0.5 + i * 0.14);
      velocity.y += 0.16 + Math.random() * 0.2;
      this.puffs.push({
        origin: heavy ? tip.clone().addScaledVector(ahead, -1.05 - i * 0.05) : tip.clone(),
        start: now,
        radius: heavy ? 0.26 : 0.19,
        spark: false,
        drift: 0,
        tint: gunSmoke,
        velocity,
        lifetime: 480 + Math.random() * 420,
        growth: 1.9,
        opacity: 0.42,
      });
    }
  }
  /** Low cloud thrown up behind one track. */
  dust(position: THREE.Vector3, now: number, kind: DustKind, strength: number, trailing: THREE.Vector3) {
    if (this.puffs.length >= softLimit) return;
    const mud = kind === 'mud';
    this.puffs.push({
      origin: position.clone(),
      start: now,
      radius: (0.17 + Math.random() * 0.13) * strength,
      spark: false,
      drift: Math.random() - 0.5,
      tint: dustColors[kind],
      velocity: trailing
        .clone()
        .multiplyScalar(0.3 + Math.random() * 0.3)
        .add(this.point.set(0.12, 0.26, 0.04)),
      lifetime: mud ? 420 : 800 + Math.random() * 500,
      growth: mud ? 0.9 : 2.2,
      opacity: kind === 'road' ? 0.2 : mud ? 0.5 : 0.36,
    });
  }
  /** One gout from a burning wreck. */
  burn(position: THREE.Vector3, now: number, size: number, fire: boolean) {
    if (this.puffs.length >= softLimit) return;
    this.puffs.push({
      origin: position.clone(),
      start: now,
      radius: size * (fire ? 0.62 : 0.8),
      spark: false,
      drift: Math.random() - 0.5,
      tint: fire ? flame : soot,
      glow: fire ? 1 : 0,
      velocity: new THREE.Vector3(0.2 + Math.random() * 0.2, fire ? 0.8 : 1.15, (Math.random() - 0.5) * 0.25),
      lifetime: fire ? 420 + Math.random() * 180 : 1500 + Math.random() * 700,
      growth: fire ? 0.2 : 1.8,
      opacity: fire ? 0.9 : 0.5,
    });
  }
  update(now: number) {
    const { mesh, state } = this.smoke;
    let count = 0;
    for (const puff of this.puffs) {
      const { origin, radius, spark, source, drift } = puff;
      const age = (now - puff.start) / (puff.lifetime ?? (spark ? 680 : 1550));
      if (age >= 1 || (source && (!source.visible || !source.parent))) continue;
      this.puffs[count] = puff;
      // Soot may be scheduled a few frames ahead; keep it in the pool but invisible.
      const t = Math.max(0, age);
      const seconds = Math.max(0, now - puff.start) / 1000;
      const size =
        radius * (spark ? 0.162 : puff.growth === undefined ? 0.95 + t * 2.38 : 1 + Math.sqrt(t) * puff.growth);
      if (puff.velocity) {
        // Air drag: most of the travel happens early.
        const reach = (1 - Math.exp(-seconds * 1.9)) / 1.9;
        this.transform
          .makeScale(size * 1.4, size * 1.4, size * 1.4)
          .setPosition(this.point.copy(origin).addScaledVector(puff.velocity, reach * 1.6));
      } else {
        this.transform
          .makeScale(size, size, size)
          .setPosition(
            origin.x + (drift + 0.48) * t * radius,
            origin.y + t * (spark ? 2.9 : puff.tint ? 0.65 : 1.82) * radius,
            origin.z + drift * t * radius,
          );
      }
      mesh.setMatrixAt(count, this.transform);
      mesh.setColorAt(count, puff.tint ?? (spark ? fireColor : smokeColor));
      const burning = puff.glow ?? (spark || puff.tint === flame || puff.tint === hot ? 1 : 0);
      const opacity = age < 0 ? 0 : (puff.opacity ?? (spark ? 1 : puff.tint === vapor ? 0.48 : 0.8)) * (1 - t * t);
      state.setXYZW(count++, opacity, Math.abs(drift * 7.31 + puff.start * 0.137 + origin.x) % 1, burning, t);
    }
    this.puffs.length = count;
    mesh.count = count;
    if (count) {
      state.needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
    this.flashes.count = this.flashCount;
    if (this.flashCount) {
      this.flashes.instanceMatrix.needsUpdate = true;
      this.flashes.instanceColor!.needsUpdate = true;
    }
    this.flashCount = 0;
    this.updateChunks(now);
    for (const flash of this.lights) {
      const left = Math.max(0, 1 - (now - flash.start) / flash.life);
      flash.light.intensity = flash.power * left * left;
    }
  }
  private updateChunks(now: number) {
    let count = 0;
    for (const piece of this.pieces) {
      const age = (now - piece.start) / piece.life;
      if (age >= 1) continue;
      this.pieces[count] = piece;
      const { velocity, origin, spin } = piece;
      // Solve the landing time once per frame; pieces stop on the level they were thrown from.
      const flight = Math.min((now - piece.start) / 1000, (2 * velocity.y) / 11 + 0.02);
      this.point.set(
        origin.x + velocity.x * flight,
        origin.y + velocity.y * flight - 5.5 * flight * flight,
        origin.z + velocity.z * flight,
      );
      this.rotation.setFromEuler(this.euler.set(spin.x * flight, spin.y * flight, spin.z * flight));
      this.scale.setScalar(piece.size * Math.min(1, (1 - age) * 4));
      this.chunks.setMatrixAt(count, this.transform.compose(this.point, this.rotation, this.scale));
      if (piece.hot) this.tint.copy(flame).multiplyScalar(1.9 * (1 - age) ** 4);
      else this.tint.setScalar(0);
      this.chunks.setColorAt(count++, this.tint.addScalar(0.045));
    }
    this.pieces.length = count;
    this.chunks.count = count;
    if (count) {
      this.chunks.instanceMatrix.needsUpdate = true;
      this.chunks.instanceColor!.needsUpdate = true;
    }
  }
  clear() {
    this.puffs.length = this.smoke.mesh.count = this.flashes.count = this.flashCount = 0;
    this.pieces.length = this.chunks.count = 0;
    for (const flash of this.lights) flash.power = flash.light.intensity = 0;
  }
  dispose() {
    this.clear();
    disposeObject(this.smoke.mesh);
    disposeObject(this.flashes);
    disposeObject(this.chunks);
    for (const { light } of this.lights) light.removeFromParent();
  }
}
