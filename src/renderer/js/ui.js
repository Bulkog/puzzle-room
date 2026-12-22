// Небольшие помощники для интерфейса
import { iconSvg, ICON_NAMES } from './icons.js';

export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

export function $(sel, root = document) { return root.querySelector(sel); }

let toastBox = null;
import { getSettings } from './settings.js';
export function toast(text, kind = 'info', ms = 3200) {
  ms *= getSettings().toastTime || 1;
  if (!toastBox) { toastBox = el('div', { class: 'toasts' }); document.body.append(toastBox); }
  const t = el('div', { class: 'toast ' + kind }, text);
  toastBox.append(t);
  setTimeout(() => t.classList.add('out'), ms);
  setTimeout(() => t.remove(), ms + 400);
}

// Модальное окно. Возвращает {root, close}
export function modal({ title, body, buttons = [], width = 520, onClose, cls = '' }) {
  const back = el('div', { class: 'modal-back' });
  const box = el('div', { class: 'modal ' + cls, style: { width: width + 'px' } });
  let closed = false;
  const close = (v) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    back.classList.add('closing');
    setTimeout(() => back.remove(), 170);
    onClose?.(v);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(null); }
  };
  document.addEventListener('keydown', onKey, true);
  const head = el('div', { class: 'modal-head' }, el('div', { class: 'modal-title' }, title || ''),
    el('button', { class: 'icon-btn', 'data-tip': 'Close (Esc)', onclick: () => close(null), html: iconSvg('close', 18) }));
  const content = el('div', { class: 'modal-body' });
  if (body) content.append(body);
  const foot = el('div', { class: 'modal-foot' });
  for (const b of buttons) {
    foot.append(el('button', { class: 'btn ' + (b.kind || ''), onclick: () => { const r = b.onClick?.(); if (r !== false) close(b.value); } }, b.label));
  }
  box.append(head, content);
  if (buttons.length) box.append(foot);
  back.append(box);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(null); });
  document.body.append(back);
  return { root: box, body: content, close };
}

export function confirmBox(text, okLabel = 'Yes', kind = 'danger') {
  return new Promise((resolve) => {
    modal({
      title: 'Confirm', body: el('p', {}, text), width: 420,
      buttons: [{ label: 'Cancel', value: false }, { label: okLabel, kind, value: true }],
      onClose: (v) => resolve(!!v),
    });
  });
}

export function promptBox(title, value = '', placeholder = '') {
  return new Promise((resolve) => {
    const input = el('input', { class: 'input', value, placeholder });
    let result = null;
    const m = modal({
      title, body: input, width: 420,
      buttons: [{ label: 'Cancel' }, { label: 'OK', kind: 'primary', onClick: () => { result = input.value; } }],
      onClose: () => resolve(result),
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { result = input.value; m.close(); } });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

// Контекстное меню
let openMenu = null;
let openAnchor = null;
let lastClosedAnchor = null;
let lastClosedAt = 0;
export function contextMenu(x, y, items, anchor = null) {
  if (anchor && (openAnchor === anchor || (lastClosedAnchor === anchor && performance.now() - lastClosedAt < 350))) {
    closeMenu();
    lastClosedAnchor = null;
    return;
  }
  closeMenu();
  const m = el('div', { class: 'ctx-menu' });
  const build = (list, into) => {
    for (const it of list) {
      if (!it) continue;
      if (it === '-') { into.append(el('div', { class: 'ctx-sep' })); continue; }
      const row = el('div', { class: 'ctx-item' + (it.disabled ? ' disabled' : '') + (it.sub ? ' has-sub' : '') + (it.danger ? ' danger' : '') },
        ICON_NAMES.includes(it.icon) ? el('span', { class: 'ctx-icon', html: iconSvg(it.icon, 16) }) : el('span', { class: 'ctx-icon' }, it.icon || ''),
        el('span', it.notr ? { class: 'ctx-label', 'data-notr': '' } : { class: 'ctx-label' }, it.label),
        it.sub ? el('span', { class: 'ctx-key', html: iconSvg('chevron', 14) }) : el('span', { class: 'ctx-key' }, it.key || ''));
      if (it.sub) {
        const sub = el('div', { class: 'ctx-menu sub' });
        build(it.sub, sub);
        row.append(sub);
        // подменю открываем туда, где есть место (у правого края - влево)
        row.addEventListener('mouseenter', () => {
          sub.classList.remove('left');
          sub.style.top = '';
          requestAnimationFrame(() => {
            const r = row.getBoundingClientRect(), sr = sub.getBoundingClientRect();
            if (r.right + sr.width > innerWidth - 6) sub.classList.add('left');
            const over = r.top + sr.height - (innerHeight - 6);
            if (over > 0) sub.style.top = (-6 - over) + 'px';
          });
        });
      } else if (!it.disabled) {
        row.addEventListener('click', () => { closeMenu(); it.action?.(); });
      }
      into.append(row);
    }
  };
  build(items, m);
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(6, Math.min(x, innerWidth - r.width - 6)) + 'px';
  m.style.top = Math.max(6, Math.min(y, innerHeight - r.height - 6)) + 'px';
  openMenu = m;
  openAnchor = anchor || null;
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
}
function outside(e) {
  if (openMenu && !openMenu.contains(e.target)) {
    if (openAnchor && (openAnchor === e.target || openAnchor.contains?.(e.target))) {
      lastClosedAnchor = openAnchor;
      lastClosedAt = performance.now();
    }
    closeMenu();
  }
}
export function closeMenu() {
  if (openMenu) { openMenu.remove(); openMenu = null; openAnchor = null; }
  document.removeEventListener('pointerdown', outside, true);
}

export function fmtTime(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(sec).padStart(2, '0')}s`;
}

export function fmtDate(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' ' +
    d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export const PALETTE = ['#e05555', '#e08a3a', '#e0c040', '#7cc456', '#3fb39c', '#3fa3d8', '#4a7bd0', '#8a63d2', '#cf5fb0', '#9a7350', '#888888', '#e8e8e8', '#333333'];

export const MARKERS = {
  none: '',
  corner: '◣',
  edge: '▬',
  middle: '◆',
  circle: '●',
  star: '★',
  triangle: '▲',
  square: '■',
  heart: '♥',
  sky: '☁',
  sun: '☀',
  leaf: '❦',
  water: '≈',
};

// Мягкие всплывающие подсказки для элементов с data-tip
let tipEl = null, tipTimer = null, tipTarget = null;
function hideTip() { clearTimeout(tipTimer); tipTarget = null; tipEl?.classList.remove('show'); }
document.addEventListener('pointerover', (e) => {
  const t = e.target.closest?.('[data-tip]');
  if (!t || t === tipTarget) { if (!t) hideTip(); return; }
  hideTip();
  tipTarget = t;
  tipTimer = setTimeout(() => {
    if (!tipEl) { tipEl = el('div', { class: 'tip' }); document.body.append(tipEl); }
    tipEl.textContent = t.dataset.tip;
    const r = t.getBoundingClientRect();
    tipEl.classList.add('show');
    const tr = tipEl.getBoundingClientRect();
    let x = r.left + r.width / 2 - tr.width / 2, y = r.bottom + 8;
    if (y + tr.height > innerHeight - 6) y = r.top - tr.height - 8;
    x = Math.max(6, Math.min(innerWidth - tr.width - 6, x));
    tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
  }, getSettings().tipDelay ?? 380);
});
document.addEventListener('pointerdown', hideTip, true);
