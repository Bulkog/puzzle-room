// Mobile & Web platform backend (IndexedDB + in-process LocalRoomHost + Android native bridge).
// Enables full offline solo play, local image/video gallery, profiles, Booru downloading (via AndroidBridge),
// and LAN/tunnel multiplayer joining via standard WebSocket on Android / GrapheneOS / mobile browsers.

import {
  createRoomState, Room, PROTOCOL_VERSION, migrateState,
} from '../../shared/room-logic.js';
import {
  sanitizeRoomMeta, CONTENT_RATING_MAP, effectiveRoomStatus,
} from '../../shared/library-logic.js';
import {
  createProfile, migrateProfile,
} from '../../shared/profile-logic.js';
import {
  parseImageMeta, parseBooruResponse, parseBooruPosts, parseBooruUrl, parseBooruHtml,
  sanitizeGalleryTags, sanitizeGalleryPacks, extForMime, isVideoMime, buildAutoMetaTags,
  isItemUntagged, INBOX_PACK_ID, cleanBooruPackLabel,
} from '../../shared/gallery-logic.js';

const DB_NAME = 'puzzleroom_v1';
const DB_VER = 1;
const PACK_PALETTE = ['#e9a84c', '#52c480', '#4da6ff', '#b47cff', '#f472b6', '#fb923c', '#38bdf8', '#a3e635'];
const BOORU_SUPPORTED_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'mp4', 'm4v', 'webm', 'mov', 'ogv']);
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

const BOORU_HTML_POST = {
  gelbooru: (id) => `https://gelbooru.com/index.php?page=post&s=view&id=${id}`,
  safebooru: (id) => `https://safebooru.org/index.php?page=post&s=view&id=${id}`,
};

function proxyUrl(targetUrl, { auth = '', referer = '' } = {}) {
  if (!hasAndroidBridge()) return targetUrl;
  const p = new URLSearchParams({ url: targetUrl });
  if (auth) p.set('auth', auth);
  if (referer) p.set('ref', referer);
  return `${location.origin}/__fetch__?${p.toString()}`;
}

function authString(site, cred) {
  if (cred?.login && cred?.apiKey && (site === 'e621' || site === 'e926' || site === 'danbooru')) {
    return 'Basic ' + btoa(`${cred.login}:${cred.apiKey}`);
  }
  return '';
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

async function lookupBooruByPost(site, postId) {
  if (!site || !postId) return null;
  const apiFn = BOORU_POST_ENDPOINTS[site];
  if (apiFn) {
    const json = await fetchJsonSafe(apiFn(postId));
    const parsed = json ? parseBooruResponse(site, json) : null;
    if (parsed && (parsed.tags.length || parsed.imageUrl)) return parsed;
  }
  const htmlFn = BOORU_HTML_POST[site];
  if (htmlFn) {
    const html = await fetchTextSafe(htmlFn(postId));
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
    const json = await fetchJsonSafe(ep.url(md5));
    const parsed = json ? parseBooruResponse(ep.id, json) : null;
    if (parsed && parsed.tags.length) return parsed;
  }
  return null;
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

// ---------- Gallery State & Background Booru Queue ----------
const booruListeners = new Set();
let activeGalProfile = null;
let galData = { v: 1, packs: [], items: [] };
let booruJobs = [];
const jobCreds = new Map();
let queueRunning = false;
let queueGen = 0;

async function ensureGalleryLoaded() {
  const pid = await activeProfileId();
  if (activeGalProfile === pid) return galData;
  // Pause any active job before switching profiles
  queueGen++;
  for (const j of booruJobs) {
    if (j.status === 'running') { j._req = 'pause'; j.status = 'paused'; j.statusText = 'Paused'; }
  }
  queueRunning = false;
  activeGalProfile = pid;
  const raw = await idbGet('gallery', pid);
  if (raw && Array.isArray(raw.items)) {
    galData = { v: 1, packs: sanitizeGalleryPacks(raw.packs), items: raw.items };
  } else {
    galData = { v: 1, packs: [], items: [] };
  }
  const savedJobs = await idbGet('kv', 'booruJobs_' + pid);
  booruJobs = Array.isArray(savedJobs)
    ? savedJobs.slice(-40).map((j) => {
        const c = { ...j };
        delete c._req;
        if (c.status === 'running' || c.status === 'queued') { c.status = 'paused'; c.statusText = 'Paused'; }
        return c;
      })
    : [];
  emitBooruQueue();
  return galData;
}

async function saveGalleryData() {
  const pid = await activeProfileId();
  await idbPut('gallery', pid, galData);
}

async function saveJobsData() {
  const pid = await activeProfileId();
  const clean = booruJobs.slice(-40).map(({ _req, ...rest }) => rest);
  await idbPut('kv', 'booruJobs_' + pid, clean);
}

function publicJob(j) {
  if (!j) return null;
  const { _req, pendingIds, ...rest } = j;
  return { ...rest, pendingCount: Array.isArray(pendingIds) ? pendingIds.length : 0 };
}

function emitBooruQueue(event = null) {
  const payload = { jobs: booruJobs.map(publicJob), event };
  for (const fn of booruListeners) { try { fn(payload); } catch {} }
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
  const pid = await activeProfileId();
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

function kickBooruQueue() {
  if (queueRunning) return;
  const gen = queueGen;
  queueRunning = true;
  (async () => {
    try {
      while (gen === queueGen) {
        const next = booruJobs.find((j) => j.status === 'queued');
        if (!next) break;
        if (next.kind === 'download') await runDownloadJob(next, gen);
        else if (next.kind === 'tag') await runTagJob(next, gen);
        else { next.status = 'error'; next.statusText = 'Unknown job'; }
        if (gen !== queueGen) break;
        await saveJobsData();
        emitBooruQueue((next.status === 'done' || next.status === 'error') ? { type: 'job_done', job: publicJob(next) } : null);
      }
    } finally {
      if (gen === queueGen) queueRunning = false;
    }
  })();
}

async function runTagJob(job, gen) {
  await ensureGalleryLoaded();
  const parsedHint = job.hintUrl ? parseBooruUrl(job.hintUrl) : null;
  const rawMd5Hint = /^[0-9a-f]{32}$/i.test(job.hintUrl || '') ? job.hintUrl.toLowerCase() : null;
  job.status = 'running';
  job.statusText = `Auto-tagging ${job.done} / ${job.total}…`;
  emitBooruQueue();
  try {
    while (job.pendingIds.length > 0 && !job._req && gen === queueGen) {
      const id = job.pendingIds[0];
      const item = galData.items.find((x) => x.id === id);
      if (!item) { job.pendingIds.shift(); job.done++; continue; }
      job.statusText = `Auto-tagging ${job.done + 1} / ${job.total}…`;
      emitBooruQueue();
      let found = null;
      if (parsedHint?.site && parsedHint?.postId) found = await lookupBooruByPost(parsedHint.site, parsedHint.postId);
      if (!found) {
        const md5s = [...new Set([parsedHint?.md5, rawMd5Hint, item.md5, item.md5FromName].filter((h) => h && /^[0-9a-f]{32}$/.test(h)))];
        for (const md5 of md5s) {
          if (job._req || gen !== queueGen) break;
          found = await lookupBooruByMd5(md5, parsedHint?.site || null);
          if (found) break;
        }
      }
      if (job._req || gen !== queueGen) break;
      job.pendingIds.shift();
      job.done++;
      if (found?.tags?.length) {
        item.tags = sanitizeGalleryTags([...(item.tags || []), ...found.tags]);
        if (found.rating && CONTENT_RATING_MAP[found.rating]) item.rating = found.rating;
        if (found.source && !item.source) item.source = found.source;
        item.booruSource = found.site;
        job.matched++;
        if (job.matched % 5 === 0) await saveGalleryData();
      }
      await saveJobsData();
      emitBooruQueue();
      if (job.pendingIds.length > 0 && !job._req) await sleep(220);
    }
    if (job.matched > 0) await saveGalleryData();
    job.status = job._req === 'pause' ? 'paused' : (job._req === 'cancel' ? 'canceled' : 'done');
    job.statusText = job.status === 'paused' ? 'Paused' : (job.status === 'canceled' ? 'Canceled' : 'Done');
    delete job._req;
  } catch (e) {
    job.status = 'error';
    job.statusText = e?.message || 'Error';
    delete job._req;
  }
}

async function runDownloadJob(job, gen) {
  await ensureGalleryLoaded();
  const site = job.site;
  const builder = BOORU_SEARCH_BUILDERS[site];
  if (!builder) { job.status = 'error'; job.statusText = 'Unsupported Booru site'; return; }
  const cred = jobCreds.get(job.id) || null;
  const auth = authString(site, cred);
  const rawInclude = String(job.tags || '').trim().split(/[\s,]+/).filter(Boolean);
  const rawExclude = String(job.excludeTags || '').trim().split(/[\s,]+/).map((s) => s.replace(/^-+/, '').toLowerCase()).filter(Boolean);
  const serverTerms = [...rawInclude];
  if (job.ratingFilter === 'sfw' && site !== 'e926' && site !== 'safebooru') serverTerms.push('rating:safe');
  const maxServerTerms = site === 'danbooru' && !cred?.apiKey ? 2 : 20;
  for (const ex of rawExclude) if (serverTerms.length < maxServerTerms) serverTerms.push('-' + ex);
  const queryStr = serverTerms.slice(0, maxServerTerms).join(' ');
  const excludeSet = new Set(rawExclude.map((t) => t.replace(/\s+/g, '_')));

  const ensurePack = () => {
    if (!job.packId && job.autoPackName) job.packId = ensurePackByName(job.autoPackName, { parentId: job.parentPackId || null });
    else if (job.packId === INBOX_PACK_ID) ensureInboxPack();
    return job.packId;
  };

  const existingMd5 = new Set(galData.items.map((x) => x.md5).filter(Boolean));
  const pageSize = Math.min(100, Math.max(25, Math.min(job.limit * 2, 100)));
  const maxPages = Math.min(80, Math.ceil((job.limit * 4) / pageSize) + 10);

  job.status = 'running';
  job.statusText = `Searching ${site}…`;
  emitBooruQueue();

  try {
    while (job.downloaded < job.limit && job.page <= maxPages && !job._req && gen === queueGen) {
      job.statusText = `Fetching page ${job.page}…`;
      emitBooruQueue();
      const json = await fetchJsonSafe(builder(queryStr, pageSize, job.page, cred), { auth });
      const posts = json ? parseBooruPosts(site, json) : [];
      if (!posts.length) break;

      let pageAdded = 0, pageDups = 0, interrupted = false;
      for (const post of posts) {
        if (job._req || gen !== queueGen || job.downloaded >= job.limit) {
          if (job._req || gen !== queueGen) interrupted = true;
          break;
        }
        if (!post.imageUrl || !/^https?:\/\//i.test(post.imageUrl)) { job.skippedFilter++; continue; }
        if (post.ext && !BOORU_SUPPORTED_EXTS.has(post.ext)) { job.skippedFilter++; continue; }
        const isAnimOrVid = post.isVideo || post.ext === 'gif' || post.tags.includes('meta:animated');
        if (job.mediaFilter === 'image' && post.isVideo) { job.skippedFilter++; continue; }
        if (job.mediaFilter === 'video' && !isAnimOrVid) { job.skippedFilter++; continue; }
        if (job.ratingFilter === 'sfw' && post.rating !== 'sfw') { job.skippedFilter++; continue; }
        if (job.ratingFilter === 'nsfw' && post.rating === 'sfw') { job.skippedFilter++; continue; }
        if (excludeSet.size && post.tags.some((tg) => excludeSet.has(tg))) { job.skippedFilter++; continue; }
        if (post.md5 && existingMd5.has(post.md5)) {
          job.duplicates++; pageDups++; job.consecutiveDups = (job.consecutiveDups || 0) + 1;
          if (job.syncMode === 'new_only' && job.consecutiveDups >= 25) { job.caughtUp = true; break; }
          continue;
        }
        try {
          job.statusText = `Downloading ${job.downloaded + 1} / ${job.limit} (p.${job.page})…`;
          emitBooruQueue();
          const bytes = await fetchBytesSafe(post.imageUrl, { auth });
          if (gen !== queueGen) { interrupted = true; break; }
          const filename = `${site}_${post.id || post.md5 || Date.now()}.${post.ext || 'jpg'}`;
          const res = await addGalleryBuffer(bytes, {
            filename,
            packId: ensurePack(),
            sidecar: { tags: post.tags, rating: post.rating, source: post.source },
          });
          if (res.status === 'added') {
            res.item.booruSource = site;
            existingMd5.add(res.item.md5);
            if (post.md5) existingMd5.add(post.md5);
            job.downloaded++; pageAdded++; job.consecutiveDups = 0;
            if (job.downloaded % 3 === 0) await saveGalleryData();
            await saveJobsData();
            emitBooruQueue({ type: 'item_added', jobId: job.id, packId: job.packId });
          } else if (res.status === 'duplicate') {
            job.duplicates++; pageDups++; job.consecutiveDups = (job.consecutiveDups || 0) + 1;
            if (post.md5) existingMd5.add(post.md5);
          } else {
            job.errors++;
          }
        } catch {
          job.errors++;
        }
        if (!job._req && gen === queueGen) await sleep(site === 'e621' || site === 'e926' ? 250 : 120);
      }
      if (job.caughtUp) break;
      if (job.syncMode === 'new_only' && pageAdded === 0 && pageDups >= 10) { job.caughtUp = true; break; }
      if (interrupted || job._req || gen !== queueGen) break;
      job.page++;
      await saveJobsData();
      if (job.downloaded < job.limit && !job._req) await sleep(site === 'e621' || site === 'e926' ? 500 : 250);
    }
    if (job.downloaded > 0 || job.packId) await saveGalleryData();
    job.status = job._req === 'pause' ? 'paused' : (job._req === 'cancel' ? 'canceled' : 'done');
    job.statusText = job.status === 'paused' ? 'Paused' : (job.status === 'canceled' ? 'Canceled' : (job.caughtUp ? 'Caught up' : 'Done'));
    delete job._req;
  } catch (e) {
    job.status = 'error';
    job.statusText = e?.message || 'Error';
    delete job._req;
  }
}

// ---------- In-process LocalRoomHost for solo rooms (`local://<roomId>`) ----------
let activeLocalSession = null;

class LocalRoomSession {
  constructor(profileId, roomId, state, imageObj) {
    this.profileId = profileId;
    this.roomId = roomId;
    this.room = new Room(state);
    this.image = imageObj; // { mime, blob, backMime, backBlob }
    this.clientId = 'local_host';
    this.player = { id: this.clientId, name: 'Player', color: '#e9a84c', host: true, card: null };
    this.onMsg = null;
    this.saveTimer = null;
    this.statsTimer = setInterval(() => {
      if (this.room.tickActive()) {
        this.emit({ t: 'stats', stats: this.room.s.stats });
        this.scheduleSave();
      }
    }, 5000);
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 1200);
  }

  async saveNow() {
    try {
      await idbPut('rooms', `${this.profileId}:${this.roomId}`, this.room.s);
    } catch (e) { console.error('local room save failed', e); }
  }

  emit(msg) {
    if (!this.onMsg) return;
    queueMicrotask(() => { try { this.onMsg?.(msg); } catch (e) { console.error(e); } });
  }

  receive(m) {
    const R = this.room;
    const cid = this.clientId;
    const pname = this.player.name;
    const req = m.req;
    const reply = (msg) => this.emit(req !== undefined ? { ...msg, req } : msg);

    if (m.t === 'hello') {
      this.player.name = String(m.name || 'Player').slice(0, 24);
      this.player.color = m.color || '#e9a84c';
      this.player.card = m.card || null;
      this.emit({
        t: 'welcome',
        proto: PROTOCOL_VERSION,
        you: cid,
        host: true,
        now: Date.now(),
        players: [this.player],
        state: R.snapshot(),
        image: this.image,
      });
      return;
    }

    if (m.t === 'grab') {
      const res = R.grab(cid, m.gids || []);
      reply({ t: 'grabbed', ok: res.ok, denied: res.denied, by: cid });
      return;
    }
    if (m.t === 'release') {
      R.release(cid, m.gids || []);
      return;
    }
    if (m.t === 'drag' || m.t === 'cursor') return;
    if (m.t === 'place') {
      const res = R.place(cid, m.items || [], { snap: m.snap !== false, release: !!m.release, playerName: pname });
      this.emit({ t: 'groups', upd: res.upd, del: res.del, by: cid });
      if (res.snaps) this.emit({ t: 'snap', count: res.snaps, by: cid, byName: pname, points: R.s.stats.points, pts: res.points, combo: res.combo });
      if (res.completed) this.emit({ t: 'complete', stats: R.s.stats });
      this.scheduleSave();
      return;
    }
    if (m.t === 'flip') {
      const upd = R.flip(cid, m.gids || [], { mirror: !!m.mirror, pivot: m.pivot || null });
      if (upd.length) {
        this.emit({ t: 'groups', upd, del: [], by: cid, flip: true });
        this.scheduleSave();
      }
      return;
    }
    if (m.t === 'lock') {
      const upd = R.setLocked(cid, m.gids || [], !!m.locked);
      if (upd.length) {
        this.emit({ t: 'groups', upd, del: [], by: cid });
        this.scheduleSave();
      }
      return;
    }
    if (m.t === 'pour') {
      const res = R.pour(m.count || 30, m.table || 'main', m.x || 0, m.y || 0);
      if (res.upd.length) {
        this.emit({ t: 'poured', upd: res.upd, from: { x: m.x || 0, y: m.y || 0 }, by: cid });
        this.scheduleSave();
      }
      return;
    }
    if (m.t === 'options') {
      const res = R.setOptions(m.patch || {});
      this.emit({ t: 'options', options: R.s.options });
      if (res.upd.length) this.emit({ t: 'groups', upd: res.upd, del: [], by: cid, flip: !!m.patch?.flipAllUp });
      this.scheduleSave();
      return;
    }
    if (m.t === 'table_create') {
      const tb = R.tableCreate(m.table || {});
      let upd = [];
      if (Array.isArray(m.moveGids) && m.moveGids.length) {
        const moved = R.place(cid, m.moveGids.map((gid) => {
          const g = R.s.groups[gid];
          return g ? { gid, table: tb.id, x: g.x, y: g.y, rot: g.rot } : null;
        }).filter(Boolean), { snap: false, release: true, playerName: pname });
        upd = moved.upd;
      }
      reply({ t: 'tables', tables: R.s.tables, created: tb.id });
      if (upd.length) this.emit({ t: 'groups', upd, del: [], by: cid });
      this.scheduleSave();
      return;
    }
    if (m.t === 'table_update') {
      R.tableUpdate(m.id, m.patch || {});
      this.emit({ t: 'tables', tables: R.s.tables });
      this.scheduleSave();
      return;
    }
    if (m.t === 'table_delete') {
      const res = R.tableDelete(m.id);
      this.emit({ t: 'tables', tables: R.s.tables });
      if (res.upd.length) this.emit({ t: 'groups', upd: res.upd, del: [], by: cid });
      this.scheduleSave();
      return;
    }
    if (m.t === 'rename') {
      const name = String(m.name || '').trim().slice(0, 80);
      if (name) {
        R.s.name = name;
        this.emit({ t: 'renamed', name });
        this.scheduleSave();
      }
      return;
    }
    if (m.t === 'chat') {
      const text = String(m.text || '').trim().slice(0, 500);
      if (text) this.emit({ t: 'chat', from: pname, color: this.player.color, text, ts: Date.now() });
      return;
    }
    if (m.t === 'resync') {
      this.emit({ t: 'resync', state: R.snapshot() });
    }
  }

  async close() {
    clearInterval(this.statsTimer);
    clearTimeout(this.saveTimer);
    this.room.tickActive();
    await this.saveNow();
    this.onMsg = null;
  }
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

// ---------- Exported mobile platform implementation ----------
export const mobilePlatform = {
  caps: {
    hostLan: false,
    tunnel: false,
    profiles: true,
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
    if (!galleryId && o.image) {
      await idbPut('blobs', `room:${pid}:${id}:img`, new Blob([o.image], { type: o.mime || 'image/jpeg' }));
    }
    if (o.backImage) {
      await idbPut('blobs', `room:${pid}:${id}:back`, new Blob([o.backImage], { type: 'image/jpeg' }));
    }
    if (o.thumb) {
      await idbPut('blobs', `room:${pid}:${id}:thumb`, new Blob([o.thumb], { type: 'image/jpeg' }));
    }
    const imgInfo = {
      file: galleryId ? null : 'image',
      galleryId: galleryId || undefined,
      mime: o.mime || 'image/jpeg',
      width: o.width,
      height: o.height,
      isVideo: !!o.isVideo,
      crop: o.crop || null,
      backFile: o.backImage ? 'back' : null,
      backTransform: o.backTransform || null,
    };
    const state = createRoomState({
      id,
      name: o.name,
      image: imgInfo,
      cols: o.cols,
      rows: o.rows,
      chaos: o.chaos,
      style: o.style,
      seed: o.seed,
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
      id: s.id,
      name: s.name,
      image: s.image,
      cols: s.puzzle.cols,
      rows: s.puzzle.rows,
      chaos: s.puzzle.chaos,
      style: s.puzzle.style,
      seed: s.puzzle.seed,
      options: s.options,
      meta: sanitizeRoomMeta(s.meta),
    });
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
    let imgBlob = state.image?.galleryId
      ? await idbGet('blobs', `gal:${pid}:${state.image.galleryId}`)
      : null;
    if (!imgBlob) imgBlob = await idbGet('blobs', `room:${pid}:${id}:img`);
    if (!imgBlob) throw new Error('Room image not found');
    const backBlob = state.image?.backFile ? await idbGet('blobs', `room:${pid}:${id}:back`) : null;
    activeLocalSession = new LocalRoomSession(pid, id, state, {
      mime: state.image.mime || imgBlob.type || 'image/jpeg',
      blob: imgBlob,
      backMime: backBlob ? 'image/jpeg' : null,
      backBlob,
    });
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
      const avatarDataUrl = avBlob ? await blobToDataUrl(avBlob) : (p.avatarDataUrl || null);
      out.push({ ...p, avatarDataUrl });
    }
    return { activeId: d.activeId, profiles: out };
  },

  async createProfile({ name, color } = {}) {
    const d = await loadProfilesData();
    const np = createProfile({ id: randId('p'), name: name || 'Player', color: color || '#e9a84c' });
    d.profiles.push(np);
    d.activeId = np.id;
    await saveProfilesData();
    activeGalProfile = null;
    return np;
  },

  async switchProfile(id) {
    const d = await loadProfilesData();
    if (!d.profiles.some((p) => p.id === id)) throw new Error('Profile not found');
    d.activeId = id;
    await saveProfilesData();
    activeGalProfile = null;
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
    if (!dataUrl) {
      await idbDel('blobs', `avatar:${id}`);
      return null;
    }
    const res = await fetch(dataUrl);
    await idbPut('blobs', `avatar:${id}`, await res.blob());
    return dataUrl;
  },

  async deleteProfile(id) {
    const d = await loadProfilesData();
    if (d.profiles.length <= 1) throw new Error('Cannot delete the only profile');
    d.profiles = d.profiles.filter((x) => x.id !== id);
    if (d.activeId === id) d.activeId = d.profiles[0].id;
    await saveProfilesData();
    activeGalProfile = null;
    return true;
  },

  getProfileExportInfo: async () => ({ rooms: 0, gallery: { count: 0, packsCount: 0 } }),
  exportProfile: async () => ({ canceled: true }),
  pickProfileImport: async () => ({ canceled: true }),
  importProfile: async () => ({}),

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
    version: hasAndroidBridge() ? (window.AndroidBridge.getVersion?.() || '0.9.0') : '0.9.0',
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

  async galleryImportUrl(rawUrl, { packId = null } = {}) {
    const parsed = parseBooruUrl(rawUrl);
    if (!parsed) throw new Error('Invalid image or Booru URL');
    let meta = null, imageUrl = parsed.url, referer = '';
    if (parsed.site && parsed.postId && !parsed.isDirectImage) {
      meta = await lookupBooruByPost(parsed.site, parsed.postId);
      if (!meta?.imageUrl) throw new Error('Could not find image on that Booru post');
      imageUrl = meta.imageUrl; referer = parsed.url;
    } else if (!parsed.isDirectImage && parsed.site && parsed.md5) {
      meta = await lookupBooruByMd5(parsed.md5, parsed.site);
      if (meta?.imageUrl) { imageUrl = meta.imageUrl; referer = parsed.url; }
    }
    const bytes = await fetchBytesSafe(imageUrl, { referer });
    const filename = (new URL(imageUrl).pathname.split('/').pop()) || 'image.jpg';
    const sidecar = meta ? { tags: meta.tags || [], rating: meta.rating || null, source: meta.source || parsed.url } : { tags: [], rating: null, source: parsed.url };
    const res = await addGalleryBuffer(bytes, { filename, packId, sidecar });
    if (res.status === 'invalid') throw new Error('Downloaded file is not a supported image');
    let booruMatched = !!(meta?.tags?.length);
    if (!booruMatched && res.item) {
      const found = await lookupBooruByMd5(parsed.md5 || res.item.md5, parsed.site);
      if (found?.tags?.length) {
        res.item.tags = sanitizeGalleryTags([...(res.item.tags || []), ...found.tags]);
        if (found.rating && CONTENT_RATING_MAP[found.rating]) res.item.rating = found.rating;
        res.item.booruSource = found.site;
        booruMatched = true;
      }
    }
    await saveGalleryData();
    return { added: res.status === 'added' ? 1 : 0, duplicates: res.status === 'duplicate' ? 1 : 0, errors: 0, addedIds: res.status === 'added' ? [res.item.id] : [], itemIds: [res.item.id], booruMatched };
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

  async galleryBooruQueueState() {
    await ensureGalleryLoaded();
    return { jobs: booruJobs.map(publicJob) };
  },

  async galleryBooruEnqueueDownload(opts = {}) {
    await ensureGalleryLoaded();
    let site = String(opts.site || 'e621').toLowerCase();
    let rawTagStr = String(opts.tags || '').trim();
    if (/^https?:\/\//i.test(rawTagStr)) {
      const pu = parseBooruUrl(rawTagStr);
      if (pu?.site && BOORU_SEARCH_BUILDERS[pu.site]) site = pu.site;
      if (pu?.searchTags) rawTagStr = pu.searchTags.trim();
    }
    if (!BOORU_SEARCH_BUILDERS[site]) throw new Error('Unsupported Booru site');
    const rawTokens = rawTagStr.split(/[\s,]+/).filter(Boolean);
    const inc = [], exc = String(opts.excludeTags || '').trim().split(/[\s,]+/).map((s) => s.replace(/^-+/, '').toLowerCase()).filter(Boolean);
    for (const tk of rawTokens) {
      if (tk.startsWith('-') && tk.length > 1) { const c = tk.slice(1).toLowerCase(); if (!exc.includes(c)) exc.push(c); }
      else inc.push(tk);
    }
    const packId = opts.packId || null;
    const parentPackId = opts.parentPackId || (opts.useInbox ? INBOX_PACK_ID : null);
    const autoPackName = !packId && (opts.autoPackName || opts.useInbox) ? cleanBooruPackLabel(rawTagStr, site) : '';
    const id = randId('bj');
    const job = {
      id, kind: 'download', label: autoPackName || cleanBooruPackLabel(rawTagStr, site),
      site, tags: inc.join(' '), excludeTags: exc.join(' '),
      limit: Math.max(1, Math.min(1000, Number(opts.limit) || 50)),
      mediaFilter: ['all', 'image', 'video'].includes(opts.mediaFilter) ? opts.mediaFilter : 'all',
      ratingFilter: ['any', 'sfw', 'sq', 'nsfw'].includes(opts.ratingFilter) ? opts.ratingFilter : 'any',
      syncMode: opts.syncMode === 'new_only' ? 'new_only' : 'fill',
      packId, parentPackId, autoPackName,
      status: 'queued', statusText: 'Queued', page: 1,
      downloaded: 0, duplicates: 0, skippedFilter: 0, errors: 0, consecutiveDups: 0, caughtUp: false,
      createdAt: Date.now(), updatedAt: Date.now(),
    };
    if (opts.credentials) jobCreds.set(id, opts.credentials);
    booruJobs.push(job);
    await saveJobsData();
    emitBooruQueue();
    kickBooruQueue();
    return publicJob(job);
  },

  async galleryBooruEnqueueTag(ids = [], opts = {}) {
    await ensureGalleryLoaded();
    const rawList = [...new Set(Array.isArray(ids) ? ids : [ids])].slice(0, 1000);
    const hintUrl = typeof opts?.hintUrl === 'string' ? opts.hintUrl.trim() : '';
    const skipTagged = ('skipTagged' in opts) ? !!opts.skipTagged : (rawList.length > 1 && !opts.force && !hintUrl);
    const pendingIds = [];
    let skippedAlreadyTagged = 0;
    for (const id of rawList) {
      const item = galData.items.find((x) => x.id === id);
      if (!item) continue;
      if (skipTagged && !isItemUntagged(item)) { skippedAlreadyTagged++; continue; }
      pendingIds.push(id);
    }
    if (!pendingIds.length) return { job: null, toScan: 0, skippedAlreadyTagged };
    const job = {
      id: randId('bt'), kind: 'tag', label: `Auto-tag (${pendingIds.length})`, hintUrl,
      pendingIds, total: pendingIds.length, done: 0, matched: 0, skippedAlreadyTagged,
      status: 'queued', statusText: 'Queued', createdAt: Date.now(), updatedAt: Date.now(),
    };
    booruJobs.push(job);
    await saveJobsData();
    emitBooruQueue();
    kickBooruQueue();
    return { job: publicJob(job), toScan: pendingIds.length, skippedAlreadyTagged };
  },

  async galleryBooruPause(jobId) {
    const j = booruJobs.find((x) => x.id === jobId);
    if (!j) return false;
    if (j.status === 'running') { j._req = 'pause'; j.statusText = 'Pausing…'; emitBooruQueue(); return true; }
    if (j.status === 'queued') { j.status = 'paused'; j.statusText = 'Paused'; await saveJobsData(); emitBooruQueue(); return true; }
    return false;
  },

  async galleryBooruResume(jobId) {
    const j = booruJobs.find((x) => x.id === jobId);
    if (!j || (j.status !== 'paused' && j.status !== 'error')) return false;
    delete j._req; j.status = 'queued'; j.statusText = 'Queued';
    await saveJobsData(); emitBooruQueue(); kickBooruQueue();
    return true;
  },

  async galleryCancelBooru(jobId = null) {
    const j = jobId ? booruJobs.find((x) => x.id === jobId) : booruJobs.find((x) => x.status === 'running');
    if (!j) return false;
    if (j.status === 'running') j._req = 'cancel';
    else { j.status = 'canceled'; j.statusText = 'Canceled'; await saveJobsData(); emitBooruQueue(); }
    return true;
  },

  async galleryBooruRemove(jobId) {
    const idx = booruJobs.findIndex((x) => x.id === jobId);
    if (idx < 0) return false;
    if (booruJobs[idx].status === 'running') booruJobs[idx]._req = 'cancel';
    booruJobs.splice(idx, 1);
    jobCreds.delete(jobId);
    await saveJobsData(); emitBooruQueue();
    return true;
  },

  async galleryBooruClearDone() {
    booruJobs = booruJobs.filter((j) => !['done', 'canceled', 'error'].includes(j.status));
    await saveJobsData(); emitBooruQueue();
    return true;
  },

  async galleryBooruRecheck(jobId) {
    const old = booruJobs.find((j) => j.id === jobId && j.kind === 'download');
    if (!old) return null;
    return this.galleryBooruEnqueueDownload({ ...old, syncMode: 'new_only', credentials: jobCreds.get(old.id) || null });
  },

  galleryLookupTags: (ids, opts) => mobilePlatform.galleryBooruEnqueueTag(ids, opts),
  galleryDownloadBooru: (opts) => mobilePlatform.galleryBooruEnqueueDownload(opts),
  onBooruProgress(fn) {
    booruListeners.add(fn);
    return () => booruListeners.delete(fn);
  },
};
