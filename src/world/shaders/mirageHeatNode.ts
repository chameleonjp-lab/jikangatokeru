import * as THREE from 'three/webgpu';
import {
  abs,
  clamp,
  color,
  float,
  mix,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { SOUTH_GATE_CONFIG, ZONE3_LAYOUT } from '../../core/constants';
import { uActiveTime, uMeltTime3, uVelocity } from './sharedUniforms';
import { fbm2D } from './noiseNodes';

export interface Zone3ViaductSegment {
  readonly id: string;
  readonly zMin: number;
  readonly zMax: number;
  readonly centerZ: number;
  readonly length: number;
}

function clampCPU(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Zone 3 高架道路断片（初期中心 z=48, 72, 94 / 長さ10m）の決定論的位置・伸縮計算。
 * - 通常歩行 (velocity <= 0.7) では dashPull が増えず、14mの隙間を渡れない
 * - ダッシュ (velocity > 0.7) で dashPull (0..1) が上昇し、遠方高架が -Z 側へ引き寄せられつつ
 *   残像的に伸長して橋が繋がる。立ち止まった瞬間にそのまま硬質凍結する。
 * - uMeltTime3 > 13.0 で過融解（崩落・消滅）。
 */
export function getZone3ViaductSegments(
  dashPull: number,
  meltTime3: number,
  isSettled: boolean
): Zone3ViaductSegment[] {
  if (!isSettled && meltTime3 > ZONE3_LAYOUT.OVERMELT_LIMIT) {
    return [];
  }

  const pull = isSettled ? 1.0 : clampCPU(dashPull, 0.0, 1.0);
  const raw = [
    { id: 'Viaduct_1', zMin: 43.0 - 1.5 * pull, zMax: 53.0 + 3.5 * pull },
    { id: 'Viaduct_2', zMin: 67.0 - 13.5 * pull, zMax: 77.0 + 2.5 * pull },
    { id: 'Viaduct_3', zMin: 89.0 - 11.5 * pull, zMax: 99.0 + 1.5 * pull },
  ];

  return raw.map((r) => ({
    id: r.id,
    zMin: r.zMin,
    zMax: r.zMax,
    centerZ: (r.zMin + r.zMax) * 0.5,
    length: r.zMax - r.zMin,
  }));
}

/**
 * Zone 3 通行可能判定（CPU / GPU 同期）。
 * 時間核3解放後は塩湖全体が星と残照を映す通行可能な完全鏡面へ定着する。
 */
export function isPointWalkableInZone3(
  px: number,
  pz: number,
  dashPull: number,
  meltTime3: number,
  isSettled: boolean
): boolean {
  if (isSettled) return true;
  // 入口岸 (z <= 43.5) と聖域 (z >= 98.0) は常時安全
  if (pz <= ZONE3_LAYOUT.SHORE_Z_MAX || pz >= ZONE3_LAYOUT.SANCTUARY_Z_MIN) {
    return true;
  }
  if (Math.abs(px) > ZONE3_LAYOUT.VIADUCT_X_HALF) {
    return false;
  }
  const segs = getZone3ViaductSegments(dashPull, meltTime3, false);
  for (const s of segs) {
    if (pz >= s.zMin && pz <= s.zMax) {
      return true;
    }
  }
  return false;
}

/**
 * Zone 3 鏡面塩湖＋陽炎（ヒートヘイズ）TSL マテリアル（03・05仕様 準拠）。
 * - 移動するほど陽炎ノイズが強まり、空（#2C1B47 → #FF6B35）と水面の境界が溶ける
 * - 静止時は uActiveTime 停止により水面波紋もピタリと凍結
 * - 時間核3解放後は陽炎が静まり、星と残照が澄んで映る鏡の道へ変容
 */
export function createZone3SaltLakeMaterial(): {
  material: THREE.MeshPhysicalNodeMaterial;
  uSettled: ReturnType<typeof uniform<number>>;
} {
  const uSettled = uniform(0.0);
  const p = positionWorld.xz;

  // 陽炎強度（移動速度＋累積融解度、解放後は静まる）
  const hazeIntensity = clamp(uVelocity.mul(0.75).add(uMeltTime3.div(16.0)), 0.0, 1.2)
    .mul(float(1.0).sub(uSettled.mul(0.85)));

  const hazeNoise = fbm2D(p.mul(0.18).add(vec2(uActiveTime.mul(0.45), uActiveTime.mul(-0.9))));
  const shimmer = sin(p.y.mul(0.55).sub(uActiveTime.mul(3.5)).add(hazeNoise.mul(5.0)))
    .mul(0.5)
    .add(0.5);

  // マジックアワー空の反転鏡像グラデーション (#2C1B47 → #FF6B35)
  const horizonT = smoothstep(float(36.0), float(108.0), p.y.add(hazeNoise.sub(0.5).mul(14.0).mul(hazeIntensity)));
  const skyMirror = mix(color(0x2c1b47), color(0xff6b35), horizonT);

  // 解放後の星点描（静謐な星空反射）
  const starHash = fbm2D(p.mul(1.85));
  const stars = smoothstep(float(0.78), float(0.86), starHash).mul(uSettled);

  const lakeCol = mix(skyMirror, color(0xffaa66), shimmer.mul(hazeIntensity).mul(0.28));
  const finalCol = lakeCol.add(vec3(1.0, 0.96, 0.9).mul(stars).mul(0.9));

  const material = new THREE.MeshPhysicalNodeMaterial();
  material.colorNode = finalCol;
  material.metalnessNode = mix(float(0.88), float(0.96), uSettled);
  material.roughnessNode = mix(float(0.04).add(hazeIntensity.mul(0.12)), float(0.02), uSettled);
  material.emissiveNode = color(0xff6b35).mul(horizonT).mul(0.22).add(vec3(0.85, 0.9, 1.0).mul(stars).mul(0.6));

  return { material, uSettled };
}

/**
 * 南階段・南門（z: 30 〜 38）の床面浸食ブレンド TSL マテリアル（白石材 → 浅い鏡面塩湖）。
 */
export function createSouthGateFloorMaterial(): THREE.MeshStandardNodeMaterial {
  const p = positionWorld.xz;
  const tLinear = clamp(
    p.y.sub(float(SOUTH_GATE_CONFIG.Z_START)).div(
      float(SOUTH_GATE_CONFIG.Z_END - SOUTH_GATE_CONFIG.Z_START)
    ),
    0.0,
    1.0
  );
  const n = fbm2D(p.mul(0.42).add(vec2(3.2, uMeltTime3.mul(0.06))));
  const blend = smoothstep(float(0.12), float(0.88), tLinear.add(n.sub(0.5).mul(0.35)));
  const seam = smoothstep(float(0.12), float(0.0), abs(blend.sub(0.5)));

  const mat = new THREE.MeshStandardNodeMaterial();
  mat.colorNode = mix(mix(color(0xf2ece1), color(0x3a2648), blend), color(0xff6b35), seam.mul(0.5));
  mat.roughnessNode = mix(float(0.85), float(0.08), blend);
  mat.metalnessNode = mix(float(0.02), float(0.82), blend);
  return mat;
}
