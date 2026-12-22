import * as THREE from 'three';
import type { ModelEffects } from './effects';
import { disposeObject } from './geometry';
import { charMaterial } from './materials';

export const WRECK_LIMIT = 24;
const BURN = 5200,
  SINK = 7600,
  GONE = 9600;

interface Wreck {
  model: THREE.Group;
  start: number;
  groundY: number;
  turret: THREE.Group;
  seat: THREE.Vector3;
  heading: number;
  throwTo: THREE.Vector2;
  spin: number;
  nextPuff: number;
}

/** Takes over a destroyed tank's own meshes: chars them, throws the turret, burns, then settles into the sand. */
export class Wrecks {
  private items: Wreck[] = [];
  private point = new THREE.Vector3();
  constructor(private effects: ModelEffects) {}
  get count() {
    return this.items.length;
  }
  add(model: THREE.Group, now: number) {
    if (this.items.length >= WRECK_LIMIT) disposeObject(this.items.shift()!.model);
    const char = charMaterial();
    model.traverse((item) => {
      if (!(item instanceof THREE.Mesh) || item.name === 'contactShadow') return;
      // The rolling chassis owns its material; the rest are pooled.
      if (!item.material.userData.shared) item.material.dispose();
      item.material = char;
    });
    const { turret, modelScale } = model.userData;
    const a = Math.random() * Math.PI * 2;
    this.items.push({
      model,
      start: now,
      groundY: model.position.y,
      turret,
      seat: turret.position.clone(),
      heading: turret.rotation.y,
      throwTo: new THREE.Vector2(Math.cos(a), Math.sin(a)).multiplyScalar(0.55 / modelScale),
      spin: (Math.random() - 0.5) * 5,
      nextPuff: now + 240,
    });
  }
  /** Fog of war: a wreck outside the viewer's vision is hidden, not revealed. */
  setVisibility(visible: (x: number, z: number) => boolean) {
    for (const { model } of this.items) model.visible = visible(model.position.x, model.position.z);
  }
  update(now: number) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const wreck = this.items[i];
      const { model, turret, seat, throwTo } = wreck;
      const age = now - wreck.start;
      if (age >= GONE) {
        disposeObject(model);
        this.items.splice(i, 1);
        continue;
      }
      // Turret hops off its ring and comes to rest tilted against the hull.
      const t = Math.min(1, age / 720);
      const drop = 0.16 * t;
      turret.position.set(
        seat.x + throwTo.x * t,
        seat.y - drop * seat.y + Math.sin(t * Math.PI) * 1.5,
        seat.z + throwTo.y * t,
      );
      turret.rotation.set(0.34 * t + Math.sin(t * Math.PI) * 0.8, wreck.heading + wreck.spin * t * 0.5, 0.27 * t);
      if (age > SINK) model.position.y = wreck.groundY - ((age - SINK) / (GONE - SINK)) ** 2 * 1.5;
      if (model.visible && age < BURN && now >= wreck.nextPuff) {
        const strength = 1 - (age / BURN) * 0.6;
        wreck.nextPuff = now + 85 + Math.random() * 60;
        this.point.set((Math.random() - 0.5) * 0.7, 0.55, (Math.random() - 0.5) * 0.9);
        const origin = model.localToWorld(this.point);
        this.effects.burn(origin, now, 0.36 * strength, Math.random() < 0.55);
      }
    }
  }
  clear() {
    for (const { model } of this.items) disposeObject(model);
    this.items.length = 0;
  }
}
