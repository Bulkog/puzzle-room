// Геометрия нарезки пазла.
// Всё считается в координатах исходной картинки (пиксели изображения).
// Кусочки НЕ имеют «своего места на столе»: позиция группы — это лишь то,
// где на столе оказался угол картинки (0,0). Два кусочка подходят друг другу,
// только если их группы стоят в одной и той же системе координат.

import { makeRng } from './rng.js';

// Уровни «хаотичности» резьбы. Чем выше — тем меньше кусочки похожи друг на друга.
export const CUT_STYLES = [
  { id: 0, name: 'Ровная', desc: 'Все ключи одинаковые, сетка идеально ровная' },
  { id: 1, name: 'Классическая', desc: 'Как обычный магазинный пазл: лёгкие отличия' },
  { id: 2, name: 'Живая', desc: 'Заметно разные ключи и чуть кривая сетка' },
  { id: 3, name: 'Хаотичная', desc: 'Ключи разных размеров и форм, кусочки разного размера' },
  { id: 4, name: 'Безумная', desc: 'Максимальный разброс: почти нет похожих кусочков' },
];

const CHAOS = [
  //  j: волнистость края, tVar: разброс размера ключа, b: смещение ключа вдоль края,
  //  d: перекос шейки, head: ширина головки, height: высота ключа, vj: сдвиг узлов сетки
  { j: 0.0, tVar: 0.0, b: 0.0, d: 0.0, head: 0.0, height: 0.0, vj: 0.0 },
  { j: 0.015, tVar: 0.008, b: 0.03, d: 0.015, head: 0.06, height: 0.06, vj: 0.025 },
  { j: 0.035, tVar: 0.015, b: 0.07, d: 0.035, head: 0.14, height: 0.13, vj: 0.06 },
  { j: 0.055, tVar: 0.022, b: 0.11, d: 0.055, head: 0.24, height: 0.2, vj: 0.1 },
  { j: 0.075, tVar: 0.028, b: 0.14, d: 0.075, head: 0.32, height: 0.28, vj: 0.15 },
];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Подбирает число колонок/строк под желаемое количество кусочков
export function gridFor(targetCount, width, height) {
  const aspect = width / height;
  let best = null;
  for (let cols = 2; cols <= 200; cols++) {
    const rows = Math.max(2, Math.round(cols / aspect));
    const count = cols * rows;
    const pieceAspect = width / cols / (height / rows);
    const score = Math.abs(Math.log(count / targetCount)) * 3 + Math.abs(Math.log(pieceAspect));
    if (!best || score < best.score) best = { cols, rows, score };
  }
  return { cols: best.cols, rows: best.rows };
}

/**
 * Сетка под ТОЧНОЕ число кусочков. Картинку можно обрезать, а кусочки могут быть
 * чуть прямоугольными (соотношение сторон 0.8…1.25).
 * Возвращает { cols, rows, count, exact, aspect } — aspect = нужное соотношение сторон обрезки.
 */
export function chooseGrid(target, imgW, imgH) {
  const N = Math.max(2, Math.round(target));
  const A = imgW / imgH;
  const evalCount = (n) => {
    let best = null;
    for (let c = 1; c <= n; c++) {
      if (n % c) continue;
      const r = n / c;
      if (c < 2 && n > 3) continue;
      if (r < 2 && n > 3) continue;
      const g = c / r;
      const lo = g * 0.8, hi = g * 1.25;
      const aspect = Math.max(lo, Math.min(hi, A));
      const loss = 1 - Math.min(A, aspect) / Math.max(A, aspect); // доля обрезаемой картинки
      const pieceAspect = aspect / g;
      const score = loss + Math.abs(Math.log(pieceAspect)) * 0.15;
      if (!best || score < best.score) best = { cols: c, rows: r, count: n, aspect, loss, score };
    }
    return best;
  };
  const exact = evalCount(N);
  if (exact && exact.loss <= 0.3) return { ...exact, exact: true };
  // ровно N красиво не делится (например, простое число) — ищем ближайшее
  let best = exact;
  const span = Math.max(3, Math.round(N * 0.06));
  for (let d = 1; d <= span; d++) {
    for (const n of [N - d, N + d]) {
      if (n < 2) continue;
      const e = evalCount(n);
      if (e && e.loss <= 0.15 && (!best || best.loss > 0.3 || Math.abs(n - N) < Math.abs(best.count - N))) { best = e; }
    }
    if (best && best.loss <= 0.15) break;
  }
  return { ...best, exact: best.count === N };
}

// Кривая одного края в локальных координатах (l — вдоль края 0..1, w — поперёк, в долях длины).
// Форма ключа — классическая (по мотивам генератора Draradech), с дополнительными параметрами.
function knobPoints(p) {
  const { t, a, b, c, d, e, hw, hh, nw } = p;
  return [
    [0, 0],
    [0.2, a], [0.5 + b + d, -t * nw + c], [0.5 - t * nw + b, t + c],
    [0.5 - 2 * t * hw + b - d, 3 * t * hh + c], [0.5 + 2 * t * hw + b - d, 3 * t * hh + c], [0.5 + t * nw + b, t + c],
    [0.5 + b + d, -t * nw + c], [0.8, e], [1, 0],
  ];
}

function makeKnobParams(rng, ch, sign) {
  const t = 0.1 + rng.sym(ch.tVar);
  const hw = 1 + rng.sym(ch.head);
  const hh = 1 + rng.sym(ch.height);
  const nw = 1 + rng.sym(ch.head * 0.5);
  const d = rng.sym(ch.d);
  const half = 2 * t * hw + Math.abs(d) + 0.02;
  const bMax = Math.max(0, 0.4 - half);
  const b = clamp(rng.sym(ch.b), -bMax, bMax);
  return { t, a: rng.sym(ch.j), b, c: rng.sym(ch.j * 0.6), d, e: rng.sym(ch.j), hw, hh, nw, sign };
}

// Переводит локальные точки края в координаты картинки
function mapEdge(A, B, local, sign) {
  const dx = B[0] - A[0], dy = B[1] - A[1];
  const L = Math.hypot(dx, dy);
  const nx = -dy / L, ny = dx / L; // нормаль: для горизонтального края смотрит вниз
  const out = [];
  for (const [l, w] of local) {
    out.push(A[0] + dx * l + nx * w * L * sign, A[1] + dy * l + ny * w * L * sign);
  }
  return out;
}

function straightEdge(A, B) {
  return [A[0], A[1], A[0] + (B[0] - A[0]) / 3, A[1] + (B[1] - A[1]) / 3,
    A[0] + (2 * (B[0] - A[0])) / 3, A[1] + (2 * (B[1] - A[1])) / 3, B[0], B[1]];
}

function reverseEdge(e) {
  const out = new Array(e.length);
  const n = e.length / 2;
  for (let i = 0; i < n; i++) {
    out[i * 2] = e[(n - 1 - i) * 2];
    out[i * 2 + 1] = e[(n - 1 - i) * 2 + 1];
  }
  return out;
}

/**
 * Генерирует пазл.
 * @param {{cols:number, rows:number, width:number, height:number, seed:string|number, chaos:number, style:'classic'|'square'}} o
 */
export function generatePuzzle(o) {
  const { cols, rows, width, height } = o;
  const chaos = clamp(o.chaos | 0, 0, 4);
  const ch = CHAOS[chaos];
  const square = o.style === 'square';
  const rng = makeRng('cut:' + o.seed);
  const pw = width / cols, ph = height / rows;
  const ms = Math.min(pw, ph);

  // Узлы сетки (внутренние сдвигаются, края картинки остаются прямыми)
  const V = [];
  for (let r = 0; r <= rows; r++) {
    const row = [];
    for (let c = 0; c <= cols; c++) {
      let x = c * pw, y = r * ph;
      const jx = rng.sym(ch.vj) * ms, jy = rng.sym(ch.vj) * ms;
      if (c > 0 && c < cols) x += jx;
      if (r > 0 && r < rows) y += jy;
      row.push([x, y]);
    }
    V.push(row);
  }

  // Горизонтальные края: H[r][c] — от V[r][c] к V[r][c+1]; знак>0 — ключ вниз
  const H = [], Hs = [];
  for (let r = 0; r <= rows; r++) {
    H.push([]); Hs.push([]);
    for (let c = 0; c < cols; c++) {
      const A = V[r][c], B = V[r][c + 1];
      if (r === 0 || r === rows || square) {
        H[r].push(straightEdge(A, B)); Hs[r].push(0);
      } else {
        const sign = rng.chance(0.5) ? 1 : -1;
        const p = makeKnobParams(rng, ch, sign);
        H[r].push(mapEdge(A, B, knobPoints(p), sign)); Hs[r].push(sign);
      }
    }
  }
  // Вертикальные края: W[r][c] — от V[r][c] к V[r+1][c]; знак>0 — ключ влево
  const W = [], Ws = [];
  for (let r = 0; r < rows; r++) {
    W.push([]); Ws.push([]);
    for (let c = 0; c <= cols; c++) {
      const A = V[r][c], B = V[r + 1][c];
      if (c === 0 || c === cols || square) {
        W[r].push(straightEdge(A, B)); Ws[r].push(0);
      } else {
        const sign = rng.chance(0.5) ? 1 : -1;
        const p = makeKnobParams(rng, ch, sign);
        W[r].push(mapEdge(A, B, knobPoints(p), sign)); Ws[r].push(sign);
      }
    }
  }

  const pieces = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const top = H[r][c];
      const right = W[r][c + 1];
      const bottom = reverseEdge(H[r + 1][c]);
      const left = reverseEdge(W[r][c]);
      const outline = [];
      for (const e of [top, right, bottom, left]) {
        const start = outline.length === 0 ? 0 : 2; // не дублируем стыковую точку
        for (let i = start; i < e.length; i++) outline.push(e[i]);
      }
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < outline.length; i += 2) {
        x0 = Math.min(x0, outline[i]); x1 = Math.max(x1, outline[i]);
        y0 = Math.min(y0, outline[i + 1]); y1 = Math.max(y1, outline[i + 1]);
      }
      const q = [V[r][c], V[r][c + 1], V[r + 1][c + 1], V[r + 1][c]];
      const core = {
        x0: Math.min(q[0][0], q[3][0]), x1: Math.max(q[1][0], q[2][0]),
        y0: Math.min(q[0][1], q[1][1]), y1: Math.max(q[2][1], q[3][1]),
      };
      // Выступы: 1 — наружу, -1 — внутрь, 0 — прямой край
      const tabs = [
        -Hs[r][c],          // верх: ключ вниз (в нас) => внутрь
        -Ws[r][c + 1],      // право: ключ влево (в нас) => внутрь
        Hs[r + 1][c],       // низ: ключ вниз (от нас) => наружу
        Ws[r][c],           // лево: ключ влево (от нас) => наружу
      ];
      const border = r === 0 || c === 0 || r === rows - 1 || c === cols - 1;
      const corner = (r === 0 || r === rows - 1) && (c === 0 || c === cols - 1);
      pieces.push({
        id: r * cols + c, r, c, outline,
        core, bbox: { x0, y0, x1, y1 },
        center: { x: (core.x0 + core.x1) / 2, y: (core.y0 + core.y1) / 2 },
        tabs, border, corner,
      });
    }
  }

  return {
    cols, rows, width, height, pw, ph, count: cols * rows, chaos, square, pieces,
    neighbors(id) {
      const r = Math.floor(id / cols), c = id % cols, out = [];
      if (r > 0) out.push(id - cols);
      if (r < rows - 1) out.push(id + cols);
      if (c > 0) out.push(id - 1);
      if (c < cols - 1) out.push(id + 1);
      return out;
    },
  };
}

// ---- Повороты на 90° ----
// Мировая точка = (g.x, g.y) + R(rot) * точка_картинки
export const ROT = [
  [1, 0, 0, 1],
  [0, 1, -1, 0],   // 90° по часовой (ось y вниз): (x,y)->(-y,x)
  [-1, 0, 0, -1],
  [0, -1, 1, 0],
];

export function rotPoint(rot, x, y) {
  const m = ROT[((rot % 4) + 4) % 4];
  return [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
}

export function invRotPoint(rot, x, y) {
  return rotPoint(4 - (((rot % 4) + 4) % 4), x, y);
}

// Прямоугольник картинки -> мировой прямоугольник с учётом поворота группы
export function rectToWorld(g, r) {
  const a = rotPoint(g.rot, r.x0, r.y0);
  const b = rotPoint(g.rot, r.x1, r.y1);
  return {
    x0: g.x + Math.min(a[0], b[0]), x1: g.x + Math.max(a[0], b[0]),
    y0: g.y + Math.min(a[1], b[1]), y1: g.y + Math.max(a[1], b[1]),
  };
}

// Поворачивает группу вокруг мировой точки (px,py) на dir*90°
export function rotateGroupAround(g, dir, px, py) {
  const nr = (((g.rot + dir) % 4) + 4) % 4;
  const [vx, vy] = rotPoint(dir, g.x - px, g.y - py);
  return { x: px + vx, y: py + vy, rot: nr };
}
