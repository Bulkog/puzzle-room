// Live UI localization. Source strings in code are native English.
// In default English ('en'), translation is a zero-cost no-op with no MutationObserver.
// Switching to Ukrainian ('uk') or Russian ('ru') translates DOM nodes and attributes live.

import { DICT } from './i18n-dict.js';

export const LANGS = [
  ['en', 'English'],
  ['uk', 'Українська'],
  ['ru', 'Русский'],
];

const LATIN = /[A-Za-z]/;
const ATTRS = ['data-tip', 'placeholder', 'title', 'aria-label'];
let lang = 'en';
let exact = null;     // Map: en -> target
let patterns = [];    // [{ re, out, n }] for strings with {}
let prefixes = [];    // keys with trailing separators
let suffixes = [];    // keys with leading separators
let cache = new Map();

function build() {
  cache = new Map();
  exact = null; patterns = []; prefixes = []; suffixes = [];
  if (lang === 'en') return;
  const col = lang === 'uk' ? 1 : 2;
  exact = new Map();
  for (const row of DICT) {
    const en = row[0], tr = row[col];
    if (tr == null) continue;
    if (en.includes('{}')) {
      const parts = en.split('{}').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      patterns.push({ re: new RegExp('^' + parts.join('(.+?)') + '$', 's'), out: tr, n: en.length });
    } else {
      exact.set(en, tr);
      if (/[\s:«"(·,-]$/.test(en) && en.trim().length > 1) prefixes.push([en, tr]);
      if (/^[\s·(-]/.test(en) && en.trim().length > 0) suffixes.push([en, tr]);
    }
  }
  patterns.sort((a, b) => b.n - a.n);
  prefixes.sort((a, b) => b[0].length - a[0].length);
  suffixes.sort((a, b) => b[0].length - a[0].length);
}

function trCore(s, depth = 0) {
  if (!s || !LATIN.test(s) || depth > 4) return s;
  const hit = exact.get(s);
  if (hit !== undefined) return hit;
  // Preserve leading/trailing whitespace
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  if (m[1] || m[3]) {
    const inner = exact.get(m[2]);
    if (inner !== undefined) return m[1] + inner + m[3];
  }
  for (const p of patterns) {
    const r = p.re.exec(s);
    if (r) {
      let i = 1;
      return p.out.replace(/\{\}/g, () => trCore(r[i++] ?? '', depth + 1));
    }
  }
  // Trailing number: "Mini-table 2"
  const num = /^(.*?)(\s+\d+)$/.exec(s);
  if (num && exact.has(num[1])) return exact.get(num[1]) + num[2];
  // Leading bullet/dash: " · with rotation", "- hint"
  const dot = /^(\s*[·-]\s*)(\S[\s\S]*)$/.exec(s);
  if (dot) { const r = trCore(dot[2], depth + 1); if (r !== dot[2]) return dot[1] + r; }
  // Leading number: "15 joins", "3.2 joins/min"
  const lead = /^([\d.,:×%\s]*\d[\d.,:×%]*)(\s+)(\S[\s\S]*)$/.exec(s);
  if (lead && LATIN.test(lead[3])) { const r = trCore(lead[3], depth + 1); if (r !== lead[3]) return lead[1] + lead[2] + r; }
  // Trailing non-Latin parenthetical: "top-left (315°)"
  const par = /^([\s\S]*?\S)(\s*\([^A-Za-z()]*\))$/.exec(s);
  if (par) { const r = trCore(par[1], depth + 1); if (r !== par[1]) return r + par[2]; }
  // Key combos: "Shift + Space"
  if (s.includes(' + ')) return s.split(' + ').map((x) => trCore(x, depth + 1)).join(' + ');
  // Parts separated by " · "
  if (s.includes(' · ')) {
    const parts = s.split(' · ');
    if (parts.length > 1) return parts.map((x) => trCore(x, depth + 1)).join(' · ');
  }
  for (const [k, v] of prefixes) if (s.startsWith(k) && s.length > k.length) return v + trCore(s.slice(k.length), depth + 1);
  for (const [k, v] of suffixes) if (s.endsWith(k) && s.length > k.length) return trCore(s.slice(0, -k.length), depth + 1) + v;
  if (s.includes(', ')) {
    const parts = s.split(', ');
    if (parts.length > 1) return parts.map((x) => trCore(x, depth + 1)).join(', ');
  }
  return s;
}

export function t(s) {
  if (!exact || typeof s !== 'string') return s;
  let r = cache.get(s);
  if (r === undefined) {
    r = trCore(s);
    if (cache.size > 5000) cache.clear();
    cache.set(s, r);
  }
  return r;
}

export function getLang() { return lang; }

// ---------- DOM live translator (active only when lang !== 'en') ----------
const skip = (node) => {
  const p = node.nodeType === 1 ? node : node.parentElement;
  return !p || !!p.closest('[data-notr], script, style, textarea');
};

function doText(n, force = false) {
  if (!force && n.__out === n.data) return;
  if (n.__out !== n.data) n.__src = n.data;
  const out = exact ? t(n.__src) : (n.__src ?? n.data);
  n.__out = out;
  if (n.data !== out) n.data = out;
}

function doAttrs(e) {
  if (!e.getAttribute) return;
  e.__asrc ||= {};
  e.__aout ||= {};
  for (const a of ATTRS) {
    const v = e.getAttribute(a);
    if (v == null) continue;
    if (e.__aout[a] !== v) e.__asrc[a] = v;
    const out = exact ? t(e.__asrc[a]) : (e.__asrc[a] ?? v);
    e.__aout[a] = out;
    if (v !== out) e.setAttribute(a, out);
  }
}

function walk(root, force = false) {
  if (!root) return;
  if (root.nodeType === 3) { if (!skip(root)) doText(root, force); return; }
  if (root.nodeType !== 1 || skip(root)) return;
  doAttrs(root);
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n.nodeType === 1 && n.closest('[data-notr], script, style, textarea') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let n;
  while ((n = tw.nextNode())) {
    if (n.nodeType === 3) doText(n, force);
    else doAttrs(n);
  }
}

let observer = null;
let started = false;

function ensureObserver() {
  if (!started || typeof document === 'undefined') return;
  if (lang === 'en') {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    return;
  }
  if (observer) return;
  observer = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'childList') for (const n of m.addedNodes) walk(n);
      else if (m.type === 'characterData') { if (!skip(m.target)) doText(m.target); }
      else if (m.type === 'attributes') { if (!skip(m.target)) doAttrs(m.target); }
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

export function startTranslator() {
  started = true;
  if (typeof document !== 'undefined') document.title = 'Puzzle Room';
  if (lang !== 'en') {
    ensureObserver();
    if (typeof document !== 'undefined' && document.body) walk(document.body);
  }
}

export function setLang(l) {
  if (!LANGS.some(([k]) => k === l)) l = 'en';
  const prev = lang;
  lang = l;
  build();
  if (typeof document !== 'undefined') {
    document.documentElement.lang = l;
    if (document.body && (l !== 'en' || prev !== 'en')) walk(document.body, true);
  }
  ensureObserver();
}
