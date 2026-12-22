/** Pure motion helpers shared by the battle scene and its tests. Times are monotonic milliseconds. */
const TAU = Math.PI * 2;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function lerpAngle(from: number, to: number, t: number) {
  let delta = (to - from) % TAU;
  if (delta > Math.PI) delta -= TAU;
  if (delta < -Math.PI) delta += TAU;
  return from + delta * t;
}

/** Learns how far apart engine snapshots arrive, so one glide lasts exactly one tick at any match speed. */
export class TickClock {
  interval = 100;
  private last = Number.NaN;
  private tick = Number.NaN;
  /** Returns true when the simulation has advanced since the previous call. */
  sample(tick: number, now: number) {
    if (tick === this.tick) return false;
    const elapsed = now - this.last;
    // A long gap is a pause or a hidden tab, not a slower match.
    if (elapsed > 0 && elapsed < 400) this.interval = clamp(this.interval * 0.7 + elapsed * 0.3, 20, 250);
    this.last = now;
    this.tick = tick;
    return true;
  }
}

/** Constant-speed segment between two snapshots. Holds the end value while no new snapshot arrives. */
export class Glide {
  private start = 0;
  private duration = 1;
  begin(now: number, duration: number) {
    this.start = now;
    this.duration = Math.max(1, duration);
  }
  progress(now: number) {
    return clamp((now - this.start) / this.duration, 0, 1);
  }
}

/** Distance covered by each track. A turn in place drives them in opposite directions. */
export function trackTravel(dx: number, dz: number, yaw: number, turn: number, halfGauge: number) {
  // The model faces -Z, so a positive yaw swings the right-hand (+X) track forwards.
  const ahead = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
  return { left: ahead - turn * halfGauge, right: ahead + turn * halfGauge };
}

/** Damped spring for the hull's nod under acceleration and recoil. */
export class Suspension {
  pitch = 0;
  roll = 0;
  private pitchRate = 0;
  private rollRate = 0;
  private speed = 0;
  /** `bearing` is the turret direction relative to the hull. */
  kick(bearing: number, strength: number) {
    this.pitchRate += Math.cos(bearing) * strength;
    this.rollRate += Math.sin(bearing) * strength;
  }
  step(dt: number, speed: number) {
    // Acceleration lifts the nose; braking dips it.
    this.pitchRate += clamp(speed - this.speed, -9, 9) * 0.045;
    this.speed = speed;
    const steps = Math.ceil(dt / 0.012);
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      this.pitchRate += (-190 * this.pitch - 13 * this.pitchRate) * h;
      this.rollRate += (-190 * this.roll - 13 * this.rollRate) * h;
      this.pitch = clamp(this.pitch + this.pitchRate * h, -0.075, 0.075);
      this.roll = clamp(this.roll + this.rollRate * h, -0.075, 0.075);
    }
  }
}

/** Ground slope under the hull. Cliff faces next to the tank are not something it is standing on. */
export function groundTilt(
  height: (x: number, z: number) => number,
  x: number,
  z: number,
  yaw: number,
  halfLength: number,
  halfWidth: number,
) {
  const center = height(x, z);
  const sample = (dx: number, dz: number) => {
    const h = height(x + dx, z + dz);
    return Math.abs(h - center) > 0.3 ? center : h;
  };
  const s = Math.sin(yaw),
    c = Math.cos(yaw);
  const front = sample(-s * halfLength, -c * halfLength),
    back = sample(s * halfLength, c * halfLength);
  const right = sample(c * halfWidth, -s * halfWidth),
    left = sample(-c * halfWidth, s * halfWidth);
  return {
    pitch: Math.atan2(front - back, 2 * halfLength),
    roll: Math.atan2(right - left, 2 * halfWidth),
  };
}
