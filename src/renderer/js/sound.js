// Звуки генерируются на лету (без файлов)
import { getSettings } from './settings.js';

let ctx = null;
let noiseBuf = null;

function ac() {
  if (!ctx) {
    ctx = new AudioContext();
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function vol() { const s = getSettings(); return s.sound ? s.volume : 0; }

function noise({ dur = 0.05, freq = 2000, q = 1, gain = 0.5, type = 'bandpass', when = 0 }) {
  const v = vol(); if (!v) return;
  const a = ac();
  const t = a.currentTime + when;
  const src = a.createBufferSource(); src.buffer = noiseBuf;
  const f = a.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = a.createGain();
  g.gain.setValueAtTime(gain * v, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(a.destination);
  src.start(t, Math.random() * 0.3, dur + 0.02);
}

function tone({ freq = 440, dur = 0.12, gain = 0.2, type = 'sine', when = 0, slide = 0 }) {
  const v = vol(); if (!v) return;
  const a = ac();
  const t = a.currentTime + when;
  const o = a.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain * v, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t); o.stop(t + dur + 0.02);
}

export const sfx = {
  pick() { noise({ dur: 0.04, freq: 3500, q: 2, gain: 0.25 }); },
  drop() { noise({ dur: 0.06, freq: 900, q: 1.2, gain: 0.35 }); },
  snap() {
    noise({ dur: 0.03, freq: 2600, q: 3, gain: 0.7 });
    noise({ dur: 0.05, freq: 1200, q: 2, gain: 0.5, when: 0.012 });
    tone({ freq: 180, dur: 0.06, gain: 0.25, type: 'triangle' });
  },
  rotate() { noise({ dur: 0.03, freq: 5000, q: 4, gain: 0.18 }); },
  flip() { noise({ dur: 0.12, freq: 1800, q: 0.7, gain: 0.3, type: 'highpass' }); },
  pour(n = 40) {
    const count = Math.min(70, Math.max(8, n));
    for (let i = 0; i < count; i++) {
      noise({ dur: 0.03 + Math.random() * 0.03, freq: 1200 + Math.random() * 3000, q: 2, gain: 0.12 + Math.random() * 0.15, when: Math.random() * 0.9 });
    }
  },
  open() { noise({ dur: 0.35, freq: 600, q: 0.6, gain: 0.3, type: 'lowpass' }); },
  message() { tone({ freq: 880, dur: 0.08, gain: 0.08 }); tone({ freq: 1320, dur: 0.1, gain: 0.06, when: 0.07 }); },
  complete() {
    [523, 659, 784, 1047, 1319].forEach((f, i) => tone({ freq: f, dur: 0.35, gain: 0.16, type: 'triangle', when: i * 0.11 }));
    tone({ freq: 1568, dur: 0.8, gain: 0.12, when: 0.6 });
  },
  error() { tone({ freq: 200, dur: 0.15, gain: 0.12, type: 'square', slide: 0.7 }); },
};
