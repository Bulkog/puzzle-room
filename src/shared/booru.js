// Art-board ("booru") downloads and tag lookup, shared by the desktop and Android backends.
// Supports e621, Gelbooru, Danbooru, Rule34, Safebooru, e926, Yande.re and Konachan
// with optional rating filter (any / sfw / nsfw) and optional per-site API credentials.
// Zero Node/DOM dependencies: the caller passes in how to fetch things and where to store them.

import {
  sanitizeGalleryTags, inferRatingFromTags, GALLERY_FILE_EXTS,
} from './gallery-logic.js';

const enc = encodeURIComponent;

function appendKeyParams(url, cred) {
  if (!cred?.apiKey) return url;
  const sep = url.includes('?') ? '&' : '?';
  let q = `${sep}api_key=${enc(cred.apiKey)}`;
  if (cred.userId) q += `&user_id=${enc(cred.userId)}`;
  return url + q;
}

export function authHeaderForSite(site, cred) {
  if (!cred?.login || !cred?.apiKey) return '';
  if (site === 'e621' || site === 'e926' || site === 'danbooru') {
    const raw = `${cred.login}:${cred.apiKey}`;
    if (typeof btoa === 'function') return 'Basic ' + btoa(raw);
    if (typeof Buffer !== 'undefined') return 'Basic ' + Buffer.from(raw, 'utf8').toString('base64');
  }
  return '';
}

const SITES = {
  e621: {
    name: 'e621', desc: 'Full archive, animations & rich tags',
    hosts: ['e621.net', 'e6ai.net', 'static1.e621.net'],
    safe: ['s'],
    search: (tags, limit, page) => `https://e621.net/posts.json?tags=${enc(tags)}&limit=${limit}&page=${page}`,
    post: (id) => `https://e621.net/posts/${id}.json`,
    postId: (u) => u.pathname.match(/\/posts\/(\d+)/)?.[1],
    maxTerms: 40, pause: 650,
  },
  gelbooru: {
    name: 'Gelbooru', desc: 'Huge anime/art archive (API key optional)',
    hosts: ['gelbooru.com'],
    safe: ['general', 'safe'],
    search: (tags, limit, page, cred) => appendKeyParams(`https://gelbooru.com/index.php?page=dapi&s=post&q=index&json=1&tags=${enc(tags)}&limit=${limit}&pid=${page - 1}`, cred),
    post: (id, cred) => appendKeyParams(`https://gelbooru.com/index.php?page=dapi&s=post&q=index&json=1&id=${id}`, cred),
    postId: (u) => u.searchParams.get('id'),
    maxTerms: 40, pause: 250,
  },
  danbooru: {
    name: 'Danbooru', desc: 'Curated illustrations & detailed tags',
    hosts: ['danbooru.donmai.us', 'cdn.donmai.us', 'safebooru.donmai.us'],
    safe: ['g'],
    search: (tags, limit, page) => `https://danbooru.donmai.us/posts.json?tags=${enc(tags)}&limit=${limit}&page=${page}`,
    post: (id) => `https://danbooru.donmai.us/posts/${id}.json`,
    postId: (u) => u.pathname.match(/\/posts\/(\d+)/)?.[1],
    maxTerms: 2, pause: 250,
  },
  rule34: {
    name: 'Rule34', desc: 'Large adult archive (API key optional)',
    hosts: ['rule34.xxx', 'api.rule34.xxx'],
    safe: ['safe', 'general'],
    search: (tags, limit, page, cred) => appendKeyParams(`https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&tags=${enc(tags)}&limit=${limit}&pid=${page - 1}`, cred),
    post: (id, cred) => appendKeyParams(`https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&id=${id}`, cred),
    postId: (u) => u.searchParams.get('id'),
    maxTerms: 40, pause: 250,
  },
  safebooru: {
    name: 'Safebooru', desc: 'Safe-for-work anime & art',
    hosts: ['safebooru.org'],
    safe: ['safe', 'general'],
    search: (tags, limit, page) => `https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&tags=${enc(tags)}&limit=${limit}&pid=${page - 1}`,
    post: (id) => `https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&id=${id}`,
    postId: (u) => u.searchParams.get('id'),
    maxTerms: 20, pause: 150,
  },
  e926: {
    name: 'e926', desc: 'Safe-for-work e621 mirror',
    hosts: ['e926.net', 'static1.e926.net'],
    safe: ['s'],
    search: (tags, limit, page) => `https://e926.net/posts.json?tags=${enc(tags)}&limit=${limit}&page=${page}`,
    post: (id) => `https://e926.net/posts/${id}.json`,
    postId: (u) => u.pathname.match(/\/posts\/(\d+)/)?.[1],
    maxTerms: 40, pause: 600,
  },
  yandere: {
    name: 'Yande.re', desc: 'High-res anime art & scans',
    hosts: ['yande.re'],
    safe: ['s'],
    search: (tags, limit, page) => `https://yande.re/post.json?tags=${enc(tags)}&limit=${limit}&page=${page}`,
    post: (id) => `https://yande.re/post.json?tags=${enc('id:' + id)}`,
    postId: (u) => u.pathname.match(/\/post\/show\/(\d+)/)?.[1],
    maxTerms: 6, pause: 250,
  },
  konachan: {
    name: 'Konachan', desc: 'High-res wallpapers',
    hosts: ['konachan.com', 'konachan.net'],
    safe: ['s'],
    search: (tags, limit, page) => `https://konachan.com/post.json?tags=${enc(tags)}&limit=${limit}&page=${page}`,
    post: (id) => `https://konachan.com/post.json?tags=${enc('id:' + id)}`,
    postId: (u) => u.pathname.match(/\/post\/show\/(\d+)/)?.[1],
    maxTerms: 6, pause: 250,
  },
};

export const BOORU_SITES = Object.entries(SITES).map(([id, s]) => ({ id, name: s.name, desc: s.desc }));
export const BOORU_DEFAULT_SITE = 'e621';
export const BOORU_MAX_LIMIT = 1000;

const hostIs = (host, base) => host === base || host.endsWith('.' + base);
const isMd5 = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
const VIDEO_EXTS = ['mp4', 'm4v', 'webm', 'mov', 'ogv'];

export function isRefusedHost() { return false; }

export function isBooruSite(id) { return typeof id === 'string' && Object.hasOwn(SITES, id); }

/** True when the board's rating value represents its safe/general category. */
export function isSafeBooruRating(site, rating) {
  if (!isBooruSite(site) || typeof rating !== 'string') return false;
  return SITES[site].safe.includes(rating.trim().toLowerCase());
}

/** Normalizes a board rating + tags into gallery content rating: 'sfw' | 'nsfw' | 'nsfl'. */
export function normalizeBooruRating(site, rawRating, tags = []) {
  const fromTags = inferRatingFromTags(tags);
  if (fromTags === 'nsfl') return 'nsfl';
  const r = typeof rawRating === 'string' ? rawRating.trim().toLowerCase() : '';
  if (!r) return fromTags;
  if (isSafeBooruRating(site, r)) return fromTags === 'nsfw' ? 'nsfw' : 'sfw';
  if (['e', 'explicit', 'q', 'questionable', 's', 'sensitive', 'nsfw'].includes(r)) return 'nsfw';
  return fromTags;
}

/** Normalizes one post of any supported board. */
export function parseBooruPost(site, post) {
  if (!isBooruSite(site) || !post || typeof post !== 'object') return null;
  const raw = [];
  const push = (tk, isMeta = false) => {
    if (!tk || typeof tk !== 'string') return;
    if (/^(animated|animated_gif|animated_png|webm|mp4)$/.test(tk)) raw.push('meta:animated');
    else if (isMeta && /^(highres|absurdres|lowres)$/.test(tk)) raw.push('meta:' + tk);
    else raw.push(tk);
  };
  const words = (v) => (typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : []);
  if (Array.isArray(post.tags)) for (const tk of post.tags) push(tk);
  else if (post.tags && typeof post.tags === 'object') {
    for (const [cat, list] of Object.entries(post.tags)) {
      if (cat === 'invalid' || !Array.isArray(list)) continue;
      for (const tk of list) push(tk, cat === 'meta');
    }
  }
  for (const tk of words(post.tag_string_meta)) push(tk, true);
  for (const f of ['tag_string_artist', 'tag_string_character', 'tag_string_copyright', 'tag_string_general', 'tags']) {
    for (const tk of words(post[f])) push(tk);
  }

  const plain = raw.map((x) => x.toLowerCase());
  const rating = normalizeBooruRating(site, post.rating, plain);
  const safe = rating === 'sfw' && isSafeBooruRating(site, post.rating);

  const src = typeof post.source === 'string' ? post.source : (Array.isArray(post.sources) ? post.sources[0] : '');
  const imageUrl = [
    post.files?.original?.url, post.files?.sample?.jpg, post.file?.url, post.file_url,
    post.large_file_url, post.sample?.url, post.sample_url,
  ].find((c) => typeof c === 'string' && /^https?:\/\//i.test(c)) || '';
  const md5 = String(post.files?.meta?.md5 || post.file?.md5 || post.md5 || post.hash || '').toLowerCase();
  const ext = String(post.files?.meta?.ext || post.file?.ext || post.file_ext
    || imageUrl.match(/\.([a-z0-9]{2,5})(?:$|\?)/i)?.[1] || '').toLowerCase();
  return {
    id: post.id ? String(post.id) : '',
    site,
    rating,
    safe,
    tags: sanitizeGalleryTags(raw),
    source: typeof src === 'string' ? src.trim().slice(0, 200) : '',
    imageUrl,
    md5: isMd5(md5) ? md5 : '',
    ext,
    isVideo: VIDEO_EXTS.includes(ext),
  };
}

/** Normalizes a JSON answer (list, {posts}, {post} or a single post). */
export function parseBooruPosts(site, data) {
  let list = [];
  if (Array.isArray(data)) list = data;
  else if (Array.isArray(data?.posts)) list = data.posts;
  else if (Array.isArray(data?.post)) list = data.post;
  else if (data?.post && typeof data.post === 'object') list = [data.post];
  else if (data && typeof data === 'object' && (data.id || data.tag_string || data.tags || data.file)) list = [data];
  return list.map((p) => parseBooruPost(site, p)).filter(Boolean);
}

/** Splits a pasted link into board, post number, MD5 and search query. */
export function parseBooruUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(s)) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const md5 = (u.pathname.match(/(?:^|[/_-])([0-9a-f]{32})(?:\.[a-z0-9]{2,5}|$)/i)
    || u.search.match(/(?:md5(?:[=:]|%3A))([0-9a-f]{32})/i))?.[1]?.toLowerCase() || null;
  const site = Object.keys(SITES).find((id) => SITES[id].hosts.some((h) => hostIs(host, h))) || null;
  const pid = site ? SITES[site].postId(u) : null;
  return {
    url: u.href,
    host,
    site,
    refused: false,
    postId: pid && /^\d{1,12}$/.test(pid) ? pid : null,
    md5,
    isDirectImage: /\.(?:jpe?g|png|webp|gif|bmp|avif|mp4|webm|mov|m4v|ogv)$/i.test(u.pathname),
    searchTags: u.searchParams.get('tags') || '',
  };
}

/** Pack name for a query: without exclusions and service terms. */
export function cleanBooruPackLabel(rawTags = '', site = '') {
  let s = String(rawTags || '').trim();
  if (/^https?:\/\//i.test(s)) {
    const pu = parseBooruUrl(s);
    s = pu?.searchTags ? pu.searchTags.trim() : '';
    if (!site && pu?.site) site = pu.site;
  }
  const label = s.split(/[\s,]+/).filter((tk) => tk && !tk.startsWith('-') && !SERVICE_TERM.test(tk)).join(' ');
  return (label || SITES[site]?.name || 'Booru').slice(0, 40);
}
const SERVICE_TERM = /^(?:rating|order|sort|score|favcount|status|type|date|id|limit|user|pool):/i;

// ---------- network ----------
export async function lookupBooruPost(fetchJson, site, postId, cred = null) {
  if (!isBooruSite(site) || !/^\d{1,12}$/.test(String(postId || ''))) return null;
  const auth = authHeaderForSite(site, cred);
  const json = await fetchJson(SITES[site].post(postId, cred), auth ? { auth } : undefined);
  return parseBooruPosts(site, json)[0] || null;
}

export async function lookupBooruMd5(fetchJson, md5, preferredSite = null, creds = null) {
  if (!isMd5(md5)) return null;
  const ids = Object.keys(SITES);
  if (isBooruSite(preferredSite)) ids.sort((a, b) => (b === preferredSite) - (a === preferredSite));
  for (const id of ids) {
    const cred = creds?.[id] || null;
    const auth = authHeaderForSite(id, cred);
    const json = await fetchJson(SITES[id].search('md5:' + md5, 1, 1, cred), auth ? { auth } : undefined);
    // the board must confirm the hash: some answer an unknown query with unrelated posts
    const hit = parseBooruPosts(id, json).find((p) => p.md5 === md5 && p.tags.length);
    if (hit) return hit;
  }
  return null;
}

/**
 * Resolves a pasted link: board post links fetch image + tags via API; direct image links
 * also look up metadata if a board/MD5 is recognized, falling back to downloading the URL directly.
 */
export async function resolveImageUrl(fetchJson, rawUrl, creds = null) {
  const p = parseBooruUrl(rawUrl);
  if (!p) throw new Error('That does not look like a link to a picture');
  if (!p.site) {
    const post = p.md5 ? await lookupBooruMd5(fetchJson, p.md5, null, creds) : null;
    return { imageUrl: p.url, referer: '', post };
  }
  const cred = creds?.[p.site] || null;
  const post = p.postId
    ? await lookupBooruPost(fetchJson, p.site, p.postId, cred)
    : (p.md5 ? await lookupBooruMd5(fetchJson, p.md5, p.site, creds) : null);
  if (post?.imageUrl) return { imageUrl: post.imageUrl, referer: p.url, post };
  if (p.isDirectImage) return { imageUrl: p.url, referer: '', post };
  throw new Error('Could not find a picture at this link');
}

// ---------- background queue ----------
const splitTerms = (s) => String(s || '').trim().split(/[\s,]+/).filter(Boolean);

/** Turns the dialog's options into a clean download job. */
export function createDownloadJob(id, opts = {}) {
  let site = String(opts.site || BOORU_DEFAULT_SITE).toLowerCase();
  let query = String(opts.tags || '').trim();
  if (/^https?:\/\//i.test(query)) {
    const pu = parseBooruUrl(query);
    if (!pu?.site) throw new Error('This site is not supported');
    site = pu.site;
    query = pu.searchTags.trim();
  }
  if (!isBooruSite(site)) throw new Error('This site is not supported');
  const include = [];
  const exclude = new Set(splitTerms(opts.excludeTags).map((x) => x.replace(/^-+/, '').toLowerCase()).filter(Boolean));
  for (const tk of splitTerms(query)) {
    if (tk.startsWith('-')) { if (tk.length > 1) exclude.add(tk.slice(1).toLowerCase()); } else include.push(tk.slice(0, 80));
  }
  if (!include.length) throw new Error('Enter at least one tag or artist name');
  const tags = include.slice(0, 30).join(' ');
  const packId = typeof opts.packId === 'string' && opts.packId ? opts.packId : null;
  let autoPackName = '';
  if (!packId && (opts.autoPackName || opts.useInbox)) {
    const n = String(opts.autoPackName || '').trim();
    autoPackName = (n && !/^https?:\/\//i.test(n) ? n : cleanBooruPackLabel(tags, site)).slice(0, 40);
  }
  const ratingFilter = ['any', 'sfw', 'nsfw'].includes(opts.ratingFilter) ? opts.ratingFilter : 'any';
  const now = Date.now();
  return {
    id, kind: 'download', site, tags,
    excludeTags: [...exclude].slice(0, 40).join(' '),
    label: autoPackName || cleanBooruPackLabel(tags, site),
    limit: Math.max(1, Math.min(BOORU_MAX_LIMIT, Math.round(Number(opts.limit)) || 100)),
    mediaFilter: ['all', 'image', 'video'].includes(opts.mediaFilter) ? opts.mediaFilter : 'all',
    ratingFilter,
    syncMode: opts.syncMode === 'new_only' ? 'new_only' : 'fill',
    packId, autoPackName,
    parentPackId: opts.parentPackId || (opts.useInbox ? 'pk_inbox' : null),
    status: 'queued', statusText: 'Queued', page: 1,
    downloaded: 0, duplicates: 0, skippedFilter: 0, errors: 0, consecutiveDups: 0, caughtUp: false,
    createdAt: now, updatedAt: now,
  };
}

/** Jobs read from disk: running ones become paused, unknown sites become errors. */
export function restoreJobs(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-40).filter((j) => j && typeof j === 'object' && typeof j.id === 'string').map((j) => {
    const { _req, credentials, ...job } = j;
    if (job.status === 'running' || job.status === 'queued') { job.status = 'paused'; job.statusText = 'Paused'; }
    if (job.kind === 'download') {
      if (!['any', 'sfw', 'nsfw'].includes(job.ratingFilter)) job.ratingFilter = 'any';
      if (!isBooruSite(job.site) && job.status !== 'done') {
        job.status = 'error'; job.statusText = 'This site is not supported';
      }
    }
    if (job.kind === 'tag' && !Array.isArray(job.pendingIds)) job.pendingIds = [];
    return job;
  });
}

export function publicJob(j) {
  if (!j) return null;
  const { _req, pendingIds, credentials, ...rest } = j;
  return { ...rest, pendingCount: Array.isArray(pendingIds) ? pendingIds.length : 0 };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CAUGHT_UP_STREAK = 25;

function finishJob(job) {
  const st = job._req === 'pause' ? 'paused' : job._req === 'cancel' ? 'canceled' : 'done';
  job.status = st;
  job.statusText = st === 'paused' ? 'Paused' : st === 'canceled' ? 'Canceled' : (job.caughtUp ? 'Caught up' : 'Done');
  delete job._req;
  job.updatedAt = Date.now();
}
function failJob(job, e) {
  job.status = 'error';
  job.statusText = e?.message || 'Error';
  delete job._req;
  job.updatedAt = Date.now();
}

function matchesRatingFilter(post, filter) {
  if (!filter || filter === 'any') return true;
  if (filter === 'sfw') return post.rating === 'sfw';
  if (filter === 'nsfw') return post.rating === 'nsfw' || post.rating === 'nsfl';
  return true;
}

/**
 * Downloads posts for a job. `io` is what a backend provides:
 *   stale()                        - the profile was switched, stop touching anything
 *   fetchJson(url, opts), fetchBytes(url, opts)
 *   knownMd5()                     - Set of hashes already in the gallery
 *   packFor(job)                   - pack id for new pictures, created on first use
 *   add(bytes, meta)               - stores one file, returns { status, item }
 *   save(), saveJobs()             - persist the gallery / the queue
 *   emit(event)                    - progress for the UI
 */
export async function runDownloadJob(job, io, cred = null) {
  const cfg = SITES[job.site];
  if (!isBooruSite(job.site)) { failJob(job, new Error('This site is not supported')); return; }
  const stop = () => !!job._req || io.stale();
  const include = splitTerms(job.tags);
  const exclude = splitTerms(job.excludeTags);
  if (!include.length) { failJob(job, new Error('Enter at least one tag or artist name')); return; }
  const query = [...include, ...exclude.map((x) => '-' + x)].slice(0, cfg.maxTerms).join(' ');
  const banned = new Set(exclude);
  const known = io.knownMd5();
  const pageSize = 100;
  const maxPages = Math.min(80, Math.ceil((job.limit * 4) / pageSize) + 10);
  const auth = authHeaderForSite(job.site, cred);
  const reqOpts = auth ? { auth } : undefined;
  job.status = 'running';
  job.statusText = `Searching ${cfg.name}…`;
  io.emit(null);
  try {
    while (job.downloaded < job.limit && job.page <= maxPages && !stop()) {
      job.statusText = `Fetching page ${job.page}…`;
      io.emit(null);
      const json = await io.fetchJson(cfg.search(query, pageSize, job.page, cred), reqOpts);
      if (stop()) break;
      if (json == null && job.page === 1) throw new Error(`${cfg.name} did not answer`);
      const posts = parseBooruPosts(job.site, json);
      if (!posts.length) break;
      let added = 0, dups = 0;
      for (const post of posts) {
        if (stop() || job.downloaded >= job.limit) break;
        const anim = post.isVideo || post.ext === 'gif' || post.tags.includes('meta:animated');
        if (!matchesRatingFilter(post, job.ratingFilter) || !post.imageUrl || !GALLERY_FILE_EXTS.has(post.ext)
          || (job.mediaFilter === 'image' && post.isVideo)
          || (job.mediaFilter === 'video' && !anim)
          || post.tags.some((x) => banned.has(x))) { job.skippedFilter++; continue; }
        let dup = !!(post.md5 && known.has(post.md5));
        if (!dup) {
          job.statusText = `Downloading ${job.downloaded + 1} / ${job.limit} (p.${job.page})…`;
          io.emit(null);
          try {
            const bytes = await io.fetchBytes(post.imageUrl);
            if (io.stale()) return;
            const res = await io.add(bytes, {
              filename: `${job.site}_${post.id || post.md5 || Date.now()}.${post.ext}`,
              packId: io.packFor(job),
              sidecar: { tags: post.tags, rating: post.rating, source: post.source },
            });
            if (res.status === 'added') {
              res.item.booruSource = job.site;
              known.add(res.item.md5);
              job.downloaded++; added++; job.consecutiveDups = 0;
              await io.save();
              await io.saveJobs();
              io.emit({ type: 'item_added', jobId: job.id, packId: job.packId });
            } else if (res.status === 'duplicate') dup = true;
            else job.errors++;
            if (post.md5) known.add(post.md5);
          } catch { job.errors++; }
          job.updatedAt = Date.now();
          if (!stop()) await sleep(cfg.pause);
        }
        if (dup) {
          job.duplicates++; dups++; job.consecutiveDups++;
          if (job.syncMode === 'new_only' && job.consecutiveDups >= CAUGHT_UP_STREAK) { job.caughtUp = true; break; }
        }
      }
      if (io.stale()) return;
      if (job.syncMode === 'new_only' && !added && dups >= 10) job.caughtUp = true;
      if (job.caughtUp || job._req) break;
      job.page++; // only after the page is finished, so that resuming never skips posts
      await io.saveJobs();
      if (job.downloaded < job.limit) await sleep(cfg.pause);
    }
    if (io.stale()) return;
    finishJob(job);
  } catch (e) {
    if (!io.stale()) failJob(job, e);
  }
}

/** Looks pictures up by file hash and adds the tags and rating that were found. */
export async function runTagJob(job, io, creds = null) {
  const hint = job.hintUrl ? parseBooruUrl(job.hintUrl) : null;
  const hintMd5 = isMd5(String(job.hintUrl || '').toLowerCase()) ? job.hintUrl.toLowerCase() : hint?.md5;
  const stop = () => !!job._req || io.stale();
  job.status = 'running';
  try {
    while (job.pendingIds.length && !stop()) {
      job.statusText = `Auto-tagging ${job.done + 1} / ${job.total}…`;
      io.emit(null);
      const item = io.item(job.pendingIds[0]);
      let found = null;
      if (item) {
        if (hint?.site && hint.postId) found = await lookupBooruPost(io.fetchJson, hint.site, hint.postId, creds?.[hint.site]);
        for (const md5 of new Set([hintMd5, item.md5, item.md5FromName])) {
          if (found || stop()) break;
          found = await lookupBooruMd5(io.fetchJson, md5, hint?.site, creds);
        }
        if (stop()) break;
      }
      job.pendingIds.shift();
      job.done++;
      if (found?.tags.length) {
        item.tags = sanitizeGalleryTags([...(item.tags || []), ...found.tags]);
        if (found.rating && (!item.rating || item.rating === 'sfw')) item.rating = found.rating;
        item.source ||= found.source;
        item.booruSource = found.site;
        job.matched++;
        await io.save();
      }
      job.updatedAt = Date.now();
      await io.saveJobs();
      if (job.pendingIds.length && !stop()) await sleep(220);
    }
    if (io.stale()) return;
    finishJob(job);
  } catch (e) {
    if (!io.stale()) failJob(job, e);
  }
}

/**
 * The queue itself: one job at a time, survives restarts (as paused), pausable.
 * `io` as above plus item(id) and storeJobs(list). A backend makes a new queue per profile.
 */
export class BooruQueue {
  constructor(io, saved = []) {
    this.io = { ...io, stale: () => this.closed, saveJobs: () => this.save(), emit: (ev) => this.emit(ev) };
    this.jobs = restoreJobs(saved);
    this.creds = new Map(); // in-memory credentials per job id (never written to disk)
    this.running = false;
    this.closed = false;
    this.seq = 0;
  }

  state() { return { jobs: this.jobs.map(publicJob) }; }
  emit(event = null) { if (!this.closed) this.io.onChange?.({ ...this.state(), event }); }
  save() { return this.io.storeJobs(this.jobs.slice(-40).map(({ _req, credentials, ...rest }) => rest)); }
  find(id) { return this.jobs.find((j) => j.id === id) || null; }
  newId(p) { return `${p}_${Date.now().toString(36)}_${(this.seq++).toString(36)}${Math.random().toString(36).slice(2, 5)}`; }

  /** Stops for good (profile switch): whatever was running is kept as paused. */
  close() {
    for (const j of this.jobs) if (j.status === 'running') { j.status = 'paused'; j.statusText = 'Paused'; delete j._req; }
    const p = this.save();
    this.closed = true;
    return p;
  }

  push(job, cred = null) {
    if (cred) this.creds.set(job.id, cred);
    this.jobs.push(job);
    while (this.jobs.length > 40) {
      const i = this.jobs.findIndex((j) => ['done', 'canceled', 'error'].includes(j.status));
      if (i < 0) break;
      const [rem] = this.jobs.splice(i, 1);
      if (rem) this.creds.delete(rem.id);
    }
    this.changed();
    this.kick();
    return publicJob(job);
  }
  changed() { this.save(); this.emit(); }

  addDownload(opts = {}) {
    return this.push(createDownloadJob(this.newId('bj'), opts), opts.credentials || null);
  }

  addTagging(ids, { hintUrl = '', total = ids.length, skippedAlreadyTagged = 0, credentials = null } = {}) {
    const now = Date.now();
    return this.push({
      id: this.newId('bt'), kind: 'tag', label: `Auto-tag (${total})`, hintUrl: String(hintUrl).slice(0, 500),
      pendingIds: [...ids], total, done: 0, matched: 0, skippedAlreadyTagged,
      status: 'queued', statusText: 'Queued', createdAt: now, updatedAt: now,
    }, credentials);
  }

  pause(id) {
    const j = this.find(id);
    if (j?.status === 'running') { j._req = 'pause'; j.statusText = 'Pausing…'; this.emit(); return true; }
    if (j?.status === 'queued') { j.status = 'paused'; j.statusText = 'Paused'; this.changed(); return true; }
    return false;
  }
  resume(id) {
    const j = this.find(id);
    if (!j || !['paused', 'error'].includes(j.status) || (j.kind === 'download' && !isBooruSite(j.site))) return false;
    delete j._req;
    j.status = 'queued'; j.statusText = 'Queued';
    this.changed(); this.kick();
    return true;
  }
  cancel(id = null) {
    const j = id ? this.find(id) : this.jobs.find((x) => x.status === 'running');
    if (!j) return false;
    if (j.status === 'running') j._req = 'cancel';
    else if (j.status === 'queued' || j.status === 'paused') { j.status = 'canceled'; j.statusText = 'Canceled'; this.changed(); }
    return true;
  }
  remove(id) {
    const j = this.find(id);
    if (!j) return false;
    if (j.status === 'running') j._req = 'cancel';
    this.jobs = this.jobs.filter((x) => x !== j);
    this.creds.delete(id);
    this.changed();
    return true;
  }
  clearFinished() {
    const n = this.jobs.length;
    this.jobs = this.jobs.filter((j) => {
      const done = ['done', 'canceled', 'error'].includes(j.status);
      if (done) this.creds.delete(j.id);
      return !done;
    });
    if (this.jobs.length !== n) this.changed();
    return n - this.jobs.length;
  }
  recheck(id) {
    const old = this.find(id);
    if (old?.kind !== 'download') return null;
    return this.addDownload({ ...old, syncMode: 'new_only', credentials: this.creds.get(old.id) || null });
  }

  async kick() {
    if (this.running || this.closed) return;
    this.running = true;
    try {
      let job;
      while (!this.closed && (job = this.jobs.find((j) => j.status === 'queued'))) {
        const cred = this.creds.get(job.id) || null;
        if (job.kind === 'download') await runDownloadJob(job, this.io, cred);
        else if (job.kind === 'tag') await runTagJob(job, this.io, cred);
        else failJob(job, new Error('Unknown job'));
        if (this.closed) return;
        await this.save();
        this.emit(['done', 'error'].includes(job.status) ? { type: 'job_done', job: publicJob(job) } : null);
      }
    } finally { this.running = false; }
  }
}
