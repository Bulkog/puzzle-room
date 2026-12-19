// Фоновая музыка: сочиняется на ходу (никаких файлов и чужих треков), каждый раз немного по-новому.
import { getSettings, onSettings } from './settings.js';
import { audioNodes } from './sound.js';

export const MUSIC_STYLES = {
  off: 'Выключена',
  piano: 'Тихое пианино',
  ambient: 'Эмбиент',
  musicbox: 'Музыкальная шкатулка',
  lofi: 'Лоу-фай',
  rain: 'Дождь за окном',
  fire: 'Камин',
};

const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);
const pick = (a) => a[Math.floor(Math.random() * a.length)];

// аккорды: [сдвиг от тоники, мажор/минор]
const PROGRESSIONS = [
  [[0, 'M'], [9, 'm'], [5, 'M'], [7, 'M']],
  [[0, 'M'], [7, 'M'], [9, 'm'], [5, 'M']],
  [[9, 'm'], [5, 'M'], [0, 'M'], [7, 'M']],
  [[0, 'M'], [4, 'm'], [5, 'M'], [5, 'm']],
  [[2, 'm'], [7, 'M'], [0, 'M'], [9, 'm']],
];
const chordNotes = (root, q) => [root, root + (q === 'M' ? 4 : 3), root + 7];
const PENTA = [0, 2, 4, 7, 9];

class Music {
  constructor() {
    this.style = 'off';
    this.timer = null;
    this.loops = [];
    this.out = null;
    this.next = 0;
    this.step = 0;
    this.key = 0;
    this.prog = PROGRESSIONS[0];
    onSettings((S, p) => {
      if ('music' in p || 'musicOn' in p) this.apply();
      if ('musicVolume' in p && this.out) this.out.gain.setTargetAtTime(this.level(), this.out.context.currentTime, 0.2);
    });
  }

  level() { const S = getSettings(); return this.ducked ? 0.0001 : (S.musicVolume ?? 0.35) * 0.5; }

  // пока играет проигрыватель комнаты — фоновая музыка затихает
  duck(v) {
    if (!!v === !!this.ducked) return;
    this.ducked = !!v;
    if (this.out) this.out.gain.setTargetAtTime(this.level(), this.out.context.currentTime, 0.6);
  }

  apply() {
    const S = getSettings();
    const want = S.musicOn === false ? 'off' : (S.music || 'off');
    if (want === this.style) return;
    this.stop();
    this.style = want;
    if (want !== 'off') this.start();
  }

  start() {
    const { ctx, master, verb } = audioNodes();
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = 0.0001;
    this.out.gain.setTargetAtTime(this.level(), ctx.currentTime, 1.2); // плавно появляется
    this.out.connect(master);
    this.wet = ctx.createGain(); this.wet.gain.value = 0.6;
    this.out.connect(this.wet).connect(verb);
    this.key = pick([0, 2, 5, 7, 9, -3]);
    this.prog = pick(PROGRESSIONS);
    this.step = 0;
    this.next = ctx.currentTime + 0.3;
    if (this.style === 'rain') this.rain();
    if (this.style === 'fire') this.fire();
    this.timer = setInterval(() => this.tick(), 200);
    this.tick();
  }

  stop() {
    clearInterval(this.timer); this.timer = null;
    const out = this.out;
    if (out) {
      const t = out.context.currentTime;
      out.gain.cancelScheduledValues(t);
      out.gain.setTargetAtTime(0.0001, t, 0.4);
      setTimeout(() => { try { out.disconnect(); } catch {} }, 2500);
    }
    for (const l of this.loops) { try { l.stop(); } catch {} }
    this.loops = [];
    this.out = null;
  }

  // ---------- голоса ----------
  note(t, freq, dur, gain, { type = 'sine', attack = 0.006, cutoff = 3000, partials = [[2, 0.18], [3, 0.06]] } = {}) {
    const a = this.ctx;
    const g = a.createGain();
    const f = a.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(f).connect(this.out);
    for (const [mul, lvl] of [[1, 1], ...partials]) {
      const o = a.createOscillator(); o.type = mul === 1 ? type : 'sine';
      o.frequency.value = freq * mul * (1 + (Math.random() - 0.5) * 0.002);
      const og = a.createGain(); og.gain.value = lvl;
      o.connect(og).connect(g);
      o.start(t); o.stop(t + dur + 0.1);
    }
  }

  pad(t, freqs, dur, gain) {
    const a = this.ctx;
    const g = a.createGain();
    const f = a.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 700; f.Q.value = 0.5;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur * 1.15);
    g.connect(f).connect(this.out);
    for (const fr of freqs) for (const det of [-6, 6]) {
      const o = a.createOscillator(); o.type = 'sawtooth'; o.frequency.value = fr; o.detune.value = det;
      const og = a.createGain(); og.gain.value = 0.18 / freqs.length;
      o.connect(og).connect(g);
      o.start(t); o.stop(t + dur * 1.2);
    }
  }

  hit(t, { freq = 2000, dur = 0.04, gain = 0.05, type = 'highpass', buf = 'noiseBuf' } = {}) {
    const a = this.ctx, nodes = audioNodes();
    const s = a.createBufferSource(); s.buffer = nodes[buf];
    const f = a.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    const g = a.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(this.out);
    s.start(t, Math.random() * 1.5, dur + 0.05);
  }

  kick(t, gain = 0.25) {
    const a = this.ctx;
    const o = a.createOscillator(); o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
    const g = a.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    o.connect(g).connect(this.out); o.start(t); o.stop(t + 0.35);
  }

  loop(bufName, { lp = 1200, hp = 200, gain = 0.2 } = {}) {
    const a = this.ctx, nodes = audioNodes();
    const s = a.createBufferSource(); s.buffer = nodes[bufName]; s.loop = true;
    const f1 = a.createBiquadFilter(); f1.type = 'lowpass'; f1.frequency.value = lp;
    const f2 = a.createBiquadFilter(); f2.type = 'highpass'; f2.frequency.value = hp;
    const g = a.createGain(); g.gain.value = gain;
    s.connect(f1).connect(f2).connect(g).connect(this.out);
    s.start();
    this.loops.push(s);
  }

  rain() { this.loop('pinkBuf', { lp: 2400, hp: 350, gain: 0.5 }); this.loop('brownBuf', { lp: 400, hp: 40, gain: 0.35 }); }
  fire() { this.loop('brownBuf', { lp: 500, hp: 60, gain: 0.6 }); }

  // ---------- сочинение: планируем ноты на ~1,5 с вперёд ----------
  tick() {
    if (!this.out) return;
    const now = this.ctx.currentTime;
    const beat = this.style === 'lofi' ? 0.75 : this.style === 'musicbox' ? 0.42 : 0.9;
    while (this.next < now + 1.5) {
      this.play(this.next, this.step, beat);
      this.next += beat;
      this.step++;
    }
  }

  play(t, step, beat) {
    const st = this.style;
    if (st === 'rain') {
      for (let i = 0; i < 3; i++) if (Math.random() < 0.5) this.note(t + Math.random() * beat, 1400 + Math.random() * 2200, 0.06, 0.012 + Math.random() * 0.02, { partials: [] });
      if (Math.random() < 0.06) this.note(t, midi(60 + this.key + pick(PENTA) + 12), 3, 0.03, { cutoff: 1500 }); // редкая нота вдали
      return;
    }
    if (st === 'fire') {
      const n = 1 + Math.floor(Math.random() * 4);
      for (let i = 0; i < n; i++) this.hit(t + Math.random() * beat, { freq: 1500 + Math.random() * 3000, dur: 0.01 + Math.random() * 0.03, gain: 0.05 + Math.random() * 0.15 });
      if (Math.random() < 0.15) this.hit(t + Math.random() * beat, { freq: 300, dur: 0.12, gain: 0.25, type: 'lowpass', buf: 'pinkBuf' });
      return;
    }
    const per = st === 'musicbox' ? 8 : 4; // долей на аккорд
    const ci = Math.floor(step / per) % this.prog.length;
    const inChord = step % per;
    if (step > 0 && step % (per * this.prog.length * 4) === 0) this.prog = pick(PROGRESSIONS); // иногда новая гармония
    const [deg, q] = this.prog[ci];
    const root = 48 + this.key + deg; // C3 + ...
    const tones = chordNotes(root, q);

    if (st === 'piano') {
      if (inChord === 0) { this.note(t, midi(root - 12), beat * 4, 0.09, { cutoff: 1400 }); this.note(t, midi(root - 5), beat * 4, 0.05, { cutoff: 1400 }); }
      const arp = [tones[0] + 12, tones[1] + 12, tones[2] + 12, tones[1] + 12][inChord];
      if (Math.random() < 0.85) this.note(t + (Math.random() - 0.5) * 0.03, midi(arp), beat * 2.4, 0.05, { cutoff: 2200 });
      if (Math.random() < 0.35) this.note(t + beat / 2, midi(60 + this.key + pick(PENTA) + 12), beat * 3, 0.045, { cutoff: 2600 });
    } else if (st === 'ambient') {
      if (inChord === 0) this.pad(t, tones.map((m) => midi(m)).concat(midi(tones[0] + 12)), beat * 4.2, 0.12);
      if (Math.random() < 0.3) this.note(t, midi(72 + this.key + pick(PENTA)), beat * 5, 0.025, { attack: 0.8, partials: [[2, 0.1]] });
    } else if (st === 'musicbox') {
      if (inChord === 0) this.note(t, midi(root), beat * 6, 0.04, { partials: [[3, 0.05]], cutoff: 1800 });
      const pool = [...tones.map((m) => m + 24), ...PENTA.map((p) => 72 + this.key + p)];
      if (Math.random() < 0.8) {
        const f = midi(pick(pool));
        this.note(t, f, 1.4, 0.035, { attack: 0.002, partials: [[2.01, 0.3], [3.98, 0.1], [5.9, 0.04]] });
      }
    } else if (st === 'lofi') {
      const swing = inChord % 2 ? beat * 0.08 : 0;
      if (inChord === 0 || inChord === 2) this.kick(t, inChord === 0 ? 0.22 : 0.16);
      this.hit(t + swing, { freq: 7000, dur: 0.03, gain: 0.025 });
      this.hit(t + beat / 2 + beat * 0.08, { freq: 7000, dur: 0.02, gain: 0.015 });
      if (inChord === 1 || inChord === 3) this.hit(t, { freq: 1800, dur: 0.12, gain: 0.05, type: 'bandpass', buf: 'pinkBuf' }); // щётка
      if (inChord === 0) for (const m of [...tones, tones[0] + 10 + (q === 'M' ? 1 : 0)]) this.note(t + Math.random() * 0.02, midi(m + 12), beat * 3.5, 0.035, { cutoff: 1100, type: 'triangle' });
      if (inChord === 0) this.note(t, midi(root - 12), beat * 2, 0.11, { cutoff: 400, partials: [] });
      if (Math.random() < 0.25) this.note(t + beat / 2, midi(72 + this.key + pick(PENTA)), beat * 1.5, 0.03, { cutoff: 1500 });
    }
  }
}

export const music = new Music();
