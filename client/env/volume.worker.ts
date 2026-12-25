/** Voxel sky visibility and one-bounce sun irradiance for the whole map. Sweeps are O(voxels), so a rebuild takes a fraction of a second off-thread. */
type Init = { boxes: Float32Array; min: number[]; cell: number; n: number[]; sun: number[] };
let I: Init,
  G: Float32Array<ArrayBuffer> | null = null,
  GS: Float32Array<ArrayBuffer> | null = null,
  first = true;
const ctx = self as unknown as {
  onmessage: (e: MessageEvent) => void;
  postMessage(m: unknown, t: Transferable[]): void;
};
ctx.onmessage = e => {
  if (e.data.init) {
    I = e.data.init;
    return;
  }
  ctx.postMessage(...build(e.data.dead));
};
function build(deadIds: number[]): [unknown, Transferable[]] {
  const t0 = performance.now(),
    {
      boxes: B,
      min,
      cell: c,
      n: [X, Y, Z],
      sun,
    } = I,
    N = X * Y * Z,
    XY = X * Y,
    occ = new Uint8Array(N),
    dead = new Set(deadIds);
  for (let k = 0; k < B.length / 17; k++) {
    // id, p3, h3, ax3, ay3, az3, r
    const o = k * 17;
    if (dead.has(B[o])) continue;
    const p = [B[o + 1], B[o + 2], B[o + 3]],
      h = [B[o + 4], B[o + 5], B[o + 6]],
      A = [0, 1, 2].map(i => [B[o + 7 + i * 3], B[o + 8 + i * 3], B[o + 9 + i * 3]]);
    const ext = [0, 1, 2].map(i => Math.abs(A[0][i]) * h[0] + Math.abs(A[1][i]) * h[1] + Math.abs(A[2][i]) * h[2]);
    const lo = [0, 1, 2].map(i => Math.max(0, Math.floor((p[i] - ext[i] - min[i]) / c))),
      hi = [0, 1, 2].map(i => Math.min(I.n[i] - 1, Math.floor((p[i] + ext[i] - min[i]) / c)));
    const pad = A.map(a => 0.5 * c * Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2])));
    for (let z = lo[2]; z <= hi[2]; z++)
      for (let y = lo[1]; y <= hi[1]; y++)
        for (let x = lo[0]; x <= hi[0]; x++) {
          const d = [min[0] + (x + 0.5) * c - p[0], min[1] + (y + 0.5) * c - p[1], min[2] + (z + 0.5) * c - p[2]];
          let inn = true;
          for (let a = 0; a < 3 && inn; a++)
            if (Math.abs(d[0] * A[a][0] + d[1] * A[a][1] + d[2] * A[a][2]) > h[a] + pad[a]) inn = false;
          if (inn) occ[z * XY + y * X + x] = 1;
        }
  }
  const vis = new Float32Array(N),
    V = new Float32Array(N);
  let W = 0;
  const dirs: number[][] = [[0, 1, 0]];
  for (const [a, b] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ])
    dirs.push([a, 1, b], [a * 2, 1, b * 2]);
  for (const [dx, , dz] of dirs) {
    const L = Math.hypot(dx, 1, dz),
      wt = 1 / L,
      m = Math.max(1, Math.abs(dx), Math.abs(dz)),
      hx = Math.sign(dx),
      hz = Math.sign(dz);
    W += wt;
    for (let y = Y - 1; y >= 0; y--)
      for (let z = 0; z < Z; z++)
        for (let x = 0; x < X; x++) {
          const i = z * XY + y * X + x;
          let v = 1;
          if (occ[i]) v = 0;
          else {
            for (let s = 1; s < m; s++) {
              const xx = x + hx * s,
                zz = z + hz * s;
              if (xx >= 0 && xx < X && zz >= 0 && zz < Z && occ[zz * XY + y * X + xx]) {
                v = 0;
                break;
              }
            }
            const xx = x + dx,
              zz = z + dz;
            if (v && y + 1 < Y && xx >= 0 && xx < X && zz >= 0 && zz < Z) v = V[zz * XY + (y + 1) * X + xx];
          }
          V[i] = v;
          vis[i] += v * wt;
        }
  }
  // Sun visibility: sweep along +z (sun is mostly south), bilinear in the slice behind.
  const S = new Float32Array(N),
    ddx = sun[0] / sun[2],
    ddy = sun[1] / sun[2];
  for (let z = Z - 1; z >= 0; z--)
    for (let y = 0; y < Y; y++)
      for (let x = 0; x < X; x++) {
        const i = z * XY + y * X + x;
        if (occ[i]) continue;
        const fx = x + ddx,
          fy = y + ddy;
        if (z === Z - 1 || fy >= Y - 1 || fx >= X - 1) {
          S[i] = 1;
          continue;
        }
        const x0 = Math.floor(fx),
          y0 = Math.floor(fy),
          tx = fx - x0,
          ty = fy - y0,
          j = (z + 1) * XY + y0 * X + x0;
        S[i] = (S[j] * (1 - tx) + S[j + 1] * tx) * (1 - ty) + (S[j + X] * (1 - tx) + S[j + X + 1] * tx) * ty;
      }
  const E = new Float32Array(N);
  for (let z = 1; z < Z - 1; z++)
    for (let y = 0; y < Y - 1; y++)
      for (let x = 1; x < X - 1; x++) {
        const i = z * XY + y * X + x;
        if (occ[i] || S[i] < 0.02) continue;
        let s = y === 0 ? 0.35 : occ[i - X] ? 0.3 : 0;
        if (occ[i - XY]) s += 0.9;
        if (occ[i - 1]) s += 0.45; // lit floor, wall facing the sun, wall facing +x
        E[i] = S[i] * s;
      }
  // In-place sweeps in alternating directions carry light across a whole room in a few passes.
  const spread = (g: Float32Array<ArrayBuffer>, src: Float32Array, albedo: number, its: number) => {
    for (let it = 0; it < its; it++) {
      const back = it % 2 === 1;
      for (let kz = 1; kz < Z - 1; kz++)
        for (let ky = 0; ky < Y - 1; ky++)
          for (let kx = 1; kx < X - 1; kx++) {
            const x = back ? X - 1 - kx : kx,
              y = back ? Y - 2 - ky : ky,
              z = back ? Z - 1 - kz : kz,
              i = z * XY + y * X + x;
            if (occ[i]) {
              g[i] = 0;
              continue;
            }
            const s = g[i] * albedo,
              a =
                (occ[i - 1] ? s : g[i - 1]) +
                (occ[i + 1] ? s : g[i + 1]) +
                (y === 0 || occ[i - X] ? s : g[i - X]) +
                (occ[i + X] ? s : g[i + X]) +
                (occ[i - XY] ? s : g[i - XY]) +
                (occ[i + XY] ? s : g[i + XY]);
            g[i] = (a / 6) * 0.985 + src[i];
          }
    }
    return g;
  };
  for (let i = 0; i < N; i++) {
    E[i] *= 0.2;
    vis[i] = occ[i] ? 0 : vis[i] / W;
  }
  // Skylight bounces too: rooms glow softly from their openings instead of going black.
  for (let i = 0; i < N; i++) V[i] = vis[i] * 0.12;
  G = spread(G ?? new Float32Array(N), E, 0.55, first ? 16 : 6);
  GS = spread(GS ?? new Float32Array(N), V, 0.62, first ? 16 : 6);
  const g = G;
  for (let i = 0; i < N; i++) vis[i] = Math.min(1, vis[i] + GS[i] * (1 - vis[i]));
  first = false;
  // Solid voxels take the brightest open neighbour so that trilinear sampling at surfaces does not bleed black.
  const out = new Uint8Array(N * 2);
  for (let z = 0; z < Z; z++)
    for (let y = 0; y < Y; y++)
      for (let x = 0; x < X; x++) {
        const i = z * XY + y * X + x;
        let a = vis[i],
          b = g[i];
        if (occ[i]) {
          let k = 0;
          a = b = 0;
          const t = (j: number, ok: boolean) => {
            if (ok && !occ[j]) {
              a += vis[j];
              b += g[j];
              k++;
            }
          };
          t(i - 1, x > 0);
          t(i + 1, x < X - 1);
          t(i - X, y > 0);
          t(i + X, y < Y - 1);
          t(i - XY, z > 0);
          t(i + XY, z < Z - 1);
          if (k) {
            a = (a / k) * 0.8;
            b /= k;
          }
        }
        out[i * 2] = Math.min(255, a * 255);
        out[i * 2 + 1] = Math.min(255, b * 255);
      }
  return [{ out, ms: performance.now() - t0 }, [out.buffer]];
}
