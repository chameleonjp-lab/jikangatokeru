import { dot, floor, fract, mix, sin, vec2, float } from 'three/tsl';

type FloatNode = ReturnType<typeof float>;
type Vec2Node = ReturnType<typeof vec2>;

/**
 * 2D 擬似乱数ハッシュ（WebGPU / WebGL2 両対応の純TSL実装）
 */
export function hash2D(p: Vec2Node): FloatNode {
  const h = dot(p, vec2(127.1, 311.7));
  return fract(sin(h).mul(43758.5453123));
}

/**
 * 2D 滑らかバリューノイズ (0.0 .. 1.0)
 */
export function valueNoise2D(p: Vec2Node): FloatNode {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));

  const a = hash2D(i);
  const b = hash2D(i.add(vec2(1.0, 0.0)));
  const c = hash2D(i.add(vec2(0.0, 1.0)));
  const d = hash2D(i.add(vec2(1.0, 1.0)));

  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

/**
 * 軽量 2オクターブ fBm ノイズ（モバイル60fps予算に適合）
 */
export function fbm2D(p: Vec2Node): FloatNode {
  const n1 = valueNoise2D(p);
  const n2 = valueNoise2D(p.mul(2.03).add(vec2(17.1, 31.7)));
  return n1.mul(0.66).add(n2.mul(0.34));
}
