// Сервер комнаты. Живёт в главном процессе у хозяина.
// Свой клиент подключается через 127.0.0.1, друзья - через сеть (LAN / Radmin / ZeroTier / Tailscale).

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { Jukebox } from './jukebox.js';
import { Room, PROTOCOL_VERSION, MAIN_TABLE, RIGHTS } from '../shared/room-logic.js';
import { sanitizeCard, ACH_MAP } from '../shared/profile-logic.js';

export const DEFAULT_PORT = 47800;
export const COALESCE_TICK_MS = 20;            // 50 Hz move/cursor coalescing
export const BACKPRESSURE_THRESHOLD = 64 * 1024; // 64 KB socket buffer soft cap
export const MAX_BUFFERED_BYTES = 32 * 1024 * 1024; // 32 MB hard disconnect
const DRAIN_TICK_MS = 50;
const REVERT_WINDOW_MS = 30000;

export function lanAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const [name, list] of Object.entries(ifs)) {
    for (const a of list || []) {
      if (a.internal) continue;
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      let hint = '';
      if (/radmin/i.test(name) || a.address.startsWith('26.')) hint = 'Radmin VPN';
      else if (/zerotier/i.test(name)) hint = 'ZeroTier';
      else if (/tailscale/i.test(name) || a.address.startsWith('100.')) hint = 'Tailscale';
      else if (/hamachi/i.test(name) || a.address.startsWith('25.')) hint = 'Hamachi';
      else if (/^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(a.address)) hint = 'Local network';
      out.push({ name, address: a.address, hint });
    }
  }
  return out;
}

export class RoomHost {
  constructor({ state, image, onChange, timelinePath, mediaDir }) {
    this.room = new Room(state);
    this.jukebox = new Jukebox(this, mediaDir || path.join(os.tmpdir(), 'puzzleroom-media'));
    this.timelinePath = timelinePath || null;
    this.tlBuf = [];
    this.tlLen = new Map();
    this.tlTimer = setInterval(() => this.flushTimeline(), 1500);
    // начальная раскладка - первая строка записи (до любых ходов)
    if (this.timelinePath && !fs.existsSync(this.timelinePath)) {
      const snap = Object.values(this.room.s.groups).map((g) => this.tlEntry(g, true));
      this.tlBuf.push(JSON.stringify({ t: Date.now(), snap }));
    } else for (const g of Object.values(this.room.s.groups)) this.tlLen.set(g.id, g.pieces.length);
    this.image = image; // { mime, data: Buffer }
    this.imageB64 = image.data.toString('base64');
    this.backB64 = image.back ? image.back.toString('base64') : null;
    this.onChange = onChange || (() => {});
    this.clients = new Map();
    this.nextClient = 1;
    this.servers = { local: null, lan: null };
    this.pendingDrags = new Map();    // byClientId -> { table, poses }
    this.pendingCursors = new Map();  // byClientId -> { id, name, color, table, x, y }
    this.moveHistory = [];            // rolling 30s anti-grief revert ring buffer
    this.coalesceTimer = setInterval(() => this.flushCoalesced(), COALESCE_TICK_MS);
    this.drainTimer = setInterval(() => this.drainBackpressure(), DRAIN_TICK_MS);
    this.statsTimer = setInterval(() => this.pushStats(), 5000);
    this.pingTimer = setInterval(() => {
      for (const c of this.clients.values()) {
        if (c.alive === false) { try { c.ws.terminate(); } catch {} continue; }
        c.alive = false;
        try { c.ws.ping(); } catch {}
      }
      this.reconcileOrphanedHolds();
    }, 15000);
  }

  get roomId() { return this.room.s.id; }

  async listen(host, port) {
    const { WebSocketServer } = await import('ws');
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('PuzzleRoom host: ' + this.room.s.name);
      });
      // от гостей приходят только короткие команды - большие сообщения не принимаем
      const wss = new WebSocketServer({ server: srv, maxPayload: 8 * 1024 * 1024 });
      wss.on('connection', (ws, req) => {
        const local = host === '127.0.0.1';
        // локальный вход (права хозяина) - только с секретным ключом, чтобы сайт в браузере
        // или другая программа на этом же компьютере не могли подключиться как хозяин
        if (local) {
          const key = new URL(req.url || '/', 'http://x').searchParams.get('k');
          if (key !== this.localKey) { ws.close(1008, 'forbidden'); return; }
        }
        this.accept(ws, req, local);
      });
      srv.once('error', reject);
      srv.listen(port, host, () => {
        srv.off('error', reject);
        resolve({ srv, wss, port: srv.address().port });
      });
    });
  }

  async startLocal() {
    this.localKey ||= crypto.randomBytes(24).toString('hex');
    if (this.servers.local) return this.servers.local.port;
    this.servers.local = await this.listen('127.0.0.1', 0);
    return this.servers.local.port;
  }

  async startLan(port = DEFAULT_PORT) {
    if (this.servers.lan) return { port: this.servers.lan.port, addresses: lanAddresses() };
    this.servers.lan = await this.listen('0.0.0.0', port);
    return { port: this.servers.lan.port, addresses: lanAddresses() };
  }

  stopLan() {
    const s = this.servers.lan;
    if (!s) return;
    this.servers.lan = null;
    for (const c of [...this.clients.values()]) if (!c.local) {
      this.send(c, { t: 'kicked', reason: 'The host closed the room to the network' });
      try { c.ws.close(); } catch {}
    }
    s.wss.close();
    s.srv.close();
  }

  lanStatus() {
    return this.servers.lan ? { open: true, port: this.servers.lan.port, addresses: lanAddresses() } : { open: false };
  }

  // чужой карман - личный стол другого игрока: туда нельзя класть и оттуда нельзя брать
  foreignPocket(tableId, name) {
    if (!tableId) return false;
    const t = this.room.s.tables.find((x) => x.id === tableId);
    return !!(t && t.pocket && t.pocket !== name);
  }

  // ---------- запись ходов для видео (только когда кусочки двигаются) ----------
  record(upd, del) {
    if (!this.timelinePath || this.room.s.options.record === false) return;
    if ((!upd || !upd.length) && (!del || !del.length)) return;
    const u = (upd || []).map((g) => this.tlEntry(g));
    this.tlBuf.push(JSON.stringify({ t: Date.now(), u, d: del && del.length ? del : undefined }));
  }
  tlEntry(g, full = false) {
    const changed = full || this.tlLen.get(g.id) !== g.pieces.length;
    this.tlLen.set(g.id, g.pieces.length);
    const e = [g.id, g.table, Math.round(g.x), Math.round(g.y), g.rot, g.flipped ? 1 : 0];
    if (changed) e.push(g.pieces);
    return e;
  }
  flushTimeline() {
    if (!this.tlBuf.length || !this.timelinePath) return;
    try { fs.appendFileSync(this.timelinePath, this.tlBuf.join('\n') + '\n'); } catch (e) { console.error('timeline', e); }
    this.tlBuf = [];
  }
  timelineText() {
    this.flushTimeline();
    try { return fs.readFileSync(this.timelinePath, 'utf8'); } catch { return ''; }
  }

  close() {
    this.jukebox.cleanup();
    this.flushTimeline();
    clearInterval(this.tlTimer);
    clearInterval(this.coalesceTimer);
    clearInterval(this.drainTimer);
    clearInterval(this.statsTimer);
    clearInterval(this.pingTimer);
    for (const c of this.clients.values()) {
      if (!c.local) this.send(c, { t: 'kicked', reason: 'The host closed the room' });
      try { c.ws.close(); } catch {}
    }
    for (const k of ['local', 'lan']) {
      const s = this.servers[k];
      if (s) { s.wss.close(); s.srv.close(); this.servers[k] = null; }
    }
  }

  // ---------- клиенты ----------
  accept(ws, req, local) {
    const c = {
      id: 'c' + this.nextClient++, ws, local, name: null, color: '#888888', alive: true, ready: false,
      pendingDrags: new Map(), pendingCursors: new Map(),
    };
    ws.on('pong', () => { c.alive = true; });
    // ограничение частоты: обычная игра - десятки сообщений в секунду, флуд отбрасываем
    c.bucket = 600; c.bucketT = Date.now(); c.floodSince = 0;
    ws.on('message', (data) => {
      if (!local) {
        const now = Date.now();
        c.bucket = Math.min(600, c.bucket + ((now - c.bucketT) / 1000) * 300);
        c.bucketT = now;
        if (c.bucket < 1) {
          if (!c.floodSince) c.floodSince = now;
          else if (now - c.floodSince > 5000) { try { ws.close(1008, 'flood'); } catch {} }
          return;
        }
        c.bucket -= 1;
        if (c.bucket > 300) c.floodSince = 0; // флуд закончился, только когда запас восстановился наполовину
      }
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
      try { this.handle(c, msg); } catch (e) { console.error('host handle error', e); }
    });
    ws.on('close', () => this.drop(c));
    ws.on('error', () => {});
  }

  drop(c) {
    if (!this.clients.has(c.id)) return;
    this.clients.delete(c.id);
    this.pendingDrags.delete(c.id);
    this.pendingCursors.delete(c.id);
    for (const o of this.clients.values()) {
      o.pendingDrags.delete(c.id);
      o.pendingCursors.delete(c.id);
    }
    this.jukebox.dropClient(c);
    const upd = this.room.release(c.id);
    if (upd.length) this.broadcast({ t: 'groups', upd, del: [] });
    this.broadcast({ t: 'players', players: this.players() });
    this.broadcast({ t: 'cursor', id: c.id, gone: true });
    if (c.name) this.broadcast({ t: 'system', text: `${c.name} left` });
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
    return name.slice(0, 16) + ' ' + crypto.randomBytes(3).toString('hex');
  }

  players() {
    return [...this.clients.values()].filter((c) => c.ready).map((c) => ({
      id: c.id, name: c.name, color: c.color, host: c.local,
      rights: this.room.rightsOf(c.name, c.local),
      card: c.card || null,
    }));
  }

  send(c, msg) {
    if (c.ws.readyState !== 1) return false;
    const buf = c.ws.bufferedAmount || 0;
    if (!c.local && buf > MAX_BUFFERED_BYTES) {
      try { c.ws.close(1008, 'backpressure'); } catch {}
      return false;
    }
    c.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
    return true;
  }

  sendEphemeral(c, kind, key, msg, serialized) {
    if (c.ws.readyState !== 1) return;
    const buf = c.ws.bufferedAmount || 0;
    if (!c.local && buf > MAX_BUFFERED_BYTES) {
      try { c.ws.close(1008, 'backpressure'); } catch {}
      return;
    }
    if (buf > BACKPRESSURE_THRESHOLD) {
      if (kind === 'drag') c.pendingDrags.set(key, msg);
      else c.pendingCursors.set(key, msg);
      return;
    }
    c.ws.send(serialized);
  }

  flushCoalesced() {
    if (this.pendingDrags.size) {
      for (const [by, msg] of this.pendingDrags) {
        const s = JSON.stringify(msg);
        for (const c of this.clients.values()) {
          if (c.ready && c.id !== by) this.sendEphemeral(c, 'drag', by, msg, s);
        }
      }
      this.pendingDrags.clear();
    }
    if (this.pendingCursors.size) {
      for (const [by, msg] of this.pendingCursors) {
        const s = JSON.stringify(msg);
        for (const c of this.clients.values()) {
          if (c.ready && c.id !== by) this.sendEphemeral(c, 'cursor', by, msg, s);
        }
      }
      this.pendingCursors.clear();
    }
  }

  drainBackpressure() {
    for (const c of this.clients.values()) {
      if (!c.ready || c.ws.readyState !== 1) continue;
      if ((c.ws.bufferedAmount || 0) > BACKPRESSURE_THRESHOLD) continue;
      if (c.pendingDrags.size) {
        for (const msg of c.pendingDrags.values()) this.send(c, msg);
        c.pendingDrags.clear();
      }
      if (c.pendingCursors.size) {
        for (const msg of c.pendingCursors.values()) this.send(c, msg);
        c.pendingCursors.clear();
      }
    }
  }

  broadcast(msg, exceptId) {
    // Flush pending coalesced ephemeral moves before reliable mutations to preserve causal order
    if (msg && msg.t !== 'stats') this.flushCoalesced();
    const s = JSON.stringify(msg);
    for (const c of this.clients.values()) if (c.ready && c.id !== exceptId) this.send(c, s);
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

  changed() { this.onChange(this.room.s); }

  pushStats() {
    if (!this.clients.size) return;
    this.room.tickActive();
    this.broadcast({ t: 'stats', stats: this.room.s.stats });
  }

  handle(c, m) {
    if (m.t === 'hello') {
      if (m.proto !== PROTOCOL_VERSION) {
        this.send(c, { t: 'error', fatal: true, text: 'Different app versions. Update to the same version.' });
        c.ws.close();
        return;
      }
      c.name = this.uniqueName(String(m.name || 'Player').slice(0, 24), c.id);
      c.color = /^#[0-9a-f]{6}$/i.test(m.color || '') ? m.color : '#e0a030';
      c.card = sanitizeCard(m.card, { name: c.name, color: c.color });
      c.ready = true;
      this.clients.set(c.id, c);
      this.send(c, {
        t: 'welcome', you: c.id, host: c.local,
        state: this.room.snapshot(),
        now: Date.now(),
        image: { mime: this.image.mime, data: this.imageB64, back: this.backB64 },
        players: this.players(),
      });
      this.broadcast({ t: 'players', players: this.players() });
      this.broadcast({ t: 'system', text: `${c.name} joined the room` }, c.id);
      return;
    }
    if (!c.ready) return;
    const R = this.room;
    // права: какое действие требует какого разрешения
    const NEED = { grab: 'move', drag: 'move', place: 'move', release: null, flip: 'flip', lock: 'lock', pour: 'pour', batch: 'tables',
      tableCreate: 'tables', tableUpdate: 'tables', tableDelete: 'tables', options: 'rules', rename: 'rules', chat: 'chat', perms: 'host', kick: 'host', revert: 'host',
      jbAddUrl: 'music', mediaBegin: 'music', mediaChunk: 'music', mediaEnd: 'music', jbSkip: 'music', jbPause: 'music', jbRemove: 'music' };
    const need = NEED[m.t];
    if (need) {
      const ok = need === 'host' ? c.local : R.rightsOf(c.name, c.local)[need];
      if (!ok) {
        this.send(c, { t: 'denied', op: m.t, right: need, text: need === 'host' ? 'Only the room host can do that' : `Host disabled: ${RIGHTS[need]?.toLowerCase()}` });
        if (m.t === 'grab') this.send(c, { t: 'grabbed', ok: [], denied: arr(m.gids), req: m.req });
        if (m.t === 'place' || m.t === 'batch' || m.t === 'flip' || m.t === 'lock') this.send(c, { t: 'resync', state: R.snapshot() });
        return;
      }
    }
    if (/^(jb|media)/.test(m.t)) { this.jukebox.handle(c, m); return; }
    switch (m.t) {
      case 'grab': {
        const gids = arr(m.gids);
        const mine = gids.filter((id) => !this.foreignPocket(R.s.groups[id]?.table, c.name));
        const res = R.grab(c.id, mine);
        for (const id of gids) if (!mine.includes(id)) res.denied.push(id);
        this.send(c, { t: 'grabbed', ok: res.ok, denied: res.denied, req: m.req });
        if (res.upd.length) this.broadcast({ t: 'groups', upd: res.upd, del: [] });
        break;
      }
      case 'drag': {
        const poses = arr(m.poses).slice(0, 5000).filter((p) => Array.isArray(p) && typeof p[0] === 'string' && R.s.groups[p[0]])
          .map((p) => [p[0], num(p[1]), num(p[2]), ((p[3] | 0) % 4 + 4) % 4]);
        this.pendingDrags.set(c.id, { t: 'drag', by: c.id, table: String(m.table || '').slice(0, 40), poses });
        break;
      }
      case 'release': {
        const upd = R.release(c.id, arr(m.gids));
        if (upd.length) this.broadcast({ t: 'groups', upd, del: [] });
        break;
      }
      case 'place': {
        this.pendingDrags.delete(c.id);
        const rawItems = arr(m.items);
        const items = rawItems.filter((it) => !this.foreignPocket(it.table, c.name) && !this.foreignPocket(R.s.groups[it.gid]?.table, c.name));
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
        const gids = arr(m.gids);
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
        const gids = arr(m.gids);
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
        const map = {};
        for (const t of arr(m.tables).slice(0, 50)) {
          if (!t || typeof t !== 'object' || R.s.tables.length >= MAX_TABLES) break;
          const parent = map[t.parent] || t.parent;
          const nt = R.tableCreate({ ...t, parent });
          map[t.tmp] = nt.id;
        }
        if (arr(m.tables).length) this.broadcast({ t: 'tables', tables: R.s.tables });
        const items = arr(m.items).map((it) => ({ ...it, table: map[it.table] || it.table }));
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
        if (R.tableUpdate(m.id, m.patch || {})) this.broadcast({ t: 'tables', tables: R.s.tables });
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
        const upd = R.setOptions(m.patch || {});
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
        this.pendingCursors.set(c.id, { t: 'cursor', id: c.id, name: c.name, color: c.color, table: String(m.table || '').slice(0, 40), x: num(m.x), y: num(m.y) });
        break;
      case 'chat': {
        const text = String(m.text || '').trim().slice(0, 500);
        if (text) this.broadcast({ t: 'chat', from: c.name, color: c.color, text, ts: Date.now() });
        break;
      }
      case 'perms': {
        R.setRights(String(m.name || ''), m.rights || {});
        this.broadcast({ t: 'players', players: this.players() });
        this.changed();
        break;
      }
      case 'kick': {
        const target = this.clients.get(m.id);
        if (target && !target.local) {
          if (m.revert) this.revertClient(target.id);
          this.send(target, { t: 'kicked', reason: 'The host kicked you from the room' });
          setTimeout(() => { try { target.ws.close(); } catch {} }, 100);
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

const MAX_TABLES = 400;
function arr(v) { return Array.isArray(v) ? v : []; }
function num(v) { const n = +v; return Number.isFinite(n) ? Math.max(-1e7, Math.min(1e7, n)) : 0; }
