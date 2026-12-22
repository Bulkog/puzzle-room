// Downloads from the internet for the gallery and the jukebox: only public http(s) addresses
// (checked again after every redirect), a time limit, and a hard size limit while streaming.

import net from 'node:net';
import dns from 'node:dns/promises';

const UA = 'PuzzleRoom (desktop jigsaw app; github.com/Bulkog/puzzle-room)';

export function isPrivateIp(ip) {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128)
      || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return s === '::' || s === '::1' || /^(fc|fd|fe[89ab]|ff|::ffff:)/.test(s);
  }
  return false;
}

export function isPublicHttpUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h || h === 'localhost' || /\.(localhost|local|internal|lan|home|arpa)$/.test(h)) return false;
  if (net.isIP(h)) return !isPrivateIp(h);
  return h.includes('.');
}

async function assertPublic(url) {
  if (!isPublicHttpUrl(url)) throw new Error('This address cannot be used');
  const h = new URL(url).hostname;
  if (net.isIP(h.replace(/^\[|\]$/g, ''))) return;
  let list = [];
  try { list = await dns.lookup(h, { all: true }); } catch { return; } // no DNS here (a proxy) - fetch will say so itself
  if (list.some((x) => isPrivateIp(x.address))) throw new Error('This address cannot be used');
}

/** fetch() with redirects followed by hand, so that each hop is checked. */
async function openPublic(url, { headers, auth = '', signal }) {
  let cur = String(url);
  for (let hop = 0; hop < 6; hop++) {
    await assertPublic(cur);
    const hopHeaders = (hop === 0 && auth) ? { ...headers, Authorization: auth } : headers;
    const res = await fetch(cur, { headers: hopHeaders, signal, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      res.body?.cancel().catch(() => {});
      cur = new URL(res.headers.get('location'), cur).href;
      continue;
    }
    if (!res.ok) { res.body?.cancel().catch(() => {}); throw new Error(`The site answered with an error (${res.status})`); }
    return res;
  }
  throw new Error('Too many redirects');
}

/** Whole answer as a Buffer. Stops reading as soon as the limit is passed. */
export async function fetchBytes(url, { maxBytes = 50e6, timeoutMs = 60000, referer = '', auth = '', accept = null } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('The site took too long to answer')), timeoutMs);
  try {
    const res = await openPublic(url, { signal: ctrl.signal, auth, headers: { 'User-Agent': UA, ...(referer ? { Referer: referer } : {}) } });
    accept?.(res);
    if (Number(res.headers.get('content-length')) > maxBytes) { ctrl.abort(); throw new Error('The file is too large'); }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > maxBytes) { ctrl.abort(); throw new Error('The file is too large'); }
      chunks.push(chunk);
    }
    if (!size) throw new Error('The file is empty');
    return Buffer.concat(chunks, size);
  } finally {
    clearTimeout(timer);
  }
}

/** Parsed JSON or null (no answer, not JSON, an error). */
export async function fetchJson(url, { timeoutMs = 12000, auth = '' } = {}) {
  try {
    const buf = await fetchBytes(url, { timeoutMs, maxBytes: 8e6, auth });
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return null;
  }
}
