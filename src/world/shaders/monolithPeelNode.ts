import * as THREE from 'three/webgpu';
import {
  abs,
  clamp,
  color,
  float,
  max,
  mix,
  normalLocal,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { EAST_GATE_CONFIG, ZONE2_LAYOUT } from '../../core/constants';
import { uActiveTime, uMeltTime2 } from './sharedUniforms';
import { fbm2D } from './noiseNodes';

function clampCPU(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstepCPU(e0: number, e1: number, x: number): number {
  const t = clampCPU((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Zone 2 中央交差帯（青＋黄＝エメラルドグリーン）の緑強度を評価（GPU/CPU 共通数式）。
 * - uMeltTime2 = 4.0 〜 11.5: 緑強度 > 0.55 で発光石橋が浮上・通行可能
 * - uMeltTime2 > 12.5: 西からの赤塗料流入で濁ったダークグレーへ退色、緑強度 < 0.55 で沈下
 */
export function evaluateZone2GreenIntensity(meltTime2: number, isSettled: boolean): number {
  if (isSettled) return 1.0;
  const mixIn = smoothstepCPU(2.0, 4.5, meltTime2);
  const redFlood = smoothstepCPU(11.3, 12.6, meltTime2);
  return mixIn * (1.0 - 0.72 * redFlood);
}

export function isPointInsideZone2Chasm(px: number, pz: number): boolean {
  return (
    px > ZONE2_LAYOUT.CHASM_X_MIN &&
    px < ZONE2_LAYOUT.CHASM_X_MAX &&
    Math.abs(pz) <= ZONE2_LAYOUT.Z_MAX
  );
}

export function isPointOnZone2GreenBridge(
  px: number,
  pz: number,
  meltTime2: number,
  isSettled: boolean
): boolean {
  if (!isPointInsideZone2Chasm(px, pz)) return true;
  if (Math.abs(pz) > ZONE2_LAYOUT.BRIDGE_Z_HALF) return false;
  return evaluateZone2GreenIntensity(meltTime2, isSettled) > ZONE2_LAYOUT.GREEN_THRESHOLD;
}

/**
 * Zone 2 モノリス本体用 PBR 色剥離 TSL マテリアル（05仕様 4-3 準拠）。
 * - positionWorld.y + ノイズの剥離ラインが uMeltTime2 に応じて上から下へ降下
 * - 剥がれた領域：真っ白な乾いた石膏 (#F7F7F5, Roughness 0.92)
 * - 残った塗料：原色 (#E62E2D / #1B5BFF / #F5C400, Roughness 0.15)
 * - 境界帯の頂点のみ法線方向へ僅かに押し出し、塗料のめくれ・厚みを表現
 */
export function createMonolithPeelMaterial(
  paintHex: number,
  monolithHeight: number,
  delayOffset = 0.0
): THREE.MeshStandardNodeMaterial {
  const effectiveMelt = max(float(0.0), uMeltTime2.sub(float(delayOffset)));
  const peelProgress = clamp(effectiveMelt.div(11.5), 0.0, 1.0);

  const noiseVal = fbm2D(positionWorld.xz.mul(0.55).add(vec2(positionWorld.y.mul(0.25), 1.7)));
  const peelLineY = float(monolithHeight).mul(float(1.0).sub(peelProgress)).add(noiseVal.sub(0.5).mul(2.4));

  // y > peelLineY が剥離済み石膏 (1.0)、y < peelLineY が濡れた原色塗料 (0.0)
  const peeledMask = smoothstep(peelLineY.sub(0.18), peelLineY.add(0.18), positionWorld.y);

  // 剥離境界付近の「めくれ」押し出し（厚み表現）
  const curlBand = smoothstep(float(0.55), float(0.0), abs(positionWorld.y.sub(peelLineY)))
    .mul(smoothstep(float(0.02), float(0.12), peelProgress));
  const displacedPos = positionLocal.add(normalLocal.mul(curlBand.mul(0.14)));

  const plasterColor = color(0xf7f7f5);
  const paintColor = color(paintHex);

  const mat = new THREE.MeshStandardNodeMaterial();
  mat.positionNode = displacedPos;
  mat.colorNode = mix(paintColor, plasterColor, peeledMask);
  mat.roughnessNode = mix(float(0.15), float(0.92), peeledMask);
  mat.metalnessNode = mix(float(0.08), float(0.0), peeledMask);
  return mat;
}

/**
 * Zone 2 床面 Domain Warping マーブリング TSL マテリアル（05仕様 4-3 & 08仕様 2-2 準拠）。
 * - 北から青 (#1B5BFF)、南から黄 (#F5C400) が流出して中央でエメラルド (#00B87C) に混色
 * - 過融解 (> 12.5) で西から赤 (#E62E2D) が流入し濁ったダークグレー (#4A484C) へ退色
 * - 時間核2解放後は澄んだ虹色マーブリングへ浄化定着
 */
export function createZone2FloorMaterial(): {
  material: THREE.MeshStandardNodeMaterial;
  uSettled: ReturnType<typeof uniform<number>>;
} {
  const uSettled = uniform(0.0);
  const p = positionWorld.xz;

  // 軽量 2パス Domain Warping（静止時は uActiveTime 停止で完全凍結）
  const q1 = vec2(
    fbm2D(p.mul(0.08).add(vec2(uActiveTime.mul(0.08), 0.0))),
    fbm2D(p.mul(0.08).add(vec2(5.2, uActiveTime.mul(-0.07).add(1.3))))
  );
  const warpVal = fbm2D(p.mul(0.11).add(q1.mul(2.4)));

  const spread = clamp(uMeltTime2.div(6.0), 0.0, 1.0);
  const redFlood = smoothstep(float(11.3), float(12.6), uMeltTime2).mul(float(1.0).sub(uSettled));

  // 北からの青流出 (z < 0 側から中央へ拡大)
  const blueReach = float(-20.0).add(spread.mul(26.0)).add(warpVal.sub(0.5).mul(6.0));
  const blueMask = smoothstep(blueReach.add(3.0), blueReach.sub(3.0), p.y).mul(smoothstep(float(0.1), float(1.5), uMeltTime2));

  // 南からの黄流出 (z > 0 側から中央へ拡大)
  const yellowReach = float(20.0).sub(spread.mul(26.0)).add(warpVal.sub(0.5).mul(6.0));
  const yellowMask = smoothstep(yellowReach.sub(3.0), yellowReach.add(3.0), p.y).mul(smoothstep(float(0.1), float(1.5), uMeltTime2));

  // 青＋黄の交差混色 → エメラルドグリーン (#00B87C)
  const mixIn = smoothstep(float(2.0), float(4.5), uMeltTime2);
  const greenMask = clamp(blueMask.mul(yellowMask).mul(1.8), 0.0, 1.0)
    .mul(mixIn)
    .mul(float(1.0).sub(redFlood.mul(0.85)));

  // ベース石床 (#DCDFE4)
  const baseStone = color(0xdcdfe4);
  const cBlue = color(0x1b5bff);
  const cYellow = color(0xf5c400);
  const cEmerald = color(0x00b87c);
  const cRed = color(0xe62e2d);
  const cMud = color(0x4a484c);

  let col = mix(baseStone, cBlue, blueMask.mul(0.85));
  col = mix(col, cYellow, yellowMask.mul(0.85));
  col = mix(col, cEmerald, greenMask);

  // 過融解時の赤流入＆濁り (#4A484C)
  const redWave = smoothstep(float(40.0).add(redFlood.mul(52.0)), float(36.0).add(redFlood.mul(48.0)), p.x);
  col = mix(col, mix(cRed, cMud, 0.72), redFlood.mul(redWave));

  // 時間核2解放後：澄んだ虹色マーブリング浄化
  const rainbow = vec3(
    sin(warpVal.mul(6.283).add(0.0)).mul(0.42).add(0.55),
    sin(warpVal.mul(6.283).add(2.094)).mul(0.42).add(0.55),
    sin(warpVal.mul(6.283).add(4.188)).mul(0.42).add(0.55)
  );
  const finalCol = mix(col, mix(baseStone, rainbow, 0.55), uSettled);

  const paintPresence = clamp(blueMask.add(yellowMask).add(redFlood), 0.0, 1.0);

  const material = new THREE.MeshStandardNodeMaterial();
  material.colorNode = finalCol;
  material.roughnessNode = mix(float(0.82), float(0.16), paintPresence);
  material.metalnessNode = float(0.05);
  material.emissiveNode = cEmerald.mul(greenMask).mul(0.35);

  return { material, uSettled };
}

/**
 * 東門（x: 30 〜 38）の床面浸食ブレンド TSL マテリアル（石材 → 美術館石床＋絵の具の亀裂）。
 */
export function createEastGateFloorMaterial(): THREE.MeshStandardNodeMaterial {
  const p = positionWorld.xz;
  const tLinear = clamp(
    p.x.sub(float(EAST_GATE_CONFIG.X_START)).div(
      float(EAST_GATE_CONFIG.X_END - EAST_GATE_CONFIG.X_START)
    ),
    0.0,
    1.0
  );
  const n = fbm2D(p.mul(0.45).add(vec2(1.4, uMeltTime2.mul(0.05))));
  const blend = smoothstep(float(0.12), float(0.88), tLinear.add(n.sub(0.5).mul(0.35)));
  const seam = smoothstep(float(0.12), float(0.0), abs(blend.sub(0.5)));

  const mat = new THREE.MeshStandardNodeMaterial();
  mat.colorNode = mix(mix(color(0xf2ece1), color(0xdcdfe4), blend), color(0x1b5bff), seam.mul(0.45));
  mat.roughnessNode = mix(float(0.85), float(0.75), blend);
  return mat;
}
