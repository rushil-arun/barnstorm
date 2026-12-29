/** Tiny DOM helpers. All text goes through textContent, so player names can never inject markup. */
export type Kid = Node | string | null | false;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k) e.append(k);
  return e;
}
export function button(cls: string, label: string, on: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', on);
  return b;
}
/** Text / class / style writers that skip the DOM when nothing changed. */
export class Live {
  private last = new Map<string, unknown>();
  is(key: string, v: unknown): boolean {
    if (this.last.get(key) === v) return false;
    this.last.set(key, v);
    return true;
  }
  text(n: Element, key: string, v: string | number) {
    if (this.is(key, v)) n.textContent = String(v);
  }
  cls(n: Element, name: string, key: string, on: boolean) {
    if (this.is(key, on)) n.classList.toggle(name, on);
  }
  css(n: HTMLElement | SVGElement, prop: string, key: string, v: string) {
    if (this.is(key, v)) n.style.setProperty(prop, v);
  }
  clear() {
    this.last.clear();
  }
}
const NS = 'http://www.w3.org/2000/svg';
/** Side-on silhouettes, 64x24, muzzle to the left. */
const ICONS: Record<string, string> = {
  rifle: 'M1 9h27V7h2V4h13v3h2v2h4l13 4v7l-4 1-9-6h-7l-2 4h-4l1-4H20l-2-2H1z',
  shotgun: 'M1 7h31l3 2h5l22 5v7l-5 1-13-7h-5l-2 3h-3v-3h-7l-4-2H1z',
  pistol: 'M12 4h34l3 3v5h-3l4 10H38l-3-8h-8l-2-3H12z',
  smg: 'M1 8h15V6h30v2h15l2 2v10h-2V10H46v2h-3l3 8h-6l-2-8h-9v11h-5V12h-8v-2H1z',
  hatchet: 'M8 2l9 1 3 3h40a2 2 0 010 5H20l-2 4-9 5C4 15 4 7 8 2z',
  grenade: 'M4 5h16v2h38a2 2 0 010 6H20v3H4a2 2 0 01-2-2V7a2 2 0 012-2z',
  prop: 'M20 2h24v20H20zM23 5v14h18V5zm2 0l16 12v2L23 6z',
  blast: 'M32 0l4 7 8-5-3 8 11 1-10 4 6 7-9-3-3 5-4-6-9 5 3-8-10-3 11-2-4-7 8 4z',
  fall: 'M29 1h6v12h7L32 23 22 13h7z',
  kick: 'M22 1h11v11l12 5v5H22z',
};
export function icon(name: string, cls = 'ico'): SVGSVGElement {
  const s = document.createElementNS(NS, 'svg'),
    p = document.createElementNS(NS, 'path');
  s.setAttribute('viewBox', '0 0 64 24');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', cls);
  p.setAttribute('d', ICONS[name] ?? ICONS.blast);
  p.setAttribute('fill-rule', 'evenodd');
  s.append(p);
  return s;
}
export function svg(html: string, cls: string): SVGSVGElement {
  // static, trusted markup only
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="${NS}" aria-hidden="true" class="${cls}" ${html}</svg>`,
    'image/svg+xml',
  );
  return document.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
}
