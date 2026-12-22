import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { QualityGovernor, qualityLevels } from './quality';

/** Only HDR sources (muzzle fire, beams, lamps) exceed this; sunlit ground stays below it. */
const THRESHOLD = 1.35;

/** HDR scene target with MSAA, bloom at half the CSS resolution, then tone mapping. */
export class PostFx {
  readonly governor = new QualityGovernor();
  private composer: EffectComposer;
  private pass: RenderPass;
  private bloom: UnrealBloomPass;
  private output = new OutputPass();
  private last = 0;
  private width = 1;
  private height = 1;

  constructor(
    private renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
  ) {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, target);
    this.pass = new RenderPass(scene, camera);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.5, THRESHOLD);
    this.composer.addPass(this.pass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.output);
  }
  setScene(scene: THREE.Scene) {
    this.pass.scene = scene;
  }
  setSize(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.apply();
  }
  private apply() {
    const { pixelRatio, bloom } = qualityLevels[this.governor.level];
    const ratio = Math.min(pixelRatio, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height, false);
    // Dense pixels already hide most stair-steps, so they need fewer samples.
    const samples = ratio > 1.5 ? 2 : 4;
    for (const target of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      if (target.samples === samples) continue;
      target.samples = samples;
      target.dispose();
    }
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(this.width, this.height);
    // A blur gains nothing from dense pixels, and this keeps the glow equally wide on every display.
    this.bloom.setSize(this.width, this.height);
    this.bloom.enabled = bloom;
  }
  render(now: number) {
    if (this.last && this.governor.frame(now - this.last)) this.apply();
    this.last = now;
    this.composer.render();
  }
  dispose() {
    this.pass.dispose();
    this.bloom.dispose();
    this.output.dispose();
    this.composer.dispose();
  }
}
