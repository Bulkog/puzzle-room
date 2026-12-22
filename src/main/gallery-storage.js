// Local image gallery storage per profile:
// <profileDir>/gallery/index.json
// <profileDir>/gallery/files/<id>.<ext>
// <profileDir>/gallery/thumbs/<id>.jpg
// <profileDir>/gallery/jobs.json - queue of background downloads
// SHA-256 deduplication, sidecar tags, packs (folders) and usage tracking.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CONTENT_RATING_MAP, effectiveRoomStatus } from '../shared/library-logic.js';
import {
  parseImageMeta, parseSidecarText, sanitizeGalleryTags, sanitizeGalleryPacks, sanitizeGalleryItem,
  extForMime, isVideoMime, buildAutoMetaTags, sniffMime, pickItemsToTag, INBOX_PACK_ID, GALLERY_FILE_EXTS,
} from '../shared/gallery-logic.js';
import { BooruQueue, resolveImageUrl } from '../shared/booru.js';
import { fetchBytes, fetchJson } from './safe-fetch.js';

const IMAGE_EXTS = new Set([...GALLERY_FILE_EXTS].map((x) => '.' + x));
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

export class GalleryStorage {
  constructor(dir, { makeThumb = null } = {}) {
    this.makeThumb = makeThumb;
    this._booruListener = null;
    this.queue = null;
    this.setDir(dir);
  }

  setBooruListener(fn) {
    this._booruListener = typeof fn === 'function' ? fn : null;
  }

  /** Switches to another profile's gallery. A running download stops and stays paused in its own profile. */
  setDir(dir) {
    this.queue?.close();
    this.dir = dir;
    this.filesDir = path.join(dir, 'files');
    this.thumbsDir = path.join(dir, 'thumbs');
    this.indexFile = path.join(dir, 'index.json');
    this.jobsFile = path.join(dir, 'jobs.json');
    fs.mkdirSync(this.filesDir, { recursive: true });
    fs.mkdirSync(this.thumbsDir, { recursive: true });
    this.data = this._load();
    this.queue = this._makeQueue();
    this.queue.emit();
  }

  _makeQueue() {
    const { jobsFile } = this;
    let saved = [];
    try { if (fs.existsSync(jobsFile)) saved = JSON.parse(fs.readFileSync(jobsFile, 'utf8')); } catch (e) { console.error('gallery queue', e); }
    return new BooruQueue({
      fetchJson: (url, opts) => fetchJson(url, opts),
      fetchBytes: (url, opts) => fetchBytes(url, { maxBytes: MAX_IMPORT_BYTES, ...(opts || {}) }),
      knownMd5: () => new Set(this.data.items.map((x) => x.md5).filter(Boolean)),
      item: (id) => this.data.items.find((x) => x.id === id) || null,
      packFor: (job) => {
        if (!job.packId && job.autoPackName) job.packId = this._ensurePackByName(job.autoPackName, { parentId: job.parentPackId });
        else if (job.packId === INBOX_PACK_ID) this._ensureInboxPack();
        return job.packId;
      },
      add: (buf, meta) => (sniffMime(buf) ? this._addOneBuffer(buf, meta) : { status: 'invalid' }),
      save: () => this._save(),
      storeJobs: (jobs) => { try { writeJsonAtomic(jobsFile, jobs); } catch (e) { console.error('gallery queue', e); } },
      onChange: (msg) => { try { this._booruListener?.(msg); } catch (e) { console.error('gallery queue', e); } },
    }, saved);
  }

  _load() {
    if (fs.existsSync(this.indexFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
        const packs = sanitizeGalleryPacks(raw.packs);
        const items = (Array.isArray(raw.items) ? raw.items : []).map(sanitizeGalleryItem).filter(Boolean);
        return { v: 1, packs, items };
      } catch (e) {
        // never overwrite a damaged index silently: keep it next to the new one
        console.error('gallery index load failed, recreating', e);
        try { fs.renameSync(this.indexFile, this.indexFile + '.broken-' + Date.now()); } catch {}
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

  /** One picture by link: board post (with tags & rating) or direct picture URL. */
  async importFromUrl(rawUrl, { packId = null, credentials = null } = {}) {
    const dirBefore = this.dir;
    const { imageUrl, referer, post } = await resolveImageUrl((url, opts) => fetchJson(url, opts), rawUrl, credentials);
    const buf = await fetchBytes(imageUrl, { maxBytes: MAX_IMPORT_BYTES, referer });
    if (this.dir !== dirBefore) throw new Error('The profile was switched during the download');
    if (!sniffMime(buf)) throw new Error('This link does not lead to a picture or a video');
    let filename = 'image.jpg';
    try { filename = decodeURIComponent(path.posix.basename(new URL(imageUrl).pathname)) || filename; } catch {}
    const res = this._addOneBuffer(buf, {
      filename, packId,
      sidecar: { tags: post?.tags || [], rating: post?.rating || null, source: post?.source || String(rawUrl).trim().slice(0, 200) },
    });
    if (res.status === 'invalid') throw new Error('This link does not lead to a picture or a video');
    if (post) res.item.booruSource = post.site;
    this._save();
    const added = res.status === 'added';
    return { added: added ? 1 : 0, duplicates: added ? 0 : 1, errors: 0, addedIds: added ? [res.item.id] : [], itemIds: [res.item.id], booruMatched: !!post?.tags.length };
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

  // ---------- background downloads and tag lookup ----------
  getBooruQueueState() { return this.queue.state(); }
  enqueueBooruDownload(opts = {}) { return this.queue.addDownload(opts); }
  pauseBooruJob(id) { return this.queue.pause(id); }
  resumeBooruJob(id) { return this.queue.resume(id); }
  cancelBooruJob(id = null) { return this.queue.cancel(id); }
  removeBooruJob(id) { return this.queue.remove(id); }
  clearFinishedBooruJobs() { return this.queue.clearFinished(); }
  recheckBooruJob(id) { return this.queue.recheck(id); }

  enqueueBooruTag(ids = [], opts = {}) {
    const { pendingIds, skippedAlreadyTagged, hintUrl } = pickItemsToTag(this.data.items, ids, opts);
    if (!pendingIds.length) return { job: null, toScan: 0, skippedAlreadyTagged };
    return { job: this.queue.addTagging(pendingIds, { hintUrl, skippedAlreadyTagged, credentials: opts.credentials || null }), toScan: pendingIds.length, skippedAlreadyTagged };
  }
}
