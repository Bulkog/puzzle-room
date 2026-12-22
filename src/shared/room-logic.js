// Логика комнаты: состояние, операции игроков, прилипание.
// Работает только у хозяина комнаты (в главном процессе Electron).

import { generatePuzzle, rectToWorld, rotateGroupAround } from './geometry.js';
import { makeRng } from './rng.js';
import { sanitizeRoomMeta } from './library-logic.js';

export const PROTOCOL_VERSION = 4; // 4: картинка комнаты и треки идут двоичными кусками, видео-пазлы
export const MAIN_TABLE = 'main';
export const PILE_MIN = 5; // столько кусочков в одном месте - уже куча (там не склеивается)
export const BOX = 'box';

export const DEFAULT_OPTIONS = {
  rotation: false,      // поворот кусочков
  flip: false,          // переворот рубашкой
  noStacking: true,     // запрет сборки в куче
  noPreview: false,     // запрет картинки-образца
  noLock: false,        // запрет закрепления
  noMultiSelect: false, // запрет выделять несколько
  noRectSelect: false,  // запрет рамки выделения
  boxMode: false,       // начать с коробки
  order: 0.85,          // порядок начальной раскладки 0..1
  musicPrice: 50,       // сколько очков стоит поставить трек в проигрыватель комнаты
  // «читы» - каждый можно выключить
  noAutoEdges: false,   // авто-сортировка: края и середина
  noAutoColor: false,   // авто-сортировка: по цвету
  noAutoShape: false,   // авто-сортировка: по форме
  noSpreadAll: false,   // «Разложить ровно все кусочки» и «Высыпать и разложить»
  noAlign: false,       // разложить выделенные ровно (Пробел)
  noEdgeHighlight: false, // подсветка только краёв
  noGhost: false,       // подложка под собранной частью
  noMinimap: false,     // мини-карта
  noMagnifier: false,   // лупа
  fairLight: true,      // объём без направления света - по блику не понять поворот
  lockRules: false,     // запрет включать выключенные помощники и ослаблять правила в процессе сборки
  snap: 0.22,           // сила прилипания (доля размера кусочка)
  record: true,         // записывать ходы для видео сборки
};

export const CHEAT_KEYS = ['noPreview', 'noAutoEdges', 'noAutoColor', 'noAutoShape', 'noSpreadAll', 'noAlign', 'noEdgeHighlight', 'noGhost', 'noMinimap', 'noMagnifier'];
export const BOOL_OPTION_KEYS = ['flip', 'noStacking', 'noLock', 'noMultiSelect', 'noRectSelect', 'fairLight', 'record', ...CHEAT_KEYS];

// Права игроков (хозяин может всё)
export const RIGHTS = {
  move: 'Move pieces',
  lock: 'Lock',
  flip: 'Flip',
  tables: 'Create and edit mini-tables',
  pour: 'Pour from the box',
  rules: 'Change room rules',
  chat: 'Chat',
  music: 'Queue music',
};
export const DEFAULT_RIGHTS = { move: true, lock: true, flip: true, tables: true, pour: true, rules: false, chat: true, music: true };

// Стол: в 2 раза больше картинки по каждой стороне, центр (0,0) - зона сборки
// стол как на jiggie: много места вокруг зоны сборки
export const BOARD_SCALE = 3.6;
export function boardFor(width, height, scale = BOARD_SCALE) {
  return { x0: -width * scale / 2, y0: -height * scale / 2, x1: width * scale / 2, y1: height * scale / 2 };
}
export function assemblyFor(width, height) {
  return { x0: -width / 2, y0: -height / 2, x1: width / 2, y1: height / 2 };
}

// Ячейки вокруг зоны сборки, ближние к ней - первыми
function ringSlots(B, A, cell, margin) {
  const out = [];
  const ax0 = A.x0 - margin, ax1 = A.x1 + margin, ay0 = A.y0 - margin, ay1 = A.y1 + margin;
  const nx = Math.floor((B.x1 - B.x0 - margin) / cell), ny = Math.floor((B.y1 - B.y0 - margin) / cell);
  const ox = (B.x0 + B.x1) / 2 - (nx * cell) / 2, oy = (B.y0 + B.y1) / 2 - (ny * cell) / 2;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x0 = ox + i * cell, y0 = oy + j * cell, x1 = x0 + cell, y1 = y0 + cell;
      if (x1 > ax0 && x0 < ax1 && y1 > ay0 && y0 < ay1) continue;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      const dx = Math.max(A.x0 - cx, 0, cx - A.x1), dy = Math.max(A.y0 - cy, 0, cy - A.y1);
      out.push({ x: cx, y: cy, d: Math.max(dx, dy) });
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

// Начальная раскладка вокруг зоны сборки. order: 0 - хаос, 1 - идеальный порядок
export function layoutAround(state, geo, groups, order, seed) {
  const rng = makeRng('layout:' + seed);
  const W = geo.width, H = geo.height;
  let B = state.board;
  const A = state.assembly;
  const size = Math.max(geo.pw, geo.ph);
  const n = groups.length;
  let cell = size * 1.45, slots = [];
  for (let tries = 0; tries < 40; tries++) {
    slots = ringSlots(B, A, cell, size * 0.5);
    if (slots.length >= n) break;
    if (cell > size * 1.12) cell *= 0.96;
    else { // не влезает - немного расширяем стол
      B = { x0: B.x0 * 1.08, y0: B.y0 * 1.08, x1: B.x1 * 1.08, y1: B.y1 * 1.08 };
      state.board = B;
    }
  }
  slots = slots.slice(0, n);
  // в порядке - сортируем выбранные ячейки по рядам, чтобы получились аккуратные блоки
  slots.sort((a, b) => (a.y - b.y) || (a.x - b.x));
  const order01 = Math.max(0, Math.min(1, order));
  const t = 1 - order01;
  const shuffled = [...groups];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const ringRandom = () => {
    for (let k = 0; k < 50; k++) {
      const x = rng.range(B.x0 + size * 0.5, B.x1 - size * 0.5), y = rng.range(B.y0 + size * 0.5, B.y1 - size * 0.5);
      if (x > A.x0 - size * 0.3 && x < A.x1 + size * 0.3 && y > A.y0 - size * 0.3 && y < A.y1 + size * 0.3) continue;
      return { x, y };
    }
    return { x: B.x0 + size, y: B.y0 + size };
  };
  shuffled.forEach((g, i) => {
    let p = slots[i] || ringRandom();
    if (t > 0) {
      if (rng.next() < t * t) p = ringRandom(); // часть кусочков разбросана как попало
      else p = { x: p.x + rng.sym(cell * 0.75 * t), y: p.y + rng.sym(cell * 0.75 * t) };
    }
    const c = geo.pieces[g.pieces[0]].center;
    const tmp = rectToWorld({ x: 0, y: 0, rot: g.rot }, { x0: c.x, y0: c.y, x1: c.x, y1: c.y });
    g.x = p.x - tmp.x0; g.y = p.y - tmp.y0;
    g.table = MAIN_TABLE;
  });
}

export function createRoomState(o) {
  const { id, name, image, cols, rows, chaos, style, seed } = o;
  const options = { ...DEFAULT_OPTIONS };
  for (const k of Object.keys(DEFAULT_OPTIONS)) if (o.options && o.options[k] !== undefined) options[k] = o.options[k];
  // совместимость со старым форматом
  if (o.rotation !== undefined) options.rotation = !!o.rotation;
  if (o.flipPercent) options.flip = true;
  const puzzle = { cols, rows, chaos, style, seed, cutV: o.cutV ?? 2 }; // cutV 2 - ключи не налезают друг на друга
  const geo = generatePuzzle({ ...puzzle, width: image.width, height: image.height });
  const rng = makeRng('init:' + seed);
  const groups = {};
  let z = 1;
  for (const p of geo.pieces) {
    const gid = 'g' + p.id;
    groups[gid] = {
      id: gid, table: BOX, x: 0, y: 0,
      rot: options.rotation ? rng.int(0, 3) : 0,
      flipped: options.flip ? rng.next() < 0.5 : false,
      locked: false, z: z++, pieces: [p.id],
    };
  }
  const state = {
    version: 2,
    id, name,
    createdAt: Date.now(),
    image,
    puzzle,
    options,
    perms: { default: { ...DEFAULT_RIGHTS }, byName: {} },
    jukebox: { queue: [], current: null, nextId: 1 },
    board: boardFor(image.width, image.height),
    assembly: assemblyFor(image.width, image.height),
    tables: [{ id: MAIN_TABLE, name: 'Main table', parent: null, color: '#8a6a4a', marker: 'none' }],
    groups,
    nextGroup: geo.count + 1,
    nextTable: 1,
    z,
    stats: { activeMs: 0, snaps: {}, moves: 0, flips: 0, completedAt: null, lastPlayedAt: Date.now() },
    meta: sanitizeRoomMeta(o.meta),
  };
  if (!options.boxMode) layoutAround(state, geo, Object.values(groups), options.order, seed);
  return state;
}

// Старые комнаты (v1) - дополняем недостающими полями
export function migrateState(s) {
  s.options = { ...DEFAULT_OPTIONS, ...(s.options || {}) };
  if (s.options.flipPercent) { s.options.flip = true; delete s.options.flipPercent; }
  {
    // старые комнаты со столом 2× картинки - расширяем до нового размера (кусочки остаются где лежали)
    const b = boardFor(s.image.width, s.image.height);
    const o = s.board || b;
    s.board = { x0: Math.min(o.x0, b.x0), y0: Math.min(o.y0, b.y0), x1: Math.max(o.x1, b.x1), y1: Math.max(o.y1, b.y1) };
  }
  if (!s.assembly) s.assembly = assemblyFor(s.image.width, s.image.height);
  if (!s.perms) s.perms = { default: { ...DEFAULT_RIGHTS }, byName: {} };
  if (s.perms.default && s.perms.default.music === undefined) s.perms.default.music = true;
  if (!s.jukebox) s.jukebox = { queue: [], current: null, nextId: 1 };
  s.jukebox.current = null; // после перезапуска комнаты ничего не играет
  s.stats.points ||= {};
  s.stats.spent ||= {};
  s.meta = sanitizeRoomMeta(s.meta);
  // Migrate legacy Russian default table names to native English keys
  if (Array.isArray(s.tables)) {
    const exactMap = {
      'Главный стол': 'Main table',
      'Края и углы': 'Edges and corners',
      'Середина': 'Middle',
      'Без ушек': 'No tabs',
      '1 ушко': '1 tab',
      '2 ушка': '2 tabs',
      '3 ушка': '3 tabs',
      '4 ушка': '4 tabs',
    };
    for (const tb of s.tables) {
      if (typeof tb.name !== 'string') continue;
      if (exactMap[tb.name]) {
        tb.name = exactMap[tb.name];
      } else if (/^Мини[-\s]стол(\s+\d+)?$/i.test(tb.name)) {
        tb.name = tb.name.replace(/^Мини[-\s]стол/i, 'Mini-table');
      } else if (tb.name.startsWith('Карман · ')) {
        tb.name = 'Pocket · ' + tb.name.slice('Карман · '.length);
      }
    }
  }
  if (!s.version || s.version < 2) {
    // в v1 главный стол был бесконечным - если старая комната ещё «в коробке», режим коробки
    const inBox = Object.values(s.groups).filter((g) => g.table === BOX).length;
    if (inBox) s.options.boxMode = true;
    s.version = 2;
  }
  return s;
}

export class Room {
  constructor(state) {
    this.s = migrateState(state);
    this.geo = generatePuzzle({ ...state.puzzle, width: state.image.width, height: state.image.height });
    this.pieceGroup = new Map();
    for (const g of Object.values(state.groups)) for (const p of g.pieces) this.pieceGroup.set(p, g.id);
    this.held = new Map(); // gid -> clientId
    this.combo = new Map(); // игрок -> { n, t } - серия соединений подряд
    this.snapTol = Math.min(this.geo.pw, this.geo.ph) * (this.s.options.snap || 0.22);
    this.lastActivity = 0;
    this.lastTick = Date.now();
  }

  // ---------- права ----------
  rightsOf(name, isHost) {
    if (isHost) return Object.fromEntries(Object.keys(RIGHTS).map((k) => [k, true]));
    return { ...DEFAULT_RIGHTS, ...this.s.perms.default, ...(this.s.perms.byName[name] || {}) };
  }
  setRights(name, patch) {
    const cur = this.s.perms.byName[name] || {};
    for (const k of Object.keys(RIGHTS)) if (typeof patch[k] === 'boolean') cur[k] = patch[k];
    this.s.perms.byName[name] = cur;
  }

  // ---------- сериализация ----------
  // то, что уходит игрокам по сети. Метаданные библиотеки хозяина (заметки, теги, папки) - личные, их не отдаём
  snapshot() {
    const groups = {};
    for (const g of Object.values(this.s.groups)) groups[g.id] = this.pub(g);
    const { meta, ...pub } = this.s;
    return { ...pub, groups };
  }
  pub(g) {
    return { ...g, heldBy: this.held.get(g.id) || null };
  }
  progress() {
    const n = this.geo.count;
    const groupCount = Object.keys(this.s.groups).length;
    return n <= 1 ? 1 : (n - groupCount) / (n - 1);
  }

  touch() {
    const now = Date.now();
    if (!this.s.stats.completedAt && this.lastActivity && now - this.lastActivity < 60000) {
      this.s.stats.activeMs += Math.min(Math.max(0, now - this.lastTick), 60000);
    }
    this.lastActivity = now;
    this.lastTick = now;
    this.s.stats.lastPlayedAt = now;
  }

  tickActive(now = Date.now()) {
    if (this.s.stats.completedAt) return;
    if (this.lastActivity && now - this.lastActivity < 60000) {
      this.s.stats.activeMs += Math.min(Math.max(0, now - this.lastTick), 60000);
      this.lastTick = now;
    }
  }

  // ---------- захват ----------
  canTouch(g, clientId) {
    if (!g) return false;
    const h = this.held.get(g.id);
    return !h || h === clientId;
  }

  grab(clientId, gids) {
    const ok = [], denied = [];
    for (const gid of gids) {
      const g = this.s.groups[gid];
      if (!g || g.locked || !this.canTouch(g, clientId)) { denied.push(gid); continue; }
      this.held.set(gid, clientId);
      g.z = ++this.s.z;
      ok.push(gid);
    }
    if (ok.length) this.touch();
    return { ok, denied, upd: ok.map((id) => this.pub(this.s.groups[id])) };
  }

  release(clientId, gids) {
    const upd = [];
    for (const gid of gids || [...this.held.keys()]) {
      if (this.held.get(gid) === clientId) {
        this.held.delete(gid);
        if (this.s.groups[gid]) upd.push(this.pub(this.s.groups[gid]));
      }
    }
    return upd;
  }

  /**
   * Перемещение/поворот/перенос на другой стол.
   * items: [{gid, table, x, y, rot}]
   */
  place(clientId, playerName, items, { snap = false, release = false } = {}) {
    this.touch();
    const changed = new Set();
    const removed = new Set();
    const touched = [];
    for (const it of items) {
      const g = this.s.groups[it.gid];
      if (!g || !this.canTouch(g, clientId)) continue;
      if (g.locked) continue;
      if (it.table && (it.table === MAIN_TABLE || this.s.tables.some((t) => t.id === it.table))) g.table = it.table;
      if (Number.isFinite(it.x)) g.x = it.x;
      if (Number.isFinite(it.y)) g.y = it.y;
      if (Number.isInteger(it.rot)) g.rot = ((it.rot % 4) + 4) % 4;
      this.clampToBoard(g);
      g.z = ++this.s.z;
      changed.add(g.id);
      touched.push(g.id);
    }
    if (touched.length) this.s.stats.moves++;
    let snaps = 0, points = 0, combo = 0;
    if (snap) {
      for (const gid of touched) {
        if (!this.s.groups[gid]) continue;
        const res = this.trySnap(gid);
        if (res) {
          snaps++;
          for (const r of res.removed) { removed.add(r); changed.delete(r); }
          changed.add(res.into);
        }
      }
      if (snaps) {
        const key = playerName || 'Player';
        this.s.stats.snaps[key] = (this.s.stats.snaps[key] || 0) + snaps;
        // очки: 10 за каждое соединение, серия соединений подряд (меньше 15 с между ними) даёт множитель до ×2
        const now = Date.now();
        const cs = this.combo.get(key) || { n: 0, t: 0 };
        cs.n = now - cs.t < 15000 ? Math.min(cs.n + snaps, 10) : snaps - 1;
        cs.t = now;
        this.combo.set(key, cs);
        points = Math.round(snaps * 10 * (1 + 0.1 * cs.n));
        combo = cs.n;
        this.s.stats.points ||= {};
        this.s.stats.points[key] = (this.s.stats.points[key] || 0) + points;
      }
    }
    if (release) for (const gid of touched) if (this.held.get(gid) === clientId) this.held.delete(gid);
    for (const r of removed) this.held.delete(r);
    let completed = false;
    if (snaps && Object.keys(this.s.groups).length === 1 && !this.s.stats.completedAt) {
      this.s.stats.completedAt = Date.now();
      completed = true;
    }
    return {
      upd: [...changed].filter((id) => this.s.groups[id]).map((id) => this.pub(this.s.groups[id])),
      del: [...removed],
      snaps,
      points,
      combo,
      completed,
    };
  }

  // Ядро кусочка (без ключей), чуть уменьшенное, в мировых координатах
  coreWorld(g, pid, shrink = 0.08) {
    const c = this.geo.pieces[pid].core;
    const sx = (c.x1 - c.x0) * shrink, sy = (c.y1 - c.y0) * shrink;
    return rectToWorld(g, { x0: c.x0 + sx, y0: c.y0 + sy, x1: c.x1 - sx, y1: c.y1 - sy });
  }

  /**
   * Прилипание. Только кусочек к кусочку: группа M прилипает к группе T,
   * если у них есть соседние кусочки, одинаковый поворот и их системы координат
   * почти совпадают. Плюс запрет прилипания в куче: если в этом месте друг на друге
   * лежат хотя бы PILE_MIN кусочков, ничего не склеивается.
   */
  trySnap(gid) {
    const M = this.s.groups[gid];
    if (!M || M.table === BOX || M.flipped) return null;
    const tol = this.snapTol;
    const cands = new Map(); // gid -> {g, dist, contacts:[q]}
    for (const p of M.pieces) {
      for (const q of this.geo.neighbors(p)) {
        const tgid = this.pieceGroup.get(q);
        if (tgid === M.id) continue;
        const T = this.s.groups[tgid];
        if (!T || T.table !== M.table || T.rot !== M.rot || T.flipped) continue;
        if (this.held.has(T.id) && T.id !== M.id) continue; // не липнем к тому, что держит другой игрок
        const dist = Math.hypot(T.x - M.x, T.y - M.y);
        if (dist > tol) continue;
        if (!cands.has(T.id)) cands.set(T.id, { g: T, dist, contacts: [] });
        cands.get(T.id).contacts.push(q);
      }
    }
    if (!cands.size) return null;
    const list = [...cands.values()].sort((a, b) => a.dist - b.dist);
    const anchor = list[0].g;
    const joining = list.filter((c) => Math.hypot(c.g.x - anchor.x, c.g.y - anchor.y) <= tol);
    const exclude = new Set([M.id, ...joining.map((c) => c.g.id)]);

    // Проверка «кучи»
    const shifted = { ...M, x: anchor.x, y: anchor.y };
    const testRects = [];
    for (const p of M.pieces) testRects.push(this.coreWorld(shifted, p));
    for (const c of joining) for (const q of c.contacts) testRects.push(this.coreWorld(c.g, q));
    if (!this.s.options.noStacking) {
      return this.merge(anchor, M, joining);
    }
    // «лежит поверх»: перекрытие ядер больше 30% площади меньшего из них
    const covers = (r, t) => {
      const w = Math.min(r.x1, t.x1) - Math.max(r.x0, t.x0);
      const h = Math.min(r.y1, t.y1) - Math.max(r.y0, t.y0);
      if (w <= 0 || h <= 0) return false;
      const a = Math.min((r.x1 - r.x0) * (r.y1 - r.y0), (t.x1 - t.x0) * (t.y1 - t.y0));
      return (w * h) / a > 0.3;
    };
    // Кучей считается место, где друг на друге лежат хотя бы PILE_MIN кусочков.
    // Один-два кусочка внахлёст - это не куча, там склеивать можно.
    const counts = testRects.map(() => 0);
    for (const other of Object.values(this.s.groups)) {
      if (exclude.has(other.id) || other.table !== M.table) continue;
      for (const op of other.pieces) {
        const r = this.coreWorld(other, op);
        for (let i = 0; i < testRects.length; i++) {
          if (covers(r, testRects[i]) && ++counts[i] >= PILE_MIN - 1) return null;
        }
      }
    }

    return this.merge(anchor, M, joining);
  }

  merge(anchor, M, joining) {
    const removed = [];
    let locked = anchor.locked;
    for (const c of [{ g: M }, ...joining]) {
      const g = c.g;
      if (g.id === anchor.id) continue;
      for (const p of g.pieces) { anchor.pieces.push(p); this.pieceGroup.set(p, anchor.id); }
      locked = locked || g.locked;
      delete this.s.groups[g.id];
      removed.push(g.id);
    }
    anchor.locked = locked;
    anchor.z = ++this.s.z;
    return { into: anchor.id, removed };
  }

  flip(clientId, gids, { mirror = false, pivot = null } = {}) {
    this.touch();
    const upd = [];
    for (const gid of gids) {
      const g = this.s.groups[gid];
      if (!g || g.locked || !this.canTouch(g, clientId) || g.pieces.length !== 1) continue;
      if (!g.flipped && !this.s.options.flip) continue;
      // Vertical-axis mirror flip: for 90/270 deg rotations, swap 1 <-> 3 around pivot or center
      // so flipping feels like physically turning the piece over across the vertical axis.
      if (mirror && g.rot % 2 === 1) {
        const turns = (((g.flipped ? -2 : 2) * g.rot) % 4 + 4) % 4;
        const delta = g.flipped ? turns : (4 - turns) % 4;
        if (delta) {
          const c = this.groupCenterWorld(g);
          const px = pivot && Number.isFinite(pivot.x) ? pivot.x : c.x;
          const py = pivot && Number.isFinite(pivot.y) ? pivot.y : c.y;
          Object.assign(g, rotateGroupAround(g, delta, px, py));
          this.clampToBoard(g);
        }
      }
      g.flipped = !g.flipped;
      g.z = ++this.s.z;
      this.s.stats.flips++;
      upd.push(this.pub(g));
    }
    return upd;
  }

  setLocked(clientId, gids, locked) {
    const upd = [];
    if (this.s.options.noLock && locked) return upd;
    for (const gid of gids) {
      const g = this.s.groups[gid];
      if (!g || !this.canTouch(g, clientId)) continue;
      g.locked = !!locked;
      upd.push(this.pub(g));
    }
    return upd;
  }

  // Высыпать кусочки из коробки кучей
  pour(count, table, cx, cy) {
    this.touch();
    const inBox = Object.values(this.s.groups).filter((g) => g.table === BOX);
    const rng = makeRng('pour:' + Date.now() + ':' + Math.random());
    for (let i = inBox.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [inBox[i], inBox[j]] = [inBox[j], inBox[i]];
    }
    const take = inBox.slice(0, Math.max(1, Math.min(count, inBox.length)));
    const size = Math.max(this.geo.pw, this.geo.ph);
    const sigma = Math.sqrt(take.length) * size * 0.32 + size * 0.5;
    const upd = [];
    for (const g of take) {
      // Нормальное распределение - плотная куча в центре, реже по краям
      const u = Math.max(1e-6, rng.next()), v = rng.next();
      const rad = Math.sqrt(-2 * Math.log(u)) * sigma * 0.6;
      const px = cx + Math.cos(v * Math.PI * 2) * rad;
      const py = cy + Math.sin(v * Math.PI * 2) * rad;
      const pc = this.geo.pieces[g.pieces[0]].center;
      // ставим так, чтобы центр кусочка оказался в (px,py)
      const tmp = { x: 0, y: 0, rot: g.rot };
      const w = rectToWorld(tmp, { x0: pc.x, y0: pc.y, x1: pc.x, y1: pc.y });
      g.x = px - w.x0; g.y = py - w.y0;
      g.table = table;
      this.clampToBoard(g);
      g.z = ++this.s.z;
      upd.push(this.pub(g));
    }
    return { upd, gids: take.map((g) => g.id) };
  }

  // ---------- столы ----------
  tableCreate(t) {
    const id = 't' + this.s.nextTable++;
    const parent = t.parent && this.s.tables.some((x) => x.id === t.parent) ? t.parent : MAIN_TABLE;
    const table = {
      id, parent,
      name: String(t.name || 'Mini-table').slice(0, 60),
      color: /^#[0-9a-f]{6}$/i.test(t.color || '') ? t.color : '#4a7bd0',
      marker: String(t.marker || 'none').slice(0, 20),
    };
    if (t.pocket) table.pocket = String(t.pocket).slice(0, 24);
    if (t.sortKey) table.sortKey = String(t.sortKey).slice(0, 40);
    this.s.tables.push(table);
    return table;
  }

  tableUpdate(id, patch) {
    const t = this.s.tables.find((x) => x.id === id);
    if (!t) return false;
    if (typeof patch.name === 'string') t.name = patch.name.slice(0, 60);
    if (/^#[0-9a-f]{6}$/i.test(patch.color || '')) t.color = patch.color;
    if (typeof patch.marker === 'string') t.marker = patch.marker.slice(0, 20);
    if (patch.parent !== undefined && id !== MAIN_TABLE) {
      // не даём сделать стол потомком самого себя
      let p = patch.parent, ok = this.s.tables.some((x) => x.id === p);
      while (ok && p) { if (p === id) { ok = false; break; } p = this.s.tables.find((x) => x.id === p)?.parent; }
      if (ok) t.parent = patch.parent;
    }
    return true;
  }

  // Удаление стола: его кусочки и под-столы переезжают к родителю
  tableDelete(id) {
    if (id === MAIN_TABLE) return null;
    const t = this.s.tables.find((x) => x.id === id);
    if (!t) return null;
    const upd = [];
    for (const g of Object.values(this.s.groups)) {
      if (g.table === id) { g.table = t.parent; g.z = ++this.s.z; upd.push(this.pub(g)); }
    }
    for (const c of this.s.tables) if (c.parent === id) c.parent = t.parent;
    this.s.tables = this.s.tables.filter((x) => x.id !== id);
    return upd;
  }

  setOptions(patch) {
    const upd = [];
    if (patch.lockRules === true) this.s.options.lockRules = true;
    const locked = !!this.s.options.lockRules;
    if (typeof patch.rotation === 'boolean' && patch.rotation !== this.s.options.rotation) {
      if (!(locked && this.s.options.rotation && !patch.rotation)) {
        this.s.options.rotation = patch.rotation;
        if (!patch.rotation) {
          // выключили поворот - ставим всё ровно (поворачиваем на месте)
          for (const g of Object.values(this.s.groups)) {
            if (g.rot === 0) continue;
            const b = this.groupCenterWorld(g);
            Object.assign(g, rotateGroupAround(g, 4 - g.rot, b.x, b.y));
            upd.push(this.pub(g));
          }
        }
      }
    }
    for (const k of BOOL_OPTION_KEYS) {
      if (typeof patch[k] !== 'boolean') continue;
      if (locked && CHEAT_KEYS.includes(k) && this.s.options[k] && !patch[k]) continue;
      if (locked && (k === 'noStacking' || k === 'fairLight' || k === 'flip') && this.s.options[k] && !patch[k]) continue;
      this.s.options[k] = patch[k];
    }
    if (Number.isFinite(patch.musicPrice)) this.s.options.musicPrice = Math.max(0, Math.min(5000, Math.round(patch.musicPrice)));
    if (Number.isFinite(patch.snap)) {
      const nextSnap = Math.max(0.08, Math.min(0.45, patch.snap));
      if (!(locked && nextSnap > (this.s.options.snap ?? 0.22))) {
        this.s.options.snap = nextSnap;
        this.snapTol = Math.min(this.geo.pw, this.geo.ph) * this.s.options.snap;
      }
    }
    if (patch.flipAllUp && !(locked && this.s.options.flip)) {
      for (const g of Object.values(this.s.groups)) {
        if (g.flipped && g.table !== BOX) { g.flipped = false; upd.push(this.pub(g)); }
      }
    }
    return upd;
  }

  // Держим группу в пределах стола (центр собранной части не выходит за край)
  clampToBoard(g) {
    const B = this.s.board;
    if (!B) return;
    const c = this.groupCenterWorld(g);
    const pad = Math.min(this.geo.pw, this.geo.ph) * 0.3;
    const nx = Math.max(B.x0 + pad, Math.min(B.x1 - pad, c.x));
    const ny = Math.max(B.y0 + pad, Math.min(B.y1 - pad, c.y));
    g.x += nx - c.x; g.y += ny - c.y;
  }

  groupCenterWorld(g) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of g.pieces) {
      const c = this.geo.pieces[p].core;
      x0 = Math.min(x0, c.x0); y0 = Math.min(y0, c.y0); x1 = Math.max(x1, c.x1); y1 = Math.max(y1, c.y1);
    }
    const w = rectToWorld(g, { x0, y0, x1, y1 });
    return { x: (w.x0 + w.x1) / 2, y: (w.y0 + w.y1) / 2 };
  }
}

// Разбирает адрес подключения: IP[:порт] (ws://) или полную ссылку http(s):// / ws(s):// (например, для туннелей)
export function parseJoinUrl(raw, defaultPort = 47800) {
  const s = String(raw || '').trim();
  if (!s || /\s/.test(s)) return null;
  if (/^(wss?|https?):\/\//i.test(s)) {
    let u;
    try { u = new URL(s.replace(/^http/i, 'ws')); } catch { return null; }
    if (!u.hostname) return null;
    const out = u.toString();
    return u.pathname === '/' && !u.search && !u.hash ? out.replace(/\/$/, '') : out;
  }
  let hostPort = s.replace(/\/.*$/, '');
  if (!hostPort) return null;
  const hasPort = /^\[[^\]]+\]:\d+$/.test(hostPort) || (!hostPort.startsWith('[') && /:\d+$/.test(hostPort));
  if (!hasPort) hostPort += ':' + (defaultPort || 47800);
  let u;
  try { u = new URL('ws://' + hostPort); } catch { return null; }
  if (!u.hostname || u.username || u.password) return null;
  return u.toString().replace(/\/$/, '');
}
