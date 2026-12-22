// Local image gallery storage per profile:
// <profileDir>/gallery/index.json
// <profileDir>/gallery/files/<id>.<ext>
// <profileDir>/gallery/thumbs/<id>.jpg
// Features SHA-256 deduplication, MD5 sidecar/Booru tag lookup, Packs/folders, and usage tracking.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CONTENT_RATING_MAP, effectiveRoomStatus } from '../shared/library-logic.js';
import {
  parseImageMeta, parseSidecarText, parseBooruResponse, parseBooruPosts, parseBooruUrl, parseBooruHtml,
  sanitizeGalleryTags, sanitizeGalleryPacks, extForMime, isVideoMime, buildAutoMetaTags,
  isItemUntagged, INBOX_PACK_ID, cleanBooruPackLabel,
} from '../shared/gallery-logic.js';

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.avif', '.mp4', '.m4v', '.webm', '.mov', '.ogv']);
const MAX_IMPORT_BYTES = 150 * 1024 * 1024;
const PACK_PALETTE = ['#e9a84c', '#52c480', '#4da6ff', '#b47cff', '#f472b6', '#fb923c', '#38bdf8', '#a3e635'];

function validId(id) {
  return typeof id === 'string' && /^[a-z0-9_-]{3,48}$/i.test(id);
}

function writeJsonAtomic(filePath, obj) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch {}
    fs.renameSync(tmp, filePath);
  }
}

function readSidecarForPath(imgPath) {
  const dir = path.dirname(imgPath);
  const base = path.basename(imgPath);
  const stem = base.replace(/\.[^.]+$/, '');
  const candidates = [
    [path.join(dir, base + '.json'), 'json'],
    [path.join(dir, stem + '.json'), 'json'],
    [path.join(dir, base + '.txt'), 'txt'],
    [path.join(dir, stem + '.txt'), 'txt'],
  ];
  for (const [p, ext] of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).size <= 256 * 1024) {
        const res = parseSidecarText(fs.readFileSync(p, 'utf8'), ext);
        if (res.tags.length || res.rating || res.source) return res;
      }
    } catch {}
  }
  return null;
}

function collectImageFiles(inputPaths, maxDepth = 3) {
  const out = [];
  const walk = (p, depth, rootPackName) => {
    let st;
    try { st = fs.statSync(p); } catch { return; }
    if (st.isFile()) {
      const ext = path.extname(p).toLowerCase();
      if (IMAGE_EXTS.has(ext) && st.size > 0 && st.size <= MAX_IMPORT_BYTES) {
        out.push({ filePath: p, packName: rootPackName });
      }
      return;
    }
    if (st.isDirectory() && depth < maxDepth) {
      const packName = rootPackName || path.basename(p);
      let entries;
      try { entries = fs.readdirSync(p); } catch { return; }
      entries.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      for (const name of entries) {
        if (name.startsWith('.')) continue;
        walk(path.join(p, name), depth + 1, packName);
      }
    }
  };
  for (const p of inputPaths || []) walk(p, 0, null);
  return out;
}

const BOORU_ENDPOINTS = [
  { id: 'e621', url: (md5) => `https://e621.net/posts.json?tags=md5:${md5}` },
  { id: 'danbooru', url: (md5) => `https://danbooru.donmai.us/posts.json?md5=${md5}` },
  { id: 'gelbooru', url: (md5) => `https://gelbooru.com/index.php?page=dapi&s=post&q=index&json=1&tags=md5:${md5}` },
  { id: 'safebooru', url: (md5) => `https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&tags=md5:${md5}` },
  { id: 'yandere', url: (md5) => `https://yande.re/post.json?tags=md5:${md5}` },
  { id: 'konachan', url: (md5) => `https://konachan.com/post.json?tags=md5:${md5}` },
  { id: 'rule34', url: (md5) => `https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&tags=md5:${md5}` },
];

const BOORU_POST_ENDPOINTS = {
  e621: (id) => `https://e621.net/posts/${id}.json`,
  e926: (id) => `https://e926.net/posts/${id}.json`,
  danbooru: (id) => `https://danbooru.donmai.us/posts/${id}.json`,
  gelbooru: (id) => `https://gelbooru.com/index.php?page=dapi&s=post&q=index&json=1&id=${id}`,
  safebooru: (id) => `https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&id=${id}`,
  yandere: (id) => `https://yande.re/post.json?tags=id:${id}`,
  konachan: (id) => `https://konachan.com/post.json?tags=id:${id}`,
  rule34: (id) => `https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&id=${id}`,
};

const BOORU_SEARCH_BUILDERS = {
  e621: (tags, limit, page) => `https://e621.net/posts.json?tags=${encodeURIComponent(tags)}&limit=${limit}&page=${page}`,
  e926: (tags, limit, page) => `https://e926.net/posts.json?tags=${encodeURIComponent(tags)}&limit=${limit}&page=${page}`,
  danbooru: (tags, limit, page) => `https://danbooru.donmai.us/posts.json?tags=${encodeURIComponent(tags)}&limit=${limit}&page=${page}`,
  gelbooru: (tags, limit, page, cred) => {
    const auth = cred?.userId && cred?.apiKey ? `&user_id=${encodeURIComponent(cred.userId)}&api_key=${encodeURIComponent(cred.apiKey)}` : '';
    return `https://gelbooru.com/index.php?page=dapi&s=post&q=index&json=1&tags=${encodeURIComponent(tags)}&limit=${limit}&pid=${page - 1}${auth}`;
  },
  safebooru: (tags, limit, page) => `https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&tags=${encodeURIComponent(tags)}&limit=${limit}&pid=${page - 1}`,
  yandere: (tags, limit, page) => `https://yande.re/post.json?tags=${encodeURIComponent(tags)}&limit=${limit}&page=${page}`,
  konachan: (tags, limit, page) => `https://konachan.com/post.json?tags=${encodeURIComponent(tags)}&limit=${limit}&page=${page}`,
  rule34: (tags, limit, page) => `https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&tags=${encodeURIComponent(tags)}&limit=${limit}&pid=${page - 1}`,
};

const BOORU_SUPPORTED_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'mp4', 'm4v', 'webm', 'mov', 'ogv']);

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function buildAuthHeaders(site, cred) {
  const headers = { 'User-Agent': 'PuzzleRoom/0.9 (local desktop jigsaw gallery)' };
  if (cred?.login && cred?.apiKey && (site === 'e621' || site === 'e926' || site === 'danbooru')) {
    headers.Authorization = 'Basic ' + Buffer.from(`${cred.login}:${cred.apiKey}`).toString('base64');
  }
  return headers;
}

const BOORU_HTML_POST = {
  gelbooru: (id) => `https://gelbooru.com/index.php?page=post&s=view&id=${id}`,
  safebooru: (id) => `https://safebooru.org/index.php?page=post&s=view&id=${id}`,
};

function isPublicHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

async function fetchTextWithTimeout(url, ms = 7500, extraHeaders = null) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'PuzzleRoom/0.9 (local desktop jigsaw gallery)', ...(extraHeaders || {}) },
    });
    if (!res.ok) return null;
    const text = await res.text();
    return text && text.trim() ? text : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJsonWithTimeout(url, ms = 7000, extraHeaders = null) {
  const text = await fetchTextWithTimeout(url, ms, extraHeaders);
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

async function fetchBytesWithTimeout(url, ms = 15000, referer = '') {
  if (!isPublicHttpUrl(url)) throw new Error('Invalid URL');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const headers = { 'User-Agent': 'Mozilla/5.0 (compatible; PuzzleRoom/0.9)' };
    if (referer) headers.Referer = referer;
    const res = await fetch(url, { signal: ctrl.signal, headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_IMPORT_BYTES) throw new Error('Image is too large');
    const ab = await res.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > MAX_IMPORT_BYTES) throw new Error('Invalid image size');
    return Buffer.from(ab);
  } finally {
    clearTimeout(timer);
  }
}

async function lookupBooruByPost(site, postId) {
  if (!site || !postId) return null;
  const apiFn = BOORU_POST_ENDPOINTS[site];
  if (apiFn) {
    const json = await fetchJsonWithTimeout(apiFn(postId));
    const parsed = json ? parseBooruResponse(site, json) : null;
    if (parsed && (parsed.tags.length || parsed.imageUrl)) return parsed;
  }
  const htmlFn = BOORU_HTML_POST[site];
  if (htmlFn) {
    const html = await fetchTextWithTimeout(htmlFn(postId));
    const parsed = html ? parseBooruHtml(site, html) : null;
    if (parsed && (parsed.tags.length || parsed.imageUrl)) return parsed;
  }
  return null;
}

async function lookupBooruByMd5(md5, preferredSite = null) {
  if (!md5 || !/^[0-9a-f]{32}$/.test(md5)) return null;
  const eps = preferredSite
    ? [...BOORU_ENDPOINTS.filter((e) => e.id === preferredSite), ...BOORU_ENDPOINTS.filter((e) => e.id !== preferredSite)]
    : BOORU_ENDPOINTS;
  for (const ep of eps) {
    const json = await fetchJsonWithTimeout(ep.url(md5));
    const parsed = json ? parseBooruResponse(ep.id, json) : null;
    if (parsed && parsed.tags.length) return parsed;
  }
  // Gelbooru HTML fallback (when JSON API requires key): redirect/list by md5
  const html = await fetchTextWithTimeout(`https://gelbooru.com/index.php?page=post&s=list&md5=${md5}`);
  if (html) {
    const parsed = parseBooruHtml('gelbooru', html);
    if (parsed && parsed.tags.length) return parsed;
    // List page might link to a single matching post id
    const m = html.match(/id="p(\d+)"/i) || html.match(/page=post&(?:amp;)?s=view&(?:amp;)?id=(\d+)/i);
    if (m) {
      const postHtml = await fetchTextWithTimeout(`https://gelbooru.com/index.php?page=post&s=view&id=${m[1]}`);
      const p2 = postHtml ? parseBooruHtml('gelbooru', postHtml) : null;
      if (p2 && p2.tags.length) return p2;
    }
  }
  return null;
}

export class GalleryStorage {
  constructor(dir, { makeThumb = null } = {}) {
    this.makeThumb = makeThumb;
    this._booruListener = null;
    this._queueRunning = false;
    this._queueGen = 0;
    this._jobCreds = new Map();
    this.jobs = [];
    this.setDir(dir);
  }

  setBooruListener(fn) {
    this._booruListener = typeof fn === 'function' ? fn : null;
  }

  setDir(dir) {
    // Pause any running background job before switching profile directories
    this._queueGen++;
    if (Array.isArray(this.jobs)) {
      let dirty = false;
      for (const j of this.jobs) {
        if (j.status === 'running') {
          j._req = 'pause';
          j.status = 'paused';
          j.statusText = 'Paused';
          dirty = true;
        }
      }
      if (dirty && this.jobsFile) this._saveJobs();
    }
    this._queueRunning = false;
    this._jobCreds.clear();

    this.dir = dir;
    this.filesDir = path.join(dir, 'files');
    this.thumbsDir = path.join(dir, 'thumbs');
    this.indexFile = path.join(dir, 'index.json');
    this.jobsFile = path.join(dir, 'jobs.json');
    fs.mkdirSync(this.filesDir, { recursive: true });
    fs.mkdirSync(this.thumbsDir, { recursive: true });
    this.data = this._load();
    this.jobs = this._loadJobs();
    this._emitQueue();
  }

  _loadJobs() {
    if (fs.existsSync(this.jobsFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.jobsFile, 'utf8'));
        if (Array.isArray(raw)) {
          return raw.slice(-40).map((j) => {
            const copy = { ...j };
            delete copy._req;
            if (copy.status === 'running' || copy.status === 'queued') {
              copy.status = 'paused';
              copy.statusText = 'Paused';
            }
            return copy;
          });
        }
      } catch {}
    }
    return [];
  }

  _saveJobs() {
    if (!this.jobsFile) return;
    const clean = this.jobs.slice(-40).map((j) => {
      const { _req, ...rest } = j;
      return rest;
    });
    try { writeJsonAtomic(this.jobsFile, clean); } catch {}
  }

  _publicJob(j) {
    if (!j) return null;
    const { _req, pendingIds, ...rest } = j;
    return {
      ...rest,
      pendingCount: Array.isArray(pendingIds) ? pendingIds.length : 0,
    };
  }

  getBooruQueueState() {
    return {
      jobs: this.jobs.map((j) => this._publicJob(j)),
    };
  }

  _emitQueue(event = null) {
    if (!this._booruListener) return;
    try {
      this._booruListener({
        jobs: this.jobs.map((j) => this._publicJob(j)),
        event,
      });
    } catch {}
  }

  _load() {
    if (fs.existsSync(this.indexFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
        const packs = sanitizeGalleryPacks(raw.packs);
        const items = Array.isArray(raw.items) ? raw.items.filter((x) => x && validId(x.id) && x.file) : [];
        return { v: 1, packs, items };
      } catch (e) {
        console.error('gallery index load failed, recreating', e);
      }
    }
    return { v: 1, packs: [], items: [] };
  }

  _save() {
    writeJsonAtomic(this.indexFile, this.data);
  }

  _thumbDataUrl(item) {
    try {
      const tp = path.join(this.thumbsDir, path.basename(item.thumb || (item.id + '.jpg')));
      if (fs.existsSync(tp)) {
        return 'data:image/jpeg;base64,' + fs.readFileSync(tp).toString('base64');
      }
      if (isVideoMime(item.mime)) return null;
      const fp = path.join(this.filesDir, path.basename(item.file));
      if (fs.existsSync(fp) && fs.statSync(fp).size <= 2 * 1024 * 1024) {
        return `data:${item.mime || 'image/jpeg'};base64,` + fs.readFileSync(fp).toString('base64');
      }
    } catch {}
    return null;
  }

  thumbDataUrlById(id) {
    if (!validId(id)) return null;
    const item = this.data.items.find((x) => x.id === id);
    return item ? this._thumbDataUrl(item) : null;
  }

  readRawFile(id) {
    if (!validId(id)) return null;
    const item = this.data.items.find((x) => x.id === id);
    if (!item) return null;
    const fp = path.join(this.filesDir, path.basename(item.file));
    if (!fs.existsSync(fp)) return null;
    return {
      id: item.id,
      file: item.file,
      mime: item.mime || 'image/jpeg',
      data: fs.readFileSync(fp),
      item,
    };
  }

  saveThumb(id, thumbBuf, meta = {}) {
    if (!validId(id)) return false;
    const item = this.data.items.find((x) => x.id === id);
    if (!item) return false;
    let changed = false;
    if (thumbBuf) {
      const buf = Buffer.isBuffer(thumbBuf) ? thumbBuf : Buffer.from(thumbBuf);
      if (buf.length > 0 && buf.length <= 2 * 1024 * 1024) {
        const thumb = `${item.id}.jpg`;
        fs.writeFileSync(path.join(this.thumbsDir, thumb), buf);
        item.thumb = thumb;
        changed = true;
      }
    }
    const w = Number(meta?.width) | 0;
    const h = Number(meta?.height) | 0;
    const dur = Number(meta?.duration);
    if (w > 0 && h > 0 && (item.width !== w || item.height !== h)) {
      item.width = w;
      item.height = h;
      const auto = buildAutoMetaTags({ width: w, height: h, mime: item.mime, animated: !!item.animated });
      item.tags = sanitizeGalleryTags([...auto, ...(item.tags || [])]);
      changed = true;
    }
    if (Number.isFinite(dur) && dur > 0 && item.duration !== Math.round(dur * 10) / 10) {
      item.duration = Math.round(dur * 10) / 10;
      changed = true;
    }
    if (changed) this._save();
    return changed;
  }

  list(rooms = null) {
    let roomMap = null;
    if (Array.isArray(rooms)) {
      roomMap = new Map(rooms.map((r) => [r.id, r]));
      let dirty = false;
      for (const it of this.data.items) {
        if (!Array.isArray(it.usedRoomIds) || !it.usedRoomIds.length) continue;
        const next = it.usedRoomIds.filter((rid) => roomMap.has(rid));
        if (next.length !== it.usedRoomIds.length) {
          it.usedRoomIds = next;
          if (!next.length) it.lastUsedAt = null;
          dirty = true;
        }
      }
      if (dirty) this._save();
    }
    return {
      packs: this.data.packs,
      items: this.data.items.map((it) => {
        let usageState = 'unused';
        if (Array.isArray(it.usedRoomIds) && it.usedRoomIds.length) {
          if (roomMap) {
            const linked = it.usedRoomIds.map((rid) => roomMap.get(rid)).filter(Boolean);
            if (linked.some((r) => effectiveRoomStatus(r) === 'completed')) usageState = 'completed';
            else if (linked.length) usageState = 'in_progress';
          } else {
            usageState = 'in_progress';
          }
        }
        return {
          ...it,
          usageState,
          thumbUrl: this._thumbDataUrl(it),
        };
      }),
    };
  }

  _ensureInboxPack() {
    const existing = this.data.packs.find((p) => p.id === INBOX_PACK_ID);
    if (existing) return existing.id;
    this.data.packs.unshift({
      id: INBOX_PACK_ID,
      name: 'Inbox',
      color: '#4da6ff',
      icon: 'download',
      parentId: null,
      system: true,
    });
    this.data.packs = sanitizeGalleryPacks(this.data.packs);
    return INBOX_PACK_ID;
  }

  _ensurePackByName(name, { parentId = null, icon = 'folder' } = {}) {
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) return null;
    let pid = parentId || null;
    if (pid === INBOX_PACK_ID) pid = this._ensureInboxPack();
    const existing = this.data.packs.find((p) =>
      p.name.toLowerCase() === clean.toLowerCase() && (p.parentId || null) === pid);
    if (existing) return existing.id;
    const id = 'pk_' + Date.now().toString(36) + '_' + crypto.randomBytes(2).toString('hex');
    const color = PACK_PALETTE[this.data.packs.length % PACK_PALETTE.length];
    this.data.packs.push({ id, name: clean, color, icon, parentId: pid });
    this.data.packs = sanitizeGalleryPacks(this.data.packs);
    return id;
  }

  savePacks(packs) {
    this.data.packs = sanitizeGalleryPacks(packs);
    const valid = new Set(this.data.packs.map((p) => p.id));
    for (const it of this.data.items) {
      if (it.packId && !valid.has(it.packId)) it.packId = null;
    }
    this._save();
    return this.data.packs;
  }

  _addOneBuffer(buf, { filename = 'image.jpg', packId = null, sidecar = null, thumbBuf = null } = {}) {
    const buffer = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    if (!buffer.length || buffer.length > MAX_IMPORT_BYTES) return { status: 'invalid' };
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const existing = this.data.items.find((x) => x.sha256 === sha256);
    if (existing) {
      if (sidecar?.tags?.length) {
        existing.tags = sanitizeGalleryTags([...(existing.tags || []), ...sidecar.tags]);
      }
      if (sidecar?.rating && existing.rating === 'sfw' && CONTENT_RATING_MAP[sidecar.rating]) {
        existing.rating = sidecar.rating;
      }
      return { status: 'duplicate', item: existing };
    }

    const md5 = crypto.createHash('md5').update(buffer).digest('hex');
    const meta = parseImageMeta(buffer, filename);
    const id = 'g_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
    const ext = extForMime(meta.mime);
    const file = `${id}.${ext}`;
    const thumb = `${id}.jpg`;

    fs.writeFileSync(path.join(this.filesDir, file), buffer);
    let finalThumb = thumbBuf ? Buffer.from(thumbBuf) : null;
    if (!finalThumb && !meta.isVideo && typeof this.makeThumb === 'function') {
      try { finalThumb = this.makeThumb(buffer, meta.mime); } catch {}
    }
    if (finalThumb && finalThumb.length) {
      fs.writeFileSync(path.join(this.thumbsDir, thumb), finalThumb);
    }

    const extraTags = sidecar?.tags || [];
    const tags = sanitizeGalleryTags([...meta.tags, ...extraTags]);
    const rating = sidecar?.rating || meta.rating || 'sfw';
    const cleanName = String(filename || 'Image').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').slice(0, 80) || 'Image';

    const item = {
      id,
      name: cleanName,
      file,
      thumb: finalThumb && finalThumb.length ? thumb : null,
      mime: meta.mime,
      isVideo: !!meta.isVideo,
      width: meta.width || 0,
      height: meta.height || 0,
      size: buffer.length,
      animated: !!meta.animated,
      sha256,
      md5,
      md5FromName: meta.md5FromName || null,
      packId: packId || null,
      tags,
      rating: CONTENT_RATING_MAP[rating] ? rating : 'sfw',
      source: sidecar?.source || meta.source || '',
      addedAt: Date.now(),
      usedRoomIds: [],
      lastUsedAt: null,
    };
    this.data.items.unshift(item);
    return { status: 'added', item };
  }

  importPaths(filePaths, { packId = null, autoPackFromFolder = true } = {}) {
    const found = collectImageFiles(filePaths);
    let added = 0, duplicates = 0, errors = 0;
    const addedIds = [];
    const createdPacks = new Set();

    for (const entry of found) {
      try {
        const buf = fs.readFileSync(entry.filePath);
        let pid = packId || null;
        if (!pid && autoPackFromFolder && entry.packName) {
          pid = this._ensurePackByName(entry.packName);
          if (pid) createdPacks.add(pid);
        }
        const sidecar = readSidecarForPath(entry.filePath);
        const res = this._addOneBuffer(buf, { filename: path.basename(entry.filePath), packId: pid, sidecar });
        if (res.status === 'added') { added++; addedIds.push(res.item.id); }
        else if (res.status === 'duplicate') duplicates++;
        else errors++;
      } catch {
        errors++;
      }
    }
    if (added > 0 || duplicates > 0 || createdPacks.size > 0) this._save();
    return { added, duplicates, errors, addedIds, totalScanned: found.length };
  }

  importBuffers(entries = [], { packId = null } = {}) {
    let added = 0, duplicates = 0, errors = 0;
    const addedIds = [];
    const itemIds = [];
    for (const e of entries) {
      try {
        const sidecar = (Array.isArray(e.tags) && e.tags.length) || e.rating || e.source
          ? { tags: e.tags || [], rating: e.rating || null, source: e.source || '' }
          : null;
        const res = this._addOneBuffer(e.data, { filename: e.name || 'image.jpg', packId: e.packId ?? packId, sidecar, thumbBuf: e.thumb || null });
        if (res.status === 'added') { added++; addedIds.push(res.item.id); itemIds.push(res.item.id); }
        else if (res.status === 'duplicate') { duplicates++; itemIds.push(res.item.id); }
        else errors++;
      } catch {
        errors++;
      }
    }
    if (added > 0 || duplicates > 0) this._save();
    return { added, duplicates, errors, addedIds, itemIds };
  }

  async importFromUrl(rawUrl, { packId = null } = {}) {
    const parsed = parseBooruUrl(rawUrl);
    if (!parsed || !isPublicHttpUrl(parsed.url)) throw new Error('Invalid image or Booru URL');
    let meta = null;
    let imageUrl = parsed.url;
    let referer = '';
    if (parsed.site && parsed.postId && !parsed.isDirectImage) {
      meta = await lookupBooruByPost(parsed.site, parsed.postId);
      if (!meta || !meta.imageUrl) throw new Error('Could not find image on that Booru post');
      imageUrl = meta.imageUrl;
      referer = parsed.url;
    } else if (!parsed.isDirectImage && parsed.site && parsed.md5) {
      meta = await lookupBooruByMd5(parsed.md5, parsed.site);
      if (meta?.imageUrl) { imageUrl = meta.imageUrl; referer = parsed.url; }
    }
    const buf = await fetchBytesWithTimeout(imageUrl, 20000, referer);
    const urlPath = (() => { try { return new URL(imageUrl).pathname; } catch { return ''; } })();
    const filename = path.basename(urlPath) || 'image.jpg';
    const sidecar = meta ? { tags: meta.tags || [], rating: meta.rating || null, source: meta.source || parsed.url } : { tags: [], rating: null, source: parsed.url };
    const res = this._addOneBuffer(buf, { filename, packId, sidecar });
    if (res.status === 'invalid') throw new Error('Downloaded file is not a supported image');
    // If direct image URL (not post page), try MD5 Booru lookup immediately!
    let booruMatched = !!(meta && meta.tags?.length);
    if (!booruMatched && res.item) {
      const md5s = [...new Set([parsed.md5, res.item.md5, res.item.md5FromName].filter((h) => h && /^[0-9a-f]{32}$/.test(h)))];
      for (const md5 of md5s) {
        const found = await lookupBooruByMd5(md5, parsed.site);
        if (found && found.tags.length) {
          res.item.tags = sanitizeGalleryTags([...(res.item.tags || []), ...found.tags]);
          if (found.rating && CONTENT_RATING_MAP[found.rating]) res.item.rating = found.rating;
          if (found.source && !res.item.source) res.item.source = found.source;
          res.item.booruSource = found.site;
          booruMatched = true;
          break;
        }
      }
    }
    this._save();
    return {
      added: res.status === 'added' ? 1 : 0,
      duplicates: res.status === 'duplicate' ? 1 : 0,
      errors: 0,
      addedIds: res.status === 'added' ? [res.item.id] : [],
      itemIds: [res.item.id],
      booruMatched,
    };
  }

  readFile(id) {
    if (!validId(id)) throw new Error('bad gallery id');
    const item = this.data.items.find((x) => x.id === id);
    if (!item) throw new Error('Gallery item not found');
    const fp = path.join(this.filesDir, path.basename(item.file));
    const buf = fs.readFileSync(fp);
    return {
      id: item.id,
      name: item.name,
      mime: item.mime,
      width: item.width,
      height: item.height,
      tags: item.tags || [],
      rating: item.rating || 'sfw',
      packId: item.packId || null,
      data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    };
  }

  updateMeta(id, patch = {}) {
    if (!validId(id)) return null;
    const item = this.data.items.find((x) => x.id === id);
    if (!item) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) item.name = patch.name.trim().slice(0, 80);
    if ('packId' in patch) item.packId = patch.packId && this.data.packs.some((p) => p.id === patch.packId) ? patch.packId : null;
    if (patch.rating && CONTENT_RATING_MAP[patch.rating]) item.rating = patch.rating;
    if (Array.isArray(patch.tags)) item.tags = sanitizeGalleryTags(patch.tags);
    if (Array.isArray(patch.addTags) || Array.isArray(patch.removeTags)) {
      const rem = new Set(sanitizeGalleryTags(patch.removeTags || []));
      const next = (item.tags || []).filter((t) => !rem.has(t));
      item.tags = sanitizeGalleryTags([...next, ...(patch.addTags || [])]);
    }
    if (patch.resetUsed) {
      item.usedRoomIds = [];
      item.lastUsedAt = null;
    }
    this._save();
    return item;
  }

  batchMeta(ids = [], patch = {}) {
    let n = 0;
    for (const id of ids) {
      const item = this.data.items.find((x) => x.id === id);
      if (!item) continue;
      if ('packId' in patch) item.packId = patch.packId && this.data.packs.some((p) => p.id === patch.packId) ? patch.packId : null;
      if (patch.rating && CONTENT_RATING_MAP[patch.rating]) item.rating = patch.rating;
      if (Array.isArray(patch.addTags) || Array.isArray(patch.removeTags)) {
        const rem = new Set(sanitizeGalleryTags(patch.removeTags || []));
        const next = (item.tags || []).filter((t) => !rem.has(t));
        item.tags = sanitizeGalleryTags([...next, ...(patch.addTags || [])]);
      }
      if (patch.resetUsed) {
        item.usedRoomIds = [];
        item.lastUsedAt = null;
      }
      n++;
    }
    if (n > 0) this._save();
    return n;
  }

  markUsed(id, roomId) {
    if (!validId(id)) return false;
    const item = this.data.items.find((x) => x.id === id);
    if (!item) return false;
    if (!Array.isArray(item.usedRoomIds)) item.usedRoomIds = [];
    const rid = String(roomId || 'room');
    if (!item.usedRoomIds.includes(rid)) item.usedRoomIds.push(rid);
    item.lastUsedAt = Date.now();
    this._save();
    return true;
  }

  unlinkRoom(roomId) {
    if (!roomId) return 0;
    const rid = String(roomId);
    let changed = 0;
    for (const item of this.data.items) {
      if (!Array.isArray(item.usedRoomIds) || !item.usedRoomIds.length) continue;
      const next = item.usedRoomIds.filter((x) => x !== rid);
      if (next.length !== item.usedRoomIds.length) {
        item.usedRoomIds = next;
        if (!next.length) item.lastUsedAt = null;
        changed++;
      }
    }
    if (changed > 0) this._save();
    return changed;
  }

  remove(ids = []) {
    const idSet = new Set((Array.isArray(ids) ? ids : [ids]).filter(validId));
    if (!idSet.size) return 0;
    let removed = 0;
    const keep = [];
    for (const item of this.data.items) {
      if (idSet.has(item.id)) {
        try { fs.unlinkSync(path.join(this.filesDir, path.basename(item.file))); } catch {}
        if (item.thumb) {
          try { fs.unlinkSync(path.join(this.thumbsDir, path.basename(item.thumb))); } catch {}
        }
        removed++;
      } else {
        keep.push(item);
      }
    }
    if (removed > 0) {
      this.data.items = keep;
      this._save();
    }
    return removed;
  }

  cancelBooruJob(jobId = null) {
    if (this._activeJob && !jobId) this._activeJob.cancel = true;
    const target = jobId
      ? this.jobs.find((j) => j.id === jobId)
      : this.jobs.find((j) => j.status === 'running');
    if (target) {
      if (target.status === 'running') {
        target._req = 'cancel';
      } else if (target.status === 'queued' || target.status === 'paused') {
        target.status = 'canceled';
        target.statusText = 'Canceled';
        target.updatedAt = Date.now();
        this._saveJobs();
        this._emitQueue();
      }
    }
    return true;
  }

  pauseBooruJob(jobId) {
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job) return false;
    if (job.status === 'running') {
      job._req = 'pause';
      job.statusText = 'Pausing…';
      this._emitQueue();
      return true;
    }
    if (job.status === 'queued') {
      job.status = 'paused';
      job.statusText = 'Paused';
      job.updatedAt = Date.now();
      this._saveJobs();
      this._emitQueue();
      return true;
    }
    return false;
  }

  resumeBooruJob(jobId) {
    const job = this.jobs.find((j) => j.id === jobId);
    if (!job) return false;
    if (job.status === 'paused' || job.status === 'error') {
      delete job._req;
      job.status = 'queued';
      job.statusText = 'Queued';
      job.updatedAt = Date.now();
      this._saveJobs();
      this._emitQueue();
      this._kickQueue();
      return true;
    }
    return false;
  }

  removeBooruJob(jobId) {
    const idx = this.jobs.findIndex((j) => j.id === jobId);
    if (idx < 0) return false;
    const job = this.jobs[idx];
    if (job.status === 'running') job._req = 'cancel';
    this.jobs.splice(idx, 1);
    this._jobCreds.delete(jobId);
    this._saveJobs();
    this._emitQueue();
    return true;
  }

  clearFinishedBooruJobs() {
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((j) => {
      const done = j.status === 'done' || j.status === 'canceled' || j.status === 'error';
      if (done) this._jobCreds.delete(j.id);
      return !done;
    });
    if (this.jobs.length !== before) {
      this._saveJobs();
      this._emitQueue();
    }
    return before - this.jobs.length;
  }

  recheckBooruJob(jobId) {
    const old = this.jobs.find((j) => j.id === jobId && j.kind === 'download');
    if (!old) return null;
    return this.enqueueBooruDownload({
      site: old.site,
      tags: old.tags,
      excludeTags: old.excludeTags,
      limit: old.limit,
      mediaFilter: old.mediaFilter,
      ratingFilter: old.ratingFilter,
      packId: old.packId || null,
      autoPackName: old.autoPackName || '',
      parentPackId: old.parentPackId || null,
      syncMode: 'new_only',
      credentials: this._jobCreds.get(old.id) || null,
    });
  }

  _normalizeBooruDownloadOpts(opts = {}) {
    let site = String(opts.site || 'e621').toLowerCase();
    let rawTagStr = String(opts.tags || '').trim();
    if (/^https?:\/\//i.test(rawTagStr)) {
      const pu = parseBooruUrl(rawTagStr);
      if (pu?.site && BOORU_SEARCH_BUILDERS[pu.site]) site = pu.site;
      if (pu?.searchTags) rawTagStr = pu.searchTags.trim();
    }
    if (!BOORU_SEARCH_BUILDERS[site]) throw new Error('Unsupported Booru site');

    const rawTokens = rawTagStr.split(/[\s,]+/).filter(Boolean);
    const rawInclude = [];
    const rawExclude = String(opts.excludeTags || '').trim().split(/[\s,]+/).map((s) => s.replace(/^-+/, '').toLowerCase()).filter(Boolean);
    for (const tok of rawTokens) {
      if (tok.startsWith('-') && tok.length > 1) {
        const clean = tok.slice(1).toLowerCase();
        if (clean && !rawExclude.includes(clean)) rawExclude.push(clean);
      } else {
        rawInclude.push(tok);
      }
    }
    const limit = Math.max(1, Math.min(1000, Number(opts.limit) || 50));
    const mediaFilter = ['all', 'image', 'video'].includes(opts.mediaFilter) ? opts.mediaFilter : 'all';
    const ratingFilter = ['any', 'sfw', 'sq', 'nsfw'].includes(opts.ratingFilter) ? opts.ratingFilter : 'any';
    const syncMode = opts.syncMode === 'new_only' ? 'new_only' : 'fill';
    const cred = opts.credentials && typeof opts.credentials === 'object' ? opts.credentials : null;
    const packId = opts.packId || null;
    const parentPackId = opts.parentPackId || (opts.useInbox ? INBOX_PACK_ID : null);
    let autoPackName = '';
    if (!packId && opts.autoPackName) {
      const rawName = String(opts.autoPackName).trim();
      autoPackName = /^https?:\/\//i.test(rawName)
        ? cleanBooruPackLabel(rawTagStr, site)
        : rawName.slice(0, 40);
    } else if (!packId && opts.useInbox) {
      autoPackName = cleanBooruPackLabel(rawTagStr, site);
    }
    const cleanQuery = [...rawInclude, ...rawExclude.map((e) => '-' + e)].join(' ').trim();
    const label = autoPackName || cleanBooruPackLabel(rawTagStr, site);
    return {
      site,
      tags: rawInclude.join(' '),
      excludeTags: rawExclude.join(' '),
      cleanQuery,
      label,
      limit,
      mediaFilter,
      ratingFilter,
      syncMode,
      packId,
      parentPackId,
      autoPackName,
      cred,
    };
  }

  enqueueBooruDownload(opts = {}) {
    const norm = this._normalizeBooruDownloadOpts(opts);
    const id = 'bj_' + Date.now().toString(36) + '_' + crypto.randomBytes(2).toString('hex');
    const job = {
      id,
      kind: 'download',
      label: norm.label,
      site: norm.site,
      tags: norm.tags,
      excludeTags: norm.excludeTags,
      limit: norm.limit,
      mediaFilter: norm.mediaFilter,
      ratingFilter: norm.ratingFilter,
      syncMode: norm.syncMode,
      packId: norm.packId,
      parentPackId: norm.parentPackId,
      autoPackName: norm.autoPackName,
      status: 'queued',
      statusText: 'Queued',
      page: 1,
      downloaded: 0,
      duplicates: 0,
      skippedFilter: 0,
      errors: 0,
      consecutiveDups: 0,
      caughtUp: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    if (norm.cred) this._jobCreds.set(id, norm.cred);
    this.jobs.push(job);
    if (this.jobs.length > 40) {
      const drop = this.jobs.findIndex((j) => j.status === 'done' || j.status === 'canceled' || j.status === 'error');
      if (drop >= 0) this.jobs.splice(drop, 1);
    }
    this._saveJobs();
    this._emitQueue();
    this._kickQueue();
    return this._publicJob(job);
  }

  enqueueBooruTag(ids = [], opts = {}) {
    const rawList = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(validId))].slice(0, 1000);
    const hintUrl = typeof opts?.hintUrl === 'string' ? opts.hintUrl.trim() : '';
    const skipTagged = ('skipTagged' in opts) ? !!opts.skipTagged : (rawList.length > 1 && !opts.force && !hintUrl);
    const pendingIds = [];
    let skippedAlreadyTagged = 0;
    for (const id of rawList) {
      const item = this.data.items.find((x) => x.id === id);
      if (!item) continue;
      if (skipTagged && !isItemUntagged(item)) {
        skippedAlreadyTagged++;
        continue;
      }
      pendingIds.push(id);
    }
    if (!pendingIds.length) {
      return { job: null, toScan: 0, skippedAlreadyTagged };
    }
    const id = 'bt_' + Date.now().toString(36) + '_' + crypto.randomBytes(2).toString('hex');
    const job = {
      id,
      kind: 'tag',
      label: `Auto-tag (${pendingIds.length})`,
      hintUrl,
      pendingIds,
      total: pendingIds.length,
      done: 0,
      matched: 0,
      likelyReencoded: 0,
      skippedAlreadyTagged,
      status: 'queued',
      statusText: 'Queued',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.jobs.push(job);
    this._saveJobs();
    this._emitQueue();
    this._kickQueue();
    return { job: this._publicJob(job), toScan: pendingIds.length, skippedAlreadyTagged };
  }

  _kickQueue() {
    if (this._queueRunning) return;
    const gen = this._queueGen;
    this._queueRunning = true;
    (async () => {
      try {
        while (gen === this._queueGen) {
          const next = this.jobs.find((j) => j.status === 'queued');
          if (!next) break;
          if (next.kind === 'download') {
            await this._runDownloadJob(next, gen);
          } else if (next.kind === 'tag') {
            await this._runTagJob(next, gen);
          } else {
            next.status = 'error';
            next.statusText = 'Unknown job';
          }
          if (gen !== this._queueGen) break;
          this._saveJobs();
          this._emitQueue(
            (next.status === 'done' || next.status === 'error')
              ? { type: 'job_done', job: this._publicJob(next) }
              : null,
          );
        }
      } finally {
        if (gen === this._queueGen) this._queueRunning = false;
      }
    })();
  }

  async _runTagJob(job, gen) {
    const parsedHint = job.hintUrl ? parseBooruUrl(job.hintUrl) : null;
    const rawMd5Hint = /^[0-9a-f]{32}$/i.test(job.hintUrl || '') ? job.hintUrl.toLowerCase() : null;
    job.status = 'running';
    job.statusText = `Auto-tagging ${job.done} / ${job.total}…`;
    job.updatedAt = Date.now();
    this._emitQueue();

    try {
      while (job.pendingIds.length > 0 && !job._req && gen === this._queueGen) {
        const id = job.pendingIds[0];
        const item = this.data.items.find((x) => x.id === id);
        if (!item) {
          job.pendingIds.shift();
          job.done++;
          continue;
        }
        job.statusText = `Auto-tagging ${job.done + 1} / ${job.total}…`;
        this._emitQueue();
        let found = null;
        if (parsedHint && parsedHint.site && parsedHint.postId) {
          found = await lookupBooruByPost(parsedHint.site, parsedHint.postId);
        }
        if (!found) {
          const md5s = [...new Set([
            parsedHint?.md5,
            rawMd5Hint,
            item.md5,
            item.md5FromName,
          ].filter((h) => h && /^[0-9a-f]{32}$/.test(h)))];
          for (const md5 of md5s) {
            if (job._req || gen !== this._queueGen) break;
            found = await lookupBooruByMd5(md5, parsedHint?.site || null);
            if (found) break;
          }
        }
        if (job._req || gen !== this._queueGen) break;
        job.pendingIds.shift();
        job.done++;
        if (found && found.tags.length) {
          item.tags = sanitizeGalleryTags([...(item.tags || []), ...found.tags]);
          if (found.rating && CONTENT_RATING_MAP[found.rating]) item.rating = found.rating;
          if (found.source && !item.source) item.source = found.source;
          item.booruSource = found.site;
          job.matched++;
          if (job.matched % 5 === 0) this._save();
        } else if (item.mime === 'image/png' && !item.md5FromName && /^(image|clipboard|paste|screenshot)/i.test(item.name || '')) {
          job.likelyReencoded++;
        }
        job.updatedAt = Date.now();
        this._saveJobs();
        this._emitQueue();
        if (job.pendingIds.length > 0 && !job._req) await sleep(220);
      }
      if (job.matched > 0) this._save();
      if (job._req === 'pause') {
        job.status = 'paused';
        job.statusText = 'Paused';
      } else if (job._req === 'cancel') {
        job.status = 'canceled';
        job.statusText = 'Canceled';
      } else {
        job.status = 'done';
        job.statusText = 'Done';
      }
      delete job._req;
      job.updatedAt = Date.now();
    } catch (e) {
      job.status = 'error';
      job.statusText = e?.message || 'Error';
      delete job._req;
      job.updatedAt = Date.now();
    }
  }

  async _runDownloadJob(job, gen) {
    const site = job.site;
    const builder = BOORU_SEARCH_BUILDERS[site];
    if (!builder) {
      job.status = 'error';
      job.statusText = 'Unsupported Booru site';
      return;
    }
    const cred = this._jobCreds.get(job.id) || null;
    const rawInclude = String(job.tags || '').trim().split(/[\s,]+/).filter(Boolean);
    const rawExclude = String(job.excludeTags || '').trim().split(/[\s,]+/).map((s) => s.replace(/^-+/, '').toLowerCase()).filter(Boolean);

    const serverTerms = [...rawInclude];
    if (job.ratingFilter === 'sfw' && site !== 'e926' && site !== 'safebooru') serverTerms.push('rating:safe');
    const maxServerTerms = site === 'danbooru' && !cred?.apiKey ? 2 : 20;
    for (const ex of rawExclude) {
      if (serverTerms.length < maxServerTerms) serverTerms.push('-' + ex);
    }
    const queryStr = serverTerms.slice(0, maxServerTerms).join(' ');
    const excludeSet = new Set(rawExclude.map((t) => t.replace(/\s+/g, '_')));

    const ensurePack = () => {
      if (!job.packId && job.autoPackName) {
        job.packId = this._ensurePackByName(job.autoPackName, { parentId: job.parentPackId || null });
      } else if (job.packId === INBOX_PACK_ID) {
        this._ensureInboxPack();
      }
      return job.packId;
    };

    const existingMd5 = new Set(this.data.items.map((x) => x.md5).filter(Boolean));
    const headers = buildAuthHeaders(site, cred);
    const pageSize = Math.min(100, Math.max(25, Math.min(job.limit * 2, 100)));
    const maxPages = Math.min(80, Math.ceil((job.limit * 4) / pageSize) + 10);
    const CAUGHT_UP_STREAK = 25;

    job.status = 'running';
    job.statusText = `Searching ${site}…`;
    job.updatedAt = Date.now();
    this._emitQueue();

    try {
      while (job.downloaded < job.limit && job.page <= maxPages && !job._req && gen === this._queueGen) {
        job.statusText = `Fetching page ${job.page}…`;
        this._emitQueue();
        const url = builder(queryStr, pageSize, job.page, cred);
        let posts = [];
        const json = await fetchJsonWithTimeout(url, 9000, headers);
        if (json) {
          posts = parseBooruPosts(site, json);
        } else if (site === 'gelbooru') {
          const listHtml = await fetchTextWithTimeout(`https://gelbooru.com/index.php?page=post&s=list&tags=${encodeURIComponent(queryStr)}&pid=${(job.page - 1) * 42}`, 9000);
          if (listHtml) {
            const idRe = /page=post&(?:amp;)?s=view&(?:amp;)?id=(\d+)/gi;
            const seen = new Set();
            let m;
            while ((m = idRe.exec(listHtml)) && seen.size < 42) seen.add(m[1]);
            for (const pid of seen) {
              if (job._req || gen !== this._queueGen || job.downloaded + posts.length >= job.limit + 10) break;
              const pHtml = await fetchTextWithTimeout(`https://gelbooru.com/index.php?page=post&s=view&id=${pid}`, 7000);
              const parsed = pHtml ? parseBooruHtml('gelbooru', pHtml) : null;
              if (parsed && parsed.imageUrl) {
                const ext = (parsed.imageUrl.match(/\.([a-z0-9]{2,5})(?:$|\?)/i)?.[1] || 'jpg').toLowerCase();
                const md5m = parsed.imageUrl.match(/([0-9a-f]{32})/i);
                posts.push({ ...parsed, id: pid, md5: md5m ? md5m[1].toLowerCase() : '', ext, isVideo: ['mp4', 'webm'].includes(ext) });
              }
              await sleep(180);
            }
          }
        }
        if (!posts.length) break;

        let pageAdded = 0;
        let pageDups = 0;
        let interrupted = false;
        for (const post of posts) {
          if (job._req || gen !== this._queueGen || job.downloaded >= job.limit) {
            if (job._req || gen !== this._queueGen) interrupted = true;
            break;
          }
          if (!post.imageUrl || !isPublicHttpUrl(post.imageUrl)) { job.skippedFilter++; continue; }
          if (post.ext && !BOORU_SUPPORTED_EXTS.has(post.ext)) { job.skippedFilter++; continue; }
          const isAnimOrVid = post.isVideo || post.ext === 'gif' || post.tags.includes('meta:animated');
          if (job.mediaFilter === 'image' && post.isVideo) { job.skippedFilter++; continue; }
          if (job.mediaFilter === 'video' && !isAnimOrVid) { job.skippedFilter++; continue; }
          if (job.ratingFilter === 'sfw' && post.rating !== 'sfw') { job.skippedFilter++; continue; }
          if (job.ratingFilter === 'nsfw' && post.rating === 'sfw') { job.skippedFilter++; continue; }
          if (excludeSet.size && post.tags.some((tg) => excludeSet.has(tg))) { job.skippedFilter++; continue; }

          if (post.md5 && existingMd5.has(post.md5)) {
            job.duplicates++;
            pageDups++;
            job.consecutiveDups = (job.consecutiveDups || 0) + 1;
            if (job.syncMode === 'new_only' && job.consecutiveDups >= CAUGHT_UP_STREAK) {
              job.caughtUp = true;
              break;
            }
            continue;
          }

          try {
            job.statusText = `Downloading ${job.downloaded + 1} / ${job.limit} (p.${job.page})…`;
            this._emitQueue();
            const buf = await fetchBytesWithTimeout(post.imageUrl, 25000);
            if (gen !== this._queueGen) { interrupted = true; break; }
            const filename = `${site}_${post.id || post.md5 || Date.now()}.${post.ext || 'jpg'}`;
            const res = this._addOneBuffer(buf, {
              filename,
              packId: ensurePack(),
              sidecar: { tags: post.tags, rating: post.rating, source: post.source },
            });
            if (res.status === 'added') {
              res.item.booruSource = site;
              existingMd5.add(res.item.md5);
              if (post.md5) existingMd5.add(post.md5);
              job.downloaded++;
              pageAdded++;
              job.consecutiveDups = 0;
              if (job.downloaded % 5 === 0) this._save();
              this._saveJobs();
              this._emitQueue({ type: 'item_added', jobId: job.id, packId: job.packId });
            } else if (res.status === 'duplicate') {
              job.duplicates++;
              pageDups++;
              job.consecutiveDups = (job.consecutiveDups || 0) + 1;
              if (post.md5) existingMd5.add(post.md5);
              if (job.syncMode === 'new_only' && job.consecutiveDups >= CAUGHT_UP_STREAK) {
                job.caughtUp = true;
                break;
              }
            } else {
              job.errors++;
            }
          } catch {
            job.errors++;
          }
          job.updatedAt = Date.now();
          if (!job._req && gen === this._queueGen) await sleep(site === 'e621' || site === 'e926' ? 250 : 120);
        }

        if (job.caughtUp) break;
        if (job.syncMode === 'new_only' && pageAdded === 0 && pageDups >= 10) {
          job.caughtUp = true;
          break;
        }
        if (interrupted || job._req || gen !== this._queueGen) break;
        // Advance page only when this page finished cleanly so resuming never skips posts
        job.page++;
        this._saveJobs();
        if (job.downloaded < job.limit && !job._req) await sleep(site === 'e621' || site === 'e926' ? 550 : 300);
      }

      if (job.downloaded > 0 || job.packId) this._save();
      if (job._req === 'pause') {
        job.status = 'paused';
        job.statusText = 'Paused';
      } else if (job._req === 'cancel') {
        job.status = 'canceled';
        job.statusText = 'Canceled';
      } else {
        job.status = 'done';
        job.statusText = job.caughtUp ? 'Caught up' : 'Done';
      }
      delete job._req;
      job.updatedAt = Date.now();
    } catch (e) {
      job.status = 'error';
      job.statusText = e?.message || 'Error';
      delete job._req;
      job.updatedAt = Date.now();
    }
  }

  async lookupBooruTags(ids = [], opts = {}, onProgress = null) {
    const rawList = [...new Set((Array.isArray(ids) ? ids : [ids]).filter(validId))].slice(0, 1000);
    const hintUrl = typeof opts?.hintUrl === 'string' ? opts.hintUrl.trim() : '';
    const parsedHint = hintUrl ? parseBooruUrl(hintUrl) : null;
    const rawMd5Hint = /^[0-9a-f]{32}$/i.test(hintUrl) ? hintUrl.toLowerCase() : null;
    const skipTagged = ('skipTagged' in opts) ? !!opts.skipTagged : (rawList.length > 1 && !opts.force && !hintUrl);

    const idList = [];
    let skippedAlreadyTagged = 0;
    for (const id of rawList) {
      const item = this.data.items.find((x) => x.id === id);
      if (!item) continue;
      if (skipTagged && !isItemUntagged(item)) {
        skippedAlreadyTagged++;
        continue;
      }
      idList.push(id);
    }

    const job = { cancel: false };
    this._activeJob = job;
    let matched = 0, checked = 0, likelyReencoded = 0;
    try {
      for (const id of idList) {
        if (job.cancel) break;
        const item = this.data.items.find((x) => x.id === id);
        if (!item) continue;
        checked++;
        onProgress?.({ kind: 'tag', active: true, done: checked, total: idList.length, matched, skippedAlreadyTagged });
        let found = null;
        if (parsedHint && parsedHint.site && parsedHint.postId) {
          found = await lookupBooruByPost(parsedHint.site, parsedHint.postId);
        }
        if (!found) {
          const md5s = [...new Set([
            parsedHint?.md5,
            rawMd5Hint,
            item.md5,
            item.md5FromName,
          ].filter((h) => h && /^[0-9a-f]{32}$/.test(h)))];
          for (const md5 of md5s) {
            found = await lookupBooruByMd5(md5, parsedHint?.site || null);
            if (found) break;
          }
        }
        if (found && found.tags.length) {
          item.tags = sanitizeGalleryTags([...(item.tags || []), ...found.tags]);
          if (found.rating && CONTENT_RATING_MAP[found.rating]) item.rating = found.rating;
          if (found.source && !item.source) item.source = found.source;
          item.booruSource = found.site;
          matched++;
          if (matched % 5 === 0) this._save();
        } else if (item.mime === 'image/png' && !item.md5FromName && /^(image|clipboard|paste|screenshot)/i.test(item.name || '')) {
          likelyReencoded++;
        }
        if (idList.length > 1 && !job.cancel) await sleep(220);
      }
      if (matched > 0) this._save();
    } finally {
      if (this._activeJob === job) this._activeJob = null;
      onProgress?.({ kind: 'tag', active: false, done: checked, total: idList.length, matched, skippedAlreadyTagged, canceled: job.cancel });
    }
    return { checked, matched, skippedAlreadyTagged, likelyReencoded, canceled: job.cancel };
  }

  /**
   * Direct one-shot Booru downloader (also used by CLI/tests); UI uses enqueueBooruDownload for background queueing.
   */
  async downloadFromBooru(opts = {}, onProgress = null) {
    const norm = this._normalizeBooruDownloadOpts(opts);
    const job = {
      id: 'direct_' + Date.now().toString(36),
      kind: 'download',
      label: norm.label,
      site: norm.site,
      tags: norm.tags,
      excludeTags: norm.excludeTags,
      limit: norm.limit,
      mediaFilter: norm.mediaFilter,
      ratingFilter: norm.ratingFilter,
      syncMode: norm.syncMode,
      packId: norm.packId,
      parentPackId: norm.parentPackId,
      autoPackName: norm.autoPackName,
      status: 'running',
      statusText: `Searching ${norm.site}…`,
      page: 1,
      downloaded: 0,
      duplicates: 0,
      skippedFilter: 0,
      errors: 0,
      consecutiveDups: 0,
      caughtUp: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    if (norm.cred) this._jobCreds.set(job.id, norm.cred);
    const prevListener = this._booruListener;
    if (onProgress) {
      this._booruListener = () => onProgress({
        kind: 'download',
        active: job.status === 'running',
        site: job.site,
        downloaded: job.downloaded,
        limit: job.limit,
        duplicates: job.duplicates,
        skippedFilter: job.skippedFilter,
        errors: job.errors,
        page: job.page,
        statusText: job.statusText,
        canceled: job.status === 'canceled',
      });
    }
    try {
      await this._runDownloadJob(job, this._queueGen);
    } finally {
      this._booruListener = prevListener;
      this._jobCreds.delete(job.id);
    }
    return {
      downloaded: job.downloaded,
      duplicates: job.duplicates,
      skippedFilter: job.skippedFilter,
      errors: job.errors,
      packId: job.packId,
      caughtUp: job.caughtUp,
      canceled: job.status === 'canceled',
    };
  }
}
