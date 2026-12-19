// Игровой экран: столы, мышь, хоткеи, сеть

import { rotPoint } from '../../shared/geometry.js';
import { MAIN_TABLE } from './client.js';
import { View } from './view.js';
import { buildSprites } from './sprites.js';
import { el, toast, contextMenu, closeMenu, fmtTime, promptBox, confirmBox } from './ui.js';
import { getSettings, setSettings, roomLocal, onSettings, SPRITE_KEYS } from './settings.js';
import { sfx } from './sound.js';
import { SidePanel, TableWindow, PreviewWindow } from './panels.js';
import { ChatBox, openInvite, openStats, openRoomSettings, openHelp, showComplete, openTableEditor, openSettings } from './dialogs.js';
import { planSort, planSpread, planGrid, relaxApart } from './sorting.js';
import { BoxOverlay } from './box.js';
import { iconSvg } from './icons.js';

const DRAG_SEND_MS = 45;
const CURSOR_SEND_MS = 60;
const SECTION_KEYS = ['KeyQ', 'KeyW', 'KeyE', 'KeyA', 'KeyS', 'KeyD', 'KeyZ', 'KeyX', 'KeyC'];

export class Game {
  constructor(client, { onExit }) {
    this.client = client;
    this.onExit = onExit;
    this.selection = new Set();
    this.hover = null;
    this.drag = null;
    this.pan = null;
    this.rectView = null;
    this.anims = new Map();
    this.ghost = false;
    this.edgesOnly = !!getSettings().edgeHighlight;
    this.views = [];
    this.windows = new Map();
    this.cams = new Map();
    this.sortedCache = new Map();
    this.undoStack = [];
    this.isDirty = true;
    this.lastPointer = { x: 0, y: 0 };
    this.activeView = null;
    this.lastDragSend = 0;
    this.lastCursorSend = 0;
    this.spriteVersion = 0;
    this.unsub = [];
    this.local = roomLocal((client.isHost ? '' : 'guest:') + client.state.id);
  }

  get opt() { return this.client.state.options; }

  async start(root) {
    this.root = root;
    root.innerHTML = '';
    const loading = el('div', { class: 'loading' }, el('div', { class: 'loading-title' }, 'Нарезаю кусочки…'), el('div', { class: 'bar' }, el('div', { class: 'bar-fill' })));
    root.append(loading);
    this.art = await this.makeSprites((p) => { loading.querySelector('.bar-fill').style.width = Math.round(p * 100) + '%'; });
    loading.remove();
    this.buildDom();
    this.bindClient();
    this.bindKeys();
    this.restoreLayout();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
    this.timer = setInterval(() => this.updateTopbar(), 1000);
    this.unsub.push(onSettings((S, patch) => this.onSettingsChanged(patch)));
    this.updateBox();
    this.updateTopbar();
    this.applyRestrictions();
  }

  makeSprites(onProgress) {
    const S = getSettings();
    const C = this.client;
    const backs = !!C.state.options.flip || Object.values(C.state.groups).some((g) => g.flipped);
    return buildSprites(C.geo, C.image, {
      pieceShadow: S.pieceShadow, pieceBevel: S.pieceBevel, lightAngle: S.lightAngle, outline: S.outline, quality: S.quality, mipmaps: S.mipmaps,
      backs, backColor: S.backColor, backPattern: S.backPattern,
    }, onProgress);
  }

  onSettingsChanged(patch) {
    this.sceneChanged();
    if (Object.keys(patch).some((k) => SPRITE_KEYS.includes(k))) {
      clearTimeout(this.spriteTimer);
      this.spriteTimer = setTimeout(async () => {
        const v = ++this.spriteVersion;
        const art = await this.makeSprites();
        if (v === this.spriteVersion) { this.art = art; this.box?.redrawBag(); this.sceneChanged(); }
      }, 450);
    }
    if ('showUserList' in patch || 'showChat' in patch) this.updatePlayers();
    if ('showTimer' in patch || 'showProgress' in patch) this.updateTopbar();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    clearInterval(this.timer);
    this.saveLayout();
    for (const u of this.unsub) u();
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('pointermove', this.onWinMove, true);
    window.removeEventListener('pointerup', this.onWinUp, true);
    for (const v of this.views) v.destroy();
    closeMenu();
    this.root.innerHTML = '';
  }

  // ======================= DOM =======================
  buildDom() {
    const C = this.client;
    this.workspace = el('div', { class: 'workspace' });
    this.mainHost = el('div', { class: 'main-view' });
    this.windowLayer = el('div', { class: 'window-layer' });
    this.box = new BoxOverlay(this);
    this.topbar = el('div', { class: 'hud' });
    this.workspace.append(this.mainHost, this.box.root, this.windowLayer, this.topbar);
    this.root.append(this.workspace);

    this.mainView = this.addView(new View(this, this.mainHost, MAIN_TABLE, { main: true }));
    this.mainView.fitBoard();

    this.panel = new SidePanel(this);
    this.workspace.append(this.panel.root);
    this.chat = new ChatBox(this);
    this.workspace.append(this.chat.root);
    this.preview = new PreviewWindow(this);
    this.windowLayer.append(this.preview.root);
    this.hint = el('div', { class: 'hold-hint hidden' });
    this.workspace.append(this.hint);

    const b = (ic, tip, onclick, cls = '') => el('button', { class: 'hud-btn ' + cls, 'data-tip': tip, onclick, html: iconSvg(ic, 19) });
    this.crumbs = el('div', { class: 'crumbs' });
    this.progressEl = el('div', { class: 'hud-progress' });
    this.timeEl = el('div', { class: 'hud-time' });
    this.playersEl = el('div', { class: 'hud-players' });
    this.btnEdges = b('edges', 'Только края (B)', () => this.toggleEdges());
    this.btnGhost = b('ghost', 'Подложка под собранной частью (O)', () => this.toggleGhost());
    this.btnPreview = b('image', 'Картинка-образец (R)', () => this.togglePreview());
    this.btnPanel = b('menu', 'Столы (Tab)', () => this.panel.toggle());

    this.topbar.append(
      el('div', { class: 'hud-pill hud-left' },
        this.btnPanel,
        el('div', { class: 'hud-room' },
          el('div', { class: 'tb-room-name', 'data-tip': 'Переименовать', onclick: () => this.renameRoom() }, C.state.name),
          this.crumbs)),
      el('div', { class: 'hud-pill hud-center' }, this.progressEl, this.timeEl),
      el('div', { class: 'hud-pill hud-right' },
        this.btnPreview, this.btnEdges, this.btnGhost,
        b('layout', 'Раскладка и сортировка', (e) => this.sortMenu(e.currentTarget)),
        el('span', { class: 'hud-sep' }),
        this.playersEl,
        b('wifi', C.isHost ? 'Пригласить друга' : 'Сеть', () => openInvite(this)),
        b('chart', 'Статистика', () => openStats(this)),
        b('palette', 'Внешний вид и настройки', () => openSettings(this)),
        b('sliders', 'Правила комнаты', () => openRoomSettings(this)),
        b('help', 'Управление (F1)', () => openHelp()),
        el('span', { class: 'hud-sep' }),
        b('expand', 'Полный экран (F11)', () => window.api.toggleFullscreen()),
        b('exit', 'Выйти в список комнат', () => this.exit(), 'exit')),
    );

    // зум внизу слева
    this.zoomEl = el('span', { class: 'zoom-val', 'data-tip': 'Весь стол (Home)', onclick: () => this.mainView.fitBoard() }, '100%');
    const zb = (ic, tip, fn) => el('button', { class: 'hud-btn small', 'data-tip': tip, onclick: fn, html: iconSvg(ic, 17) });
    this.workspace.append(el('div', { class: 'hud-pill hud-zoom' },
      zb('minus', 'Отдалить (−)', () => this.zoomBy(0.8)),
      this.zoomEl,
      zb('plus', 'Приблизить (+)', () => this.zoomBy(1.25)),
      el('span', { class: 'hud-sep' }),
      zb('home', 'Весь стол (Home)', () => this.mainView.fitBoard()),
      zb('focus', 'Все кусочки (End)', () => this.mainView.fitAll()),
      zb('undo', 'Отменить (Ctrl+Z)', () => this.undo())));

    this.updateCrumbs();
    this.updatePlayers();
    this.btnEdges.classList.toggle('on', this.edgesOnly);
  }

  zoomBy(f) {
    const v = this.mainView;
    v.updateBounds();
    v.zoomAt(v.bounds.left + v.w / 2, v.bounds.top + v.h / 2, f);
  }

  updateZoomLabel() {
    const v = this.mainView;
    if (!v || !this.zoomEl) return;
    const B = this.client.board;
    const fit = Math.min(v.w / (B.x1 - B.x0), v.h / (B.y1 - B.y0)) * 0.96;
    const t = Math.round((v.cam.zoom / fit) * 100) + '%';
    if (this.zoomEl.textContent !== t) this.zoomEl.textContent = t;
  }

  applyRestrictions() {
    this.btnPreview.style.display = this.opt.noPreview ? 'none' : '';
    if (this.opt.noPreview && this.preview.isOpen()) this.preview.toggle();
  }

  addView(v) { this.views.push(v); this.attachInput(v); return v; }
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
      const from = this.box.pourOrigin() || { x: m.from.x, y: m.from.y - (C.board.y1 - C.board.y0) * 0.3 };
      for (const g of m.upd) {
        const c = C.groupCenter(g);
        this.anims.set(g.id, {
          fx: g.x + (from.x + (Math.random() - 0.5) * 60 - c.x),
          fy: g.y + (from.y + (Math.random() - 0.5) * 60 - c.y),
          t0: now + Math.random() * 500, dur: 420 + Math.random() * 320,
        });
      }
      sfx.pour(m.upd.length);
      this.sceneChanged();
    });
    on('grabbed', (m) => {
      if (m.denied?.length && this.drag) {
        this.drag.items = this.drag.items.filter((it) => !m.denied.includes(it.gid));
        this.drag.ids = new Set(this.drag.items.map((i) => i.gid));
        if (!this.drag.items.length) this.endDrag(false);
        toast('Этот кусочек сейчас держит другой игрок', 'warn', 1800);
        this.sceneChanged();
      }
    });
    on('snap', () => sfx.snap());
    on('drag', () => this.dirty());
    on('cursor', () => this.dirty());
    on('tables', () => {
      this.groupsChanged();
      for (const [tid] of this.windows) if (!C.table(tid)) this.closeWindow(tid);
      if (!C.table(this.mainView.table)) this.showTable(MAIN_TABLE);
      this.panel.render();
      this.updateCrumbs();
      for (const w of this.windows.values()) w.updateHeader();
    });
    on('options', async () => {
      this.sceneChanged(); this.applyRestrictions(); this.updateBox();
      if (this.client.state.options.flip && !this.art.backLevels) { this.art = await this.makeSprites(); this.sceneChanged(); }
    });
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
    this.sortedCache.clear();
    this.panel?.scheduleRender();
    this.sceneChanged();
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
  // dirty — перерисовать только верхний слой (курсор, выделение, перенос)
  // sceneChanged — изменилось само расположение кусочков, нужно перерисовать и нижний слой
  dirty() { this.isDirty = true; }
  sceneChanged() { this.sceneVersion = (this.sceneVersion || 0) + 1; this.isDirty = true; }

  loop(now) {
    this.raf = requestAnimationFrame(this.loop);
    const S = getSettings();
    const animating = this.anims.size > 0 || this.client.remoteDrags.size > 0 || (S.selectPulse && this.selection.size > 0);
    if (!this.isDirty && !animating) return;
    this.isDirty = false;
    for (const [gid, a] of this.anims) if (now > a.t0 + a.dur) { this.anims.delete(gid); this.sceneVersion++; }
    for (const v of this.views) v.render(now);
    this.updateZoomLabel();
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

  isDraggingLocal(gid) { return !!this.drag && this.drag.ids.has(gid); }

  dragPose(it, view, D = this.drag) {
    const w = view.toWorld(D.cx, D.cy);
    return { x: w.x + it.offX, y: w.y + it.offY, rot: it.rot, table: view.table };
  }

  viewFor(table) {
    if (this.mainView.table === table) return this.mainView;
    return this.windows.get(table)?.view || null;
  }

  viewAt(cx, cy) {
    const e = document.elementFromPoint(cx, cy);
    if (!e) return null;
    for (const v of this.views) if (e === v.canvas) return v;
    return null;
  }

  // ======================= мышь =======================
  attachInput(v) {
    const c = v.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(v, e));
    c.addEventListener('pointermove', (e) => this.onHoverMove(v, e));
    c.addEventListener('pointerleave', () => { if (this.hover?.view === v) { this.hover = null; this.dirty(); } });
    c.addEventListener('wheel', (e) => this.onWheel(v, e), { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('auxclick', (e) => e.preventDefault());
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
    if (this.drag || this.pan || this.rectView) return;
    v.updateBounds();
    const w = v.toWorld(e.clientX, e.clientY);
    const hit = v.hitTest(w.x, w.y);
    const prev = this.hover?.g?.id;
    this.hover = hit ? { view: v, g: hit.g, pid: hit.pid } : null;
    v.canvas.style.cursor = hit ? (hit.g.locked ? 'not-allowed' : (hit.g.flipped ? 'pointer' : 'grab')) : 'default';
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
    const C = this.client;

    // поворот кнопками мыши, пока кусочек в руке
    if (this.drag && e.button === 2) {
      if (this.opt.rotation && S.rotateWithClicks) this.rotateDrag(e.shiftKey ? -1 : 1);
      return;
    }
    if (this.drag && this.drag.clickMode && e.button === 0) {
      // режим «клик — взять, клик — положить»: этот клик кладёт
      this.drag.overView = this.viewAt(e.clientX, e.clientY) || v;
      this.finishDrag(this.drag);
      return;
    }
    if (e.button === 1) { this.startPan(v, e); return; }
    if (e.button === 2) { this.pan = { view: v, sx: e.clientX, sy: e.clientY, cam: { ...v.cam }, moved: false, right: true }; return; }
    if (e.button !== 0) return;

    const hit = v.hitTest(w.x, w.y);
    if (hit) {
      const g = hit.g;
      const inSel = this.selection.has(g.id);
      const group = inSel ? [...this.selection].filter((id) => C.group(id)?.table === v.table) : [g.id];
      if (e.ctrlKey || e.metaKey) { this.toggleLock(inSel ? [...this.selection] : [g.id]); return; }
      if (e.altKey) { this.flip(group); return; }
      if (!g.locked) {
        if (e.shiftKey && !this.opt.noMultiSelect) {
          if (inSel) this.selection.delete(g.id); else this.selection.add(g.id);
          this.dirty();
          return;
        }
        if (!inSel && this.selection.size) this.selection.clear();
        this.startDrag(v, e, group, w, g);
        return;
      }
    }
    // пустое место (или закреплённый кусочек)
    const rectAllowed = !this.opt.noRectSelect && !this.opt.noMultiSelect;
    const wantRect = rectAllowed && (S.emptyDrag === 'select' || e.shiftKey);
    if (wantRect) {
      const add = e.shiftKey;
      v.rect = { x0: w.x, y0: w.y, x1: w.x, y1: w.y };
      if (!add) this.selection.clear();
      this.rectView = v;
      this.dirty();
    } else {
      if (this.selection.size) { this.selection.clear(); this.dirty(); }
      this.startPan(v, e);
    }
  }

  startPan(v, e) {
    this.pan = { view: v, sx: e.clientX, sy: e.clientY, cam: { ...v.cam }, moved: false };
    v.canvas.style.cursor = 'grabbing';
  }

  startDrag(v, e, ids, w, pressed) {
    const C = this.client;
    const items = [];
    for (const id of ids) {
      const g = C.group(id);
      if (!g || g.locked || (g.heldBy && g.heldBy !== C.you)) continue;
      items.push({ gid: id, offX: g.x - w.x, offY: g.y - w.y, rot: g.rot, before: { gid: id, table: g.table, x: g.x, y: g.y, rot: g.rot, n: g.pieces.length } });
    }
    if (!items.length) return;
    this.drag = {
      sourceView: v, items, ids: new Set(items.map((i) => i.gid)),
      cx: e.clientX, cy: e.clientY, sx: e.clientX, sy: e.clientY,
      overView: v, overPanel: null, moved: false, pressed, clickMode: false,
    };
    C.request({ t: 'grab', gids: items.map((i) => i.gid) }, 'grabbed');
    v.canvas.style.cursor = 'grabbing';
    sfx.pick();
    this.sceneChanged();
  }

  onMove(e) {
    this.lastPointer = { x: e.clientX, y: e.clientY };
    if (this.pan) {
      const p = this.pan, dx = e.clientX - p.sx, dy = e.clientY - p.sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) p.moved = true;
      if (p.moved) {
        p.view.cam.x = p.cam.x - dx / p.view.cam.zoom;
        p.view.cam.y = p.cam.y - dy / p.view.cam.zoom;
        p.view.clampCam();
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
    if (Math.abs(D.cx - D.sx) + Math.abs(D.cy - D.sy) > 3) D.moved = true;
    for (const v of this.views) v.updateBounds();
    const over = this.viewAt(e.clientX, e.clientY);
    D.overView = over;
    D.overPanel = over ? null : this.panel.tableAt(e.clientX, e.clientY);
    this.panel.highlightDrop(D.overPanel);
    this.dirty();
    this.sendDrag();
  }

  sendDrag() {
    const D = this.drag, over = D?.overView;
    const now = performance.now();
    if (!over || this.client.players.length < 2 || now - this.lastDragSend < DRAG_SEND_MS) return;
    this.lastDragSend = now;
    this.client.send({
      t: 'drag', table: over.table,
      poses: D.items.map((it) => { const p = this.dragPose(it, over); return [it.gid, Math.round(p.x), Math.round(p.y), p.rot]; }),
    });
    const w = over.toWorld(D.cx, D.cy);
    this.client.send({ t: 'cursor', table: over.table, x: Math.round(w.x), y: Math.round(w.y) });
  }

  onUp(e) {
    const S = getSettings();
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
    if (!D || D.clickMode || e.button !== 0) return;
    if (!D.moved) {
      const g = D.pressed && this.client.group(D.pressed.id);
      // клик по кусочку рубашкой вверх — перевернуть
      if (g && g.flipped && g.pieces.length === 1) {
        this.endDrag(true);
        this.flip([g.id]);
        return;
      }
      if (S.pickMode === 'click') {
        D.clickMode = true;
        this.showHint('Кусочек в руке: клик — положить, ПКМ или ← → — повернуть, Esc — вернуть на место');
        return;
      }
      const rotated = D.items.some((it) => this.client.group(it.gid)?.rot !== it.rot);
      if (rotated) this.finishDrag(D); else this.endDrag(true);
      return;
    }
    this.finishDrag(D);
  }

  finishDrag(D) {
    const C = this.client;
    this.drag = null;
    this.hideHint();
    this.panel.highlightDrop(null);
    D.sourceView.canvas.style.cursor = 'grab';
    const gids = D.items.map((i) => i.gid);
    if (D.overView) this.commitDrag(D, D.overView);
    else if (D.overPanel) this.sendToTable(gids, D.overPanel, D.items);
    else C.send({ t: 'release', gids });
    sfx.drop();
    this.sceneChanged();
  }

  // отменить перенос: кусочки остаются, где были
  endDrag(release = true) {
    const D = this.drag;
    if (!D) return;
    this.drag = null;
    this.hideHint();
    this.panel.highlightDrop(null);
    if (release) this.client.send({ t: 'release', gids: D.items.map((i) => i.gid) });
    this.sceneChanged();
  }

  commitDrag(D, view) {
    const C = this.client;
    const items = D.items.map((it) => {
      const p = this.dragPose(it, view, D);
      const g = C.group(it.gid);
      if (g) { Object.assign(g, { x: p.x, y: p.y, rot: p.rot, table: view.table }); C.clampGroup(g); }
      return { gid: it.gid, table: view.table, x: g ? g.x : p.x, y: g ? g.y : p.y, rot: p.rot };
    });
    this.pushUndo({ kind: 'place', before: D.items.map((i) => i.before) });
    this.groupsChanged();
    C.send({ t: 'place', items, snap: true, release: true });
  }

  onWheel(v, e) {
    e.preventDefault();
    const C = this.client;
    const S = getSettings();
    const d = e.deltaY || e.deltaX; // Shift+колесо на Windows даёт deltaX
    if (!this.drag && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      const ids = [...this.selection].filter((id) => C.group(id)?.table === v.table && !C.group(id).locked);
      if (ids.length > 1) {
        if (e.shiftKey) this.spreadRelax(ids, d < 0 ? 1.1 : 1 / 1.1);
        else this.spreadBy(ids, d < 0 ? 1.12 : 1 / 1.12);
        return;
      }
    }
    let factor = Math.pow(1.0018, -d * (e.deltaMode === 1 ? 30 : 1) * S.zoomSpeed);
    if (S.invertZoom) factor = 1 / factor;
    v.zoomAt(e.clientX, e.clientY, factor);
    if (this.drag) this.sendDrag();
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
    this.sendDrag();
  }

  showHint(text) { this.hint.textContent = text; this.hint.classList.remove('hidden'); }
  hideHint() { this.hint.classList.add('hidden'); }

  // ======================= действия =======================
  targets() {
    const C = this.client;
    let ids = [...this.selection].filter((id) => C.group(id) && !C.group(id).locked);
    if (!ids.length && this.hover?.g && C.group(this.hover.g.id) && !C.group(this.hover.g.id).locked) ids = [this.hover.g.id];
    return ids;
  }

  pointerWorld(v = this.activeView || this.mainView) {
    v.updateBounds();
    if (!v.contains(this.lastPointer.x, this.lastPointer.y)) return { x: v.cam.x, y: v.cam.y };
    return v.toWorld(this.lastPointer.x, this.lastPointer.y);
  }

  snapshotOf(ids) {
    return ids.map((id) => this.client.group(id)).filter(Boolean).map((g) => ({ gid: g.id, table: g.table, x: g.x, y: g.y, rot: g.rot, n: g.pieces.length }));
  }

  // применить позиции локально + отправить
  applyPlace(items, { snap = false, undo = true } = {}) {
    const C = this.client;
    if (!items.length) return;
    if (undo) this.pushUndo({ kind: 'place', before: this.snapshotOf(items.map((i) => i.gid)) });
    for (const it of items) {
      const g = C.group(it.gid);
      if (!g) continue;
      Object.assign(g, { x: it.x, y: it.y });
      if (it.rot !== undefined) g.rot = it.rot;
      if (it.table) g.table = it.table;
      C.clampGroup(g);
      it.x = g.x; it.y = g.y;
    }
    this.groupsChanged();
    C.send({ t: 'place', items, snap });
  }

  rotate(ids, dir) {
    if (!this.opt.rotation) { toast('Поворот выключен в правилах комнаты', 'info', 1500); return; }
    if (this.drag) { this.rotateDrag(dir); return; }
    const C = this.client;
    const items = [];
    for (const id of ids) {
      const g = C.group(id);
      if (!g || g.locked) continue;
      const c = C.groupCenter(g);
      const [vx, vy] = rotPoint(dir, g.x - c.x, g.y - c.y);
      items.push({ gid: id, x: c.x + vx, y: c.y + vy, rot: (((g.rot + dir) % 4) + 4) % 4 });
    }
    this.applyPlace(items, { snap: true });
    if (items.length) sfx.rotate();
  }

  flip(ids) {
    const C = this.client;
    const singles = ids.filter((id) => {
      const g = C.group(id);
      return g && g.pieces.length === 1 && !g.locked && (g.flipped || this.opt.flip);
    });
    if (!singles.length) {
      if (ids.length && !this.opt.flip) toast('Переворот выключен в правилах комнаты', 'info', 1500);
      return;
    }
    for (const id of singles) { const g = C.group(id); g.flipped = !g.flipped; }
    this.pushUndo({ kind: 'flip', gids: singles });
    C.send({ t: 'flip', gids: singles });
    sfx.flip();
    this.sceneChanged();
  }

  toggleLock(ids) {
    const C = this.client;
    if (this.opt.noLock) { toast('Закрепление запрещено правилами комнаты', 'info', 1500); return; }
    ids = ids.filter((id) => C.group(id));
    if (!ids.length) return;
    const lock = !ids.every((id) => C.group(id)?.locked);
    this.pushUndo({ kind: 'lock', gids: ids, locked: !lock });
    C.send({ t: 'lock', gids: ids, locked: lock });
    if (lock) for (const id of ids) this.selection.delete(id);
    sfx.rotate();
    toast(lock ? '🔒 Закреплено' : '🔓 Откреплено', 'info', 1000);
  }

  pushUndo(entry) {
    this.undoStack.push(entry);
    if (this.undoStack.length > 80) this.undoStack.shift();
  }

  undo() {
    const C = this.client;
    while (this.undoStack.length) {
      const u = this.undoStack.pop();
      if (u.kind === 'place') {
        const items = u.before.filter((b) => C.group(b.gid) && C.group(b.gid).pieces.length === b.n && !C.group(b.gid).locked)
          .map((b) => ({ gid: b.gid, table: b.table, x: b.x, y: b.y, rot: b.rot }));
        if (!items.length) continue;
        this.applyPlace(items, { undo: false });
      } else if (u.kind === 'flip') {
        const gids = u.gids.filter((id) => C.group(id));
        if (!gids.length) continue;
        for (const id of gids) C.group(id).flipped = !C.group(id).flipped;
        C.send({ t: 'flip', gids });
        this.sceneChanged();
      } else if (u.kind === 'lock') {
        const gids = u.gids.filter((id) => C.group(id));
        if (!gids.length) continue;
        C.send({ t: 'lock', gids, locked: u.locked });
      }
      sfx.rotate();
      toast('↶ Отменено', 'info', 900);
      this.dirty();
      return;
    }
    toast('Нечего отменять', 'info', 900);
  }

  // Ctrl+колесо: раздвинуть/сдвинуть выделенные
  spreadBy(ids, f) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked);
    if (gs.length < 2) return;
    const centers = gs.map((g) => C.groupCenter(g));
    const cx = centers.reduce((a, c) => a + c.x, 0) / gs.length, cy = centers.reduce((a, c) => a + c.y, 0) / gs.length;
    this.applyPlace(gs.map((g, i) => {
      const c = centers[i];
      return { gid: g.id, x: g.x + (cx + (c.x - cx) * f - c.x), y: g.y + (cy + (c.y - cy) * f - c.y) };
    }), { undo: !this.wheelUndoLock });
    this.lockWheelUndo();
  }

  // Shift+колесо: распластать кучу, чтобы кусочки не лежали друг на друге
  spreadRelax(ids, f) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked);
    if (gs.length < 2) return;
    this.applyPlace(relaxApart(C, gs, f), { undo: !this.wheelUndoLock });
    this.lockWheelUndo();
  }

  lockWheelUndo() {
    this.wheelUndoLock = true;
    clearTimeout(this.wheelUndoTimer);
    this.wheelUndoTimer = setTimeout(() => { this.wheelUndoLock = false; }, 600);
  }

  gather(ids) {
    const C = this.client;
    const v = this.activeView || this.mainView;
    const p = this.pointerWorld(v);
    const size = Math.max(C.geo.pw, C.geo.ph);
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked && g.table === v.table);
    if (!gs.length) return;
    const R = Math.sqrt(gs.length) * size * 0.3;
    this.applyPlace(gs.map((g) => {
      const c = C.groupCenter(g);
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * R;
      return { gid: g.id, x: g.x + p.x + Math.cos(a) * r - c.x, y: g.y + p.y + Math.sin(a) * r - c.y };
    }));
    sfx.drop();
  }

  spread(ids, view = this.activeView || this.mainView) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked && g.table === view.table);
    if (!gs.length) return;
    this.applyPlace(planSpread(C, gs));
    sfx.pour(Math.min(30, gs.length));
  }

  spreadApart(ids) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked);
    if (gs.length < 2) return;
    this.applyPlace(relaxApart(C, gs, 1.35, 12));
    sfx.pour(Math.min(20, gs.length));
  }

  spreadAllLoose(view = this.activeView || this.mainView) {
    const C = this.client;
    const singles = this.sortedGroups(view.table).filter((g) => g.pieces.length === 1 && !g.locked && !(g.heldBy && g.heldBy !== C.you));
    if (!singles.length) { toast('На этом столе нет отдельных кусочков', 'info'); return; }
    this.applyPlace(planGrid(C, singles, view.table));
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
    if (this.opt.noMultiSelect) return;
    for (const g of this.sortedGroups(view.table)) if (!g.locked) this.selection.add(g.id);
    this.dirty();
  }

  // Перенос групп на другой стол (через панель или хоткей)
  sendToTable(ids, tableId, dragItems = null) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked);
    if (!gs.length || !C.table(tableId)) { if (dragItems) C.send({ t: 'release', gids: ids }); return; }
    const src = this.boundsOf(gs);
    const dst = C.tableBounds(tableId);
    const size = Math.max(C.geo.pw, C.geo.ph);
    const B = C.board;
    let tx = dst ? dst.x1 + size * 1.5 : B.x0 + size * 2;
    let ty = dst ? dst.y0 : B.y0 + size * 2;
    if (tx + (src.x1 - src.x0) > B.x1) { tx = B.x0 + size; ty = (dst ? dst.y1 : B.y0) + size * 1.5; }
    const items = gs.map((g) => {
      const it = dragItems?.find((d) => d.gid === g.id);
      const rot = it ? it.rot : g.rot;
      let x = g.x, y = g.y;
      if (it && rot !== g.rot) {
        const c = C.groupCenter(g);
        const [vx, vy] = rotPoint((rot - g.rot + 4) % 4, g.x - c.x, g.y - c.y);
        x = c.x + vx; y = c.y + vy;
      }
      return { gid: g.id, table: tableId, x: x - src.x0 + tx, y: y - src.y0 + ty, rot };
    });
    for (const id of ids) this.selection.delete(id);
    this.applyPlace(items);
    if (dragItems) C.send({ t: 'release', gids: ids });
    toast(`Перенесено на «${C.table(tableId).name}»: ${gs.reduce((a, g) => a + g.pieces.length, 0)} шт.`, 'info', 1500);
  }

  async newTableFromSelection(parent = null) {
    const C = this.client;
    const ids = this.targets();
    const base = parent || (this.activeView || this.mainView).table;
    const res = await openTableEditor(this, { name: 'Мини-стол ' + C.state.tables.length, parent: base, color: '#4a7bd0', marker: 'none' }, true);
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
    if (r?.map) {
      const ids = plan.tables.map((t) => r.map[t.tmp]).filter(Boolean).slice(0, 6);
      ids.forEach((id, i) => this.openWindow(id, { tile: { i, n: ids.length } }));
    }
  }

  sortMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 4, this.sortItems());
  }

  sortItems() {
    const t = this.targets();
    return [
      { icon: 'grid', label: 'Разложить ровно все отдельные кусочки', action: () => this.spreadAllLoose() },
      { icon: 'layout', label: 'Разложить выделенные ровно', key: 'Пробел', action: () => this.spread(t), disabled: !t.length },
      { icon: 'spread', label: 'Раздвинуть выделенные', key: 'Alt+Пробел', action: () => this.spreadApart(t), disabled: t.length < 2 },
      { icon: 'gather', label: 'Собрать выделенные в кучку', key: 'Shift+Пробел', action: () => this.gather(t), disabled: !t.length },
      '-',
      { icon: 'frame', label: 'Авто: края и середина', action: () => this.autoSort('edges') },
      { icon: 'color', label: 'Авто: по цвету', sub: [3, 4, 5, 6, 8].map((k) => ({ label: `${k} групп`, action: () => this.autoSort('color', k) })) },
      { icon: 'shape', label: 'Авто: по форме (кол-во ушек)', action: () => this.autoSort('shape') },
      '-',
      { icon: 'flip', label: 'Перевернуть все лицом вверх', action: () => this.client.send({ t: 'options', patch: { flipAllUp: true } }), disabled: !Object.values(this.client.state.groups).some((g) => g.flipped) },
    ];
  }

  openContextMenu(v, e) {
    const C = this.client;
    const w = v.toWorld(e.clientX, e.clientY);
    const hit = v.hitTest(w.x, w.y);
    const tablesSub = C.tableOrder().filter(({ t }) => t.id !== v.table).map(({ t, depth }) => ({
      label: '\u00a0\u00a0'.repeat(depth) + t.name, action: () => this.sendToTable(this.targets(), t.id),
    }));
    if (hit) {
      if (!this.selection.has(hit.g.id)) { this.selection.clear(); if (!hit.g.locked) this.selection.add(hit.g.id); }
      this.hover = { view: v, g: hit.g, pid: hit.pid };
      this.dirty();
      const ids = this.targets();
      const n = ids.length;
      contextMenu(e.clientX, e.clientY, [
        this.opt.rotation ? { icon: 'rotcw', label: 'Повернуть по часовой', key: '→', action: () => this.rotate(ids, 1), disabled: hit.g.locked } : null,
        this.opt.rotation ? { icon: 'rotccw', label: 'Повернуть против', key: '←', action: () => this.rotate(ids, -1), disabled: hit.g.locked } : null,
        (this.opt.flip || hit.g.flipped) ? { icon: 'flip', label: hit.g.flipped ? 'Перевернуть лицом вверх' : 'Перевернуть', key: 'F', action: () => this.flip(ids.length ? ids : [hit.g.id]), disabled: hit.g.pieces.length > 1 || hit.g.locked } : null,
        !this.opt.noLock ? { icon: hit.g.locked ? 'unlock' : 'lock', label: hit.g.locked ? 'Открепить' : 'Закрепить на месте', key: 'Ctrl+клик', action: () => this.toggleLock(hit.g.locked ? [hit.g.id] : ids) } : null,
        '-',
        { icon: 'send', label: `Отправить на стол (${n})`, sub: tablesSub.length ? tablesSub : [{ label: 'Нет других столов', disabled: true }], disabled: !n },
        { icon: 'add', label: 'Новый мини-стол из выделенного', key: 'N', action: () => this.newTableFromSelection(), disabled: !n },
        '-',
        { icon: 'layout', label: 'Разложить ровно', key: 'Пробел', action: () => this.spread(ids), disabled: n < 2 },
        { icon: 'spread', label: 'Раздвинуть', key: 'Alt+Пробел', action: () => this.spreadApart(ids), disabled: n < 2 },
        { icon: 'gather', label: 'Собрать в кучку', key: 'Shift+Пробел', action: () => this.gather(ids), disabled: n < 2 },
      ]);
    } else {
      const box = C.boxCount();
      const handful = getSettings().handful;
      contextMenu(e.clientX, e.clientY, [
        box ? { icon: 'box', label: `Высыпать горсть сюда (${Math.min(handful, box)})`, action: () => C.send({ t: 'pour', count: handful, table: v.table, x: w.x, y: w.y }) } : null,
        box ? { icon: 'box', label: `Высыпать всё сюда (${box})`, action: () => C.send({ t: 'pour', count: box, table: v.table, x: w.x, y: w.y }) } : null,
        box ? '-' : null,
        !this.opt.noMultiSelect ? { icon: 'select', label: 'Выделить всё на столе', key: 'Ctrl+A', action: () => this.selectAll(v) } : null,
        { icon: 'add', label: 'Новый мини-стол', key: 'N', action: () => this.newTableFromSelection(v.table) },
        { icon: 'home', label: 'Весь стол', key: 'Home', action: () => v.fitBoard() },
        { icon: 'focus', label: 'Показать все кусочки', key: 'End', action: () => v.fitAll() },
        { icon: 'undo', label: 'Отменить', key: 'Ctrl+Z', action: () => this.undo(), disabled: !this.undoStack.length },
        '-',
        ...this.sortItems(),
      ]);
    }
  }

  // ======================= клавиатура =======================
  bindKeys() {
    this.onKeyDown = (e) => this.keyDown(e);
    window.addEventListener('keydown', this.onKeyDown, true);
  }

  keyDown(e) {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || document.querySelector('.modal-back')) return;
    const C = this.client, S = getSettings();
    const v = this.activeView || this.mainView;
    const code = e.code;
    const ctrl = e.ctrlKey || e.metaKey;
    let handled = true;
    if (code === 'KeyZ' && ctrl) this.undo();
    else if (code === 'KeyA' && ctrl) this.selectAll(v);
    else if (code === 'Escape') {
      if (this.drag?.clickMode) this.endDrag(true);
      this.selection.clear(); closeMenu(); this.dirty();
    }
    else if (code === 'Space') {
      if (!e.repeat) {
        const t = this.targets();
        if (e.shiftKey) this.gather(t);
        else if (e.altKey) this.spreadApart(t);
        else this.spread(t, v);
      }
    }
    else if (code === 'ArrowLeft' && !ctrl) this.rotate(this.drag ? [] : this.targets(), -1);
    else if (code === 'ArrowRight' && !ctrl) this.rotate(this.drag ? [] : this.targets(), 1);
    else if (code === 'ArrowUp' || code === 'ArrowDown') {
      v.cam.y += (code === 'ArrowUp' ? -1 : 1) * 120 / v.cam.zoom; this.dirty();
    }
    else if (code === 'KeyF' && !ctrl) this.flip(this.targets());
    else if (code === 'KeyL' && !ctrl) this.toggleLock(this.targets());
    else if ((code === 'KeyR' || code === 'KeyP') && !ctrl) this.togglePreview();
    else if (code === 'KeyB' && !ctrl) this.toggleEdges();
    else if (code === 'KeyO' && !ctrl) this.toggleGhost();
    else if (code === 'KeyN' && !ctrl) this.newTableFromSelection();
    else if (code === 'KeyH' && !ctrl) this.pour(S.handful);
    else if (code === 'Tab') this.panel.toggle();
    else if (code === 'Home') v.fitBoard();
    else if (code === 'End') v.fitAll();
    else if (code === 'Backspace') { const t = C.table(this.mainView.table); if (t?.parent) this.showTable(t.parent); }
    else if (code === 'Enter') this.chat.focus();
    else if (code === 'Delete') this.chat.clear();
    else if (code === 'F1') openHelp();
    else if (code === 'F11') window.api.toggleFullscreen();
    else if (S.boardKeys && !ctrl && !e.altKey && !e.shiftKey && SECTION_KEYS.includes(code)) v.jumpSection(SECTION_KEYS.indexOf(code));
    else if (/^Digit[0-9]$/.test(code)) {
      const n = +code.slice(5);
      const entry = C.tableOrder()[n];
      if (entry) {
        if (e.altKey) this.sendToTable(this.targets(), entry.t.id);
        else if (e.shiftKey && n > 0) this.openWindow(entry.t.id);
        else this.showTable(entry.t.id);
      }
    }
    else if (code === 'Equal' || code === 'NumpadAdd') v.zoomAt(v.bounds.left + v.w / 2, v.bounds.top + v.h / 2, 1.25);
    else if (code === 'Minus' || code === 'NumpadSubtract') v.zoomAt(v.bounds.left + v.w / 2, v.bounds.top + v.h / 2, 0.8);
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }

  togglePreview() {
    if (this.opt.noPreview) { toast('Картинка-образец отключена правилами комнаты', 'info', 1500); return; }
    this.preview.toggle();
  }

  toggleEdges() {
    this.edgesOnly = !this.edgesOnly;
    setSettings({ edgeHighlight: this.edgesOnly });
    this.btnEdges.classList.toggle('on', this.edgesOnly);
    this.sceneChanged();
  }

  toggleGhost() {
    this.ghost = !this.ghost;
    this.btnGhost.classList.toggle('on', this.ghost);
    if (this.ghost && !this.largestGroup(this.mainView.table)) toast('Подложка появится, когда соберёшь хотя бы 2 кусочка вместе', 'info', 2500);
    this.sceneChanged();
  }

  // ======================= столы и окна =======================
  showTable(id) {
    const C = this.client;
    if (!C.table(id)) return;
    this.cams.set(this.mainView.table, { ...this.mainView.cam });
    this.mainView.setTable(id);
    const cam = this.cams.get(id);
    if (cam) this.mainView.cam = { ...cam };
    else if (id === MAIN_TABLE) this.mainView.fitBoard();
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
    const C = this.client, S = getSettings();
    this.playersEl.innerHTML = '';
    this.playersEl.style.display = S.showUserList && C.players.length > 1 ? '' : 'none';
    for (const p of C.players) {
      this.playersEl.append(el('div', { class: 'avatar', style: { background: p.color }, 'data-tip': p.name + (p.host ? ' · хозяин' : '') + (p.id === C.you ? ' · ты' : '') }, p.name.slice(0, 1).toUpperCase()));
    }
    this.chat.root.classList.toggle('solo', C.players.length < 2 || !S.showChat);
  }

  updateTopbar() {
    const C = this.client, S = getSettings();
    if (!this.progressEl) return;
    const p = C.progress();
    const placed = C.geo.count - Object.keys(C.state.groups).length;
    this.progressEl.style.display = S.showProgress ? '' : 'none';
    this.timeEl.style.display = S.showTimer ? '' : 'none';
    this.progressEl.innerHTML = '';
    this.progressEl.append(
      el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (p * 100).toFixed(1) + '%' } })),
      el('span', { class: 'hud-pct' }, `${Math.floor(p * 100)}%`),
      el('span', { class: 'hud-count' }, `${C.geo.count} шт.`),
    );
    this.progressEl.dataset.tip = `Соединено ${placed} из ${C.geo.count - 1}`;
    this.timeEl.innerHTML = iconSvg('clock', 15) + '<span>' + fmtTime(C.state.stats.activeMs || 0) + '</span>';
  }

  updateBox() {
    this.panel?.scheduleRender();
    this.box?.update();
  }

  // ======================= сохранение раскладки =======================
  saveLayout() {
    const data = {
      mainTable: this.mainView?.table,
      cams: Object.fromEntries([...this.cams, [this.mainView?.table, this.mainView?.cam]].filter(([k]) => k)),
      windows: [...this.windows.values()].map((w) => w.serialize()),
      preview: this.preview?.serialize(),
      panelOpen: this.panel?.isOpen,
      boxOpened: this.box?.opened,
    };
    this.local.set(data);
  }

  restoreLayout() {
    const d = this.local.get();
    const C = this.client;
    this.box.opened = !!d.boxOpened;
    if (d.cams) for (const [k, v] of Object.entries(d.cams)) if (v) this.cams.set(k, v);
    if (d.mainTable && C.table(d.mainTable) && d.mainTable !== MAIN_TABLE) this.showTable(d.mainTable);
    else if (this.cams.get(MAIN_TABLE)) this.mainView.cam = { ...this.cams.get(MAIN_TABLE) };
    for (const w of d.windows || []) if (C.table(w.table) && w.table !== this.mainView.table) this.openWindow(w.table, { layout: w });
    if (d.preview && !this.opt.noPreview) this.preview.restore(d.preview);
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
