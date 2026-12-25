/** Noise tile and its CPU lookup. Free of three.js, so workers can use it. */
import { clamp } from '../../shared/math.ts';

/** Tileable multi-octave value noise in four decorrelated channels. */
export const noiseData = (() => {
  const N = 256,
    d = new Uint8Array(N * N * 4);
  let s = 99;
  const rnd = () => ((s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) | 0) >>> 0) / 4294967296;
  for (let c = 0; c < 4; c++) {
    const f = new Float32Array(N * N);
    let tot = 0;
    for (let o = 0, per = 4 + c, a = 1; o < 6 && per <= 128; o++, per *= 2, a *= 0.55) {
      const g = Float32Array.from({ length: per * per }, rnd);
      tot += a;
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) {
          const u = (x / N) * per,
            v = (y / N) * per,
            i = u | 0,
            j = v | 0,
            fx = u - i,
            fy = v - j,
            sx = fx * fx * (3 - 2 * fx),
            sy = fy * fy * (3 - 2 * fy),
            i1 = (i + 1) % per,
            j1 = (j + 1) % per;
          f[y * N + x] +=
            a *
            ((g[j * per + i] * (1 - sx) + g[j * per + i1] * sx) * (1 - sy) +
              (g[j1 * per + i] * (1 - sx) + g[j1 * per + i1] * sx) * sy);
        }
    }
    for (let i = 0; i < N * N; i++) d[i * 4 + c] = Math.max(0, Math.min(255, ((f[i] / tot - 0.5) * 1.7 + 0.5) * 255));
  }
  return d;
})();
/** Bilinear lookup of the shared noise tile, one tile per unit. */
export function noise(x: number, z: number, c = 0): number {
  const N = 256,
    u = (((x % 1) + 1) % 1) * N,
    v = (((z % 1) + 1) % 1) * N,
    i = u | 0,
    j = v | 0,
    a = u - i,
    b = v - j;
  const g = (p: number, q: number) => noiseData[((q % N) * N + (p % N)) * 4 + c] / 255;
  return (g(i, j) * (1 - a) + g(i + 1, j) * a) * (1 - b) + (g(i, j + 1) * (1 - a) + g(i + 1, j + 1) * a) * b;
}
/** GLSL smoothstep. */
export const ss = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
