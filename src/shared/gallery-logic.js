// Pure local image gallery logic: binary metadata/animation/dimensions parser,
// filename/sidecar/Booru tag extraction, meta:* auto-tags, filtering, and sorting.
// Zero Node/DOM/Electron dependencies so it runs everywhere and is unit-testable.

import {
  CONTENT_RATING_MAP, sanitizeTag, sanitizeTags,
  contentVisibility, parseSearchQuery,
} from './library-logic.js';

export const GALLERY_MAX_TAGS = 60;
export const INBOX_PACK_ID = 'pk_inbox';

const PACK_ID_RE = /^[a-z0-9_-]{3,48}$/i;
const PACK_COLORS = ['#e9a84c', '#52c480', '#4da6ff', '#b47cff', '#f472b6', '#fb923c', '#38bdf8', '#a3e635'];

const NSFW_HINTS = new Set([
  'nsfw', 'explicit', 'questionable', 'nude', 'nudity', 'ecchi', 'hentai', 'lewd',
  'uncensored', 'sex', 'nipples', 'pussy', 'penis', 'erotic', 'r18', '18+',
]);
const NSFL_HINTS = new Set(['nsfl', 'gore', 'guro', 'blood_extreme', 'snuff']);

const SITE_PREFIX_RE = /^(?:gelbooru|rule34|danbooru|safebooru|yande\.?re|konachan(?:\.com)?|e621|sankaku|chan\.sankakucomplex|zerochan|pixiv|sample)[_\s-]+/i;
const MD5_RE = /^[0-9a-f]{32}$/i;

function u16be(b, o) { return (b[o] << 8) | b[o + 1]; }
function u16le(b, o) { return b[o] | (b[o + 1] << 8); }
function u32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function u32le(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

function ascii(b, start, len) {
  let s = '';
  const end = Math.min(b.length, start + len);
  for (let i = start; i < end; i++) s += String.fromCharCode(b[i]);
  return s;
}

function decodeUtf8(b, start, end) {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(start, end));
  } catch {
    return ascii(b, start, end - start);
  }
}

export function isVideoMime(mime) {
  return typeof mime === 'string' && mime.toLowerCase().startsWith('video/');
}

export function detectMime(bytes, filename = '') {
  if (bytes && bytes.length >= 12) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
    if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
    // Video magic bytes: MP4/MOV ISO BMFF (ftyp), WebM/Matroska (EBML), Ogg
    if (ascii(bytes, 4, 4) === 'ftyp') {
      const brand = ascii(bytes, 8, 4);
      if (brand === 'qt  ') return 'video/quicktime';
      if (brand === 'avif' || brand === 'avis') return 'image/avif';
      return 'video/mp4';
    }
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'video/webm';
    if (ascii(bytes, 0, 4) === 'OggS') return 'video/ogg';
  }
  const ext = String(filename || '').split('.').pop().toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'bmp') return 'image/bmp';
  if (ext === 'avif') return 'image/avif';
  if (ext === 'mp4' || ext === 'm4v') return 'video/mp4';
  if (ext === 'webm') return 'video/webm';
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'ogv') return 'video/ogg';
  return 'image/jpeg';
}

export function extForMime(mime) {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  if (mime === 'image/bmp') return 'bmp';
  if (mime === 'image/avif') return 'avif';
  if (mime === 'video/mp4') return 'mp4';
  if (mime === 'video/webm') return 'webm';
  if (mime === 'video/quicktime') return 'mov';
  if (mime === 'video/ogg') return 'ogv';
  return 'jpg';
}

function parsePng(b) {
  let width = 0, height = 0, animated = false;
  const textFields = [];
  let pos = 8;
  while (pos + 12 <= b.length) {
    const len = u32be(b, pos);
    const type = ascii(b, pos + 4, 4);
    const dataStart = pos + 8;
    const dataEnd = Math.min(b.length, dataStart + len);
    if (type === 'IHDR' && len >= 8) {
      width = u32be(b, dataStart);
      height = u32be(b, dataStart + 4);
    } else if (type === 'acTL') {
      const frames = len >= 4 ? u32be(b, dataStart) : 2;
      if (frames > 1) animated = true;
    } else if (type === 'tEXt' && len > 0 && len < 65536) {
      const nul = b.indexOf(0, dataStart);
      if (nul > dataStart && nul < dataEnd) {
        const key = ascii(b, dataStart, nul - dataStart).toLowerCase();
        const val = decodeUtf8(b, nul + 1, dataEnd);
        textFields.push([key, val]);
      }
    } else if (type === 'iTXt' && len > 0 && len < 65536) {
      const nul = b.indexOf(0, dataStart);
      if (nul > dataStart && nul + 3 < dataEnd) {
        const key = ascii(b, dataStart, nul - dataStart).toLowerCase();
        const compFlag = b[nul + 1];
        if (compFlag === 0) {
          let p = nul + 3;
          const nul2 = b.indexOf(0, p);
          if (nul2 >= p && nul2 < dataEnd) {
            const nul3 = b.indexOf(0, nul2 + 1);
            if (nul3 >= nul2 + 1 && nul3 < dataEnd) {
              textFields.push([key, decodeUtf8(b, nul3 + 1, dataEnd)]);
            }
          }
        }
      }
    } else if (type === 'IEND') {
      break;
    }
    pos = dataStart + len + 4;
  }
  return { width, height, animated, textFields };
}

function parseJpeg(b) {
  let width = 0, height = 0;
  const textFields = [];
  let pos = 2;
  while (pos + 4 <= b.length) {
    if (b[pos] !== 0xff) { pos++; continue; }
    while (pos < b.length && b[pos] === 0xff) pos++;
    if (pos >= b.length) break;
    const marker = b[pos++];
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker >= 0xd0 && marker <= 0xd8) continue;
    if (pos + 2 > b.length) break;
    const segLen = u16be(b, pos);
    if (segLen < 2 || pos + segLen > b.length) break;
    const dataStart = pos + 2;
    const dataEnd = pos + segLen;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb)) {
      if (segLen >= 7 && !width) {
        height = u16be(b, dataStart + 1);
        width = u16be(b, dataStart + 3);
      }
    } else if (marker === 0xfe && segLen < 32768) {
      textFields.push(['comment', decodeUtf8(b, dataStart, dataEnd)]);
    } else if (marker === 0xe1 && segLen < 65536) {
      const hdr = ascii(b, dataStart, 29);
      if (hdr.startsWith('http://ns.adobe.com/xap/1.0/')) {
        textFields.push(['xmp', decodeUtf8(b, dataStart + 29, dataEnd)]);
      }
    }
    pos = dataEnd;
  }
  return { width, height, animated: false, textFields };
}

function parseGif(b) {
  if (b.length < 13) return { width: 0, height: 0, animated: false, textFields: [] };
  const width = u16le(b, 6);
  const height = u16le(b, 8);
  const packed = b[10];
  let pos = 13;
  if (packed & 0x80) pos += 3 * (1 << ((packed & 0x07) + 1));
  let frames = 0;
  while (pos < b.length && frames < 2) {
    const intro = b[pos++];
    if (intro === 0x3b) break;
    if (intro === 0x2c) {
      frames++;
      if (pos + 9 > b.length) break;
      const lp = b[pos + 8];
      pos += 9;
      if (lp & 0x80) pos += 3 * (1 << ((lp & 0x07) + 1));
      pos++; // LZW minimum code size
      while (pos < b.length) {
        const sz = b[pos++];
        if (!sz) break;
        pos += sz;
      }
    } else if (intro === 0x21) {
      pos++; // label
      while (pos < b.length) {
        const sz = b[pos++];
        if (!sz) break;
        pos += sz;
      }
    } else {
      break;
    }
  }
  return { width, height, animated: frames > 1, textFields: [] };
}

function parseWebp(b) {
  let width = 0, height = 0, animated = false;
  let pos = 12;
  while (pos + 8 <= b.length) {
    const tag = ascii(b, pos, 4);
    const len = u32le(b, pos + 4);
    const ds = pos + 8;
    if (tag === 'VP8X' && len >= 10 && ds + 10 <= b.length) {
      if (b[ds] & 0x02) animated = true;
      width = 1 + (b[ds + 4] | (b[ds + 5] << 8) | (b[ds + 6] << 16));
      height = 1 + (b[ds + 7] | (b[ds + 8] << 8) | (b[ds + 9] << 16));
    } else if (tag === 'ANIM') {
      animated = true;
    } else if (tag === 'VP8 ' && !width && ds + 10 <= b.length) {
      width = u16le(b, ds + 6) & 0x3fff;
      height = u16le(b, ds + 8) & 0x3fff;
    } else if (tag === 'VP8L' && !width && ds + 5 <= b.length && b[ds] === 0x2f) {
      const bits = u32le(b, ds + 1);
      width = (bits & 0x3fff) + 1;
      height = ((bits >> 14) & 0x3fff) + 1;
    }
    pos = ds + len + (len & 1);
  }
  return { width, height, animated, textFields: [] };
}

function extractTagsFromTextFields(textFields) {
  const tags = [];
  let source = '';
  for (const [key, raw] of textFields) {
    if (!raw || typeof raw !== 'string') continue;
    if (key === 'source' && !source) { source = raw.trim().slice(0, 200); continue; }
    if (key === 'xmp') {
      const matches = raw.match(/<rdf:li[^>]*>([^<]+)<\/rdf:li>/gi) || [];
      for (const m of matches) {
        const inner = m.replace(/<[^>]+>/g, '').trim();
        if (inner && inner.length <= 45) tags.push(inner);
      }
      continue;
    }
    if (key === 'tags' || key === 'keywords' || key === 'subject') {
      tags.push(...raw.split(/[\s,;\n]+/));
    } else if (key === 'comment' || key === 'description') {
      // Only extract if it looks like a tag list or booru comment (not arbitrary long prose)
      const trimmed = raw.trim();
      if (/^tags\s*[:=]/i.test(trimmed)) {
        tags.push(...trimmed.replace(/^tags\s*[:=]\s*/i, '').split(/[\s,;\n]+/));
      } else if (trimmed.length <= 800 && /^[a-z0-9_():\s,;-]+$/i.test(trimmed) && (trimmed.includes('_') || trimmed.includes(','))) {
        tags.push(...trimmed.split(/[\s,;\n]+/));
      }
    }
  }
  return { tags, source };
}

export function extractTagsFromFilename(filename = '') {
  const base = String(filename || '').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim();
  if (!base) return { tags: [], md5FromName: null, booruHint: null };
  if (MD5_RE.test(base)) return { tags: [], md5FromName: base.toLowerCase(), booruHint: null };

  // Strip leading "__" or booru site prefix + post ID (e.g. "Konachan.com - 12345 tag1 tag2" or "yande.re 12345 tag1 tag2")
  const siteMatch = base.match(SITE_PREFIX_RE);
  if (siteMatch) {
    const booruHint = siteMatch[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    const rest = base.slice(siteMatch[0].length).replace(/^[-\s_]*\d+[_\s-]*/, '').trim();
    if (MD5_RE.test(rest)) return { tags: [], md5FromName: rest.toLowerCase(), booruHint };
    if (rest) {
      const tokens = rest.split(/\s+/).filter((w) => w.length >= 2 && !/^\d+$/.test(w));
      if (tokens.length >= 2) return { tags: tokens, md5FromName: null, booruHint };
    }
    return { tags: [], md5FromName: null, booruHint };
  }
  // Also recognize "<md5>_something" or "sample_<md5>"
  const md5Match = base.match(/(?:^|[_-])([0-9a-f]{32})(?:$|[_-])/i);
  return { tags: [], md5FromName: md5Match ? md5Match[1].toLowerCase() : null, booruHint: null };
}

export function parseSidecarText(content, ext = 'txt') {
  if (!content || typeof content !== 'string') return { tags: [], rating: null, source: '' };
  const e = String(ext || '').toLowerCase();
  if (e === 'json') {
    try {
      const obj = JSON.parse(content);
      const rawTags = [];
      for (const k of ['tags', 'tag_string', 'tag_string_general', 'tag_string_character', 'tag_string_artist', 'tag_string_copyright', 'tag_string_meta']) {
        const v = obj?.[k];
        if (Array.isArray(v)) rawTags.push(...v);
        else if (typeof v === 'string') rawTags.push(...v.split(/[\s,]+/));
      }
      const r = normalizeBooruRating(obj?.rating);
      const source = typeof obj?.source === 'string' ? obj.source.trim().slice(0, 200) : '';
      return { tags: rawTags, rating: r, source };
    } catch {
      return { tags: [], rating: null, source: '' };
    }
  }
  // Plain text sidecar (Hydrus / gallery-dl / Danbooru .txt): one tag per line or comma/space-separated
  const lines = content.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
  const rawTags = [];
  for (const line of lines) {
    if (line.includes(',')) rawTags.push(...line.split(','));
    else if (lines.length === 1) rawTags.push(...line.split(/\s+/));
    else rawTags.push(line);
  }
  return { tags: rawTags, rating: null, source: '' };
}

export function normalizeBooruRating(r) {
  if (!r) return null;
  const s = String(r).trim().toLowerCase();
  if (s === 'g' || s === 's' || s === 'safe' || s === 'general' || s === 'sfw') return 'sfw';
  if (s === 'q' || s === 'e' || s === 'questionable' || s === 'explicit' || s === 'nsfw' || s === 'sensitive') return 'nsfw';
  if (s === 'nsfl') return 'nsfl';
  return null;
}

export function inferRatingFromTags(tags = []) {
  for (const t of tags) {
    if (NSFL_HINTS.has(t) || t === 'rating:nsfl') return 'nsfl';
  }
  for (const t of tags) {
    if (NSFW_HINTS.has(t) || t === 'rating:explicit' || t === 'rating:questionable' || t === 'rating:nsfw') return 'nsfw';
  }
  return 'sfw';
}

export function buildAutoMetaTags({ width = 0, height = 0, mime = '', animated = false }) {
  const out = [];
  const video = isVideoMime(mime);
  if (video) out.push('meta:video', 'meta:animated');
  else if (animated) out.push('meta:animated');
  const maxDim = Math.max(width, height);
  if (maxDim >= 3200) out.push('meta:absurdres', 'meta:highres');
  else if (maxDim >= 2000) out.push('meta:highres');
  else if (maxDim > 0 && maxDim < 800) out.push('meta:lowres');
  if (width > 0 && height > 0) {
    const ratio = width / height;
    if (ratio >= 1.55) out.push('meta:wide');
    else if (ratio <= 0.68) out.push('meta:tall');
    else if (ratio >= 0.9 && ratio <= 1.1) out.push('meta:square');
  }
  const fmt = extForMime(mime);
  if (fmt) out.push('meta:' + fmt);
  return out;
}

export function sanitizeGalleryTags(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\s,;]+/)
      : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const t = sanitizeTag(item);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= GALLERY_MAX_TAGS) break;
  }
  return out;
}

/**
 * Parse binary image headers, embedded tag metadata, filename patterns, and auto meta:* tags.
 */
export function parseImageMeta(bytes, filename = '', hintMime = '') {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  const mime = hintMime || detectMime(b, filename);
  const isVideo = isVideoMime(mime);
  let info = { width: 0, height: 0, animated: isVideo, textFields: [] };
  if (mime === 'image/png') info = parsePng(b);
  else if (mime === 'image/jpeg') info = parseJpeg(b);
  else if (mime === 'image/gif') info = parseGif(b);
  else if (mime === 'image/webp') info = parseWebp(b);

  const fromText = extractTagsFromTextFields(info.textFields);
  const fromName = extractTagsFromFilename(filename);
  const autoMeta = buildAutoMetaTags({ width: info.width, height: info.height, mime, animated: info.animated || isVideo });
  const tags = sanitizeGalleryTags([...autoMeta, ...fromText.tags, ...fromName.tags]);
  const rating = inferRatingFromTags(tags);

  return {
    mime,
    isVideo,
    width: info.width,
    height: info.height,
    animated: !!(info.animated || isVideo),
    tags,
    rating,
    source: fromText.source,
    md5FromName: fromName.md5FromName,
    booruHint: fromName.booruHint,
  };
}

export const BOORU_SITES = [
  { id: 'e621', name: 'e621', desc: 'Images & videos (WebM/MP4)' },
  { id: 'e926', name: 'e926 (SFW)', desc: 'SFW mirror of e621' },
  { id: 'danbooru', name: 'Danbooru', desc: 'Anime & illustration booru' },
  { id: 'gelbooru', name: 'Gelbooru', desc: 'Large general booru (optional API key)' },
  { id: 'safebooru', name: 'Safebooru', desc: 'SFW anime & art booru' },
  { id: 'yandere', name: 'Yande.re', desc: 'High-resolution artwork' },
  { id: 'konachan', name: 'Konachan', desc: 'Wallpapers & illustrations' },
  { id: 'rule34', name: 'Rule34', desc: 'NSFW booru (images & videos)' },
];

export function isItemUntagged(item) {
  return !(item?.tags || []).some((tg) => tg && !tg.startsWith('meta:'));
}

/**
 * Normalize a single post object from e621 / e926 / Danbooru / Gelbooru / Safebooru / Yande.re / Konachan / Rule34.
 */
export function parseBooruPost(site, post) {
  if (!post || typeof post !== 'object') return null;
  const rawTags = [];
  const pushTag = (tk, isMeta = false) => {
    if (!tk || typeof tk !== 'string') return;
    if (isMeta && (tk === 'animated' || tk === 'highres' || tk === 'absurdres' || tk === 'lowres')) {
      rawTags.push('meta:' + tk);
    } else if (tk === 'animated' || tk === 'animated_gif' || tk === 'animated_png' || tk === 'webm' || tk === 'mp4') {
      rawTags.push('meta:animated');
    } else {
      rawTags.push(tk);
    }
  };

  // e621 / e926 nested tags object: { general: [], species: [], character: [], copyright: [], artist: [], meta: [], lore: [] }
  if (post.tags && typeof post.tags === 'object' && !Array.isArray(post.tags)) {
    for (const [cat, list] of Object.entries(post.tags)) {
      if (cat === 'invalid' || !Array.isArray(list)) continue;
      const isMeta = cat === 'meta';
      for (const tk of list) pushTag(tk, isMeta);
    }
  } else if (Array.isArray(post.tags)) {
    for (const tk of post.tags) pushTag(tk, false);
  }

  // Danbooru / Gelbooru / Safebooru / Yande.re / Konachan / Rule34 string tag fields
  if (typeof post.tag_string_meta === 'string') {
    for (const tk of post.tag_string_meta.split(/\s+/).filter(Boolean)) pushTag(tk, true);
  }
  for (const field of ['tag_string_artist', 'tag_string_character', 'tag_string_copyright', 'tag_string_general', 'tags']) {
    if (typeof post[field] === 'string') {
      for (const tk of post[field].split(/\s+/).filter(Boolean)) pushTag(tk, false);
    }
  }

  const tags = sanitizeGalleryTags(rawTags);
  const rating = normalizeBooruRating(post.rating) || inferRatingFromTags(tags);
  const source = typeof post.source === 'string'
    ? post.source.trim().slice(0, 200)
    : (Array.isArray(post.sources) && typeof post.sources[0] === 'string' ? post.sources[0].trim().slice(0, 200) : '');

  let imageUrl = '';
  const candidates = [
    post.files?.original?.url,
    post.files?.video?.original?.url,
    post.files?.video?.variants?.mp4?.url,
    post.files?.sample?.jpg,
    post.file?.url,
    post.file_url,
    post.large_file_url,
    post.sample?.url,
    post.sample_url,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && /^https?:\/\//i.test(c)) { imageUrl = c; break; }
  }
  const md5 = (
    typeof post.files?.meta?.md5 === 'string' ? post.files.meta.md5
      : typeof post.file?.md5 === 'string' ? post.file.md5
        : typeof post.md5 === 'string' ? post.md5
          : ''
  ).toLowerCase();
  const ext = String(
    post.files?.meta?.ext || post.file?.ext || post.file_ext
    || (imageUrl.match(/\.([a-z0-9]{2,5})(?:$|\?)/i)?.[1] || ''),
  ).toLowerCase();
  const isVideo = ['mp4', 'm4v', 'webm', 'mov', 'ogv'].includes(ext);
  return {
    id: post.id ? String(post.id) : '',
    site,
    tags,
    rating,
    source,
    imageUrl,
    md5: /^[0-9a-f]{32}$/.test(md5) ? md5 : '',
    ext,
    isVideo,
  };
}

/**
 * Normalize an array/list JSON response from any supported Booru.
 */
export function parseBooruPosts(site, data) {
  let list = [];
  if (Array.isArray(data)) list = data;
  else if (Array.isArray(data?.posts)) list = data.posts;
  else if (Array.isArray(data?.post)) list = data.post;
  else if (data?.post && typeof data.post === 'object') list = [data.post];
  else if (data && typeof data === 'object' && (data.id || data.tag_string || data.tags || data.file)) list = [data];
  const out = [];
  for (const p of list) {
    const parsed = parseBooruPost(site, p);
    if (parsed) out.push(parsed);
  }
  return out;
}

/**
 * Normalize a JSON response from e621 / Danbooru / Gelbooru / Safebooru / Yande.re / Konachan / Rule34 MD5 lookups.
 */
export function parseBooruResponse(site, data) {
  const posts = parseBooruPosts(site, data);
  return posts[0] || null;
}

/**
 * Parse a Booru post URL or direct image/video URL to extract site, postId, and/or MD5 hash.
 */
export function parseBooruUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(s)) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  const md5Match = path.match(/(?:^|[\/_-])([0-9a-f]{32})(?:\.[a-z0-9]{2,5}|$)/i)
    || u.search.match(/(?:md5[=:]|%3A)([0-9a-f]{32})/i);
  const md5 = md5Match ? md5Match[1].toLowerCase() : null;

  let site = null, postId = null;
  if (host.includes('e621.net')) {
    site = 'e621';
    const m = path.match(/\/posts\/(\d+)/);
    if (m) postId = m[1];
  } else if (host.includes('e926.net')) {
    site = 'e926';
    const m = path.match(/\/posts\/(\d+)/);
    if (m) postId = m[1];
  } else if (host.includes('gelbooru.com')) {
    site = 'gelbooru';
    const id = u.searchParams.get('id');
    if (id && /^\d+$/.test(id)) postId = id;
  } else if (host.includes('danbooru.donmai.us')) {
    site = 'danbooru';
    const m = path.match(/\/posts\/(\d+)/);
    if (m) postId = m[1];
  } else if (host.includes('safebooru.org')) {
    site = 'safebooru';
    const id = u.searchParams.get('id');
    if (id && /^\d+$/.test(id)) postId = id;
  } else if (host.includes('yande.re')) {
    site = 'yandere';
    const m = path.match(/\/post\/show\/(\d+)/);
    if (m) postId = m[1];
  } else if (host.includes('konachan.com') || host.includes('konachan.net')) {
    site = 'konachan';
    const m = path.match(/\/post\/show\/(\d+)/);
    if (m) postId = m[1];
  } else if (host.includes('rule34.xxx')) {
    site = 'rule34';
    const id = u.searchParams.get('id');
    if (id && /^\d+$/.test(id)) postId = id;
  }
  const isDirectImage = /\.(?:jpe?g|png|webp|gif|bmp|avif|mp4|webm|mov|m4v|ogv)(?:$|\?)/i.test(path);
  const searchTags = u.searchParams.get('tags') || '';
  return { url: u.href, host, site, postId, md5, isDirectImage, searchTags };
}

/**
 * Fallback HTML tag/image parser for Gelbooru / Safebooru post pages when JSON API is gated.
 */
export function parseBooruHtml(site, html) {
  if (typeof html !== 'string' || !html) return null;
  const rawTags = [];
  // Gelbooru / Safebooru: <li class="tag-type-..."> ... <a ...>tag name</a>
  const liRe = /<li[^>]+class=["'][^"']*tag-type-[a-z]+[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
  let m;
  while ((m = liRe.exec(html))) {
    const inner = m[1];
    // Tag link is usually the link with tags=... in href
    const aRe = /<a[^>]+href=["'][^"']*tags=([^"'&]+)[^"']*["'][^>]*>([^<]+)<\/a>/gi;
    let am;
    while ((am = aRe.exec(inner))) {
      let tk = '';
      try { tk = decodeURIComponent(am[1].replace(/\+/g, ' ')); } catch { tk = am[2]; }
      tk = tk.trim();
      if (tk && tk !== '?' && tk !== '+' && tk !== '-') {
        if (tk === 'animated' || tk === 'animated_gif' || tk === 'animated_png') rawTags.push('meta:animated');
        else rawTags.push(tk);
      }
    }
  }
  // Also check data-tags="..." attribute on #image or section
  if (!rawTags.length) {
    const dt = html.match(/data-tags=["']([^"']+)["']/i);
    if (dt) rawTags.push(...dt[1].split(/\s+/));
  }
  // Rating
  let rating = null;
  const ratMatch = html.match(/Rating:\s*([A-Za-z]+)/i) || html.match(/data-rating=["']([^"']+)["']/i);
  if (ratMatch) rating = normalizeBooruRating(ratMatch[1]);
  // Original image or video URL
  let imageUrl = '';
  const origMatch = html.match(/<a[^>]+href=["'](https?:\/\/[^"']+\.(?:jpe?g|png|webp|gif|mp4|webm))["'][^>]*>\s*Original image\s*<\/a>/i)
    || html.match(/<source[^>]+src=["'](https?:\/\/[^"']+\.(?:mp4|webm))["']/i)
    || html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["'](https?:\/\/[^"']+)["']/i)
    || html.match(/<img[^>]+id=["']image["'][^>]+src=["'](https?:\/\/[^"']+)["']/i);
  if (origMatch) imageUrl = origMatch[1].replace(/&amp;/g, '&');

  const tags = sanitizeGalleryTags(rawTags);
  if (!tags.length && !imageUrl) return null;
  return { site, tags, rating: rating || inferRatingFromTags(tags), source: '', imageUrl };
}

// ---------- Gallery filtering, search & sorting ----------
export function defaultGalleryView() {
  return {
    packId: 'all',      // 'all' | 'none' | '<packId>'
    showUsed: false,    // hide already-puzzled images by default
    search: '',
    includeTags: [],
    excludeTags: [],
    tagMode: 'and',
    onlyRating: 'all',  // 'all' | 'sfw' | 'nsfw' | 'nsfl'
    nsfwMode: 'blur',
    nsflMode: 'blur',
    safeMode: false,
    sortBy: 'addedAt',  // 'addedAt' | 'name' | 'pixels' | 'usedCount'
    sortDir: 'desc',
    sidebarOpen: true,
  };
}

function wildcardRegex(pattern) {
  const esc = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${esc}$`, 'i');
}

function matchGalleryTerm(term, item, tags, hay, words) {
  if (term.startsWith('rating:')) {
    const target = term.slice(7);
    const r = item.rating || 'sfw';
    return r === target || (target === 'safe' && r === 'sfw');
  }
  if (term.includes('*')) {
    const re = wildcardRegex(term);
    if (tags.some((t) => re.test(t))) return true;
    return words.some((w) => re.test(w));
  }
  const clean = sanitizeTag(term);
  if (clean && tags.some((t) => t === clean || t.includes(clean))) return true;
  return hay.includes(term);
}

function matchGalleryExclude(term, item, tags, words) {
  if (term.startsWith('rating:')) {
    const target = term.slice(7);
    const r = item.rating || 'sfw';
    return r === target || (target === 'safe' && r === 'sfw');
  }
  if (term.includes('*')) {
    const re = wildcardRegex(term);
    return tags.some((t) => re.test(t)) || words.some((w) => re.test(w));
  }
  const clean = sanitizeTag(term);
  return clean ? tags.includes(clean) : false;
}

export function isGalleryItemUsed(item) {
  return Array.isArray(item?.usedRoomIds) && item.usedRoomIds.length > 0;
}

export function packSubtreeIds(packs = [], rootId) {
  const out = new Set();
  if (!rootId) return out;
  out.add(rootId);
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of packs || []) {
      if (p?.parentId && out.has(p.parentId) && !out.has(p.id)) {
        out.add(p.id);
        changed = true;
      }
    }
  }
  return out;
}

export function packDisplayPath(packs = [], packId) {
  const byId = new Map((packs || []).map((p) => [p.id, p]));
  const parts = [];
  const seen = new Set();
  let cur = byId.get(packId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    parts.unshift(cur.name);
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  return parts.join(' / ');
}

export function cleanBooruPackLabel(rawTags = '', site = '') {
  let s = String(rawTags || '').trim();
  if (/^https?:\/\//i.test(s)) {
    const pu = parseBooruUrl(s);
    if (pu?.searchTags) s = pu.searchTags.trim();
    if (!site && pu?.site) site = pu.site;
  }
  const tokens = s.split(/[\s,]+/).filter(Boolean);
  const keep = tokens.filter((tk) => !tk.startsWith('-') && !/^(?:rating|order|score|favcount|status|type|date|id):/i.test(tk));
  const label = (keep.length ? keep.join(' ') : tokens.join(' ')).trim();
  if (label) return label.slice(0, 40);
  return (site || 'Booru').slice(0, 40);
}

export function filterAndSortGallery(items = [], viewInput = {}, packs = []) {
  const view = { ...defaultGalleryView(), ...viewInput };
  const validPackIds = new Set((packs || []).map((p) => p.id));
  const packFilterSet = (view.packId && view.packId !== 'all' && view.packId !== 'none')
    ? packSubtreeIds(packs, view.packId)
    : null;
  const parsed = parseSearchQuery(view.search);
  const incTags = Array.isArray(view.includeTags) ? view.includeTags : [];
  const excTags = Array.isArray(view.excludeTags) ? view.excludeTags : [];

  const out = [];
  for (const it of items) {
    const vis = contentVisibility({ meta: { rating: it.rating || 'sfw' } }, view);
    if (vis === 'hide') continue;

    const rating = it.rating || 'sfw';
    if (view.onlyRating && view.onlyRating !== 'all' && rating !== view.onlyRating) continue;

    const used = isGalleryItemUsed(it);
    if (!view.showUsed && used) continue;

    const pid = it.packId && validPackIds.has(it.packId) ? it.packId : null;
    if (view.packId === 'none') {
      if (pid !== null) continue;
    } else if (packFilterSet) {
      if (!pid || !packFilterSet.has(pid)) continue;
    }

    const tags = it.tags || [];
    if (excTags.length && excTags.some((t) => tags.includes(t))) continue;
    if (incTags.length) {
      const ok = view.tagMode === 'or'
        ? incTags.some((t) => tags.includes(t))
        : incTags.every((t) => tags.includes(t));
      if (!ok) continue;
    }

    if (parsed.incTerms.length || parsed.orTerms.length || parsed.excTerms.length) {
      const hay = [it.name || '', tags.join(' ')].join(' ').toLowerCase();
      const words = hay.split(/\s+/).filter(Boolean);
      let ok = true;
      for (const t of parsed.excTerms) if (matchGalleryExclude(t, it, tags, words)) { ok = false; break; }
      if (!ok) continue;
      for (const t of parsed.incTerms) if (!matchGalleryTerm(t, it, tags, hay, words)) { ok = false; break; }
      if (!ok) continue;
      if (parsed.orTerms.length && !parsed.orTerms.some((t) => matchGalleryTerm(t, it, tags, hay, words))) continue;
    }

    out.push({ ...it, _vis: vis, _used: used, _packId: pid });
  }

  const dir = view.sortDir === 'asc' ? 1 : -1;
  const field = view.sortBy || 'addedAt';
  out.sort((a, b) => {
    let cmp = 0;
    if (field === 'name') {
      cmp = String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });
    } else if (field === 'pixels') {
      cmp = ((a.width || 0) * (a.height || 0)) - ((b.width || 0) * (b.height || 0));
    } else if (field === 'usedCount') {
      cmp = (a.usedRoomIds?.length || 0) - (b.usedRoomIds?.length || 0);
    } else {
      cmp = (Number(a.addedAt) || 0) - (Number(b.addedAt) || 0);
    }
    return cmp !== 0 ? cmp * dir : (b.addedAt || 0) - (a.addedAt || 0);
  });
  return out;
}

export function collectGalleryCounts(items = [], view = {}, packs = []) {
  const validPackIds = new Set((packs || []).map((p) => p.id));
  const byId = new Map((packs || []).map((p) => [p.id, p]));
  const pack = { all: 0, none: 0 };
  for (const p of packs || []) pack[p.id] = 0;
  let totalVisible = 0, usedCount = 0, unusedCount = 0, hiddenSensitive = 0, totalNsfw = 0, totalNsfl = 0;

  for (const it of items) {
    const rating = it.rating || 'sfw';
    if (rating === 'nsfw') totalNsfw++;
    if (rating === 'nsfl') totalNsfl++;
    if (contentVisibility({ meta: { rating } }, view) === 'hide') {
      hiddenSensitive++;
      continue;
    }
    totalVisible++;
    const used = isGalleryItemUsed(it);
    if (used) usedCount++;
    else unusedCount++;
    if (!view.showUsed && used) continue;
    pack.all++;
    const pid = it.packId && validPackIds.has(it.packId) ? it.packId : null;
    if (pid) {
      // Count in this pack and roll up into all ancestor packs (e.g. Inbox)
      const seen = new Set();
      let cur = pid;
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        pack[cur] = (pack[cur] || 0) + 1;
        cur = byId.get(cur)?.parentId || null;
      }
    } else {
      pack.none++;
    }
  }
  return { pack, totalVisible, usedCount, unusedCount, hiddenSensitive, totalNsfw, totalNsfl };
}

export function collectGalleryTagCounts(items = [], view = {}) {
  const map = new Map();
  for (const it of items) {
    if (contentVisibility({ meta: { rating: it.rating || 'sfw' } }, view) === 'hide') continue;
    if (!view.showUsed && isGalleryItemUsed(it)) continue;
    for (const tag of it.tags || []) {
      map.set(tag, (map.get(tag) || 0) + 1);
    }
  }
  return [...map.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag));
}

export function sanitizeGalleryPacks(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const f of raw) {
    if (!f || typeof f !== 'object') continue;
    const id = typeof f.id === 'string' && PACK_ID_RE.test(f.id) ? f.id : null;
    const name = String(f.name || '').trim().slice(0, 40);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const color = typeof f.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(f.color)
      ? f.color
      : PACK_COLORS[out.length % PACK_COLORS.length];
    const icon = typeof f.icon === 'string' && /^[a-z0-9_-]{1,24}$/i.test(f.icon) ? f.icon : 'folder';
    const parentId = typeof f.parentId === 'string' && PACK_ID_RE.test(f.parentId) ? f.parentId : null;
    const system = !!f.system || id === INBOX_PACK_ID;
    out.push({ id, name, color, icon, parentId, ...(system ? { system: true } : {}) });
    if (out.length >= 200) break;
  }
  // Break invalid parent links and cycles
  const byId = new Map(out.map((p) => [p.id, p]));
  for (const p of out) {
    if (!p.parentId || p.parentId === p.id || !byId.has(p.parentId)) {
      p.parentId = null;
      continue;
    }
    const chain = new Set([p.id]);
    let cur = byId.get(p.parentId);
    while (cur) {
      if (chain.has(cur.id)) { p.parentId = null; break; }
      chain.add(cur.id);
      cur = cur.parentId ? byId.get(cur.parentId) : null;
    }
  }
  return out;
}
