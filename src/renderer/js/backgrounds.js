// Procedural table surface textures (512x512 crisp heightmaps tinted to chosen color)

export const TEXTURES = {
  none: 'No texture',
  wool: 'Wool',
  felt: 'Felt',
  sheer: 'Linen',
  jacquard: 'Jacquard',
  leather: 'Leather',
  leather2: 'Leather 2',
  wood: 'Wood',
  cork: 'Cork',
  marble: 'Marble',
};

const DEFAULT_TILE_SIZE = 512;
const cache = new Map();

function rnd(seed) { let a = seed >>> 0; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }
function hexToRgb(h) {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
  const n = m ? parseInt(m[1], 16) : 0x555555;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Tileable value noise for organic procedural surfaces
function valueNoise(size, cells, r) {
  const g = new Float32Array((cells + 1) * (cells + 1));
  for (let i = 0; i < g.length; i++) g[i] = r();
  for (let i = 0; i <= cells; i++) { g[i * (cells + 1) + cells] = g[i * (cells + 1)]; g[cells * (cells + 1) + i] = g[i]; }
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells, iy = Math.floor(fy), ty = fy - iy, sy = ty * ty * (3 - 2 * ty);
    const row0 = iy * (cells + 1), row1 = row0 + (cells + 1);
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, ix = Math.floor(fx), tx = fx - ix, sx = tx * tx * (3 - 2 * tx);
      const a = g[row0 + ix], b = g[row0 + ix + 1];
      const c = g[row1 + ix], d = g[row1 + ix + 1];
      const ab = a + (b - a) * sx;
      const cd = c + (d - c) * sx;
      out[y * size + x] = ab + (cd - ab) * sy;
    }
  }
  return out;
}

// Height map centered around 0 (-1..1), scale-consistent across S = 256..2048
function heightMap(kind, S) {
  const r = rnd(17 + kind.length * 31);
  const h = new Float32Array(S * S);
  const k = S / 512;
  const hiOct = S >= 1024 ? [512] : [];
  const fbm = (oct) => {
    const res = new Float32Array(S * S);
    let amp = 1, total = 0;
    for (const cells of oct) {
      if (cells >= S) continue;
      const n = valueNoise(S, cells, r);
      for (let i = 0; i < res.length; i++) res[i] += (n[i] - 0.5) * amp;
      total += amp; amp *= 0.55;
    }
    if (total > 0) for (let i = 0; i < res.length; i++) res[i] /= total;
    return res;
  };
  switch (kind) {
    case 'none': break;
    case 'wool': {
      const n = fbm([8, 32, 64, 128, 256, ...hiOct]);
      for (let i = 0; i < h.length; i++) h[i] = n[i] * 1.3 + (r() - 0.5) * 0.38;
      break;
    }
    case 'felt': {
      const n = fbm([16, 64, 128, 256, ...hiOct]);
      for (let i = 0; i < h.length; i++) h[i] = n[i] * 0.8 + (r() - 0.5) * 0.28;
      break;
    }
    case 'sheer': {
      const n = fbm([8, 32, 128, ...hiOct]);
      const rowJ = Array.from({ length: 512 }, () => (r() - 0.5) * 0.75);
      const colJ = Array.from({ length: 512 }, () => (r() - 0.5) * 0.75);
      for (let y = 0; y < S; y++) {
        const py = y / k;
        const rj = rowJ[Math.floor(py) & 511];
        const sy = Math.sin(py * Math.PI / 4) * 0.35;
        for (let x = 0; x < S; x++) {
          const px = x / k;
          const t = sy + Math.sin(px * Math.PI / 4) * 0.35;
          h[y * S + x] = t + rj * 0.35 + colJ[Math.floor(px) & 511] * 0.35 + n[y * S + x] * 0.6 + (r() - 0.5) * 0.14;
        }
      }
      break;
    }
    case 'jacquard': {
      const n = fbm([16, 64, 128, ...hiOct]);
      for (let y = 0; y < S; y++) {
        const py = y / k;
        const v = (py % 64) - 32;
        for (let x = 0; x < S; x++) {
          const px = x / k;
          const u = (px % 64) - 32;
          const d = (Math.abs(u) + Math.abs(v)) / 32;
          const weave = (((px + py) % 6) < 3 ? 0.25 : -0.25) * (d < 0.85 ? 1 : 0.4);
          h[y * S + x] = weave + (d > 0.85 && d < 1 ? -0.6 : 0) + n[y * S + x] * 0.5;
        }
      }
      break;
    }
    case 'leather': {
      // Cell-accelerated periodic Voronoi for crisp leather grain at any resolution
      const G = 16, cell = S / G;
      const pts = new Float32Array(G * G * 2);
      for (let cy = 0; cy < G; cy++) for (let cx = 0; cx < G; cx++) {
        const idx = (cy * G + cx) * 2;
        pts[idx] = (cx + 0.1 + r() * 0.8) * cell;
        pts[idx + 1] = (cy + 0.1 + r() * 0.8) * cell;
      }
      const n = fbm([8, 32, 128, 256, ...hiOct]);
      const edgeW = 3.6 * k;
      for (let y = 0; y < S; y++) {
        const cy = Math.floor(y / cell);
        for (let x = 0; x < S; x++) {
          const cx = Math.floor(x / cell);
          let d1 = 1e9, d2 = 1e9;
          for (let oy = -1; oy <= 1; oy++) {
            const ny = (cy + oy + G) % G;
            for (let ox = -1; ox <= 1; ox++) {
              const nx = (cx + ox + G) % G;
              const idx = (ny * G + nx) * 2;
              let dx = Math.abs(x - pts[idx]), dy = Math.abs(y - pts[idx + 1]);
              if (dx > S * 0.5) dx = S - dx;
              if (dy > S * 0.5) dy = S - dy;
              const d = dx * dx + dy * dy;
              if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
            }
          }
          const edge = Math.sqrt(d2) - Math.sqrt(d1);
          h[y * S + x] = (edge < edgeW ? -0.85 : 0.25) + n[y * S + x] * 0.72;
        }
      }
      break;
    }
    case 'leather2': {
      const n = fbm([16, 48, 128, 256, ...hiOct]);
      for (let i = 0; i < h.length; i++) h[i] = n[i] * 0.8;
      for (let j = 0; j < 4200; j++) {
        const cx = r() * S, cy = r() * S, rad = (2.5 + r() * 5.5) * k;
        const ir = Math.ceil(rad);
        for (let y = -ir; y <= ir; y++) for (let x = -ir; x <= ir; x++) {
          const d = Math.hypot(x, y) / rad;
          if (d > 1) continue;
          const xx = (Math.floor(cx + x) + S) % S, yy = (Math.floor(cy + y) + S) % S;
          h[yy * S + xx] += (1 - d) * 0.48;
        }
      }
      break;
    }
    case 'wood': {
      const n = fbm([4, 16, 64, 192, ...hiOct]);
      const plank = S / 4;
      const seamW = 3 * k;
      for (let y = 0; y < S; y++) {
        const py = y / k;
        const pi = Math.floor(y / plank);
        const shade = (rnd(pi * 7 + 3)() - 0.5) * 0.5;
        const seam = (y % plank) < seamW ? -1.2 : 0;
        for (let x = 0; x < S; x++) {
          const g = Math.sin((py * 0.5 + n[y * S + x] * 40) * 0.35 + pi * 3) * 0.35;
          h[y * S + x] = shade + g + n[y * S + x] * 0.65 + seam;
        }
      }
      break;
    }
    case 'cork': {
      const n = fbm([16, 64, 192, ...hiOct]);
      for (let i = 0; i < h.length; i++) h[i] = n[i] * 0.65 + (r() < 0.05 ? -0.9 * r() : 0) + (r() < 0.035 ? 0.6 * r() : 0);
      break;
    }
    case 'marble': {
      const n = fbm([2, 4, 8, 16, 32, 96, ...hiOct]);
      for (let y = 0; y < S; y++) {
        const py = y / k;
        for (let x = 0; x < S; x++) {
          const px = x / k;
          const v = Math.sin((px * 0.01 + py * 0.006 + n[y * S + x] * 6) * Math.PI);
          h[y * S + x] = (Math.abs(v) < 0.06 ? -0.8 : 0) + Math.pow(Math.abs(v), 0.3) * 0.25 + n[y * S + x] * 0.3;
        }
      }
      break;
    }
  }
  return h;
}

const hmCache = new Map();

/** Crisp procedural surface tile tinted to `color` at resolution `size` (256..2048) */
export function backgroundTile(kind, color, strength = 1, size = DEFAULT_TILE_SIZE) {
  const S = Math.max(256, Math.min(2048, size | 0 || DEFAULT_TILE_SIZE));
  const key = kind + ':' + color + ':' + strength.toFixed(2) + ':' + S;
  if (cache.has(key)) return cache.get(key);
  const hmKey = kind + ':' + S;
  if (!hmCache.has(hmKey)) {
    if (hmCache.size > 16) hmCache.delete(hmCache.keys().next().value);
    hmCache.set(hmKey, heightMap(kind, S));
  }
  const h = hmCache.get(hmKey);
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  const img = g.createImageData(S, S);
  const [R, G, B] = hexToRgb(color);
  const amp = 46 * strength;
  const step = Math.max(1, Math.round(S / 512));
  for (let i = 0; i < S * S; i++) {
    const x = i % S, y = (i / S) | 0;
    const hx = h[y * S + ((x + step) % S)] - h[i], hy = h[((y + step) % S) * S + x] - h[i];
    let bevel = (-hx - hy) * 0.9;
    if (step > 1) {
      const fx = h[y * S + ((x + 1) % S)] - h[i], fy = h[((y + 1) % S) * S + x] - h[i];
      bevel = bevel * 0.65 + (-fx - fy) * 0.55;
    }
    const v = h[i] * amp + bevel * amp;
    img.data[i * 4] = R + v; img.data[i * 4 + 1] = G + v; img.data[i * 4 + 2] = B + v; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  cache.set(key, c);
  if (cache.size > 24) cache.delete(cache.keys().next().value);
  return c;
}

/** Neutral grey material-matched micro-grain tile for zoom-adaptive detail overlay (no macro seams) */
const detailTileCache = new Map();
export function backgroundDetailTile(kind, strength = 1) {
  const key = kind + ':' + strength.toFixed(2);
  if (detailTileCache.has(key)) return detailTileCache.get(key);
  const S = 512;
  const r = rnd(911 + kind.length * 53);
  const n1 = valueNoise(S, 64, r);
  const n2 = valueNoise(S, 192, r);
  const h = new Float32Array(S * S);
  const isWood = kind === 'wood';
  const isFabric = kind === 'sheer' || kind === 'jacquard';
  const isMineral = kind === 'marble';
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = y * S + x;
      let val = (n1[i] - 0.5) * 0.45 + (n2[i] - 0.5) * 0.55 + (r() - 0.5) * 0.25;
      if (isWood) {
        // Fine horizontal wood fiber micro-grain without plank seams
        val = (n1[y * S + ((x >> 2) % S)] - 0.5) * 0.7 + (n2[i] - 0.5) * 0.35 + (r() - 0.5) * 0.14;
      } else if (isFabric) {
        val = val * 0.75 + (Math.sin(x * Math.PI / 2) + Math.sin(y * Math.PI / 2)) * 0.16;
      } else if (isMineral) {
        val *= 0.45;
      }
      h[i] = val;
    }
  }
  const c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d');
  const img = g.createImageData(S, S);
  const amp = 42 * Math.min(1.2, strength * 0.9);
  for (let i = 0; i < S * S; i++) {
    const x = i % S, y = (i / S) | 0;
    const hx = h[y * S + ((x + 1) % S)] - h[i], hy = h[((y + 1) % S) * S + x] - h[i];
    const v = Math.max(-127, Math.min(127, Math.round(h[i] * amp + (-hx - hy) * amp * 0.85)));
    // Alpha-blended micro-relief (uses fast hardware source-over instead of costly overlay blend)
    const cVal = v >= 0 ? 255 : 0;
    img.data[i * 4] = cVal;
    img.data[i * 4 + 1] = cVal;
    img.data[i * 4 + 2] = cVal;
    img.data[i * 4 + 3] = Math.min(255, Math.abs(v) * 2);
  }
  g.putImageData(img, 0, 0);
  detailTileCache.set(key, c);
  if (detailTileCache.size > 12) detailTileCache.delete(detailTileCache.keys().next().value);
  return c;
}
