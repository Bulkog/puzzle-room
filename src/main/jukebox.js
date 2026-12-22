// Проигрыватель комнаты: игроки ставят треки за очки, все слышат одно и то же.
// Треки - свой файл (передаётся кусками через сервер комнаты) или ссылка на аудио в интернете.
// Сервер только хранит очередь, считает очки и раздаёт файлы; играет каждый у себя.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const MAX_TRACK_BYTES = 40 * 1024 * 1024; // 40 МБ на файл
const MAX_QUEUE = 50;
const CHUNK = 256 * 1024;
function titleFromUrl(u) {
  const last = u.pathname.split('/').pop() || u.hostname;
  let name = last;
  try { name = decodeURIComponent(last); } catch {} // в ссылке бывает и просто знак процента
  return name.slice(0, 120);
}
const AUDIO_MIME = /^audio\/[a-z0-9.+-]+$/i;

export class Jukebox {
  constructor(host, mediaDir) {
    this.host = host;
    this.dir = mediaDir;
    this.uploads = new Map(); // mid -> { client, name, size, mime, parts: [], got }
  }

  get R() { return this.host.room; }
  get J() { return this.R.s.jukebox; }

  balance(name) {
    const st = this.R.s.stats;
    return ((st.points || {})[name] || 0) - ((st.spent || {})[name] || 0);
  }

  price() { return this.R.s.options.musicPrice ?? 50; }

  pub() {
    const J = this.J;
    return { queue: J.queue, current: J.current, now: Date.now(), price: this.price(), spent: this.R.s.stats.spent || {} };
  }

  broadcast() {
    this.host.broadcast({ t: 'jukebox', ...this.pub() });
    this.host.changed();
  }

  canControl(c, track) { return c.local || (track && track.by === c.name); }

  // списываем очки; false - не хватает
  pay(c) {
    const price = this.price();
    if (this.balance(c.name) < price) {
      this.host.send(c, { t: 'denied', text: `Not enough points: ${price} needed, you have ${this.balance(c.name)}` });
      return false;
    }
    const sp = (this.R.s.stats.spent ||= {});
    sp[c.name] = (sp[c.name] || 0) + price;
    return true;
  }

  enqueue(track) {
    const J = this.J;
    track.id = 'tr' + J.nextId++;
    track.addedAt = Date.now();
    J.queue.push(track);
    if (!J.current) this.playNext();
    else this.broadcast();
  }

  playNext() {
    const J = this.J;
    const t = J.queue.shift() || null;
    J.current = t ? { ...t, startedAt: Date.now() + 1500, paused: false, pausedPos: 0 } : null;
    this.broadcast();
  }

  handle(c, m) {
    const J = this.J;
    switch (m.t) {
      case 'jbAddUrl': {
        const url = String(m.url || '').trim();
        let u;
        try { u = new URL(url); } catch { this.host.send(c, { t: 'denied', text: 'Invalid link' }); return; }
        if (!/^https?:$/.test(u.protocol) || url.length > 2000) { this.host.send(c, { t: 'denied', text: 'Invalid link' }); return; }
        if (J.queue.length >= MAX_QUEUE) { this.host.send(c, { t: 'denied', text: 'The queue is full' }); return; }
        if (!this.pay(c)) return;
        this.enqueue({ kind: 'url', url: u.toString(), title: String(m.title || '').trim().slice(0, 120) || titleFromUrl(u), by: c.name });
        return;
      }
      case 'mediaBegin': {
        const size = Math.floor(+m.size || 0);
        const mime = AUDIO_MIME.test(m.mime || '') ? m.mime : 'audio/mpeg';
        if (!size || size > MAX_TRACK_BYTES) { this.host.send(c, { t: 'mediaAck', req: m.req, error: `File exceeds ${MAX_TRACK_BYTES / 1024 / 1024} MB` }); return; }
        if (J.queue.length >= MAX_QUEUE) { this.host.send(c, { t: 'mediaAck', req: m.req, error: 'The queue is full' }); return; }
        if (this.balance(c.name) < this.price()) { this.host.send(c, { t: 'mediaAck', req: m.req, error: `Not enough points: ${this.price()} needed, you have ${this.balance(c.name)}` }); return; }
        for (const [k, u] of this.uploads) if (u.client === c.id) this.uploads.delete(k); // по одной загрузке на игрока
        const mid = crypto.randomBytes(8).toString('hex');
        this.uploads.set(mid, { client: c.id, title: String(m.title || 'Track').slice(0, 120), size, mime, parts: [], got: 0 });
        this.host.send(c, { t: 'mediaAck', req: m.req, mid, chunk: CHUNK });
        return;
      }
      case 'mediaChunk': {
        const u = this.uploads.get(String(m.mid));
        if (!u || u.client !== c.id || typeof m.data !== 'string') return;
        const buf = Buffer.from(m.data, 'base64');
        if (buf.length > CHUNK || u.got + buf.length > u.size) { this.uploads.delete(String(m.mid)); return; }
        u.parts.push(buf); u.got += buf.length;
        return;
      }
      case 'mediaEnd': {
        const mid = String(m.mid);
        const u = this.uploads.get(mid);
        this.uploads.delete(mid);
        if (!u || u.client !== c.id) return;
        if (u.got !== u.size) { this.host.send(c, { t: 'denied', text: 'The file wasn\'t fully transferred' }); return; }
        if (!this.pay(c)) return;
        fs.mkdirSync(this.dir, { recursive: true });
        fs.writeFileSync(path.join(this.dir, mid + '.audio'), Buffer.concat(u.parts));
        this.enqueue({ kind: 'file', mid, mime: u.mime, size: u.size, title: u.title, by: c.name });
        return;
      }
      case 'mediaGet': {
        // отдать файл трека тому, кто попросил (не больше трёх раз - чтобы не гонять мегабайты по кругу)
        const mid = String(m.mid || '');
        if (!/^[0-9a-f]{16}$/.test(mid)) return;
        const known = (J.current && J.current.mid === mid) || J.queue.some((t) => t.mid === mid);
        c.gotTracks ||= new Map();
        const times = c.gotTracks.get(mid) || 0;
        if (!known || times >= 3) return;
        c.gotTracks.set(mid, times + 1);
        let data;
        try { data = fs.readFileSync(path.join(this.dir, mid + '.audio')); } catch { this.host.send(c, { t: 'mediaData', mid, error: 'no file' }); return; }
        this.host.send(c, { t: 'mediaData', mid, size: data.length });
        this.host.sendTrack(c, mid, data);
        return;
      }
      case 'jbEnded': {
        // хозяин сообщает, что трек доиграл (или не смог играть)
        if (!c.local || !J.current || J.current.id !== m.id) return;
        this.playNext();
        return;
      }
      case 'jbSkip': {
        if (!J.current || !this.canControl(c, J.current)) { this.host.send(c, { t: 'denied', text: 'Only the host or whoever queued the track can skip it' }); return; }
        this.playNext();
        return;
      }
      case 'jbPause': {
        const cur = J.current;
        if (!cur || !this.canControl(c, cur)) return;
        const now = Date.now();
        if (m.paused && !cur.paused) { cur.paused = true; cur.pausedPos = Math.max(0, now - cur.startedAt); }
        else if (!m.paused && cur.paused) { cur.paused = false; cur.startedAt = now - cur.pausedPos; }
        this.broadcast();
        return;
      }
      case 'jbRemove': {
        const i = J.queue.findIndex((t) => t.id === m.id);
        if (i < 0 || !this.canControl(c, J.queue[i])) return;
        J.queue.splice(i, 1);
        this.broadcast();
        return;
      }
    }
  }

  dropClient(c) { for (const [k, u] of this.uploads) if (u.client === c.id) this.uploads.delete(k); }

  // удаляем с диска файлы, которых нет ни в очереди, ни в текущем треке
  cleanup() {
    try {
      const keep = new Set([this.J.current?.mid, ...this.J.queue.map((t) => t.mid)].filter(Boolean));
      for (const f of fs.readdirSync(this.dir)) if (!keep.has(f.replace(/\.audio$/, ''))) fs.rmSync(path.join(this.dir, f), { force: true });
    } catch {}
  }
}
