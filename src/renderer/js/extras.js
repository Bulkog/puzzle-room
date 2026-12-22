// Карман, мини-карта и лупа

import { el, toast } from './ui.js';
import { getSettings, setSettings, onSettings } from './settings.js';
import { iconSvg } from './icons.js';
import { View } from './view.js';
import { MAIN_TABLE } from './client.js';

// ---------- Карман: личный мини-стол у нижнего края, «носишь с собой» между столами ----------
export class Pocket {
  constructor(game) {
    this.game = game;
    this.root = el('div', { class: 'pocket hidden' });
    this.title = el('div', { class: 'pocket-title' });
    this.body = el('div', { class: 'pocket-body' });
    const head = el('div', { class: 'pocket-head' }, this.title,
      el('div', { class: 'twin-btns' },
        el('button', { class: 'mini', 'data-tip': 'Show everything in the pocket', onclick: () => { this.userCam = false; this.view?.fit(this.game.client.tableBounds(this.tableId), 0.12); }, html: iconSvg('focus', 15) }),
        el('button', { class: 'mini', 'data-tip': 'Hide the pocket (K)', onclick: () => this.toggle(false), html: iconSvg('close', 15) })));
    const grip = el('div', { class: 'pocket-grip', 'data-tip': 'Drag to change the height' });
    this.root.append(grip, head, this.body);
    grip.addEventListener('pointerdown', (e) => {
      grip.setPointerCapture(e.pointerId);
      const h0 = this.root.offsetHeight, y0 = e.clientY;
      const move = (ev) => { this.root.style.height = Math.max(90, Math.min(window.innerHeight * 0.6, h0 - (ev.clientY - y0))) + 'px'; };
      const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); setSettings({ pocketHeight: this.root.offsetHeight }); };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
    });
    this.root.style.height = getSettings().pocketHeight + 'px';
  }

  get name() { return getSettings().nickname; }

  async ensureTable() {
    const C = this.game.client;
    let t = C.pocketTable(this.name);
    if (t) return t.id;
    if (!C.can('tables')) { toast('The host doesn\'t allow creating tables - the pocket is unavailable', 'warn'); return null; }
    const r = await C.request({ t: 'tableCreate', table: { name: 'Pocket · ' + this.name, pocket: this.name, parent: MAIN_TABLE, color: '#a68836' } }, 'tableCreated');
    return r?.id || null;
  }

  async toggle(v = this.root.classList.contains('hidden')) {
    if (!v) {
      this.root.classList.add('hidden');
      setSettings({ pocketOpen: false });
      this.game.hud?.layout();
      return;
    }
    const id = await this.ensureTable();
    if (!id) return;
    this.tableId = id;
    this.root.classList.remove('hidden');
    if (!this.view) {
      this.view = this.game.addView(new View(this.game, this.body, id));
      this.view.canvas.addEventListener('wheel', () => { this.userCam = true; });
      this.view.canvas.addEventListener('pointerdown', (e) => { if (e.button !== 0) this.userCam = true; });
      requestAnimationFrame(() => this.view.fitAll());
    } else this.view.setTable(id);
    this.update();
    setSettings({ pocketOpen: true });
  }

  update() {
    if (!this.tableId) return;
    const n = this.game.client.tablePieceCount(this.tableId);
    // пока сам не двигал камеру кармана - показываем всё, что в нём лежит
    if (this.view && n !== this.lastN && !this.userCam) requestAnimationFrame(() => this.view.fit(this.game.client.tableBounds(this.tableId), 0.12));
    this.lastN = n;
    this.title.innerHTML = iconSvg('pocket', 16) + `<span>Pocket</span><span class="sp-count">${n}</span><span class="set-hint">- drag pieces here to keep them handy on any table</span>`;
  }
}

// ---------- Мини-карта ----------
export class Minimap {
  constructor(game) {
    this.game = game;
    this.body = el('div', { class: 'minimap-body' });
    this.vp = el('div', { class: 'minimap-vp' });
    this.root = el('div', { class: 'hud-pill minimap' }, this.body);
    this.view = new View(game, this.body, MAIN_TABLE);
    this.body.append(this.vp);
    this.view.canvas.style.cursor = 'crosshair';
    const go = (e) => {
      const v = this.game.mainView;
      this.view.updateBounds();
      const w = this.view.toWorld(e.clientX, e.clientY);
      v.cam.x = w.x; v.cam.y = w.y; v.clampCam();
      this.game.dirty();
      this.last = 0;
    };
    this.view.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.view.canvas.setPointerCapture(e.pointerId);
      go(e);
      const move = (ev) => go(ev);
      const up = () => { this.view.canvas.removeEventListener('pointermove', move); this.view.canvas.removeEventListener('pointerup', up); };
      this.view.canvas.addEventListener('pointermove', move);
      this.view.canvas.addEventListener('pointerup', up);
    });
    this.view.canvas.addEventListener('wheel', (e) => { e.preventDefault(); this.game.zoomBy(e.deltaY < 0 ? 1.15 : 0.87); }, { passive: false });
    this.last = 0;
    this.applySize();
    this.unsub = onSettings((S, p) => { if ('minimapSize' in p) this.applySize(); if ('showMinimap' in p) this.applyRules(); });
  }

  applySize() {
    const S = getSettings(), B = this.game.client.board;
    const w = S.minimapSize, h = Math.round(w * (B.y1 - B.y0) / (B.x1 - B.x0));
    Object.assign(this.body.style, { width: w + 'px', height: h + 'px' });
    this.game.hud?.layout();
  }

  visible() { return getSettings().showMinimap && !this.game.opt.noMinimap; }
  applyRules() { this.root.style.display = this.visible() ? '' : 'none'; this.game.hud?.layout(); }
  toggle() {
    if (this.game.opt.noMinimap) { toast('The mini-map is off by room rules', 'info', 1500); return; }
    setSettings({ showMinimap: !getSettings().showMinimap });
  }

  tick(now) {
    if (!this.visible()) return;
    const G = this.game, mv = G.mainView;
    if (this.view.table !== mv.table) this.view.setTable(mv.table);
    if (now - this.last > 180) {
      this.last = now;
      this.view.fit(G.client.board, 0.03);
      this.view.render(now);
    }
    // прямоугольник того, что сейчас видно на главном экране
    const r = mv.visibleRect();
    const a = this.view.toScreen(r.x0, r.y0), b = this.view.toScreen(r.x1, r.y1);
    const bw = this.view.w, bh = this.view.h;
    const x0 = Math.max(0, a.x), y0 = Math.max(0, a.y), x1 = Math.min(bw, b.x), y1 = Math.min(bh, b.y);
    Object.assign(this.vp.style, { left: x0 + 'px', top: y0 + 'px', width: Math.max(4, x1 - x0) + 'px', height: Math.max(4, y1 - y0) + 'px' });
  }

  destroy() { this.unsub?.(); this.view.destroy(); }
}

// ---------- Лупа: держи клавишу - под курсором увеличенный участок ----------
export class Magnifier {
  constructor(game) {
    this.game = game;
    this.root = el('div', { class: 'magnifier hidden' });
    this.view = new View(game, this.root, MAIN_TABLE);
    this.view.free = true;
    this.view.onResized = () => this.place();
    this.on = false;
  }

  show() {
    const G = this.game;
    if (G.opt.noMagnifier) { toast('The magnifier is off by room rules', 'info', 1500); return; }
    if (this.on) return;
    this.on = true;
    this.root.classList.remove('hidden');
    this.place();
  }

  hide() { this.on = false; this.root.classList.add('hidden'); }

  place() {
    if (!this.on) return;
    const G = this.game, S = getSettings();
    const v = G.activeView || G.mainView;
    const p = G.lastPointer;
    const size = S.magnifierSize;
    const ws = G.workspace.getBoundingClientRect();
    Object.assign(this.root.style, { width: size + 'px', height: size + 'px', left: p.x - ws.left - size / 2 + 'px', top: p.y - ws.top - size / 2 + 'px' });
    if (Math.abs(this.view.w - size) > 2 && !this.resizing) { this.resizing = true; this.view.resize(); this.resizing = false; return; }
    v.updateBounds();
    const w = v.toWorld(p.x, p.y);
    if (this.view.table !== v.table) this.view.table = v.table;
    this.view.cam = { x: w.x, y: w.y, zoom: v.cam.zoom * S.magnifierZoom };
    this.view.render(performance.now());
  }

  destroy() { this.view.destroy(); }
}
