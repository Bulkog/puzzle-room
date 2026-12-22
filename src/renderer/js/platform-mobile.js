// Mobile & Web platform backend (IndexedDB + in-process LocalRoomHost + Android native bridge).
// Full offline solo play, local image/video gallery, profiles, picture downloads (via AndroidBridge),
// and LAN/tunnel multiplayer joining via standard WebSocket on Android / GrapheneOS / mobile browsers.

import { createRoomState, migrateState } from '../../shared/room-logic.js';
import { RoomCore } from '../../shared/room-core.js';
import { sanitizeRoomMeta, sanitizeFolders, CONTENT_RATING_MAP, effectiveRoomStatus } from '../../shared/library-logic.js';
import { createProfile, migrateProfile, levelFromXp } from '../../shared/profile-logic.js';
import {
  parseImageMeta, sanitizeGalleryTags, sanitizeGalleryPacks, sanitizeGalleryItem, extForMime, isVideoMime,
  buildAutoMetaTags, pickItemsToTag, sniffMime, INBOX_PACK_ID,
} from '../../shared/gallery-logic.js';
import { BooruQueue, resolveImageUrl } from '../../shared/booru.js';
import { APP_VERSION } from '../../shared/version.js';

const DB_NAME = 'puzzleroom_v1';
const DB_VER = 1;
const PACK_PALETTE = ['#e9a84c', '#52c480', '#4da6ff', '#b47cff', '#f472b6', '#fb923c', '#38bdf8', '#a3e635'];
const MAX_IMPORT_BYTES = 150 * 1024 * 1024;

// ---------- Compact pure-JS RFC 1321 MD5 (for Booru MD5 lookup & dedup) ----------
function md5Hex(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const len = bytes.length;
  const bitLen = len * 8;
  const padLen = ((len + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(padLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(padLen - 8, bitLen >>> 0, true);
  dv.setUint32(padLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;
  const M = new Uint32Array(16);

  for (let off = 0; off < padLen; off += 64) {
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
      else { F = C ^ (B | ~D); g = (7 * i) & 15; }
      const tmp = (F + A + K[i] + M[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((tmp << S[i]) | (tmp >>> (32 - S[i])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, a0, true); odv.setUint32(4, b0, true); odv.setUint32(8, c0, true); odv.setUint32(12, d0, true);
  let hex = '';
  for (let i = 0; i < 16; i++) hex += out[i].toString(16).padStart(2, '0');
  return hex;
}

async function sha256Hex(bytes) {
  try {
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return md5Hex(bytes) + '_' + bytes.byteLength;
  }
}

function randId(prefix) {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function hasAndroidBridge() {
  return typeof window !== 'undefined' && !!window.AndroidBridge;
}

// ---------- IndexedDB wrapper ----------
let dbPromise = null;
function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('rooms')) db.createObjectStore('rooms');
      if (!db.objectStoreNames.contains('gallery')) db.createObjectStore('gallery');
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB failed'));
  });
  return dbPromise;
}

async function idbGet(store, key) {
  const db = await openDb();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const r = tx.objectStore(store).get(key);
    r.onsuccess = () => res(r.result ?? null);
    r.onerror = () => rej(r.error);
  });
}

async function idbPut(store, key, val) {
  const db = await openDb();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(val, key);
    tx.oncomplete = () => res(true);
    tx.onerror = () => rej(tx.error);
  });
}

async function idbDel(store, key) {
  const db = await openDb();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => res(true);
    tx.onerror = () => rej(tx.error);
  });
}

async function idbAllEntries(store, prefix = '') {
  const db = await openDb();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, 'readonly');
    const st = tx.objectStore(store);
    const out = [];
    const req = st.openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) { res(out); return; }
      const k = String(cur.key);
      if (!prefix || k.startsWith(prefix)) out.push([k, cur.value]);
      cur.continue();
    };
    req.onerror = () => rej(req.error);
  });
}

function blobToDataUrl(blob) {
  if (!blob) return Promise.resolve(null);
  return new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => res(typeof fr.result === 'string' ? fr.result : null);
    fr.onerror = () => res(null);
    fr.readAsDataURL(blob);
  });
}

async function makeThumbBlob(srcBlob, mime) {
  if (!srcBlob || isVideoMime(mime)) return null;
  try {
    const bmp = await createImageBitmap(srcBlob);
    const sc = Math.min(1, 380 / Math.max(bmp.width || 1, bmp.height || 1));
    const w = Math.max(1, Math.round(bmp.width * sc));
    const h = Math.max(1, Math.round(bmp.height * sc));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    return await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.82));
  } catch {
    return null;
  }
}

// ---------- Native Android CORS-free HTTP fetch helper ----------
function proxyUrl(targetUrl, { auth = '', referer = '' } = {}) {
  if (!hasAndroidBridge()) return targetUrl;
  const p = new URLSearchParams({ url: targetUrl });
  if (auth) p.set('auth', auth);
  if (referer) p.set('ref', referer);
  return `${location.origin}/__fetch__?${p.toString()}`;
}

async function fetchTextSafe(url, opts = {}, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(proxyUrl(url, opts), { signal: ctrl.signal });
    if (!res.ok) return null;
    const text = await res.text();
    return text && text.trim() ? text : null;
  } catch {
    return null;
  } finally {
    clearTimeout(tm);
  }
}

async function fetchJsonSafe(url, opts = {}, timeoutMs = 12000) {
  const txt = await fetchTextSafe(url, opts, timeoutMs);
  if (!txt) return null;
  try { return JSON.parse(txt); } catch { return null; }
}

async function fetchBytesSafe(url, opts = {}, timeoutMs = 25000) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(proxyUrl(url, opts), { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ab = await res.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > MAX_IMPORT_BYTES) throw new Error('Invalid file size');
    return new Uint8Array(ab);
  } finally {
    clearTimeout(tm);
  }
}

// ---------- Profiles State ----------
let profilesCache = null;

async function loadProfilesData() {
  if (profilesCache) return profilesCache;
  let data = await idbGet('kv', 'profiles');
  if (!data || !Array.isArray(data.profiles) || !data.profiles.length) {
    const def = createProfile({ id: 'p_default', name: 'Player', color: '#e9a84c' });
    data = { v: 1, activeId: def.id, profiles: [def] };
    await idbPut('kv', 'profiles', data);
  } else {
    data.profiles = data.profiles.map((p) => migrateProfile(p));
    if (!data.profiles.some((p) => p.id === data.activeId)) data.activeId = data.profiles[0].id;
  }
  profilesCache = data;
  return data;
}

async function saveProfilesData() {
  if (profilesCache) await idbPut('kv', 'profiles', profilesCache);
}

async function activeProfileId() {
  const d = await loadProfilesData();
  return d.activeId;
}

// ---------- Gallery and its background queue ----------
const booruListeners = new Set();
let galProfile = null;      // whose gallery is loaded
let galLoading = null;
let galData = { v: 1, packs: [], items: [] };
let queue = null;

function emitQueue(msg) {
  for (const fn of booruListeners) { try { fn(msg); } catch (e) { console.error(e); } }
}

function makeQueue(pid, saved) {
  return new BooruQueue({
    fetchJson: (url, opts) => fetchJsonSafe(url, opts),
    fetchBytes: (url, opts) => fetchBytesSafe(url, opts),
    knownMd5: () => new Set(galData.items.map((x) => x.md5).filter(Boolean)),
    item: (id) => galData.items.find((x) => x.id === id) || null,
    packFor: (job) => {
      if (!job.packId && job.autoPackName) job.packId = ensurePackByName(job.autoPackName, { parentId: job.parentPackId });
      else if (job.packId === INBOX_PACK_ID) ensureInboxPack();
      return job.packId;
    },
    add: async (bytes, meta) => (sniffMime(bytes) ? addGalleryBuffer(bytes, meta) : { status: 'invalid' }),
    save: () => saveGalleryData(),
    storeJobs: (jobs) => idbPut('kv', 'booruJobs_' + pid, jobs).catch((e) => console.error('gallery queue', e)),
    onChange: emitQueue,
  }, saved || []);
}

async function ensureGalleryLoaded() {
  const pid = await activeProfileId();
  if (galProfile === pid) return galData;
  // several callers at once must not load it twice (the second load would drop what the first one changed)
  galLoading ||= (async () => {
    queue?.close();
    const raw = await idbGet('gallery', pid);
    galData = {
      v: 1,
      packs: sanitizeGalleryPacks(raw?.packs),
      items: (Array.isArray(raw?.items) ? raw.items : []).map(sanitizeGalleryItem).filter(Boolean),
    };
    galProfile = pid;
    queue = makeQueue(pid, await idbGet('kv', 'booruJobs_' + pid));
    queue.emit();
  })().finally(() => { galLoading = null; });
  await galLoading;
  return ensureGalleryLoaded();
}

async function saveGalleryData() {
  if (galProfile) await idbPut('gallery', galProfile, galData);
}

function ensureInboxPack() {
  const ex = galData.packs.find((p) => p.id === INBOX_PACK_ID);
  if (ex) return ex.id;
  galData.packs.unshift({ id: INBOX_PACK_ID, name: 'Inbox', color: '#4da6ff', icon: 'download', parentId: null, system: true });
  galData.packs = sanitizeGalleryPacks(galData.packs);
  return INBOX_PACK_ID;
}

function ensurePackByName(name, { parentId = null, icon = 'folder' } = {}) {
  const clean = String(name || '').trim().slice(0, 40);
  if (!clean) return null;
  let pid = parentId || null;
  if (pid === INBOX_PACK_ID) pid = ensureInboxPack();
  const ex = galData.packs.find((p) => p.name.toLowerCase() === clean.toLowerCase() && (p.parentId || null) === pid);
  if (ex) return ex.id;
  const id = randId('pk');
  const color = PACK_PALETTE[galData.packs.length % PACK_PALETTE.length];
  galData.packs.push({ id, name: clean, color, icon, parentId: pid });
  galData.packs = sanitizeGalleryPacks(galData.packs);
  return id;
}

async function addGalleryBuffer(rawBuf, { filename = 'image.jpg', packId = null, sidecar = null, thumbBuf = null } = {}) {
  await ensureGalleryLoaded();
  const bytes = rawBuf instanceof Uint8Array ? rawBuf : new Uint8Array(rawBuf);
  if (!bytes.byteLength || bytes.byteLength > MAX_IMPORT_BYTES) return { status: 'invalid' };
  const sha256 = await sha256Hex(bytes);
  const existing = galData.items.find((x) => x.sha256 === sha256);
  if (existing) {
    if (sidecar?.tags?.length) existing.tags = sanitizeGalleryTags([...(existing.tags || []), ...sidecar.tags]);
    if (sidecar?.rating && existing.rating === 'sfw' && CONTENT_RATING_MAP[sidecar.rating]) existing.rating = sidecar.rating;
    return { status: 'duplicate', item: existing };
  }

  const md5 = md5Hex(bytes);
  const meta = parseImageMeta(bytes, filename);
  const id = randId('g');
  const ext = extForMime(meta.mime);
  const pid = galProfile;
  const blob = new Blob([bytes], { type: meta.mime });
  await idbPut('blobs', `gal:${pid}:${id}`, blob);

  let thumbBlob = thumbBuf ? new Blob([thumbBuf], { type: 'image/jpeg' }) : null;
  if (!thumbBlob && !meta.isVideo) thumbBlob = await makeThumbBlob(blob, meta.mime);
  if (thumbBlob) await idbPut('blobs', `gal:${pid}:${id}:thumb`, thumbBlob);

  const tags = sanitizeGalleryTags([...meta.tags, ...(sidecar?.tags || [])]);
  const rating = sidecar?.rating || meta.rating || 'sfw';
  const cleanName = String(filename || 'Image').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').slice(0, 80) || 'Image';

  const item = {
    id,
    name: cleanName,
    file: `${id}.${ext}`,
    thumb: thumbBlob ? `${id}.jpg` : null,
    mime: meta.mime,
    isVideo: !!meta.isVideo,
    width: meta.width || 0,
    height: meta.height || 0,
    size: bytes.byteLength,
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
  galData.items.unshift(item);
  return { status: 'added', item };
}

// ---------- A room without a server: solo play on a phone or in a browser ----------
// The rules are the very same as on the computer (RoomCore), only messages go straight to the client.
let activeLocalSession = null;

class LocalRoomSession extends RoomCore {
  constructor(profileId, state, media) {
    super(state);
    this.profileId = profileId;
    this.media = media; // { mime, blob, backBlob }
    this.onMsg = null;
    this.saveTimer = 0;
    this.me = { id: 'me', local: true, ready: false, name: null, color: '#888888' };
    this.statsTimer = setInterval(() => {
      if (!this.me.ready) return;
      this.room.tickActive();
      this.broadcast({ t: 'stats', stats: this.room.s.stats });
    }, 5000);
  }
  get roomId() { return this.room.s.id; }

  connect(onMsg) { this.onMsg = onMsg; }
  disconnect() { this.onMsg = null; }

  receive(m) {
    try { this.handle(this.me, JSON.parse(JSON.stringify(m))); } catch (e) { console.error('room handle error', e); }
  }
  // a copy, as if it went over the network: the client changes its objects freely
  deliver(msg) { queueMicrotask(() => { this.onMsg?.(msg); }); }
  send(c, msg) { this.deliver(JSON.parse(JSON.stringify(msg))); return true; }
  broadcast(msg, exceptId) { if (this.me.ready && exceptId !== this.me.id) this.send(this.me, msg); }
  relay() {} // nobody else is here to see drags and cursors
  sendImage() { this.deliver({ t: 'image', ...this.media }); }

  changed() {
    this.saveTimer ||= setTimeout(() => { this.saveTimer = 0; this.save(); }, 1200);
  }
  async save() {
    try { await idbPut('rooms', `${this.profileId}:${this.roomId}`, JSON.parse(JSON.stringify(this.room.s))); } catch (e) { console.error('local room save failed', e); }
  }
  async close() {
    clearInterval(this.statsTimer);
    clearTimeout(this.saveTimer);
    this.onMsg = null;
    this.room.tickActive();
    await this.save();
  }
}

// a phone may drop the page at any moment after it goes to the background
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.hidden) activeLocalSession?.save(); });
}

export function getLocalRoomSession(roomId) {
  return activeLocalSession && activeLocalSession.roomId === roomId ? activeLocalSession : null;
}

// ---------- Native file picker helper (<input type="file">) ----------
function pickBrowserFiles({ accept = 'image/*,video/*', multiple = true } = {}) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.multiple = multiple;
    inp.style.display = 'none';
    let done = false;
    const finish = (files) => {
      if (done) return;
      done = true;
      inp.remove();
      resolve(files ? [...files] : []);
    };
    inp.addEventListener('change', () => finish(inp.files));
    inp.addEventListener('cancel', () => finish([]));
    document.body.append(inp);
    inp.click();
  });
}

// ---------- PRPF v1 binary profile archive helpers (100% compatible with desktop .prprofile) ----------
const pendingImports = new Map();
const pendingSaves = new Map();

if (typeof window !== 'undefined') {
  window.__prSaveDone = (token, ok, err) => {
    const fn = pendingSaves.get(token);
    if (!fn) return;
    pendingSaves.delete(token);
    fn({ ok: !!ok, err: err || '' });
  };
}

function detectPrpfImgExt(buf) {
  if (!buf || buf.byteLength < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
    && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'webp';
  return null;
}

function prpfExtToMime(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (e === 'png') return 'image/png';
  if (e === 'webp') return 'image/webp';
  return 'image/jpeg';
}

function bytesToBase64(bytes) {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

async function gzipBytes(raw) {
  if (typeof CompressionStream === 'undefined') return { bytes: raw, encoding: 'raw' };
  try {
    const cs = new CompressionStream('gzip');
    const w = cs.writable.getWriter();
    w.write(raw);
    w.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    return { bytes: new Uint8Array(buf), encoding: 'gzip' };
  } catch {
    return { bytes: raw, encoding: 'raw' };
  }
}

async function gunzipBytes(raw) {
  if (typeof DecompressionStream === 'undefined') throw new Error('Gzip decompression not supported in this browser');
  const ds = new DecompressionStream('gzip');
  const w = ds.writable.getWriter();
  w.write(raw);
  w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

async function saveArchiveParts(parts, fileName, mime) {
  if (hasAndroidBridge() && window.AndroidBridge.beginSaveFile) {
    const tok = window.AndroidBridge.beginSaveFile();
    if (!tok) throw new Error('Could not start export file');
    const CHUNK = 256 * 1024;
    try {
      for (const part of parts) {
        const bytes = part instanceof Blob ? new Uint8Array(await part.arrayBuffer()) : (part instanceof Uint8Array ? part : new Uint8Array(part));
        for (let off = 0; off < bytes.byteLength; off += CHUNK) {
          const slice = bytes.subarray(off, Math.min(bytes.byteLength, off + CHUNK));
          if (!window.AndroidBridge.appendSaveChunk(tok, bytesToBase64(slice))) {
            throw new Error('Failed writing export chunk');
          }
        }
      }
      const donePromise = new Promise((resolve) => pendingSaves.set(tok, resolve));
      if (!window.AndroidBridge.commitSaveFile(tok, fileName, mime)) {
        pendingSaves.delete(tok);
        throw new Error('Could not open Android save dialog');
      }
      const res = await donePromise;
      if (!res.ok) {
        if (res.err) throw new Error(res.err);
        return { canceled: true };
      }
      return { canceled: false };
    } catch (e) {
      try { window.AndroidBridge.abortSaveFile(tok); } catch {}
      throw e;
    }
  }
  const blob = new Blob(parts, { type: mime || 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return { canceled: false };
}

async function parsePrpfFile(file) {
  if (!file || file.size < 10) throw new Error('File is not a Puzzle Room profile archive');
  const hdr = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  if (hdr[0] !== 0x50 || hdr[1] !== 0x52 || hdr[2] !== 0x50 || hdr[3] !== 0x46) {
    throw new Error('File is not a Puzzle Room profile archive');
  }
  const dv = new DataView(hdr.buffer);
  const version = dv.getUint16(4, false);
  if (version !== 1) throw new Error(`Unsupported profile archive version: ${version}`);
  const manifestLen = dv.getUint32(6, false);
  if (manifestLen <= 0 || manifestLen > 16 * 1024 * 1024 || 10 + manifestLen > file.size) {
    throw new Error('Profile archive is corrupted');
  }
  const manifestRaw = await file.slice(10, 10 + manifestLen).arrayBuffer();
  const manifest = JSON.parse(new TextDecoder().decode(manifestRaw));
  const blobBase = 10 + manifestLen;
  const blobs = manifest.blobs || {};
  const p = manifest.profile || {};
  const inc = manifest.includes || {};

  let avatarData = null;
  if (manifest.avatar?.blob && blobs[manifest.avatar.blob] && blobs[manifest.avatar.blob].length <= 512 * 1024) {
    const b = blobs[manifest.avatar.blob];
    const avBytes = new Uint8Array(await file.slice(blobBase + b.offset, blobBase + b.offset + b.length).arrayBuffer());
    const ext = detectPrpfImgExt(avBytes);
    if (ext) avatarData = `data:${prpfExtToMime(ext)};base64,${bytesToBase64(avBytes)}`;
  }

  const rooms = [];
  for (const r of Array.isArray(manifest.rooms) ? manifest.rooms : []) {
    let thumb = null;
    const tk = r?.blobs?.thumb;
    if (tk && blobs[tk] && blobs[tk].length <= 256 * 1024) {
      try {
        const b = blobs[tk];
        const tb = new Uint8Array(await file.slice(blobBase + b.offset, blobBase + b.offset + b.length).arrayBuffer());
        const ext = detectPrpfImgExt(tb);
        if (ext) thumb = `data:${prpfExtToMime(ext)};base64,${bytesToBase64(tb)}`;
      } catch {}
    }
    rooms.push({
      id: String(r.id || ''),
      name: String(r.name || 'Puzzle'),
      pieces: Number(r.pieces) || 0,
      progress: Number(r.progress) || 0,
      completedAt: r.completedAt || null,
      hasTimeline: !!r.hasTimeline,
      totalBytes: Number(r.totalBytes) || 0,
      timelineBytes: Number(r.timelineBytes) || 0,
      thumb,
    });
  }

  const lv = levelFromXp(Number(p.xp) || 0);
  const galMan = manifest.gallery && typeof manifest.gallery === 'object' ? manifest.gallery : null;
  const galItemsCount = Array.isArray(galMan?.items) ? galMan.items.length : 0;
  const galPacksCount = Array.isArray(galMan?.packs) ? galMan.packs.length : 0;
  const summary = {
    version: manifest.v || 1,
    exportedAt: Number(manifest.exportedAt) || 0,
    fileSize: file.size,
    includes: {
      appearance: !!inc.appearance,
      progress: !!inc.progress,
      friends: !!inc.friends,
      rooms: !!inc.rooms && rooms.length > 0,
      timelines: !!inc.timelines && rooms.some((r) => r.hasTimeline),
      gallery: !!inc.gallery && (galItemsCount > 0 || galPacksCount > 0),
    },
    gallery: {
      count: galItemsCount,
      packsCount: galPacksCount,
      totalBytes: Number(galMan?.totalBytes) || 0,
    },
    profile: {
      name: String(p.name || 'Player').slice(0, 24),
      bio: String(p.bio || ''),
      color: p.color || '#e9a84c',
      frame: p.frame || 'none',
      banner: p.banner || 'warm_wood',
      title: p.title || 'newcomer',
      avatar: p.avatar || { kind: 'preset', id: 'puzzle' },
      avatarData,
      xp: Number(p.xp) || 0,
      level: lv.level,
      achievementsCount: p.achievements && typeof p.achievements === 'object' ? Object.keys(p.achievements).length : 0,
      puzzlesCompleted: Number(p.stats?.puzzlesCompleted) || 0,
      snaps: Number(p.stats?.snaps) || 0,
      friendsCount: Array.isArray(p.friends) ? p.friends.length : 0,
    },
    rooms,
  };
  return { manifest, blobBase, summary };
}

function mergeProfileStatsMobile(cur, imp) {
  const a = cur || {}, b = imp || {}, out = { ...a };
  const maxKeys = [
    'snaps', 'puzzlesCompleted', 'piecesCompleted', 'maxPuzzlePieces', 'activeMs', 'roomsCreated',
    'tablesCreated', 'videosExported', 'flips', 'coopPuzzles', 'coopSnaps', 'maxCoopPlayers',
    'fairPlayPuzzles', 'rotationPuzzles', 'flipPuzzles', 'squarePuzzles', 'chaosMaxPuzzles',
    'fastPuzzles', 'boxEmptied', 'bestSnapBurst', 'streakDays', 'bestStreakDays', 'friendCount',
  ];
  for (const k of maxKeys) out[k] = Math.max(Number(a[k]) || 0, Number(b[k]) || 0);
  out.completedRoomIds = [...new Set([...(a.completedRoomIds || []), ...(b.completedRoomIds || [])])];
  const daily = {};
  for (const [day, d] of Object.entries(a.daily || {})) {
    daily[day] = { snaps: Number(d?.snaps) || 0, puzzles: Number(d?.puzzles) || 0, activeMs: Number(d?.activeMs) || 0 };
  }
  for (const [day, d] of Object.entries(b.daily || {})) {
    const curD = daily[day] || { snaps: 0, puzzles: 0, activeMs: 0 };
    daily[day] = {
      snaps: Math.max(curD.snaps, Number(d?.snaps) || 0),
      puzzles: Math.max(curD.puzzles, Number(d?.puzzles) || 0),
      activeMs: Math.max(curD.activeMs, Number(d?.activeMs) || 0),
    };
  }
  out.daily = daily;
  return out;
}

// ---------- Exported mobile platform implementation ----------
export const mobilePlatform = {
  caps: {
    hostLan: false,
    tunnel: false,
    profiles: true,
    profileArchive: true,
    fileExport: true,
    nativeFullscreen: hasAndroidBridge(),
    dataDir: false,
    gallery: true,
    mobile: true,
    booru: hasAndroidBridge(),
  },

  // Rooms
  async listRooms() {
    const pid = await activeProfileId();
    const entries = await idbAllEntries('rooms', `${pid}:`);
    const out = [];
    for (const [, raw] of entries) {
      try {
        const s = migrateState(raw);
        const total = s.puzzle.cols * s.puzzle.rows;
        const groups = Object.keys(s.groups).length;
        const thumbBlob = await idbGet('blobs', `room:${pid}:${s.id}:thumb`);
        let thumbUrl = thumbBlob ? await blobToDataUrl(thumbBlob) : null;
        if (!thumbUrl && s.image?.galleryId) {
          const gt = await idbGet('blobs', `gal:${pid}:${s.image.galleryId}:thumb`);
          if (gt) thumbUrl = await blobToDataUrl(gt);
        }
        out.push({
          id: s.id,
          name: s.name,
          pieces: total,
          cols: s.puzzle.cols,
          rows: s.puzzle.rows,
          chaos: s.puzzle.chaos,
          style: s.puzzle.style,
          rotation: !!s.options.rotation,
          flip: !!s.options.flip,
          boxMode: !!s.options.boxMode,
          progress: total > 1 ? Math.max(0, Math.min(1, (total - groups) / (total - 1))) : 1,
          inBox: Object.values(s.groups).filter((g) => g.table === 'box').length,
          createdAt: s.createdAt,
          lastPlayedAt: s.stats?.lastPlayedAt || s.createdAt,
          activeMs: s.stats?.activeMs || 0,
          completedAt: s.stats?.completedAt || null,
          snaps: Object.values(s.stats?.snaps || {}).reduce((a, b) => a + b, 0),
          meta: sanitizeRoomMeta(s.meta),
          thumb: thumbUrl,
          galleryId: s.image?.galleryId || null,
        });
      } catch {}
    }
    out.sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0));
    return out;
  },

  async createRoom(o) {
    const pid = await activeProfileId();
    const id = randId('r');
    const galleryId = o.galleryId || null;
    if (!galleryId || o.image) await idbPut('blobs', `room:${pid}:${id}:img`, new Blob([o.image], { type: o.mime || 'image/jpeg' }));
    if (o.backImage) await idbPut('blobs', `room:${pid}:${id}:back`, new Blob([o.backImage], { type: 'image/jpeg' }));
    if (o.thumb) await idbPut('blobs', `room:${pid}:${id}:thumb`, new Blob([o.thumb], { type: 'image/jpeg' }));
    const state = createRoomState({
      id,
      name: String(o.name || 'Puzzle').slice(0, 80),
      image: {
        file: galleryId && !o.image ? null : 'image',
        ...(galleryId ? { galleryId } : {}),
        mime: o.mime || 'image/jpeg',
        width: o.width | 0,
        height: o.height | 0,
        ...(o.isVideo ? { isVideo: true } : {}),
        ...(o.crop ? { crop: o.crop } : {}),
        ...(o.backImage ? { back: 'back' } : {}),
        ...(o.backTransform ? { backTransform: o.backTransform } : {}),
      },
      cols: o.cols,
      rows: o.rows,
      chaos: Math.max(0, Math.min(6, Math.round((+o.chaos || 0) * 100) / 100)),
      style: o.style === 'square' ? 'square' : 'classic',
      seed: randId('s'),
      options: o.options || {},
      meta: sanitizeRoomMeta(o.meta),
    });
    await idbPut('rooms', `${pid}:${id}`, state);
    return id;
  },

  async deleteRoom(id) {
    const pid = await activeProfileId();
    if (activeLocalSession?.roomId === id) { await activeLocalSession.close(); activeLocalSession = null; }
    await idbDel('rooms', `${pid}:${id}`);
    await idbDel('blobs', `room:${pid}:${id}:img`);
    await idbDel('blobs', `room:${pid}:${id}:back`);
    await idbDel('blobs', `room:${pid}:${id}:thumb`);
    await ensureGalleryLoaded();
    let dirty = false;
    for (const it of galData.items) {
      if (Array.isArray(it.usedRoomIds) && it.usedRoomIds.includes(id)) {
        it.usedRoomIds = it.usedRoomIds.filter((x) => x !== id);
        if (!it.usedRoomIds.length) it.lastUsedAt = null;
        dirty = true;
      }
    }
    if (dirty) await saveGalleryData();
    return true;
  },

  async renameRoom(id, name) {
    const pid = await activeProfileId();
    const s = await idbGet('rooms', `${pid}:${id}`);
    if (!s) return false;
    s.name = String(name || '').trim().slice(0, 80) || s.name;
    await idbPut('rooms', `${pid}:${id}`, s);
    return true;
  },

  async resetRoom(id) {
    const pid = await activeProfileId();
    const s = await idbGet('rooms', `${pid}:${id}`);
    if (!s) return false;
    const next = createRoomState({
      id: s.id, name: s.name, image: s.image,
      cols: s.puzzle.cols, rows: s.puzzle.rows, chaos: s.puzzle.chaos, style: s.puzzle.style, cutV: s.puzzle.cutV ?? 1,
      seed: s.puzzle.seed + ':' + Date.now(),
      options: s.options,
      meta: sanitizeRoomMeta(s.meta),
    });
    next.puzzle.seed = s.puzzle.seed; // same cut, new layout
    next.createdAt = s.createdAt;
    await idbPut('rooms', `${pid}:${id}`, next);
    return true;
  },

  async updateRoomMeta(id, patch = {}) {
    const pid = await activeProfileId();
    const s = await idbGet('rooms', `${pid}:${id}`);
    if (!s) return null;
    const cur = sanitizeRoomMeta(s.meta);
    let tags = cur.tags;
    if (Array.isArray(patch.tags)) tags = patch.tags;
    if (Array.isArray(patch.addTags) || Array.isArray(patch.removeTags)) {
      const rem = new Set(patch.removeTags || []);
      tags = [...tags.filter((x) => !rem.has(x)), ...(patch.addTags || [])];
    }
    s.meta = sanitizeRoomMeta({ ...cur, ...patch, tags });
    await idbPut('rooms', `${pid}:${id}`, s);
    return s.meta;
  },

  async batchRoomMeta(ids = [], patch = {}) {
    let n = 0;
    for (const id of ids) {
      if (await this.updateRoomMeta(id, patch)) n++;
    }
    return n;
  },

  async clearRoomFolder(folderId) {
    const pid = await activeProfileId();
    const entries = await idbAllEntries('rooms', `${pid}:`);
    let n = 0;
    for (const [k, s] of entries) {
      if (s?.meta?.folderId === folderId) {
        s.meta.folderId = null;
        await idbPut('rooms', k, s);
        n++;
      }
    }
    return n;
  },

  async openRoom(id) {
    if (activeLocalSession) { await activeLocalSession.close(); activeLocalSession = null; }
    const pid = await activeProfileId();
    const raw = await idbGet('rooms', `${pid}:${id}`);
    if (!raw) throw new Error('Room not found');
    const state = migrateState(raw);
    let blob = state.image?.galleryId ? await idbGet('blobs', `gal:${pid}:${state.image.galleryId}`) : null;
    blob ||= await idbGet('blobs', `room:${pid}:${id}:img`);
    if (!blob) throw new Error('Room image not found');
    // `backFile` is what the first Android builds wrote
    const backBlob = state.image?.back || state.image?.backFile ? await idbGet('blobs', `room:${pid}:${id}:back`) : null;
    activeLocalSession = new LocalRoomSession(pid, state, { mime: blob.type || state.image.mime || 'image/jpeg', blob, backBlob });
    return { url: `local://${id}` };
  },

  async closeRoom() {
    if (activeLocalSession) { await activeLocalSession.close(); activeLocalSession = null; }
    return true;
  },

  timeline: async () => '',

  // Networking (host disabled on mobile; client WS join works directly in Client)
  lanStart: async () => { throw new Error('Hosting LAN rooms is available on desktop'); },
  lanStop: async () => true,
  lanStatus: async () => ({ open: false }),
  tunnelStart: async () => { throw new Error('Tunnel hosting is available on desktop'); },
  tunnelStop: async () => true,
  tunnelStatus: async () => ({ state: 'idle' }),
  onTunnelStatus: () => () => {},

  // Profiles
  async getProfiles() {
    const d = await loadProfilesData();
    const out = [];
    for (const p of d.profiles) {
      const avBlob = await idbGet('blobs', `avatar:${p.id}`);
      const avatarData = avBlob ? await blobToDataUrl(avBlob) : (p.avatarData || p.avatarDataUrl || null);
      out.push({ ...p, avatarData, avatarDataUrl: avatarData });
    }
    return { activeId: d.activeId, profiles: out };
  },

  async createProfile({ name, color } = {}) {
    const d = await loadProfilesData();
    const np = createProfile({ id: randId('p'), name: name || 'Player', color: color || '#e9a84c' });
    d.profiles.push(np);
    d.activeId = np.id;
    await saveProfilesData();
    return np;
  },

  async switchProfile(id) {
    const d = await loadProfilesData();
    if (!d.profiles.some((p) => p.id === id)) throw new Error('Profile not found');
    d.activeId = id;
    await saveProfilesData();
    return id;
  },

  async saveProfile(p) {
    const d = await loadProfilesData();
    const idx = d.profiles.findIndex((x) => x.id === p.id);
    if (idx < 0) return null;
    const { avatarDataUrl, ...clean } = p;
    d.profiles[idx] = migrateProfile(clean);
    await saveProfilesData();
    return d.profiles[idx];
  },

  async saveProfileAvatar(id, dataUrl) {
    const d = await loadProfilesData();
    const p = d.profiles.find((x) => x.id === id);
    if (!p) throw new Error('Profile not found');
    if (!dataUrl) {
      await idbDel('blobs', `avatar:${id}`);
      p.avatar = { kind: 'preset', id: 'puzzle' };
      await saveProfilesData();
      return { ...p, avatarData: null, avatarDataUrl: null };
    }
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(dataUrl)) throw new Error('Unsupported picture');
    const res = await fetch(dataUrl);
    await idbPut('blobs', `avatar:${id}`, await res.blob());
    p.avatar = { kind: 'custom' };
    await saveProfilesData();
    return { ...p, avatarData: dataUrl, avatarDataUrl: dataUrl };
  },

  async deleteProfile(id) {
    const d = await loadProfilesData();
    if (d.profiles.length <= 1) throw new Error('Cannot delete the only profile');
    d.profiles = d.profiles.filter((x) => x.id !== id);
    if (d.activeId === id) d.activeId = d.profiles[0].id;
    await saveProfilesData();
    return true;
  },

  async getProfileExportInfo(profileId) {
    const d = await loadProfilesData();
    const p = d.profiles.find((x) => x.id === profileId);
    if (!p) throw new Error('Profile not found');

    const avBlob = await idbGet('blobs', `avatar:${p.id}`);
    const avatarBytes = avBlob ? avBlob.size : 0;
    const hasCustomAvatar = p.avatar?.kind === 'custom' && avatarBytes > 0;

    const roomEntries = await idbAllEntries('rooms', `${p.id}:`);
    const rooms = [];
    for (const [, raw] of roomEntries) {
      try {
        const s = migrateState(raw);
        let imgBlob = await idbGet('blobs', `room:${p.id}:${s.id}:img`);
        if (!imgBlob && s.image?.galleryId) imgBlob = await idbGet('blobs', `gal:${p.id}:${s.image.galleryId}`);
        if (!imgBlob) continue;
        const backBlob = (s.image?.back || s.image?.backFile) ? await idbGet('blobs', `room:${p.id}:${s.id}:back`) : null;
        let thumbBlob = await idbGet('blobs', `room:${p.id}:${s.id}:thumb`);
        if (!thumbBlob && s.image?.galleryId) thumbBlob = await idbGet('blobs', `gal:${p.id}:${s.image.galleryId}:thumb`);
        const totalPcs = s.puzzle.cols * s.puzzle.rows;
        const groupsCnt = Object.keys(s.groups || {}).length;
        const progress = totalPcs <= 1 ? 1 : Math.max(0, Math.min(1, (totalPcs - groupsCnt) / (totalPcs - 1)));
        const stateBytes = new TextEncoder().encode(JSON.stringify(s)).byteLength;
        const imageBytes = imgBlob.size + (backBlob ? backBlob.size : 0) + (thumbBlob ? thumbBlob.size : 0);
        const thumb = thumbBlob && thumbBlob.size <= 256 * 1024 ? await blobToDataUrl(thumbBlob) : null;
        rooms.push({
          id: s.id,
          name: s.name || 'Puzzle',
          pieces: totalPcs,
          progress,
          completedAt: s.stats?.completedAt || null,
          lastPlayedAt: s.stats?.lastPlayedAt || s.createdAt || 0,
          thumb,
          hasTimeline: false,
          imageBytes,
          stateBytes,
          timelineBytes: 0,
          totalBytes: stateBytes + imageBytes,
        });
      } catch {}
    }
    rooms.sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0));

    const galRaw = await idbGet('gallery', p.id);
    const galPacks = sanitizeGalleryPacks(galRaw?.packs || []);
    const galItems = Array.isArray(galRaw?.items) ? galRaw.items : [];
    let galBytes = 0;
    let galValidCount = 0;
    for (const it of galItems) {
      if (!it?.id) continue;
      const b = await idbGet('blobs', `gal:${p.id}:${it.id}`);
      if (!b) continue;
      const tb = await idbGet('blobs', `gal:${p.id}:${it.id}:thumb`);
      galBytes += b.size + (tb ? tb.size : 0);
      galValidCount++;
    }

    const enc = new TextEncoder();
    const friendsBytes = enc.encode(JSON.stringify(p.friends || [])).byteLength;
    const progressBytes = enc.encode(JSON.stringify({ xp: p.xp, achievements: p.achievements, stats: p.stats })).byteLength;
    const appearanceBytes = avatarBytes + 1024;

    return {
      profile: {
        id: p.id,
        name: p.name,
        level: levelFromXp(p.xp).level,
        hasCustomAvatar,
        achievementsCount: Object.keys(p.achievements || {}).length,
        friendsCount: (p.friends || []).length,
        puzzlesCompleted: p.stats?.puzzlesCompleted || 0,
        snaps: p.stats?.snaps || 0,
      },
      sizes: { appearanceBytes, progressBytes, friendsBytes, galleryBytes: galBytes },
      gallery: { count: galValidCount, packsCount: galPacks.length, totalBytes: galBytes },
      rooms,
    };
  },

  async exportProfile(profileId, options = {}) {
    const d = await loadProfilesData();
    const p = d.profiles.find((x) => x.id === profileId);
    if (!p) throw new Error('Profile not found');

    const incAppearance = options.appearance !== false;
    const incProgress = options.progress !== false;
    const incFriends = options.friends !== false;
    const incRooms = options.rooms !== false;
    const incGallery = options.gallery !== false;
    const wantedRoomIds = Array.isArray(options.roomIds) ? new Set(options.roomIds) : null;

    const blobParts = [];
    const blobsMeta = {};
    let cursor = 0;
    const addBlobPart = (key, part, encoding = 'raw') => {
      const size = part instanceof Blob ? part.size : part.byteLength;
      blobsMeta[key] = { offset: cursor, length: size, encoding };
      blobParts.push(part);
      cursor += size;
    };

    const exportedProfile = { name: p.name, color: p.color, createdAt: p.createdAt };
    let avatarMeta = null;
    if (incAppearance) {
      exportedProfile.bio = p.bio || '';
      exportedProfile.frame = p.frame || 'none';
      exportedProfile.banner = p.banner || 'warm_wood';
      exportedProfile.title = p.title || 'newcomer';
      exportedProfile.showcase = Array.isArray(p.showcase) ? p.showcase.slice(0, 3) : [];
      exportedProfile.avatar = p.avatar?.kind === 'custom'
        ? { kind: 'custom' }
        : { kind: 'preset', id: p.avatar?.id || 'puzzle' };
      if (p.avatar?.kind === 'custom') {
        const avBlob = await idbGet('blobs', `avatar:${p.id}`);
        if (avBlob && avBlob.size > 0 && avBlob.size <= 512 * 1024) {
          const avBytes = new Uint8Array(await avBlob.arrayBuffer());
          const ext = detectPrpfImgExt(avBytes) || 'png';
          addBlobPart('avatar', avBytes, 'raw');
          avatarMeta = { blob: 'avatar', ext, mime: prpfExtToMime(ext), size: avBytes.byteLength };
        }
      }
    }
    if (incProgress) {
      exportedProfile.xp = p.xp || 0;
      exportedProfile.achievements = p.achievements || {};
      exportedProfile.stats = p.stats || {};
    }
    if (incFriends) {
      exportedProfile.friends = Array.isArray(p.friends) ? p.friends : [];
    }
    if (incRooms && Array.isArray(p.folders) && p.folders.length) {
      exportedProfile.folders = sanitizeFolders(p.folders);
    }

    const exportedRooms = [];
    if (incRooms) {
      const roomEntries = await idbAllEntries('rooms', `${p.id}:`);
      for (const [, raw] of roomEntries) {
        try {
          const s = migrateState(raw);
          if (wantedRoomIds && !wantedRoomIds.has(s.id)) continue;
          let imgBlob = await idbGet('blobs', `room:${p.id}:${s.id}:img`);
          if (!imgBlob && s.image?.galleryId) imgBlob = await idbGet('blobs', `gal:${p.id}:${s.image.galleryId}`);
          if (!imgBlob) continue;
          const backBlob = (s.image?.back || s.image?.backFile) ? await idbGet('blobs', `room:${p.id}:${s.id}:back`) : null;
          let thumbBlob = await idbGet('blobs', `room:${p.id}:${s.id}:thumb`);
          if (!thumbBlob && s.image?.galleryId) thumbBlob = await idbGet('blobs', `gal:${p.id}:${s.image.galleryId}:thumb`);

          const imgExt = extForMime(imgBlob.type || s.image?.mime || 'image/jpeg') || 'jpg';
          const imageFile = `image.${imgExt}`;
          const backFile = backBlob ? 'back.jpg' : null;
          const exportState = {
            ...s,
            image: {
              ...s.image,
              file: imageFile,
              ...(backFile ? { back: backFile } : {}),
            },
          };
          const prefix = `room:${s.id}:`;
          const stateRaw = new TextEncoder().encode(JSON.stringify(exportState));
          const { bytes: stateBytes, encoding: stateEnc } = await gzipBytes(stateRaw);
          addBlobPart(prefix + 'state', stateBytes, stateEnc);
          addBlobPart(prefix + 'image', imgBlob, 'raw');
          const roomBlobs = { state: prefix + 'state', image: prefix + 'image' };
          if (thumbBlob) { addBlobPart(prefix + 'thumb', thumbBlob, 'raw'); roomBlobs.thumb = prefix + 'thumb'; }
          if (backBlob) { addBlobPart(prefix + 'back', backBlob, 'raw'); roomBlobs.back = prefix + 'back'; }

          const totalPcs = s.puzzle.cols * s.puzzle.rows;
          const groupsCnt = Object.keys(s.groups || {}).length;
          exportedRooms.push({
            id: s.id,
            name: s.name || 'Puzzle',
            pieces: totalPcs,
            progress: totalPcs <= 1 ? 1 : (totalPcs - groupsCnt) / (totalPcs - 1),
            completedAt: s.stats?.completedAt || null,
            imageFile,
            backFile,
            hasThumb: !!thumbBlob,
            hasTimeline: false,
            totalBytes: stateBytes.byteLength + imgBlob.size + (thumbBlob ? thumbBlob.size : 0) + (backBlob ? backBlob.size : 0),
            timelineBytes: 0,
            blobs: roomBlobs,
          });
        } catch {}
      }
    }

    let exportedGallery = null;
    if (incGallery) {
      const galRaw = await idbGet('gallery', p.id);
      const galPacks = sanitizeGalleryPacks(galRaw?.packs || []);
      const galItems = Array.isArray(galRaw?.items) ? galRaw.items : [];
      const gItems = [];
      let totalGalBytes = 0;
      for (const it of galItems) {
        if (!it?.id) continue;
        const b = await idbGet('blobs', `gal:${p.id}:${it.id}`);
        if (!b) continue;
        const tb = await idbGet('blobs', `gal:${p.id}:${it.id}:thumb`);
        const prefix = `gal:${it.id}:`;
        addBlobPart(prefix + 'file', b, 'raw');
        const blobs = { file: prefix + 'file' };
        if (tb) { addBlobPart(prefix + 'thumb', tb, 'raw'); blobs.thumb = prefix + 'thumb'; }
        const ext = extForMime(it.mime || b.type || 'image/jpeg') || 'jpg';
        gItems.push({ ...it, file: it.file || `${it.id}.${ext}`, thumb: tb ? `${it.id}.jpg` : null, blobs });
        totalGalBytes += b.size + (tb ? tb.size : 0);
      }
      if (gItems.length || galPacks.length) {
        exportedGallery = { packs: galPacks, items: gItems, totalBytes: totalGalBytes };
      }
    }

    const manifest = {
      v: 1,
      exportedAt: Date.now(),
      includes: {
        appearance: incAppearance,
        progress: incProgress,
        friends: incFriends,
        rooms: incRooms && exportedRooms.length > 0,
        timelines: false,
        gallery: !!exportedGallery,
      },
      profile: exportedProfile,
      avatar: avatarMeta,
      rooms: exportedRooms,
      gallery: exportedGallery,
      blobs: blobsMeta,
    };

    const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
    const header = new Uint8Array(10);
    header[0] = 0x50; header[1] = 0x52; header[2] = 0x50; header[3] = 0x46; // 'PRPF'
    const hdv = new DataView(header.buffer);
    hdv.setUint16(4, 1, false);
    hdv.setUint32(6, manifestBytes.byteLength, false);

    const allParts = [header, manifestBytes, ...blobParts];
    const totalSize = header.byteLength + manifestBytes.byteLength + cursor;
    const safeName = String(p.name || 'profile').replace(/[^a-z0-9а-яё_-]+/gi, '_').slice(0, 32) || 'profile';
    const fileName = `${safeName}.prprofile`;

    const saved = await saveArchiveParts(allParts, fileName, 'application/octet-stream');
    if (saved.canceled) return { canceled: true };
    return {
      canceled: false,
      filePath: fileName,
      size: totalSize,
      roomsCount: exportedRooms.length,
      galleryCount: exportedGallery?.items?.length || 0,
      includes: manifest.includes,
    };
  },

  async pickProfileImport() {
    const files = await pickBrowserFiles({ accept: '.prprofile,application/octet-stream,*/*', multiple: false });
    if (!files.length) return { canceled: true };
    const file = files[0];
    const parsed = await parsePrpfFile(file);
    const token = randId('imp');
    pendingImports.set(token, { file, manifest: parsed.manifest, blobBase: parsed.blobBase });
    if (pendingImports.size > 4) {
      const oldest = pendingImports.keys().next().value;
      if (oldest) pendingImports.delete(oldest);
    }
    return { canceled: false, token, summary: parsed.summary };
  },

  async importProfile(token, options = {}) {
    const entry = pendingImports.get(token);
    if (!entry) throw new Error('Import session expired, please select the file again');
    pendingImports.delete(token);
    const { file, manifest, blobBase } = entry;
    const mp = manifest.profile || {};
    const inc = manifest.includes || {};
    const blobs = manifest.blobs || {};

    const readBlobBytes = async (key) => {
      const b = blobs[key];
      if (!b || b.offset < 0 || b.length <= 0 || blobBase + b.offset + b.length > file.size) return null;
      const raw = new Uint8Array(await file.slice(blobBase + b.offset, blobBase + b.offset + b.length).arrayBuffer());
      if (b.encoding === 'gzip') return gunzipBytes(raw);
      return raw;
    };

    const mode = options.mode === 'merge' ? 'merge' : 'new';
    const wantAppearance = options.appearance !== false && !!inc.appearance;
    const wantProgress = options.progress !== false && !!inc.progress;
    const wantFriends = options.friends !== false && !!inc.friends;
    const wantRooms = options.rooms !== false && !!inc.rooms;
    const wantGallery = options.gallery !== false && !!inc.gallery;
    const wantedRoomIds = Array.isArray(options.roomIds) ? new Set(options.roomIds) : null;

    const d = await loadProfilesData();
    let target;
    if (mode === 'merge') {
      target = d.profiles.find((x) => x.id === (options.targetProfileId || d.activeId));
      if (!target) throw new Error('Target profile not found');
    } else {
      const name = String(options.name || mp.name || 'Player').trim().slice(0, 24) || 'Player';
      target = createProfile({ id: randId('p'), name, color: mp.color || '#e9a84c' });
      d.profiles.push(target);
      d.activeId = target.id;
    }

    if (wantAppearance) {
      if (typeof mp.bio === 'string') target.bio = mp.bio.slice(0, 140);
      if (mp.color && mode === 'new') target.color = mp.color;
      if (mp.frame) target.frame = mp.frame;
      if (mp.banner) target.banner = mp.banner;
      if (mp.title) target.title = mp.title;
      if (Array.isArray(mp.showcase)) target.showcase = mp.showcase.slice(0, 3);
      if (mp.avatar?.kind === 'custom' && manifest.avatar?.blob) {
        const avBytes = await readBlobBytes(manifest.avatar.blob);
        if (avBytes && avBytes.byteLength > 0 && avBytes.byteLength <= 512 * 1024) {
          const ext = detectPrpfImgExt(avBytes) || 'png';
          await idbPut('blobs', `avatar:${target.id}`, new Blob([avBytes], { type: prpfExtToMime(ext) }));
          target.avatar = { kind: 'custom' };
        }
      } else if (mp.avatar?.kind === 'preset') {
        target.avatar = { kind: 'preset', id: mp.avatar.id || 'puzzle' };
      }
    }

    if (wantProgress) {
      if (mode === 'merge') {
        target.xp = Math.max(Number(target.xp) || 0, Number(mp.xp) || 0);
        target.achievements = { ...(mp.achievements || {}), ...(target.achievements || {}) };
        target.stats = mergeProfileStatsMobile(target.stats, mp.stats);
      } else {
        target.xp = Number(mp.xp) || 0;
        target.achievements = { ...(mp.achievements || {}) };
        target.stats = { ...(target.stats || {}), ...(mp.stats || {}) };
      }
    }

    if (wantFriends && Array.isArray(mp.friends)) {
      const fMap = new Map((target.friends || []).map((f) => [f.uid, { ...f }]));
      for (const f of mp.friends) {
        if (!f?.uid || f.uid === target.id) continue;
        if (!fMap.has(f.uid)) fMap.set(f.uid, { ...f });
      }
      target.friends = [...fMap.values()];
    }

    if (wantRooms && Array.isArray(mp.folders) && mp.folders.length) {
      const existing = sanitizeFolders(target.folders || []);
      const seen = new Set(existing.map((f) => f.id));
      for (const f of sanitizeFolders(mp.folders)) {
        if (!seen.has(f.id)) existing.push(f);
      }
      target.folders = existing;
    }

    let roomsCount = 0;
    if (wantRooms && Array.isArray(manifest.rooms)) {
      const existingRooms = new Set((await idbAllEntries('rooms', `${target.id}:`)).map(([k]) => k.slice(target.id.length + 1)));
      for (const r of manifest.rooms) {
        if (wantedRoomIds && !wantedRoomIds.has(r.id)) continue;
        const stBytes = r?.blobs?.state ? await readBlobBytes(r.blobs.state) : null;
        const imgBytes = r?.blobs?.image ? await readBlobBytes(r.blobs.image) : null;
        if (!stBytes || !imgBytes) continue;
        try {
          const state = migrateState(JSON.parse(new TextDecoder().decode(stBytes)));
          let rid = state.id || r.id || randId('r');
          if (existingRooms.has(rid)) rid = randId('r');
          existingRooms.add(rid);
          state.id = rid;
          const imgMime = sniffMime(imgBytes) || state.image?.mime || 'image/jpeg';
          state.image = { ...state.image, file: 'image', mime: imgMime };
          delete state.image.galleryId;
          await idbPut('blobs', `room:${target.id}:${rid}:img`, new Blob([imgBytes], { type: imgMime }));
          if (r.blobs.back) {
            const bk = await readBlobBytes(r.blobs.back);
            if (bk) {
              await idbPut('blobs', `room:${target.id}:${rid}:back`, new Blob([bk], { type: sniffMime(bk) || 'image/jpeg' }));
              state.image.back = 'back';
            }
          }
          if (r.blobs.thumb) {
            const tb = await readBlobBytes(r.blobs.thumb);
            if (tb) await idbPut('blobs', `room:${target.id}:${rid}:thumb`, new Blob([tb], { type: 'image/jpeg' }));
          }
          await idbPut('rooms', `${target.id}:${rid}`, state);
          roomsCount++;
        } catch {}
      }
    }

    let galleryCount = 0;
    if (wantGallery && manifest.gallery) {
      const gCur = (await idbGet('gallery', target.id)) || { v: 1, packs: [], items: [] };
      const packs = sanitizeGalleryPacks(gCur.packs || []);
      const packIdMap = new Map();
      for (const pk of sanitizeGalleryPacks(manifest.gallery.packs || [])) {
        const byId = packs.find((x) => x.id === pk.id);
        const byName = !byId ? packs.find((x) => x.name.toLowerCase() === pk.name.toLowerCase() && (x.parentId || null) === (pk.parentId || null)) : null;
        if (byId) packIdMap.set(pk.id, byId.id);
        else if (byName) packIdMap.set(pk.id, byName.id);
        else {
          const nid = packs.some((x) => x.id === pk.id) ? randId('pk') : pk.id;
          packs.push({ ...pk, id: nid });
          packIdMap.set(pk.id, nid);
        }
      }
      const items = Array.isArray(gCur.items) ? [...gCur.items] : [];
      const shaSet = new Set(items.map((x) => x.sha256).filter(Boolean));
      for (const it of Array.isArray(manifest.gallery.items) ? manifest.gallery.items : []) {
        const fBytes = it?.blobs?.file ? await readBlobBytes(it.blobs.file) : null;
        if (!fBytes || !fBytes.byteLength) continue;
        const sha = it.sha256 || await sha256Hex(fBytes);
        if (shaSet.has(sha)) continue;
        shaSet.add(sha);
        const gid = items.some((x) => x.id === it.id) ? randId('g') : (it.id || randId('g'));
        const mime = it.mime || sniffMime(fBytes) || 'image/jpeg';
        await idbPut('blobs', `gal:${target.id}:${gid}`, new Blob([fBytes], { type: mime }));
        let thumbName = null;
        if (it.blobs.thumb) {
          const tb = await readBlobBytes(it.blobs.thumb);
          if (tb) {
            await idbPut('blobs', `gal:${target.id}:${gid}:thumb`, new Blob([tb], { type: 'image/jpeg' }));
            thumbName = `${gid}.jpg`;
          }
        }
        const cleanItem = sanitizeGalleryItem({
          ...it,
          id: gid,
          sha256: sha,
          mime,
          packId: it.packId ? (packIdMap.get(it.packId) || null) : null,
          thumb: thumbName,
          usedRoomIds: [],
        });
        if (cleanItem) {
          items.push(cleanItem);
          galleryCount++;
        }
      }
      const nextGal = { v: 1, packs: sanitizeGalleryPacks(packs), items };
      await idbPut('gallery', target.id, nextGal);
      if (galProfile === target.id) galData = nextGal;
    }

    const idx = d.profiles.findIndex((x) => x.id === target.id);
    if (idx >= 0) d.profiles[idx] = migrateProfile(target);
    await saveProfilesData();
    const state = await this.getProfiles();
    return {
      state,
      imported: {
        profileId: target.id,
        profileName: target.name,
        roomsCount,
        galleryCount,
      },
    };
  },

  // Window, Clipboard & Files
  toggleFullscreen() {
    if (hasAndroidBridge() && window.AndroidBridge.toggleFullscreen) {
      return Promise.resolve(window.AndroidBridge.toggleFullscreen());
    }
    if (!document.fullscreenElement) return document.documentElement.requestFullscreen?.().catch(() => {});
    return document.exitFullscreen?.().catch(() => {});
  },
  setZoom: () => {},
  copy(text) {
    if (hasAndroidBridge() && window.AndroidBridge.copyText) {
      window.AndroidBridge.copyText(String(text));
      return Promise.resolve(true);
    }
    return navigator.clipboard?.writeText?.(String(text)).catch(() => {});
  },
  async saveFile({ name, data, ext }) {
    const blob = new Blob([data]);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name || (`puzzle.${ext || 'bin'}`);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return name;
  },
  showFile: async () => {},
  info: async () => ({
    version: hasAndroidBridge() ? (window.AndroidBridge.getVersion?.() || APP_VERSION) : APP_VERSION,
    platform: hasAndroidBridge() ? 'android' : 'web',
    userData: 'IndexedDB',
  }),
  openDataDir: async () => {},

  // Gallery & Packs
  async galleryList() {
    await ensureGalleryLoaded();
    const pid = await activeProfileId();
    const rooms = await this.listRooms();
    const roomMap = new Map(rooms.map((r) => [r.id, r]));
    let dirty = false;
    const items = [];
    for (const it of galData.items) {
      if (Array.isArray(it.usedRoomIds) && it.usedRoomIds.length) {
        const next = it.usedRoomIds.filter((rid) => roomMap.has(rid));
        if (next.length !== it.usedRoomIds.length) {
          it.usedRoomIds = next;
          if (!next.length) it.lastUsedAt = null;
          dirty = true;
        }
      }
      let usageState = 'unused';
      if (it.usedRoomIds?.length) {
        const linked = it.usedRoomIds.map((rid) => roomMap.get(rid)).filter(Boolean);
        if (linked.some((r) => effectiveRoomStatus(r) === 'completed')) usageState = 'completed';
        else if (linked.length) usageState = 'in_progress';
      }
      let thumbBlob = await idbGet('blobs', `gal:${pid}:${it.id}:thumb`);
      if (!thumbBlob && !it.isVideo) {
        const orig = await idbGet('blobs', `gal:${pid}:${it.id}`);
        if (orig && orig.size <= 2 * 1024 * 1024) thumbBlob = orig;
      }
      items.push({
        ...it,
        usageState,
        thumbUrl: thumbBlob ? await blobToDataUrl(thumbBlob) : null,
      });
    }
    if (dirty) await saveGalleryData();
    return { packs: galData.packs, items };
  },

  async galleryPickFiles(opts = {}) {
    const files = await pickBrowserFiles({ accept: 'image/*,video/*', multiple: true });
    if (!files.length) return { canceled: true, added: 0, duplicates: 0, errors: 0 };
    const entries = [];
    for (const f of files) {
      try { entries.push({ name: f.name || 'image.jpg', data: await f.arrayBuffer() }); } catch {}
    }
    const res = await this.galleryImportBuffers(entries, opts);
    return { canceled: false, ...res };
  },

  async galleryPickFolder(opts = {}) {
    return this.galleryPickFiles(opts);
  },

  async galleryImportBuffers(entries = [], { packId = null } = {}) {
    await ensureGalleryLoaded();
    let added = 0, duplicates = 0, errors = 0;
    const addedIds = [], itemIds = [];
    for (const e of entries) {
      try {
        const sidecar = (Array.isArray(e.tags) && e.tags.length) || e.rating || e.source
          ? { tags: e.tags || [], rating: e.rating || null, source: e.source || '' }
          : null;
        const res = await addGalleryBuffer(e.data, { filename: e.name || 'image.jpg', packId: e.packId ?? packId, sidecar, thumbBuf: e.thumb || null });
        if (res.status === 'added') { added++; addedIds.push(res.item.id); itemIds.push(res.item.id); }
        else if (res.status === 'duplicate') { duplicates++; itemIds.push(res.item.id); }
        else errors++;
      } catch { errors++; }
    }
    if (added > 0 || duplicates > 0) await saveGalleryData();
    return { added, duplicates, errors, addedIds, itemIds };
  },

  async galleryImportUrl(rawUrl, { packId = null, credentials = null } = {}) {
    await ensureGalleryLoaded();
    const { imageUrl, referer, post } = await resolveImageUrl((url, opts) => fetchJsonSafe(url, opts), rawUrl, credentials);
    const bytes = await fetchBytesSafe(imageUrl, { referer });
    if (!sniffMime(bytes)) throw new Error('This link does not lead to a picture or a video');
    const res = await addGalleryBuffer(bytes, {
      filename: new URL(imageUrl).pathname.split('/').pop() || 'image.jpg',
      packId,
      sidecar: { tags: post?.tags || [], rating: post?.rating || null, source: post?.source || String(rawUrl).trim().slice(0, 200) },
    });
    if (res.status === 'invalid') throw new Error('This link does not lead to a picture or a video');
    if (post) res.item.booruSource = post.site;
    await saveGalleryData();
    const added = res.status === 'added';
    return { added: added ? 1 : 0, duplicates: added ? 0 : 1, errors: 0, addedIds: added ? [res.item.id] : [], itemIds: [res.item.id], booruMatched: !!post?.tags.length };
  },

  async galleryReadFile(id) {
    await ensureGalleryLoaded();
    const pid = await activeProfileId();
    const item = galData.items.find((x) => x.id === id);
    if (!item) throw new Error('Gallery item not found');
    const blob = await idbGet('blobs', `gal:${pid}:${id}`);
    if (!blob) throw new Error('Gallery file missing');
    return {
      id: item.id, name: item.name, mime: item.mime, width: item.width, height: item.height,
      tags: item.tags || [], rating: item.rating || 'sfw', packId: item.packId || null,
      data: await blob.arrayBuffer(),
    };
  },

  async gallerySaveThumb(id, thumbBuf, meta = {}) {
    await ensureGalleryLoaded();
    const pid = await activeProfileId();
    const item = galData.items.find((x) => x.id === id);
    if (!item) return false;
    if (thumbBuf) {
      await idbPut('blobs', `gal:${pid}:${id}:thumb`, new Blob([thumbBuf], { type: 'image/jpeg' }));
      item.thumb = `${id}.jpg`;
    }
    const w = Number(meta?.width) | 0, h = Number(meta?.height) | 0, dur = Number(meta?.duration);
    if (w > 0 && h > 0) {
      item.width = w; item.height = h;
      item.tags = sanitizeGalleryTags([...buildAutoMetaTags({ width: w, height: h, mime: item.mime, animated: !!item.animated }), ...(item.tags || [])]);
    }
    if (Number.isFinite(dur) && dur > 0) item.duration = Math.round(dur * 10) / 10;
    await saveGalleryData();
    return true;
  },

  async galleryUpdateMeta(id, patch = {}) {
    await ensureGalleryLoaded();
    const item = galData.items.find((x) => x.id === id);
    if (!item) return null;
    if (typeof patch.name === 'string' && patch.name.trim()) item.name = patch.name.trim().slice(0, 80);
    if ('packId' in patch) item.packId = patch.packId && galData.packs.some((p) => p.id === patch.packId) ? patch.packId : null;
    if (patch.rating && CONTENT_RATING_MAP[patch.rating]) item.rating = patch.rating;
    if (Array.isArray(patch.tags)) item.tags = sanitizeGalleryTags(patch.tags);
    if (Array.isArray(patch.addTags) || Array.isArray(patch.removeTags)) {
      const rem = new Set(sanitizeGalleryTags(patch.removeTags || []));
      item.tags = sanitizeGalleryTags([...(item.tags || []).filter((t) => !rem.has(t)), ...(patch.addTags || [])]);
    }
    if (patch.resetUsed) { item.usedRoomIds = []; item.lastUsedAt = null; }
    await saveGalleryData();
    return item;
  },

  async galleryBatchMeta(ids = [], patch = {}) {
    await ensureGalleryLoaded();
    let n = 0;
    for (const id of ids) {
      const item = galData.items.find((x) => x.id === id);
      if (!item) continue;
      if ('packId' in patch) item.packId = patch.packId && galData.packs.some((p) => p.id === patch.packId) ? patch.packId : null;
      if (patch.rating && CONTENT_RATING_MAP[patch.rating]) item.rating = patch.rating;
      if (Array.isArray(patch.addTags) || Array.isArray(patch.removeTags)) {
        const rem = new Set(sanitizeGalleryTags(patch.removeTags || []));
        item.tags = sanitizeGalleryTags([...(item.tags || []).filter((t) => !rem.has(t)), ...(patch.addTags || [])]);
      }
      if (patch.resetUsed) { item.usedRoomIds = []; item.lastUsedAt = null; }
      n++;
    }
    if (n > 0) await saveGalleryData();
    return n;
  },

  async galleryMarkUsed(id, roomId) {
    await ensureGalleryLoaded();
    const item = galData.items.find((x) => x.id === id);
    if (!item) return false;
    if (!Array.isArray(item.usedRoomIds)) item.usedRoomIds = [];
    if (!item.usedRoomIds.includes(roomId)) item.usedRoomIds.push(roomId);
    item.lastUsedAt = Date.now();
    await saveGalleryData();
    return true;
  },

  async galleryDelete(ids = []) {
    await ensureGalleryLoaded();
    const pid = await activeProfileId();
    const idSet = new Set(Array.isArray(ids) ? ids : [ids]);
    // Materialize into any room that references a deleted gallery item so rooms stay intact!
    const roomEntries = await idbAllEntries('rooms', `${pid}:`);
    for (const [k, s] of roomEntries) {
      const gid = s?.image?.galleryId;
      if (gid && idSet.has(gid)) {
        const blob = await idbGet('blobs', `gal:${pid}:${gid}`);
        if (blob) {
          await idbPut('blobs', `room:${pid}:${s.id}:img`, blob);
          s.image.file = 'image';
          delete s.image.galleryId;
          await idbPut('rooms', k, s);
        }
      }
    }
    const before = galData.items.length;
    galData.items = galData.items.filter((x) => !idSet.has(x.id));
    for (const id of idSet) {
      await idbDel('blobs', `gal:${pid}:${id}`);
      await idbDel('blobs', `gal:${pid}:${id}:thumb`);
    }
    await saveGalleryData();
    return before - galData.items.length;
  },

  async gallerySavePacks(packs) {
    await ensureGalleryLoaded();
    galData.packs = sanitizeGalleryPacks(packs);
    const valid = new Set(galData.packs.map((p) => p.id));
    for (const it of galData.items) if (it.packId && !valid.has(it.packId)) it.packId = null;
    await saveGalleryData();
    return galData.packs;
  },

  // Background downloads and tag lookup
  async galleryBooruQueueState() { await ensureGalleryLoaded(); return queue.state(); },
  async galleryBooruEnqueueDownload(opts = {}) { await ensureGalleryLoaded(); return queue.addDownload(opts); },
  async galleryBooruEnqueueTag(ids = [], opts = {}) {
    await ensureGalleryLoaded();
    const { pendingIds, skippedAlreadyTagged, hintUrl } = pickItemsToTag(galData.items, ids, opts);
    if (!pendingIds.length) return { job: null, toScan: 0, skippedAlreadyTagged };
    return { job: queue.addTagging(pendingIds, { hintUrl, skippedAlreadyTagged, credentials: opts.credentials || null }), toScan: pendingIds.length, skippedAlreadyTagged };
  },
  async galleryBooruPause(id) { await ensureGalleryLoaded(); return queue.pause(id); },
  async galleryBooruResume(id) { await ensureGalleryLoaded(); return queue.resume(id); },
  async galleryCancelBooru(id = null) { await ensureGalleryLoaded(); return queue.cancel(id); },
  async galleryBooruRemove(id) { await ensureGalleryLoaded(); return queue.remove(id); },
  async galleryBooruClearDone() { await ensureGalleryLoaded(); return queue.clearFinished(); },
  async galleryBooruRecheck(id) { await ensureGalleryLoaded(); return queue.recheck(id); },
  onBooruProgress(fn) {
    booruListeners.add(fn);
    return () => booruListeners.delete(fn);
  },
};
