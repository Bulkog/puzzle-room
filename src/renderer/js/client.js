// Подключение к комнате и локальная копия состояния

import { generatePuzzle, rectToWorld } from '../../shared/geometry.js';
import { PROTOCOL_VERSION, MAIN_TABLE, BOX } from '../../shared/room-logic.js';
import { getLocalRoomSession } from './platform-mobile.js';

export { MAIN_TABLE, BOX };

class Emitter {
  constructor() { this.h = new Map(); }
  on(ev, fn) { if (!this.h.has(ev)) this.h.set(ev, new Set()); this.h.get(ev).add(fn); return () => this.h.get(ev)?.delete(fn); }
  emit(ev, ...a) { for (const fn of this.h.get(ev) || []) { try { fn(...a); } catch (e) { console.error(e); } } }
}

export class Client extends Emitter {
  constructor() {
    super();
    this.ws = null;
    this.reqId = 1;
    this.pending = new Map();
    this.you = null;
    this.isHost = false;
    this.players = [];
    this.remoteDrags = new Map();
    this.cursors = new Map();
    this.closedByUs = false;
  }

  connect(url, profile) {
    this.url = url;
    if (typeof url === 'string' && url.startsWith('local://')) {
      const roomId = url.slice('local://'.length);
      const sess = getLocalRoomSession(roomId);
      if (!sess) return Promise.reject(new Error('Local room session not found'));
      this.localSession = sess;
      return new Promise((resolve, reject) => {
        let settled = false;
        sess.onMsg = async (m) => {
          if (m.t === 'welcome') {
            try {
              await this.init(m);
              settled = true;
              resolve(this);
            } catch (e) { settled = true; reject(e); }
            return;
          }
          this.handle(m);
        };
        sess.receive({ t: 'hello', proto: PROTOCOL_VERSION, name: profile.name, color: profile.color, card: profile.card || null });
      });
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; reject(new Error('No answer from the host. Check the IP, the port and that the room is open to the network.')); try { ws.close(); } catch {} }
      }, 15000);
      ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', proto: PROTOCOL_VERSION, name: profile.name, color: profile.color, card: profile.card || null }));
      ws.onerror = () => {
        if (!settled) { settled = true; clearTimeout(timer); reject(new Error('Couldn\'t connect. Check the IP and port, and that your friend\'s room is open to the network.')); }
      };
      ws.onclose = () => {
        clearTimeout(timer);
        if (!settled) { settled = true; reject(new Error('Connection closed')); return; }
        if (!this.closedByUs) this.emit('close');
      };
      ws.onmessage = async (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.t === 'welcome') {
          try {
            await this.init(m);
            settled = true; clearTimeout(timer);
            resolve(this);
          } catch (e) { settled = true; clearTimeout(timer); reject(e); }
          return;
        }
        if (m.t === 'error' && m.fatal && !settled) { settled = true; clearTimeout(timer); reject(new Error(m.text)); return; }
        this.handle(m);
      };
    });
  }

  close() {
    this.closedByUs = true;
    try { this.ws?.close(); } catch {}
    if (this.localSession) {
      this.localSession.onMsg = null;
      this.localSession = null;
    }
    if (this.video) {
      try { this.video.pause(); this.video.removeAttribute('src'); this.video.load(); } catch {}
      this.video = null;
    }
    if (this.videoUrl) { try { URL.revokeObjectURL(this.videoUrl); } catch {} this.videoUrl = null; }
  }

  send(m) {
    if (this.localSession) { this.localSession.receive(m); return; }
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  request(m, replyType) {
    const req = this.reqId++;
    return new Promise((resolve) => {
      this.pending.set(req, { resolve, replyType });
      this.send({ ...m, req });
      setTimeout(() => { if (this.pending.has(req)) { this.pending.delete(req); resolve(null); } }, 10000);
    });
  }

  async init(m) {
    this.you = m.you;
    if (m.now) this.serverNow = m.now;
    this.isHost = !!m.host;
    this.players = m.players || [];
    this.setState(m.state);
    // картинка или видео (и вторая - на обороте, если пазл двусторонний)
    const decodeB64 = (b64, mime) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: mime }));
    };
    const toObjUrl = (blobOrB64, mime) => (blobOrB64 instanceof Blob ? URL.createObjectURL(blobOrB64) : decodeB64(blobOrB64, mime));
    const loadImg = async (blobOrB64, mime) => {
      const url = toObjUrl(blobOrB64, mime);
      const img = await new Promise((res, rej) => {
        const im = new Image();
        im.onload = () => res(im);
        im.onerror = () => rej(new Error('Couldn\'t load the room\'s picture'));
        im.src = url;
      });
      return { url, img };
    };
    const imgMeta = this.state.image || {};
    const targetW = imgMeta.width || 0;
    const targetH = imgMeta.height || 0;
    const crop = imgMeta.crop && imgMeta.crop.w > 0 && imgMeta.crop.h > 0 ? imgMeta.crop : null;
    const frontSrc = m.image.blob || m.image.data;

    if (String(m.image.mime || '').toLowerCase().startsWith('video/')) {
      const url = toObjUrl(frontSrc, m.image.mime);
      const vid = document.createElement('video');
      vid.muted = true;
      vid.loop = true;
      vid.playsInline = true;
      vid.preload = 'auto';
      vid.src = url;
      await new Promise((res, rej) => {
        const ok = () => { cleanup(); res(); };
        const err = () => { cleanup(); rej(new Error('Couldn\'t load the room\'s video')); };
        const cleanup = () => { vid.removeEventListener('loadeddata', ok); vid.removeEventListener('error', err); };
        vid.addEventListener('loadeddata', ok, { once: true });
        vid.addEventListener('error', err, { once: true });
      });
      const cw = targetW || vid.videoWidth || 640;
      const ch = targetH || vid.videoHeight || 480;
      const cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      const ctx = cv.getContext('2d');
      this.video = vid;
      this.videoUrl = url;
      this._videoCanvas = cv;
      this._videoCtx = ctx;
      this._videoCrop = crop || { x: 0, y: 0, w: vid.videoWidth || cw, h: vid.videoHeight || ch };
      this.image = cv;
      this.updateVideoFrame();
      this.imageUrl = cv.toDataURL('image/jpeg', 0.85);
      vid.play().catch(() => {});
    } else {
      const front = await loadImg(frontSrc, m.image.mime);
      const needTransform = crop || (targetW && targetH && (front.img.naturalWidth !== targetW || front.img.naturalHeight !== targetH));
      if (needTransform && targetW > 0 && targetH > 0) {
        const cv = document.createElement('canvas');
        cv.width = targetW; cv.height = targetH;
        const g = cv.getContext('2d');
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, targetW, targetH);
        g.imageSmoothingQuality = 'high';
        const sx = crop ? crop.x : 0;
        const sy = crop ? crop.y : 0;
        const sw = crop ? crop.w : front.img.naturalWidth;
        const sh = crop ? crop.h : front.img.naturalHeight;
        g.drawImage(front.img, sx, sy, sw, sh, 0, 0, targetW, targetH);
        this.image = cv;
        this.imageUrl = cv.toDataURL('image/jpeg', 0.92);
        try { URL.revokeObjectURL(front.url); } catch {}
      } else {
        this.imageUrl = front.url;
        this.image = front.img;
      }
    }
    const backSrc = m.image.backBlob || m.image.back;
    if (backSrc) { const b = await loadImg(backSrc, m.image.backMime || 'image/jpeg'); this.backImage = b.img; this.backImageUrl = b.url; }
  }

  updateVideoFrame() {
    if (!this.video || !this._videoCtx || this.video.readyState < 2) return false;
    const c = this._videoCrop;
    this._videoCtx.drawImage(this.video, c.x, c.y, c.w, c.h, 0, 0, this._videoCanvas.width, this._videoCanvas.height);
    return true;
  }

  setState(state) {
    this.state = state;
    if (!this.geo || this.geoKey !== state.id + state.puzzle.seed) {
      this.geo = generatePuzzle({ ...state.puzzle, width: state.image.width, height: state.image.height });
      this.geoKey = state.id + state.puzzle.seed;
    }
    this.rebuildIndex();
  }

  rebuildIndex() {
    this.pieceGroup = new Map();
    for (const g of Object.values(this.state.groups)) for (const p of g.pieces) this.pieceGroup.set(p, g.id);
  }

  handle(m) {
    switch (m.t) {
      case 'groups': {
        for (const id of m.del || []) delete this.state.groups[id];
        for (const g of m.upd || []) {
          const old = this.state.groups[g.id];
          this.state.groups[g.id] = g;
          if (old) old._dead = old.pieces.length !== g.pieces.length;
        }
        for (const g of m.upd || []) for (const p of g.pieces) this.pieceGroup.set(p, g.id);
        // чужое перетаскивание закончилось
        if (m.by && m.by !== this.you) this.remoteDrags.delete(m.by);
        this.emit('groups', m);
        if (m.poured) this.emit('poured', m);
        break;
      }
      case 'grabbed': {
        const p = this.pending.get(m.req);
        if (p) { this.pending.delete(m.req); p.resolve(m); }
        this.emit('grabbed', m);
        break;
      }
      case 'batchDone':
      case 'mediaAck':
      case 'tableCreated': {
        const p = this.pending.get(m.req);
        if (p) { this.pending.delete(m.req); p.resolve(m); }
        break;
      }
      case 'drag':
        this.remoteDrags.set(m.by, { table: m.table, poses: m.poses, t: performance.now() });
        this.emit('drag', m);
        break;
      case 'tables': this.state.tables = m.tables; this.emit('tables'); break;
      case 'options': this.state.options = m.options; this.emit('options'); break;
      case 'players': this.players = m.players; this.emit('players'); break;
      case 'cursor':
        if (m.gone) this.cursors.delete(m.id);
        else this.cursors.set(m.id, { ...m, ts: performance.now() });
        this.emit('cursor', m);
        break;
      case 'chat': this.emit('chat', m); break;
      case 'system': this.emit('system', m); break;
      case 'snap': this.emit('snap', m); break;
      case 'complete': this.state.stats = m.stats; this.emit('complete', m); break;
      case 'stats': this.state.stats = m.stats; this.emit('stats'); break;
      case 'jukebox':
        this.state.jukebox = { queue: m.queue || [], current: m.current || null };
        if (m.spent) this.state.stats.spent = m.spent;
        this.emit('jukebox', m);
        break;
      case 'mediaData': this.emit('mediaData', m); break;
      case 'roomName': this.state.name = m.name; this.emit('roomName'); break;
      case 'position_correction': {
        for (const g of m.groups || []) {
          this.state.groups[g.id] = g;
          for (const p of g.pieces) this.pieceGroup.set(p, g.id);
        }
        this.emit('groups', { upd: m.groups || [], del: [] });
        break;
      }
      case 'resync': this.setState(m.state); this.emit('resync'); break;
      case 'kicked': this.emit('kicked', m); break;
      case 'denied': this.emit('denied', m); break;
      case 'error': this.emit('error', m); break;
      case 'achievement': this.emit('achievement', m); break;
      case 'friendReq': this.emit('friendReq', m); break;
      case 'friendRes': this.emit('friendRes', m); break;
    }
  }

  // ---------- удобные функции ----------
  get board() { return this.state.board; }
  get assembly() { return this.state.assembly; }
  get options() { return this.state.options; }
  group(gid) { return this.state.groups[gid]; }
  groupOfPiece(pid) { return this.state.groups[this.pieceGroup.get(pid)]; }
  table(id) { return this.state.tables.find((t) => t.id === id); }
  groupsOn(table) { return Object.values(this.state.groups).filter((g) => g.table === table); }
  boxCount() { let n = 0; for (const g of Object.values(this.state.groups)) if (g.table === BOX) n++; return n; }
  progress() {
    const n = this.geo.count, gc = Object.keys(this.state.groups).length;
    return n <= 1 ? 1 : (n - gc) / (n - 1);
  }

  // Прямоугольник группы в координатах картинки (ядро / полный с ключами)
  groupImageBox(g, full = true) {
    // кэш: объект группы заменяется при каждом обновлении с сервера, а склейка меняет число кусочков
    let c = this._boxCache?.get(g);
    if (!c || c.n !== g.pieces.length) {
      c = { n: g.pieces.length, full: this._calcBox(g, true), core: this._calcBox(g, false) };
      if (!this._boxCache) this._boxCache = new WeakMap();
      this._boxCache.set(g, c);
    }
    return full ? c.full : c.core;
  }
  _calcBox(g, full) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of g.pieces) {
      const b = full ? this.geo.pieces[p].bbox : this.geo.pieces[p].core;
      if (b.x0 < x0) x0 = b.x0; if (b.y0 < y0) y0 = b.y0; if (b.x1 > x1) x1 = b.x1; if (b.y1 > y1) y1 = b.y1;
    }
    return { x0, y0, x1, y1 };
  }
  groupWorldBox(g, pose = g, full = true) {
    return rectToWorld(pose, this.groupImageBox(g, full));
  }
  groupCenter(g, pose = g) {
    const b = this.groupWorldBox(g, pose, false);
    return { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };
  }
  // как на сервере: центр группы не выходит за край стола
  clampGroup(g) {
    const B = this.board;
    if (!B) return g;
    const c = this.groupCenter(g);
    const pad = Math.min(this.geo.pw, this.geo.ph) * 0.3;
    g.x += Math.max(B.x0 + pad, Math.min(B.x1 - pad, c.x)) - c.x;
    g.y += Math.max(B.y0 + pad, Math.min(B.y1 - pad, c.y)) - c.y;
    return g;
  }
  tableBounds(table) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
    for (const g of Object.values(this.state.groups)) {
      if (g.table !== table) continue;
      const b = this.groupWorldBox(g);
      x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); n++;
    }
    return n ? { x0, y0, x1, y1, n } : null;
  }
  tablePieceCount(table) {
    let n = 0;
    for (const g of Object.values(this.state.groups)) if (g.table === table) n += g.pieces.length;
    return n;
  }
  childTables(id) { return this.state.tables.filter((t) => t.parent === id); }
  tablePath(id) {
    const out = [];
    let t = this.table(id);
    while (t) { out.unshift(t); t = t.parent ? this.table(t.parent) : null; }
    return out;
  }
  // Столы в порядке дерева (для панели и хоткеев 1..9)
  tableOrder() {
    const out = [];
    const walk = (id, depth) => {
      const t = this.table(id);
      if (!t) return;
      out.push({ t, depth });
      for (const c of this.childTables(id)) if (!c.pocket) walk(c.id, depth + 1);
    };
    walk(MAIN_TABLE, 0);
    return out;
  }
  // Кусочки, которые ещё «в коробке», учитываются как не разложенные
  pocketTable(name) { return this.state.tables.find((t) => t.pocket === name); }
  get me() { return this.players.find((p) => p.id === this.you); }
  can(right) { const me = this.me; return this.isHost || !me || !me.rights || me.rights[right] !== false; }
  playerColor(id) { return this.players.find((p) => p.id === id)?.color || '#888'; }
  playerName(id) { return this.players.find((p) => p.id === id)?.name || '?'; }
}
