// Текстуры стола: процедурные, окрашиваются в выбранный цвет

export const TEXTURES = {
  none: 'Без текстуры',
  wool: 'Шерсть',
  felt: 'Сукно',
  sheer: 'Лён',
  jacquard: 'Жаккард',
  leather: 'Кожа',
  leather2: 'Кожа 2',
  wood: 'Дерево',
  cork: 'Пробка',
  marble: 'Мрамор',
};

const cache = new Map();

function rnd(seed) { let a = seed >>> 0; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }
function hexToRgb(h) {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
  const n = m ? parseInt(m[1], 16) : 0x555555;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Плавный шум (value noise) для органичных текстур
function valueNoise(size, cells, r) {
  const g = new Float32Array((cells + 1) * (cells + 1));
  for (let i = 0; i < g.length; i++) g[i] = r();
  for (let i = 0; i <= cells; i++) { g[i * (cells + 1) + cells] = g[i * (cells + 1)]; g[cells * (cells + 1) + i] = g[i]; }
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
      const a = g[iy * (cells + 1) + ix], b = g[iy * (cells + 1) + ix + 1];
      const c = g[(iy + 1) * (cells + 1) + ix], d = g[(iy + 1) * (cells + 1) + ix + 1];
      out[y * size + x] = (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
    }
  }
  return out;
}

// Карта высот текстуры, значения около 0 (−1…1)
function heightMap(kind, S) {
  const r = rnd(17 + kind.length * 31);
  const h = new Float32Array(S * S);
  const fbm = (oct) => {
    const res = new Float32Array(S * S);
    let amp = 1, total = 0;
    for (const cells of oct) {
      const n = valueNoise(S, cells, r);
      for (let i = 0; i < res.length; i++) res[i] += (n[i] - 0.5) * amp;
      total += amp; amp *= 0.55;
    }
    for (let i = 0; i < res.length; i++) res[i] /= total;
    return res;
  };
  switch (kind) {
    case 'none': break;
    case 'wool': {
      const n = fbm([8, 32, 64, 128]);
      for (let i = 0; i < h.length; i++) h[i] = n[i] * 1.3 + (r() - 0.5) * 0.5;
      break;
    }
    case 'felt': {
      const n = fbm([16, 64, 128]);
      for (let i = 0; i < h.length; i++) h[i] = n[i] * 0.8 + (r() - 0.5) * 0.35;
      break;
    }
    case 'sheer': { // лён: тонкие нити по горизонтали и вертикали
      const n = fbm([8, 32]);
      const rowJ = Array.from({ length: S }, () => (r() - 0.5) * 0.8);
      const colJ = Array.from({ length: S }, () => (r() - 0.5) * 0.8);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const t = Math.sin(y * Math.PI / 2) * 0.35 + Math.sin(x * Math.PI / 2) * 0.35;
        h[y * S + x] = t + rowJ[y] * 0.35 + colJ[x] * 0.35 + n[y * S + x] * 0.6 + (r() - 0.5) * 0.2;
      }
      break;
    }
    case 'jacquard': { // узор-ромбики
      const n = fbm([16, 64]);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const u = (x % 32) - 16, v = (y % 32) - 16;
        const d = (Math.abs(u) + Math.abs(v)) / 16;
        const weave = ((x + y) % 4 < 2 ? 0.25 : -0.25) * (d < 0.85 ? 1 : 0.4);
        h[y * S + x] = weave + (d > 0.85 && d < 1 ? -0.6 : 0) + n[y * S + x] * 0.5;
      }
      break;
    }
    case 'leather': { // кожа: ячейки-трещинки
      const pts = Array.from({ length: 220 }, () => [r() * S, r() * S]);
      const n = fbm([8, 32, 96]);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        let d1 = 1e9, d2 = 1e9;
        for (const [px, py] of pts) {
          let dx = Math.abs(x - px), dy = Math.abs(y - py);
          dx = Math.min(dx, S - dx); dy = Math.min(dy, S - dy);
          const d = dx * dx + dy * dy;
          if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
        }
        const edge = Math.sqrt(d2) - Math.sqrt(d1);
        h[y * S + x] = (edge < 2.2 ? -0.9 : 0.25) + n[y * S + x] * 0.7;
      }
      break;
    }
    case 'leather2': { // зернистая кожа
      const n = fbm([16, 48, 128]);
      for (let i = 0; i < h.length; i++) h[i] = n[i] * 0.8;
      for (let k = 0; k < 2600; k++) {
        const cx = r() * S, cy = r() * S, rad = 1.5 + r() * 3;
        for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++) {
          const d = Math.hypot(x, y) / rad;
          if (d > 1) continue;
          const xx = (Math.floor(cx + x) + S) % S, yy = (Math.floor(cy + y) + S) % S;
          h[yy * S + xx] += (1 - d) * 0.5;
        }
      }
      break;
    }
    case 'wood': { // доски
      const n = fbm([4, 16, 64]);
      const plank = S / 4;
      for (let y = 0; y < S; y++) {
        const pi = Math.floor(y / plank);
        const shade = (rnd(pi * 7 + 3)() - 0.5) * 0.5;
        for (let x = 0; x < S; x++) {
          const g = Math.sin((y + n[y * S + x] * 40) * 0.35 + pi * 3) * 0.35;
          const seam = y % plank < 2 ? -1.2 : 0;
          h[y * S + x] = shade + g + n[y * S + x] * 0.6 + seam;
        }
      }
      break;
    }
    case 'cork': {
      const n = fbm([16, 64]);
      for (let i = 0; i < h.length; i++) h[i] = n[i] * 0.6 + (r() < 0.06 ? -0.9 * r() : 0) + (r() < 0.04 ? 0.6 * r() : 0);
      break;
    }
    case 'marble': {
      const n = fbm([2, 4, 8, 16, 32]);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const v = Math.sin((x * 0.02 + y * 0.012 + n[y * S + x] * 6) * Math.PI);
        h[y * S + x] = (Math.abs(v) < 0.06 ? -0.8 : 0) + Math.pow(Math.abs(v), 0.3) * 0.25 + n[y * S + x] * 0.3;
      }
      break;
    }
  }
  return h;
}

const hmCache = new Map();

/** Плитка текстуры, окрашенная в цвет */
export function backgroundTile(kind, color, strength = 1) {
  const key = kind + ':' + color + ':' + strength.toFixed(2);
  if (cache.has(key)) return cache.get(key);
  const S = 256;
  if (!hmCache.has(kind)) hmCache.set(kind, heightMap(kind, S));
  const h = hmCache.get(kind);
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  const img = g.createImageData(S, S);
  const [R, G, B] = hexToRgb(color);
  const amp = 46 * strength;
  for (let i = 0; i < S * S; i++) {
    // лёгкое рельефное освещение
    const x = i % S, y = (i / S) | 0;
    const hx = h[y * S + ((x + 1) % S)] - h[i], hy = h[((y + 1) % S) * S + x] - h[i];
    const v = h[i] * amp + (-hx - hy) * amp * 0.9;
    img.data[i * 4] = R + v; img.data[i * 4 + 1] = G + v; img.data[i * 4 + 2] = B + v; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  cache.set(key, c);
  if (cache.size > 40) cache.delete(cache.keys().next().value);
  return c;
}
