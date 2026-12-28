/** assets-src/ (raw Poly Haven scans + Soldier.glb) -> public/assets/ (compressed, simplified, game-ready). `npm run assets [filter]` */
import fs from 'node:fs';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import {
  clearNodeTransform,
  dedup,
  flatten,
  join,
  meshopt,
  normals,
  prune,
  resample,
  simplifyPrimitive,
  weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
const SRC = 'assets-src',
  OUT = 'public/assets',
  only = process.argv[2];
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
for (const d of ['tex', 'model', 'hdr']) fs.mkdirSync(`${OUT}/${d}`, { recursive: true });
const want = n => !only || n.includes(only);
let seed = 5;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// ------------------------------------------------------------------ tiling materials
const BIG = new Set(['red_brick_03', 'leafy_grass', 'rocky_trail', 'weathered_planks']);
const texSrc = fs.existsSync(`${SRC}/tex`) ? fs.readdirSync(`${SRC}/tex`) : []; // absent when only one model was fetched
if (!only && !texSrc.length) throw new Error('No source art in assets-src/. Run tools/fetch-assets.py first.');
for (const n of texSrc)
  if (want(n))
    for (const m of ['diff', 'nor', 'arm']) {
      const s = BIG.has(n) ? 2048 : 1024,
        q = { diff: 84, nor: BIG.has(n) ? 86 : 92, arm: 78 }[m];
      await sharp(`${SRC}/tex/${n}/${m}.jpg`)
        .resize(s, s, { kernel: 'lanczos3' })
        .webp({ quality: q, effort: 6, smartSubsample: true })
        .toFile(`${OUT}/tex/${n}_${m}.webp`);
    }

// ------------------------------------------------------------------ sky
if (want('sky')) {
  const { w, h, px } = readHDR(`${SRC}/hdri/spruit_sunrise.hdr`);
  const W = 1024,
    H = 512,
    k = w / W,
    small = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += px[((y * k + j) * w + x * k + i) * 3 + c];
        small[(y * W + x) * 3 + c] = s / (k * k);
      }
  fs.writeFileSync(`${OUT}/hdr/sky.hdr`, writeHDR(W, H, small));
  // Sharp visible sky: e = (c/(1+c))^(1/2.2), dithered. Decode: r = e^2.2; c = r/(1-r).
  const b = Buffer.alloc(w * h * 3);
  for (let i = 0; i < b.length; i++) {
    const c = px[i];
    b[i] = Math.max(0, Math.min(254, Math.pow(c / (1 + c), 1 / 2.2) * 255 + (rand() - 0.5)));
  }
  await sharp(b, { raw: { width: w, height: h, channels: 3 } })
    .webp({ quality: 93, effort: 5, smartSubsample: true })
    .toFile(`${OUT}/hdr/sky.webp`);
}
function readHDR(f) {
  const b = fs.readFileSync(f);
  let o = 0;
  const line = () => {
    const e = b.indexOf(10, o),
      s = b.toString('latin1', o, e);
    o = e + 1;
    return s;
  };
  while (line() !== '');
  const [, h, , w] = line()
    .split(' ')
    .map((x, i) => (i % 2 ? +x : x));
  const px = new Float32Array(w * h * 3),
    row = new Uint8Array(w * 4);
  for (let y = 0; y < h; y++) {
    if (b[o] === 2 && b[o + 1] === 2) {
      o += 4;
      for (let c = 0; c < 4; c++)
        for (let x = 0; x < w;) {
          let n = b[o++];
          if (n > 128) {
            n -= 128;
            const v = b[o++];
            while (n--) row[x++ * 4 + c] = v;
          } else while (n--) row[x++ * 4 + c] = b[o++];
        }
    } else {
      b.copy(row, 0, o, o + w * 4);
      o += w * 4;
    }
    for (let x = 0; x < w; x++) {
      const e = row[x * 4 + 3],
        s = e ? 2 ** (e - 136) : 0;
      for (let c = 0; c < 3; c++) px[(y * w + x) * 3 + c] = row[x * 4 + c] * s;
    }
  }
  return { w, h, px };
}
function writeHDR(w, h, px) {
  const out = [Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`, 'latin1')];
  for (let y = 0; y < h; y++) {
    const ch = [0, 1, 2, 3].map(() => new Uint8Array(w));
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3,
        m = Math.max(px[i], px[i + 1], px[i + 2]);
      if (m > 1e-32) {
        const e = Math.ceil(Math.log2(m) + 1e-9),
          s = 256 / 2 ** e;
        for (let c = 0; c < 3; c++) ch[c][x] = Math.min(255, px[i + c] * s);
        ch[3][x] = e + 128;
      }
    }
    const r = [2, 2, w >> 8, w & 255];
    for (const c of ch)
      for (let x = 0; x < w;) {
        let n = 1;
        while (x + n < w && n < 127 && c[x + n] === c[x]) n++;
        if (n > 2) {
          r.push(128 + n, c[x]);
          x += n;
        } else {
          let e = x;
          while (e < w && e - x < 128 && !(e + 2 < w && c[e] === c[e + 1] && c[e] === c[e + 2])) e++;
          r.push(e - x, ...c.subarray(x, e));
          x = e;
        }
      }
    out.push(Buffer.from(r));
  }
  return Buffer.concat(out);
}

// ------------------------------------------------------------------ helpers
const tris = p => p.getIndices().getCount() / 3;
/** Simplify every mesh so the document lands near `target` triangles (small parts keep a floor). */
function reduce(doc, target, err = 0.02, min = 60) {
  const prims = doc
      .getRoot()
      .listMeshes()
      .flatMap(m => m.listPrimitives()),
    total = prims.reduce((s, p) => s + tris(p), 0);
  if (total <= target) return;
  for (const p of prims)
    simplifyPrimitive(p, {
      simplifier: MeshoptSimplifier,
      ratio: Math.min(1, Math.max(min, (tris(p) * target) / total) / tris(p)),
      error: err,
      lockBorder: false,
    });
}
/** Leaf/twig scans ship without alpha. Rebuild it: opaque where the UVs are used and the scan is not black background. */
async function alphaFix(doc, tex, prims, key = true) {
  const S = 1024;
  let d = '',
    seen = new Set();
  for (const p of prims) {
    const uv = p.getAttribute('TEXCOORD_0'),
      ix = p.getIndices().getArray(),
      e = [];
    for (let t = 0; t < ix.length; t += 3) {
      const q = [0, 1, 2].map(j =>
          uv
            .getElement(ix[t + j], e)
            .map(x => (x * S).toFixed(1))
            .join(','),
        ),
        k = q.join(' ');
      if (!seen.has(k)) {
        seen.add(k);
        d += `M${q[0]}L${q[1]}L${q[2]}Z`;
      }
    }
  }
  const mask = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><rect width="100%" height="100%"/><path d="${d}" fill="#fff" stroke="#fff" stroke-width="2"/></svg>`,
    ),
  )
    .extractChannel(0)
    .raw()
    .toBuffer();
  const { data } = await sharp(Buffer.from(tex.getImage()))
    .resize(S, S)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(S * S * 4),
    solid = new Uint8Array(S * S);
  for (let i = 0; i < S * S; i++) {
    const m = Math.max(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]),
      a = Math.min(mask[i], key ? Math.max(0, Math.min(255, (m - 14) * 14)) : 255);
    for (let c = 0; c < 3; c++) out[i * 4 + c] = data[i * 3 + c];
    out[i * 4 + 3] = a;
    solid[i] = a > 200 ? 1 : 0;
  }
  // Bleed leaf colour into the background so mipmaps never darken the edges.
  let front = [];
  for (let i = 0; i < S * S; i++) if (solid[i]) front.push(i);
  while (front.length) {
    const nx = [];
    for (const i of front)
      for (const j of [i - 1, i + 1, i - S, i + S])
        if (j >= 0 && j < S * S && !solid[j]) {
          solid[j] = 1;
          for (let c = 0; c < 3; c++) out[j * 4 + c] = out[i * 4 + c];
          nx.push(j);
        }
    front = nx;
  }
  tex
    .setImage(
      await sharp(out, { raw: { width: S, height: S, channels: 4 } })
        .png()
        .toBuffer(),
    )
    .setMimeType('image/png');
}
async function save(doc, name, { size = 1024, q = 82, noJoin = false, pack = true } = {}) {
  const root = doc.getRoot();
  for (const m of root.listMaterials()) {
    // ARM: R is ambient occlusion
    const mr = m.getMetallicRoughnessTexture();
    if (mr && !m.getOcclusionTexture() && name !== 'soldier') m.setOcclusionTexture(mr);
  }
  for (const e of root.listExtensionsUsed()) if (/transmission|ior|specular$/.test(e.extensionName)) e.dispose();
  doc.createExtension(EXTTextureWebP).setRequired(true);
  for (const t of root.listTextures()) {
    const slot = root.listMaterials().some(m => m.getNormalTexture() === t) ? 'n' : 'c';
    t.setImage(
      await sharp(Buffer.from(t.getImage()))
        .resize(size, size, { withoutEnlargement: true })
        .webp({ quality: slot === 'n' ? 88 : q, alphaQuality: 95, effort: 6, smartSubsample: true })
        .toBuffer(),
    )
      .setMimeType('image/webp')
      .setURI('');
  }
  if (!noJoin) {
    // bake node transforms so geometry can be instanced directly
    await doc.transform(flatten(), dedup());
    for (const n of root.listNodes()) if (n.getMesh()) clearNodeTransform(n);
    await doc.transform(join({ keepNamed: false }));
  }
  await doc.transform(prune({ keepAttributes: true }), dedup());
  const nodes = root
    .listNodes()
    .filter(n => n.getMesh())
    .map(n => {
      const mn = [1e9, 1e9, 1e9],
        mx = [-1e9, -1e9, -1e9];
      let t = 0;
      for (const p of n.getMesh().listPrimitives()) {
        t += tris(p);
        const a = p.getAttribute('POSITION').getMin([]),
          b = p.getAttribute('POSITION').getMax([]);
        for (let i = 0; i < 3; i++) {
          mn[i] = Math.min(mn[i], a[i]);
          mx[i] = Math.max(mx[i], b[i]);
        }
      }
      return {
        name: n.getName(),
        tris: Math.round(t),
        prims: n.getMesh().listPrimitives().length,
        min: mn.map(r3),
        max: mx.map(r3),
      };
    });
  if (pack)
    await doc.transform(
      meshopt({
        encoder: MeshoptEncoder,
        level: 'medium',
        quantizePosition: 14,
        quantizeNormal: 10,
        quantizeTexcoord: 14,
      }),
    );
  await io.write(`${OUT}/model/${name}.glb`, doc);
  console.log(
    name.padEnd(24),
    (fs.statSync(`${OUT}/model/${name}.glb`).size / 1e6).toFixed(2) + 'MB',
    nodes.reduce((s, n) => s + n.tris, 0),
    'tris',
    nodes.length,
    'nodes',
  );
  return nodes;
}
const r3 = x => Math.round(x * 1000) / 1000;
const load = n => io.read(`${SRC}/model/${n}/${n}.gltf`);
const keepNodes = (doc, rx) => {
  for (const n of doc.getRoot().listNodes()) if (n.getMesh() && !rx.test(n.getName())) n.dispose();
};

// ------------------------------------------------------------------ leaves: every leaf (UV-connected component) becomes one textured card
function leafCards(prims, keepRatio, growth, cover) {
  const cards = [];
  let centre = [0, 0, 0];
  for (const p of prims) {
    const P = p.getAttribute('POSITION').getArray(),
      T = p.getAttribute('TEXCOORD_0').getArray(),
      ix = p.getIndices().getArray(),
      n = P.length / 3;
    const par = new Int32Array(n).map((_, i) => i),
      find = i => {
        while (par[i] !== i) i = par[i] = par[par[i]];
        return i;
      };
    const key = new Map();
    for (let i = 0; i < n; i++) {
      const k = `${P[i * 3].toFixed(5)},${P[i * 3 + 1].toFixed(5)},${P[i * 3 + 2].toFixed(5)}`,
        j = key.get(k);
      if (j === undefined) key.set(k, i);
      else par[find(i)] = find(j);
    }
    for (let t = 0; t < ix.length; t += 3) {
      const a = find(ix[t]);
      par[find(ix[t + 1])] = a;
      par[find(ix[t + 2])] = find(a);
    }
    const comp = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      let c = comp.get(r);
      if (!c) comp.set(r, (c = []));
      c.push(i);
    }
    for (const c of comp.values()) {
      if (c.length < 4) continue;
      if (rand() > keepRatio) continue;
      // UV PCA box, then least-squares affine UV -> 3D
      let mu = 0,
        mv = 0,
        m3 = [0, 0, 0];
      for (const i of c) {
        mu += T[i * 2];
        mv += T[i * 2 + 1];
        for (let k = 0; k < 3; k++) m3[k] += P[i * 3 + k];
      }
      mu /= c.length;
      mv /= c.length;
      m3 = m3.map(x => x / c.length);
      let uu = 0,
        uv = 0,
        vv = 0;
      const xu = [0, 0, 0],
        xv = [0, 0, 0];
      for (const i of c) {
        const a = T[i * 2] - mu,
          b = T[i * 2 + 1] - mv;
        uu += a * a;
        uv += a * b;
        vv += b * b;
        for (let k = 0; k < 3; k++) {
          const d = P[i * 3 + k] - m3[k];
          xu[k] += a * d;
          xv[k] += b * d;
        }
      }
      const det = uu * vv - uv * uv;
      if (Math.abs(det) < 1e-14) continue;
      const du = xu.map((x, k) => (x * vv - xv[k] * uv) / det),
        dv = xv.map((x, k) => (x * uu - xu[k] * uv) / det),
        th = 0.5 * Math.atan2(2 * uv, uu - vv),
        cs = Math.cos(th),
        sn = Math.sin(th);
      let a0 = 1e9,
        a1 = -1e9,
        b0 = 1e9,
        b1 = -1e9;
      for (const i of c) {
        const a = T[i * 2] - mu,
          b = T[i * 2 + 1] - mv,
          x = a * cs + b * sn,
          y = -a * sn + b * cs;
        a0 = Math.min(a0, x);
        a1 = Math.max(a1, x);
        b0 = Math.min(b0, y);
        b1 = Math.max(b1, y);
      }
      cards.push({
        c: m3,
        uv: [
          [a0, b0],
          [a1, b0],
          [a1, b1],
          [a0, b1],
        ].map(([x, y]) => [x * cs - y * sn, x * sn + y * cs]),
        mu,
        mv,
        du,
        dv,
      });
      centre = centre.map((x, k) => x + m3[k]);
    }
  }
  centre = centre.map(x => x / cards.length);
  const pos = [],
    nor = [],
    uv = [],
    idx = [];
  for (const k of cards) {
    const b = pos.length / 3,
      nn = norm(crs(k.du, k.dv)),
      o = norm([k.c[0] - centre[0], (k.c[1] - centre[1]) * 1.2 + 0.4, k.c[2] - centre[2]]);
    const s = Math.sign(nn[0] * o[0] + nn[1] * o[1] + nn[2] * o[2]) || 1,
      N = norm(nn.map((x, i) => x * s * (1 - cover) + o[i] * cover)),
      g = growth * (0.85 + rand() * 0.3);
    for (const [u, v] of k.uv) {
      pos.push(...[0, 1, 2].map(i => k.c[i] + (k.du[i] * u + k.dv[i] * v) * g));
      nor.push(...N);
      uv.push(k.mu + u, k.mv + v);
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { pos, nor, uv, idx, count: cards.length };
}
const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  norm = a => {
    const l = Math.hypot(...a) || 1;
    return a.map(x => x / l);
  };
/** Woody parts: drop the thinnest components, then simplify. */
function wood(p, target) {
  simplifyPrimitive(p, {
    simplifier: MeshoptSimplifier,
    ratio: Math.min(1, target / tris(p)),
    error: 0.05,
    lockBorder: false,
  });
  if (tris(p) <= target * 1.3) return;
  const P = p.getAttribute('POSITION').getArray(),
    ix = p.getIndices().getArray(),
    n = P.length / 3,
    par = new Int32Array(n).map((_, i) => i),
    find = i => {
      while (par[i] !== i) i = par[i] = par[par[i]];
      return i;
    };
  const key = new Map();
  for (let i = 0; i < n; i++) {
    const k = `${P[i * 3]},${P[i * 3 + 1]},${P[i * 3 + 2]}`,
      j = key.get(k);
    if (j === undefined) key.set(k, i);
    else par[find(i)] = find(j);
  }
  for (let t = 0; t < ix.length; t += 3) {
    par[find(ix[t + 1])] = find(ix[t]);
    par[find(ix[t + 2])] = find(ix[t]);
  }
  const area = new Map(),
    cnt = new Map();
  for (let t = 0; t < ix.length; t += 3) {
    const r = find(ix[t]),
      q = [0, 1, 2].map(j => [0, 1, 2].map(k => P[ix[t + j] * 3 + k])),
      a = Math.hypot(
        ...crs(
          q[1].map((x, k) => x - q[0][k]),
          q[2].map((x, k) => x - q[0][k]),
        ),
      );
    area.set(r, (area.get(r) ?? 0) + a);
    cnt.set(r, (cnt.get(r) ?? 0) + 1);
  }
  let left = target;
  const keep = new Set();
  for (const [r] of [...area].sort((a, b) => b[1] - a[1])) {
    if (left <= 0) break;
    keep.add(r);
    left -= cnt.get(r);
  }
  const out = [];
  for (let t = 0; t < ix.length; t += 3) if (keep.has(find(ix[t]))) out.push(ix[t], ix[t + 1], ix[t + 2]);
  p.setIndices(p.getIndices().clone().setArray(new Uint32Array(out)));
}
async function plant(name, lods, prefix) {
  // lods: [{suffix, leaves, grow, wood}]
  const doc = await load(name);
  await doc.transform(weld());
  const root = doc.getRoot(),
    buf = root.listBuffers()[0];
  const isLeaf = p => /leaves|twigs/.test(p.getMaterial().getName()),
    all = root.listMeshes().flatMap(m => m.listPrimitives()),
    byTex = new Map();
  for (const p of all.filter(isLeaf)) {
    const t = p.getMaterial().getBaseColorTexture();
    byTex.set(t, [...(byTex.get(t) ?? []), p]);
  }
  for (const [t, ps] of byTex) {
    // the bark of searsia shares the leaf texture: give the leaves their own copy
    const own = doc
      .createTexture(t.getName() + '_leaf')
      .setImage(t.getImage())
      .setMimeType(t.getMimeType());
    await alphaFix(doc, own, ps);
    const mats = new Set(ps.map(p => p.getMaterial()));
    const first = [...mats][0];
    for (const m of mats) m.setBaseColorTexture(own).setAlphaMode('MASK').setAlphaCutoff(0.4).setDoubleSided(true);
    for (const p of ps) p.setMaterial(first);
  }
  const nodes = root.listNodes().filter(n => n.getMesh()),
    scene = root.listScenes()[0];
  for (const n of nodes)
    for (const L of lods) {
      const mesh = doc.createMesh(),
        base = n.getName().replace(/_LOD0$/, ''),
        src = n.getMesh().listPrimitives(),
        W = src.filter(p => !isLeaf(p)),
        Lf = src.filter(isLeaf),
        wt = W.reduce((s, p) => s + tris(p), 0);
      for (const p of W) {
        const c = p.clone();
        for (const s of p.listSemantics()) c.setAttribute(s, p.getAttribute(s).clone());
        c.setIndices(p.getIndices().clone());
        wood(c, Math.max(120, (L.wood * tris(p)) / wt));
        mesh.addPrimitive(c);
      }
      if (Lf.length) {
        const probe = leafCards(Lf, 1, 1, 0).count,
          k = Math.min(1, L.leaves / 2 / probe),
          g = Math.min(L.grow, Math.sqrt(1 / k)),
          c = leafCards(Lf, k, g, 0.65);
        const acc = (a, t) => doc.createAccessor().setType(t).setArray(a).setBuffer(buf);
        mesh.addPrimitive(
          doc
            .createPrimitive()
            .setMaterial(Lf[0].getMaterial())
            .setAttribute('POSITION', acc(new Float32Array(c.pos), 'VEC3'))
            .setAttribute('NORMAL', acc(new Float32Array(c.nor), 'VEC3'))
            .setAttribute('TEXCOORD_0', acc(new Float32Array(c.uv), 'VEC2'))
            .setIndices(acc(new Uint32Array(c.idx), 'SCALAR')),
        );
        console.log('  ', base, L.suffix, 'leaves', probe, '->', c.count, 'x' + g.toFixed(2));
      }
      scene.addChild(doc.createNode(base + L.suffix).setMesh(mesh));
    }
  for (const n of nodes) n.dispose();
  return save(doc, name, { noJoin: true });
}

// ------------------------------------------------------------------ models
const models = {};
const add = async (n, f) => {
  if (want(n)) models[n] = await f();
};
const simple = (n, target, o = {}) =>
  add(n, async () => {
    const d = await load(n);
    o.pre?.(d);
    await d.transform(weld());
    if (o.keep) keepNodes(d, o.keep);
    o.edit?.(d);
    reduce(d, target, o.err);
    if (o.post) await d.transform(o.post);
    return save(d, n, o);
  });
for (const [n, t] of Object.entries({
  Barrel_01: 1500,
  barrel_03: 1473,
  wine_barrel_01: 2600,
  wooden_crate_01: 2600,
  wooden_crate_02: 2800,
  wooden_ladder: 2800,
  propane_tank: 2400,
  metal_jerrycan: 2800,
  covered_car: 6500,
  old_tyre: 1600,
  plastic_crate_02: 2600,
  cardboard_box_01: 1800,
  tree_stump_01: 3000,
  dead_tree_trunk: 3000,
  hatchet: 4000,
  stick_grenade: 2500,
}))
  await simple(n, t);
await simple('boulder_01', 3000, {
  err: 0.3,
  pre: d => {
    for (const m of d.getRoot().listMeshes()) for (const p of m.listPrimitives()) p.setAttribute('NORMAL', null);
  },
  post: normals({ overwrite: true }),
}); // split normals would block simplification
await simple('wooden_bucket_01', 2000, {
  edit: d =>
    d
      .getRoot()
      .listNodes()
      .find(n => /handle/.test(n.getName()))
      .setRotation([Math.sin(0.93), 0, 0, Math.cos(0.93)]),
}); // handle folded down
await simple('old_military_crate', 3000, { keep: /_a$/ });
await simple('ladder_sectioned_01', 2400, { keep: /section_02/ });
await add('Lantern_01', async () => {
  const d = await load('Lantern_01');
  await d.transform(weld());
  for (const m of d.getRoot().listMaterials())
    if (/glass/.test(m.getName()))
      m.setBaseColorTexture(null)
        .setMetallicRoughnessTexture(null)
        .setNormalTexture(null)
        .setBaseColorFactor([1, 0.85, 0.6, 0.3])
        .setRoughnessFactor(0.1)
        .setMetallicFactor(0);
  reduce(d, 3000);
  return save(d, 'Lantern_01', { size: 512, noJoin: true });
});
await add('bolt_action_rifle_7_62', async () => {
  const d = await load('bolt_action_rifle_7_62');
  await d.transform(weld());
  for (const m of d.getRoot().listMaterials())
    if (/glass/.test(m.getName()))
      m.setBaseColorTexture(null)
        .setNormalTexture(null)
        .setMetallicRoughnessTexture(null)
        .setBaseColorFactor([0.05, 0.07, 0.1, 0.75])
        .setRoughnessFactor(0.05)
        .setMetallicFactor(0);
  reduce(d, 14000, 0.004);
  return save(d, 'bolt_action_rifle_7_62', { noJoin: true });
});
await add('service_pistol', async () => {
  const d = await load('service_pistol');
  await d.transform(weld());
  keepNodes(d, /_a$|loaded/);
  reduce(d, 10000, 0.006);
  return save(d, 'service_pistol', { noJoin: true });
});
for (const [n, key, t] of [
  ['grass_medium_01', true, 0],
  ['grass_medium_02', true, 0],
  ['nettle_plant', true, 9000],
  ['shrub_04', false, 5000],
])
  await add(n, async () => {
    const d = await load(n);
    await d.transform(weld());
    const r = d.getRoot(),
      prims = r.listMeshes().flatMap(m => m.listPrimitives());
    await alphaFix(d, r.listMaterials()[0].getBaseColorTexture(), prims, key);
    r.listMaterials()[0].setAlphaMode('MASK').setAlphaCutoff(0.4).setDoubleSided(true);
    if (t) reduce(d, t, 0.1);
    for (const nd of r.listNodes()) if (nd.getMesh()) nd.setTranslation([0, 0, 0]);
    return save(d, n, { noJoin: true });
  });
await add('tree_small_02', () =>
  plant('tree_small_02', [
    { suffix: '_LOD0', leaves: 17000, grow: 2.4, wood: 8000 },
    { suffix: '_LOD1', leaves: 4400, grow: 4, wood: 1500 },
  ]),
);
await add('island_tree_02', () =>
  plant('island_tree_02', [
    { suffix: '_LOD0', leaves: 17000, grow: 2.2, wood: 8000 },
    { suffix: '_LOD1', leaves: 4400, grow: 3.8, wood: 1500 },
  ]),
);
await add('searsia_lucida', () => plant('searsia_lucida', [{ suffix: '_LOD0', leaves: 3000, grow: 2.2, wood: 900 }]));
await add('soldier', async () => {
  // Mixamo character: generated locally, never committed (public repository)
  const d = await io.read(`${SRC}/model/Soldier.glb`);
  for (const a of d.getRoot().listAnimations()) if (a.getName() === 'TPose') a.dispose();
  await d.transform(resample());
  return save(d, 'soldier', { noJoin: true, q: 88, pack: false });
});

// ------------------------------------------------------------------ manifest
const mf = `${OUT}/manifest.json`,
  old = fs.existsSync(mf) ? JSON.parse(fs.readFileSync(mf)) : { models: {} };
const all = Object.fromEntries(
    Object.entries({ ...old.models, ...models }).filter(([k]) => fs.existsSync(`${OUT}/model/${k}.glb`)),
  ),
  size = f => fs.statSync(f).size;
fs.writeFileSync(
  mf,
  JSON.stringify(
    {
      textures: [...new Set(fs.readdirSync(`${OUT}/tex`).map(f => f.replace(/_(diff|nor|arm)\.webp$/, '')))],
      models: Object.fromEntries(
        Object.entries(all)
          .sort()
          .map(([k, v]) => [k, v]),
      ),
      bytes: Object.fromEntries(
        ['tex', 'model', 'hdr'].flatMap(d =>
          fs.readdirSync(`${OUT}/${d}`).map(f => [`${d}/${f}`, size(`${OUT}/${d}/${f}`)]),
        ),
      ),
    },
    null,
    1,
  ),
);
console.log(
  'total',
  (
    ['tex', 'model', 'hdr'].reduce(
      (s, d) => s + fs.readdirSync(`${OUT}/${d}`).reduce((q, f) => q + size(`${OUT}/${d}/${f}`), 0),
      0,
    ) / 1e6
  ).toFixed(1),
  'MB',
);
