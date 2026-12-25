/** Small things without collision: pictures, rugs, curtains, crockery, stains. Each belongs to building pieces and goes with them. */
import * as THREE from 'three';
import type { Assets } from '../api.ts';
import { type V3, rng } from '../../shared/math.ts';
import { TRANS } from './plants.ts';

/** Cells of the painted atlas: x, y, width, height in pixels of 1024. */
const CELLS = {
  rug: [0, 0, 512, 352],
  hills: [512, 0, 256, 176],
  barn: [768, 0, 256, 176],
  portrait: [512, 176, 176, 224],
  plant: [688, 176, 176, 224],
  calendar: [864, 176, 160, 224],
  leaves: [0, 352, 512, 192],
  dust: [0, 544, 512, 128],
  pale: [512, 400, 256, 256],
  web: [768, 400, 256, 256],
  paper: [0, 672, 256, 256],
  mat: [256, 672, 256, 160],
  straw: [512, 656, 512, 368],
} as const satisfies Record<string, readonly [number, number, number, number]>;
export type Cell = keyof typeof CELLS;

function paint(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const x = c.getContext('2d')!,
    R = rng(31);
  const into = (n: Cell, fn: (w: number, h: number) => void) => {
    const [a, b, w, h] = CELLS[n];
    x.save();
    x.beginPath();
    x.rect(a + 1, b + 1, w - 2, h - 2);
    x.clip();
    x.translate(a, b);
    fn(w, h);
    x.restore();
  };
  const rect = (fill: string, a: number, b: number, w: number, h: number) => {
    x.fillStyle = fill;
    x.fillRect(a, b, w, h);
  };
  const speck = (n: number, w: number, h: number, col: string, a: number, s: number) => {
    x.fillStyle = col;
    for (let i = 0; i < n; i++) {
      x.globalAlpha = R() * a;
      x.fillRect(R() * w, R() * h, 1 + R() * s, 1 + R() * s);
    }
    x.globalAlpha = 1;
  };
  const wash = (stops: [number, string][], h: number, w: number) => {
    const g = x.createLinearGradient(0, 0, 0, h);
    for (const [t, s] of stops) g.addColorStop(t, s);
    rect(g as unknown as string, 0, 0, w, h);
  };
  into('rug', (w, h) => {
    // a worn Persian: fringe, three borders, a field of small medallions
    x.fillStyle = '#b7a37c';
    for (let y = 8; y < h - 8; y += 4) {
      x.fillRect(4 + R() * 4, y, 16, 2);
      x.fillRect(w - 20 - R() * 4, y, 16, 2);
    }
    rect('#35191a', 18, 8, w - 36, h - 16);
    rect('#857452', 26, 16, w - 52, h - 32);
    rect('#23303a', 32, 22, w - 64, h - 44);
    for (let i = 0; i < 26; i++)
      for (const y of [38, h - 38]) {
        x.fillStyle = i % 2 ? '#7d4a38' : '#94825c';
        x.beginPath();
        x.ellipse(50 + (i * (w - 100)) / 25, y, 6, 8, 0, 0, 7);
        x.fill();
      }
    for (let i = 0; i < 16; i++)
      for (const u of [48, w - 48]) {
        x.fillStyle = i % 2 ? '#7d4a38' : '#94825c';
        x.beginPath();
        x.ellipse(u, 54 + (i * (h - 108)) / 15, 8, 6, 0, 0, 7);
        x.fill();
      }
    rect('#8d7c58', 62, 52, w - 124, h - 104);
    rect('#4e2320', 67, 57, w - 134, h - 114);
    const star = (cx: number, cy: number, r: number, col: string, n = 8) => {
      x.fillStyle = col;
      x.beginPath();
      for (let i = 0; i < n * 2; i++) {
        const a = (i / n) * Math.PI,
          q = i % 2 ? r * 0.62 : r;
        x.lineTo(cx + Math.cos(a) * q * 1.25, cy + Math.sin(a) * q);
      }
      x.fill();
    };
    for (let i = 0; i < 9; i++)
      for (let j = 0; j < 5; j++) {
        const cx = 92 + i * 41,
          cy = 82 + j * 47;
        star(cx + (j % 2) * 20, cy, 9, '#23303a');
        star(cx + (j % 2) * 20, cy, 5, '#94825c', 5);
      }
    star(w / 2, h / 2, 92, '#23303a', 12);
    star(w / 2, h / 2, 80, '#8d7c58', 12);
    star(w / 2, h / 2, 74, '#55291f', 12);
    star(w / 2, h / 2, 46, '#23303a');
    star(w / 2, h / 2, 34, '#857452');
    star(w / 2, h / 2, 20, '#4e2320');
    for (let y = 0; y < h; y += 2) rect(`rgba(0,0,0,${(0.05 + R() * 0.1).toFixed(2)})`, 18, y, w - 36, 1); // weave
    x.globalCompositeOperation = 'source-atop';
    for (let i = 0; i < 26; i++) {
      const cx = R() * w,
        cy = R() * h,
        r = 30 + R() * 70,
        g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, i % 3 ? 'rgba(150,128,96,.34)' : 'rgba(40,28,18,.32)');
      g.addColorStop(1, 'rgba(120,100,76,0)');
      x.fillStyle = g;
      x.fillRect(0, 0, w, h);
    }
    speck(5000, w, h, '#c9b48c', 0.3, 1.5);
    x.globalCompositeOperation = 'source-over';
  });
  into('mat', (w, h) => {
    rect('#7d6a49', 4, 4, w - 8, h - 8);
    for (let i = 0; i < 9; i++) rect(i % 3 ? '#5a4631' : '#8f3d2a', 14 + i * 26, 4, 9, h - 8);
    for (let y = 4; y < h - 4; y += 3) rect(`rgba(20,12,6,${(R() * 0.3).toFixed(2)})`, 4, y, w - 8, 1);
    speck(1800, w, h, '#2a1d12', 0.4, 2);
  });
  const age = (w: number, h: number) => {
    const g = x.createRadialGradient(w / 2, h / 2, h * 0.2, w / 2, h / 2, w * 0.62);
    g.addColorStop(0, 'rgba(120,84,40,.10)');
    g.addColorStop(1, 'rgba(46,28,10,.62)');
    rect(g as unknown as string, 0, 0, w, h);
    speck(260, w, h, '#2b1a0c', 0.5, 2.5);
  };
  const ridge = (w: number, base: number, amp: number, col: string, h: number) => {
    x.fillStyle = col;
    x.beginPath();
    x.moveTo(0, h);
    const p = R() * 9;
    for (let i = 0; i <= w; i += 4)
      x.lineTo(i, base + Math.sin(i * 0.022 + p) * amp + Math.sin(i * 0.071 + p * 3) * amp * 0.35);
    x.lineTo(w, h);
    x.fill();
  };
  into('hills', (w, h) => {
    wash([[0, '#8d9aa0'], [0.45, '#d9b98a'], [0.6, '#c99a62']], h, w); // prettier-ignore
    ridge(w, 88, 12, '#7c8478', h);
    ridge(w, 104, 9, '#5f6a4c', h);
    ridge(w, 128, 8, '#7d7440', h);
    ridge(w, 150, 5, '#4c4d2a', h);
    for (let i = 0; i < 26; i++) {
      x.fillStyle = i % 2 ? '#333a20' : '#46482a';
      x.beginPath();
      x.ellipse(20 + R() * 70 + (i % 3) * 66, 112 + R() * 26, 4 + R() * 8, 6 + R() * 9, 0, 0, 7);
      x.fill();
    }
    age(w, h);
  });
  into('barn', (w, h) => {
    wash([[0, '#a3a694'], [0.6, '#dcc391']], h, w); // prettier-ignore
    ridge(w, 106, 7, '#6e7551', h);
    rect('#6e2c20', 92, 74, 84, 48);
    x.fillStyle = '#4a3b30';
    x.beginPath();
    x.moveTo(84, 78);
    x.lineTo(134, 44);
    x.lineTo(184, 78);
    x.fill();
    rect('#2a1610', 122, 92, 24, 30);
    ridge(w, 128, 4, '#8a7c42', h);
    ridge(w, 154, 5, '#57552c', h);
    age(w, h);
  });
  into('portrait', (w, h) => {
    wash([[0, '#6d5b45'], [1, '#3c3024']], h, w); // prettier-ignore
    x.fillStyle = '#1d1712';
    x.beginPath();
    x.ellipse(w / 2, h + 8, 66, 92, 0, 0, 7);
    x.fill();
    rect('#c5b193', w / 2 - 9, 118, 18, 30);
    x.fillStyle = '#c2a582';
    x.beginPath();
    x.ellipse(w / 2, 92, 27, 36, 0, 0, 7);
    x.fill();
    x.fillStyle = '#2b2119';
    x.beginPath();
    x.ellipse(w / 2, 70, 31, 24, 0, Math.PI, 0);
    x.fill();
    rect('rgba(30,18,10,.75)', w / 2 - 15, 88, 9, 3);
    rect('rgba(30,18,10,.75)', w / 2 + 6, 88, 9, 3);
    rect('rgba(70,36,22,.7)', w / 2 - 8, 111, 16, 2);
    x.fillStyle = 'rgba(40,24,12,.4)';
    x.beginPath();
    x.ellipse(w / 2 + 14, 96, 14, 32, 0, 0, 7);
    x.fill();
    age(w, h);
  });
  into('plant', (w, h) => {
    rect('#cdbd97', 0, 0, w, h);
    x.strokeStyle = '#46502c';
    x.lineWidth = 3;
    x.beginPath();
    x.moveTo(w / 2, h - 24);
    x.quadraticCurveTo(w / 2 + 14, 110, w / 2 - 4, 44);
    x.stroke();
    for (let i = 0; i < 12; i++) {
      const s = i % 2 ? 1 : -1,
        y = h - 40 - i * 12;
      x.fillStyle = i % 3 ? '#5b6a38' : '#747a42';
      x.beginPath();
      x.ellipse(w / 2 + s * 24, y, 22 - i * 0.7, 7, s * -0.55, 0, 7);
      x.fill();
    }
    x.fillStyle = '#9c4630';
    for (let i = 0; i < 7; i++) {
      x.beginPath();
      x.ellipse(w / 2 - 4 + Math.cos(i * 0.9) * 13, 42 + Math.sin(i * 0.9) * 13, 9, 9, 0, 0, 7);
      x.fill();
    }
    age(w, h);
  });
  into('calendar', (w, h) => {
    rect('#cbbf9f', 0, 0, w, h);
    rect('#7f8f86', 8, 8, w - 16, 84);
    rect('#59643e', 8, 62, w - 16, 30);
    rect('#7b2f22', 8, 98, w - 16, 16);
    for (let j = 0; j < 5; j++)
      for (let i = 0; i < 7; i++) rect('rgba(50,40,30,.6)', 14 + i * 20, 126 + j * 18, 8 + R() * 3, 7);
    x.fillStyle = 'rgba(60,36,14,.35)';
    x.beginPath();
    x.moveTo(w, h);
    x.lineTo(w - 40, h);
    x.lineTo(w, h - 34);
    x.fill();
    age(w, h);
  });
  into('paper', (w, h) => {
    x.translate(w / 2, h / 2);
    x.rotate(0.12);
    rect('#a79a7c', -84, -108, 168, 216);
    rect('rgba(30,24,18,.85)', -72, -98, 144, 20);
    for (let c0 = 0; c0 < 3; c0++)
      for (let i = 0; i < 26; i++) rect('rgba(40,34,26,.5)', -72 + c0 * 50, -70 + i * 6.4, 38 + R() * 6, 2);
    rect('rgba(50,44,36,.7)', -22, -66, 92, 56);
    rect('rgba(0,0,0,.16)', -84, -2, 168, 3);
  });
  into('leaves', (w, h) => {
    // drifted against the lower edge, thinning out into the room
    for (let i = 0; i < 520; i++) {
      const t = R() ** 2.2,
        px = 14 + R() * (w - 28),
        py = h - 10 - t * (h - 30),
        s = 4 + R() * 7,
        hue = R();
      x.save();
      x.translate(px, py);
      x.rotate(R() * 6.28);
      x.fillStyle = 'rgba(10,6,3,.4)';
      x.beginPath();
      x.ellipse(1.5, 2, s, s * 0.45, 0, 0, 7);
      x.fill();
      x.fillStyle = hue < 0.3 ? '#8a5a26' : hue < 0.6 ? '#6b4320' : hue < 0.85 ? '#a57c3a' : '#4f3a1e';
      x.beginPath();
      x.moveTo(-s, 0);
      x.quadraticCurveTo(0, -s * 0.75, s, 0);
      x.quadraticCurveTo(0, s * 0.6, -s, 0);
      x.fill();
      x.strokeStyle = 'rgba(30,18,8,.5)';
      x.lineWidth = 0.7;
      x.beginPath();
      x.moveTo(-s, 0);
      x.lineTo(s * 1.3, 0);
      x.stroke();
      x.restore();
    }
  });
  into('straw', (w, h) => {
    for (let i = 0; i < 1500; i++) {
      const a = R() * 6.283,
        r = Math.sqrt(R()) * (0.75 + 0.25 * Math.sin(a * 3)),
        t = R() * 3.14,
        s = 9 + R() * 20,
        px = w / 2 + Math.cos(a) * r * (w / 2 - 22),
        py = h / 2 + Math.sin(a) * r * (h / 2 - 22),
        dx = Math.cos(t) * s * 0.5,
        dy = Math.sin(t) * s * 0.5;
      for (const [o, col, lw] of [
        [1.6, 'rgba(12,7,3,.45)', 1.8],
        [0, ['#b3924f', '#8c6c36', '#cdb070', '#6e5226'][i % 4], 1.3],
      ] as const) {
        // prettier-ignore
        x.strokeStyle = col;
        x.lineWidth = lw;
        x.beginPath();
        x.moveTo(px - dx + o, py - dy + o);
        x.quadraticCurveTo(px + dy * 0.2 + o, py - dx * 0.2 + o, px + dx + o, py + dy + o);
        x.stroke();
      }
    }
  });
  into('dust', (w, h) => {
    for (let i = 0; i < 90; i++) {
      const cx = R() * w,
        r = 24 + R() * 46,
        cy = h + 6 - R() * 18,
        g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, 'rgba(150,128,98,.20)');
      g.addColorStop(1, 'rgba(150,128,98,0)');
      x.fillStyle = g;
      x.fillRect(0, 0, w, h);
    }
    for (let i = 0; i < 900; i++) {
      x.globalAlpha = 0.6 * R();
      x.fillStyle = R() < 0.5 ? '#c8bb9f' : '#4a3a28';
      const s = 1 + R() * 3;
      x.fillRect(R() * w, h - 4 - R() ** 2 * (h - 12), s * (1 + R() * 2), s);
    }
    x.globalAlpha = 1;
  });
  into('pale', (w, h) => {
    // where a picture hung: clean paper, a rim of soot, a nail
    x.filter = 'blur(5px)';
    rect('rgba(40,28,16,.42)', 20, 20, w - 40, h - 40);
    x.filter = 'blur(2px)';
    rect('rgba(186,168,126,.62)', 32, 32, w - 64, h - 64);
    x.filter = 'none';
    rect('#1c1510', w / 2 - 2, 40, 5, 5);
  });
  into('web', (w, h) => {
    x.strokeStyle = 'rgba(206,200,186,.42)';
    x.lineWidth = 1;
    const rays = [0, 0.17, 0.36, 0.56, 0.78, 1].map(t => t * (Math.PI / 2));
    for (const a of rays) {
      x.beginPath();
      x.moveTo(0, 0);
      x.lineTo(Math.cos(a) * w * 0.95, Math.sin(a) * h * 0.95);
      x.stroke();
    }
    for (let k = 1; k < 11; k++) {
      x.beginPath();
      rays.forEach((a, i) => {
        const r = k * 20 + R() * 5,
          p = [Math.cos(a) * r, Math.sin(a) * r];
        if (!i) x.moveTo(p[0], p[1]);
        else {
          const m = (a + rays[i - 1]) / 2;
          x.quadraticCurveTo(Math.cos(m) * r * 0.9, Math.sin(m) * r * 0.9, p[0], p[1]);
        }
      });
      x.stroke();
    }
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
/** A gathered curtain, one unit wide and tall, hanging from y = 0 and tied back at two thirds. */
function drape(): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 1, 30, 14).translate(0, -0.5, 0),
    p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const u = p.getX(i),
      y = p.getY(i),
      tie = Math.exp(-(((y + 0.62) / 0.16) ** 2)),
      open = 1 - 0.62 * tie - 0.12 * Math.max(0, -y - 0.62);
    g.attributes.uv.setXY(i, u * 1.6, y * 5.5);
    p.setX(i, u * open + 0.012 * Math.sin(y * 9 + u * 5));
    p.setZ(
      i,
      (0.05 * Math.sin(u * 27 + y * 1.5) + 0.022 * Math.sin(u * 61 + 1)) * (0.5 - 0.5 * y) * (1 - 0.45 * tie) +
        0.05 * tie,
    );
    if (y < -0.98) p.setY(i, y - 0.018 * Math.sin(u * 11));
  }
  g.computeVertexNormals();
  return g;
}
const JAR = [[0, 0], [0.5, 0], [0.5, 0.06], [0.5, 0.62], [0.42, 0.74], [0.3, 0.8], [0.3, 0.9], [0.36, 0.9], [0.36, 1], [0, 1]]; // prettier-ignore

interface Item {
  m: THREE.Matrix4;
  parents: number[];
  c?: THREE.Color;
  cell?: Cell;
}
export interface Decor {
  /** A flat picture: centre, facing normal, up, width, height. */
  quad(cell: Cell, p: V3, n: V3, up: V3, w: number, h: number, parents: number[]): void;
  /** `p` = middle of the rail, `n` = into the room. */
  curtain(p: V3, n: V3, w: number, h: number, parents: number[], tint: string): void;
  jar(p: V3, r: number, h: number, tint: string, parents: number[]): void;
  book(p: V3, h: V3, yaw: number, tint: string, parents: number[]): void;
  build(): THREE.Object3D[];
  kill(id: number): void;
  restore(dead: Set<number>): void;
}
export function createDecor(assets: Assets): Decor {
  const lists: Record<'quad' | 'curtain' | 'jar' | 'book', Item[]> = { quad: [], curtain: [], jar: [], book: [] },
    byPiece = new Map<number, { im: THREE.InstancedMesh; i: number; m: THREE.Matrix4 }[]>(),
    gone = new THREE.Matrix4().makeScale(0, 0, 0),
    X = new THREE.Vector3(),
    Y = new THREE.Vector3(),
    Z = new THREE.Vector3();
  const basis = (p: V3, n: V3, up: V3, sx: number, sy: number, sz: number) => {
    Z.set(...n);
    Y.set(...up);
    X.crossVectors(Y, Z).normalize();
    Y.crossVectors(Z, X).normalize();
    return new THREE.Matrix4()
      .makeBasis(X.multiplyScalar(sx), Y.multiplyScalar(sy), Z.multiplyScalar(sz))
      .setPosition(...p);
  };
  const set = (im: THREE.InstancedMesh, i: number, m: THREE.Matrix4) => {
    im.setMatrixAt(i, m);
    im.instanceMatrix.needsUpdate = true;
  };
  const mesh = (g: THREE.BufferGeometry, m: THREE.Material, list: Item[], cast: boolean) => {
    const im = new THREE.InstancedMesh(g, m, list.length);
    list.forEach((it, i) => {
      im.setMatrixAt(i, it.m);
      if (it.c) im.setColorAt(i, it.c);
      for (const id of it.parents) {
        const l = byPiece.get(id) ?? [];
        l.push({ im, i, m: it.m });
        byPiece.set(id, l);
      }
    });
    im.castShadow = cast;
    im.receiveShadow = true;
    im.computeBoundingSphere();
    return im;
  };
  return {
    quad: (cell, p, n, up, w, h, parents) => lists.quad.push({ m: basis(p, n, up, w, h, 1), parents, cell }),
    curtain: (p, n, w, h, parents, tint) =>
      lists.curtain.push({ m: basis(p, n, [0, 1, 0], w, h, 1), parents, c: new THREE.Color(tint) }),
    jar: (p, r, h, tint, parents) =>
      lists.jar.push({
        m: new THREE.Matrix4().makeScale(r * 2, h, r * 2).setPosition(...p),
        parents,
        c: new THREE.Color(tint),
      }),
    book: (p, h, yaw, tint, parents) =>
      lists.book.push({
        m: new THREE.Matrix4()
          .makeRotationY(yaw)
          .scale(new THREE.Vector3(h[0] * 2, h[1] * 2, h[2] * 2))
          .setPosition(...p),
        parents,
        c: new THREE.Color(tint),
      }),
    build() {
      const flat = new THREE.PlaneGeometry(1, 1);
      flat.setAttribute(
        'aRect',
        new THREE.InstancedBufferAttribute(new Float32Array(lists.quad.flatMap(q => CELLS[q.cell ?? 'dust'].map(v => v / 1024))), 4), // prettier-ignore
      );
      const print = new THREE.MeshStandardMaterial({
        map: paint(),
        transparent: true,
        depthWrite: false,
        roughness: 0.92,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      });
      print.onBeforeCompile = s => {
        s.vertexShader = s.vertexShader
          .replace('#include <common>', '#include <common>\nattribute vec4 aRect;')
          .replace(
            '#include <uv_vertex>',
            '#include <uv_vertex>\nvMapUv = vec2(aRect.x + (.004 + .992*uv.x)*aRect.z, 1.0 - aRect.y - (.996 - .992*uv.y)*aRect.w);',
          );
      };
      const weave = assets.tex('hessian_230'),
        cloth = new THREE.MeshStandardMaterial({
          map: weave.map,
          normalMap: weave.normalMap,
          roughness: 0.95,
          side: THREE.DoubleSide,
        });
      cloth.onBeforeCompile = s => {
        s.uniforms.uTrans = { value: 0.9 }; // the sun glows through
        s.vertexShader = s.vertexShader.replace(
          '#include <begin_vertex>',
          'vec3 transformed = position; transformed.z += position.y*position.y*.035*sin(uTime*.9+instanceMatrix[3].x*3.0+position.x*2.0);',
        );
        s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;');
        s.fragmentShader = s.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform float uTrans;')
          .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + TRANS);
      };
      const glaze = new THREE.MeshStandardMaterial({ roughness: 0.38 }),
        out = [
          mesh(flat, print, lists.quad, false),
          mesh(drape(), cloth, lists.curtain, true),
          mesh(new THREE.LatheGeometry(JAR.map(([a, b]) => new THREE.Vector2(a, b)), 14), glaze, lists.jar, true), // prettier-ignore
          mesh(new THREE.BoxGeometry(1, 1, 1), glaze, lists.book, true),
        ];
      out[0].renderOrder = 45; // after the ground
      return out;
    },
    kill(id) {
      for (const { im, i } of byPiece.get(id) ?? []) set(im, i, gone);
    },
    restore(dead) {
      for (const l of byPiece.values()) for (const { im, i, m } of l) set(im, i, m);
      for (const id of dead) this.kill(id);
    },
  };
}
