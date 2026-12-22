// Auto-arranging and auto-sorting into mini-tables

import { makeRng } from '../../shared/rng.js';

const pieceSize = (C) => Math.max(C.geo.pw, C.geo.ph);

/**
 * Pure ESM 2D bin packer (potpack algorithm).
 * Mutates each item `{ w, h }` to add `{ x, y }` and returns `{ w, h, fill }`.
 */
export function potpack(boxes, startWidth = 0) {
  let area = 0, maxWidth = 0;
  for (const box of boxes) {
    area += box.w * box.h;
    if (box.w > maxWidth) maxWidth = box.w;
  }
  const sorted = [...boxes].sort((a, b) => (b.h - a.h) || (b.w - a.w));
  const initW = Math.max(startWidth || Math.ceil(Math.sqrt(area / 0.95)), maxWidth);
  const spaces = [{ x: 0, y: 0, w: initW, h: Infinity }];
  let width = 0, height = 0;

  for (const box of sorted) {
    for (let i = spaces.length - 1; i >= 0; i--) {
      const space = spaces[i];
      if (box.w > space.w || box.h > space.h) continue;
      box.x = space.x;
      box.y = space.y;
      height = Math.max(height, box.y + box.h);
      width = Math.max(width, box.x + box.w);

      if (box.w === space.w && box.h === space.h) {
        const last = spaces.pop();
        if (i < spaces.length) spaces[i] = last;
      } else if (box.h === space.h) {
        space.x += box.w;
        space.w -= box.w;
      } else if (box.w === space.w) {
        space.y += box.h;
        space.h -= box.h;
      } else {
        spaces.push({ x: space.x + box.w, y: space.y, w: space.w - box.w, h: box.h });
        space.y += box.h;
        space.h -= box.h;
      }
      break;
    }
  }
  return { w: width, h: height, fill: area / Math.max(1, width * height) };
}

/**
 * Standard O(n^2 * m) Kuhn-Munkres (Hungarian) algorithm for minimum-cost assignment.
 * `cost` is an n x m matrix (n <= m). Returns Int32Array of length n: row i -> col res[i].
 */
export function munkres(cost) {
  const n = cost.length;
  if (!n) return new Int32Array(0);
  const m = cost[0].length;
  const u = new Float64Array(n + 1);
  const v = new Float64Array(m + 1);
  const p = new Int32Array(m + 1);
  const way = new Int32Array(m + 1);
  const minv = new Float64Array(m + 1);
  const used = new Uint8Array(m + 1);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    minv.fill(Infinity);
    used.fill(0);
    const row = cost[i - 1];
    do {
      used[j0] = 1;
      const i0 = p[j0];
      const curRow = i0 === i ? row : cost[i0 - 1];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = curRow[j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; }
        else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const ans = new Int32Array(n);
  for (let j = 1; j <= m; j++) {
    if (p[j] > 0) ans[p[j] - 1] = j - 1;
  }
  return ans;
}

/**
 * Two-stage optimal cluster & piece grid layout:
 * 1. Estimates natural cluster aspect ratio and packs multi-piece clusters via 2D bin packing (potpack).
 * 2. Assigns single pieces to free grid cells using Kuhn-Munkres minimum Euclidean distance
 *    (falling back to greedy nearest-cell for selections > 250 pieces).
 */
export function planSpread(C, gs) {
  if (!gs.length) return [];
  if (gs.length === 1) return [{ gid: gs[0].id, x: gs[0].x, y: gs[0].y }];

  const cellSize = pieceSize(C) * 1.55;
  const info = gs.map((g) => ({ g, b: C.groupWorldBox(g), c: C.groupCenter(g) }));

  // 1. Average center and natural aspect ratio via standard deviations
  let avgX = 0, avgY = 0;
  for (const it of info) { avgX += it.c.x; avgY += it.c.y; }
  avgX /= info.length; avgY /= info.length;
  let varX = 0, varY = 0;
  for (const it of info) {
    const dx = it.c.x - avgX, dy = it.c.y - avgY;
    varX += dx * dx; varY += dy * dy;
  }
  const stdX = Math.sqrt(varX / info.length);
  const stdY = Math.sqrt(varY / info.length);
  const aspectRatio = (stdX < 1 && stdY < 1) ? 0.5 : Math.max(0.2, Math.min(5, stdY / Math.max(0.001, stdX)));

  // 2. Quantize group bounding boxes into integer grid cells and pack with potpack
  const items = info.map((it) => {
    const gw = it.b.x1 - it.b.x0, gh = it.b.y1 - it.b.y0;
    const w = it.g.pieces.length > 1 ? Math.max(1, Math.ceil(gw / cellSize)) : 1;
    const h = it.g.pieces.length > 1 ? Math.max(1, Math.ceil(gh / cellSize)) : 1;
    return { it, w, h, x: 0, y: 0 };
  });

  let totalArea = 0, maxItemW = 1;
  for (const box of items) { totalArea += box.w * box.h; if (box.w > maxItemW) maxItemW = box.w; }

  const B = C.board;
  const pad = pieceSize(C) * 0.5;
  const boardMaxCols = B ? Math.max(maxItemW, Math.floor((B.x1 - B.x0 - pad * 2) / cellSize)) : 1000;
  const boardMaxRows = B ? Math.max(1, Math.floor((B.y1 - B.y0 - pad * 2) / cellSize)) : 1000;

  let targetW = Math.max(maxItemW, Math.min(boardMaxCols, Math.round(Math.sqrt(totalArea / aspectRatio))));
  let packed = potpack(items, targetW);
  while (packed.h > boardMaxRows && targetW < boardMaxCols) {
    targetW++;
    packed = potpack(items, targetW);
  }

  const gridW = packed.w * cellSize;
  const gridH = packed.h * cellSize;
  let gridX = avgX - gridW * 0.5;
  let gridY = avgY - gridH * 0.5;
  if (B) {
    const minX = B.x0 + pad, maxX = Math.max(minX, B.x1 - pad - gridW);
    const minY = B.y0 + pad, maxY = Math.max(minY, B.y1 - pad - gridH);
    gridX = Math.max(minX, Math.min(maxX, gridX));
    gridY = Math.max(minY, Math.min(maxY, gridY));
  }

  // Place multi-piece clusters directly into their packed rectangles; track occupied grid cells
  const occupied = new Uint8Array(packed.w * packed.h);
  const out = [];
  const singles = [];
  for (const box of items) {
    if (box.it.g.pieces.length > 1) {
      for (let dy = 0; dy < box.h; dy++) {
        for (let dx = 0; dx < box.w; dx++) {
          const idx = (box.y + dy) * packed.w + (box.x + dx);
          if (idx >= 0 && idx < occupied.length) occupied[idx] = 1;
        }
      }
      const tx = gridX + (box.x + box.w * 0.5) * cellSize;
      const ty = gridY + (box.y + box.h * 0.5) * cellSize;
      const bcx = (box.it.b.x0 + box.it.b.x1) * 0.5;
      const bcy = (box.it.b.y0 + box.it.b.y1) * 0.5;
      out.push({ gid: box.it.g.id, x: box.it.g.x + tx - bcx, y: box.it.g.y + ty - bcy });
    } else {
      singles.push(box.it);
    }
  }

  // 3. Collect all free 1x1 cells inside the packed rectangle
  const freeCells = [];
  for (let r = 0; r < packed.h; r++) {
    for (let c = 0; c < packed.w; c++) {
      if (!occupied[r * packed.w + c]) {
        freeCells.push({ x: gridX + (c + 0.5) * cellSize, y: gridY + (r + 0.5) * cellSize });
      }
    }
  }

  if (singles.length > 0 && freeCells.length >= singles.length) {
    if (singles.length <= 250 && freeCells.length <= 320) {
      // Exact minimum-distance bipartite matching (Hungarian / Kuhn-Munkres)
      const cost = singles.map((s) =>
        freeCells.map((cell) => Math.hypot(s.c.x - cell.x, s.c.y - cell.y))
      );
      const assign = munkres(cost);
      for (let i = 0; i < singles.length; i++) {
        const s = singles[i];
        const cell = freeCells[assign[i]];
        out.push({ gid: s.g.id, x: s.g.x + cell.x - s.c.x, y: s.g.y + cell.y - s.c.y });
      }
    } else {
      // Fast greedy nearest-cell fallback for very large selections (> 250 pieces)
      const taken = new Uint8Array(freeCells.length);
      for (const s of singles) {
        let best = -1, bestD = Infinity;
        for (let j = 0; j < freeCells.length; j++) {
          if (taken[j]) continue;
          const dx = s.c.x - freeCells[j].x, dy = s.c.y - freeCells[j].y;
          const d = dx * dx + dy * dy;
          if (d < bestD) { bestD = d; best = j; }
        }
        if (best >= 0) {
          taken[best] = 1;
          const cell = freeCells[best];
          out.push({ gid: s.g.id, x: s.g.x + cell.x - s.c.x, y: s.g.y + cell.y - s.c.y });
        }
      }
    }
  }

  return out;
}

/**
 * Pulls selected groups smoothly toward their bounding-box midpoint, clamped to board bounds.
 */
export function planPack(C, gs, factor = 0.45) {
  if (gs.length < 2) return [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const info = gs.map((g) => {
    const b = C.groupWorldBox(g), c = C.groupCenter(g);
    if (b.x0 < x0) x0 = b.x0; if (b.y0 < y0) y0 = b.y0;
    if (b.x1 > x1) x1 = b.x1; if (b.y1 > y1) y1 = b.y1;
    return { g, c };
  });
  const mx = (x0 + x1) * 0.5, my = (y0 + y1) * 0.5;
  const B = C.board, pad = Math.min(C.geo.pw, C.geo.ph) * 0.3;
  return info.map(({ g, c }) => {
    let tx = c.x + (mx - c.x) * factor;
    let ty = c.y + (my - c.y) * factor;
    if (B) {
      tx = Math.max(B.x0 + pad, Math.min(B.x1 - pad, tx));
      ty = Math.max(B.y0 + pad, Math.min(B.y1 - pad, ty));
    }
    return { gid: g.id, x: g.x + tx - c.x, y: g.y + ty - c.y };
  });
}

/**
 * Inverse-quartic repulsion spread for overlapping pieces with deterministic seeded jitter.
 */
export function planRepel(C, gs, seed = 'repel') {
  if (gs.length < 2) return [];
  const cell = pieceSize(C) * 1.55;
  const cellSq = cell * cell;
  const rng = makeRng(seed);
  const pts = gs.map((g) => ({ g, c: C.groupCenter(g), dx: 0, dy: 0 }));
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      let rx = pts[i].c.x - pts[j].c.x;
      let ry = pts[i].c.y - pts[j].c.y;
      let d2 = rx * rx + ry * ry;
      if (d2 >= cellSq) continue;
      if (d2 < 1e-2) {
        const ang = rng.next() * Math.PI * 2;
        rx = Math.cos(ang) * 2; ry = Math.sin(ang) * 2;
        d2 = 4;
      }
      const force = Math.min(cell * 0.65, (cellSq * cell * 0.08) / (d2 * d2));
      const invD = 1 / Math.sqrt(d2);
      const fx = rx * invD * force, fy = ry * invD * force;
      pts[i].dx += fx; pts[i].dy += fy;
      pts[j].dx -= fx; pts[j].dy -= fy;
    }
  }
  const B = C.board, pad = Math.min(C.geo.pw, C.geo.ph) * 0.3;
  return pts.map(({ g, c, dx, dy }) => {
    let tx = c.x + dx, ty = c.y + dy;
    if (B) {
      tx = Math.max(B.x0 + pad, Math.min(B.x1 - pad, tx));
      ty = Math.max(B.y0 + pad, Math.min(B.y1 - pad, ty));
    }
    return { gid: g.id, x: g.x + tx - c.x, y: g.y + ty - c.y };
  });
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

// Разложить отдельные кусочки ровной сеткой. На главном столе - вокруг зоны сборки,
// не задевая уже собранные части; на мини-столе - сеткой по центру.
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
  if (chroma < 11) return L > 82 ? 'White' : L < 22 ? 'Black' : L > 60 ? 'Light grey' : L < 38 ? 'Dark grey' : 'Grey';
  let h = (Math.atan2(b, a) * 180) / Math.PI; if (h < 0) h += 360;
  let n;
  if (h < 22 || h >= 345) n = 'pink-red';
  else if (h < 48) n = 'red';
  else if (h < 68) n = 'orange';
  else if (h < 100) n = 'yellow';
  else if (h < 160) n = 'green';
  else if (h < 205) n = 'turquoise';
  else if (h < 250) n = 'light blue';
  else if (h < 290) n = 'blue';
  else if (h < 320) n = 'purple';
  else n = 'pink';
  if (L < 32) n = 'dark ' + n; else if (L > 78) n = 'light ' + n;
  if (L < 45 && chroma < 25 && h > 40 && h < 100) n = 'brown';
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
      if (p.border) add('edge', { name: 'Edges and corners', color: '#e0a030', marker: 'edge', order: 0 }, g);
      else add('mid', { name: 'Middle', color: '#4a7bd0', marker: 'middle', order: 1 }, g);
    }
    // углы - первыми
    const e = buckets.get('edge');
    if (e) e.groups.sort((a, b) => (C.geo.pieces[b.pieces[0]].corner ? 1 : 0) - (C.geo.pieces[a.pieces[0]].corner ? 1 : 0));
  } else if (mode === 'shape') {
    const names = ['No tabs', '1 tab', '2 tabs', '3 tabs', '4 tabs'];
    const colors = ['#888888', '#3fb39c', '#4a7bd0', '#8a63d2', '#cf5fb0'];
    for (const g of singles) {
      const p = C.geo.pieces[g.pieces[0]];
      const outs = p.tabs.filter((t) => t === 1).length;
      add('o' + outs, { name: names[outs], color: colors[outs], marker: 'none', order: outs }, g);
    }
  } else if (mode === 'color' && C.state.tables.some((t) => t.parent === table && t.sortKey?.startsWith('color:'))) {
    // столы по цвету уже есть - раскладываем оставшиеся по ближайшему цвету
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
