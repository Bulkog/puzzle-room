// Авто-раскладка и авто-сортировка по мини-столам

import { makeRng } from '../../shared/rng.js';

const pieceSize = (C) => Math.max(C.geo.pw, C.geo.ph);

// Разложить группы «полками» вокруг их общего центра
export function planSpread(C, gs) {
  const gap = pieceSize(C) * 0.3;
  const boxes = gs.map((g) => ({ g, b: C.groupWorldBox(g), c: C.groupCenter(g) }));
  let cx = 0, cy = 0, area = 0;
  for (const x of boxes) { cx += x.c.x; cy += x.c.y; area += (x.b.x1 - x.b.x0 + gap) * (x.b.y1 - x.b.y0 + gap); }
  cx /= boxes.length; cy /= boxes.length;
  boxes.sort((a, b) => (a.c.y - b.c.y) || (a.c.x - b.c.x));
  const maxW = Math.max(Math.sqrt(area) * 1.4, ...boxes.map((x) => x.b.x1 - x.b.x0));
  let x = 0, y = 0, rowH = 0, totalW = 0;
  const placed = [];
  for (const it of boxes) {
    const w = it.b.x1 - it.b.x0, h = it.b.y1 - it.b.y0;
    if (x > 0 && x + w > maxW) { x = 0; y += rowH + gap; rowH = 0; }
    placed.push({ it, x, y });
    x += w + gap; rowH = Math.max(rowH, h); totalW = Math.max(totalW, x);
  }
  const totalH = y + rowH;
  const ox = cx - totalW / 2, oy = cy - totalH / 2;
  return placed.map(({ it, x, y }) => ({
    gid: it.g.id,
    x: it.g.x + (ox + x - it.b.x0),
    y: it.g.y + (oy + y - it.b.y0),
  }));
}

// Сетка одинаковых ячеек (для отдельных кусочков)
function gridAt(C, gs, startX, startY, centered = false) {
  const cell = pieceSize(C) * 1.5;
  const cols = Math.max(1, Math.ceil(Math.sqrt(gs.length * 1.6)));
  const rows = Math.ceil(gs.length / cols);
  if (centered) { startX -= (cols * cell) / 2; startY -= (rows * cell) / 2; }
  return gs.map((g, i) => {
    const c = C.groupCenter(g);
    const tx = startX + ((i % cols) + 0.5) * cell;
    const ty = startY + (Math.floor(i / cols) + 0.5) * cell;
    return { gid: g.id, x: g.x + tx - c.x, y: g.y + ty - c.y, rot: g.rot };
  });
}

// Разложить отдельные кусочки ровной сеткой. На главном столе — вокруг зоны сборки,
// не задевая уже собранные части; на мини-столе — сеткой по центру.
export function planGrid(C, singles, table) {
  const size = pieceSize(C);
  const order = [...singles].sort((a, b) => {
    const ca = C.groupCenter(a), cb = C.groupCenter(b);
    return (ca.y - cb.y) || (ca.x - cb.x);
  });
  const B = C.board;
  if (table !== 'main' || !B) return gridAt(C, order, 0, 0, true);
  const singleIds = new Set(singles.map((g) => g.id));
  const blockers = [];
  for (const g of Object.values(C.state.groups)) {
    if (g.table !== table || singleIds.has(g.id)) continue;
    const b = C.groupWorldBox(g);
    blockers.push({ x0: b.x0 - size * 0.3, y0: b.y0 - size * 0.3, x1: b.x1 + size * 0.3, y1: b.y1 + size * 0.3 });
  }
  const A = C.assembly;
  blockers.push({ x0: A.x0 - size * 0.5, y0: A.y0 - size * 0.5, x1: A.x1 + size * 0.5, y1: A.y1 + size * 0.5 });
  let cell = size * 1.45, slots = [];
  for (let k = 0; k < 30; k++) {
    slots = [];
    const nx = Math.floor((B.x1 - B.x0 - size) / cell), ny = Math.floor((B.y1 - B.y0 - size) / cell);
    const ox = (B.x0 + B.x1) / 2 - (nx * cell) / 2, oy = (B.y0 + B.y1) / 2 - (ny * cell) / 2;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x0 = ox + i * cell, y0 = oy + j * cell, x1 = x0 + cell, y1 = y0 + cell;
      if (blockers.some((r) => x1 > r.x0 && x0 < r.x1 && y1 > r.y0 && y0 < r.y1)) continue;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const d = Math.max(Math.max(A.x0 - cx, 0, cx - A.x1), Math.max(A.y0 - cy, 0, cy - A.y1));
      slots.push({ x: cx, y: cy, d });
    }
    if (slots.length >= order.length || cell < size * 1.08) break;
    cell *= 0.95;
  }
  slots.sort((a, b) => a.d - b.d);
  slots = slots.slice(0, order.length).sort((a, b) => (a.y - b.y) || (a.x - b.x));
  return order.map((g, i) => {
    const s = slots[i] || { x: B.x0 + size, y: B.y0 + size };
    const c = C.groupCenter(g);
    return { gid: g.id, x: g.x + s.x - c.x, y: g.y + s.y - c.y };
  });
}

// Раздвинуть группы (масштаб f) и растолкать, чтобы не лежали друг на друге
export function relaxApart(C, gs, f = 1.1, iters = 6) {
  const items = gs.map((g) => {
    const b = C.groupWorldBox(g, g, false);
    const c = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
    return { g, c, x: c.x, y: c.y, r: Math.max(b.x1 - b.x0, b.y1 - b.y0) * 0.62 };
  });
  const cx = items.reduce((a, it) => a + it.x, 0) / items.length, cy = items.reduce((a, it) => a + it.y, 0) / items.length;
  for (const it of items) { it.x = cx + (it.x - cx) * f; it.y = cy + (it.y - cy) * f; }
  if (f >= 1) {
    const n = Math.min(items.length, 600);
    for (let k = 0; k < iters; k++) {
      let moved = false;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const a = items[i], b = items[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        const min = a.r + b.r;
        const d2 = dx * dx + dy * dy;
        if (d2 >= min * min) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-3) { const ang = Math.random() * Math.PI * 2; dx = Math.cos(ang); dy = Math.sin(ang); d = 1; }
        const push = (min - d) / 2 * 0.8;
        a.x -= dx / d * push; a.y -= dy / d * push;
        b.x += dx / d * push; b.y += dy / d * push;
        moved = true;
      }
      if (!moved) break;
    }
  }
  return items.map((it) => ({ gid: it.g.id, x: it.g.x + it.x - it.c.x, y: it.g.y + it.y - it.c.y }));
}

// ---------- цвета ----------
let colorCache = null;
function pieceColors(C) {
  if (colorCache && colorCache.key === C.geoKey) return colorCache.colors;
  const maxSide = 600;
  const s = Math.min(1, maxSide / Math.max(C.geo.width, C.geo.height));
  const w = Math.max(1, Math.round(C.geo.width * s)), h = Math.max(1, Math.round(C.geo.height * s));
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(C.image, 0, 0, w, h);
  const data = g.getImageData(0, 0, w, h).data;
  const colors = C.geo.pieces.map((p) => {
    const x0 = Math.max(0, Math.floor(p.core.x0 * s)), x1 = Math.min(w, Math.ceil(p.core.x1 * s));
    const y0 = Math.max(0, Math.floor(p.core.y0 * s)), y1 = Math.min(h, Math.ceil(p.core.y1 * s));
    let r = 0, gg = 0, b = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 4; r += data[i]; gg += data[i + 1]; b += data[i + 2]; n++;
    }
    n = n || 1;
    return [r / n, gg / n, b / n];
  });
  colorCache = { key: C.geoKey, colors };
  return colors;
}

function toLab([r, g, b]) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const R = lin(r), G = lin(g), B = lin(b);
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

function kmeans(points, k, seed) {
  const rng = makeRng(seed);
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const cents = [points[Math.floor(rng.next() * points.length)].slice()];
  while (cents.length < k) {
    const ds = points.map((p) => Math.min(...cents.map((c) => d2(p, c))));
    const sum = ds.reduce((a, b) => a + b, 0) || 1;
    let r = rng.next() * sum, i = 0;
    while (i < ds.length - 1 && (r -= ds[i]) > 0) i++;
    cents.push(points[i].slice());
  }
  let assign = new Array(points.length).fill(0);
  for (let it = 0; it < 20; it++) {
    assign = points.map((p) => { let best = 0, bd = Infinity; cents.forEach((c, j) => { const d = d2(p, c); if (d < bd) { bd = d; best = j; } }); return best; });
    for (let j = 0; j < k; j++) {
      const mem = points.filter((_, i) => assign[i] === j);
      if (mem.length) cents[j] = [0, 1, 2].map((q) => mem.reduce((a, p) => a + p[q], 0) / mem.length);
    }
  }
  return { assign, cents };
}

function colorName(lab) {
  const [L, a, b] = lab;
  const chroma = Math.hypot(a, b);
  if (chroma < 11) return L > 82 ? 'Белые' : L < 22 ? 'Чёрные' : L > 60 ? 'Светло-серые' : L < 38 ? 'Тёмно-серые' : 'Серые';
  let h = (Math.atan2(b, a) * 180) / Math.PI; if (h < 0) h += 360;
  let n;
  if (h < 22 || h >= 345) n = 'розово-красные';
  else if (h < 48) n = 'красные';
  else if (h < 68) n = 'оранжевые';
  else if (h < 100) n = 'жёлтые';
  else if (h < 160) n = 'зелёные';
  else if (h < 205) n = 'бирюзовые';
  else if (h < 250) n = 'голубые';
  else if (h < 290) n = 'синие';
  else if (h < 320) n = 'фиолетовые';
  else n = 'розовые';
  if (L < 32) n = 'тёмно-' + n; else if (L > 78) n = 'светло-' + n;
  if (L < 45 && chroma < 25 && h > 40 && h < 100) n = 'коричневые';
  return n[0].toUpperCase() + n.slice(1);
}

const hex = (c) => '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');

/**
 * План сортировки отдельных кусочков текущего стола по новым мини-столам.
 */
export async function planSort(C, game, table, mode, param) {
  const all = game.sortedGroups(table).filter((g) => g.pieces.length === 1 && !g.locked && !(g.heldBy && g.heldBy !== C.you));
  const singles = all.filter((g) => !g.flipped);
  const skipped = all.length - singles.length;
  const buckets = new Map(); // key -> {name,color,marker,groups:[]}
  const add = (key, meta, g) => { if (!buckets.has(key)) buckets.set(key, { ...meta, groups: [] }); buckets.get(key).groups.push(g); };

  if (mode === 'edges') {
    for (const g of singles) {
      const p = C.geo.pieces[g.pieces[0]];
      if (p.border) add('edge', { name: 'Края и углы', color: '#e0a030', marker: 'edge', order: 0 }, g);
      else add('mid', { name: 'Середина', color: '#4a7bd0', marker: 'middle', order: 1 }, g);
    }
    // углы — первыми
    const e = buckets.get('edge');
    if (e) e.groups.sort((a, b) => (C.geo.pieces[b.pieces[0]].corner ? 1 : 0) - (C.geo.pieces[a.pieces[0]].corner ? 1 : 0));
  } else if (mode === 'shape') {
    const names = ['Без ушек', '1 ушко', '2 ушка', '3 ушка', '4 ушка'];
    const colors = ['#888888', '#3fb39c', '#4a7bd0', '#8a63d2', '#cf5fb0'];
    for (const g of singles) {
      const p = C.geo.pieces[g.pieces[0]];
      const outs = p.tabs.filter((t) => t === 1).length;
      add('o' + outs, { name: names[outs], color: colors[outs], marker: 'none', order: outs }, g);
    }
  } else if (mode === 'color' && C.state.tables.some((t) => t.parent === table && t.sortKey?.startsWith('color:'))) {
    // столы по цвету уже есть — раскладываем оставшиеся по ближайшему цвету
    const cols = pieceColors(C);
    const ts = C.state.tables.filter((t) => t.parent === table && t.sortKey?.startsWith('color:'));
    const tl = ts.map((t) => toLab([1, 3, 5].map((q) => parseInt(t.color.slice(q, q + 2), 16))));
    for (const g of singles) {
      const L = toLab(cols[g.pieces[0]]);
      let bi = 0, bd = Infinity;
      tl.forEach((x, i) => { const d = (x[0] - L[0]) ** 2 + (x[1] - L[1]) ** 2 + (x[2] - L[2]) ** 2; if (d < bd) { bd = d; bi = i; } });
      add(ts[bi].sortKey.slice(6), { name: ts[bi].name, color: ts[bi].color, marker: 'circle', order: bi }, g);
    }
  } else if (mode === 'color') {
    if (singles.length < 2) return { tables: [], items: [], skipped };
    const k = Math.min(param || 4, singles.length);
    const cols = pieceColors(C);
    const labs = singles.map((g) => toLab(cols[g.pieces[0]]));
    const { assign } = kmeans(labs, k, 'sort:' + singles.length);
    const groupsBy = new Map();
    singles.forEach((g, i) => { if (!groupsBy.has(assign[i])) groupsBy.set(assign[i], []); groupsBy.get(assign[i]).push(g); });
    const used = new Map();
    for (const [j, gs] of groupsBy) {
      const rgb = [0, 1, 2].map((q) => gs.reduce((a, g) => a + cols[g.pieces[0]][q], 0) / gs.length);
      const lab = toLab(rgb);
      let name = colorName(lab);
      const n = (used.get(name) || 0) + 1; used.set(name, n);
      if (n > 1) name += ' ' + n;
      add('c' + j, { name, color: hex(rgb), marker: 'circle', order: lab[0] * -1 }, ...[gs[0]]);
      buckets.get('c' + j).groups = gs;
    }
  }

  // Повторная сортировка того же вида кладёт кусочки на уже созданные столы (под ними), а не создаёт новые
  const tables = [], items = [], reused = [];
  const children = C.state.tables.filter((t) => t.parent === table && !t.pocket);
  const findExisting = (key, b) => children.find((t) => t.sortKey === mode + ':' + key)
    || children.find((t) => !t.sortKey && t.name === b.name);
  const cell = pieceSize(C) * 1.5;
  const list = [...buckets.entries()].sort((a, b) => a[1].order - b[1].order);
  list.forEach(([key, b], i) => {
    const ex = findExisting(key, b);
    if (ex) {
      const bb = C.tableBounds(ex.id);
      const at = bb ? gridAt(C, b.groups, bb.x0, bb.y1 + cell * 0.4) : gridAt(C, b.groups, 0, 0, true);
      for (const it of at) items.push({ ...it, table: ex.id });
      reused.push(ex.id);
      return;
    }
    const tmp = 'tmp' + i;
    tables.push({ tmp, name: b.name, color: b.color, marker: b.marker, parent: table, sortKey: mode + ':' + key });
    for (const it of gridAt(C, b.groups, 0, 0, true)) items.push({ ...it, table: tmp });
  });
  return { tables, items, skipped, reused, openFirst: true };
}
