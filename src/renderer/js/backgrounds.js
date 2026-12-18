// Фоны стола (рисуются процедурно)

export const BACKGROUNDS = {
  wood: 'Дерево',
  felt: 'Зелёное сукно',
  blue: 'Синее сукно',
  dark: 'Тёмный',
  slate: 'Графит',
  light: 'Светлый',
  custom: 'Свой цвет',
};

const cache = new Map();

function rnd(seed) { let a = seed; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }

function noiseTile(base, amount, size = 256, seed = 7) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = base; g.fillRect(0, 0, size, size);
  const img = g.getImageData(0, 0, size, size);
  const r = rnd(seed);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * amount;
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
  return c;
}

function woodTile() {
  const W = 1024, Hh = 512;
  const c = document.createElement('canvas'); c.width = W; c.height = Hh;
  const g = c.getContext('2d');
  const r = rnd(42);
  g.fillStyle = '#6b4a2f'; g.fillRect(0, 0, W, Hh);
  const plank = 128;
  for (let y = 0; y < Hh; y += plank) {
    const shade = (r() - 0.5) * 24;
    g.fillStyle = `rgb(${107 + shade},${74 + shade * 0.8},${47 + shade * 0.6})`;
    g.fillRect(0, y, W, plank);
    for (let i = 0; i < 60; i++) {
      const yy = y + r() * plank;
      g.strokeStyle = `rgba(${r() < 0.5 ? '40,25,12' : '150,110,70'},${0.08 + r() * 0.12})`;
      g.lineWidth = 0.5 + r() * 2;
      g.beginPath();
      g.moveTo(0, yy);
      for (let x = 0; x <= W; x += 64) g.lineTo(x, yy + Math.sin(x / (80 + r() * 60) + i) * 2.5);
      g.stroke();
    }
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(0, y, W, 2);
    g.fillStyle = 'rgba(255,255,255,0.05)'; g.fillRect(0, y + 2, W, 1);
  }
  return c;
}

export function backgroundTile(kind, custom) {
  const key = kind + ':' + (kind === 'custom' ? custom : '');
  if (cache.has(key)) return cache.get(key);
  let tile;
  switch (kind) {
    case 'wood': tile = woodTile(); break;
    case 'felt': tile = noiseTile('#2f5a3c', 18); break;
    case 'blue': tile = noiseTile('#28466a', 18); break;
    case 'dark': tile = noiseTile('#232323', 10); break;
    case 'slate': tile = noiseTile('#3b4148', 12); break;
    case 'light': tile = noiseTile('#d8d2c6', 10); break;
    default: tile = noiseTile(custom || '#3a4a3a', 12); break;
  }
  cache.set(key, tile);
  return tile;
}
