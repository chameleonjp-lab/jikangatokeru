import * as THREE from 'three/webgpu';
import { float, length, mix, pass, screenUV, smoothstep, vec2, vec4 } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { uFlow } from '../world/shaders/sharedUniforms';

/**
 * TSL PostProcessing（設計書 05 5-3 準拠）。
 * - Selective Bloom（threshold 0.95 で時間核・フロー時アバターのみ品よく発光）
 * - フロー連動ビネット（uFlow に比例して画面四隅が静かに深まる）
 * - 万一端末側で PostProcessing 構成に失敗した場合は自動的に直接描画へフォールバック
 */
export class MeltPostProcessing {
  private readonly renderer: THREE.WebGPURenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private postProcessing: THREE.PostProcessing | null = null;
  private useDirectFallback = false;

  constructor(
    renderer: THREE.WebGPURenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    try {
      const pp = new THREE.PostProcessing(renderer);
      const scenePass = pass(scene, camera);
      const scenePassColor = scenePass.getTextureNode('output');

      // Selective Bloom (threshold 0.95)
      const bloomPass = bloom(scenePassColor, 0.28, 0.45, 0.95);
      const combined = scenePassColor.add(bloomPass);

      // フロー連動ソフトビネット（通常時はほぼ無影響、uFlow 上昇で没入感を深化）
      const centered = screenUV.sub(vec2(0.5, 0.5));
      const dist = length(centered);
      const vigMask = smoothstep(float(0.38), float(0.88), dist);
      const vigStrength = float(0.06).add(uFlow.mul(0.28));
      const vignetteFactor = float(1.0).sub(vigMask.mul(vigStrength));

      pp.outputNode = vec4(mix(combined.rgb.mul(vignetteFactor), combined.rgb, float(0.0)), combined.a);
      this.postProcessing = pp;
    } catch {
      this.useDirectFallback = true;
    }
  }

  public render(): void {
    if (!this.useDirectFallback && this.postProcessing) {
      try {
        this.postProcessing.render();
        return;
      } catch {
        this.useDirectFallback = true;
      }
    }
    this.renderer.render(this.scene, this.camera);
  }
}
