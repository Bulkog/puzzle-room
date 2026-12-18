// Логика комнаты: состояние, операции игроков, прилипание.
// Работает только у хозяина комнаты (в главном процессе Electron).

import { generatePuzzle, rectToWorld, rotateGroupAround } from './geometry.js';
import { makeRng } from './rng.js';

export const PROTOCOL_VERSION = 1;
export const MAIN_TABLE = 'main';
export const BOX = 'box';

export function createRoomState({ id, name, image, cols, rows, chaos, style, seed, rotation, flipPercent }) {
  const puzzle = { cols, rows, chaos, style, seed };
  const geo = generatePuzzle({ ...puzzle, width: image.width, height: image.height });
  const rng = makeRng('init:' + seed);
  const groups = {};
  for (const p of geo.pieces) {
    const gid = 'g' + p.id;
    groups[gid] = {
      id: gid, table: BOX, x: 0, y: 0,
      rot: rotation ? rng.int(0, 3) : 0,
      flipped: flipPercent > 0 && rng.next() * 100 < flipPercent,
      locked: false, z: 0, pieces: [p.id],
    };
  }
  return {
    version: 1,
    id, name,
    createdAt: Date.now(),
    image, // { file, width, height, mime }
    puzzle,
    options: { rotation: !!rotation, flipPercent: flipPercent | 0 },
    tables: [{ id: MAIN_TABLE, name: 'Главный стол', parent: null, color: '#8a6a4a', marker: 'none' }],
    groups,
    nextGroup: geo.count + 1,
    nextTable: 1,
    z: 1,
    stats: { activeMs: 0, snaps: {}, moves: 0, flips: 0, completedAt: null, lastPlayedAt: Date.now() },
  };
}

export class Room {
  constructor(state) {
    this.s = state;
    this.geo = generatePuzzle({ ...state.puzzle, width: state.image.width, height: state.image.height });
    this.pieceGroup = new Map();
    for (const g of Object.values(state.groups)) for (const p of g.pieces) this.pieceGroup.set(p, g.id);
    this.held = new Map(); // gid -> clientId
    this.snapTol = Math.min(this.geo.pw, this.geo.ph) * 0.22;
    this.lastActivity = 0;
    this.lastTick = Date.now();
  }

  // ---------- сериализация ----------
  snapshot() {
    const groups = {};
    for (const g of Object.values(this.s.groups)) groups[g.id] = this.pub(g);
    return { ...this.s, groups };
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
    if (now - this.lastActivity < 60000) this.s.stats.activeMs += Math.min(now - this.lastTick, 60000);
    this.lastActivity = now;
    this.lastTick = now;
    this.s.stats.lastPlayedAt = now;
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
      g.z = ++this.s.z;
      changed.add(g.id);
      touched.push(g.id);
    }
    if (touched.length) this.s.stats.moves++;
    let snaps = 0;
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
        const key = playerName || 'Игрок';
        this.s.stats.snaps[key] = (this.s.stats.snaps[key] || 0) + snaps;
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
   * почти совпадают. Плюс запрет прилипания в куче: если кусочки накрыты/лежат
   * поверх других кусочков, ничего не склеивается.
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
    // «лежит поверх»: перекрытие ядер больше 30% площади меньшего из них
    const covers = (r, t) => {
      const w = Math.min(r.x1, t.x1) - Math.max(r.x0, t.x0);
      const h = Math.min(r.y1, t.y1) - Math.max(r.y0, t.y0);
      if (w <= 0 || h <= 0) return false;
      const a = Math.min((r.x1 - r.x0) * (r.y1 - r.y0), (t.x1 - t.x0) * (t.y1 - t.y0));
      return (w * h) / a > 0.3;
    };
    for (const other of Object.values(this.s.groups)) {
      if (exclude.has(other.id) || other.table !== M.table) continue;
      for (const op of other.pieces) {
        const r = this.coreWorld(other, op);
        for (const t of testRects) if (covers(r, t)) return null;
      }
    }

    // Склеиваем всё в anchor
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

  flip(clientId, gids) {
    this.touch();
    const upd = [];
    for (const gid of gids) {
      const g = this.s.groups[gid];
      if (!g || g.locked || !this.canTouch(g, clientId) || g.pieces.length !== 1) continue;
      g.flipped = !g.flipped;
      g.z = ++this.s.z;
      this.s.stats.flips++;
      upd.push(this.pub(g));
    }
    return upd;
  }

  setLocked(clientId, gids, locked) {
    const upd = [];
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
      // Нормальное распределение — плотная куча в центре, реже по краям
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
      name: String(t.name || 'Мини-стол').slice(0, 60),
      color: /^#[0-9a-f]{6}$/i.test(t.color || '') ? t.color : '#4a7bd0',
      marker: String(t.marker || 'none').slice(0, 20),
    };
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
    if (typeof patch.rotation === 'boolean' && patch.rotation !== this.s.options.rotation) {
      this.s.options.rotation = patch.rotation;
      if (!patch.rotation) {
        // выключили поворот — ставим всё ровно (поворачиваем на месте)
        for (const g of Object.values(this.s.groups)) {
          if (g.rot === 0) continue;
          const b = this.groupCenterWorld(g);
          Object.assign(g, rotateGroupAround(g, 4 - g.rot, b.x, b.y));
          upd.push(this.pub(g));
        }
      }
    }
    if (patch.flipAllUp) {
      for (const g of Object.values(this.s.groups)) {
        if (g.flipped && g.table !== BOX) { g.flipped = false; upd.push(this.pub(g)); }
      }
    }
    return upd;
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
