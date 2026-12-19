// Плавающие панели поверх стола: их можно таскать за ручку куда угодно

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
const M = 12; // отступ от края

export class Hud {
  constructor(root) {
    this.root = root;
    this.pills = new Map();
    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(root);
  }

  add(key, pill) {
    const grip = el('div', { class: 'hud-grip', 'data-tip': 'Перетащи панель · двойной клик — вернуть на место' });
    pill.prepend(grip);
    pill.dataset.key = key;
    this.root.append(pill);
    this.pills.set(key, pill);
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
      pill.classList.add('dragging');
      const move = (ev) => {
        const W = R.width - r.width - M * 2, H = R.height - r.height - M * 2;
        const x = Math.max(0, Math.min(W, ev.clientX - R.left - dx - M));
        const y = Math.max(0, Math.min(H, ev.clientY - R.top - dy - M));
        pill.style.left = M + x + 'px';
        pill.style.top = M + y + 'px';
        pill._pos = { fx: W > 0 ? x / W : 0, fy: H > 0 ? y / H : 0 };
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        pill.classList.remove('dragging');
        if (pill._pos) setSettings({ hudPos: { ...(getSettings().hudPos || {}), [key]: pill._pos } });
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
    });
    requestAnimationFrame(() => this.layout());
    return pill;
  }

  layout() {
    const R = this.root.getBoundingClientRect();
    const saved = getSettings().hudPos || {};
    for (const [key, pill] of this.pills) {
      const p = saved[key] || DEFAULTS[key] || { fx: 0, fy: 0 };
      const w = pill.offsetWidth, h = pill.offsetHeight;
      const W = Math.max(0, R.width - w - M * 2), H = Math.max(0, R.height - h - M * 2);
      pill.style.left = M + p.fx * W + 'px';
      pill.style.top = M + p.fy * H + 'px';
    }
    // панели на своих местах по умолчанию не должны налезать друг на друга:
    // если верхняя средняя задевает правую или левую — опускаем её под них
    const c = this.pills.get('center');
    if (c && !saved.center && c.offsetParent) {
      const rc = c.getBoundingClientRect();
      let top = M;
      for (const k of ['left', 'right']) {
        const o = this.pills.get(k);
        if (!o || saved[k] || !o.offsetParent) continue;
        const ro = o.getBoundingClientRect();
        if (rc.left < ro.right + 6 && rc.right > ro.left - 6) top = Math.max(top, ro.bottom - R.top + 6);
      }
      c.style.top = top + 'px';
    }
  }

  destroy() { this.ro.disconnect(); }
}
