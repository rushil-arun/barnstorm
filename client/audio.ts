/** Every sound is synthesised: rendered once to AudioBuffers off the main thread, then played through distance-aware voices. */
import type { AudioSys, CreateAudio, Sound } from './api.ts';
import { rng, type V3 } from '../shared/math.ts';

type Env = { a?: number; d: number; g: number };
/** Small layering kit around one offline render. */
class Kit {
  c: OfflineAudioContext; out: AudioNode; r: () => number; noiseBuf: AudioBuffer;
  constructor(dur: number, seed: number, drive: number) {
    this.c = new OfflineAudioContext(1, Math.ceil(dur * 48000), 48000); this.r = rng(seed);
    const n = (this.noiseBuf = this.c.createBuffer(1, 48000 * 2, 48000)).getChannelData(0); for (let i = 0; i < n.length; i++) n[i] = this.r() * 2 - 1;
    const sh = this.c.createWaveShaper(), curve = new Float32Array(1025); for (let i = 0; i < 1025; i++) curve[i] = Math.tanh(((i - 512) / 512) * drive); sh.curve = curve; sh.connect(this.c.destination); this.out = sh;
  }
  v(x: number, amt = 0.12) { return x * (1 + (this.r() * 2 - 1) * amt); }
  env(t: number, e: Env): GainNode { const g = this.c.createGain(), a = e.a ?? 0.0008; g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(e.g, t + a); g.gain.setTargetAtTime(0, t + a, e.d / 4.6); g.connect(this.out); return g; }
  noise(t: number, type: BiquadFilterType, f: number, e: Env & { f2?: number; q?: number; sweep?: number }) {
    const s = this.c.createBufferSource(), b = this.c.createBiquadFilter(); s.buffer = this.noiseBuf; s.loop = true; b.type = type; b.Q.value = e.q ?? 0.7; b.frequency.setValueAtTime(f, t); if (e.f2) b.frequency.exponentialRampToValueAtTime(e.f2, t + (e.sweep ?? e.d));
    s.connect(b).connect(this.env(t, e)); s.start(t, this.r() * 1.5); s.stop(t + (e.a ?? 0) + e.d * 2);
  }
  tone(t: number, type: OscillatorType, f: number, e: Env & { f2?: number; sweep?: number }) {
    const o = this.c.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); if (e.f2) o.frequency.exponentialRampToValueAtTime(e.f2, t + (e.sweep ?? e.d)); o.connect(this.env(t, e)); o.start(t); o.stop(t + (e.a ?? 0) + e.d * 2);
  }
  /** Struck resonant body: inharmonic partials, high ones die first. */
  modal(t: number, f: number, ratios: number[], d: number, g: number) { ratios.forEach((r, i) => this.tone(t, 'sine', this.v(f * r, .03), { a: .0006, d: d / (1 + i * .45), g: g / (1 + i * .55) })); }
  click(t: number, f: number, g: number) { this.noise(t, 'bandpass', f, { q: 2.2, d: .012, g }); this.modal(t, f * .7, [1, 1.83], .022, g * .35); }
}
const WOOD = [1, 1.62, 2.41, 3.3], METAL = [1, 1.47, 2.09, 2.56, 3.39, 4.13], GLASS = [1, 1.71, 2.63, 3.52, 4.9];
interface Gun { crack: number; body: number; bodyF: number; thump: number; tail: number; mech: number[] }
const gun = (k: Kit, g: Gun) => {
  k.noise(0, 'highpass', 2600, { a: .0003, d: .022, g: 1.5 * g.crack }); k.noise(0, 'bandpass', k.v(g.bodyF * 2.4), { q: .6, d: .05, g: 1.5 * g.crack, f2: g.bodyF });
  k.noise(.001, 'lowpass', k.v(g.bodyF * 1.6), { d: .16 * g.body, g: 1.8, f2: 180 }); k.tone(0, 'sine', k.v(g.thump * 2.6), { d: .17 * g.body, g: 1.3, f2: g.thump, sweep: .05 });
  for (const [dt, a] of [[.07, .3], [.128, .22], [.21, .16], [.33, .1]]) k.noise(k.v(dt, .15), 'lowpass', 1500 - dt * 2600, { a: .008, d: .2, g: a * g.tail }); // slap off the buildings
  k.noise(.02, 'lowpass', 1000, { a: .03, d: 1.25 * g.tail, g: .34, f2: 160 });
  g.mech.forEach((t, i) => k.click(k.v(t, .06), 2300 + i * 700, .16));
};
const breakWood = (k: Kit) => { k.noise(0, 'lowpass', 900, { d: .09, g: 1.1, f2: 200 }); k.modal(0, k.v(150), WOOD, .1, .8); const n = 13; for (let i = 0; i < n; i++) { const t = Math.pow(k.r(), 1.8) * .34, a = 1 - t * 2.2; k.noise(t, 'bandpass', 900 + k.r() * 3600, { q: 1.6, d: .012 + k.r() * .03, g: 1.5 * a }); k.modal(t, 280 + k.r() * 520, WOOD, .045, .35 * a); } for (let i = 0; i < 4; i++) k.modal(.32 + k.r() * .4, 330 + k.r() * 330, WOOD, .07, .16); };
type Recipe = { dur: number; n: number; peak: number; drive?: number; far?: number; make: (k: Kit) => void };
/** peak = playback level after normalising; far = distance (m) at which it is half as loud. */
export const RECIPES: Record<Sound, Recipe> = {
  rifle: { dur: 1.7, n: 4, peak: .95, drive: 2, far: 26, make: k => gun(k, { crack: 1.15, body: 1, bodyF: 760, thump: 52, tail: 1, mech: [.075, .115] }) },
  shotgun: { dur: 1.9, n: 4, peak: 1, drive: 2.4, far: 26, make: k => gun(k, { crack: .75, body: 1.55, bodyF: 470, thump: 38, tail: 1.15, mech: [] }) },
  pistol: { dur: 1.2, n: 4, peak: .8, drive: 1.9, far: 20, make: k => gun(k, { crack: 1.25, body: .6, bodyF: 1150, thump: 82, tail: .62, mech: [.045, .07] }) },
  hatchet: { dur: .35, n: 3, peak: .42, far: 4, make: k => k.noise(0, 'bandpass', k.v(520), { q: 1.1, a: .07, d: .16, g: 1, f2: 1500, sweep: .14 }) },
  grenade: { dur: .4, n: 2, peak: .4, far: 4, make: k => { k.click(0, 3100, .7); k.noise(.05, 'bandpass', 420, { q: .9, a: .06, d: .17, g: .8, f2: 1100 }); } },
  reload: { dur: 1.25, n: 2, peak: .5, far: 5, make: k => { k.click(.03, 1900, .8); k.noise(.08, 'bandpass', 1300, { q: 1.4, a: .05, d: .09, g: .25 }); k.modal(.62, 210, WOOD, .05, .6); k.click(.62, 1500, 1); k.click(.94, 2600, .8); k.click(1.02, 1900, 1); } },
  empty: { dur: .09, n: 2, peak: .4, far: 4, make: k => k.click(0, 2700, 1) },
  swap: { dur: .3, n: 2, peak: .3, far: 4, make: k => { k.noise(0, 'bandpass', 900, { q: .8, a: .04, d: .1, g: .5 }); k.click(.15, 1800, .6); } },
  step_grass: { dur: .24, n: 6, peak: .24, far: 7, make: k => { k.noise(0, 'lowpass', 260, { a: .004, d: .06, g: .8 }); for (let i = 0; i < 6; i++) k.noise(k.r() * .09, 'bandpass', 2200 + k.r() * 3000, { q: .8, a: .006, d: .035, g: .22 }); } },
  step_wood: { dur: .24, n: 6, peak: .36, far: 10, make: k => { k.modal(0, k.v(125, .1), WOOD, .085, 1); k.noise(0, 'lowpass', 1300, { d: .025, g: .5 }); if (k.r() > .6) k.tone(.05, 'triangle', k.v(520), { a: .02, d: .06, g: .05, f2: 610 }); } },
  step_stone: { dur: .18, n: 6, peak: .3, far: 9, make: k => { k.noise(0, 'bandpass', k.v(1500), { q: .8, d: .025, g: 1 }); k.noise(0, 'lowpass', 240, { d: .05, g: .9 }); k.noise(.035, 'highpass', 3000, { a: .01, d: .04, g: .16 }); } },
  jump: { dur: .22, n: 2, peak: .24, far: 5, make: k => { k.noise(0, 'lowpass', 500, { a: .01, d: .08, g: .9 }); k.noise(.02, 'bandpass', 1500, { q: .7, a: .03, d: .08, g: .25 }); } },
  land: { dur: .32, n: 3, peak: .5, far: 9, make: k => { k.tone(0, 'sine', 120, { d: .1, g: 1, f2: 48 }); k.noise(0, 'lowpass', 800, { d: .07, g: .9 }); k.click(.05, 1700, .16); } },
  slide: { dur: .8, n: 2, peak: .34, far: 7, make: k => { k.noise(0, 'bandpass', 1500, { q: .5, a: .05, d: .62, g: .8, f2: 500 }); k.noise(0, 'lowpass', 300, { a: .03, d: .4, g: .7 }); } },
  zip: { dur: .5, n: 1, peak: .5, far: 9, make: k => { k.modal(0, 640, METAL, .3, .8); k.click(0, 2400, .9); k.noise(.03, 'bandpass', 1800, { q: 3, a: .08, d: .3, g: .5, f2: 3000 }); } },
  pickup: { dur: .25, n: 3, peak: .36, far: 5, make: k => { k.noise(0, 'bandpass', 750, { q: .7, a: .02, d: .08, g: .8 }); k.modal(.05, 190, WOOD, .05, .5); } },
  throw: { dur: .4, n: 3, peak: .42, far: 6, make: k => { k.noise(0, 'bandpass', 330, { q: .9, a: .08, d: .2, g: 1, f2: 1050, sweep: .16 }); k.noise(.02, 'lowpass', 400, { a: .04, d: .1, g: .5 }); } },
  kick: { dur: .32, n: 3, peak: .6, far: 8, make: k => { k.noise(0, 'bandpass', 500, { q: .9, a: .04, d: .06, g: .4, f2: 1200 }); k.tone(.055, 'sine', 170, { d: .1, g: 1.2, f2: 55 }); k.noise(.055, 'lowpass', 1300, { d: .05, g: 1 }); } },
  hit: { dur: .1, n: 2, peak: .42, far: 6, make: k => { k.noise(0, 'bandpass', 2300, { q: 1.1, d: .02, g: 1 }); k.tone(0, 'triangle', 1050, { d: .035, g: .4, f2: 780 }); } },
  headshot: { dur: .28, n: 2, peak: .52, far: 6, make: k => { k.noise(0, 'highpass', 3000, { d: .014, g: .8 }); k.modal(0, 1750, [1, 1.51, 2.3], .17, .8); } },
  kill: { dur: .42, n: 1, peak: .52, far: 6, make: k => { k.tone(0, 'sine', 190, { d: .13, g: 1, f2: 62 }); k.noise(0, 'lowpass', 1500, { d: .04, g: .6 }); k.modal(.07, 880, [1, 1.5], .2, .4); } },
  hurt: { dur: .26, n: 3, peak: .52, far: 6, make: k => { k.tone(0, 'sine', 150, { d: .1, g: 1.1, f2: 60 }); k.noise(0, 'lowpass', 900, { d: .06, g: 1 }); } },
  die: { dur: .95, n: 2, peak: .55, far: 10, make: k => { k.noise(0, 'lowpass', 700, { d: .08, g: .8 }); k.tone(.34, 'sine', 105, { d: .14, g: 1.1, f2: 42 }); k.noise(.34, 'lowpass', 600, { d: .12, g: 1 }); k.noise(.52, 'lowpass', 420, { d: .1, g: .5 }); k.click(.4, 1500, .2); } },
  break_wood: { dur: .95, n: 5, peak: .72, drive: 1.6, far: 15, make: breakWood },
  break_brick: { dur: 1.1, n: 4, peak: .75, drive: 1.7, far: 15, make: k => { k.noise(0, 'lowpass', 1300, { d: .13, g: 1.4, f2: 220 }); k.tone(0, 'sine', 95, { d: .12, g: .8, f2: 45 }); for (let i = 0; i < 15; i++) { const t = .03 + Math.pow(k.r(), 1.4) * .75, a = 1 - t; k.noise(t, 'bandpass', 500 + k.r() * 1700, { q: 1.7, d: .025 + k.r() * .03, g: .75 * a }); } k.noise(.06, 'highpass', 2600, { a: .05, d: .5, g: .13 }); } },
  break_metal: { dur: 1.2, n: 4, peak: .66, drive: 1.6, far: 17, make: k => { k.noise(0, 'bandpass', 1900, { q: .5, d: .07, g: 1.1, f2: 600 }); k.modal(0, k.v(185), METAL, .65, .65); k.modal(.05, k.v(430), METAL, .4, .32); for (let i = 0; i < 5; i++) k.modal(.12 + k.r() * .45, 380 + k.r() * 700, METAL, .16, .17); } },
  break_glass: { dur: 1, n: 4, peak: .6, far: 14, make: k => { k.noise(0, 'highpass', 3200, { d: .06, g: 1.2 }); k.modal(0, 1500, GLASS, .07, .4); for (let i = 0; i < 20; i++) { const t = Math.pow(k.r(), 1.6) * .6; k.modal(t, 2300 + k.r() * 3600, GLASS.slice(0, 3), .045 + k.r() * .08, .24 * (1 - t)); } } },
  thud: { dur: .32, n: 5, peak: .55, far: 11, make: k => { k.tone(0, 'sine', k.v(125), { d: .09, g: 1, f2: 52 }); k.noise(0, 'lowpass', k.v(750), { d: .06, g: 1 }); k.modal(0, k.v(210), WOOD, .06, .35); } },
  boom: { dur: 3.4, n: 3, peak: 1, drive: 3, far: 42, make: k => { k.noise(0, 'highpass', 1800, { a: .0004, d: .05, g: 1.1 }); k.noise(0, 'lowpass', 2600, { d: .5, g: 1.9, f2: 130 }); k.tone(0, 'sine', 92, { d: .95, g: 1.6, f2: 26, sweep: .5 }); k.noise(.05, 'lowpass', 420, { a: .09, d: 2.3, g: .8, f2: 70 }); for (let i = 0; i < 26; i++) { const t = .35 + Math.pow(k.r(), 1.2) * 1.9; k.noise(t, 'bandpass', 400 + k.r() * 2600, { q: 1.5, d: .03, g: .24 * (1 - t / 2.7) }); } } },
  beep: { dur: .13, n: 1, peak: .4, far: 11, make: k => { k.tone(0, 'square', 2050, { a: .002, d: .16, g: .25 }); k.tone(0, 'sine', 2050, { a: .002, d: .16, g: .5 }); } },
  countdown: { dur: .3, n: 1, peak: .34, far: 6, make: k => k.modal(0, 440, [1, 2.76, 5.4], .24, .8) },
  round_start: { dur: 1.3, n: 1, peak: .42, far: 6, make: k => { k.modal(0, 220, [1, 1.5, 2, 3], 1, .6); k.modal(0, 660, [1, 2.76], .5, .3); } },
  round_win: { dur: 1.9, n: 1, peak: .42, far: 6, make: k => { [220, 277.2, 329.6, 440].forEach((f, i) => { k.tone(i * .13, 'triangle', f, { a: .01, d: 1.1, g: .45 }); k.tone(i * .13, 'sine', f * 2, { a: .006, d: .5, g: .13 }); }); } },
  round_lose: { dur: 1.9, n: 1, peak: .42, far: 6, make: k => { [329.6, 261.6, 220, 164.8].forEach((f, i) => k.tone(i * .17, 'triangle', f, { a: .015, d: 1.05, g: .45 })); } },
  ricochet: { dur: .55, n: 5, peak: .36, far: 11, make: k => { const f = k.v(3300, .3); k.noise(0, 'highpass', 2600, { d: .014, g: .9 }); k.tone(.004, 'sine', f, { d: .36, g: .4, f2: f * .42, sweep: .42 }); k.noise(.004, 'bandpass', f, { q: 9, d: .28, g: .8, f2: f * .45, sweep: .42 }); } },
  ui: { dur: .06, n: 1, peak: .16, far: 6, make: k => k.click(0, 1700, .8) },
};
const NAMES = Object.keys(RECIPES) as Sound[];
export async function renderSound(s: Sound, i: number): Promise<AudioBuffer> {
  const r = RECIPES[s], k = new Kit(r.dur, 1000 + NAMES.indexOf(s) * 97 + i * 7, r.drive ?? 1.2); r.make(k); const b = await k.c.startRendering(), d = b.getChannelData(0);
  let m = 0, mean = 0; for (const x of d) mean += x; mean /= d.length; for (let j = 0; j < d.length; j++) { d[j] -= mean; m = Math.max(m, Math.abs(d[j])); }
  const g = r.peak / (m || 1), fade = Math.min(d.length, 960); for (let j = 0; j < d.length; j++) d[j] *= g * Math.min(1, (d.length - 1 - j) / fade); return b;
}
async function renderBird(i: number): Promise<AudioBuffer> { const k = new Kit(1.1, 50 + i, 1), n = 2 + ((k.r() * 5) | 0), f = 2600 + k.r() * 2000; for (let j = 0; j < n; j++) k.tone(j * k.v(.13), 'sine', k.v(f, .12), { a: .015, d: .07, g: .3, f2: k.v(f * (k.r() > .5 ? 1.3 : .78), .1), sweep: .07 }); return k.c.startRendering(); }
async function renderCricket(): Promise<AudioBuffer> { const k = new Kit(.6, 77, 1); for (let j = 0; j < 9; j++) k.tone(j * .034, 'sine', 4450, { a: .006, d: .02, g: .22 }); return k.c.startRendering(); }

interface Voice { src: AudioBufferSourceNode; gain: GainNode; s: Sound; t: number; end: number }
const MAX_VOICES = 40, PER_SOUND = 7, SPEED_OF_SOUND = 343;
export const createAudio: CreateAudio = (): AudioSys => {
  let ctx: AudioContext | null = null, master: GainNode, bus: GainNode, send: GainNode, vol = .8, windOn = false; const bank = new Map<Sound, AudioBuffer[]>(), last = new Map<Sound, number>(); let birds: AudioBuffer[] = [], cricket: AudioBuffer | null = null, voices: Voice[] = [], lp: V3 = [0, 0, 0]; const loops = new Map<string, { g: GainNode; level: number }>();
  const ready = (async () => { // one sound at a time keeps loading smooth; guns first
    for (const s of NAMES) bank.set(s, await Promise.all(Array.from({ length: RECIPES[s].n }, (_, i) => renderSound(s, i)))); birds = await Promise.all([0, 1, 2, 3, 4].map(renderBird)); cricket = await renderCricket();
  })(); ready.catch(e => console.warn('audio synthesis failed', e));
  const setup = () => {
    const c = (ctx = new AudioContext({ latencyHint: 'interactive' })); master = c.createGain(); master.gain.value = vol * vol; const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 5; comp.attack.value = .003; comp.release.value = .16;
    const lim = c.createDynamicsCompressor(); lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = .001; lim.release.value = .06; bus = c.createGain(); bus.connect(comp).connect(lim).connect(master).connect(c.destination);
    // outdoor reverb: sparse early slaps from the buildings, then a dark, quick decay
    const R = rng(5), ir = c.createBuffer(2, c.sampleRate * 1.5, c.sampleRate); for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); let y = 0; for (let i = 0; i < d.length; i++) { const t = i / c.sampleRate, k = Math.exp(-t * 3) * .55; y += (R() * 2 - 1 - y) * k; d[i] = y * Math.exp(-t * 4.6) * Math.min(1, t * 30) * .7; } for (let e = 0; e < 7; e++) d[Math.floor((.02 + R() * .15) * c.sampleRate)] += (R() > .5 ? 1 : -1) * .35 * (1 - e * .1); }
    const conv = c.createConvolver(); conv.buffer = ir; send = c.createGain(); send.gain.value = .5; send.connect(conv).connect(bus);
    // continuous loops, gated by gain
    const nb = c.createBuffer(1, c.sampleRate * 7, c.sampleRate), nd = nb.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = R() * 2 - 1;
    const loopNoise = (name: string, level: number, type: BiquadFilterType, f: number, q: number, lfo: number, depth: number, swell: number) => { let e = loops.get(name); if (!e) { const g = c.createGain(); g.gain.value = 0; g.connect(bus); loops.set(name, (e = { g, level: 1 })); } const s = c.createBufferSource(), b = c.createBiquadFilter(), v = c.createGain(), o = c.createOscillator(), od = c.createGain(), og = c.createGain(); s.buffer = nb; s.loop = true; b.type = type; b.frequency.value = f; b.Q.value = q; v.gain.value = level; o.frequency.value = lfo; od.gain.value = depth; og.gain.value = swell; o.connect(od).connect(b.frequency); o.connect(og).connect(v.gain); s.connect(b).connect(v).connect(e.g); s.start(0, R() * 6); o.start(); };
    loopNoise('wind', .1, 'lowpass', 330, .4, .11, 130, .045); loopNoise('wind', .012, 'bandpass', 2600, .5, .17, 700, .008); // low gusts + leaves
    loopNoise('zip', .2, 'bandpass', 1500, 5, 27, 160, .05); loopNoise('zip', .13, 'bandpass', 3700, 9, 41, 200, .04); loopNoise('zip', .2, 'lowpass', 500, .5, 3, 80, .05);
    const amb = () => { if (windOn && c.state === 'running') { const b = Math.random() < .55 ? birds[(Math.random() * birds.length) | 0] : cricket; if (b) { const s = c.createBufferSource(), p = c.createStereoPanner(), g = c.createGain(); s.buffer = b; s.playbackRate.value = .9 + Math.random() * .2; p.pan.value = Math.random() * 1.8 - .9; g.gain.value = .02 + Math.random() * .05; s.connect(p).connect(g); g.connect(bus); g.connect(send); s.start(); } } setTimeout(amb, 1200 + Math.random() * 5200); }; setTimeout(amb, 1500);
    if (windOn) loops.get('wind')!.g.gain.value = 1;
  };
  const kill = (v: Voice, now: number) => { v.gain.gain.setTargetAtTime(0, now, .008); try { v.src.stop(now + .05); } catch { /* already stopped */ } };
  return {
    unlock() { if (!ctx) setup(); if (ctx!.state !== 'running') void ctx!.resume(); },
    play(s, at, gain = 1) {
      const c = ctx, bufs = bank.get(s); if (!c || c.state !== 'running' || !bufs || gain <= 0) return; const now = c.currentTime, far = RECIPES[s].far ?? 8, d = at ? Math.hypot(at[0] - lp[0], at[1] - lp[1], at[2] - lp[2]) : 0;
      const g = (gain * far) / (far + d); if (g < .012) return; voices = voices.filter(v => v.end > now);
      const same = voices.filter(v => v.s === s); if (same.length >= PER_SOUND) { if (now - same[same.length - 1].t < .012) return; kill(same[0], now); voices.splice(voices.indexOf(same[0]), 1); } if (voices.length >= MAX_VOICES) kill(voices.shift()!, now);
      let i = (Math.random() * bufs.length) | 0; if (bufs.length > 1 && i === last.get(s)) i = (i + 1) % bufs.length; last.set(s, i);
      const src = c.createBufferSource(), vg = c.createGain(); src.buffer = bufs[i]; const rate = s.startsWith('round') || s === 'countdown' || s === 'beep' ? 1 : .955 + Math.random() * .09; src.playbackRate.value = rate; vg.gain.value = g; let node: AudioNode = src, when = now;
      if (at && d > .8) {
        const lpf = c.createBiquadFilter(); lpf.type = 'lowpass'; lpf.frequency.value = Math.max(700, 19000 * Math.exp(-d / 28)); const p = c.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'linear'; p.rolloffFactor = 0; p.positionX.value = at[0]; p.positionY.value = at[1]; p.positionZ.value = at[2];
        node.connect(lpf).connect(p); node = p; when += Math.min(.2, d / SPEED_OF_SOUND); }
      node.connect(vg).connect(bus); const wet = c.createGain(); wet.gain.value = at ? Math.min(.9, .14 + d / 55) : RECIPES[s].far! >= 15 ? .3 : .05; vg.connect(wet).connect(send); src.start(when); const end = when + bufs[i].duration / rate; voices.push({ src, gain: vg, s, t: now, end }); src.onended = () => { vg.disconnect(); wet.disconnect(); };
    },
    listener(p, yaw, pitch) {
      lp = p; if (!ctx) return; const l = ctx.listener, cp = Math.cos(pitch), sp = Math.sin(pitch), sy = Math.sin(yaw), cy = Math.cos(yaw);
      if (l.positionX) { l.positionX.value = p[0]; l.positionY.value = p[1]; l.positionZ.value = p[2]; l.forwardX.value = -sy * cp; l.forwardY.value = sp; l.forwardZ.value = -cy * cp; l.upX.value = sy * sp; l.upY.value = cp; l.upZ.value = cy * sp; }
      else { l.setPosition(...p); l.setOrientation(-sy * cp, sp, -cy * cp, sy * sp, cp, cy * sp); }
    },
    loop(name, on) { if (name === 'wind') windOn = on; const e = loops.get(name); if (ctx && e) e.g.gain.setTargetAtTime(on ? e.level : 0, ctx.currentTime, on ? .12 : .08); },
    volume(v) { vol = Math.max(0, Math.min(1, v)); if (ctx) master.gain.setTargetAtTime(vol * vol, ctx.currentTime, .02); },
  };
};
