import { expect, it } from 'vitest';
import { QualityGovernor, qualityLevels } from './quality';
import { Glide, groundTilt, lerpAngle, Suspension, TickClock, trackTravel } from './unitMotion';

it('moves at a constant speed for one tick, then holds', () => {
  const glide = new Glide();
  glide.begin(1000, 100);
  const steps = [0, 25, 50, 75, 100].map((t) => glide.progress(1000 + t));
  for (let i = 1; i < steps.length; i++) expect(steps[i] - steps[i - 1]).toBeCloseTo(0.25);
  expect(glide.progress(5000)).toBe(1);
});

it('turns through the shorter arc', () => {
  expect(lerpAngle(3, -3, 0.5)).toBeCloseTo(Math.PI, 5);
  expect(Math.abs(lerpAngle(0.1, 0.1 + Math.PI * 2, 1) - 0.1)).toBeLessThan(1e-9);
});

it('learns the tick interval across speed changes, and ignores pauses and repeated snapshots', () => {
  const clock = new TickClock();
  let now = 0;
  for (let tick = 0; tick < 30; tick++) {
    now += 33;
    clock.sample(tick, now);
  }
  expect(clock.interval).toBeCloseTo(33, 0);
  const learned = clock.interval;
  expect(clock.sample(29, now + 10)).toBe(false);
  expect(clock.sample(30, now + 60000)).toBe(true);
  expect(clock.interval).toBe(learned);
});

it('drives both tracks forwards together and in opposite directions when turning in place', () => {
  const ahead = trackTravel(0, -1, 0, 0, 0.5);
  expect(ahead).toEqual({ left: 1, right: 1 });
  const spin = trackTravel(0, 0, 0, 0.2, 0.5);
  expect(spin.right).toBeCloseTo(0.1);
  expect(spin.left).toBeCloseTo(-0.1);
  // Heading east in the scene (+X) means a yaw of -90 degrees.
  expect(trackTravel(1, 0, -Math.PI / 2, 0, 0.5).left).toBeCloseTo(1);
});

it('raises the nose uphill, rolls with a side slope and ignores cliffs', () => {
  const uphill = groundTilt((_, z) => -z * 0.1, 0, 0, 0, 1, 0.5);
  expect(uphill.pitch).toBeCloseTo(Math.atan(0.1));
  expect(uphill.roll).toBeCloseTo(0);
  expect(groundTilt((x) => x * 0.1, 0, 0, 0, 1, 0.5).roll).toBeCloseTo(Math.atan(0.1));
  expect(groundTilt((x) => (x > 0.2 ? 2.4 : 0), 0, 0, 0, 1, 0.5).roll).toBeCloseTo(0);
});

it('keeps suspension small and returns to rest', () => {
  const s = new Suspension();
  s.kick(0, 4);
  let peak = 0;
  for (let i = 0; i < 120; i++) {
    s.step(1 / 60, 0);
    peak = Math.max(peak, Math.abs(s.pitch));
  }
  expect(peak).toBeGreaterThan(0.01);
  expect(peak).toBeLessThanOrEqual(0.075);
  expect(Math.abs(s.pitch)).toBeLessThan(1e-3);
});

it('degrades under sustained load, ignores hidden tabs and recovers slowly', () => {
  const q = new QualityGovernor();
  const run = (dt: number, ms: number) => {
    for (let t = 0; t < ms; t += dt) q.frame(dt);
  };
  run(16.7, 5000);
  for (let i = 0; i < 50; i++) q.frame(900);
  expect(q.level).toBe(0);
  run(40, 20000);
  expect(q.level).toBe(qualityLevels.length - 1);
  expect(qualityLevels[q.level].bloom).toBe(false);
  run(16.7, 6000);
  expect(q.level).toBe(qualityLevels.length - 1);
  run(16.7, 130000);
  expect(q.level).toBeLessThan(qualityLevels.length - 1);
});
