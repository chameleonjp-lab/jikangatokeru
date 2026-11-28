import * as THREE from 'three/webgpu';
import {
  abs,
  clamp,
  color,
  dot,
  float,
  fract,
  length,
  max,
  min,
  mix,
  positionWorld,
  sin,
  smoothstep,
  vec2,
  vec3,
} from 'three/tsl';
import { ZONE0_EMITTERS, ZONE0_SHADOW_CONFIG } from '../../core/constants';
import { uActiveTime, uMeltTime0, uPlayerPos, uVelocity } from './sharedUniforms';
import { fbm2D } from './noiseNodes';

type FloatNode = ReturnType<typeof float>;
type Vec2Node = ReturnType<typeof vec2>;

const SUN_LEN = Math.hypot(ZONE0_SHADOW_CONFIG.SUN_DIR_X, ZONE0_SHADOW_CONFIG.SUN_DIR_Z);
const BASE_SUN_DX = ZONE0_SHADOW_CONFIG.SUN_DIR_X / SUN_LEN;
const BASE_SUN_DZ = ZONE0_SHADOW_CONFIG.SUN_DIR_Z / SUN_LEN;

const PRECOMPUTED_EMITTERS = ZONE0_EMITTERS.map((e) => {
  const c = Math.cos(e.dirAngleOffset);
  const s = Math.sin(e.dirAngleOffset);
  return {
    ...e,
    dirX: BASE_SUN_DX * c - BASE_SUN_DZ * s,
    dirZ: BASE_SUN_DX * s + BASE_SUN_DZ * c,
  };
});

function clampCPU(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstepCPU(edge0: number, edge1: number, x: number): number {
  const t = clampCPU((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

function sminCPU(a: number, b: number, k: number): number {
  const h = clampCPU(0.5 + (0.5 * (b - a)) / Math.max(0.05, k), 0.0, 1.0);
  return b * (1.0 - h) + a * h - k * h * (1.0 - h);
}

function sdCapsule2DCPU(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  r: number
): number {
  const pax = px - ax;
  const paz = pz - az;
  const bax = bx - ax;
  const baz = bz - az;
  const lenSq = bax * bax + baz * baz;
  const h = lenSq > 1e-6 ? clampCPU((pax * bax + paz * baz) / lenSq, 0.0, 1.0) : 0.0;
  const dx = pax - bax * h;
  const dz = paz - baz * h;
  return Math.hypot(dx, dz) - r;
}

/**
 * Zone 0 2Dメタボール影 SDF（CPU/GPU 100% 同一数式）。
 * - 0.0..11.0: 07仕様そのままの伸長・粘性結合（k = 1.8）
 * - 11.0..14.5: overMelt に応じて半径(0.25x)・長さ(0.35x)・粘性(0.15x)が減衰し、
 *   14.0+ で影の橋が完全に途切れる（幅 0.00m）ことで過融解セーフティを確実に発動させる。
 */
export function evaluateZone0ShadowSDF(px: number, pz: number, meltTime0: number): number {
  const growFactor = clampCPU(meltTime0 / ZONE0_SHADOW_CONFIG.GROW_MAX_TIME, 0.0, 1.0);
  const overMelt = smoothstepCPU(
    ZONE0_SHADOW_CONFIG.OVERMELT_START,
    ZONE0_SHADOW_CONFIG.OVERMELT_END,
    meltTime0
  );
  const lenMult = 1.0 - 0.65 * overMelt;
  const thinMult = 1.0 - 0.75 * overMelt;
  const kEff = ZONE0_SHADOW_CONFIG.SMIN_K * (1.0 - 0.85 * overMelt);

  let d = 1e9;
  for (let i = 0; i < PRECOMPUTED_EMITTERS.length; i++) {
    const e = PRECOMPUTED_EMITTERS[i];
    const L = (e.baseLength + e.meltGrowLength * growFactor) * lenMult;
    const R = (e.baseRadius + e.meltGrowRadius * growFactor) * thinMult;
    const di = sdCapsule2DCPU(
      px,
      pz,
      e.originX,
      e.originZ,
      e.originX + e.dirX * L,
      e.originZ + e.dirZ * L,
      R
    );
    d = i === 0 ? di : sminCPU(d, di, kEff);
  }
  return d;
}

export function isPointInsideZone0Chasm(px: number, pz: number): boolean {
  return (
    Math.abs(px) <= ZONE0_SHADOW_CONFIG.CHASM_X_LIMIT &&
    pz >= ZONE0_SHADOW_CONFIG.CHASM_Z_MIN &&
    pz <= ZONE0_SHADOW_CONFIG.CHASM_Z_MAX
  );
}

function sminTSL(a: FloatNode, b: FloatNode, k: FloatNode): FloatNode {
  const kSafe = max(k, float(0.05));
  const h = clamp(float(0.5).add(b.sub(a).mul(0.5).div(kSafe)), 0.0, 1.0);
  return mix(b, a, h).sub(k.mul(h).mul(float(1.0).sub(h)));
}

function sdCapsule2DTSL(p: Vec2Node, a: Vec2Node, b: Vec2Node, r: FloatNode): FloatNode {
  const pa = p.sub(a);
  const ba = b.sub(a);
  const lenSq = max(dot(ba, ba), float(1e-6));
  const h = clamp(dot(pa, ba).div(lenSq), 0.0, 1.0);
  return length(pa.sub(ba.mul(h))).sub(r);
}

export function createZone0FloorMaterial(): THREE.MeshStandardNodeMaterial {
  const p = positionWorld.xz;

  const growFactor = clamp(uMeltTime0.div(float(ZONE0_SHADOW_CONFIG.GROW_MAX_TIME)), 0.0, 1.0);
  const overMelt = smoothstep(
    float(ZONE0_SHADOW_CONFIG.OVERMELT_START),
    float(ZONE0_SHADOW_CONFIG.OVERMELT_END),
    uMeltTime0
  );
  const lenMult = float(1.0).sub(overMelt.mul(0.65));
  const thinMult = float(1.0).sub(overMelt.mul(0.75));
  const kNode = float(ZONE0_SHADOW_CONFIG.SMIN_K).mul(float(1.0).sub(overMelt.mul(0.85)));

  let sdf: FloatNode | null = null;
  for (const e of PRECOMPUTED_EMITTERS) {
    const origin = vec2(e.originX, e.originZ);
    const dir = vec2(e.dirX, e.dirZ);
    const L = float(e.baseLength).add(float(e.meltGrowLength).mul(growFactor)).mul(lenMult);
    const R = float(e.baseRadius).add(float(e.meltGrowRadius).mul(growFactor)).mul(thinMult);
    const tip = origin.add(dir.mul(L));
    const di = sdCapsule2DTSL(p, origin, tip, R);
    sdf = sdf === null ? di : sminTSL(sdf, di, kNode);
  }

  const finalSdf = sdf!;
  const shadowMask = smoothstep(float(0.08), float(-0.08), finalSdf);

  const edgeBand = smoothstep(float(0.35), float(0.0), abs(finalSdf));
  const tarNoise = fbm2D(p.mul(0.65).add(vec2(uActiveTime.mul(0.35), uActiveTime.mul(-0.22))));
  const tarRipple = sin(finalSdf.mul(16.0).sub(uActiveTime.mul(5.0)).add(tarNoise.mul(3.5)))
    .mul(0.5)
    .add(0.5);

  const chasmCenter = vec2(
    0.0,
    (ZONE0_SHADOW_CONFIG.CHASM_Z_MIN + ZONE0_SHADOW_CONFIG.CHASM_Z_MAX) * 0.5
  );
  const chasmHalf = vec2(
    ZONE0_SHADOW_CONFIG.CHASM_X_LIMIT,
    (ZONE0_SHADOW_CONFIG.CHASM_Z_MAX - ZONE0_SHADOW_CONFIG.CHASM_Z_MIN) * 0.5
  );
  const q = abs(p.sub(chasmCenter)).sub(chasmHalf);
  const chasmDist = length(max(q, vec2(0.0, 0.0))).add(min(max(q.x, q.y), float(0.0)));
  const chasmMask = smoothstep(float(0.08), float(-0.08), chasmDist);
  const chasmBorder = smoothstep(float(0.18), float(0.0), abs(chasmDist));

  const tileCoord = abs(fract(p.mul(0.25)).sub(0.5));
  const tileLine = smoothstep(float(0.475), float(0.495), max(tileCoord.x, tileCoord.y));

  const distToPlayer = length(p.sub(uPlayerPos.xz));
  const wavePhase = fract(distToPlayer.mul(0.35).sub(uActiveTime.mul(0.85)));
  const playerRipple = smoothstep(float(0.08), float(0.0), abs(wavePhase.sub(0.5)))
    .mul(smoothstep(float(7.5), float(0.6), distToPlayer))
    .mul(uVelocity)
    .mul(0.22);

  const stoneBase = color(0xf2ece1);
  const stoneJoint = color(0xdad0be);
  const stoneColor = mix(stoneBase, stoneJoint, tileLine.mul(0.42));

  const chasmVoidColor = color(0xfffdf8);
  const chasmEdgeInk = color(0xc9b99e);
  const baseWithChasm = mix(stoneColor, chasmVoidColor, chasmMask);
  const baseWithBorder = mix(baseWithChasm, chasmEdgeInk, chasmBorder.mul(0.65));

  const tarDeep = color(0x0c0b10);
  const tarSheen = color(0x1f1d28);
  const tarColor = mix(tarDeep, tarSheen, tarRipple.mul(edgeBand).mul(0.45));

  const surfaceColor = mix(baseWithBorder, tarColor, shadowMask);
  const finalColor = mix(
    surfaceColor,
    vec3(1.0, 0.88, 0.72),
    playerRipple.mul(float(1.0).sub(shadowMask.mul(0.5)))
  );

  const baseRoughness = mix(float(0.85), float(0.22), chasmMask);
  const finalRoughness = mix(baseRoughness, float(0.08), shadowMask);

  const chasmEmissive = vec3(0.22, 0.2, 0.17).mul(chasmMask).mul(float(1.0).sub(shadowMask));
  const overMeltHint = vec3(0.16, 0.11, 0.07).mul(edgeBand).mul(overMelt).mul(tarRipple);

  const material = new THREE.MeshStandardNodeMaterial();
  material.colorNode = finalColor;
  material.roughnessNode = finalRoughness;
  material.metalnessNode = mix(float(0.02), float(0.18), shadowMask);
  material.emissiveNode = chasmEmissive.add(overMeltHint);

  return material;
}
