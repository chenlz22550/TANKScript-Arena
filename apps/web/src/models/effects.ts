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
}
const capacity = 384;
const vapor = new THREE.Color(0xb6c0c2),
  dust = new THREE.Color(0xab8361);
const flame = new THREE.Color(0xff5612),
  hot = new THREE.Color(0xffe59d);
const flashLimit = 160;
const fireColor = new THREE.Color(0xffa031),
  smokeColor = new THREE.Color(0x29262a);

// One billboard batch for smoke and embers. The quad is expanded in view space to face all camera angles.
function plume() {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const opacity = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
  geometry.setAttribute('fade', opacity);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `
      attribute float fade;
      varying vec2 coord;
      varying vec4 tint;
      void main(){
        coord = uv*2.-1.;
        tint = vec4(instanceColor,fade);
        vec4 center = modelViewMatrix*instanceMatrix[3];
        center.xy += position.xy * instanceMatrix[0].x;
        gl_Position=projectionMatrix*center;
      }`,
    fragmentShader: `
      varying vec2 coord;
      varying vec4 tint;
      void main(){
        float d=length(coord);
        float wisps=sin(coord.x*13.+sin(coord.y*5.))*cos(coord.y*9.)*.07;
        gl_FragColor=vec4(tint.rgb,tint.a*(1.-smoothstep(.14,.98,d+wisps)));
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
  return { mesh, opacity };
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
    scene.add(this.smoke.mesh, this.flashes);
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
  update(now: number) {
    const { mesh, opacity } = this.smoke;
    let count = 0;
    for (const puff of this.puffs) {
      const { origin, radius, spark, source, drift } = puff;
      const age = (now - puff.start) / (puff.lifetime ?? (spark ? 680 : 1550));
      if (age >= 1 || (source && (!source.visible || !source.parent))) continue;
      this.puffs[count] = puff;
      const size = radius * (spark ? 0.162 : 0.95 + age * 2.38);
      this.transform
        .makeScale(size, size, size)
        .setPosition(
          origin.x + (drift + 0.48) * age * radius,
          origin.y + age * (spark ? 2.9 : puff.tint ? 0.65 : 1.82) * radius,
          origin.z + drift * age * radius,
        );
      mesh.setMatrixAt(count, this.transform);
      mesh.setColorAt(count, puff.tint ?? (spark ? fireColor : smokeColor));
      opacity.setX(count++, (spark ? 1 : puff.tint === vapor ? 0.48 : 0.8) * (1 - age));
    }
    this.puffs.length = count;
    mesh.count = count;
    if (count) {
      opacity.needsUpdate = true;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
    this.flashes.count = this.flashCount;
    if (this.flashCount) {
      this.flashes.instanceMatrix.needsUpdate = true;
      this.flashes.instanceColor!.needsUpdate = true;
    }
    this.flashCount = 0;
  }
  clear() {
    this.puffs.length = this.smoke.mesh.count = this.flashes.count = this.flashCount = 0;
  }
  dispose() {
    this.clear();
    disposeObject(this.smoke.mesh);
    disposeObject(this.flashes);
  }
}
