// Проигрыватель комнаты: игроки ставят треки за очки, все слышат одно и то же.
// Треки — свой файл (передаётся кусками через сервер комнаты) или ссылка на аудио в интернете.
// Сервер только хранит очередь, считает очки и раздаёт файлы; играет каждый у себя.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const MAX_TRACK_BYTES = 40 * 1024 * 1024; // 40 МБ на файл
const MAX_QUEUE = 50;
const CHUNK = 256 * 1024;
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

  // списываем очки; false — не хватает
  pay(c) {
    const price = this.price();
    if (this.balance(c.name) < price) {
      this.host.send(c, { t: 'denied', text: `Не хватает очков: нужно ${price}, у тебя ${this.balance(c.name)}` });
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
        try { u = new URL(url); } catch { this.host.send(c, { t: 'denied', text: 'Некорректная ссылка' }); return; }
        if (!/^https?:$/.test(u.protocol) || url.length > 2000) { this.host.send(c, { t: 'denied', text: 'Некорректная ссылка' }); return; }
        if (J.queue.length >= MAX_QUEUE) { this.host.send(c, { t: 'denied', text: 'Очередь заполнена' }); return; }
        if (!this.pay(c)) return;
        this.enqueue({ kind: 'url', url: u.toString(), title: String(m.title || '').trim().slice(0, 120) || decodeURIComponent(u.pathname.split('/').pop() || u.hostname).slice(0, 120), by: c.name });
        return;
      }
      case 'mediaBegin': {
        const size = Math.floor(+m.size || 0);
        const mime = AUDIO_MIME.test(m.mime || '') ? m.mime : 'audio/mpeg';
        if (!size || size > MAX_TRACK_BYTES) { this.host.send(c, { t: 'mediaAck', req: m.req, error: `Файл больше ${MAX_TRACK_BYTES / 1024 / 1024} МБ` }); return; }
        if (J.queue.length >= MAX_QUEUE) { this.host.send(c, { t: 'mediaAck', req: m.req, error: 'Очередь заполнена' }); return; }
        if (this.balance(c.name) < this.price()) { this.host.send(c, { t: 'mediaAck', req: m.req, error: `Не хватает очков: нужно ${this.price()}, у тебя ${this.balance(c.name)}` }); return; }
        for (const [k, u] of this.uploads) if (u.client === c.id) this.uploads.delete(k); // по одной загрузке на игрока
        const mid = crypto.randomBytes(8).toString('hex');
        this.uploads.set(mid, { client: c.id, title: String(m.title || 'Трек').slice(0, 120), size, mime, parts: [], got: 0 });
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
        if (u.got !== u.size) { this.host.send(c, { t: 'denied', text: 'Файл передался не полностью' }); return; }
        if (!this.pay(c)) return;
        fs.mkdirSync(this.dir, { recursive: true });
        fs.writeFileSync(path.join(this.dir, mid + '.audio'), Buffer.concat(u.parts));
        this.enqueue({ kind: 'file', mid, mime: u.mime, size: u.size, title: u.title, by: c.name });
        return;
      }
      case 'mediaGet': {
        // отдать файл трека тому, кто попросил, кусками
        const mid = String(m.mid || '');
        if (!/^[0-9a-f]{16}$/.test(mid)) return;
        const known = (J.current && J.current.mid === mid) || J.queue.some((t) => t.mid === mid);
        if (!known) return;
        let data;
        try { data = fs.readFileSync(path.join(this.dir, mid + '.audio')); } catch { this.host.send(c, { t: 'mediaData', mid, error: 'нет файла' }); return; }
        const n = Math.ceil(data.length / CHUNK);
        for (let i = 0; i < n; i++) this.host.send(c, { t: 'mediaData', mid, i, n, data: data.subarray(i * CHUNK, (i + 1) * CHUNK).toString('base64') });
        return;
      }
      case 'jbEnded': {
        // хозяин сообщает, что трек доиграл (или не смог играть)
        if (!c.local || !J.current || J.current.id !== m.id) return;
        this.playNext();
        return;
      }
      case 'jbSkip': {
        if (!J.current || !this.canControl(c, J.current)) { this.host.send(c, { t: 'denied', text: 'Пропустить трек может хозяин или тот, кто его поставил' }); return; }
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
