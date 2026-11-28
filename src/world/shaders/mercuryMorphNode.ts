import * as THREE from 'three/webgpu';
import {
  abs,
  clamp,
  color,
  float,
  fract,
  length,
  max,
  mix,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { WEST_GATE_CONFIG, ZONE1_LAYOUT } from '../../core/constants';
import { uActiveTime, uMeltTime1 } from './sharedUniforms';
import { fbm2D } from './noiseNodes';

export interface MercuryBlobSpec {
  readonly id: string;
  readonly kind: 'table' | 'chair' | 'column' | 'pedestal';
  readonly startX: number;
  readonly startY: number;
  readonly startZ: number;
  readonly bridgeX: number;
  readonly bridgeZ: number;
  readonly rBase: number;
  readonly rBridge: number;
  readonly tStart: number;
  readonly tArrive: number;
  readonly tRiseStart: number;
  readonly tRiseEnd: number;
  readonly orbitAngle: number;
}

export interface MercuryBlobState {
  readonly id: string;
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly r: number;
  readonly morphFactor: number;
}

/**
 * Zone 1（水銀の部屋）の8基の鏡面家具・柱マスターデータ（08仕様 2-1 準拠）。
 * - 第1の裂け目 (x: -48..-58): 3基、ゴールデンタイム uMeltTime1 = 2.5 〜 8.5
 * - 第2の裂け目 (x: -66..-76): 5基、ゴールデンタイム uMeltTime1 = 5.5 〜 12.0
 * - 過融解 (uMeltTime1 > 12.5): すべて頭上 (y > 2.5) へ浮上し足場消失
 */
export const ZONE1_MERCURY_SPECS: readonly MercuryBlobSpec[] = [
  // Chasm 1 (x: -48..-58)
  {
    id: 'M1_Table',
    kind: 'table',
    startX: -46.5,
    startY: 0.9,
    startZ: -6.0,
    bridgeX: -49.6,
    bridgeZ: -0.6,
    rBase: 1.4,
    rBridge: 2.35,
    tStart: 0.0,
    tArrive: 2.5,
    tRiseStart: 8.5,
    tRiseEnd: 11.2,
    orbitAngle: 0.0,
  },
  {
    id: 'M1_Column',
    kind: 'column',
    startX: -53.0,
    startY: 2.2,
    startZ: 7.0,
    bridgeX: -53.0,
    bridgeZ: 0.4,
    rBase: 1.5,
    rBridge: 2.45,
    tStart: 0.0,
    tArrive: 2.5,
    tRiseStart: 8.5,
    tRiseEnd: 11.4,
    orbitAngle: 0.8,
  },
  {
    id: 'M1_Chair',
    kind: 'chair',
    startX: -59.5,
    startY: 0.9,
    startZ: -6.5,
    bridgeX: -56.4,
    bridgeZ: -0.5,
    rBase: 1.4,
    rBridge: 2.35,
    tStart: 0.0,
    tArrive: 2.5,
    tRiseStart: 8.5,
    tRiseEnd: 11.2,
    orbitAngle: 1.6,
  },
  // Chasm 2 (x: -66..-76)
  {
    id: 'M2_ChairA',
    kind: 'chair',
    startX: -64.5,
    startY: 1.0,
    startZ: 8.5,
    bridgeX: -67.3,
    bridgeZ: 0.7,
    rBase: 1.3,
    rBridge: 2.15,
    tStart: 1.0,
    tArrive: 5.5,
    tRiseStart: 12.0,
    tRiseEnd: 13.4,
    orbitAngle: 2.4,
  },
  {
    id: 'M2_TableA',
    kind: 'table',
    startX: -69.0,
    startY: 2.6,
    startZ: -9.0,
    bridgeX: -69.2,
    bridgeZ: -0.8,
    rBase: 1.3,
    rBridge: 2.15,
    tStart: 1.2,
    tArrive: 5.5,
    tRiseStart: 12.0,
    tRiseEnd: 13.2,
    orbitAngle: 3.2,
  },
  {
    id: 'M2_Column',
    kind: 'column',
    startX: -71.0,
    startY: 3.1,
    startZ: 9.5,
    bridgeX: -71.0,
    bridgeZ: 0.5,
    rBase: 1.4,
    rBridge: 2.25,
    tStart: 1.4,
    tArrive: 5.5,
    tRiseStart: 12.0,
    tRiseEnd: 13.0,
    orbitAngle: 4.0,
  },
  {
    id: 'M2_Pedestal',
    kind: 'pedestal',
    startX: -73.0,
    startY: 2.4,
    startZ: -8.5,
    bridgeX: -72.8,
    bridgeZ: -0.7,
    rBase: 1.3,
    rBridge: 2.15,
    tStart: 1.2,
    tArrive: 5.5,
    tRiseStart: 12.0,
    tRiseEnd: 13.2,
    orbitAngle: 4.8,
  },
  {
    id: 'M2_ChairB',
    kind: 'chair',
    startX: -77.5,
    startY: 1.0,
    startZ: 8.0,
    bridgeX: -74.7,
    bridgeZ: 0.6,
    rBase: 1.3,
    rBridge: 2.15,
    tStart: 1.0,
    tArrive: 5.5,
    tRiseStart: 12.0,
    tRiseEnd: 13.4,
    orbitAngle: 5.6,
  },
] as const;

function clampCPU(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstepCPU(e0: number, e1: number, x: number): number {
  const t = clampCPU((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 決定論的水銀塊位置・半径計算（GPU表示とCPU当たり判定の単一ソース）。
 */
export function getZone1MercuryBlobs(meltTime1: number, isSettled: boolean): MercuryBlobState[] {
  return ZONE1_MERCURY_SPECS.map((s) => {
    if (isSettled) {
      // 時間核1解放後は永久鏡面ブリッジとして水平定着
      return {
        id: s.id,
        cx: s.bridgeX,
        cy: 0.0,
        cz: s.bridgeZ,
        r: s.rBridge,
        morphFactor: 1.0,
      };
    }

    const arrive = smoothstepCPU(s.tStart, s.tArrive, meltTime1);
    const rise = smoothstepCPU(s.tRiseStart, s.tRiseEnd, meltTime1);
    const cx = s.startX + (s.bridgeX - s.startX) * arrive;
    const cz = s.startZ + (s.bridgeZ - s.startZ) * arrive;
    const arcY = Math.sin(arrive * Math.PI) * 0.55;
    const cy = s.startY * (1 - arrive) + arcY * (1 - rise) + rise * 4.2;
    const r = s.rBase + (s.rBridge - s.rBase) * arrive;
    const morphFactor = smoothstepCPU(0.0, Math.max(1.2, s.tArrive * 0.85), meltTime1);

    return { id: s.id, cx, cy, cz, r, morphFactor };
  });
}

/**
 * 座標 (px, pz) が Zone 1 の2つの底なし鏡面空間（裂け目）内にあるかを判定。
 */
export function isPointInsideZone1Chasm(px: number, pz: number): boolean {
  if (Math.abs(pz) > ZONE1_LAYOUT.Z_MAX) return false;
  const inChasm1 = px > ZONE1_LAYOUT.CHASM1_X_MIN && px < ZONE1_LAYOUT.CHASM1_X_MAX;
  const inChasm2 = px > ZONE1_LAYOUT.CHASM2_X_MIN && px < ZONE1_LAYOUT.CHASM2_X_MAX;
  return inChasm1 || inChasm2;
}

/**
 * 08仕様 2-1 C 準拠：水銀足場判定（|cy| <= 0.6 かつ水平距離 <= r）。
 */
export function checkMercuryCollision(
  px: number,
  pz: number,
  meltTime1: number,
  isSettled: boolean
): boolean {
  const blobs = getZone1MercuryBlobs(meltTime1, isSettled);
  for (const blob of blobs) {
    if (Math.abs(blob.cy) <= 0.6) {
      const dx = px - blob.cx;
      const dz = pz - blob.cz;
      if (dx * dx + dz * dz <= blob.r * blob.r) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Zone 1 水銀モーフィング用 TSL MeshPhysicalNodeMaterial（05仕様 4-2 準拠）。
 * - metalness: 1.0 / roughness: 0.03 の完全鏡面クローム
 * - positionNode で各家具頂点 p を球面 normalize(p) * radius へ滑らかモーフィング
 * - 表面張力の微細波打ちは uActiveTime 駆動（静止時は彫刻のように完全凍結）
 */
export function createMercuryMorphMaterial(sphereRadius: number): {
  material: THREE.MeshPhysicalNodeMaterial;
  uMorph: ReturnType<typeof uniform<number>>;
} {
  const uMorph = uniform(0.0);
  const p = positionLocal;
  const pLen = max(length(p), float(0.001));
  const dir = p.div(pLen);

  // 静止時に完全凍結する表面張力の微小うねり（uActiveTime のみ参照）
  const wobble = sin(dir.x.mul(5.0).add(uActiveTime.mul(2.8)))
    .mul(sin(dir.z.mul(5.0).sub(uActiveTime.mul(2.1))))
    .mul(0.065)
    .mul(uMorph);

  // 歩きやすい鏡面楕円球（Y方向をやや扁平化して美しい水銀の盤面を形成）
  const sphereR = float(sphereRadius).add(wobble);
  const spherePos = vec3(dir.x.mul(sphereR), dir.y.mul(sphereR.mul(0.32)), dir.z.mul(sphereR));
  const morphed = mix(p, spherePos, uMorph);

  const material = new THREE.MeshPhysicalNodeMaterial({
    color: 0xd4dde8,
    metalness: 1.0,
    roughness: 0.03,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    envMapIntensity: 1.6,
  });
  material.positionNode = morphed;

  return { material, uMorph };
}

/**
 * Zone 1 冷たい白大理石床マテリアル（#E6ECF2 + 繊細な大理石脈 + タイル目地）
 */
export function createZone1MarbleMaterial(): THREE.MeshStandardNodeMaterial {
  const p = positionWorld.xz;
  const veinNoise = fbm2D(p.mul(0.22).add(vec2(3.1, 7.4)));
  const vein = smoothstep(float(0.45), float(0.56), abs(sin(p.x.mul(0.45).add(veinNoise.mul(5.0)))));

  const tile = abs(fract(p.mul(0.25)).sub(0.5));
  const joint = smoothstep(float(0.48), float(0.496), max(tile.x, tile.y));

  const marbleBase = color(0xe6ecf2);
  const marbleVein = color(0xc9d4e0);
  const marbleJoint = color(0xb0becc);

  const c1 = mix(marbleVein, marbleBase, vein);
  const finalCol = mix(c1, marbleJoint, joint.mul(0.45));

  const mat = new THREE.MeshStandardNodeMaterial();
  mat.colorNode = finalCol;
  mat.roughnessNode = mix(float(0.18), float(0.32), joint);
  mat.metalnessNode = float(0.12);
  return mat;
}

/**
 * 西門（x: -30 〜 -38）の床面浸食ブレンド TSL マテリアル（03仕様 4-2 準拠）。
 * Zone 0 の白石材 (#F2ECE1) から Zone 1 の冷たい白大理石鏡面 (#E6ECF2) へ
 * ノイズマスクで有機的に浸食して切り替わる。
 */
export function createWestGateFloorMaterial(): THREE.MeshStandardNodeMaterial {
  const p = positionWorld.xz;
  const tLinear = clamp(
    float(WEST_GATE_CONFIG.X_START).sub(p.x).div(
      float(WEST_GATE_CONFIG.X_START - WEST_GATE_CONFIG.X_END)
    ),
    0.0,
    1.0
  );

  // ノイズマスクによる有機的浸食ライン（uMeltTime1 で僅かに脈動）
  const n = fbm2D(p.mul(0.45).add(vec2(uMeltTime1.mul(0.05), 2.3)));
  const blend = smoothstep(float(0.12), float(0.88), tLinear.add(n.sub(0.5).mul(0.35)));

  const stone = color(0xf2ece1);
  const marble = color(0xe6ecf2);
  const chromeSeam = color(0xd4dde8);
  const seam = smoothstep(float(0.14), float(0.0), abs(blend.sub(0.5)));

  const mat = new THREE.MeshStandardNodeMaterial();
  mat.colorNode = mix(mix(stone, marble, blend), chromeSeam, seam.mul(0.55));
  mat.roughnessNode = mix(mix(float(0.85), float(0.18), blend), float(0.05), seam);
  mat.metalnessNode = mix(mix(float(0.02), float(0.15), blend), float(0.95), seam);
  return mat;
}
