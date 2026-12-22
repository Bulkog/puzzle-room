// Правила общения с комнатой: что может прислать игрок и что ему ответить.
// Одни и те же для сервера на компьютере (src/main/host.js, по сети) и для одиночной игры
// на телефоне и в браузере (platform-mobile.js, без сети). Кто и как доставляет сообщения - дело наследника.

import { Room, PROTOCOL_VERSION, MAIN_TABLE, RIGHTS } from './room-logic.js';
import { sanitizeCard, ACH_MAP } from './profile-logic.js';

const REVERT_WINDOW_MS = 30000;
const MAX_TABLES = 400;
const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => { const n = +v; return Number.isFinite(n) ? Math.max(-1e7, Math.min(1e7, n)) : 0; };
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// какое действие требует какого разрешения
const NEED = {
  grab: 'move', drag: 'move', place: 'move', flip: 'flip', lock: 'lock', pour: 'pour', batch: 'tables',
  tableCreate: 'tables', tableUpdate: 'tables', tableDelete: 'tables', options: 'rules', rename: 'rules', chat: 'chat',
  perms: 'host', kick: 'host', revert: 'host',
  jbAddUrl: 'music', mediaBegin: 'music', mediaChunk: 'music', mediaEnd: 'music', jbSkip: 'music', jbPause: 'music', jbRemove: 'music',
};

/**
 * Игрок (c): { id, name, color, card, local, ready }. local - хозяин комнаты.
 * Наследник даёт: send(c, msg), broadcast(msg, exceptId), sendImage(c), disconnect(c),
 * relay(kind, msg) - частые сообщения, record(upd, del) - запись для видео, changed() - сохранить.
 */
export class RoomCore {
  constructor(state) {
    this.room = new Room(state);
    this.clients = new Map();
    this.jukebox = null;
    this.moveHistory = []; // ходы гостей за последние 30 секунд - чтобы хозяин мог отменить вредительство
  }

  record() {}
  changed() {}
  disconnect() {}
  dropRelay() {} // ход закончен - ещё не отправленные промежуточные положения не нужны
  relay(kind, msg) { this.broadcast(msg, msg.by || msg.id); }

  has(gid) { return typeof gid === 'string' && Object.hasOwn(this.room.s.groups, gid); }
  allowedItems(c, items) {
    return arr(items).filter((it) => it && typeof it === 'object' && this.has(it.gid)
      && !this.foreignPocket(it.table, c.name) && !this.foreignPocket(this.room.s.groups[it.gid].table, c.name));
  }
  allowedGids(c, gids) {
    return arr(gids).filter((id) => this.has(id) && !this.foreignPocket(this.room.s.groups[id].table, c.name));
  }

  // чужой карман - личный стол другого игрока: туда нельзя класть и оттуда нельзя брать
  foreignPocket(tableId, name) {
    if (!tableId) return false;
    const t = this.room.s.tables.find((x) => x.id === tableId);
    return !!(t && t.pocket && t.pocket !== name);
  }

  reconcileOrphanedHolds() {
    const orphans = new Set();
    for (const cid of this.room.held.values()) {
      if (!this.clients.has(cid)) orphans.add(cid);
    }
    for (const cid of orphans) {
      const upd = this.room.release(cid);
      if (upd.length) this.broadcast({ t: 'groups', upd, del: [] });
    }
  }

  // очки и права привязаны к имени - два игрока с одним ником не должны их делить
  uniqueName(name, selfId) {
    name = name.trim() || 'Player';
    const taken = (n) => [...this.clients.values()].some((o) => o.id !== selfId && o.ready && o.name.toLowerCase() === n.toLowerCase());
    if (!taken(name)) return name;
    for (let i = 2; i < 100; i++) { const n = `${name.slice(0, 20)} ${i}`; if (!taken(n)) return n; }
    return name.slice(0, 16) + ' ' + Math.random().toString(16).slice(2, 8);
  }

  players() {
    return [...this.clients.values()].filter((c) => c.ready).map((c) => ({
      id: c.id, name: c.name, color: c.color, host: c.local,
      rights: this.room.rightsOf(c.name, c.local),
      card: c.card || null,
    }));
  }

  recordMoveHistory(clientId, items) {
    const now = Date.now();
    const snap = [];
    for (const it of items) {
      const g = this.room.s.groups[it.gid];
      if (!g) continue;
      snap.push({ gid: g.id, table: g.table, x: g.x, y: g.y, rot: g.rot, n: g.pieces.length });
    }
    if (!snap.length) return;
    this.moveHistory.push({ ts: now, by: clientId, snap });
    const cutoff = now - REVERT_WINDOW_MS;
    while (this.moveHistory.length > 500 || (this.moveHistory.length && this.moveHistory[0].ts < cutoff)) {
      this.moveHistory.shift();
    }
  }

  revertClient(clientId) {
    const now = Date.now();
    const cutoff = now - REVERT_WINDOW_MS;
    const earliest = new Map();
    for (const entry of this.moveHistory) {
      if (entry.ts < cutoff || entry.by !== clientId) continue;
      for (const b of entry.snap) {
        if (!earliest.has(b.gid)) earliest.set(b.gid, b);
      }
    }
    if (!earliest.size) return [];
    const items = [];
    for (const b of earliest.values()) {
      const g = this.room.s.groups[b.gid];
      if (!g || g.locked || g.pieces.length !== b.n) continue;
      items.push({ gid: b.gid, table: b.table, x: b.x, y: b.y, rot: b.rot });
    }
    if (!items.length) return [];
    const res = this.room.place('__host_revert__', 'Host', items, { snap: false, release: true });
    if (res.upd.length) {
      this.broadcast({ t: 'groups', upd: res.upd, del: res.del });
      this.record(res.upd, res.del);
      this.changed();
    }
    return res.upd;
  }

  handle(c, m) {
    if (m.t === 'hello') {
      if (c.ready) return;
      if (m.proto !== PROTOCOL_VERSION) {
        this.send(c, { t: 'error', fatal: true, text: 'Different app versions. Update to the same version.' });
        this.disconnect(c);
        return;
      }
      c.name = this.uniqueName(String(m.name || 'Player').slice(0, 24), c.id);
      c.color = /^#[0-9a-f]{6}$/i.test(m.color || '') ? m.color : '#e0a030';
      c.card = sanitizeCard(m.card, { name: c.name, color: c.color });
      c.ready = true;
      this.clients.set(c.id, c);
      this.send(c, { t: 'welcome', you: c.id, host: c.local, state: this.room.snapshot(), now: Date.now(), players: this.players() });
      this.sendImage(c);
      this.broadcast({ t: 'players', players: this.players() });
      this.broadcast({ t: 'system', text: `${c.name} joined the room` }, c.id);
      return;
    }
    if (!c.ready) return;
    const R = this.room;
    const need = Object.hasOwn(NEED, m.t) ? NEED[m.t] : null;
    if (need) {
      const ok = need === 'host' ? c.local : R.rightsOf(c.name, c.local)[need];
      if (!ok) {
        this.send(c, { t: 'denied', op: m.t, right: need, text: need === 'host' ? 'Only the room host can do that' : `Host disabled: ${RIGHTS[need]?.toLowerCase()}` });
        if (m.t === 'grab') this.send(c, { t: 'grabbed', ok: [], denied: arr(m.gids), req: m.req });
        if (m.t === 'place' || m.t === 'batch' || m.t === 'flip' || m.t === 'lock') this.send(c, { t: 'resync', state: R.snapshot() });
        return;
      }
    }
    if (/^(jb|media)/.test(m.t)) { this.jukebox?.handle(c, m); return; }
    switch (m.t) {
      case 'grab': {
        const gids = arr(m.gids);
        const mine = this.allowedGids(c, gids);
        const res = R.grab(c.id, mine);
        for (const id of gids) if (!mine.includes(id)) res.denied.push(id);
        this.send(c, { t: 'grabbed', ok: res.ok, denied: res.denied, req: m.req });
        if (res.upd.length) this.broadcast({ t: 'groups', upd: res.upd, del: [] });
        break;
      }
      case 'drag': {
        const poses = arr(m.poses).slice(0, 5000).filter((p) => Array.isArray(p) && this.has(p[0]))
          .map((p) => [p[0], num(p[1]), num(p[2]), ((p[3] | 0) % 4 + 4) % 4]);
        this.relay('drag', { t: 'drag', by: c.id, table: String(m.table || '').slice(0, 40), poses });
        break;
      }
      case 'release': {
        const upd = R.release(c.id, arr(m.gids));
        if (upd.length) this.broadcast({ t: 'groups', upd, del: [] });
        break;
      }
      case 'place': {
        this.dropRelay(c.id);
        const items = this.allowedItems(c, m.items);
        // Detect raced groups (locked or held by someone else) for targeted position_correction
        const raced = [];
        for (const it of items) {
          const g = R.s.groups[it.gid];
          if (g && (g.locked || !R.canTouch(g, c.id))) raced.push(R.pub(g));
        }
        if (!c.local) this.recordMoveHistory(c.id, items);
        const res = R.place(c.id, c.name, items, { snap: !!m.snap, release: !!m.release });
        this.broadcast({ t: 'groups', upd: res.upd, del: res.del, by: c.id });
        if (raced.length) this.send(c, { t: 'position_correction', groups: raced });
        this.record(res.upd, res.del);
        if (res.snaps) this.broadcast({ t: 'snap', by: c.id, n: res.snaps, big: res.upd.some((g) => g.pieces.length >= 25), pts: res.points, combo: res.combo, points: R.s.stats.points });
        if (res.completed) this.broadcast({ t: 'complete', stats: R.s.stats });
        this.changed();
        break;
      }
      case 'flip': {
        const gids = this.allowedGids(c, m.gids);
        const raced = [];
        for (const id of gids) {
          const g = R.s.groups[id];
          if (g && (g.locked || !R.canTouch(g, c.id))) raced.push(R.pub(g));
        }
        const upd = R.flip(c.id, gids, { pivot: m.pivot || null, mirror: !!m.mirror });
        if (upd.length) this.broadcast({ t: 'groups', upd, del: [], by: c.id, flip: true });
        if (raced.length) this.send(c, { t: 'position_correction', groups: raced });
        this.record(upd);
        this.changed();
        break;
      }
      case 'lock': {
        const gids = this.allowedGids(c, m.gids);
        const raced = [];
        for (const id of gids) {
          const g = R.s.groups[id];
          if (g && !R.canTouch(g, c.id)) raced.push(R.pub(g));
        }
        const upd = R.setLocked(c.id, gids, !!m.locked);
        if (upd.length) this.broadcast({ t: 'groups', upd, del: [] });
        if (raced.length) this.send(c, { t: 'position_correction', groups: raced });
        this.changed();
        break;
      }
      case 'pour': {
        const table = R.s.tables.some((t) => t.id === m.table) ? m.table : MAIN_TABLE;
        const res = R.pour(Math.max(1, m.count | 0), table, +m.x || 0, +m.y || 0);
        this.broadcast({ t: 'groups', upd: res.upd, del: [], poured: res.gids, by: c.id, from: { x: +m.x || 0, y: +m.y || 0 } });
        this.record(res.upd);
        this.changed();
        break;
      }
      case 'batch': {
        // создать столы (с временными id) и разложить кусочки - одной операцией
        const map = Object.create(null);
        for (const t of arr(m.tables).slice(0, 50)) {
          if (!t || typeof t !== 'object' || R.s.tables.length >= MAX_TABLES) break;
          const parent = map[t.parent] || t.parent;
          const nt = R.tableCreate({ ...t, parent });
          map[t.tmp] = nt.id;
        }
        if (arr(m.tables).length) this.broadcast({ t: 'tables', tables: R.s.tables });
        const items = this.allowedItems(c, arr(m.items).filter((it) => it && typeof it === 'object').map((it) => ({ ...it, table: map[it.table] || it.table })));
        if (!c.local) this.recordMoveHistory(c.id, items);
        const res = R.place(c.id, c.name, items, { snap: !!m.snap, release: true });
        this.broadcast({ t: 'groups', upd: res.upd, del: res.del, by: c.id });
        this.record(res.upd, res.del);
        this.send(c, { t: 'batchDone', req: m.req, map });
        this.changed();
        break;
      }
      case 'tableCreate': {
        if (R.s.tables.length >= MAX_TABLES) { this.send(c, { t: 'denied', text: 'Too many tables' }); this.send(c, { t: 'tableCreated', req: m.req, id: null }); break; }
        const nt = R.tableCreate(m.table && typeof m.table === 'object' ? m.table : {});
        this.broadcast({ t: 'tables', tables: R.s.tables });
        this.send(c, { t: 'tableCreated', req: m.req, id: nt.id });
        this.changed();
        break;
      }
      case 'tableUpdate':
        if (R.tableUpdate(m.id, obj(m.patch))) this.broadcast({ t: 'tables', tables: R.s.tables });
        this.changed();
        break;
      case 'tableDelete': {
        const upd = R.tableDelete(m.id);
        if (upd) {
          this.broadcast({ t: 'tables', tables: R.s.tables });
          if (upd.length) { this.broadcast({ t: 'groups', upd, del: [] }); this.record(upd); }
        }
        this.changed();
        break;
      }
      case 'options': {
        const upd = R.setOptions(obj(m.patch));
        this.broadcast({ t: 'options', options: R.s.options });
        if (upd.length) { this.broadcast({ t: 'groups', upd, del: [] }); this.record(upd); }
        this.changed();
        break;
      }
      case 'rename':
        R.s.name = String(m.name || '').slice(0, 80) || R.s.name;
        this.broadcast({ t: 'roomName', name: R.s.name });
        this.changed();
        break;
      case 'cursor':
        this.relay('cursor', { t: 'cursor', id: c.id, name: c.name, color: c.color, table: String(m.table || '').slice(0, 40), x: num(m.x), y: num(m.y) });
        break;
      case 'chat': {
        const text = String(m.text || '').trim().slice(0, 500);
        if (text) this.broadcast({ t: 'chat', from: c.name, color: c.color, text, ts: Date.now() });
        break;
      }
      case 'perms': {
        R.setRights(String(m.name || '').slice(0, 24), obj(m.rights));
        this.broadcast({ t: 'players', players: this.players() });
        this.changed();
        break;
      }
      case 'kick': {
        const target = this.clients.get(m.id);
        if (target && !target.local) {
          if (m.revert) this.revertClient(target.id);
          this.send(target, { t: 'kicked', reason: 'The host kicked you from the room' });
          this.disconnect(target);
        }
        break;
      }
      case 'revert': {
        if (typeof m.id === 'string') this.revertClient(m.id);
        break;
      }
      case 'profile':
        c.name = this.uniqueName(String(m.name || c.name).slice(0, 24), c.id);
        if (/^#[0-9a-f]{6}$/i.test(m.color || '')) c.color = m.color;
        if (m.card) c.card = sanitizeCard(m.card, { name: c.name, color: c.color });
        else if (c.card) c.card = { ...c.card, name: c.name, color: c.color };
        this.broadcast({ t: 'players', players: this.players() });
        break;
      case 'achievement': {
        const achId = typeof m.id === 'string' && ACH_MAP[m.id] ? m.id : null;
        if (!achId) break;
        const now = Date.now();
        if (!c._sentAch) c._sentAch = new Set();
        if (c._sentAch.has(achId)) break;
        c._achWin = (c._achWin || []).filter((t) => now - t < 10000);
        if (c._achWin.length >= 8) break;
        c._achWin.push(now);
        c._sentAch.add(achId);
        this.broadcast({ t: 'achievement', from: c.id, name: c.name, color: c.color, achId, ts: now }, c.id);
        break;
      }
      case 'friendReq': {
        const target = this.clients.get(m.to);
        if (!target || !target.ready || target.id === c.id) break;
        const now = Date.now();
        if (!c._fReqTs) c._fReqTs = new Map();
        if (now - (c._fReqTs.get(target.id) || 0) < 2000) break;
        c._fReqTs.set(target.id, now);
        const address = typeof m.address === 'string' ? m.address.trim().slice(0, 120) : '';
        this.send(target, { t: 'friendReq', from: c.id, name: c.name, color: c.color, card: c.card || null, address });
        break;
      }
      case 'friendRes': {
        const target = this.clients.get(m.to);
        if (!target || !target.ready || target.id === c.id) break;
        const accept = !!m.accept;
        const address = accept && typeof m.address === 'string' ? m.address.trim().slice(0, 120) : '';
        this.send(target, { t: 'friendRes', from: c.id, name: c.name, color: c.color, accept, card: accept ? (c.card || null) : null, address });
        break;
      }
      case 'resync':
        this.send(c, { t: 'resync', state: R.snapshot() });
        break;
    }
  }
}
