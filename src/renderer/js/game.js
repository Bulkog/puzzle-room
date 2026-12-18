// Игровой экран: столы, мышь, хоткеи, сеть

import { rotPoint, rectToWorld } from '../../shared/geometry.js';
import { MAIN_TABLE, BOX } from './client.js';
import { View } from './view.js';
import { buildSprites } from './sprites.js';
import { el, toast, contextMenu, closeMenu, fmtTime, promptBox, confirmBox } from './ui.js';
import { getSettings, setSettings, roomLocal, onSettings } from './settings.js';
import { sfx } from './sound.js';
import { SidePanel, TableWindow, PreviewWindow } from './panels.js';
import { ChatBox, openInvite, openStats, openRoomSettings, openHelp, showComplete, openTableEditor } from './dialogs.js';
import { planSort, planSpread, planGrid } from './sorting.js';

const DRAG_SEND_MS = 45;
const CURSOR_SEND_MS = 60;

export class Game {
  constructor(client, { onExit }) {
    this.client = client;
    this.onExit = onExit;
    this.selection = new Set();
    this.hover = null;
    this.drag = null;
    this.pan = null;
    this.anims = new Map();
    this.ghost = false;
    this.edgesOnly = !!getSettings().edgeHighlight;
    this.views = [];
    this.windows = new Map(); // table -> TableWindow
    this.cams = new Map();    // table -> камера главного вида
    this.sortedCache = new Map();
    this.groupsVersion = 0;
    this.isDirty = true;
    this.lastPointer = { x: 0, y: 0 };
    this.activeView = null;
    this.spaceDown = false;
    this.lastDragSend = 0;
    this.lastCursorSend = 0;
    this.unsub = [];
    this.local = roomLocal((client.isHost ? '' : 'guest:') + client.state.id);
  }

  async start(root) {
    this.root = root;
    root.innerHTML = '';
    const loading = el('div', { class: 'loading' }, el('div', { class: 'loading-title' }, 'Нарезаю кусочки…'), el('div', { class: 'bar' }, el('div', { class: 'bar-fill' })));
    root.append(loading);
    this.art = await buildSprites(this.client.geo, this.client.image, (p) => {
      loading.querySelector('.bar-fill').style.width = Math.round(p * 100) + '%';
    });
    loading.remove();
    this.buildDom();
    this.bindClient();
    this.bindKeys();
    this.restoreLayout();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
    this.timer = setInterval(() => this.updateTopbar(), 1000);
    this.unsub.push(onSettings(() => this.dirty()));
    this.updateBox();
    this.updateTopbar();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    clearInterval(this.timer);
    this.saveLayout();
    for (const u of this.unsub) u();
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('pointermove', this.onWinMove, true);
    window.removeEventListener('pointerup', this.onWinUp, true);
    window.removeEventListener('blur', this.onBlur);
    for (const v of this.views) v.destroy();
    closeMenu();
    this.root.innerHTML = '';
  }

  // ======================= DOM =======================
  buildDom() {
    const C = this.client;
    this.topbar = el('div', { class: 'topbar' });
    this.workspace = el('div', { class: 'workspace' });
    this.mainHost = el('div', { class: 'main-view' });
    this.windowLayer = el('div', { class: 'window-layer' });
    this.boxOverlay = el('div', { class: 'box-overlay hidden' });
    this.workspace.append(this.mainHost, this.boxOverlay, this.windowLayer);
    this.root.append(this.topbar, this.workspace);

    this.mainView = this.addView(new View(this, this.mainHost, MAIN_TABLE, { main: true }));
    this.mainView.fit();

    this.panel = new SidePanel(this);
    this.workspace.append(this.panel.root);
    this.chat = new ChatBox(this);
    this.workspace.append(this.chat.root);
    this.preview = new PreviewWindow(this);
    this.windowLayer.append(this.preview.root);

    // топбар
    const btn = (label, title, onclick, cls = '') => el('button', { class: 'tb-btn ' + cls, title, onclick }, label);
    this.crumbs = el('div', { class: 'crumbs' });
    this.progressEl = el('div', { class: 'tb-progress' });
    this.timeEl = el('div', { class: 'tb-time', title: 'Время сборки' });
    this.playersEl = el('div', { class: 'tb-players' });
    this.btnEdges = btn('▦ Края', 'Подсветить только краевые кусочки (B)', () => this.toggleEdges());
    this.btnGhost = btn('🌓 Подложка', 'Полупрозрачная картинка под самой большой собранной частью (O)', () => this.toggleGhost());
    this.btnPreview = btn('🖼 Картинка', 'Показать картинку (P)', () => this.preview.toggle());
    this.topbar.append(
      btn('☰', 'Панель столов (Tab)', () => this.panel.toggle(), 'tb-icon'),
      el('div', { class: 'tb-room' },
        el('div', { class: 'tb-room-name', title: 'Переименовать', onclick: () => this.renameRoom() }, C.state.name),
        this.crumbs),
      el('div', { class: 'tb-spacer' }),
      this.progressEl, this.timeEl,
      el('div', { class: 'tb-sep' }),
      this.btnPreview, this.btnEdges, this.btnGhost,
      btn('⇅ Сортировка', 'Авто-сортировка и раскладка', (e) => this.sortMenu(e.currentTarget)),
      el('div', { class: 'tb-sep' }),
      this.playersEl,
      btn(C.isHost ? '📡 Пригласить' : '📡 Сеть', 'Игра по сети', () => openInvite(this)),
      btn('📊', 'Статистика', () => openStats(this), 'tb-icon'),
      btn('⚙', 'Настройки комнаты', () => openRoomSettings(this), 'tb-icon'),
      btn('?', 'Хоткеи и помощь (F1)', () => openHelp(), 'tb-icon'),
      btn('⛶', 'Полный экран (F11)', () => window.api.toggleFullscreen(), 'tb-icon'),
      btn('⟵ Выйти', 'В список комнат', () => this.exit(), 'tb-exit'),
    );
    this.updateCrumbs();
    this.updatePlayers();
    this.btnEdges.classList.toggle('on', this.edgesOnly);
  }

  addView(v) {
    this.views.push(v);
    this.attachInput(v);
    return v;
  }

  removeView(v) {
    this.views = this.views.filter((x) => x !== v);
    if (this.activeView === v) this.activeView = this.mainView;
    v.destroy();
  }

  // ======================= клиент =======================
  bindClient() {
    const C = this.client;
    const on = (ev, fn) => this.unsub.push(C.on(ev, fn));
    on('groups', (m) => {
      this.groupsChanged();
      for (const id of m.del || []) this.selection.delete(id);
      if (m.flip && m.by !== C.you) sfx.flip();
      this.updateBox();
      this.updateTopbar();
    });
    on('poured', (m) => {
      const now = performance.now();
      const v = this.viewFor(m.upd[0]?.table) || this.mainView;
      const fromY = m.from.y - v.h / v.cam.zoom * 0.6;
      for (const g of m.upd) {
        const c = C.groupCenter(g);
        this.anims.set(g.id, {
          fx: g.x + (m.from.x + (Math.random() - 0.5) * 120 - c.x),
          fy: g.y + (fromY - c.y),
          t0: now + Math.random() * 450, dur: 380 + Math.random() * 300,
        });
      }
      sfx.pour(m.upd.length);
    });
    on('grabbed', (m) => {
      if (m.denied?.length && this.drag) {
        this.drag.items = this.drag.items.filter((it) => !m.denied.includes(it.gid));
        if (!this.drag.items.length) this.drag = null;
        toast('Этот кусочек сейчас держит другой игрок', 'warn', 1800);
        this.dirty();
      }
    });
    on('snap', (m) => { sfx.snap(); });
    on('drag', () => this.dirty());
    on('cursor', () => this.dirty());
    on('tables', () => {
      this.groupsChanged();
      for (const [tid, w] of this.windows) if (!C.table(tid)) this.closeWindow(tid);
      if (!C.table(this.mainView.table)) this.showTable(MAIN_TABLE);
      this.panel.render();
      this.updateCrumbs();
      for (const w of this.windows.values()) w.updateHeader();
    });
    on('options', () => this.dirty());
    on('players', () => this.updatePlayers());
    on('stats', () => this.updateTopbar());
    on('roomName', () => { this.topbar.querySelector('.tb-room-name').textContent = C.state.name; });
    on('complete', () => { this.updateTopbar(); sfx.complete(); setTimeout(() => showComplete(this), 500); });
    on('resync', () => { this.selection.clear(); this.groupsChanged(); this.panel.render(); this.updateBox(); });
    on('chat', (m) => this.chat.add(m));
    on('system', (m) => this.chat.system(m.text));
    on('kicked', (m) => { toast(m.reason || 'Комната закрыта', 'warn', 5000); this.exit(true); });
    on('close', () => { toast('Соединение с комнатой потеряно', 'error', 5000); this.exit(true); });
    on('error', (m) => toast(m.text || 'Ошибка', 'error'));
  }

  groupsChanged() {
    this.groupsVersion++;
    this.sortedCache.clear();
    this.panel?.scheduleRender();
    this.dirty();
  }

  sortedGroups(table) {
    let c = this.sortedCache.get(table);
    if (!c) {
      c = Object.values(this.client.state.groups).filter((g) => g.table === table).sort((a, b) => a.z - b.z);
      this.sortedCache.set(table, c);
    }
    return c;
  }

  largestGroup(table) {
    let best = null;
    for (const g of this.sortedGroups(table)) if (!best || g.pieces.length > best.pieces.length) best = g;
    return best && best.pieces.length > 1 ? best : null;
  }

  // ======================= цикл отрисовки =======================
  dirty() { this.isDirty = true; }

  loop(now) {
    this.raf = requestAnimationFrame(this.loop);
    const animating = this.anims.size > 0 || this.client.remoteDrags.size > 0;
    if (!this.isDirty && !animating) return;
    this.isDirty = false;
    for (const [gid, a] of this.anims) if (now > a.t0 + a.dur) this.anims.delete(gid);
    for (const v of this.views) v.render(now);
  }

  poseOf(g, now = performance.now()) {
    const a = this.anims.get(g.id);
    if (a) {
      let t = (now - a.t0) / a.dur;
      if (t < 0) return { x: a.fx, y: a.fy, rot: g.rot, table: g.table };
      t = Math.min(1, t);
      const e = 1 - Math.pow(1 - t, 3);
      return { x: a.fx + (g.x - a.fx) * e, y: a.fy + (g.y - a.fy) * e, rot: g.rot, table: g.table };
    }
    return g;
  }

  isDraggingLocal(gid) {
    return !!this.drag && this.drag.ids.has(gid);
  }

  dragPose(it, view, D = this.drag) {
    const w = view.toWorld(D.cx, D.cy);
    return { x: w.x + it.offX, y: w.y + it.offY, rot: it.rot, table: view.table };
  }

  viewFor(table) {
    if (this.mainView.table === table) return this.mainView;
    return this.windows.get(table)?.view || null;
  }

  viewAt(cx, cy) {
    // окна поверх главного вида
    const el0 = document.elementFromPoint(cx, cy);
    if (!el0) return null;
    for (const v of this.views) if (el0 === v.canvas) return v;
    return null;
  }

  // ======================= мышь =======================
  attachInput(v) {
    const c = v.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(v, e));
    c.addEventListener('pointermove', (e) => this.onHoverMove(v, e));
    c.addEventListener('pointerleave', () => { if (this.hover?.view === v) { this.hover = null; this.dirty(); } });
    c.addEventListener('wheel', (e) => this.onWheel(v, e), { passive: false });
    c.addEventListener('dblclick', (e) => this.onDbl(v, e));
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    if (!this.onWinMove) {
      this.onWinMove = (e) => this.onMove(e);
      this.onWinUp = (e) => this.onUp(e);
      window.addEventListener('pointermove', this.onWinMove, true);
      window.addEventListener('pointerup', this.onWinUp, true);
    }
  }

  onHoverMove(v, e) {
    this.activeView = v;
    this.lastPointer = { x: e.clientX, y: e.clientY };
    if (this.drag || this.pan || v.rect) return;
    const w = v.toWorld(e.clientX, e.clientY);
    const hit = v.hitTest(w.x, w.y);
    const prev = this.hover?.g?.id;
    this.hover = hit ? { view: v, g: hit.g, pid: hit.pid } : null;
    v.canvas.style.cursor = hit ? (hit.g.locked ? 'not-allowed' : 'grab') : (this.spaceDown ? 'grab' : 'default');
    if (prev !== this.hover?.g?.id) this.dirty();
    this.sendCursor(v, w);
  }

  sendCursor(v, w) {
    const now = performance.now();
    if (this.client.players.length < 2 || now - this.lastCursorSend < CURSOR_SEND_MS) return;
    this.lastCursorSend = now;
    this.client.send({ t: 'cursor', table: v.table, x: Math.round(w.x), y: Math.round(w.y) });
  }

  onDown(v, e) {
    closeMenu();
    v.updateBounds();
    v.canvas.focus({ preventScroll: true });
    this.activeView = v;
    const w = v.toWorld(e.clientX, e.clientY);
    this.lastPointer = { x: e.clientX, y: e.clientY };
    const S = getSettings();

    if (e.button === 1 || (e.button === 0 && this.spaceDown)) { this.startPan(v, e); return; }
    if (e.button === 2) {
      this.pan = { view: v, sx: e.clientX, sy: e.clientY, cam: { ...v.cam }, moved: false, right: true };
      return;
    }
    if (e.button !== 0) return;

    const hit = v.hitTest(w.x, w.y, { includeLocked: true });
    if (hit && !hit.g.locked) {
      const g = hit.g;
      if (e.ctrlKey || e.metaKey) {
        // Ctrl+клик — добавить/убрать из выделения
        if (this.selection.has(g.id)) this.selection.delete(g.id); else this.selection.add(g.id);
        this.dirty();
        return;
      }
      let ids;
      if (this.selection.has(g.id)) {
        ids = [...this.selection].filter((id) => this.client.group(id)?.table === v.table && !this.client.group(id).locked);
      } else if (e.shiftKey) {
        this.selection.add(g.id);
        ids = [...this.selection].filter((id) => this.client.group(id)?.table === v.table);
      } else {
        if (this.selection.size) this.selection.clear();
        ids = [g.id];
      }
      this.startDrag(v, e, ids, w);
      return;
    }
    // пустое место
    const wantSelect = (S.emptyDrag === 'select') !== e.shiftKey;
    if (wantSelect) {
      // Shift — рамка добавляет к уже выделенному (в режиме «рамка по умолчанию» — Ctrl)
      const add = S.emptyDrag === 'select' ? (e.ctrlKey || e.metaKey) : true;
      v.rect = { x0: w.x, y0: w.y, x1: w.x, y1: w.y, add };
      if (!add) this.selection.clear();
      this.rectView = v;
      this.dirty();
    } else {
      if (!(e.ctrlKey || e.metaKey)) { if (this.selection.size) { this.selection.clear(); this.dirty(); } }
      this.startPan(v, e);
    }
  }

  startPan(v, e) {
    this.pan = { view: v, sx: e.clientX, sy: e.clientY, cam: { ...v.cam }, moved: false };
    v.canvas.style.cursor = 'grabbing';
  }

  startDrag(v, e, ids, w) {
    const C = this.client;
    const items = [];
    for (const id of ids) {
      const g = C.group(id);
      if (!g || g.locked || (g.heldBy && g.heldBy !== C.you)) continue;
      items.push({ gid: id, offX: g.x - w.x, offY: g.y - w.y, rot: g.rot, fromTable: g.table });
    }
    if (!items.length) return;
    this.drag = {
      sourceView: v, items, ids: new Set(items.map((i) => i.gid)),
      cx: e.clientX, cy: e.clientY, sx: e.clientX, sy: e.clientY,
      overView: v, overPanel: null, moved: false,
    };
    C.request({ t: 'grab', gids: items.map((i) => i.gid) }, 'grabbed');
    v.canvas.style.cursor = 'grabbing';
    sfx.pick();
    this.dirty();
  }

  onMove(e) {
    if (this.pan) {
      const p = this.pan, dx = e.clientX - p.sx, dy = e.clientY - p.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) p.moved = true;
      if (p.moved) {
        p.view.cam.x = p.cam.x - dx / p.view.cam.zoom;
        p.view.cam.y = p.cam.y - dy / p.view.cam.zoom;
        this.dirty();
      }
      return;
    }
    if (this.rectView) {
      const v = this.rectView, w = v.toWorld(e.clientX, e.clientY);
      v.rect.x1 = w.x; v.rect.y1 = w.y;
      this.dirty();
      return;
    }
    const D = this.drag;
    if (!D) return;
    D.cx = e.clientX; D.cy = e.clientY;
    if (Math.abs(D.cx - D.sx) + Math.abs(D.cy - D.sy) > 2) D.moved = true;
    const over = this.viewAt(e.clientX, e.clientY);
    for (const v of this.views) v.updateBounds?.();
    D.overView = over;
    D.overPanel = over ? null : this.panel.tableAt(e.clientX, e.clientY);
    this.panel.highlightDrop(D.overPanel);
    this.dirty();
    const now = performance.now();
    if (over && this.client.players.length > 1 && now - this.lastDragSend > DRAG_SEND_MS) {
      this.lastDragSend = now;
      this.client.send({
        t: 'drag', table: over.table,
        poses: D.items.map((it) => { const p = this.dragPose(it, over); return [it.gid, Math.round(p.x), Math.round(p.y), p.rot]; }),
      });
      const w = over.toWorld(e.clientX, e.clientY);
      this.client.send({ t: 'cursor', table: over.table, x: Math.round(w.x), y: Math.round(w.y) });
    }
  }

  onUp(e) {
    if (this.pan) {
      const p = this.pan;
      this.pan = null;
      p.view.canvas.style.cursor = 'default';
      if (p.right && !p.moved) this.openContextMenu(p.view, e);
      return;
    }
    if (this.rectView) {
      const v = this.rectView;
      for (const g of v.groupsInRect(v.rect)) this.selection.add(g.id);
      v.rect = null;
      this.rectView = null;
      this.dirty();
      return;
    }
    const D = this.drag;
    if (!D) return;
    this.drag = null;
    this.panel.highlightDrop(null);
    D.sourceView.canvas.style.cursor = 'grab';
    const C = this.client;
    const gids = D.items.map((i) => i.gid);
    if (!D.moved) {
      // простой клик: ничего не двигаем, ротация уже применена (если была)
      const rotated = D.items.some((it) => C.group(it.gid)?.rot !== it.rot);
      if (rotated) this.commitDrag(D, D.sourceView);
      else C.send({ t: 'release', gids });
      this.dirty();
      return;
    }
    if (D.overView) {
      this.commitDrag(D, D.overView);
    } else if (D.overPanel) {
      this.sendToTable(D.items.map((i) => i.gid), D.overPanel, D.items);
    } else {
      C.send({ t: 'release', gids });
    }
    sfx.drop();
    this.dirty();
  }

  commitDrag(D, view) {
    const C = this.client;
    const items = D.items.map((it) => {
      const p = this.dragPose(it, view, D);
      const g = C.group(it.gid);
      if (g) { g.x = p.x; g.y = p.y; g.rot = p.rot; g.table = view.table; } // оптимистично
      return { gid: it.gid, table: view.table, x: p.x, y: p.y, rot: p.rot };
    });
    this.groupsChanged();
    C.send({ t: 'place', items, snap: true, release: true });
  }

  onWheel(v, e) {
    e.preventDefault();
    const C = this.client;
    if (this.drag) {
      if (!C.state.options.rotation) return;
      const dir = e.deltaY > 0 ? 1 : -1;
      this.rotateDrag(dir);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      const ids = [...this.selection].filter((id) => C.group(id)?.table === v.table);
      if (ids.length > 1) {
        const f = e.deltaY > 0 ? 1 / 1.12 : 1.12;
        this.spreadBy(ids, f, v);
        return;
      }
    }
    const S = getSettings();
    const factor = Math.pow(1.0018, -e.deltaY * (e.deltaMode === 1 ? 30 : 1) * S.zoomSpeed);
    v.zoomAt(e.clientX, e.clientY, factor);
  }

  rotateDrag(dir) {
    const D = this.drag;
    if (!D) return;
    for (const it of D.items) {
      [it.offX, it.offY] = rotPoint(dir, it.offX, it.offY);
      it.rot = (((it.rot + dir) % 4) + 4) % 4;
    }
    sfx.rotate();
    this.dirty();
  }

  onDbl(v, e) {
    const w = v.toWorld(e.clientX, e.clientY);
    const hit = v.hitTest(w.x, w.y);
    if (hit && hit.g.pieces.length === 1 && !hit.g.locked) this.flip([hit.g.id]);
  }

  // ======================= действия =======================
  targets() {
    const C = this.client;
    let ids = [...this.selection].filter((id) => C.group(id) && !C.group(id).locked);
    if (!ids.length && this.hover?.g && C.group(this.hover.g.id)) ids = [this.hover.g.id];
    return ids;
  }

  pointerWorld(v = this.activeView || this.mainView) {
    v.updateBounds();
    if (!v.contains(this.lastPointer.x, this.lastPointer.y)) return { x: v.cam.x, y: v.cam.y };
    return v.toWorld(this.lastPointer.x, this.lastPointer.y);
  }

  rotate(ids, dir) {
    const C = this.client;
    if (!C.state.options.rotation) { toast('Поворот выключен в настройках комнаты', 'info', 1500); return; }
    if (this.drag) { this.rotateDrag(dir); return; }
    const items = [];
    for (const id of ids) {
      const g = C.group(id);
      if (!g || g.locked) continue;
      const c = C.groupCenter(g);
      const nr = (((g.rot + dir) % 4) + 4) % 4;
      const [vx, vy] = rotPoint(dir, g.x - c.x, g.y - c.y);
      Object.assign(g, { x: c.x + vx, y: c.y + vy, rot: nr });
      items.push({ gid: id, x: g.x, y: g.y, rot: nr });
    }
    if (!items.length) return;
    this.groupsChanged();
    C.send({ t: 'place', items, snap: true });
    sfx.rotate();
  }

  flip(ids) {
    const singles = ids.filter((id) => this.client.group(id)?.pieces.length === 1);
    if (!singles.length) return;
    for (const id of singles) { const g = this.client.group(id); g.flipped = !g.flipped; }
    this.client.send({ t: 'flip', gids: singles });
    sfx.flip();
    this.dirty();
  }

  toggleLock(ids) {
    const C = this.client;
    ids = ids.length ? ids : (this.hover?.g ? [this.hover.g.id] : []);
    if (!ids.length) return;
    const lock = !ids.every((id) => C.group(id)?.locked);
    C.send({ t: 'lock', gids: ids, locked: lock });
    if (lock) for (const id of ids) this.selection.delete(id);
    toast(lock ? 'Закреплено: эти кусочки нельзя взять, пока не открепишь (L)' : 'Откреплено', 'info', 1600);
  }

  // Ctrl+колесо: раздвинуть/сдвинуть выделенные
  spreadBy(ids, f, v) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked);
    if (gs.length < 2) return;
    let cx = 0, cy = 0;
    const centers = gs.map((g) => C.groupCenter(g));
    for (const c of centers) { cx += c.x; cy += c.y; }
    cx /= gs.length; cy /= gs.length;
    const items = gs.map((g, i) => {
      const c = centers[i];
      const nx = cx + (c.x - cx) * f, ny = cy + (c.y - cy) * f;
      g.x += nx - c.x; g.y += ny - c.y;
      return { gid: g.id, x: g.x, y: g.y };
    });
    this.groupsChanged();
    this.client.send({ t: 'place', items, snap: false });
  }

  gather(ids) {
    const C = this.client;
    const v = this.activeView || this.mainView;
    const p = this.pointerWorld(v);
    const size = Math.max(C.geo.pw, C.geo.ph);
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked && g.table === v.table);
    if (!gs.length) return;
    const R = Math.sqrt(gs.length) * size * 0.3;
    const items = gs.map((g) => {
      const c = C.groupCenter(g);
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * R;
      g.x += p.x + Math.cos(a) * r - c.x; g.y += p.y + Math.sin(a) * r - c.y;
      return { gid: g.id, x: g.x, y: g.y };
    });
    this.groupsChanged();
    C.send({ t: 'place', items, snap: false });
    sfx.drop();
  }

  spread(ids, view = this.activeView || this.mainView) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked && g.table === view.table);
    if (!gs.length) return;
    const items = planSpread(C, gs);
    for (const it of items) Object.assign(C.group(it.gid), { x: it.x, y: it.y });
    this.groupsChanged();
    C.send({ t: 'place', items, snap: false });
    sfx.pour(Math.min(30, gs.length));
  }

  spreadAllLoose(view = this.activeView || this.mainView) {
    const C = this.client;
    const singles = this.sortedGroups(view.table).filter((g) => g.pieces.length === 1 && !g.locked && !(g.heldBy && g.heldBy !== C.you));
    if (!singles.length) { toast('На этом столе нет отдельных кусочков', 'info'); return; }
    const multi = this.sortedGroups(view.table).filter((g) => g.pieces.length > 1);
    const items = planGrid(C, singles, multi.length ? this.boundsOf(multi) : null);
    for (const it of items) Object.assign(C.group(it.gid), { x: it.x, y: it.y });
    this.groupsChanged();
    C.send({ t: 'place', items, snap: false });
    sfx.pour(Math.min(40, singles.length));
  }

  boundsOf(gs) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const g of gs) {
      const b = this.client.groupWorldBox(g);
      x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
    }
    return { x0, y0, x1, y1 };
  }

  selectAll(view = this.activeView || this.mainView) {
    for (const g of this.sortedGroups(view.table)) if (!g.locked) this.selection.add(g.id);
    this.dirty();
  }

  // Перенос групп на другой стол (через панель или хоткей)
  sendToTable(ids, tableId, dragItems = null) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked);
    if (!gs.length || !C.table(tableId)) return;
    // сохраняем взаимное расположение; ставим справа от того, что уже лежит на столе
    const src = this.boundsOf(gs);
    const dst = C.tableBounds(tableId);
    const size = Math.max(C.geo.pw, C.geo.ph);
    const tx = dst ? dst.x1 + size * 1.5 : 0;
    const ty = dst ? dst.y0 : 0;
    const items = gs.map((g) => {
      const it = dragItems?.find((d) => d.gid === g.id);
      const rot = it ? it.rot : g.rot;
      let x = g.x, y = g.y;
      if (it && rot !== g.rot) {
        // повернули во время переноса — поворачиваем вокруг центра
        const c = C.groupCenter(g);
        const dir = (rot - g.rot + 4) % 4;
        const [vx, vy] = rotPoint(dir, g.x - c.x, g.y - c.y);
        x = c.x + vx; y = c.y + vy;
      }
      return { gid: g.id, table: tableId, x: x - src.x0 + tx, y: y - src.y0 + ty, rot };
    });
    for (const it of items) Object.assign(C.group(it.gid), { table: it.table, x: it.x, y: it.y, rot: it.rot });
    for (const id of ids) this.selection.delete(id);
    this.groupsChanged();
    C.send({ t: 'place', items, snap: false, release: true });
    const t = C.table(tableId);
    toast(`Перенесено на «${t.name}»: ${gs.reduce((a, g) => a + g.pieces.length, 0)} шт.`, 'info', 1500);
  }

  async newTableFromSelection(parent = null) {
    const C = this.client;
    const ids = this.targets();
    const base = parent || (this.activeView || this.mainView).table;
    const res = await openTableEditor(this, { name: 'Мини-стол ' + (C.state.tables.length), parent: base, color: '#4a7bd0', marker: 'none' }, true);
    if (!res) return;
    const r = await C.request({ t: 'tableCreate', table: res }, 'tableCreated');
    if (!r?.id) return;
    if (ids.length) this.sendToTable(ids, r.id);
    if (res.openWindow !== false) this.openWindow(r.id);
  }

  pour(count) {
    const C = this.client;
    const v = this.mainView;
    if (!C.boxCount()) { toast('Коробка пуста', 'info'); return; }
    C.send({ t: 'pour', count, table: v.table, x: v.cam.x, y: v.cam.y });
  }

  async autoSort(mode, param) {
    const C = this.client;
    const v = this.activeView || this.mainView;
    const plan = await planSort(C, this, v.table, mode, param);
    if (!plan) return;
    if (plan.skipped) toast(`Перевёрнутые рубашкой вверх (${plan.skipped}) не сортировались — переверни их`, 'warn', 4000);
    if (!plan.items.length) { toast('Нечего сортировать: нужны отдельные кусочки лицом вверх', 'info'); return; }
    this.selection.clear();
    const r = await C.request({ t: 'batch', tables: plan.tables, items: plan.items }, 'batchDone');
    sfx.pour(40);
    toast(`Разложено по ${plan.tables.length} мини-столам`, 'info');
    this.panel.open(true);
    if (r?.map && plan.openFirst) {
      // откроем созданные столы окнами
      const ids = plan.tables.map((t) => r.map[t.tmp]).filter(Boolean);
      const show = ids.slice(0, 6);
      show.forEach((id, i) => this.openWindow(id, { tile: { i, n: show.length } }));
    }
  }

  sortMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 4, this.sortItems());
  }

  sortItems() {
    return [
      { icon: '▦', label: 'Разложить все отдельные кусочки', key: 'Shift+S', action: () => this.spreadAllLoose() },
      { icon: '⇲', label: 'Разложить выделенные', key: 'S', action: () => this.spread(this.targets()), disabled: !this.targets().length },
      { icon: '◎', label: 'Собрать выделенные в кучку под курсор', key: 'G', action: () => this.gather(this.targets()), disabled: !this.targets().length },
      '-',
      { icon: '▭', label: 'Авто: края и середина', action: () => this.autoSort('edges') },
      { icon: '🎨', label: 'Авто: по цвету', sub: [3, 4, 5, 6, 8].map((k) => ({ label: `${k} групп`, action: () => this.autoSort('color', k) })) },
      { icon: '✣', label: 'Авто: по форме (кол-во ушек)', action: () => this.autoSort('shape') },
      '-',
      { icon: '⟲', label: 'Перевернуть все лицом вверх', action: () => this.client.send({ t: 'options', patch: { flipAllUp: true } }) },
    ];
  }

  openContextMenu(v, e) {
    const C = this.client;
    const w = v.toWorld(e.clientX, e.clientY);
    const hit = v.hitTest(w.x, w.y);
    const tablesSub = C.tableOrder().filter(({ t }) => t.id !== v.table).map(({ t, depth }, i) => ({
      icon: '', label: '\u00a0\u00a0'.repeat(depth) + t.name, action: () => this.sendToTable(this.targets(), t.id),
    }));
    if (hit) {
      if (!this.selection.has(hit.g.id)) { this.selection.clear(); if (!hit.g.locked) this.selection.add(hit.g.id); }
      this.hover = { view: v, g: hit.g, pid: hit.pid };
      this.dirty();
      const ids = this.targets();
      const n = ids.length;
      contextMenu(e.clientX, e.clientY, [
        { icon: '↻', label: 'Повернуть по часовой', key: 'E', action: () => this.rotate(ids, 1), disabled: !C.state.options.rotation || hit.g.locked },
        { icon: '↺', label: 'Повернуть против', key: 'Q', action: () => this.rotate(ids, -1), disabled: !C.state.options.rotation || hit.g.locked },
        { icon: '⇋', label: hit.g.flipped ? 'Перевернуть лицом вверх' : 'Перевернуть', key: 'F', action: () => this.flip(ids.length ? ids : [hit.g.id]), disabled: hit.g.pieces.length > 1 || hit.g.locked },
        { icon: hit.g.locked ? '🔓' : '🔒', label: hit.g.locked ? 'Открепить' : 'Закрепить на месте', key: 'L', action: () => this.toggleLock(hit.g.locked ? [hit.g.id] : ids) },
        '-',
        { icon: '➜', label: `Отправить на стол (${n})`, sub: tablesSub.length ? tablesSub : [{ label: 'Нет других столов', disabled: true }], disabled: !n },
        { icon: '＋', label: 'Новый мини-стол из выделенного', key: 'N', action: () => this.newTableFromSelection(), disabled: !n },
        '-',
        { icon: '⇲', label: 'Разложить выделенные', key: 'S', action: () => this.spread(ids), disabled: n < 2 },
        { icon: '◎', label: 'Собрать в кучку', key: 'G', action: () => this.gather(ids), disabled: n < 2 },
      ]);
    } else {
      const box = C.boxCount();
      const handful = getSettings().handful;
      contextMenu(e.clientX, e.clientY, [
        box ? { icon: '📦', label: `Высыпать горсть сюда (${Math.min(handful, box)})`, action: () => C.send({ t: 'pour', count: handful, table: v.table, x: w.x, y: w.y }) } : null,
        box ? { icon: '📦', label: `Высыпать всё сюда (${box})`, action: () => C.send({ t: 'pour', count: box, table: v.table, x: w.x, y: w.y }) } : null,
        box ? '-' : null,
        { icon: '⬚', label: 'Выделить всё на столе', key: 'Ctrl+A', action: () => this.selectAll(v) },
        { icon: '＋', label: 'Новый мини-стол', key: 'N', action: () => this.newTableFromSelection(v.table) },
        { icon: '⤢', label: 'Показать всё', key: 'Home', action: () => v.fitAll() },
        '-',
        ...this.sortItems(),
      ]);
    }
  }

  // ======================= клавиатура =======================
  bindKeys() {
    this.onKeyDown = (e) => this.keyDown(e);
    this.onKeyUp = (e) => { if (e.code === 'Space') { this.spaceDown = false; } };
    this.onBlur = () => { this.spaceDown = false; };
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onBlur);
  }

  keyDown(e) {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || document.querySelector('.modal-back')) return;
    const C = this.client;
    const v = this.activeView || this.mainView;
    const code = e.code;
    const ctrl = e.ctrlKey || e.metaKey;
    let handled = true;
    if (code === 'Space') { this.spaceDown = true; }
    else if (code === 'KeyQ') this.rotate(this.targets(), -1);
    else if (code === 'KeyE') this.rotate(this.targets(), 1);
    else if (code === 'KeyR') this.rotate(this.targets(), e.shiftKey ? -1 : 1);
    else if (code === 'KeyF') this.flip(this.targets());
    else if (code === 'KeyL') this.toggleLock(this.targets());
    else if (code === 'KeyA' && ctrl) this.selectAll(v);
    else if (code === 'Escape') { this.selection.clear(); closeMenu(); this.dirty(); }
    else if (code === 'KeyG') this.gather(this.targets());
    else if (code === 'KeyS' && e.shiftKey && !ctrl) this.spreadAllLoose(v);
    else if (code === 'KeyS' && !ctrl) this.spread(this.targets(), v);
    else if (code === 'KeyN') this.newTableFromSelection();
    else if (code === 'KeyP') this.preview.toggle();
    else if (code === 'KeyB') this.toggleEdges();
    else if (code === 'KeyO') this.toggleGhost();
    else if (code === 'Tab') this.panel.toggle();
    else if (code === 'Home' || (code === 'Digit0' && !e.altKey)) v.fitAll();
    else if (code === 'Backspace') { const t = C.table(this.mainView.table); if (t?.parent) this.showTable(t.parent); }
    else if (code === 'Enter') this.chat.focus();
    else if (code === 'F1' || (e.key === '?')) openHelp();
    else if (code === 'F11') window.api.toggleFullscreen();
    else if (code === 'KeyH' && !ctrl) this.pour(getSettings().handful);
    else if (/^Digit[1-9]$/.test(code)) {
      const n = +code.slice(5);
      const order = C.tableOrder();
      const entry = order[n];
      if (!entry) { handled = true; }
      else if (e.altKey) this.sendToTable(this.targets(), entry.t.id);
      else if (e.shiftKey) this.openWindow(entry.t.id);
      else this.showTable(entry.t.id);
    } else if (code === 'Digit0' && e.altKey) this.sendToTable(this.targets(), MAIN_TABLE);
    else if (code.startsWith('Arrow')) {
      const step = 120 / v.cam.zoom;
      if (code === 'ArrowLeft') v.cam.x -= step;
      if (code === 'ArrowRight') v.cam.x += step;
      if (code === 'ArrowUp') v.cam.y -= step;
      if (code === 'ArrowDown') v.cam.y += step;
      this.dirty();
    } else if (code === 'Equal' || code === 'NumpadAdd') v.zoomAt(v.bounds.left + v.w / 2, v.bounds.top + v.h / 2, 1.25);
    else if (code === 'Minus' || code === 'NumpadSubtract') v.zoomAt(v.bounds.left + v.w / 2, v.bounds.top + v.h / 2, 0.8);
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }

  toggleEdges() {
    this.edgesOnly = !this.edgesOnly;
    setSettings({ edgeHighlight: this.edgesOnly });
    this.btnEdges.classList.toggle('on', this.edgesOnly);
    this.dirty();
  }

  toggleGhost() {
    this.ghost = !this.ghost;
    this.btnGhost.classList.toggle('on', this.ghost);
    if (this.ghost && !this.largestGroup(this.mainView.table)) toast('Подложка появится, когда соберёшь хотя бы 2 кусочка вместе', 'info', 2500);
    this.dirty();
  }

  // ======================= столы и окна =======================
  showTable(id) {
    const C = this.client;
    if (!C.table(id)) return;
    this.cams.set(this.mainView.table, { ...this.mainView.cam });
    this.mainView.setTable(id);
    const cam = this.cams.get(id);
    if (cam) this.mainView.cam = { ...cam };
    else this.mainView.fitAll();
    this.updateCrumbs();
    this.panel.render();
    this.updateBox();
  }

  openWindow(id, opts = {}) {
    if (id === this.mainView.table && !opts.force) { toast('Этот стол уже открыт на весь экран', 'info', 1500); return; }
    let w = this.windows.get(id);
    if (w) { w.focus(); return w; }
    w = new TableWindow(this, id, opts);
    this.windows.set(id, w);
    this.windowLayer.append(w.root);
    w.init();
    this.panel.render();
    return w;
  }

  closeWindow(id) {
    const w = this.windows.get(id);
    if (!w) return;
    this.windows.delete(id);
    this.removeView(w.view);
    w.root.remove();
    this.panel.render();
  }

  updateCrumbs() {
    const C = this.client;
    this.crumbs.innerHTML = '';
    const path = C.tablePath(this.mainView.table);
    path.forEach((t, i) => {
      if (i) this.crumbs.append(el('span', { class: 'crumb-sep' }, '›'));
      this.crumbs.append(el('span', { class: 'crumb' + (i === path.length - 1 ? ' cur' : ''), onclick: () => this.showTable(t.id) },
        el('span', { class: 'dot', style: { background: t.color } }), t.name));
    });
  }

  updatePlayers() {
    const C = this.client;
    this.playersEl.innerHTML = '';
    for (const p of C.players) {
      this.playersEl.append(el('div', { class: 'avatar', style: { background: p.color }, title: p.name + (p.host ? ' (хозяин)' : '') + (p.id === C.you ? ' — это ты' : '') }, p.name.slice(0, 1).toUpperCase()));
    }
    this.chat.root.classList.toggle('solo', C.players.length < 2);
  }

  updateTopbar() {
    const C = this.client;
    if (!this.progressEl) return;
    const p = C.progress();
    const placed = C.geo.count - Object.keys(C.state.groups).length;
    this.progressEl.innerHTML = '';
    this.progressEl.append(
      el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (p * 100).toFixed(1) + '%' } })),
      el('span', {}, `${(p * 100).toFixed(1)}%  ·  ${C.geo.count} шт.`),
    );
    this.progressEl.title = `Соединений: ${placed} из ${C.geo.count - 1}`;
    const st = C.state.stats;
    this.timeEl.textContent = '⏱ ' + fmtTime(st.activeMs || 0);
  }

  updateBox() {
    const C = this.client;
    const inBox = C.boxCount();
    const onTables = C.geo.count - inBox;
    this.panel?.scheduleRender();
    const ov = this.boxOverlay;
    if (inBox && onTables === 0 && this.mainView.table === MAIN_TABLE) {
      if (ov.classList.contains('hidden') || ov.dataset.state !== (this.boxOpened ? 'open' : 'closed')) this.renderBox();
      ov.classList.remove('hidden');
    } else {
      ov.classList.add('hidden');
    }
  }

  renderBox() {
    const C = this.client;
    const ov = this.boxOverlay;
    ov.innerHTML = '';
    ov.dataset.state = this.boxOpened ? 'open' : 'closed';
    const lid = el('div', { class: 'box-lid' },
      el('img', { src: C.imageUrl, draggable: 'false' }),
      el('div', { class: 'box-label' }, el('div', { class: 'box-name' }, C.state.name), el('div', { class: 'box-count' }, `${C.geo.count} кусочков`)));
    const box = el('div', { class: 'box3d' + (this.boxOpened ? ' opened' : '') },
      el('div', { class: 'box-bottom' }, el('div', { class: 'bag' }, el('div', { class: 'bag-shine' }))),
      lid);
    const actions = el('div', { class: 'box-actions' });
    if (!this.boxOpened) {
      actions.append(el('button', { class: 'btn primary big', onclick: () => { this.boxOpened = true; sfx.open(); this.renderBox(); } }, 'Открыть коробку'));
    } else {
      const h = getSettings().handful;
      actions.append(
        el('button', { class: 'btn primary big', onclick: () => this.pour(C.boxCount()) }, 'Высыпать пакет на стол'),
        el('button', { class: 'btn big', onclick: () => this.pour(h) }, `Высыпать горсть (${Math.min(h, C.boxCount())})`),
      );
    }
    ov.append(box, actions,
      el('div', { class: 'box-hint' }, this.boxOpened ? 'Остаток кусочков всегда можно досыпать из коробки в панели слева (Tab)' : 'Внутри — пакет с перемешанными кусочками'));
  }

  // ======================= сохранение раскладки =======================
  saveLayout() {
    const data = {
      mainTable: this.mainView?.table,
      cams: Object.fromEntries([...this.cams, [this.mainView?.table, this.mainView?.cam]].filter(([k]) => k)),
      windows: [...this.windows.values()].map((w) => w.serialize()),
      preview: this.preview?.serialize(),
      panelOpen: this.panel?.isOpen,
      boxOpened: this.boxOpened,
    };
    this.local.set(data);
  }

  restoreLayout() {
    const d = this.local.get();
    const C = this.client;
    this.boxOpened = !!d.boxOpened;
    if (d.cams) for (const [k, v] of Object.entries(d.cams)) if (v) this.cams.set(k, v);
    if (d.mainTable && C.table(d.mainTable)) this.showTable(d.mainTable);
    else if (this.cams.get(MAIN_TABLE)) this.mainView.cam = { ...this.cams.get(MAIN_TABLE) };
    else if (C.tableBounds(MAIN_TABLE)) this.mainView.fitAll();
    for (const w of d.windows || []) if (C.table(w.table) && w.table !== this.mainView.table) this.openWindow(w.table, { layout: w });
    if (d.preview) this.preview.restore(d.preview);
    if (d.panelOpen) this.panel.open(true);
    this.saveTimer = setInterval(() => this.saveLayout(), 5000);
    this.unsub.push(() => clearInterval(this.saveTimer));
  }

  async renameRoom() {
    const name = await promptBox('Название комнаты', this.client.state.name);
    if (name && name.trim()) this.client.send({ t: 'rename', name: name.trim() });
  }

  async exit(force = false) {
    if (!force && this.client.isHost && this.client.players.length > 1) {
      if (!(await confirmBox('В комнате есть другие игроки. Если выйти, комната закроется и у них тоже. Выйти?', 'Выйти'))) return;
    }
    this.onExit?.();
  }
}
