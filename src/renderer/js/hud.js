// Floating HUD panels over the table: draggable by their grip, with automatic collision avoidance.

import { el } from './ui.js';
import { getSettings, setSettings } from './settings.js';

const DEFAULTS = {
  left: { fx: 0, fy: 0 },
  center: { fx: 0.5, fy: 0 },
  right: { fx: 1, fy: 0 },
  zoom: { fx: 0.5, fy: 1 },
  minimap: { fx: 1, fy: 1 },
  jukebox: { fx: 0, fy: 1 },
};
const M = 12; // margin from viewport edges
const GAP = 8; // minimum gap between top HUD panels

function safeInsets() {
  const cs = getComputedStyle(document.documentElement);
  const px = (v) => Math.max(0, parseFloat(cs.getPropertyValue(v)) || 0);
  return {
    top: M + px('--safe-top'),
    bottom: M + px('--safe-bottom'),
    left: M + px('--safe-left'),
    right: M + px('--safe-right'),
  };
}

export class Hud {
  constructor(root) {
    this.root = root;
    this.pills = new Map();
    this._draggingKey = null;
    this._raf = 0;
    this.ro = new ResizeObserver(() => this.scheduleLayout());
    this.ro.observe(root);
    this._onResize = () => this.scheduleLayout();
    window.addEventListener('resize', this._onResize);
  }

  scheduleLayout() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this.layout();
    });
  }

  add(key, pill) {
    const grip = el('div', { class: 'hud-grip', 'data-tip': 'Drag the panel · double-click - put it back' });
    pill.prepend(grip);
    pill.dataset.key = key;
    this.root.append(pill);
    this.pills.set(key, pill);
    this.ro.observe(pill);
    grip.addEventListener('dblclick', () => {
      const pos = { ...(getSettings().hudPos || {}) };
      delete pos[key];
      setSettings({ hudPos: pos });
      this.layout();
    });
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const R = this.root.getBoundingClientRect(), r = pill.getBoundingClientRect();
      const dx = e.clientX - r.left, dy = e.clientY - r.top;
      this._draggingKey = key;
      pill.classList.add('dragging');
      const move = (ev) => {
        const ins = safeInsets();
        const W = Math.max(0, R.width - r.width - ins.left - ins.right);
        const H = Math.max(0, R.height - r.height - ins.top - ins.bottom);
        const x = Math.max(0, Math.min(W, ev.clientX - R.left - dx - ins.left));
        const y = Math.max(0, Math.min(H, ev.clientY - R.top - dy - ins.top));
        pill.style.left = Math.round(ins.left + x) + 'px';
        pill.style.top = Math.round(ins.top + y) + 'px';
        pill._pos = { fx: W > 0 ? x / W : 0, fy: H > 0 ? y / H : 0 };
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        pill.classList.remove('dragging');
        if (this._draggingKey === key) this._draggingKey = null;
        if (pill._pos) setSettings({ hudPos: { ...(getSettings().hudPos || {}), [key]: pill._pos } });
        this.scheduleLayout();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    this.scheduleLayout();
    return pill;
  }

  layout() {
    const R = this.root.getBoundingClientRect();
    if (!R.width || !R.height) return;
    const ins = safeInsets();
    const isNarrow = R.width <= 820;
    const saved = isNarrow ? {} : (getSettings().hudPos || {});
    const rects = new Map();
    for (const [key, pill] of this.pills) {
      if (!pill.offsetParent) continue;
      const w = pill.offsetWidth, h = pill.offsetHeight;
      if (key === this._draggingKey || pill.classList.contains('dragging')) {
        rects.set(key, { x: parseFloat(pill.style.left) || ins.left, y: parseFloat(pill.style.top) || ins.top, w, h });
        continue;
      }
      const p = saved[key] || DEFAULTS[key] || { fx: 0, fy: 0 };
      const W = Math.max(0, R.width - w - ins.left - ins.right);
      const H = Math.max(0, R.height - h - ins.top - ins.bottom);
      const x = ins.left + p.fx * W;
      const y = ins.top + p.fy * H;
      pill.style.left = Math.round(x) + 'px';
      pill.style.top = Math.round(y) + 'px';
      rects.set(key, { x, y, w, h });
    }

    // Keep default top-row panels (left, center, right) completely free of overlaps:
    const draggingTop = this._draggingKey === 'left' || this._draggingKey === 'center' || this._draggingKey === 'right';
    const lPill = this.pills.get('left');
    const rPill = this.pills.get('right');
    const c = this.pills.get('center');
    const rl = !saved.left ? rects.get('left') : null;
    const rr = !saved.right ? rects.get('right') : null;

    // On narrow portrait screens, if left and right collide on row 1, place right cleanly below left
    if (rl && rr && lPill && rPill && !draggingTop && rl.x + rl.w + GAP > rr.x) {
      const ny = rl.y + rl.h + GAP;
      const nx = Math.max(ins.left, R.width - ins.right - rr.w);
      rPill.style.left = Math.round(nx) + 'px';
      rPill.style.top = Math.round(ny) + 'px';
      rr.x = nx;
      rr.y = ny;
    }

    const rc = rects.get('center');
    if (c && rc && !saved.center && !draggingTop) {
      const sameRow = rl && rr && Math.abs(rl.y - rr.y) < 4;
      const freeLeft = rl ? rl.x + rl.w + GAP : ins.left;
      const freeRight = (sameRow && rr) ? rr.x - GAP : R.width - ins.right;
      const avail = freeRight - freeLeft;
      if (rc.w <= avail && (!rr || sameRow)) {
        const ideal = (R.width - rc.w) / 2;
        const clamped = Math.max(freeLeft, Math.min(freeRight - rc.w, ideal));
        c.style.left = Math.round(clamped) + 'px';
        c.style.top = Math.round(ins.top) + 'px';
      } else {
        let rowNext = ins.top;
        if (rl) rowNext = Math.max(rowNext, rl.y + rl.h + GAP);
        if (rr) rowNext = Math.max(rowNext, rr.y + rr.h + GAP);
        const centered = Math.max(ins.left, Math.min(R.width - ins.right - rc.w, (R.width - rc.w) / 2));
        c.style.left = Math.round(centered) + 'px';
        c.style.top = Math.round(rowNext) + 'px';
      }
    }
  }

  destroy() {
    cancelAnimationFrame(this._raf);
    window.removeEventListener('resize', this._onResize);
    this.ro.disconnect();
  }
}
