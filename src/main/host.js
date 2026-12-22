// Сервер комнаты. Живёт в главном процессе у хозяина.
// Свой клиент подключается через 127.0.0.1, друзья - через сеть (LAN / Radmin / ZeroTier / Tailscale).

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { Jukebox } from './jukebox.js';
import { RoomCore } from '../shared/room-core.js';

export const DEFAULT_PORT = 47800;
export const COALESCE_TICK_MS = 20;            // 50 Hz move/cursor coalescing
export const BACKPRESSURE_THRESHOLD = 64 * 1024; // 64 KB socket buffer soft cap
export const MAX_BUFFERED_BYTES = 32 * 1024 * 1024; // 32 MB hard disconnect
const DRAIN_TICK_MS = 50;
const STREAM_CHUNK = 48 * 1024;   // картинки и музыка идут кусками, между ними пролезают ходы игроков
const PING_MS = 15000;
const MAX_MISSED_PINGS = 4;       // минута молчания - связь потеряна (медленный канал успевает ответить)
const HELLO_TIMEOUT_MS = 20000;
const MAX_CONNECTIONS = 40;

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

export class RoomHost extends RoomCore {
  constructor({ state, image, onChange, timelinePath, mediaDir }) {
    super(state);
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
    this.image = image; // { mime, data: Buffer, back: Buffer|null }
    this.onChange = onChange || (() => {});
    this.sockets = new Set();
    this.nextClient = 1;
    this.servers = { local: null, lan: null };
    this.pendingDrags = new Map();    // byClientId -> { table, poses }
    this.pendingCursors = new Map();  // byClientId -> { id, name, color, table, x, y }
    this.coalesceTimer = setInterval(() => this.flushCoalesced(), COALESCE_TICK_MS);
    this.drainTimer = setInterval(() => this.drainBackpressure(), DRAIN_TICK_MS);
    this.statsTimer = setInterval(() => this.pushStats(), 5000);
    this.pingTimer = setInterval(() => {
      for (const c of this.sockets) {
        if (++c.missed > MAX_MISSED_PINGS) { try { c.ws.terminate(); } catch {} continue; }
        try { c.ws.ping(); } catch {}
      }
      this.reconcileOrphanedHolds();
    }, PING_MS);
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
          const key = /[?&]k=([0-9a-f]+)/.exec(req.url || '')?.[1];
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
    for (const c of [...this.sockets]) if (!c.local) {
      this.send(c, { t: 'kicked', reason: 'The host closed the room to the network' });
      try { c.ws.close(); } catch {}
    }
    s.wss.close();
    s.srv.close();
  }

  lanStatus() {
    return this.servers.lan ? { open: true, port: this.servers.lan.port, addresses: lanAddresses() } : { open: false };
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
    for (const c of this.sockets) {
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
    if (this.sockets.size >= MAX_CONNECTIONS) { ws.close(1013, 'full'); return; }
    const c = {
      id: 'c' + this.nextClient++, ws, local, name: null, color: '#888888', ready: false,
      missed: 0,          // пингов подряд без ответа
      bulk: 0,            // байт картинок и музыки, которые сейчас в очереди на отправку
      streams: [],        // что ещё передать: картинка комнаты, треки
      pendingDrags: new Map(), pendingCursors: new Map(),
    };
    this.sockets.add(c);
    const helloTimer = setTimeout(() => { if (!c.ready) try { ws.close(1008, 'no hello'); } catch {} }, HELLO_TIMEOUT_MS);
    ws.on('pong', () => { c.missed = 0; });
    // ограничение частоты: обычная игра - десятки сообщений в секунду, флуд отбрасываем
    c.bucket = 600; c.bucketT = Date.now(); c.floodSince = 0;
    ws.on('message', (data) => {
      c.missed = 0;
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
    ws.on('close', () => { clearTimeout(helloTimer); this.drop(c); });
    ws.on('error', () => {});
  }

  drop(c) {
    this.sockets.delete(c);
    c.streams.length = 0;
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

  disconnect(c) { setTimeout(() => { try { c.ws.close(); } catch {} }, 100); }

  // обычные (не картинки) сообщения, которые гость не успевает принять. Много - значит, он безнадёжно отстал
  lagging(c) {
    if (c.local || (c.ws.bufferedAmount || 0) - c.bulk <= MAX_BUFFERED_BYTES) return false;
    try { c.ws.close(1008, 'backpressure'); } catch {}
    return true;
  }

  send(c, msg) {
    if (c.ws.readyState !== 1 || this.lagging(c)) return false;
    c.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
    return true;
  }

  // ---------- большие данные ----------
  // Передаём по кусочку и ждём, пока он уйдёт: медленный интернет не забивается,
  // а ходы, курсоры и проверка связи проходят в промежутках.
  // Кадр: 1 байт - что это (1 картинка, 2 оборот, 3 трек), для трека ещё 8 байт его номера, дальше данные.
  stream(c, head, data) {
    c.streams.push({ head, data, off: 0 });
    if (c.streams.length === 1) this.pump(c);
  }
  pump(c) {
    const s = c.streams[0];
    if (!s || c.ws.readyState !== 1) return;
    const part = s.data.subarray(s.off, s.off + STREAM_CHUNK);
    s.off += part.length;
    const frame = Buffer.concat([s.head, part]);
    c.bulk += frame.length;
    c.ws.send(frame, { binary: true }, () => {
      c.bulk -= frame.length;
      if (s.off >= s.data.length) c.streams.shift();
      setImmediate(() => this.pump(c));
    });
  }
  sendImage(c) {
    const { mime, data, back } = this.image;
    this.send(c, { t: 'image', mime, size: data.length, backSize: back?.length || 0 });
    this.stream(c, Buffer.from([1]), data);
    if (back) this.stream(c, Buffer.from([2]), back);
  }
  sendTrack(c, mid, data) { this.stream(c, Buffer.concat([Buffer.from([3]), Buffer.from(mid, 'hex')]), data); }

  // ---------- частые сообщения: склеиваем до 50 раз в секунду ----------
  relay(kind, msg) {
    if (kind === 'drag') this.pendingDrags.set(msg.by, msg);
    else this.pendingCursors.set(msg.id, msg);
  }
  dropRelay(id) { this.pendingDrags.delete(id); }

  sendEphemeral(c, kind, key, msg, serialized) {
    if (c.ws.readyState !== 1) return;
    if (this.lagging(c)) return;
    if (c.ws.bufferedAmount > BACKPRESSURE_THRESHOLD) {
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

  changed() { this.onChange(this.room.s); }

  pushStats() {
    if (!this.clients.size) return;
    this.room.tickActive();
    this.broadcast({ t: 'stats', stats: this.room.s.stats });
  }
}
