import * as THREE from 'three/webgpu';
import {
  abs,
  clamp,
  color,
  float,
  fract,
  fwidth,
  length,
  max,
  min,
  mix,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { NORTH_GATE_CONFIG } from '../../core/constants';
import { uActiveTime, uMeltTime4, uPlayerPos } from './sharedUniforms';
import { fbm2D } from './noiseNodes';

type Vec2Node = ReturnType<typeof vec2>;

/**
 * 2D Curl Noise（スカラーポテンシャル fbm2D の偏微分回転、Compute Shader 非依存の純 TSL 実装）。
 */
function curlNoise2D(p: Vec2Node): Vec2Node {
  const eps = float(0.08);
  const n1 = fbm2D(p.add(vec2(0.0, eps)));
  const n2 = fbm2D(p.sub(vec2(0.0, eps)));
  const n3 = fbm2D(p.add(vec2(eps, 0.0)));
  const n4 = fbm2D(p.sub(vec2(eps, 0.0)));

  const dndy = n1.sub(n2).div(eps.mul(2.0));
  const dndx = n3.sub(n4).div(eps.mul(2.0));
  return vec2(dndy, dndx.negate());
}

/**
 * Zone 4：流体へ相転移するグリッド空間の床 TSL ノードマテリアル（03・05仕様 準拠）。
 * - 静止・低 uPhase 時: 漆黒の虚無 (#05060A) にモアレのない硬質な白シアン方眼グリッド (#BFEAFF, fwidth使用)
 * - 高 uPhase 時: 2D Curl Noise で座標と頂点高さが3次元オーロラ流体へ相転移
 *   （シアン #14B8FA ・マゼンタ #D938C7 ・アンバー #FFA640）
 * - すべての時間変化は uActiveTime 駆動 → 立ち止まった瞬間にオーロラ流体が彫刻のように完全凍結
 */
export function createZone4GridFluidMaterial(): {
  material: THREE.MeshBasicNodeMaterial;
  uPhase: ReturnType<typeof uniform<number>>;
} {
  const uPhase = uniform(0.0);

  // 頂点変位（uPhase 上昇で3次元流体波面へ隆起）
  const wp = positionWorld.xz;
  const vCurl = curlNoise2D(wp.mul(0.055).add(vec2(uActiveTime.mul(0.14), uActiveTime.mul(-0.11))));
  const waveY = sin(wp.x.mul(0.18).add(vCurl.x.mul(3.0)).add(uActiveTime.mul(0.9)))
    .mul(sin(wp.y.mul(0.18).add(vCurl.y.mul(3.0)).sub(uActiveTime.mul(0.7))))
    .mul(uPhase)
    .mul(1.35);

  // プレイヤー足元付近は歩行の安定感のため波高を穏やかに抑える
  const distPlayer = length(wp.sub(uPlayerPos.xz));
  const calmNearPlayer = smoothstep(float(1.5), float(7.0), distPlayer);
  const displacedPos = vec3(positionLocal.x, positionLocal.y.add(waveY.mul(calmNearPlayer)), positionLocal.z);

  // フラグメント：Curl Noise でグリッド座標を渦状に歪める
  const fCurl = curlNoise2D(wp.mul(0.065).add(vec2(uActiveTime.mul(0.16), uActiveTime.mul(-0.13))));
  const warpedCoord = wp.mul(0.5).add(fCurl.mul(uPhase).mul(3.8));

  // fwidth() によるアンチエイリアス済み方眼グリッド
  const gridDeriv = max(fwidth(warpedCoord), vec2(0.002, 0.002));
  const gridDist = abs(fract(warpedCoord.sub(0.5)).sub(0.5)).div(gridDeriv);
  const lineWidth = mix(float(1.15), float(2.8), uPhase);
  const gridMask = float(1.0).sub(clamp(min(min(gridDist.x, gridDist.y), float(1.0)).div(lineWidth), 0.0, 1.0));

  // オーロラ3色ブレンド（シアン #14B8FA / マゼンタ #D938C7 / アンバー #FFA640）
  const swirl = fbm2D(warpedCoord.mul(0.28).add(vec2(uActiveTime.mul(0.12), uActiveTime.mul(-0.09))));
  const cVoid = color(0x05060a);
  const cGrid = color(0xbfeaff);
  const cCyan = color(0x14b8fa);
  const cMagenta = color(0xd938c7);
  const cAmber = color(0xffa640);

  const aurora1 = mix(cCyan, cMagenta, smoothstep(float(0.25), float(0.75), swirl));
  const auroraCol = mix(aurora1, cAmber, smoothstep(float(0.58), float(0.92), fCurl.x.mul(0.5).add(0.5)));

  // 相転移：硬質グリッド線 -> 発光オーロラ流体膜
  const lineColor = mix(cGrid, auroraCol.mul(1.65), uPhase);
  const fluidVeil = auroraCol.mul(swirl).mul(uPhase).mul(0.72);
  const combined = mix(cVoid, lineColor, gridMask).add(fluidVeil);

  // 遠方エッジのソフトフェード（虚無へ溶け込む）
  const edgeFade = smoothstep(float(35.0), float(24.0), max(abs(wp.x), abs(wp.y.add(72.0))));

  const material = new THREE.MeshBasicNodeMaterial();
  material.positionNode = displacedPos;
  material.colorNode = mix(cVoid, combined, edgeFade);

  return { material, uPhase };
}

/**
 * 北門（z: -30 〜 -38）の床面浸食ブレンド TSL マテリアル（白石材 → 漆黒シアン方眼）。
 */
export function createNorthGateFloorMaterial(): THREE.MeshStandardNodeMaterial {
  const p = positionWorld.xz;
  const tLinear = clamp(
    float(NORTH_GATE_CONFIG.Z_START).sub(p.y).div(
      float(NORTH_GATE_CONFIG.Z_START - NORTH_GATE_CONFIG.Z_END)
    ),
    0.0,
    1.0
  );
  const n = fbm2D(p.mul(0.42).add(vec2(uMeltTime4.mul(0.05), 4.1)));
  const blend = smoothstep(float(0.12), float(0.88), tLinear.add(n.sub(0.5).mul(0.35)));
  const seam = smoothstep(float(0.14), float(0.0), abs(blend.sub(0.5)));

  const mat = new THREE.MeshStandardNodeMaterial();
  mat.colorNode = mix(mix(color(0xf2ece1), color(0x05060a), blend), color(0xbfeaff), seam.mul(0.85));
  mat.roughnessNode = mix(float(0.85), float(0.2), blend);
  mat.emissiveNode = color(0x14b8fa).mul(seam).mul(1.2);
  return mat;
}
