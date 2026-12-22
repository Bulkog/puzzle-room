// Подключение к комнате и локальная копия состояния

import { generatePuzzle, rectToWorld } from '../../shared/geometry.js';
import { PROTOCOL_VERSION, MAIN_TABLE, BOX } from '../../shared/room-logic.js';
import { getLocalRoomSession } from './platform-mobile.js';

export { MAIN_TABLE, BOX };

const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');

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

  /**
   * Подключиться и дождаться всего нужного для игры: состояния комнаты и картинки.
   * onProgress(0..1) - сколько картинки уже пришло (по медленной сети это может быть минута).
   */
  connect(url, profile, { onProgress = null } = {}) {
    this.url = url;
    const hello = { t: 'hello', proto: PROTOCOL_VERSION, name: profile.name, color: profile.color, card: profile.card || null };
    return new Promise((resolve, reject) => {
      let settled = false, welcome = null, image = null, started = false;
      const early = []; // пришло, пока комната ещё готовится
      const idle = { timer: 0, wait: (ms) => { clearTimeout(idle.timer); if (ms) idle.timer = setTimeout(() => fail('No answer from the host. Check the IP, the port and that the room is open to the network.'), ms); } };
      const fail = (text) => {
        if (settled) return;
        settled = true;
        idle.wait(0);
        this.closedByUs = true;
        try { this.ws?.close(); } catch {}
        reject(new Error(text));
      };
      const ready = async () => {
        if (started || !welcome || !image || image.got < image.size + image.backSize) return;
        started = true;
        idle.wait(0);
        try {
          const cut = (parts, mime) => (parts.length ? new Blob(parts, { type: mime }) : null);
          await this.init(welcome, {
            mime: image.mime,
            blob: image.blob || cut(image.front, image.mime),
            backBlob: image.backBlob || cut(image.back, 'image/jpeg'),
          });
        } catch (e) { fail(e.message); return; }
        if (settled) return;
        settled = true;
        this.live = true;
        for (const m of early) this.handle(m);
        resolve(this);
      };
      const onJson = (m) => {
        if (this.live) { this.handle(m); return; }
        if (m.t === 'error' && m.fatal) { fail(m.text); return; }
        if (m.t === 'kicked') { fail(m.reason || 'Connection closed'); return; }
        if (m.t === 'welcome') welcome = m;
        else if (m.t === 'image') image = { mime: m.mime, size: m.size || 0, backSize: m.backSize || 0, blob: m.blob, backBlob: m.backBlob, front: [], back: [], got: 0 };
        else { early.push(m); return; }
        ready();
      };
      const onBinary = (buf) => {
        const kind = new Uint8Array(buf, 0, 1)[0];
        if (kind === 3) { this.emit('mediaBytes', { mid: hex(new Uint8Array(buf, 1, 8)), bytes: new Uint8Array(buf, 9) }); return; }
        if (!image || this.live) return;
        const part = new Uint8Array(buf, 1);
        (kind === 2 ? image.back : image.front).push(part);
        image.got += part.length;
        onProgress?.(Math.min(1, image.got / Math.max(1, image.size + image.backSize)));
        ready();
      };

      if (typeof url === 'string' && url.startsWith('local://')) {
        const sess = getLocalRoomSession(url.slice('local://'.length));
        if (!sess) { fail('Local room session not found'); return; }
        this.localSession = sess;
        sess.connect(onJson);
        sess.receive(hello);
        return;
      }
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      idle.wait(15000);
      ws.onopen = () => ws.send(JSON.stringify(hello));
      ws.onerror = () => fail('Couldn\'t connect. Check the IP and port, and that your friend\'s room is open to the network.');
      ws.onclose = () => {
        fail('Connection closed');
        if (this.live && !this.closedByUs) { this.live = false; this.emit('close'); }
      };
      ws.onmessage = (ev) => {
        if (!settled && !started) idle.wait(30000); // пока что-то приходит - ждём
        if (typeof ev.data !== 'string') { onBinary(ev.data); return; }
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        onJson(m);
      };
    });
  }

  close() {
    this.closedByUs = true;
    try { this.ws?.close(); } catch {}
    this.localSession?.disconnect();
    this.localSession = null;
    if (this.video) {
      try { this.video.pause(); this.video.removeAttribute('src'); this.video.load(); } catch {}
      this.video = null;
    }
    this.live = false;
    for (const u of this.objUrls || []) URL.revokeObjectURL(u);
    this.objUrls = [];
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

  async init(m, media) {
    this.you = m.you;
    if (m.now) this.serverNow = m.now;
    this.isHost = !!m.host;
    this.players = m.players || [];
    this.setState(m.state);
    this.objUrls = [];
    const objUrl = (blob) => { const u = URL.createObjectURL(blob); this.objUrls.push(u); return u; };
    const loadImg = (url) => new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('Couldn\'t load the room\'s picture'));
      im.src = url;
    });
    const meta = this.state.image || {};
    const W = meta.width || 0, H = meta.height || 0;
    const crop = meta.crop && meta.crop.w > 0 && meta.crop.h > 0 ? meta.crop : null;
    const url = objUrl(media.blob);

    if (/^video\//i.test(media.mime || '')) {
      const vid = document.createElement('video');
      vid.muted = true;
      vid.loop = true;
      vid.playsInline = true;
      vid.preload = 'auto';
      this.video = vid;
      await new Promise((res, rej) => {
        vid.onloadeddata = res;
        vid.onerror = () => rej(new Error('Couldn\'t load the room\'s video'));
        vid.src = url;
      });
      const cv = document.createElement('canvas');
      cv.width = W || vid.videoWidth || 640; cv.height = H || vid.videoHeight || 480;
      this._videoCanvas = cv;
      this._videoCtx = cv.getContext('2d');
      this._videoCrop = crop || { x: 0, y: 0, w: vid.videoWidth || cv.width, h: vid.videoHeight || cv.height };
      this.videoDirect = !crop && (!W || W === vid.videoWidth) && (!H || H === vid.videoHeight);
      this.image = cv;
      this.updateVideoFrame(false);
      this.imageUrl = cv.toDataURL('image/jpeg', 0.85);
      vid.play().catch(() => {});
    } else {
      const img = await loadImg(url);
      if (W > 0 && H > 0 && (crop || img.naturalWidth !== W || img.naturalHeight !== H)) {
        // в комнате хранится исходная картинка, а пазл сделан из её части или в другом размере
        const cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        const g = cv.getContext('2d');
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H);
        g.imageSmoothingQuality = 'high';
        const c = crop || { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
        g.drawImage(img, c.x, c.y, c.w, c.h, 0, 0, W, H);
        this.image = cv;
        const blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.92));
        this.imageUrl = blob ? objUrl(blob) : url;
      } else {
        this.imageUrl = url;
        this.image = img;
      }
    }
    if (media.backBlob) {
      this.backImageUrl = objUrl(media.backBlob);
      this.backImage = await loadImg(this.backImageUrl);
    }
  }

  updateVideoFrame(preferDirect = false) {
    if (!this.video || this.video.readyState < 2) return null;
    // Direct GPU video upload avoids 2D canvas CpuRead / Wayland GBM errors and saves a full copy!
    if (preferDirect && this.videoDirect && this.video.videoWidth > 0 && this.video.videoHeight > 0) {
      return this.video;
    }
    if (!this._videoCtx) return null;
    const c = this._videoCrop;
    this._videoCtx.drawImage(this.video, c.x, c.y, c.w, c.h, 0, 0, this._videoCanvas.width, this._videoCanvas.height);
    return this._videoCanvas;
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
