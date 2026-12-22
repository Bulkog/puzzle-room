// Проигрыватель комнаты: ставишь трек за очки - слышат все в комнате, громкость у каждого своя.
import { el, toast, fmtTime } from './ui.js';
import { getSettings, setSettings, onSettings } from './settings.js';
import { iconSvg } from './icons.js';
import { music } from './music.js';
import { t } from './i18n.js';

const MAX_BYTES = 40 * 1024 * 1024;

function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

export class Jukebox {
  constructor(game) {
    this.game = game;
    this.C = game.client;
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.blobs = new Map();    // mid -> objectURL
    this.loading = new Map();  // mid -> { parts, got, size }
    this.playingId = null;
    this.offset = 0;           // время хозяина − моё
    this.upload = null;
    this.root = el('div', { class: 'hud-pill jukebox hidden' });
    this.body = el('div', { class: 'jb-body' });
    this.root.append(this.body);
    this.applyVolume();

    const C = this.C;
    this.unsubs = [
      C.on('jukebox', (m) => { this.offset = m.now - Date.now(); this.sync(); this.render(); }),
      C.on('mediaData', (m) => this.onMediaData(m)),
      C.on('mediaBytes', (m) => this.onMediaBytes(m)),
      C.on('stats', () => this.render()),
      C.on('snap', () => this.render()),
      C.on('options', () => this.render()),
      onSettings((S, p) => { if ('jukeboxVolume' in p || 'jukeboxMute' in p) this.applyVolume(); }),
    ];
    if (C.serverNow) this.offset = C.serverNow - Date.now();
    this.audio.addEventListener('ended', () => {
      const cur = this.cur;
      if (cur && this.C.isHost) this.C.send({ t: 'jbEnded', id: cur.id });
    });
    this.audio.addEventListener('error', () => {
      const cur = this.cur;
      if (!cur || !this.audio.src) return;
      toast(t('Could not play track: ') + cur.title, 'warn', 4000);
      // у хозяина битый трек сам пропускается, чтобы очередь не застряла
      if (this.C.isHost) setTimeout(() => { if (this.cur?.id === cur.id) this.C.send({ t: 'jbEnded', id: cur.id }); }, 1500);
    });
    this.audio.addEventListener('timeupdate', () => this.renderProgress());
    this.drift = setInterval(() => this.fixDrift(), 4000);
    this.sync();
    this.render();
  }

  get J() { return this.C.state.jukebox || { queue: [], current: null }; }
  get cur() { return this.J.current; }
  get price() { return this.C.state.options.musicPrice ?? 50; }
  myName() { return this.C.me?.name || getSettings().nickname; }
  balance() {
    const st = this.C.state.stats || {};
    const n = this.myName();
    return ((st.points || {})[n] || 0) - ((st.spent || {})[n] || 0);
  }
  canControl(tr) { return this.C.isHost || (tr && tr.by === this.myName()); }
  serverNow() { return Date.now() + this.offset; }

  toggle(v = this.root.classList.contains('hidden')) {
    this.root.classList.toggle('hidden', !v);
    setSettings({ jukeboxOpen: v });
    this.render();
    this.game.hud?.layout();
  }

  applyVolume() {
    const S = getSettings();
    this.audio.volume = S.jukeboxMute ? 0 : Math.max(0, Math.min(1, S.jukeboxVolume ?? 0.7));
  }

  // ---------- воспроизведение ----------
  async sync() {
    const cur = this.cur;
    music.duck(!!(cur && !cur.paused) && getSettings().jukeboxDuck !== false);
    if (!cur) {
      this.playingId = null;
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.game.btnMusic?.classList.remove('on');
      return;
    }
    this.game.btnMusic?.classList.add('on');
    if (cur.id !== this.playingId) {
      this.playingId = cur.id;
      clearTimeout(this.startTimer);
      let src;
      if (cur.kind === 'file') {
        src = this.blobs.get(cur.mid);
        if (!src) { this.request(cur.mid); this.render(); return; } // догрузится - вызовем sync ещё раз
      } else src = cur.url;
      this.audio.src = src;
      this.audio.load();
    }
    this.place();
  }

  // поставить позицию и паузу как у всех
  place() {
    const cur = this.cur;
    if (!cur || !this.audio.src) return;
    const a = this.audio;
    const pos = cur.paused ? cur.pausedPos / 1000 : (this.serverNow() - cur.startedAt) / 1000;
    const go = () => {
      if (this.cur !== cur) return;
      const live = !Number.isFinite(a.duration);
      if (!live && pos > 0.3) { try { a.currentTime = Math.min(pos, Math.max(0, a.duration - 0.2)); } catch {} }
      if (cur.paused) a.pause();
      else if (pos < 0) { a.pause(); clearTimeout(this.startTimer); this.startTimer = setTimeout(() => { if (this.cur === cur) a.play().catch(() => {}); }, -pos * 1000); }
      else a.play().catch(() => {});
    };
    if (a.readyState >= 1) go(); else a.addEventListener('loadedmetadata', go, { once: true });
  }

  fixDrift() {
    const cur = this.cur, a = this.audio;
    if (!cur || cur.paused || !a.src || a.readyState < 1 || !Number.isFinite(a.duration)) return;
    const want = (this.serverNow() - cur.startedAt) / 1000;
    if (want > 0 && want < a.duration && Math.abs(a.currentTime - want) > 1.5) { try { a.currentTime = want; } catch {} }
  }

  request(mid) {
    if (this.loading.has(mid) || this.blobs.has(mid)) return;
    this.loading.set(mid, { parts: [], got: 0, size: 0 });
    this.C.send({ t: 'mediaGet', mid });
  }

  onMediaData(m) {
    const L = this.loading.get(m.mid);
    if (!L) return;
    if (m.error) { this.loading.delete(m.mid); toast(t('Couldn\'t load the track'), 'warn'); return; }
    L.size = m.size;
  }
  onMediaBytes({ mid, bytes }) {
    const L = this.loading.get(mid);
    if (!L || !L.size) return;
    L.parts.push(bytes); L.got += bytes.length;
    if (L.got < L.size) { if (this.cur?.mid === mid) this.renderProgress(); return; }
    this.loading.delete(mid);
    const tr = this.cur?.mid === mid ? this.cur : this.J.queue.find((x) => x.mid === mid);
    this.blobs.set(mid, URL.createObjectURL(new Blob(L.parts, { type: tr?.mime || 'audio/mpeg' })));
    if (this.cur?.mid === mid) { this.playingId = null; this.sync(); }
    this.render();
  }

  // ---------- добавить трек ----------
  async addFile(file) {
    if (!file) return;
    if (!/^audio\//.test(file.type || '') && !/\.(mp3|ogg|oga|wav|flac|m4a|aac|opus|webm)$/i.test(file.name)) { toast(t('That\'s not an audio file'), 'warn'); return; }
    if (file.size > MAX_BYTES) { toast(t('The file is bigger than 40 MB'), 'warn'); return; }
    if (this.balance() < this.price) { toast(t(`Not enough points: ${this.price} needed, you have ${this.balance()}`), 'warn', 3500); return; }
    if (this.upload) { toast(t('Wait, the previous track is still uploading'), 'info'); return; }
    const title = file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 120);
    const mime = file.type || 'audio/mpeg';
    const ack = await this.C.request({ t: 'mediaBegin', size: file.size, mime, title }, 'mediaAck');
    if (!ack) { toast(t('No answer from the host'), 'warn'); return; }
    if (ack.error) { toast(t(ack.error), 'warn', 3500); return; }
    const data = new Uint8Array(await file.arrayBuffer());
    this.blobs.set(ack.mid, URL.createObjectURL(new Blob([data], { type: mime }))); // себе - сразу из памяти
    this.upload = { title, done: 0, total: data.length };
    this.render();
    try {
      for (let off = 0; off < data.length; off += ack.chunk) {
        this.C.send({ t: 'mediaChunk', mid: ack.mid, data: toB64(data.subarray(off, off + ack.chunk)) });
        this.upload.done = Math.min(data.length, off + ack.chunk);
        this.renderProgress();
        await new Promise((r) => setTimeout(r, 12)); // не забиваем канал, интерфейс не подвисает
      }
      this.C.send({ t: 'mediaEnd', mid: ack.mid });
    } finally {
      this.upload = null;
      this.render();
    }
  }

  addUrl(url, title = '') {
    url = String(url || '').trim();
    if (!/^https?:\/\//i.test(url)) { toast(t('The link must start with http:// or https://'), 'warn'); return false; }
    if (this.balance() < this.price) { toast(t(`Not enough points: ${this.price} needed, you have ${this.balance()}`), 'warn', 3500); return false; }
    this.C.send({ t: 'jbAddUrl', url, title });
    return true;
  }

  // ---------- интерфейс ----------
  renderProgress() {
    if (!this.progEl) return;
    const a = this.audio, cur = this.cur;
    if (this.upload) {
      const p = this.upload.done / this.upload.total;
      this.progFill.style.width = (p * 100).toFixed(1) + '%';
      this.progText.textContent = t(`Uploading: ${Math.round(p * 100)}%`);
      return;
    }
    if (!cur) { this.progFill.style.width = '0%'; this.progText.textContent = ''; return; }
    const L = cur.mid && this.loading.get(cur.mid);
    if (L && L.size) { this.progFill.style.width = (L.got / L.size * 100) + '%'; this.progText.textContent = t(`Loading: ${Math.round(L.got / L.size * 100)}%`); return; }
    if (Number.isFinite(a.duration) && a.duration > 0) {
      this.progFill.style.width = (a.currentTime / a.duration * 100).toFixed(1) + '%';
      this.progText.textContent = `${fmtTime(a.currentTime * 1000)} / ${fmtTime(a.duration * 1000)}`;
    } else { this.progFill.style.width = '100%'; this.progText.textContent = cur.kind === 'url' ? t('live') : ''; }
  }

  render() {
    if (this.root.classList.contains('hidden')) return;
    const C = this.C, cur = this.cur, S = getSettings();
    const btn = (ic, tip, fn, cls = '') => el('button', { class: 'mini ' + cls, 'data-tip': tip, onclick: fn, html: iconSvg(ic, 16) });
    this.progFill = el('div', { class: 'pbar-fill' });
    this.progText = el('span', { class: 'jb-time' });
    this.progEl = el('div', { class: 'pbar jb-bar' }, this.progFill);

    const vol = el('input', { type: 'range', min: 0, max: 1, step: 0.02, value: S.jukeboxVolume ?? 0.7, class: 'jb-vol' });
    vol.addEventListener('input', () => setSettings({ jukeboxVolume: +vol.value, jukeboxMute: false }));
    const head = el('div', { class: 'jb-head' },
      el('span', { class: 'jb-icon', html: iconSvg('music', 16) }), el('b', {}, 'Room player'),
      el('span', { class: 'tb-spacer' }),
      btn(S.jukeboxMute ? 'mute' : 'sound', S.jukeboxMute ? 'Unmute' : 'Mute for me', () => setSettings({ jukeboxMute: !getSettings().jukeboxMute }) || this.render()),
      vol,
      btn('close', 'Collapse', () => this.toggle(false)));

    const now = cur
      ? el('div', { class: 'jb-now' },
        el('div', { class: 'jb-title', 'data-notr': '', title: cur.title }, cur.title),
        el('div', { class: 'jb-by' }, el('span', {}, 'queued by '), el('span', { 'data-notr': '' }, cur.by), cur.kind === 'url' ? el('span', {}, ' · link') : null),
        el('div', { class: 'jb-row' }, this.progEl, this.progText,
          this.canControl(cur) ? btn(cur.paused ? 'play' : 'pause', cur.paused ? 'Resume' : 'Pause', () => C.send({ t: 'jbPause', paused: !cur.paused })) : null,
          this.canControl(cur) ? btn('next', 'Next track', () => C.send({ t: 'jbSkip' })) : null))
      : el('div', { class: 'jb-now sp-muted' }, 'Nothing is playing. Queue a track and everyone in the room will hear it.');

    const queue = this.J.queue.length
      ? el('div', { class: 'jb-queue' }, el('div', { class: 'jb-sub' }, 'Up next'),
        ...this.J.queue.map((tr, i) => el('div', { class: 'jb-item' },
          el('span', { class: 'jb-n' }, i + 1 + '.'),
          el('span', { class: 'jb-qt', 'data-notr': '' }, tr.title),
          el('span', { class: 'jb-by', 'data-notr': '' }, tr.by),
          this.canControl(tr) ? btn('close', 'Remove from queue', () => C.send({ t: 'jbRemove', id: tr.id })) : null)))
      : null;

    const bal = this.balance(), price = this.price;
    const file = el('input', { type: 'file', accept: 'audio/*,.mp3,.ogg,.wav,.flac,.m4a,.opus', style: { display: 'none' } });
    file.addEventListener('change', () => { this.addFile(file.files[0]); file.value = ''; });
    const urlIn = el('input', { class: 'input small', placeholder: 'https://… link to an mp3 or radio' });
    const add = el('div', { class: 'jb-add' },
      el('div', { class: 'jb-sub' },
        el('span', {}, price ? `Queue a track - ★ ${price}` : 'Queue a track - free'),
        el('span', { class: 'jb-bal' + (bal < price ? ' low' : '') }, `you have ★ ${bal}`)),
      el('div', { class: 'jb-row' },
        el('button', { class: 'btn small', disabled: !C.can('music'), onclick: () => file.click(), html: iconSvg('add', 15) + '<span>File from computer</span>' }),
        file),
      el('div', { class: 'jb-row' }, urlIn,
        el('button', { class: 'btn small', disabled: !C.can('music'), onclick: () => { if (this.addUrl(urlIn.value)) urlIn.value = ''; } }, 'Queue it')),
      el('div', { class: 'set-hint' }, C.can('music')
        ? 'The link must point straight to an audio file or internet radio (mp3, ogg, m4a…). YouTube and Spotify links won\'t work.'
        : 'The host doesn\'t allow you to queue music'));
    this.body.replaceChildren(head, now, queue || '', add);
    this.renderProgress();
    this.game.hud?.layout(); // высота панели могла измениться
  }

  destroy() {
    clearInterval(this.drift);
    clearTimeout(this.startTimer);
    for (const u of this.unsubs) u?.();
    this.audio.pause();
    this.audio.removeAttribute('src');
    for (const url of this.blobs.values()) URL.revokeObjectURL(url);
    music.duck(false);
  }
}
