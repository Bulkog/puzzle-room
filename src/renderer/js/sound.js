// Звуки синтезируются на лету — без файлов. Для каждого действия игрок сам выбирает звук из библиотеки.
import { getSettings } from './settings.js';

let ctx = null, master = null, verb = null, verbGain = null, dry = null, noiseBuf = null, pinkBuf = null, brownBuf = null;

function makeImpulse(a, seconds = 1.6, decay = 3.0) {
  const len = Math.floor(a.sampleRate * seconds);
  const b = a.createBuffer(2, len, a.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return b;
}

export function ac() {
  if (!ctx) {
    ctx = new AudioContext();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 3;
    master = ctx.createGain();
    master.connect(comp).connect(ctx.destination);
    dry = ctx.createGain(); dry.connect(master);
    verb = ctx.createConvolver(); verb.buffer = makeImpulse(ctx);
    verbGain = ctx.createGain(); verb.connect(verbGain).connect(master);
    const sec = ctx.sampleRate * 2;
    noiseBuf = ctx.createBuffer(1, sec, ctx.sampleRate);
    pinkBuf = ctx.createBuffer(1, sec, ctx.sampleRate);
    brownBuf = ctx.createBuffer(1, sec, ctx.sampleRate);
    const n = noiseBuf.getChannelData(0), p = pinkBuf.getChannelData(0), br = brownBuf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, last = 0;
    for (let i = 0; i < sec; i++) {
      const w = Math.random() * 2 - 1;
      n[i] = w;
      b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0526;
      p[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2;
      last = (last + 0.02 * w) / 1.02; br[i] = last * 3.5;
    }
  }
  if (ctx.state === 'suspended') ctx.resume();
  const S = getSettings();
  verbGain.gain.value = 0.35 * (S.reverb ?? 0.5);
  return ctx;
}
// для музыки: общий контекст, выходы и буферы шума
export function audioNodes() { ac(); return { ctx, master, verb, noiseBuf, pinkBuf, brownBuf }; }

let channel = 'Ui';
let panX = 0;
function vol() { const s = getSettings(); return s.sound ? s.volume * (s['vol' + channel] ?? 1) : 0; }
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
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain * v), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g);
  out(a, g, wet);
  src.start(t, Math.random() * 1.5, dur + 0.05);
}

function tone({ freq = 440, dur = 0.12, gain = 0.2, type = 'sine', when = 0, slide = 0, attack = 0.004, wet = 0.5 }) {
  const v = vol(); if (!v) return;
  const a = ac();
  const t = a.currentTime + when;
  const o = a.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain * v), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g);
  out(a, g, wet);
  o.start(t); o.stop(t + dur + 0.05);
}

// колокольчик / маримба: основной тон и пара обертонов
function bell(freq, when = 0, gain = 0.08, dur = 0.9, bright = 1) {
  tone({ freq, dur, gain, when, attack: 0.003, wet: 0.9 });
  tone({ freq: freq * 2.01, dur: dur * 0.4, gain: gain * 0.35 * bright, when, attack: 0.002, wet: 0.9 });
  tone({ freq: freq * 3.98, dur: dur * 0.15, gain: gain * 0.12 * bright, when, attack: 0.001, wet: 0.9 });
}

// ---------- библиотека звуков-«щелчков» ----------
// p — высота (у «взять» чуть выше, у «положить» ниже), g — громкость
export const VOICES = {
  wood: ['Дерево', ({ p, g }) => {
    noise({ dur: 0.012, freq: vary(4200 * p), q: 0.8, type: 'highpass', gain: 0.5 * g, wet: 0.05 });
    noise({ dur: 0.07, freq: vary(1700 * p), q: 7, gain: 0.55 * g, wet: 0.35 });
    tone({ freq: vary(240 * p), slide: 0.7, dur: 0.06, gain: 0.25 * g, type: 'triangle', wet: 0.2 });
  }],
  cardboard: ['Картон', ({ p, g }) => {
    noise({ dur: 0.08, freq: vary(900 * p), q: 1.4, gain: 0.4 * g, pink: true, wet: 0.2 });
    tone({ freq: vary(150 * p), slide: 0.6, dur: 0.07, gain: 0.25 * g, wet: 0.1 });
  }],
  soft: ['Мягкий стук', ({ p, g }) => {
    noise({ dur: 0.09, freq: vary(600 * p), q: 2, type: 'lowpass', gain: 0.5 * g, pink: true, wet: 0.25 });
    tone({ freq: vary(110 * p), slide: 0.7, dur: 0.09, gain: 0.3 * g, wet: 0.15 });
  }],
  felt: ['Фетр (очень тихо)', ({ p, g }) => {
    noise({ dur: 0.1, freq: vary(500 * p), q: 0.8, type: 'lowpass', gain: 0.3 * g, pink: true, attack: 0.01, wet: 0.1 });
  }],
  click: ['Щелчок', ({ p, g }) => {
    noise({ dur: 0.01, freq: vary(6500 * p), q: 0.7, type: 'highpass', gain: 0.55 * g, wet: 0.05 });
    noise({ dur: 0.035, freq: vary(2600 * p), q: 12, gain: 0.4 * g, wet: 0.2 });
  }],
  tick: ['Тик', ({ p, g }) => {
    noise({ dur: 0.018, freq: vary(3800 * p), q: 6, gain: 0.35 * g, wet: 0.1 });
  }],
  castanet: ['Кастаньеты', ({ p, g }) => {
    noise({ dur: 0.03, freq: vary(2400 * p), q: 8, gain: 0.45 * g, wet: 0.2 });
    noise({ dur: 0.03, freq: vary(2900 * p), q: 8, gain: 0.35 * g, when: 0.045, wet: 0.2 });
  }],
  pop: ['Хлопок', ({ p, g }) => {
    noise({ dur: 0.05, freq: vary(1200 * p), q: 0.9, type: 'lowpass', gain: 0.5 * g, wet: 0.2 });
    tone({ freq: vary(320 * p), slide: 0.45, dur: 0.07, gain: 0.3 * g, wet: 0.15 });
  }],
  drop: ['Капля', ({ p, g }) => {
    tone({ freq: vary(700 * p), slide: 1.9, dur: 0.11, gain: 0.3 * g, wet: 0.6 });
  }],
  bubble: ['Пузырёк', ({ p, g }) => {
    tone({ freq: vary(320 * p), slide: 2.6, dur: 0.08, gain: 0.3 * g, wet: 0.4 });
    tone({ freq: vary(520 * p), slide: 2.2, dur: 0.06, gain: 0.15 * g, when: 0.05, wet: 0.4 });
  }],
  marimba: ['Маримба', ({ p, g }) => { bell(vary(440 * p), 0, 0.12 * g, 0.5, 0.6); }],
  xylo: ['Ксилофон', ({ p, g }) => { bell(vary(880 * p), 0, 0.09 * g, 0.35, 1.4); }],
  kalimba: ['Калимба', ({ p, g }) => {
    tone({ freq: vary(587 * p), dur: 0.7, gain: 0.12 * g, attack: 0.002, wet: 0.8 });
    tone({ freq: vary(587 * p * 5.4), dur: 0.08, gain: 0.04 * g, attack: 0.001, wet: 0.8 });
  }],
  glass: ['Стекло', ({ p, g }) => {
    tone({ freq: vary(1760 * p), dur: 0.5, gain: 0.06 * g, attack: 0.001, wet: 1 });
    tone({ freq: vary(1760 * p * 2.76), dur: 0.25, gain: 0.03 * g, attack: 0.001, wet: 1 });
  }],
  chime: ['Колокольчик', ({ p, g }) => { bell(vary(1046 * p), 0, 0.07 * g, 0.9); }],
  pluck: ['Струна', ({ p, g }) => {
    tone({ freq: vary(330 * p), dur: 0.35, gain: 0.16 * g, type: 'triangle', attack: 0.002, wet: 0.5 });
    tone({ freq: vary(660 * p), dur: 0.12, gain: 0.06 * g, type: 'sawtooth', attack: 0.001, wet: 0.3 });
  }],
  coin: ['Монетка', ({ p, g }) => {
    tone({ freq: 988 * p, dur: 0.07, gain: 0.07 * g, type: 'square', wet: 0.2 });
    tone({ freq: 1319 * p, dur: 0.22, gain: 0.07 * g, type: 'square', when: 0.07, wet: 0.2 });
  }],
  magnet: ['Магнит', ({ p, g }) => {
    tone({ freq: vary(90 * p), slide: 0.5, dur: 0.14, gain: 0.45 * g, wet: 0.1 });
    noise({ dur: 0.02, freq: vary(3000 * p), q: 2, gain: 0.2 * g, wet: 0.05 });
  }],
  paper: ['Бумага', ({ p, g }) => {
    noise({ dur: 0.12, freq: vary(1100 * p), q: 1.3, gain: 0.25 * g, pink: true, sweep: 3, wet: 0.2 });
  }],
  zip: ['Вжух', ({ p, g }) => {
    noise({ dur: 0.16, freq: vary(500 * p), q: 3, gain: 0.25 * g, sweep: 6, wet: 0.3 });
  }],
  none: ['Без звука', () => {}],
};

// мелодии для сообщений чата
export const CHIMES = {
  bell: ['Два колокольчика', () => { bell(988, 0, 0.05, 0.5); bell(1318, 0.09, 0.04, 0.6); }],
  blip: ['Блип', () => { tone({ freq: 880, dur: 0.08, gain: 0.08, type: 'triangle' }); tone({ freq: 1320, dur: 0.1, gain: 0.07, type: 'triangle', when: 0.07 }); }],
  drop: ['Капля', () => { tone({ freq: 800, slide: 1.8, dur: 0.12, gain: 0.12, wet: 0.7 }); }],
  harp: ['Арфа', () => { [659, 784, 988].forEach((f, i) => tone({ freq: f, dur: 0.6, gain: 0.06, type: 'triangle', when: i * 0.06, wet: 0.8 })); }],
  wood: ['Деревяшки', () => { bell(523, 0, 0.08, 0.3, 0.4); bell(784, 0.08, 0.07, 0.3, 0.4); }],
  none: ['Без звука', () => {}],
};

// финал — когда пазл собран
export const FANFARES = {
  arp: ['Колокольчики', () => {
    [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98].forEach((f, i) => bell(f, i * 0.12, 0.07, 1.4));
    for (const f of [261.63, 329.63, 392]) tone({ freq: f, dur: 2.6, gain: 0.05, attack: 0.6, when: 0.5, wet: 1 });
  }],
  box: ['Музыкальная шкатулка', () => {
    [1046.5, 1318.5, 1568, 2093, 1568, 1318.5, 1568, 2093, 2637].forEach((f, i) => bell(f, i * 0.16, 0.05, 1.0, 1.3));
  }],
  chord: ['Тёплый аккорд', () => {
    for (const f of [130.8, 196, 261.6, 329.6, 392, 523.3]) tone({ freq: f, dur: 3.5, gain: 0.04, type: 'triangle', attack: 0.8, wet: 1 });
  }],
  game: ['Игровая победа', () => {
    [[523, 0], [659, 0.1], [784, 0.2], [1046, 0.3], [784, 0.45], [1046, 0.55]].forEach(([f, w]) => tone({ freq: f, dur: 0.18, gain: 0.06, type: 'square', when: w, wet: 0.3 }));
    tone({ freq: 1046, dur: 0.9, gain: 0.06, type: 'square', when: 0.7, wet: 0.4 });
  }],
  none: ['Без звука', () => {}],
};

// какие звуки по умолчанию и готовые наборы
export const SOUND_SETS = {
  classic: ['Дерево', { soundPick: 'cardboard', soundDrop: 'soft', soundSnap: 'wood', soundRotate: 'tick', soundFlip: 'paper', soundChat: 'bell', soundComplete: 'arp' }],
  soft: ['Тихий вечер', { soundPick: 'felt', soundDrop: 'felt', soundSnap: 'soft', soundRotate: 'felt', soundFlip: 'paper', soundChat: 'drop', soundComplete: 'chord' }],
  music: ['Музыкальный', { soundPick: 'kalimba', soundDrop: 'marimba', soundSnap: 'xylo', soundRotate: 'pluck', soundFlip: 'chime', soundChat: 'harp', soundComplete: 'box' }],
  bubbles: ['Пузыри', { soundPick: 'bubble', soundDrop: 'drop', soundSnap: 'pop', soundRotate: 'bubble', soundFlip: 'zip', soundChat: 'drop', soundComplete: 'box' }],
  game: ['Игровой', { soundPick: 'tick', soundDrop: 'click', soundSnap: 'coin', soundRotate: 'tick', soundFlip: 'zip', soundChat: 'blip', soundComplete: 'game' }],
  crisp: ['Щелчки', { soundPick: 'click', soundDrop: 'castanet', soundSnap: 'magnet', soundRotate: 'tick', soundFlip: 'castanet', soundChat: 'wood', soundComplete: 'arp' }],
};

const ch = (c, fn) => (...a) => { channel = c; try { fn(...a); } finally { channel = 'Ui'; panX = 0; } };
const voice = (key, fallback) => (VOICES[getSettings()[key]] || VOICES[fallback])[1];

export const sfx = {
  // где на экране произошло действие — для стерео (−1 … 1)
  at(x) { panX = x; return sfx; },
  // проиграть любой звук библиотеки (для кнопки ▶ в настройках)
  preview(kind, id) {
    const lib = kind === 'chat' ? CHIMES : kind === 'complete' ? FANFARES : VOICES;
    const was = channel; channel = 'Ui';
    try { (lib[id] || lib.none || Object.values(lib)[0])[1]({ p: 1, g: 1 }); } finally { channel = was; }
  },

  pick: ch('Pick', () => { voice('soundPick', 'cardboard')({ p: 1.15, g: 0.45 }); }),
  drop: ch('Drop', () => { voice('soundDrop', 'soft')({ p: 0.85, g: 0.7 }); }),

  snap: ch('Snap', (big = false, combo = 0) => {
    // серия соединений подряд звучит чуть выше
    voice('soundSnap', 'wood')({ p: 1 + Math.min(8, combo || 0) * 0.025, g: 1 });
    if (big && getSettings().snapChime !== false) { const f = vary(660); bell(f, 0.03, 0.06); bell(f * 1.5, 0.11, 0.05); }
  }),

  rotate: ch('Ui', () => { voice('soundRotate', 'tick')({ p: 1.25, g: 0.4 }); }),
  flip: ch('Ui', () => { voice('soundFlip', 'paper')({ p: 1, g: 0.8 }); }),

  pour: ch('Drop', (n = 40) => {
    noise({ dur: 0.55, freq: 2200, q: 0.6, gain: 0.12, pink: true, sweep: 0.5, attack: 0.08, wet: 0.3 });
    const count = Math.min(80, Math.max(10, n));
    for (let i = 0; i < count; i++) {
      const when = 0.12 + Math.pow(Math.random(), 1.6) * 1.1;
      panX = Math.random() * 1.4 - 0.7;
      noise({ dur: 0.03 + Math.random() * 0.03, freq: vary(1700 * (0.6 + Math.random() * 0.8)), q: 3, gain: 0.05 + Math.random() * 0.1, when, wet: 0.25 });
    }
    panX = 0;
  }),

  open: ch('Ui', () => {
    noise({ dur: 0.5, freq: 300, q: 0.7, type: 'lowpass', gain: 0.25, pink: true, sweep: 3, attack: 0.15, wet: 0.3 });
    tone({ freq: 90, slide: 0.7, dur: 0.15, gain: 0.2, when: 0.42, wet: 0.3 });
  }),

  message: ch('Chat', () => { (CHIMES[getSettings().soundChat] || CHIMES.bell)[1](); }),
  complete: ch('Snap', () => { (FANFARES[getSettings().soundComplete] || FANFARES.arp)[1](); }),
  error: ch('Ui', () => { tone({ freq: 220, slide: 0.75, dur: 0.18, gain: 0.12, type: 'triangle', wet: 0.3 }); }),

  ach: ch('Ui', () => {
    bell(783.99, 0, 0.06, 0.7);
    bell(1046.5, 0.09, 0.07, 0.9);
  }),

  achRare: ch('Ui', () => {
    const notes = [587.33, 739.99, 880, 1174.66];
    notes.forEach((f, i) => bell(f, i * 0.08, 0.07, 1.1));
    tone({ freq: 293.66, dur: 1.3, gain: 0.04, attack: 0.15, when: 0.12, wet: 0.9 });
  }),

  levelUp: ch('Ui', () => {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => bell(f, i * 0.09, 0.07, 1.0));
  }),
};
