export interface QualityLevel {
  pixelRatio: number;
  bloom: boolean;
}
/** Best first. Resolution goes before the glow, which carries more of the picture. */
export const qualityLevels: QualityLevel[] = [
  { pixelRatio: 2, bloom: true },
  { pixelRatio: 1.4, bloom: true },
  { pixelRatio: 1, bloom: true },
  { pixelRatio: 1, bloom: false },
];

const WINDOW = 1500;
const SLOW = 1000 / 45;
const FAST = 1000 / 56;

/** Steps down after a sustained slow window, and back up only after a much longer smooth stretch. */
export class QualityGovernor {
  level = 0;
  private elapsed = 0;
  private frames = 0;
  private smooth = 0;
  private patience = 12000;
  /** Feed the time since the previous frame. Returns true when `level` has changed. */
  frame(dt: number) {
    // Hidden tabs and one-off hitches such as shader compilation say nothing about steady cost.
    if (dt > 250 || dt <= 0) {
      this.elapsed = this.frames = 0;
      return false;
    }
    this.elapsed += dt;
    this.frames++;
    if (this.elapsed < WINDOW) return false;
    const mean = this.elapsed / this.frames;
    const span = this.elapsed;
    this.elapsed = this.frames = 0;
    if (mean > SLOW) {
      this.smooth = 0;
      if (this.level === qualityLevels.length - 1) return false;
      this.level++;
      // Each failure makes the next attempt to climb back wait longer.
      this.patience = Math.min(120000, this.patience * 1.8);
      return true;
    }
    this.smooth = mean < FAST ? this.smooth + span : 0;
    if (this.level === 0 || this.smooth < this.patience) return false;
    this.smooth = 0;
    this.level--;
    return true;
  }
}
