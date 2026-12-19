// Звуки синтезируются на лету: картон, дерево, пластиковый пакет. Без файлов.
import { getSettings } from './settings.js';

let ctx = null, master = null, verb = null, verbGain = null, dry = null, noiseBuf = null, pinkBuf = null;

function makeImpulse(a, seconds = 1.2, decay = 3.2) {
  const len = Math.floor(a.sampleRate * seconds);
  const b = a.createBuffer(2, len, a.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return b;
}

function ac() {
  if (!ctx) {
    ctx = new AudioContext();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 3;
    master = ctx.createGain();
    master.connect(comp).connect(ctx.destination);
    dry = ctx.createGain(); dry.connect(master);
    verb = ctx.createConvolver(); verb.buffer = makeImpulse(ctx);
    verbGain = ctx.createGain(); verb.connect(verbGain).connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    // розовый шум — мягче и «теплее» белого
    pinkBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const p = pinkBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < p.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0526;
      p[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
    }
  }
  if (ctx.state === 'suspended') ctx.resume();
  const S = getSettings();
  verbGain.gain.value = 0.35 * (S.reverb ?? 0.5);
  return ctx;
}

let channel = 'Ui';
let panX = 0;
function vol() { const s = getSettings(); return s.sound ? s.volume * (s['vol' + channel] ?? 1) : 0; }
function style() { return getSettings().soundStyle || 'wood'; }
function vary(f) { const v = getSettings().pitchVar ?? 0.5; return f * (1 + (Math.random() * 2 - 1) * 0.09 * v); }
function out(a, node, wet = 1) {
  const S = getSettings();
  let n = node;
  if (S.stereo !== false && panX) {
    const p = a.createStereoPanner(); p.pan.value = Math.max(-0.8, Math.min(0.8, panX));
    n.connect(p); n = p;
  }
  n.connect(dry);
  if (wet > 0) { const w = a.createGain(); w.gain.value = wet; n.connect(w).connect(verb); }
}

function noise({ dur = 0.05, freq = 2000, q = 1, gain = 0.5, type = 'bandpass', when = 0, attack = 0.002, pink = false, sweep = 0, wet = 0.4 }) {
  const v = vol(); if (!v) return;
  const a = ac();
  const t = a.currentTime + when;
  const src = a.createBufferSource(); src.buffer = pink ? pinkBuf : noiseBuf;
  const f = a.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
  if (sweep) f.frequency.exponentialRampToValueAtTime(Math.max(40, freq * sweep), t + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain * v, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g);
  out(a, g, wet);
  src.start(t, Math.random() * 0.5, dur + 0.05);
}

function tone({ freq = 440, dur = 0.12, gain = 0.2, type = 'sine', when = 0, slide = 0, attack = 0.004, wet = 0.5 }) {
  const v = vol(); if (!v) return;
  const a = ac();
  const t = a.currentTime + when;
  const o = a.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain * v, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g);
  out(a, g, wet);
  o.start(t); o.stop(t + dur + 0.05);
}

// мягкий «маримбовый» тон для колокольчиков
function bell(freq, when = 0, gain = 0.08, dur = 0.9) {
  tone({ freq, dur, gain, when, attack: 0.003, wet: 0.9 });
  tone({ freq: freq * 2.01, dur: dur * 0.4, gain: gain * 0.35, when, attack: 0.002, wet: 0.9 });
  tone({ freq: freq * 3.98, dur: dur * 0.15, gain: gain * 0.12, when, attack: 0.001, wet: 0.9 });
}

const ch = (c, fn) => (...a) => { channel = c; try { fn(...a); } finally { channel = 'Ui'; panX = 0; } };

// Тембры под стиль
const TIMBRE = {
  wood: { body: 1700, bodyQ: 7, thump: 150, click: 4200 },
  soft: { body: 900, bodyQ: 3, thump: 110, click: 2400 },
  click: { body: 2600, bodyQ: 12, thump: 220, click: 6500 },
};
const T = () => TIMBRE[style()] || TIMBRE.wood;

export const sfx = {
  // где на экране произошло действие — для стерео (−1 … 1)
  at(x) { panX = x; return sfx; },

  pick: ch('Pick', () => {
    const t = T();
    noise({ dur: 0.07, freq: vary(t.click * 0.8), q: 1.2, gain: 0.12, pink: true, wet: 0.1 });
    noise({ dur: 0.02, freq: vary(t.click), q: 3, gain: 0.08, wet: 0.05 });
  }),

  drop: ch('Drop', () => {
    const t = T();
    tone({ freq: vary(t.thump), slide: 0.6, dur: 0.09, gain: 0.32, wet: 0.15 });
    noise({ dur: 0.06, freq: vary(t.body * 0.55), q: 1.6, gain: 0.22, pink: true, wet: 0.2 });
  }),

  snap: ch('Snap', (big = false) => {
    const t = T();
    noise({ dur: 0.012, freq: vary(t.click), q: 0.8, type: 'highpass', gain: 0.5, wet: 0.05 });
    noise({ dur: 0.07, freq: vary(t.body), q: t.bodyQ, gain: 0.55, wet: 0.35 });
    tone({ freq: vary(t.thump * 1.6), slide: 0.7, dur: 0.06, gain: 0.25, type: 'triangle', wet: 0.2 });
    if (big && getSettings().snapChime !== false) { const f = vary(660); bell(f, 0.03, 0.06); bell(f * 1.5, 0.11, 0.05); }
  }),

  rotate: ch('Ui', () => {
    noise({ dur: 0.025, freq: vary(T().click * 0.9), q: 5, gain: 0.12, wet: 0.1 });
  }),

  flip: ch('Ui', () => {
    noise({ dur: 0.1, freq: vary(900), q: 1.4, gain: 0.22, pink: true, sweep: 3.5, wet: 0.2 });
    tone({ freq: vary(T().thump * 1.2), slide: 0.7, dur: 0.05, gain: 0.15, when: 0.08, wet: 0.2 });
  }),

  pour: ch('Drop', (n = 40) => {
    noise({ dur: 0.55, freq: 2200, q: 0.6, gain: 0.12, pink: true, sweep: 0.5, attack: 0.08, wet: 0.3 });
    const count = Math.min(80, Math.max(10, n));
    const t = T();
    for (let i = 0; i < count; i++) {
      const when = 0.12 + Math.pow(Math.random(), 1.6) * 1.1;
      panX = Math.random() * 1.4 - 0.7;
      noise({ dur: 0.03 + Math.random() * 0.03, freq: vary(t.body * (0.6 + Math.random() * 0.8)), q: 3, gain: 0.05 + Math.random() * 0.1, when, wet: 0.25 });
    }
    panX = 0;
  }),

  open: ch('Ui', () => {
    noise({ dur: 0.5, freq: 300, q: 0.7, type: 'lowpass', gain: 0.25, pink: true, sweep: 3, attack: 0.15, wet: 0.3 });
    tone({ freq: 90, slide: 0.7, dur: 0.15, gain: 0.2, when: 0.42, wet: 0.3 });
  }),

  message: ch('Chat', () => { bell(988, 0, 0.05, 0.5); bell(1318, 0.09, 0.04, 0.6); }),

  complete: ch('Snap', () => {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98];
    notes.forEach((f, i) => bell(f, i * 0.12, 0.07, 1.4));
    for (const f of [261.63, 329.63, 392]) tone({ freq: f, dur: 2.6, gain: 0.05, attack: 0.6, when: 0.5, wet: 1 });
  }),

  error: ch('Ui', () => { tone({ freq: 220, slide: 0.75, dur: 0.18, gain: 0.12, type: 'triangle', wet: 0.3 }); }),
};
