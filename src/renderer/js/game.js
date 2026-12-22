// Игровой экран: столы, мышь, хоткеи, сеть

import { rotPoint } from '../../shared/geometry.js';
import { MAIN_TABLE } from './client.js';
import { View } from './view.js';
import { buildSprites } from './sprites.js';
import { buildCurveData } from './curves.js';
import { WebGLPuzzleRenderer } from './webgl.js';
import { SpatialHashGrid } from './spatial-grid.js';
import { el, toast, contextMenu, closeMenu, fmtTime, promptBox, confirmBox } from './ui.js';
import { getSettings, setSettings, roomLocal, onSettings, SPRITE_KEYS } from './settings.js';
import { sfx } from './sound.js';
import { SidePanel, TableWindow, PreviewWindow } from './panels.js';
import { ChatBox, openInvite, openStats, openRoomSettings, openHelp, showComplete, openTableEditor, openSettings } from './dialogs.js';
import { planSort, planSpread, planGrid } from './sorting.js';
import { BoxOverlay } from './box.js';
import { iconSvg } from './icons.js';
import { Hud } from './hud.js';
import { actionFor, bindingsOf, tableActionFor, zoneIndexFor } from './keys.js';
import { openVideo } from './video.js';
import { Jukebox } from './jukebox.js';
import { Pocket, Minimap, Magnifier } from './extras.js';
import { CHEATS } from './rules.js';
import { t } from './i18n.js';
import { ACH_MAP } from '../../shared/profile-logic.js';
import { recordEvent, syncCoopPlayers, addOrUpdateFriend, enqueueToast } from './profile.js';
import { renderAvatar, openPlayerCardModal, showFriendRequestDialog, openProfileModal } from './profile-ui.js';
import { platform } from './platform.js';

const DRAG_SEND_MS = 45;
const CURSOR_SEND_MS = 60;

export class Game {
  constructor(client, { onExit, joinAddress = '' }) {
    this.client = client;
    this.onExit = onExit;
    this.joinAddress = joinAddress;
    this.snapTimes = [];
    this.lastTrackedMs = client.state.stats?.activeMs || 0;
    this.localClockMs = client.state.stats?.activeMs || 0;
    this.localClockAt = performance.now();
    this.lastActivityAt = 0;
    this.heldKeys = new Set();
    this.keyGrabCode = null;
    this.keyLmbCode = null;
    this.keyRmbCode = null;
    this.lastPanStepAt = 0;
    this.touch = null;
    this.touchSelectMode = false;
    this._touchLongTimer = null;
    this.mobFabOpen = false;
    this.coopSessionSeen = new Set();
    this.hadBoxPieces = client.boxCount() > 0;
    this.selection = new Set();
    this.hover = null;
    this.drag = null;
    this.zen = false;
    this.pan = null;
    this.flipAnims = new Map();
    this.rectView = null;
    this.anims = new Map();
    this.ghost = false;
    this.edgesOnly = !!getSettings().edgeHighlight;
    this.views = [];
    this.windows = new Map();
    this.cams = new Map();
    this.sortedCache = new Map();
    this.spatialGrids = new Map();
    this.curveData = null;
    this.gl = null;
    this.undoStack = [];
    this.flashes = [];
    this.floats = []; // всплывающие «+10» за соединения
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
    const loading = el('div', { class: 'loading' }, el('div', { class: 'loading-title' }, 'Cutting pieces…'), el('div', { class: 'bar' }, el('div', { class: 'bar-fill' })));
    root.append(loading);
    { const o = this.client.state.options; this.lightKey = [o.flip, o.rotation, o.fairLight].join(); }
    this.curveData = buildCurveData(this.client.geo);
    await this.initRenderer((p) => { loading.querySelector('.bar-fill').style.width = Math.round(p * 100) + '%'; });
    loading.remove();
    this.buildDom();
    this.bindClient();
    this.bindKeys();
    this.restoreLayout();
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
    this.timer = setInterval(() => this.updateClock(), 500);
    this.unsub.push(onSettings((S, patch) => this.onSettingsChanged(patch)));
    this.updateBox();
    this.updateTopbar();
    this.applyRestrictions();
    if (this.client.players.length > 1) {
      recordEvent({ type: 'coopPlayers', count: this.client.players.length }, { client: this.client });
      syncCoopPlayers(this.client.players, { address: this.joinAddress, sessionSeen: this.coopSessionSeen });
    }
  }

  // Новая отрисовка сначала готовится целиком и только потом заменяет старую: стол не пропадает ни на кадр
  async initRenderer(onProgress) {
    const C = this.client;
    const old = this.gl;
    if (getSettings().renderer !== 'canvas2d') {
      try {
        const gl = new WebGLPuzzleRenderer({
          geo: C.geo,
          curveData: this.curveData,
          image: C.image,
          backImage: C.backImage || null,
          backTransform: C.state.image?.backTransform || null,
          onContextLost: () => this._fallbackToCanvas2D(),
        });
        this.gl = gl;
        this.art = { webgl: true, scale: 1, lw: Math.max(0.8, Math.min(C.geo.pw, C.geo.ph) * 0.014) };
        if (old && old !== gl) old.dispose();
        onProgress?.(1);
        return;
      } catch (e) {
        console.warn('WebGL2 unavailable, falling back to Canvas 2D:', e);
      }
    }
    const art = await this.makeSprites(onProgress);
    this.art = art;
    this.gl = null;
    old?.dispose();
  }

  async _fallbackToCanvas2D() {
    if (this.destroyed || (this.art && !this.art.webgl)) return;
    try {
      const art = await this.makeSprites();
      if (this.destroyed) return;
      this.art = art;
      this.sceneChanged();
    } catch (e) { console.error(e); }
  }

  makeSprites(onProgress) {
    const S = getSettings();
    const C = this.client;
    const backs = !!C.state.options.flip || Object.values(C.state.groups).some((g) => g.flipped);
    return buildSprites(C.geo, C.image, {
      seamStyle: S.seamStyle || 'classic',
      pieceShadow: S.pieceShadow, pieceBevel: S.pieceBevel, lightAngle: S.lightAngle, outline: S.outline, quality: S.quality, mipmaps: S.mipmaps,
      backs, backColor: S.backColor, backPattern: S.backPattern,
      fairLight: !!C.state.options.rotation && C.state.options.fairLight !== false,
      backImage: C.backImage || null,
    }, onProgress);
  }

  spatialGrid(table) {
    const C = this.client;
    let grid = this.spatialGrids.get(table);
    if (!grid) {
      const cellSize = Math.max(64, Math.ceil(Math.max(C.geo.pw, C.geo.ph) * 2));
      grid = new SpatialHashGrid(cellSize);
      this.spatialGrids.set(table, grid);
    }
    const ver = this.sceneVersion || 0;
    if (grid.version !== ver) {
      grid.rebuild(this.sortedGroups(table), (g) => C.groupWorldBox(g, this.poseOf(g)), ver);
    }
    return grid;
  }

  onSettingsChanged(patch) {
    this.sceneChanged();
    if ('renderer' in patch) {
      clearTimeout(this.spriteTimer);
      const v = ++this.spriteVersion;
      this.initRenderer().then(() => {
        if (v === this.spriteVersion) { this.box?.redrawBag(); this.sceneChanged(); }
      });
    } else if (Object.keys(patch).some((k) => SPRITE_KEYS.includes(k))) {
      if (this.gl && !this.gl.lost) {
        this.box?.redrawBag();
        this.sceneChanged();
      } else {
        clearTimeout(this.spriteTimer);
        this.spriteTimer = setTimeout(async () => {
          const v = ++this.spriteVersion;
          const art = await this.makeSprites();
          if (v === this.spriteVersion) { this.art = art; this.box?.redrawBag(); this.sceneChanged(); }
        }, 450);
      }
    }
    if ('smallOnTop' in patch) this.groupsChanged();
    if ('renderScale' in patch) for (const v of this.views) v.resize();
    if ('hudPos' in patch || 'hudSize' in patch || 'showZoomPill' in patch || 'showLeftPill' in patch || 'showRightPill' in patch || 'showPuzzleNames' in patch) {
      const S = getSettings();
      if (this.leftPill) this.leftPill.style.display = S.showLeftPill !== false ? '' : 'none';
      if (this.rightPill) this.rightPill.style.display = S.showRightPill !== false ? '' : 'none';
      if (this.zoomPill) this.zoomPill.style.display = S.showZoomPill ? '' : 'none';
      if (this.roomNameEl) this.roomNameEl.style.display = S.showPuzzleNames ? '' : 'none';
      this.updateCrumbs();
      this.hud?.scheduleLayout();
    }
    if ('showUserList' in patch || 'showChat' in patch) this.updatePlayers();
    if ('showTimer' in patch || 'showProgress' in patch || 'showPieceCount' in patch || 'showPoints' in patch) this.updateTopbar();
    if ('hudAutoHide' in patch || 'mobFabAutoFade' in patch) { this.syncHudAutoHide(); this._syncMobFabFade?.(); }
    if ('showPerf' in patch && this.perfEl) this.perfEl.classList.toggle('hidden', !getSettings().showPerf);
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    clearInterval(this.timer);
    clearTimeout(this.spriteTimer);
    clearTimeout(this._hudHideTimer);
    clearTimeout(this._fabFadeTimer);
    this._clearTouchLong();
    this._clearTouchPending();
    this.saveLayout();
    for (const u of this.unsub) u();
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('pointermove', this.onWinMove, true);
    window.removeEventListener('pointerup', this.onWinUp, true);
    window.removeEventListener('mousedown', this.onChordDown, true);
    window.removeEventListener('mouseup', this.onChordUp, true);
    if (this._onHudEdgeMove) window.removeEventListener('pointermove', this._onHudEdgeMove);
    for (const v of this.views) v.destroy();
    if (this.gl) { this.gl.dispose(); this.gl = null; }
    this.hud?.destroy();
    this.minimap?.destroy();
    this.magnifier?.destroy();
    this.jukebox?.destroy();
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
    this.mainView.fitAll();

    this.panel = new SidePanel(this);
    this.workspace.append(this.panel.root);
    this.chat = new ChatBox(this);
    this.workspace.append(this.chat.root);
    this.preview = new PreviewWindow(this);
    this.windowLayer.append(this.preview.root);
    this.hint = el('div', { class: 'hold-hint hidden' });
    this.workspace.append(this.hint);
    this.pocket = new Pocket(this);
    this.workspace.append(this.pocket.root);
    this.magnifier = new Magnifier(this);
    this.workspace.append(this.magnifier.root);

    const b = (ic, tip, onclick, cls = '') => el('button', { class: 'hud-btn ' + cls, 'data-tip': tip, onclick, html: iconSvg(ic, 19) });
    this.crumbs = el('div', { class: 'crumbs' });
    this.progressEl = el('div', { class: 'hud-progress' });
    this.timeValEl = el('span', {}, fmtTime(C.state.stats.activeMs || 0));
    this.timeEl = el('div', { class: 'hud-time' }, el('span', { class: 'hud-time-ico', html: iconSvg('clock', 15) }), this.timeValEl);
    this.playersEl = el('div', { class: 'hud-players' });
    this.btnEdges = b('edges', 'Edges only (B)', () => this.toggleEdges());
    this.btnGhost = b('ghost', 'Ghost image under assembled part (O)', () => this.toggleGhost());
    this.btnPreview = b('image', 'Reference picture (R)', () => this.togglePreview());
    this.btnPanel = b('menu', 'Tables (Tab)', () => this.panel.toggle());

    this.hud = new Hud(this.topbar);
    this.roomNameEl = el('div', { class: 'tb-room-name', 'data-notr': '', 'data-tip': 'Rename', onclick: () => this.renameRoom() }, C.state.name);
    this.hudRoomEl = el('div', { class: 'hud-room' }, this.roomNameEl, this.crumbs);
    this.leftPill = this.hud.add('left', el('div', { class: 'hud-pill hud-left' },
      this.btnPanel,
      this.hudRoomEl));
    this.centerPill = this.hud.add('center', el('div', { class: 'hud-pill hud-center' }, this.progressEl, this.timeEl));
    this.btnLayout = b('layout', 'Layout and sorting', (e) => this.sortMenu(e.currentTarget));
    this.btnMinimap = b('map', 'Mini-map (M)', () => this.minimap.toggle());
    this.btnVideo = C.video ? b('pause', 'Pause / play video', () => this.toggleVideoPlay()) : null;
    this.btnMusic = C.localSession ? null : b('music', 'Room player - music for points', () => this.jukebox.toggle());
    this.btnAutoHide = b('eyeOff', 'Auto-hide toolbars', () => this.toggleHudAutoHide());
    this.btnMore = b('more', 'More', (e) => this.moreMenu(e.currentTarget));
    this.btnMobMenu = b('more', 'Menu', (e) => {
      if (this._hudFaded) {
        this.revealHud(4500);
        return;
      }
      this.revealHud(0);
      this.mobileMenu(e.currentTarget);
    }, 'mob-only');
    this.rightPill = this.hud.add('right', el('div', { class: 'hud-pill hud-right' },
      this.btnVideo,
      this.btnPreview, this.btnEdges, this.btnGhost, this.btnLayout,
      b('pocket', 'Pocket (K)', () => this.pocket.toggle(), 'desk-only'),
      this.btnMinimap,
      this.btnMusic,
      el('span', { class: 'hud-sep desk-only' }),
      this.playersEl,
      b('wifi', C.isHost ? 'Invite a friend and player rights' : 'Network', () => openInvite(this), 'desk-only'),
      b('chart', 'Stats', () => openStats(this), 'desk-only'),
      b('sliders', 'Room rules - cheats and limits for all players', () => this.openRules(), 'desk-only'),
      b('palette', 'Look and settings', () => openSettings(this), 'desk-only'),
      this.btnAutoHide,
      this.btnMore,
      el('span', { class: 'hud-sep desk-only' }),
      b('exit', 'Exit to the room list', () => this.exit(), 'exit desk-only'),
      this.btnMobMenu));
    for (const elBtn of [this.btnPreview, this.btnEdges, this.btnGhost, this.btnLayout, this.btnMinimap, this.btnMusic, this.btnAutoHide, this.btnMore]) {
      elBtn?.classList.add('desk-only');
    }
    const S0 = getSettings();
    if (S0.showLeftPill === false) this.leftPill.style.display = 'none';
    if (S0.showRightPill === false) this.rightPill.style.display = 'none';
    if (!S0.showPuzzleNames && this.roomNameEl) this.roomNameEl.style.display = 'none';
    this.zenExitBtn = el('button', {
      type: 'button',
      class: 'zen-exit hidden',
      'data-tip': 'Exit Zen mode (F2)',
      onclick: () => this.toggleZen(false),
      html: iconSvg('eye', 15) + '<span>Zen · F2</span>',
    });
    this.workspace.append(this.zenExitBtn);

    // Live FPS & per-stage profiler overlay (toggle with F3 or Settings -> Performance)
    this._perf = { frames: 0, lastFlush: 0, lastRenderAt: 0, rafSum: 0, rafMax: 0, jsSum: 0, bgSum: 0, glSum: 0, blitSum: 0, ovlSum: 0, vidSum: 0, pcs: 0, blits: 0, mode: '-', buf: '-', lastLine: '' };
    this.perfTextEl = el('pre', { class: 'perf-text', 'data-notr': '' }, 'F3 profiler active…');
    this.perfEl = el('div', { class: 'perf-hud' + (S0.showPerf ? '' : ' hidden') },
      this.perfTextEl,
      el('button', {
        type: 'button',
        class: 'btn small',
        onclick: () => {
          platform.copy(this._perf.lastLine || this.perfTextEl.textContent);
          toast('Copied profiler stats', 'info', 1400);
        },
      }, 'Copy'));
    this.workspace.append(this.perfEl);

    // зум
    this.zoomEl = el('span', { class: 'zoom-val', 'data-tip': 'Whole table (Home)', onclick: () => this.mainView.fitBoard() }, '100%');
    const zb = (ic, tip, fn) => el('button', { class: 'hud-btn small', 'data-tip': tip, onclick: fn, html: iconSvg(ic, 17) });
    this.zoomPill = this.hud.add('zoom', el('div', { class: 'hud-pill hud-zoom' },
      zb('minus', 'Zoom out (−)', () => this.zoomBy(0.8)),
      this.zoomEl,
      zb('plus', 'Zoom in (+)', () => this.zoomBy(1.25)),
      el('span', { class: 'hud-sep' }),
      zb('home', 'Whole table (Home)', () => this.mainView.fitBoard()),
      zb('focus', 'All pieces (End)', () => this.mainView.fitAll()),
      zb('undo', 'Undo (Ctrl+Z)', () => this.undo())));
    this.zoomPill.style.display = getSettings().showZoomPill ? '' : 'none';
    this.minimap = new Minimap(this);
    this.hud.add('minimap', this.minimap.root);
    this.jukebox = new Jukebox(this);
    this.hud.add('jukebox', this.jukebox.root);
    if (getSettings().jukeboxOpen) this.jukebox.toggle(true);
    this.minimap.applyRules();
    if (getSettings().pocketOpen) setTimeout(() => this.pocket.toggle(true), 300);

    this.updateCrumbs();
    this.updatePlayers();
    this.btnEdges.classList.toggle('on', this.edgesOnly);
    this.buildMobileFab();
    this._initHudAutoHide();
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
    const o = this.opt;
    this.btnPreview.style.display = o.noPreview ? 'none' : '';
    if (o.noPreview && this.preview.isOpen()) this.preview.toggle();
    this.btnEdges.style.display = o.noEdgeHighlight ? 'none' : '';
    if (o.noEdgeHighlight && this.edgesOnly) { this.edgesOnly = false; this.btnEdges.classList.remove('on'); }
    this.btnGhost.style.display = o.noGhost ? 'none' : '';
    if (o.noGhost && this.ghost) { this.ghost = false; this.btnGhost.classList.remove('on'); }
    if (this.btnLayout) {
      const allSortOff = !!(o.noSpreadAll && o.noAlign && o.noAutoEdges && o.noAutoColor && o.noAutoShape);
      this.btnLayout.style.display = allSortOff ? 'none' : '';
    }
    if (this.btnMinimap) this.btnMinimap.style.display = o.noMinimap ? 'none' : '';
    if (o.noMagnifier && this.magnifier?.on) this.magnifier.hide();
    this.minimap?.applyRules();
    this._updateMobileFab?.();
    this.hud?.layout();
    this.sceneChanged();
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
      this.pocket?.update();
      for (const id of m.del || []) this.selection.delete(id);
      if (m.flip && m.by !== C.you) {
        for (const g of m.upd || []) this.startFlipAnim(g.id, !g.flipped); // у других тоже плавно
        if (getSettings().remoteSounds) sfx.flip();
      }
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
      if (this.hadBoxPieces && C.boxCount() === 0) {
        this.hadBoxPieces = false;
        recordEvent({ type: 'boxEmptied', pieces: C.geo.count }, { client: C });
      }
      this.sceneChanged();
    });
    on('grabbed', (m) => {
      if (m.denied?.length && this.drag) {
        this.drag.items = this.drag.items.filter((it) => !m.denied.includes(it.gid));
        this.drag.ids = new Set(this.drag.items.map((i) => i.gid));
        if (!this.drag.items.length) this.endDrag(false);
        toast('Another player is holding this piece', 'warn', 1800);
        this.sceneChanged();
      }
    });
    on('snap', (m) => {
      if (m.points) { C.state.stats.points = m.points; this.updateTopbar(); this.updatePlayers?.(); }
      if (m.by === C.you) {
        if (m.pts && getSettings().showPointPopups !== false && this.lastSnapPoint) {
          this.floats.push({ ...this.lastSnapPoint, text: '+' + m.pts, combo: m.combo, t0: performance.now() });
          if (this.floats.length > 10) this.floats.shift();
          this.dirty();
        }
        const now = Date.now();
        this.snapTimes.push(now);
        while (this.snapTimes.length && now - this.snapTimes[0] > 60_000) this.snapTimes.shift();
        recordEvent({
          type: 'snap',
          n: 1,
          coop: C.players.length > 1,
          burst: this.snapTimes.length,
          hour: new Date().getHours(),
        }, { client: C });
      }
      if (m.by !== C.you && !getSettings().remoteSounds) return;
      sfx.snap(m.big, m.combo);
      if (getSettings().snapFlash) this.flashSnap(m);
    });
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
      const o = this.client.state.options;
      const key = [o.flip, o.rotation, o.fairLight].join();
      if (key !== this.lightKey) {
        const first = this.lightKey === undefined;
        this.lightKey = key;
        if (!first && !(this.gl && !this.gl.lost)) { this.art = await this.makeSprites(); this.sceneChanged(); }
      }
    });
    on('players', () => {
      this.updatePlayers();
      if (C.players.length > 1) {
        recordEvent({ type: 'coopPlayers', count: C.players.length }, { client: C });
        syncCoopPlayers(C.players, { address: this.joinAddress, sessionSeen: this.coopSessionSeen });
      }
    });
    on('stats', () => {
      const cur = C.state.stats?.activeMs || 0;
      const drift = cur - this.localClockMs;
      if (C.state.stats?.completedAt || Math.abs(drift) > 2500 || drift > 1500) {
        this.localClockMs = cur;
      }
      this.localClockAt = performance.now();
      this.updateTopbar();
      const delta = cur - this.lastTrackedMs;
      if (delta >= 5000 && delta <= 120000) {
        this.lastTrackedMs = cur;
        const coop = C.players.length > 1;
        recordEvent({ type: 'tick', ms: delta, coop }, { client: C });
        if (coop) syncCoopPlayers(C.players, { address: this.joinAddress, tickMs: delta, sessionSeen: this.coopSessionSeen });
      } else if (delta > 120000 || delta < 0) {
        this.lastTrackedMs = cur;
      }
    });
    on('roomName', () => { this.topbar.querySelector('.tb-room-name').textContent = C.state.name; });
    on('complete', () => {
      this.localClockMs = C.state.stats?.activeMs || this.localClockMs;
      this.updateTopbar();
      const opts = C.state.options || {};
      const fairPlay = CHEATS.every(([k]) => !!opts[k]);
      const coop = C.players.length > 1;
      const profRes = recordEvent({
        type: 'complete',
        roomId: C.state.id,
        pieces: C.geo.count,
        rotation: !!opts.rotation,
        flip: !!opts.flip,
        doubleSided: !!C.backImage,
        mystery: !!opts.mystery,
        lockRules: !!opts.lockRules,
        boxMode: !!opts.boxMode,
        zen: !!this.zen,
        style: C.state.puzzle?.style || 'classic',
        chaos: C.state.puzzle?.chaos ?? 0,
        fairPlay,
        coop,
        activeMs: C.state.stats?.activeMs || 0,
      }, { client: C, immediate: true });
      if (coop) syncCoopPlayers(C.players, { address: this.joinAddress, completed: true, sessionSeen: this.coopSessionSeen });
      const g = Object.values(C.state.groups)[0];
      if (g) {
        if (g.table !== this.mainView.table) this.showTable(g.table);
        this.mainView.fit(C.groupWorldBox(g), 0.08);
        this.celebrate = { gid: g.id, t0: performance.now() + 250 };
      }
      sfx.complete();
      setTimeout(() => showComplete(this, profRes), 2600);
    });
    on('resync', () => { this.selection.clear(); this.groupsChanged(); this.panel.render(); this.updateBox(); });
    on('chat', (m) => this.chat.add(m));
    on('system', (m) => this.chat.system(m.text));
    on('achievement', (m) => {
      const a = ACH_MAP[m.achId];
      if (!a) return;
      this.chat.achievement(m.name, m.color, a);
      enqueueToast({ kind: 'remoteAch', from: m.name, color: m.color, achId: m.achId });
    });
    on('friendReq', (m) => showFriendRequestDialog(m, this));
    on('friendRes', async (m) => {
      if (m.accept) {
        if (m.card) await addOrUpdateFriend(m.card, { address: m.address || this.joinAddress || '' });
        toast(`${m.name} accepted your friend request!`, 'info', 3500);
      } else {
        toast(`${m.name} declined your friend request`, 'info', 3000);
      }
    });
    on('kicked', (m) => { toast(m.reason || 'The room is closed', 'warn', 5000); this.exit(true); });
    on('close', () => { toast('Lost connection to the room', 'error', 5000); this.exit(true); });
    on('error', (m) => toast(m.text || 'Error', 'error'));
    on('denied', (m) => { toast(m.text, 'warn', 2200); if (this.drag) this.endDrag(false); });
  }

  groupsChanged() {
    this.sortedCache.clear();
    this.panel?.scheduleRender();
    this.sceneChanged();
  }

  sortedGroups(table) {
    let c = this.sortedCache.get(table);
    if (!c) {
      const smallOnTop = getSettings().smallOnTop !== false;
      c = Object.values(this.client.state.groups)
        .filter((g) => g.table === table)
        .sort((a, b) => {
          if (smallOnTop) {
            const ld = (b.locked ? 1 : 0) - (a.locked ? 1 : 0);
            if (ld) return ld;
            const sd = b.pieces.length - a.pieces.length;
            if (sd) return sd;
          }
          return a.z - b.z;
        });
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
  // dirty - перерисовать только верхний слой (курсор, выделение, перенос)
  // sceneChanged - изменилось само расположение кусочков, нужно перерисовать и нижний слой
  dirty() { this.isDirty = true; }
  sceneChanged() { this.sceneVersion = (this.sceneVersion || 0) + 1; this.isDirty = true; }

  toggleVideoPlay() {
    const v = this.client.video;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      if (this.btnVideo) this.btnVideo.innerHTML = iconSvg('pause', 19);
    } else {
      v.pause();
      if (this.btnVideo) this.btnVideo.innerHTML = iconSvg('play', 19);
    }
  }

  loop(now) {
    this.raf = requestAnimationFrame(this.loop);
    // Estimate native display refresh period so 60 FPS cap never drops frames on 60Hz jitter
    if (this._prevRaf) {
      const rawDt = now - this._prevRaf;
      if (rawDt > 2 && rawDt < 40) {
        this._vsyncMs = this._vsyncMs ? (this._vsyncMs * 0.9 + rawDt * 0.1) : rawDt;
      }
    }
    this._prevRaf = now;

    const S = getSettings();
    if (S.fpsCap > 0) {
      const interval = 1000 / S.fpsCap;
      const vsync = this._vsyncMs || 16.67;
      // Only throttle when the display is genuinely faster than the chosen cap
      if (interval > vsync * 1.12) {
        const tol = Math.min(4, vsync * 0.45);
        if (this.lastFrame && now - this.lastFrame < interval - tol) return;
      }
    }

    const perfOn = !!S.showPerf;
    let videoTicked = false;
    let vidMs = 0;
    if (this.client.video && !this.client.video.paused && this.gl && !this.gl.lost) {
      if (now - (this.lastVideoFrame || 0) >= 33) {
        const vt0 = perfOn ? performance.now() : 0;
        const frame = this.client.updateVideoFrame(true);
        if (frame) {
          this.gl.updateImageTexture(frame, { video: true });
          this.lastVideoFrame = now;
          this.videoVersion = (this.videoVersion || 0) + 1;
          videoTicked = true;
        }
        if (perfOn) vidMs = performance.now() - vt0;
      }
    }
    const panning = this.stepKeyPan(now);
    const spreading = this.spreadStep(now);
    const heldAnim = this.stepHeldLayout(now);
    for (const [id, f] of this.flipAnims) if (now - f.t0 > f.dur) { this.flipAnims.delete(id); this.sceneChanged(); }
    const animating = videoTicked || panning || spreading || heldAnim || this.flipAnims.size > 0 || this.floats.length > 0 || this.anims.size > 0 || this.client.remoteDrags.size > 0 || (S.selectPulse && this.selection.size > 0) || (S.rectStyle === 'marching' && !!this.rectView) || this.flashes.length > 0 || !!this.celebrate;
    if (this.settleAt && now >= this.settleAt) { this.settleAt = 0; this.isDirty = true; }
    if (!this.isDirty && !animating) return;
    // Update lastFrame ONLY when we actually rendered a frame (never throttle after idle ticks!)
    const fStart = perfOn ? performance.now() : 0;
    const prevRenderAt = this._perf?.lastRenderAt || 0;
    this.lastFrame = now;
    this.isDirty = false;
    for (const [gid, a] of this.anims) if (now > a.t0 + a.dur) { this.anims.delete(gid); this.sceneVersion++; }
    if (perfOn && this._perf) {
      this._perf._cur = { bg: 0, gl: 0, blit: 0, ovl: 0, pcs: 0, blits: 0, mode: '-', buf: '-' };
    }
    for (const v of this.views) v.render(now);
    if (this.magnifier?.on) this.magnifier.place();
    this.minimap?.tick(now);
    this.box?.tick();
    this.updateZoomLabel();
    if (perfOn && this._perf) {
      const P = this._perf;
      const cur = P._cur;
      const jsMs = performance.now() - fStart;
      const dt = prevRenderAt ? (now - prevRenderAt) : 0;
      P.lastRenderAt = now;
      if (dt > 0 && dt < 2000) { P.rafSum += dt; if (dt > P.rafMax) P.rafMax = dt; }
      P.frames++;
      P.jsSum += jsMs;
      P.bgSum += cur.bg;
      P.glSum += cur.gl;
      P.blitSum += cur.blit;
      P.ovlSum += cur.ovl;
      P.vidSum += vidMs;
      P.pcs = cur.pcs;
      P.blits = cur.blits;
      P.mode = cur.mode;
      P.buf = cur.buf;
      if (!P.lastFlush) P.lastFlush = now;
      if (now - P.lastFlush >= 450) {
        const n = Math.max(1, P.frames);
        const avgDt = P.rafSum > 0 ? (P.rafSum / n) : (now - P.lastFlush) / n;
        const fps = avgDt > 0 ? (1000 / avgDt) : 0;
        const glInfo = this.gl && !this.gl.lost ? 'webgl2' : 'canvas2d';
        const gpuName = this._gpuName || (() => {
          try {
            const g = this.gl?.gl;
            if (!g) return 'none';
            const ext = g.getExtension('WEBGL_debug_renderer_info');
            this._gpuName = ext ? g.getParameter(ext.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER);
          } catch { this._gpuName = 'unknown'; }
          return this._gpuName;
        })();
        const line1 = `FPS ${fps.toFixed(1)} | raf ${avgDt.toFixed(1)}ms (max ${P.rafMax.toFixed(0)}ms) | JS ${(P.jsSum / n).toFixed(1)}ms`;
        const line2 = `bg ${(P.bgSum / n).toFixed(1)} | gl ${(P.glSum / n).toFixed(1)} | blit ${(P.blitSum / n).toFixed(1)} | ovl ${(P.ovlSum / n).toFixed(1)} | vid ${(P.vidSum / n).toFixed(1)}`;
        const line3 = `${glInfo} ${P.mode} ${P.buf} | pcs ${P.pcs}/${this.client.geo.count} | blits ${P.blits} | seam:${S.seamStyle} sh:${S.pieceShadow}${S.hqShadows ? '+HQ' : ''}${this.client.video ? ' VID' : ''}`;
        const line4 = `GPU: ${gpuName}`;
        P.lastLine = `${line1}\n${line2}\n${line3}\n${line4}`;
        if (this.perfTextEl) this.perfTextEl.textContent = P.lastLine;
        P.frames = 0; P.rafSum = 0; P.rafMax = 0; P.jsSum = 0;
        P.bgSum = 0; P.glSum = 0; P.blitSum = 0; P.ovlSum = 0; P.vidSum = 0;
        P.lastFlush = now;
      }
    }
  }

  poseOf(g, now = performance.now()) {
    const a = this.anims.get(g.id);
    let pose = g;
    if (a) {
      let t = (now - a.t0) / a.dur;
      if (a.spin) {
        // поворот вокруг центра группы: угол и положение меняются вместе
        t = Math.max(0, Math.min(1, t));
        const e = 1 - Math.pow(1 - t, 3), th = a.spin.dir * e * Math.PI / 2;
        const cs = Math.cos(th), sn = Math.sin(th), dx = a.fx - a.spin.cx, dy = a.fy - a.spin.cy;
        pose = { x: a.spin.cx + cs * dx - sn * dy, y: a.spin.cy + sn * dx + cs * dy, rot: t >= 1 ? g.rot : a.spin.from, ang: t >= 1 ? undefined : a.spin.from * Math.PI / 2 + th, table: g.table };
      } else if (t < 0) pose = { x: a.fx, y: a.fy, rot: g.rot, table: g.table };
      else {
        t = Math.min(1, t);
        const e = 1 - Math.pow(1 - t, 3);
        pose = { x: a.fx + (g.x - a.fx) * e, y: a.fy + (g.y - a.fy) * e, rot: g.rot, table: g.table };
      }
    }
    const f = this.flipAnims.get(g.id);
    if (f) {
      const t = Math.max(0, Math.min(1, (now - f.t0) / f.dur));
      // кусочек «переворачивается»: сплющивается до ребра и раскрывается другой стороной
      const c = this.client.groupCenter(g, pose);
      pose = { ...pose, flipS: Math.max(0.02, Math.abs(Math.cos(Math.PI * t))), face: t < 0.5 ? f.from : !f.from, fcx: c.x, lift: 1 + Math.sin(Math.PI * t) * 0.08 };
    }
    return pose;
  }

  startFlipAnim(gid, from) {
    this.flipAnims.set(gid, { t0: performance.now(), dur: 320, from });
    this.sceneChanged();
  }

  isDraggingLocal(gid) { return !!this.drag && this.drag.ids.has(gid); }

  dragPose(it, view, D = this.drag) {
    const w = view.toWorld(D.cx, D.cy);
    const sh = this.dragShift(D, view, w);
    return { x: w.x + it.offX + sh.x, y: w.y + it.offY + sh.y, rot: it.rot, table: view.table };
  }

  // Всё, что несёшь, упирается в край стола одним целым: кусочки прижимаются к краю,
  // а не уезжают за него (и не сбиваются в кучу у края после отпускания)
  dragShift(D, view, w) {
    const key = `${w.x}|${w.y}|${view.table}|${D.items.length}|${D.items[0]?.rot}|${D.items[0]?.offX}|${D.items[0]?.offY}`;
    if (D.shiftKey === key) return D.shift;
    const C = this.client, B = C.board;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of D.items) {
      const g = C.group(it.gid);
      if (!g) continue;
      const c = C.groupCenter(g, { x: w.x + it.offX, y: w.y + it.offY, rot: it.rot });
      x0 = Math.min(x0, c.x); y0 = Math.min(y0, c.y); x1 = Math.max(x1, c.x); y1 = Math.max(y1, c.y);
    }
    const sh = { x: 0, y: 0 };
    if (B && x0 !== Infinity) {
      const pad = Math.min(C.geo.pw, C.geo.ph) * 0.3;
      const lx0 = B.x0 + pad, lx1 = B.x1 - pad, ly0 = B.y0 + pad, ly1 = B.y1 - pad;
      if (x1 - x0 <= lx1 - lx0) sh.x = x0 < lx0 ? lx0 - x0 : x1 > lx1 ? lx1 - x1 : 0;
      if (y1 - y0 <= ly1 - ly0) sh.y = y0 < ly0 ? ly0 - y0 : y1 > ly1 ? ly1 - y1 : 0;
    }
    D.shiftKey = key; D.shift = sh;
    return sh;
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

  // ======================= мышь и тач =======================
  attachInput(v) {
    const c = v.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(v, e));
    c.addEventListener('pointermove', (e) => this.onHoverMove(v, e));
    c.addEventListener('pointerleave', () => { if (this.hover?.view === v) { this.hover = null; this.dirty(); } });
    c.addEventListener('wheel', (e) => this.onWheel(v, e), { passive: false });
    c.addEventListener('touchstart', (e) => this.onTouchStart(v, e), { passive: false });
    c.addEventListener('touchmove', (e) => this.onTouchMove(v, e), { passive: false });
    c.addEventListener('touchend', (e) => this.onTouchEnd(v, e), { passive: false });
    c.addEventListener('touchcancel', (e) => this.onTouchEnd(v, e, true), { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('auxclick', (e) => e.preventDefault());
    if (!this.onWinMove) {
      this.onWinMove = (e) => this.onMove(e);
      this.onWinUp = (e) => this.onUp(e);
      window.addEventListener('pointermove', this.onWinMove, true);
      window.addEventListener('pointerup', this.onWinUp, true);
      this.onChordDown = (e) => { if (this.drag && (e.button === 1 || e.button === 2)) { e.preventDefault(); this.chordDown(e); } };
      this.onChordUp = (e) => { if (this.drag?.rpan && e.button === this.drag.rpan.button) this.chordUp(e); };
      window.addEventListener('mousedown', this.onChordDown, true);
      window.addEventListener('mouseup', this.onChordUp, true);
    }
  }

  _clearTouchLong() {
    if (this._touchLongTimer) {
      clearTimeout(this._touchLongTimer);
      this._touchLongTimer = null;
    }
  }

  _clearTouchPending() {
    if (this._touchDragTimer) {
      clearTimeout(this._touchDragTimer);
      this._touchDragTimer = null;
    }
  }

  _commitPendingTouchDrag(curX, curY) {
    this._clearTouchPending();
    const T = this.touch;
    if (!T || T.mode !== 'pending_drag') return false;
    const { view: v, g, group, inSel, sx, sy, w, id1, t0 } = T;
    if (!this.client.group(g.id)) { this.touch = null; return false; }
    if (!inSel && this.selection.size) this.selection.clear();
    this.startDrag(v, { clientX: sx, clientY: sy }, group, w, g);
    if (!this.drag) { this.touch = null; return false; }
    if (curX !== undefined && curY !== undefined) {
      this.drag.cx = curX;
      this.drag.cy = curY;
      if (Math.hypot(curX - sx, curY - sy) > Math.max(9, getSettings().dragThreshold || 4)) {
        this.drag.moved = true;
      }
    }
    this.touch = { view: v, mode: 'drag', id1, sx, sy, t0, longOpened: false };
    this._clearTouchLong();
    if (!this.drag.moved) {
      this._touchLongTimer = setTimeout(() => {
        if (!this.touch || this.touch.mode !== 'drag' || this.drag?.moved) return;
        this.touch.longOpened = true;
        const gid = g.id;
        this.endDrag(true);
        this.selection.clear();
        if (this.client.group(gid)) this.selection.add(gid);
        this.dirty();
        this.openContextMenu(v, { clientX: sx, clientY: sy }, { forSelection: true });
      }, 420);
    }
    return true;
  }

  _findTouch(touchList, id) {
    for (let i = 0; i < touchList.length; i++) {
      if (touchList[i].identifier === id) return touchList[i];
    }
    return null;
  }

  _startPinch(v, t1, t2) {
    this._clearTouchLong();
    this._clearTouchPending();
    v.updateBounds();
    const mx = (t1.clientX + t2.clientX) / 2;
    const my = (t1.clientY + t2.clientY) / 2;
    const dist = Math.max(12, Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY));
    this.touch = {
      view: v,
      mode: 'pinch',
      id1: t1.identifier,
      id2: t2.identifier,
      mx0: mx,
      my0: my,
      prevMx: mx,
      prevMy: my,
      dist0: dist,
      prevDist: dist,
      pinchActive: false,
    };
  }

  _teleportSelectionTo(v, w) {
    const C = this.client;
    const ids = [...this.selection].filter((id) => {
      const g = C.group(id);
      return g && !g.locked && g.table === v.table;
    });
    if (!ids.length) return false;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of ids) {
      const g = C.group(id);
      const b = C.groupWorldBox(g);
      x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0);
      x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1);
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const dx = w.x - cx, dy = w.y - cy;
    const items = ids.map((id) => {
      const g = C.group(id);
      return { gid: id, x: g.x + dx, y: g.y + dy, rot: g.rot };
    });
    this.markLocalActivity();
    this.lastSnapPoint = { x: w.x, y: w.y, table: v.table };
    this.selection.clear();
    this.applyPlace(items, { snap: true, animate: { dur: 210, stagger: 0 } });
    sfx.drop();
    this.dirty();
    return true;
  }

  onTouchStart(v, e) {
    e.preventDefault();
    closeMenu();
    if (this.mobFabOpen) this._setMobFabOpen(false);
    if (getSettings().hudAutoHide && !this._hudFaded) this._setHudFaded(true);
    v.updateBounds();
    this.activeView = v;
    const C = this.client;
    const touches = e.touches;

    // 2 fingers -> smooth 2-finger pan + pinch-zoom everywhere (zero pick sound/flash on piles!)
    if (touches.length >= 2) {
      this._clearTouchPending();
      if (this.touch?.mode === 'drag' && this.drag?.moved && (performance.now() - this.touch.t0) >= 240) {
        this._clearTouchLong();
        const t2 = [...touches].find((x) => x.identifier !== this.touch.id1);
        if (t2) {
          this.touch.mode = 'drag_pan';
          this.touch.id2 = t2.identifier;
          this.touch.panSx = t2.clientX;
          this.touch.panSy = t2.clientY;
          this.touch.panCam = { ...v.cam };
        }
        return;
      }
      if (this.rectView) { this.rectView.rect = null; this.rectView = null; this.dirty(); }
      if (this.drag) this.endDrag(true);
      this._startPinch(v, touches[0], touches[1]);
      return;
    }

    if (touches.length !== 1) return;
    const t0 = touches[0];
    this.lastPointer = { x: t0.clientX, y: t0.clientY };
    const w = v.toWorld(t0.clientX, t0.clientY);

    // Box-select toggle mode from Mobile FAB
    const rectAllowed = !this.opt.noRectSelect && !this.opt.noMultiSelect;
    if (this.touchSelectMode && rectAllowed) {
      this.selection.clear();
      v.rect = { x0: w.x, y0: w.y, x1: w.x, y1: w.y };
      this.rectView = v;
      this.touch = { view: v, mode: 'rect', id1: t0.identifier, sx: t0.clientX, sy: t0.clientY };
      this.dirty();
      return;
    }

    const hit = v.hitTest(w.x, w.y);
    if (hit && !hit.g.locked) {
      const g = hit.g;
      const inSel = this.selection.has(g.id);
      const group = inSel ? [...this.selection].filter((id) => C.group(id)?.table === v.table) : [g.id];
      const sx = t0.clientX, sy = t0.clientY;
      // Never auto-grab on a timer: only start dragging once 1 finger actually moves (>7px),
      // so resting a finger or placing 2 fingers on a pile NEVER grabs or makes a pick sound!
      this.touch = {
        view: v, mode: 'pending_drag', id1: t0.identifier,
        sx, sy, w, g, group, inSel, t0: performance.now(), longOpened: false,
      };
      this._clearTouchPending();
      this._clearTouchLong();
      this._touchLongTimer = setTimeout(() => {
        if (!this.touch || this.touch.mode !== 'pending_drag') return;
        this.touch.longOpened = true;
        this.selection.clear();
        if (C.group(g.id)) this.selection.add(g.id);
        this.dirty();
        this.openContextMenu(v, { clientX: sx, clientY: sy }, { forSelection: true });
      }, 480);
      return;
    }

    // Empty board or locked piece -> 1-finger pan + long-press context menu
    // In Tap-to-Place mode keep selection alive so user can pan/zoom before tapping destination!
    if (!hit && this.selection.size && !getSettings().touchTapPlace) { this.selection.clear(); this.dirty(); }
    const sx = t0.clientX, sy = t0.clientY;
    this.touch = {
      view: v, mode: 'pan', id1: t0.identifier,
      sx, sy, cam: { ...v.cam }, moved: false, t0: performance.now(), longOpened: false,
    };
    this._clearTouchLong();
    this._touchLongTimer = setTimeout(() => {
      if (!this.touch || this.touch.mode !== 'pan' || this.touch.moved) return;
      this.touch.longOpened = true;
      this.openContextMenu(v, { clientX: sx, clientY: sy });
    }, 520);
  }

  onTouchMove(v, e) {
    e.preventDefault();
    const T = this.touch;
    if (!T) return;
    const touches = e.touches;

    if (T.mode === 'pending_drag') {
      const t1 = this._findTouch(touches, T.id1);
      if (!t1) return;
      if (Math.hypot(t1.clientX - T.sx, t1.clientY - T.sy) > 7) {
        this._clearTouchLong();
        this._commitPendingTouchDrag(t1.clientX, t1.clientY);
        this.dirty();
        this.sendDrag();
      }
      return;
    }

    if (T.mode === 'pinch') {
      const t1 = this._findTouch(touches, T.id1);
      const t2 = this._findTouch(touches, T.id2);
      if (!t1 || !t2) return;
      const mx = (t1.clientX + t2.clientX) / 2;
      const my = (t1.clientY + t2.clientY) / 2;
      const dist = Math.max(12, Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY));
      // Smooth incremental pan (locked zoom while sliding 2 fingers together)
      v.cam.x -= (mx - T.prevMx) / v.cam.zoom;
      v.cam.y -= (my - T.prevMy) / v.cam.zoom;
      // Only unlock zoom on clear intentional pinch/spread (prevents accidental zoom during 2-finger pan)
      if (!T.pinchActive) {
        const dDist = Math.abs(dist - T.dist0);
        const ratioDelta = Math.abs(dist / Math.max(12, T.dist0) - 1);
        const panDist = Math.hypot(mx - T.mx0, my - T.my0);
        if ((dDist >= 26 && ratioDelta >= 0.14 && dDist >= panDist * 0.45) || dDist >= 48) {
          T.pinchActive = true;
          T.prevDist = dist;
        }
      }
      if (T.pinchActive && Math.abs(dist - T.prevDist) >= 1.5) {
        const before = v.toWorld(mx, my);
        const lim = v.zoomLimits();
        v.cam.zoom = Math.max(lim.min, Math.min(lim.max, v.cam.zoom * (dist / Math.max(12, T.prevDist))));
        const after = v.toWorld(mx, my);
        v.cam.x += before.x - after.x;
        v.cam.y += before.y - after.y;
        T.prevDist = dist;
      }
      T.prevMx = mx;
      T.prevMy = my;
      v.clampCam();
      this.dirty();
      return;
    }

    if (T.mode === 'rect' && this.rectView) {
      const t1 = this._findTouch(touches, T.id1);
      if (!t1) return;
      const w = v.toWorld(t1.clientX, t1.clientY);
      this.rectView.rect.x1 = w.x;
      this.rectView.rect.y1 = w.y;
      this.dirty();
      return;
    }

    if (T.mode === 'drag_pan' && this.drag) {
      const t1 = this._findTouch(touches, T.id1);
      const t2 = this._findTouch(touches, T.id2);
      if (t2) {
        const dx = t2.clientX - T.panSx, dy = t2.clientY - T.panSy;
        v.cam.x = T.panCam.x - dx / v.cam.zoom;
        v.cam.y = T.panCam.y - dy / v.cam.zoom;
        v.clampCam();
        this.drag.moved = true;
      }
      if (t1) {
        this.drag.cx = t1.clientX;
        this.drag.cy = t1.clientY;
        this.drag.overView = v;
        this.lastPointer = { x: t1.clientX, y: t1.clientY };
      }
      this.dirty();
      this.sendDrag();
      return;
    }

    if (T.mode === 'drag' && this.drag) {
      const t1 = this._findTouch(touches, T.id1);
      if (!t1) return;
      const dist = Math.hypot(t1.clientX - T.sx, t1.clientY - T.sy);
      if (dist > Math.max(9, getSettings().dragThreshold || 4)) {
        this._clearTouchLong();
        this.drag.moved = true;
      }
      this.drag.cx = t1.clientX;
      this.drag.cy = t1.clientY;
      this.lastPointer = { x: t1.clientX, y: t1.clientY };
      for (const vw of this.views) vw.updateBounds();
      const over = this.viewAt(t1.clientX, t1.clientY) || v;
      this.drag.overView = over;
      this.drag.overPanel = over ? null : this.panel.tableAt(t1.clientX, t1.clientY);
      this.panel.highlightDrop(this.drag.overPanel);
      this.dirty();
      this.sendDrag();
      return;
    }

    if (T.mode === 'pan') {
      const t1 = this._findTouch(touches, T.id1);
      if (!t1) return;
      const dx = t1.clientX - T.sx, dy = t1.clientY - T.sy;
      if (!T.moved && Math.hypot(dx, dy) > 7) {
        T.moved = true;
        this._clearTouchLong();
      }
      if (T.moved) {
        v.cam.x = T.cam.x - dx / v.cam.zoom;
        v.cam.y = T.cam.y - dy / v.cam.zoom;
        v.clampCam();
        this.dirty();
      }
    }
  }

  onTouchEnd(v, e, canceled = false) {
    e.preventDefault();
    const T = this.touch;
    if (!T) return;
    const touches = e.touches;

    if (T.mode === 'pinch') {
      if (!canceled && touches.length === 1) {
        // Transition smoothly to 1-finger pan with zero camera jump
        const rem = touches[0];
        this.touch = {
          view: v, mode: 'pan', id1: rem.identifier,
          sx: rem.clientX, sy: rem.clientY, cam: { ...v.cam }, moved: true, t0: 0, longOpened: false,
        };
      } else if (touches.length === 0) {
        this.touch = null;
      }
      return;
    }

    if (T.mode === 'drag_pan') {
      const t1 = this._findTouch(touches, T.id1);
      const t2 = this._findTouch(touches, T.id2);
      if (!t2 && t1) {
        // 2nd finger lifted: keep carrying the piece with 1st finger
        T.mode = 'drag';
        delete T.id2;
        return;
      }
      if (!t1) {
        if (this.drag) this.finishDrag(this.drag);
        if (!canceled && t2) {
          this.touch = {
            view: v, mode: 'pan', id1: t2.identifier,
            sx: t2.clientX, sy: t2.clientY, cam: { ...v.cam }, moved: true, t0: 0, longOpened: false,
          };
        } else {
          this.touch = null;
        }
        return;
      }
      return;
    }

    if (T.mode === 'rect') {
      if (this.rectView) {
        const rv = this.rectView;
        for (const g of rv.groupsInRect(rv.rect)) this.selection.add(g.id);
        rv.rect = null;
        this.rectView = null;
        this.touchSelectMode = false;
        this._updateMobileFab?.();
        this.dirty();
      }
      if (touches.length === 0) this.touch = null;
      return;
    }

    if (T.mode === 'pending_drag') {
      if (this._findTouch(touches, T.id1)) return;
      this._clearTouchPending();
      this._clearTouchLong();
      const { g, group, w, longOpened } = T;
      this.touch = null;
      if (canceled || longOpened) return;
      const cur = this.client.group(g.id);
      if (!cur) return;
      if (cur.flipped && cur.pieces.length === 1) {
        this.flip([cur.id]);
        return;
      }
      if (getSettings().touchTapPlace) {
        if (this.selection.size > 0) {
          if (this.selection.has(cur.id)) {
            if (this.opt.rotation && getSettings().clickRotate !== false) this.rotate([...this.selection], 1);
            else { this.selection.clear(); this.dirty(); }
          } else {
            this._teleportSelectionTo(v, w);
          }
        } else {
          this.selection.clear();
          this.selection.add(cur.id);
          sfx.pick();
          this.dirty();
        }
        return;
      }
      if (this.opt.rotation && getSettings().clickRotate !== false) {
        this.rotate(group, 1);
      } else {
        this.selection.clear();
        for (const id of group) if (this.client.group(id)) this.selection.add(id);
        this.dirty();
      }
      return;
    }

    if (T.mode === 'drag') {
      if (this._findTouch(touches, T.id1)) return;
      this._clearTouchLong();
      const D = this.drag;
      const longOpened = T.longOpened;
      const dt = performance.now() - T.t0;
      this.touch = null;
      if (longOpened || !D) return;
      if (canceled) { this.endDrag(true); return; }
      if (!D.moved && dt < 340) {
        const g = D.pressed && this.client.group(D.pressed.id);
        if (g && g.flipped && g.pieces.length === 1) {
          this.endDrag(true);
          this.flip([g.id]);
          return;
        }
        const ids = D.items.map((it) => it.gid);
        this.endDrag(true);
        if (this.opt.rotation && getSettings().clickRotate !== false) {
          this.rotate(ids, 1);
        } else {
          this.selection.clear();
          for (const id of ids) if (this.client.group(id)) this.selection.add(id);
          this.dirty();
        }
        return;
      }
      this.finishDrag(D);
      return;
    }

    if (T.mode === 'pan') {
      if (this._findTouch(touches, T.id1)) return;
      this._clearTouchLong();
      const wasTap = !canceled && !T.moved && !T.longOpened;
      const sx = T.sx, sy = T.sy;
      this.touch = null;
      if (wasTap && getSettings().touchTapPlace && this.selection.size > 0) {
        v.updateBounds();
        this._teleportSelectionTo(v, v.toWorld(sx, sy));
      }
    }
  }

  buildMobileFab() {
    const isTouchEnv = platform.caps.mobile || window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 820;
    this.mobFabWrap = el('div', { class: 'mob-fab-wrap' + (isTouchEnv ? '' : ' desktop-hide') });
    this.mobFabMenu = el('div', { class: 'mob-fab-menu hidden' });
    this.mobFabBtn = el('button', {
      type: 'button',
      class: 'mob-fab-btn',
      'data-tip': 'Quick actions',
      html: iconSvg('sparkle', 22),
    });

    // Make FAB draggable freely across the whole screen (safe-area aware)
    let dragSt = null;
    this.mobFabBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const wasFaded = !!this.mobFabWrap?.classList.contains('fab-faded');
      this._wakeMobFab();
      const br = this.mobFabBtn.getBoundingClientRect();
      dragSt = {
        id: e.pointerId,
        sx: e.clientX, sy: e.clientY,
        rx: window.innerWidth - br.right,
        by: window.innerHeight - br.bottom,
        moved: false,
        wasFaded,
      };
      try { this.mobFabBtn.setPointerCapture(e.pointerId); } catch {}
    });
    this.mobFabBtn.addEventListener('pointermove', (e) => {
      if (!dragSt || e.pointerId !== dragSt.id) return;
      const dx = e.clientX - dragSt.sx, dy = e.clientY - dragSt.sy;
      if (!dragSt.moved && Math.hypot(dx, dy) > 8) dragSt.moved = true;
      if (!dragSt.moved) return;
      const cs = getComputedStyle(document.documentElement);
      const sTop = parseFloat(cs.getPropertyValue('--safe-top')) || 0;
      const sBot = parseFloat(cs.getPropertyValue('--safe-bottom')) || 0;
      const nr = Math.max(10, Math.min(window.innerWidth - 62, dragSt.rx - dx));
      const nb = Math.max(12 + sBot, Math.min(window.innerHeight - 64 - sTop, dragSt.by - dy));
      this.mobFabWrap.style.right = Math.round(nr) + 'px';
      this.mobFabWrap.style.bottom = Math.round(nb) + 'px';
      this._orientMobFabMenu();
    });
    const endFabDrag = (e) => {
      if (!dragSt || e.pointerId !== dragSt.id) return;
      const wasMoved = dragSt.moved;
      const wasFaded = dragSt.wasFaded;
      dragSt = null;
      // First tap on completely hidden FAB reveals it cleanly; second tap opens its menu
      if (!wasMoved && !wasFaded) this._setMobFabOpen(!this.mobFabOpen);
    };
    this.mobFabBtn.addEventListener('pointerup', endFabDrag);
    this.mobFabBtn.addEventListener('pointercancel', endFabDrag);

    this.mobFabWrap.append(this.mobFabMenu, this.mobFabBtn);
    this.workspace.append(this.mobFabWrap);
    this._updateMobileFab();
    this._syncMobFabFade();
  }

  _wakeMobFab() {
    clearTimeout(this._fabFadeTimer);
    this.mobFabWrap?.classList.remove('fab-faded');
    if (getSettings().mobFabAutoFade !== false && !this.mobFabOpen && !this.touchSelectMode) {
      this._fabFadeTimer = setTimeout(() => {
        if (!this.mobFabOpen && !this.touchSelectMode && getSettings().mobFabAutoFade !== false) {
          this.mobFabWrap?.classList.add('fab-faded');
        }
      }, 2800);
    }
  }

  _syncMobFabFade() {
    clearTimeout(this._fabFadeTimer);
    if (getSettings().mobFabAutoFade === false || this.mobFabOpen || this.touchSelectMode) {
      this.mobFabWrap?.classList.remove('fab-faded');
    } else {
      this._wakeMobFab();
    }
  }

  _orientMobFabMenu() {
    if (!this.mobFabWrap || !this.mobFabBtn) return;
    const br = this.mobFabBtn.getBoundingClientRect();
    const onLeft = br.left + br.width / 2 < window.innerWidth / 2;
    const onTop = br.top + br.height / 2 < window.innerHeight * 0.48;
    this.mobFabWrap.classList.toggle('on-left', onLeft);
    this.mobFabWrap.classList.toggle('on-top', onTop);
  }

  _setMobFabOpen(open) {
    this.mobFabOpen = !!open;
    if (!this.mobFabMenu || !this.mobFabBtn) return;
    this.mobFabMenu.classList.toggle('hidden', !this.mobFabOpen);
    this.mobFabBtn.classList.toggle('on', this.mobFabOpen);
    if (this.mobFabOpen) {
      this._orientMobFabMenu();
      this._updateMobileFab();
    }
    this._syncMobFabFade();
  }

  _updateMobileFab() {
    if (!this.mobFabMenu) return;
    const o = this.opt;
    const targetIds = () => {
      if (this.selection.size) return [...this.selection];
      if (this.hover?.g) return [this.hover.g.id];
      return [];
    };
    const item = (ic, label, fn, { active = false, show = true } = {}) => {
      if (!show) return null;
      return el('button', {
        type: 'button',
        class: 'mob-fab-item' + (active ? ' on' : ''),
        onclick: (e) => { e.stopPropagation(); fn(); this._updateMobileFab(); },
      }, el('span', { class: 'mob-fab-ico', html: iconSvg(ic, 18) }), el('span', {}, label));
    };

    const rectAllowed = !o.noRectSelect && !o.noMultiSelect;
    const nodes = [
      item('rotccw', 'Rotate L', () => { const ids = targetIds(); if (ids.length) this.rotate(ids, -1); else toast('Tap a piece first', 'info', 1600); }, { show: !!o.rotation }),
      item('rotcw', 'Rotate R', () => { const ids = targetIds(); if (ids.length) this.rotate(ids, 1); else toast('Tap a piece first', 'info', 1600); }, { show: !!o.rotation }),
      item('flip', 'Flip', () => { const ids = targetIds(); if (ids.length) this.flip(ids); else toast('Tap a piece first', 'info', 1600); }, { show: !!o.flip }),
      item('lock', 'Lock', () => { const ids = targetIds(); if (ids.length) this.toggleLock(ids); else toast('Tap a piece first', 'info', 1600); }),
      item('select', 'Box select', () => {
        this.touchSelectMode = !this.touchSelectMode;
        this._setMobFabOpen(false);
        if (this.touchSelectMode) toast('Drag on board to select pieces', 'info', 2000);
      }, { active: this.touchSelectMode, show: rectAllowed }),
      item('send', 'Tap move', () => {
        const next = !getSettings().touchTapPlace;
        setSettings({ touchTapPlace: next });
        this._setMobFabOpen(false);
        toast(next ? 'Tap-to-move enabled: tap piece, then tap destination' : 'Tap-to-move disabled', 'info', 2200);
      }, { active: !!getSettings().touchTapPlace }),
      item('undo', 'Undo', () => this.undo()),
      item('edges', 'Edges', () => this.toggleEdges(), { active: this.edgesOnly, show: !o.noEdgeHighlight }),
      item('image', 'Reference', () => { this.togglePreview(); this._setMobFabOpen(false); }, { active: !!this.preview?.isOpen(), show: !o.noPreview }),
      item('ghost', 'Ghost', () => this.toggleGhost(), { active: this.ghost, show: !o.noGhost }),
      item('pocket', 'Pocket', () => { this.pocket.toggle(); this._setMobFabOpen(false); }),
      item('map', 'Mini-map', () => { this.minimap.toggle(); this._setMobFabOpen(false); }, { show: !o.noMinimap }),
      item('focus', 'Fit all', () => { this.mainView.fitAll(); this._setMobFabOpen(false); }),
      item('eyeOff', 'Auto-hide', () => { this.toggleHudAutoHide(); this._setMobFabOpen(false); }, { active: !!getSettings().hudAutoHide }),
      item('eye', 'Zen mode', () => { this.toggleZen(); this._setMobFabOpen(false); }, { active: this.zen }),
    ].filter(Boolean);

    this.mobFabMenu.replaceChildren(...nodes);
    this.mobFabBtn?.classList.toggle('select-active', this.touchSelectMode);
  }

  onHoverMove(v, e) {
    if (e.pointerType === 'touch') return;
    this.activeView = v;
    this.lastPointer = { x: e.clientX, y: e.clientY };
    if (this.magnifier?.on) this.magnifier.place();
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
    if (e.pointerType === 'touch') return;
    closeMenu();
    v.updateBounds();
    v.canvas.focus({ preventScroll: true });
    this.activeView = v;
    const w = v.toWorld(e.clientX, e.clientY);
    this.lastPointer = { x: e.clientX, y: e.clientY };
    const S = getSettings();
    const C = this.client;

    // кусочек в руке + ПКМ (или колёсико): тянешь - стол едет под кусочком, просто клик ПКМ - поворот
    if (this.drag && (e.button === 2 || e.button === 1)) { this.chordDown(e); return; }
    if (this.drag && this.drag.clickMode && e.button === 0) {
      // режим «клик - взять, клик - положить»: этот клик кладёт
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

  // Кусочки в руке: Пробел - плавно расползаются в ровную сетку вокруг курсора,
  // Shift+Пробел - плавно съёживаются обратно, как были.
  heldLayout(mode) {
    const D = this.drag, C = this.client;
    if (!D || D.items.length < 2) return;
    const now = performance.now();
    const cur = new Map(D.items.map((it) => [it.gid, [it.offX, it.offY]]));
    let to;
    if (mode === 'back') {
      if (!D.layoutHome) return;
      to = D.layoutHome;
    } else {
      if (!D.layoutHome) D.layoutHome = cur;
      // по строкам, в том порядке, как кусочки лежали в руке
      const info = D.items.map((it) => {
        const g = C.group(it.gid), b = C.groupImageBox(g);
        const lx = (b.x0 + b.x1) / 2, ly = (b.y0 + b.y1) / 2, [cx, cy] = rotPoint(it.rot, lx, ly);
        const wb = it.rot % 2 ? b.y1 - b.y0 : b.x1 - b.x0, hb = it.rot % 2 ? b.x1 - b.x0 : b.y1 - b.y0;
        return { it, cx, cy, w: wb, h: hb, px: it.offX + cx, py: it.offY + cy };
      }).sort((a, b) => (a.py - b.py) || (a.px - b.px));
      const gap = Math.min(C.geo.pw, C.geo.ph) * 0.25;
      const cols = Math.max(1, Math.round(Math.sqrt(info.length * 1.4)));
      const rows = [];
      for (let i = 0; i < info.length; i += cols) rows.push(info.slice(i, i + cols));
      const rowH = rows.map((r) => Math.max(...r.map((x) => x.h)));
      const rowW = rows.map((r) => r.reduce((a, x) => a + x.w, 0) + gap * (r.length - 1));
      const totalH = rowH.reduce((a, b) => a + b, 0) + gap * (rows.length - 1);
      to = new Map();
      let y = -totalH / 2;
      rows.forEach((r, ri) => {
        let x = -rowW[ri] / 2;
        for (const q of r) {
          const ccx = x + q.w / 2, ccy = y + rowH[ri] / 2; // центр ячейки относительно курсора
          to.set(q.it.gid, [ccx - q.cx, ccy - q.cy]);
          x += q.w + gap;
        }
        y += rowH[ri] + gap;
      });
    }
    // каждый кусочек ползёт на своё место со своей небольшой задержкой
    const order = D.items.map((it) => it.gid);
    D.layoutAnim = { t0: now, dur: 620, from: cur, to, delay: new Map(order.map((id, i) => [id, (i / Math.max(1, order.length - 1)) * 260])) };
    if (mode === 'back') D.layoutAnim.done = () => { D.layoutHome = null; };
    sfx.pour(Math.min(20, D.items.length));
    this.dirty();
  }

  stepHeldLayout(now) {
    const D = this.drag, A = D?.layoutAnim;
    if (!A) return false;
    let running = false;
    for (const it of D.items) {
      const f = A.from.get(it.gid), t2 = A.to.get(it.gid);
      if (!f || !t2) continue;
      let t = (now - A.t0 - (A.delay.get(it.gid) || 0)) / A.dur;
      if (t < 1) running = true;
      t = Math.max(0, Math.min(1, t));
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      it.offX = f[0] + (t2[0] - f[0]) * e; it.offY = f[1] + (t2[1] - f[1]) * e;
    }
    if (!running) { D.layoutAnim = null; A.done?.(); }
    this.sendDrag();
    return true;
  }

  // Вторая кнопка мыши, пока кусочек в руке. Браузер не присылает pointerdown/pointerup для кнопки,
  // нажатой поверх уже зажатой, поэтому слушаем ещё и mousedown/mouseup.
  chordDown(e) {
    const D = this.drag;
    if (!D || D.rpan) return;
    for (const v of this.views) v.updateBounds();
    const pv = D.overView || this.viewAt(e.clientX, e.clientY) || D.sourceView;
    D.rpan = { view: pv, button: e.button, shift: e.shiftKey, sx: e.clientX, sy: e.clientY, cam: { ...pv.cam }, moved: false, fx: D.cx, fy: D.cy };
  }

  chordUp(e) {
    const D = this.drag, r = D?.rpan;
    if (!r || e.button !== r.button) return;
    D.rpan = null;
    r.view.canvas.style.cursor = 'grabbing';
    if (r.moved) { D.cx = e.clientX; D.cy = e.clientY; this.dirty(); return; }
    if (r.button !== 2) return;
    // клик ПКМ, пока держишь кусочки, - кладём их на место и показываем меню для них
    const ids = D.items.map((it) => it.gid);
    D.overView = this.viewAt(e.clientX, e.clientY) || D.overView;
    this.finishDrag(D);
    const v = D.overView || r.view;
    this.selection.clear();
    for (const id of ids) if (this.client.group(id)) this.selection.add(id);
    this.dirty();
    setTimeout(() => this.openContextMenu(v, e, { forSelection: true }), 30);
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
    this.markLocalActivity();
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
    if (e.pointerType === 'touch') return;
    this.lastPointer = { x: e.clientX, y: e.clientY };
    if (this.magnifier?.on) requestAnimationFrame(() => this.magnifier.place());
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
    if (D.rpan) {
      // стол едет за мышью, а кусочек остаётся под курсором
      const r = D.rpan, dx = e.clientX - r.sx, dy = e.clientY - r.sy;
      if (!r.moved && Math.abs(dx) + Math.abs(dy) > 4) { r.moved = true; r.view.canvas.style.cursor = 'move'; }
      if (r.moved) {
        r.view.cam.x = r.cam.x - dx / r.view.cam.zoom;
        r.view.cam.y = r.cam.y - dy / r.view.cam.zoom;
        r.view.clampCam();
        D.moved = true;
        D.cx = e.clientX; D.cy = e.clientY; // кусочек летит вместе с курсором
        this.dirty();
        this.sendDrag();
      }
      return;
    }
    D.cx = e.clientX; D.cy = e.clientY;
    if (Math.abs(D.cx - D.sx) + Math.abs(D.cy - D.sy) > getSettings().dragThreshold) D.moved = true;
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
    if (e.pointerType === 'touch') return;
    const S = getSettings();
    if (this.pan) {
      const p = this.pan;
      this.pan = null;
      p.view.canvas.style.cursor = 'default';
      if (p.right && !p.moved) {
        const w = p.view.toWorld(e.clientX, e.clientY), hit = p.view.hitTest(w.x, w.y);
        if (hit && this.opt.rotation && !hit.g.locked && !hit.g.flipped && getSettings().clickRotate !== false) {
          this.rotate(this.selection.has(hit.g.id) ? [...this.selection] : [hit.g.id], 1);
        } else this.openContextMenu(p.view, e);
      }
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
    if (D?.rpan && e.button === D.rpan.button) { this.chordUp(e); return; }
    if (!D || D.clickMode || e.button !== 0) return;
    if (!D.moved) {
      const g = D.pressed && this.client.group(D.pressed.id);
      // клик по кусочку рубашкой вверх - перевернуть
      if (g && g.flipped && g.pieces.length === 1) {
        this.endDrag(true);
        this.flip([g.id]);
        return;
      }
      if (S.pickMode === 'click' && !D.fromKeyHold) {
        D.clickMode = true;
        this.showHint('Piece in hand: click - drop, ← → - rotate, RMB - menu, Esc - put back');
        return;
      }
      const rotated = D.items.some((it) => this.client.group(it.gid)?.rot !== it.rot);
      if (rotated) { this.finishDrag(D); return; }
      const ids = D.items.map((it) => it.gid);
      this.endDrag(true);
      // клик ЛКМ по кусочку - поворот влево (ПКМ - вправо)
      if (this.opt.rotation && S.clickRotate !== false) this.rotate(ids, -1);
      return;
    }
    this.finishDrag(D);
  }

  finishDrag(D) {
    const C = this.client;
    this.drag = null;
    this.keyGrabCode = null;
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
    this.markLocalActivity();
    { const w = view.toWorld(D.cx, D.cy); this.lastSnapPoint = { x: w.x, y: w.y, table: view.table }; }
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
    if (this.drag && S.wheelDuringDrag === 'rotate' && this.opt.rotation) { this.rotateDrag(d > 0 ? 1 : -1); return; }
    let factor = Math.pow(1.0018, -d * (e.deltaMode === 1 ? 30 : 1) * S.zoomSpeed);
    if (S.invertZoom) factor = 1 / factor;
    v.zoomAt(e.clientX, e.clientY, factor);
    if (this.drag) this.sendDrag();
  }

  rotateDrag(dir) {
    const D = this.drag;
    if (!D) return;
    const C = this.client;
    for (const it of D.items) {
      const g = C.group(it.gid);
      const b = g ? C.groupImageBox(g) : null;
      const lx = b ? (b.x0 + b.x1) / 2 : 0, ly = b ? (b.y0 + b.y1) / 2 : 0; // центр группы в координатах картинки
      const nr = (((it.rot + dir) % 4) + 4) % 4;
      const [ax, ay] = rotPoint(it.rot, lx, ly), [bx, by] = rotPoint(nr, lx, ly);
      it.offX += ax - bx; it.offY += ay - by; // центр остаётся на месте
      it.rot = nr;
    }
    sfx.rotate();
    this.dirty();
    this.sendDrag();
  }

  // вспышка-круг в месте соединения
  flashSnap(m) {
    const C = this.client;
    const g = (m.gid && C.group(m.gid)) || null;
    const p = this.lastSnapPoint;
    if (!p) return;
    this.flashes.push({ x: p.x, y: p.y, table: p.table, t0: performance.now() });
    if (this.flashes.length > 12) this.flashes.shift();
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
  applyPlace(items, { snap = false, undo = true, animate = null } = {}) {
    const C = this.client;
    if (!items.length) return;
    if (undo) this.pushUndo({ kind: 'place', before: this.snapshotOf(items.map((i) => i.gid)) });
    // плавно: каждый кусочек по очереди «доезжает» на своё место, ряд за рядом
    let order = null;
    const now = performance.now();
    if (animate) {
      order = new Map([...items].sort((a, b) => (Math.round(a.y / 40) - Math.round(b.y / 40)) || (a.x - b.x)).map((it, i) => [it.gid, i]));
    }
    for (const it of items) {
      const g = C.group(it.gid);
      if (!g) continue;
      if (animate) {
        const from = this.poseOf(g, now);
        const n = items.length, i = order.get(it.gid);
        const total = Math.min(animate.stagger ?? 1100, n * 28);
        this.anims.set(g.id, { fx: from.x, fy: from.y, t0: now + (n > 1 ? (i / (n - 1)) * total : 0), dur: animate.dur ?? 560 });
      }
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
    if (!this.opt.rotation) { toast('Rotation is off in the room rules', 'info', 1500); return; }
    if (this.drag) { this.rotateDrag(dir); return; }
    const C = this.client;
    const items = [];
    for (const id of ids) {
      const g = C.group(id);
      if (!g || g.locked) continue;
      const c = C.groupCenter(g);
      const [vx, vy] = rotPoint(dir, g.x - c.x, g.y - c.y);
      items.push({ gid: id, x: c.x + vx, y: c.y + vy, rot: (((g.rot + dir) % 4) + 4) % 4 });
      // плавно: группа поворачивается вокруг своего центра
      this.anims.set(id, { fx: g.x, fy: g.y, t0: performance.now(), dur: 200, spin: { from: g.rot, dir, cx: c.x, cy: c.y } });
    }
    this.applyPlace(items, { snap: true });
    if (items.length) sfx.rotate();
  }

  flip(ids, pivot = null) {
    const C = this.client;
    const singles = ids.filter((id) => {
      const g = C.group(id);
      return g && g.pieces.length === 1 && !g.locked && (g.flipped || this.opt.flip);
    });
    if (!singles.length) {
      if (ids.length && !this.opt.flip) toast('Flipping is off in the room rules', 'info', 1500);
      return;
    }
    for (const id of singles) { const g = C.group(id); this.startFlipAnim(id, g.flipped); g.flipped = !g.flipped; }
    this.pushUndo({ kind: 'flip', gids: singles });
    C.send({ t: 'flip', gids: singles, mirror: false, pivot });
    sfx.flip();
    this.sceneChanged();
  }

  toggleLock(ids) {
    const C = this.client;
    if (this.opt.noLock) { toast('Locking is forbidden by the room rules', 'info', 1500); return; }
    ids = ids.filter((id) => C.group(id));
    if (!ids.length) return;
    const lock = !ids.every((id) => C.group(id)?.locked);
    let snappedCenter = false;
    if (lock && getSettings().lockCenterSnap) {
      const W = C.geo.width, H = C.geo.height;
      const thresh = Math.max(W, H) * 0.25;
      const moves = [];
      for (const id of ids) {
        const g = C.group(id);
        if (!g || g.locked || g.table !== 'main' || g.pieces.length < 2) continue;
        const [rx, ry] = rotPoint(g.rot, W / 2, H / 2);
        const tx = -rx, ty = -ry;
        const dist = Math.hypot(g.x - tx, g.y - ty);
        if (dist > 0.5 && dist <= thresh) {
          moves.push({ gid: g.id, x: tx, y: ty });
        }
      }
      if (moves.length) {
        this.applyPlace(moves, { snap: false, animate: { dur: 220, stagger: 0 } });
        snappedCenter = true;
      }
    }
    this.pushUndo({ kind: 'lock', gids: ids, locked: !lock });
    C.send({ t: 'lock', gids: ids, locked: lock });
    if (lock) for (const id of ids) this.selection.delete(id);
    sfx.rotate();
    toast(lock ? (snappedCenter ? '🔒 Centered & locked' : '🔒 Locked') : '🔓 Unlocked', 'info', 1200);
  }

  toggleZen(force) {
    this.zen = typeof force === 'boolean' ? force : !this.zen;
    this.workspace?.classList.toggle('zen-mode', this.zen);
    this.zenExitBtn?.classList.toggle('hidden', !this.zen);
    this.syncHudAutoHide();
    toast(this.zen ? 'Zen mode (F2 to exit)' : 'Interface restored', 'info', 1500);
  }

  toggleHudAutoHide(force) {
    const next = typeof force === 'boolean' ? force : !getSettings().hudAutoHide;
    setSettings({ hudAutoHide: next });
    toast(next ? 'Auto-hide toolbars enabled' : 'Auto-hide toolbars disabled', 'info', 1600);
  }

  _initHudAutoHide() {
    this._hudHover = false;
    this._hudFaded = false;
    this._hudHideTimer = null;
    this.topbar.addEventListener('pointerenter', () => { this._hudHover = true; this.revealHud(0); });
    this.topbar.addEventListener('pointerleave', () => { this._hudHover = false; this.hideHudSoon(1500); });
    this._onHudEdgeMove = (e) => {
      if (!getSettings().hudAutoHide || this.zen) return;
      if (e.pointerType === 'touch') return;
      if (this.drag || this.pan || this.rectView) {
        if (!this._hudFaded) this._setHudFaded(true);
        return;
      }
      const nearEdge = e.clientY <= 56 || e.clientY >= window.innerHeight - 56;
      if (nearEdge) {
        this.revealHud(0);
      } else if (!this._hudHover && !this._hudFaded) {
        this.hideHudSoon(1800);
      }
    };
    window.addEventListener('pointermove', this._onHudEdgeMove, { passive: true });
    this.syncHudAutoHide();
  }

  _setHudFaded(faded) {
    const on = !!faded && !!getSettings().hudAutoHide && !this.zen;
    this._hudFaded = on;
    this.topbar?.classList.toggle('autohide-faded', on);
  }

  revealHud(autoHideMs = 0) {
    clearTimeout(this._hudHideTimer);
    this._hudHideTimer = null;
    this._setHudFaded(false);
    if (autoHideMs > 0 && getSettings().hudAutoHide && !this.zen) {
      this._hudHideTimer = setTimeout(() => {
        if (!this._hudHover) this._setHudFaded(true);
      }, autoHideMs);
    }
  }

  hideHudSoon(delayMs = 1800) {
    clearTimeout(this._hudHideTimer);
    if (!getSettings().hudAutoHide || this.zen || this._hudHover) return;
    this._hudHideTimer = setTimeout(() => {
      if (!this._hudHover) this._setHudFaded(true);
    }, delayMs);
  }

  syncHudAutoHide() {
    const on = !!getSettings().hudAutoHide;
    this.btnAutoHide?.classList.toggle('on', on);
    if (this.btnAutoHide) this.btnAutoHide.innerHTML = iconSvg(on ? 'eyeOff' : 'eye', 19);
    this._updateMobileFab?.();
    if (!on || this.zen) {
      clearTimeout(this._hudHideTimer);
      this._setHudFaded(false);
    } else {
      this.hideHudSoon(1400);
    }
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
      toast('↶ Undone', 'info', 900);
      this.dirty();
      return;
    }
    toast('Nothing to undo', 'info', 900);
  }

  // Ctrl+колесо - плавно раздвинуть/сдвинуть выделенные; Shift+колесо - кучка медленно расползается.
  // Колесо только подкидывает «энергию», а кусочки расползаются сами, плавно, кадр за кадром.
  spreadBy(ids, f) { this.spreadKick(ids, 'scale', f > 1 ? 1 : -1); }
  spreadRelax(ids, f) { this.spreadKick(ids, 'relax', f > 1 ? 1 : -1); }

  spreadKick(ids, mode, dir, kick = 1, chaos = false) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked);
    if (gs.length < 2) return;
    let S = this.spreadSim;
    const sig = mode + ':' + gs.map((g) => g.id).sort().join(',');
    if (!S || S.sig !== sig || S.dir !== dir) {
      if (S) this.spreadFinish();
      const size = Math.max(C.geo.pw, C.geo.ph);
      S = this.spreadSim = {
        sig, mode, dir, energy: 0, lastSend: 0, size,
        items: gs.map((g) => {
          const b = C.groupWorldBox(g, g, false);
          const ang = Math.random() * Math.PI * 2, sp = chaos ? size * (0.25 + Math.random() * 0.75) / Math.sqrt(Math.max(1, g.pieces.length)) : 0;
          return { g, x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, r: Math.max(b.x1 - b.x0, b.y1 - b.y0) * 0.58 };
        }),
      };
      if (!this.wheelUndoLock) this.pushUndo({ kind: 'place', before: this.snapshotOf(gs.map((g) => g.id)) });
    }
    this.lockWheelUndo();
    S.energy = Math.min(4, S.energy + kick);
    this.dirty();
  }

  spreadStep(now) {
    const S = this.spreadSim;
    if (!S) return false;
    const C = this.client, B = C.board, it = S.items, n = it.length;
    // шаг по времени, а не по кадрам: на любом FPS расползание длится одинаково
    const dt = Math.min(4, Math.max(0.25, (now - (S.lastT || now - 16.7)) / 16.7));
    S.lastT = now;
    const e = Math.min(1.6, S.energy) * dt;
    let cx = 0, cy = 0;
    for (const a of it) { cx += a.x; cy += a.y; }
    cx /= n; cy /= n;
    // общее движение: от центра (раздвинуть) или к центру (собрать)
    const k = (S.mode === 'scale' ? 0.018 : 0.006) * e * S.dir;
    for (const a of it) { a.x += (a.x - cx) * k + a.vx * 0.05 * e; a.y += (a.y - cy) * k + a.vy * 0.05 * e; }
    // мягкое расталкивание соседей, через сетку - быстро даже для сотен кусочков
    if (S.mode === 'relax') {
      const cell = S.size * 1.3, grid = new Map();
      for (let i = 0; i < n; i++) {
        const key = Math.floor(it[i].x / cell) + ',' + Math.floor(it[i].y / cell);
        (grid.get(key) || grid.set(key, []).get(key)).push(i);
      }
      const soft = Math.min(0.45, 0.09 * Math.min(1, Math.min(1.6, S.energy) + 0.25) * dt);
      for (let i = 0; i < n; i++) {
        const a = it[i], gx = Math.floor(a.x / cell), gy = Math.floor(a.y / cell);
        const reach = Math.ceil((a.r * 2) / cell);
        for (let ox = -reach; ox <= reach; ox++) for (let oy = -reach; oy <= reach; oy++) {
          const list = grid.get((gx + ox) + ',' + (gy + oy));
          if (!list) continue;
          for (const j of list) {
            if (j <= i) continue;
            const b = it[j];
            let dx = b.x - a.x, dy = b.y - a.y;
            const min = (a.r + b.r) * (S.dir > 0 ? 1.06 : 0.92);
            const d2 = dx * dx + dy * dy;
            if (d2 >= min * min) continue;
            let d = Math.sqrt(d2);
            if (d < 1e-3) { const ang = ((i * 7919 + j * 104729) % 628) / 100; dx = Math.cos(ang); dy = Math.sin(ang); d = 1; }
            const push = (min - d) * soft;
            const wa = b.r / (a.r + b.r), wb = a.r / (a.r + b.r); // большие группы двигаются меньше
            a.x -= (dx / d) * push * wa * 2; a.y -= (dy / d) * push * wa * 2;
            b.x += (dx / d) * push * wb * 2; b.y += (dy / d) * push * wb * 2;
          }
        }
      }
    }
    // не за край стола
    if (B) {
      const pad = Math.min(C.geo.pw, C.geo.ph) * 0.3;
      for (const a of it) { a.x = Math.max(B.x0 + pad, Math.min(B.x1 - pad, a.x)); a.y = Math.max(B.y0 + pad, Math.min(B.y1 - pad, a.y)); }
    }
    // применяем к группам локально
    for (const a of it) {
      const g = C.group(a.g.id);
      if (!g) continue;
      const c = C.groupCenter(g);
      g.x += a.x - c.x; g.y += a.y - c.y;
    }
    this.dirty();
    S.energy *= Math.pow(0.93, dt);
    if (now - S.lastSend > 140) { S.lastSend = now; this.spreadSend(false); }
    if (S.energy < 0.03) { this.spreadFinish(); return false; }
    return true;
  }

  spreadSend(final) {
    const S = this.spreadSim, C = this.client;
    if (!S) return;
    const items = [];
    for (const a of S.items) { const g = C.group(a.g.id); if (g) items.push({ gid: g.id, x: g.x, y: g.y }); }
    if (items.length) C.send({ t: 'place', items, snap: final });
  }

  spreadFinish() {
    if (!this.spreadSim) return;
    this.spreadSend(true);
    this.spreadSim = null;
    this.groupsChanged();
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
    }), { animate: { stagger: 260, dur: 420 } });
    sfx.drop();
  }

  cheat(key, what) {
    if (this.opt[key]) { toast(`${what} is disabled by room rules`, 'info', 1600); return true; }
    return false;
  }

  spread(ids, view = this.activeView || this.mainView) {
    if (this.cheat('noAlign', 'Neat layout of the selection')) return;
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked && g.table === view.table);
    if (!gs.length) return;
    this.applyPlace(planSpread(C, gs), { animate: {} });
    sfx.pour(Math.min(30, gs.length));
  }

  spreadApart(ids) {
    const C = this.client;
    const gs = ids.map((id) => C.group(id)).filter((g) => g && !g.locked);
    if (gs.length < 2) return;
    this.spreadKick(ids, 'relax', 1, 3.5, true); // хаотично и плавно расползаются, а не прыгают
    sfx.pour(Math.min(20, gs.length));
  }

  spreadAllLoose(view = this.activeView || this.mainView) {
    if (this.cheat('noSpreadAll', 'Auto layout of all pieces')) return;
    const C = this.client;
    const singles = this.sortedGroups(view.table).filter((g) => g.pieces.length === 1 && !g.locked && !(g.heldBy && g.heldBy !== C.you));
    if (!singles.length) { toast('There are no loose pieces on this table', 'info'); return; }
    this.applyPlace(planGrid(C, singles, view.table), { animate: { stagger: 1600 } });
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
    toast(`Moved to "${C.table(tableId).name}": ${gs.reduce((a, g) => a + g.pieces.length, 0)} pcs`, 'info', 1500);
  }

  async newTableFromSelection(parent = null) {
    const C = this.client;
    const ids = this.targets();
    const base = parent || (this.activeView || this.mainView).table;
    const res = await openTableEditor(this, { name: 'Mini-table ' + C.state.tables.length, parent: base, color: '#4a7bd0', marker: 'none' }, true);
    if (!res) return;
    const r = await C.request({ t: 'tableCreate', table: res }, 'tableCreated');
    if (!r?.id) return;
    recordEvent({ type: 'tableCreate', n: 1 }, { client: C });
    if (ids.length) this.sendToTable(ids, r.id);
    if (res.openWindow !== false) this.openWindow(r.id);
  }

  pour(count) {
    const C = this.client;
    const v = this.mainView;
    if (!C.boxCount()) { toast('The box is empty', 'info'); return; }
    C.send({ t: 'pour', count, table: v.table, x: v.cam.x, y: v.cam.y });
  }

  async autoSort(mode, param) {
    if (this.cheat({ edges: 'noAutoEdges', color: 'noAutoColor', shape: 'noAutoShape' }[mode], 'This auto-sort')) return;
    if (!this.client.can('tables')) { toast('The host doesn\'t allow creating mini-tables', 'warn'); return; }
    const C = this.client;
    const v = this.activeView || this.mainView;
    const plan = await planSort(C, this, v.table, mode, param);
    if (!plan) return;
    if (plan.skipped) toast(`Face-down pieces (${plan.skipped}) were skipped - flip them face-up`, 'warn', 4000);
    if (!plan.items.length) { toast('Nothing to sort: you need loose face-up pieces', 'info'); return; }
    this.selection.clear();
    const r = await C.request({ t: 'batch', tables: plan.tables, items: plan.items }, 'batchDone');
    if (plan.tables.length) recordEvent({ type: 'tableCreate', n: plan.tables.length }, { client: C });
    sfx.pour(40);
    const nTables = plan.tables.length + new Set(plan.reused).size;
    toast(plan.tables.length ? `Sorted into ${nTables} mini-tables` : `Added to existing tables: ${plan.items.length} pcs`, 'info');
    this.panel.open(true);
    if (r?.map) {
      const ids = [...plan.tables.map((t) => r.map[t.tmp]), ...new Set(plan.reused)].filter(Boolean).slice(0, 6);
      ids.forEach((id, i) => { if (!this.windows.has(id)) this.openWindow(id, { tile: { i, n: ids.length } }); });
    }
  }

  sortMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 4, this.sortItems(), anchor);
  }

  moreMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    const solo = !!this.client.localSession; // на телефоне и в браузере ходы не записываются
    contextMenu(r.right, r.bottom + 6, [
      { icon: 'eyeOff', label: this.zen ? 'Exit Zen mode' : 'Zen mode (hide UI)', key: 'F2', action: () => this.toggleZen() },
      '-',
      solo ? null : { icon: 'film', label: 'Assembly video', action: () => openVideo(this) },
      { icon: 'user', label: 'Profile', action: () => openProfileModal({ game: this }) },
      '-',
      { icon: 'help', label: 'Controls', key: 'F1', action: () => openHelp() },
      { icon: 'expand', label: 'Full screen', key: 'F11', action: () => platform.toggleFullscreen() },
    ], anchor);
  }

  mobileMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    const o = this.opt;
    const allSortOff = !!(o.noSpreadAll && o.noAlign && o.noAutoEdges && o.noAutoColor && o.noAutoShape);
    const items = [
      { icon: 'table', label: 'Tables', action: () => this.panel.toggle() },
      { icon: 'pocket', label: 'Pocket', action: () => this.pocket.toggle() },
      o.noPreview ? null : { icon: 'image', label: 'Reference picture', action: () => this.togglePreview() },
      o.noEdgeHighlight ? null : { icon: 'edges', label: 'Edges only', action: () => this.toggleEdges() },
      o.noGhost ? null : { icon: 'ghost', label: 'Ghost image', action: () => this.toggleGhost() },
      allSortOff ? null : { icon: 'layout', label: 'Layout and sorting', action: () => this.sortMenu(anchor) },
      o.noMinimap ? null : { icon: 'map', label: 'Mini-map', action: () => this.minimap.toggle() },
      '-',
      { icon: 'palette', label: 'Look and settings', action: () => openSettings(this) },
      { icon: 'sliders', label: 'Room rules', action: () => this.openRules() },
      { icon: 'chart', label: 'Stats', action: () => openStats(this) },
      this.client.localSession ? null : { icon: 'wifi', label: 'Network', action: () => openInvite(this) },
      { icon: 'user', label: 'Profile', action: () => openProfileModal({ game: this }) },
      '-',
      { icon: 'eyeOff', label: getSettings().hudAutoHide ? 'Disable auto-hide' : 'Auto-hide toolbars', action: () => this.toggleHudAutoHide() },
      { icon: 'send', label: getSettings().touchTapPlace ? 'Disable tap-to-move' : 'Tap-to-move pieces', action: () => {
        const next = !getSettings().touchTapPlace;
        setSettings({ touchTapPlace: next });
        this._updateMobileFab?.();
        toast(next ? 'Tap-to-move enabled: tap piece, then tap destination' : 'Tap-to-move disabled', 'info', 2200);
      } },
      { icon: 'eye', label: this.zen ? 'Exit Zen mode' : 'Zen mode (hide UI)', action: () => this.toggleZen() },
      { icon: 'expand', label: 'Full screen', action: () => platform.toggleFullscreen() },
      '-',
      { icon: 'exit', label: 'Exit to the room list', danger: true, action: () => this.exit() },
    ].filter(Boolean);
    contextMenu(r.right, r.bottom + 6, items, anchor);
  }

  sortItems() {
    const t = this.targets();
    const raw = [
      this.opt.noSpreadAll ? null : { icon: 'grid', label: 'Lay out all loose pieces neatly', action: () => this.spreadAllLoose() },
      this.opt.noAlign ? null : { icon: 'layout', label: 'Lay out the selection neatly (smoothly)', key: 'Space', action: () => this.spread(t), disabled: !t.length },
      { icon: 'spread', label: 'Scatter the selection (chaotic)', key: 'Alt+Space', action: () => this.spreadApart(t), disabled: t.length < 2 },
      { icon: 'gather', label: 'Gather the selection into a pile', key: 'Shift+Space', action: () => this.gather(t), disabled: !t.length },
      '-',
      this.opt.noAutoEdges ? null : { icon: 'frame', label: 'Auto: edges and middle', action: () => this.autoSort('edges') },
      this.opt.noAutoColor ? null : { icon: 'color', label: 'Auto: by colour', sub: [3, 4, 5, 6, 8].map((k) => ({ label: `${k} groups`, action: () => this.autoSort('color', k) })) },
      this.opt.noAutoShape ? null : { icon: 'shape', label: 'Auto: by shape (number of tabs)', action: () => this.autoSort('shape') },
      '-',
      { icon: 'flip', label: 'Flip all face up', action: () => this.client.send({ t: 'options', patch: { flipAllUp: true } }), disabled: (this.opt.lockRules && this.opt.flip) || !Object.values(this.client.state.groups).some((g) => g.flipped) },
    ];
    // Collapse consecutive or leading/trailing separators when helpers are disabled
    const out = [];
    for (const item of raw) {
      if (!item) continue;
      if (item === '-' && (!out.length || out[out.length - 1] === '-')) continue;
      out.push(item);
    }
    if (out[out.length - 1] === '-') out.pop();
    return out;
  }

  openContextMenu(v, e, opts = {}) {
    const C = this.client;
    const w = v.toWorld(e.clientX, e.clientY);
    let hit = v.hitTest(w.x, w.y);
    // меню для только что положенных кусочков (клик ПКМ, пока они были в руке)
    if (opts.forSelection && this.selection.size && !(hit && this.selection.has(hit.g.id))) {
      const g = C.group([...this.selection][0]);
      if (g) hit = { g, pid: g.pieces[0] };
    }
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
        this.opt.rotation ? { icon: 'rotcw', label: 'Rotate clockwise', key: '→', action: () => this.rotate(ids, 1), disabled: hit.g.locked } : null,
        this.opt.rotation ? { icon: 'rotccw', label: 'Rotate counter-clockwise', key: '←', action: () => this.rotate(ids, -1), disabled: hit.g.locked } : null,
        (this.opt.flip || hit.g.flipped) ? { icon: 'flip', label: hit.g.flipped ? 'Flip face up' : 'Flip', key: 'F', action: () => this.flip(ids.length ? ids : [hit.g.id]), disabled: hit.g.pieces.length > 1 || hit.g.locked } : null,
        !this.opt.noLock ? { icon: hit.g.locked ? 'unlock' : 'lock', label: hit.g.locked ? 'Unlock' : 'Lock in place', key: 'Ctrl+click', action: () => this.toggleLock(hit.g.locked ? [hit.g.id] : ids) } : null,
        '-',
        { icon: 'send', label: `Send to table (${n})`, sub: tablesSub.length ? tablesSub : [{ label: 'No other tables', disabled: true }], disabled: !n },
        { icon: 'add', label: 'New mini-table from the selection', key: 'N', action: () => this.newTableFromSelection(), disabled: !n },
        '-',
        this.opt.noAlign ? null : { icon: 'layout', label: 'Lay out neatly', key: 'Space', action: () => this.spread(ids), disabled: n < 2 },
        { icon: 'spread', label: 'Scatter chaotically', key: 'Alt+Space', action: () => this.spreadApart(ids), disabled: n < 2 },
        { icon: 'gather', label: 'Gather into a pile', key: 'Shift+Space', action: () => this.gather(ids), disabled: n < 2 },
      ]);
    } else {
      const box = C.boxCount();
      const handful = getSettings().handful;
      contextMenu(e.clientX, e.clientY, [
        box ? { icon: 'box', label: `Pour a handful here (${Math.min(handful, box)})`, action: () => C.send({ t: 'pour', count: handful, table: v.table, x: w.x, y: w.y }) } : null,
        box ? { icon: 'box', label: `Pour everything here (${box})`, action: () => C.send({ t: 'pour', count: box, table: v.table, x: w.x, y: w.y }) } : null,
        box ? '-' : null,
        !this.opt.noMultiSelect ? { icon: 'select', label: 'Select everything on the table', key: 'Ctrl+A', action: () => this.selectAll(v) } : null,
        { icon: 'add', label: 'New mini-table', key: 'N', action: () => this.newTableFromSelection(v.table) },
        { icon: 'home', label: 'Whole table', key: 'Home', action: () => v.fitBoard() },
        { icon: 'focus', label: 'Show all pieces', key: 'End', action: () => v.fitAll() },
        { icon: 'undo', label: 'Undo', key: 'Ctrl+Z', action: () => this.undo(), disabled: !this.undoStack.length },
        '-',
        ...this.sortItems(),
      ]);
    }
  }

  // ======================= клавиатура =======================
  bindKeys() {
    this.onKeyDown = (e) => this.keyDown(e);
    this.onKeyUp = (e) => {
      this.heldKeys.delete(e.code);
      if (!this.heldKeys.size) this.lastPanStepAt = 0;
      if (this.magnifier && actionFor({ ...e, ctrlKey: false, altKey: false, shiftKey: false, code: e.code }) === 'magnifier') this.magnifier.hide();
      if (this.keyLmbCode === e.code) {
        this.keyLmbCode = null;
        this.onUp(this._synthMouse(0, e));
      }
      if (this.keyRmbCode === e.code) {
        this.keyRmbCode = null;
        this.onUp(this._synthMouse(2, e));
      }
    };
    this.onWinBlur = () => {
      this.heldKeys.clear();
      this.lastPanStepAt = 0;
      if (this.keyLmbCode) {
        this.keyLmbCode = null;
        this.onUp(this._synthMouse(0));
      }
      if (this.keyRmbCode) {
        this.keyRmbCode = null;
        this.onUp(this._synthMouse(2));
      }
    };
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onWinBlur);
    this.unsub.push(() => window.removeEventListener('keyup', this.onKeyUp, true));
    this.unsub.push(() => window.removeEventListener('blur', this.onWinBlur));
  }

  stepKeyPan(now) {
    if (!this.heldKeys.size) { this.lastPanStepAt = 0; return false; }
    const S = getSettings();
    const nav = S.keyNavMode;
    if (nav === 'off') { this.lastPanStepAt = 0; return false; }
    const has = (code) => this.heldKeys.has(code);
    const anyBound = (id) => bindingsOf(id).some((c) => !c.includes('+') && has(c));
    let dx = 0, dy = 0;
    if (anyBound('panUp')) dy -= 1;
    if (anyBound('panDown')) dy += 1;
    if (anyBound('panLeft')) dx -= 1;
    if (anyBound('panRight')) dx += 1;
    if (!dx && !dy) { this.lastPanStepAt = 0; return false; }

    const dt = this.lastPanStepAt ? Math.min(0.05, Math.max(0.004, (now - this.lastPanStepAt) / 1000)) : 0.016;
    this.lastPanStepAt = now;
    const len = Math.hypot(dx, dy) || 1;
    const boost = (has('ShiftLeft') || has('ShiftRight')) ? 1.85 : 1;
    const speed = 720 * (S.panSpeed || 1) * boost;
    const v = this.activeView || this.mainView;
    v.cam.x += (dx / len) * (speed * dt) / v.cam.zoom;
    v.cam.y += (dy / len) * (speed * dt) / v.cam.zoom;
    v.clampCam();
    if (this.drag) {
      this.drag.moved = true;
      this.sendDrag();
    }
    this.dirty();
    return true;
  }

  _synthMouse(button, e = null) {
    return {
      button,
      clientX: this.lastPointer.x,
      clientY: this.lastPointer.y,
      shiftKey: !!e?.shiftKey,
      ctrlKey: !!e?.ctrlKey,
      altKey: !!e?.altKey,
      metaKey: !!e?.metaKey,
      preventDefault() {},
      stopPropagation() {},
    };
  }

  onKeyLmbDown(e) {
    if (e.repeat || this.keyLmbCode) return;
    const v = this.viewAt(this.lastPointer.x, this.lastPointer.y) || this.activeView || this.mainView;
    if (!v) return;
    v.updateBounds();
    if (!v.contains(this.lastPointer.x, this.lastPointer.y)) return;
    const wasClickDrag = !!(this.drag && this.drag.clickMode);
    this.onDown(v, this._synthMouse(0, e));
    if (wasClickDrag) return;
    this.keyLmbCode = e.code;
    if (this.drag) {
      this.drag.keyDrag = true;
      this.drag.fromKeyHold = true;
    }
  }

  onKeyGrabToggle(e) {
    if (e.repeat) return;
    const v = this.viewAt(this.lastPointer.x, this.lastPointer.y) || this.activeView || this.mainView;
    if (!v) return;
    v.updateBounds();
    if (this.drag) {
      this.drag.overView = this.viewAt(this.lastPointer.x, this.lastPointer.y) || v;
      this.finishDrag(this.drag);
      return;
    }
    if (!v.contains(this.lastPointer.x, this.lastPointer.y)) return;
    const w = v.toWorld(this.lastPointer.x, this.lastPointer.y);
    const C = this.client;
    const hit = v.hitTest(w.x, w.y);
    if (!hit || hit.g.locked) return;
    const g = hit.g;
    if (e.ctrlKey || e.metaKey) { this.toggleLock(this.selection.has(g.id) ? [...this.selection] : [g.id]); return; }
    if (e.altKey) { this.flip(this.selection.has(g.id) ? [...this.selection] : [g.id]); return; }
    const inSel = this.selection.has(g.id);
    const group = inSel ? [...this.selection].filter((id) => C.group(id)?.table === v.table) : [g.id];
    if (!inSel && this.selection.size) this.selection.clear();
    this.startDrag(v, this._synthMouse(0, e), group, w, g);
    if (this.drag) {
      this.drag.keyDrag = true;
      this.drag.clickMode = true;
      this.drag.moved = true;
      this.showHint('Piece in hand: press key or click to drop, Q/E or ← → - rotate, Esc - put back');
    }
  }

  onKeyRmbDown(e) {
    if (e.repeat || this.keyRmbCode) return;
    const v = this.viewAt(this.lastPointer.x, this.lastPointer.y) || this.activeView || this.mainView;
    if (!v) return;
    v.updateBounds();
    if (!v.contains(this.lastPointer.x, this.lastPointer.y)) return;
    this.keyRmbCode = e.code;
    this.onDown(v, this._synthMouse(2, e));
  }

  keyDown(e) {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || document.querySelector('.modal-back')) return;
    const C = this.client, S = getSettings();
    const v = this.activeView || this.mainView;
    const code = e.code;
    if (code === 'ShiftLeft' || code === 'ShiftRight') { this.heldKeys.add(code); return; }
    const action = actionFor(e);
    const nav = S.keyNavMode;
    const t = () => (this.drag ? [] : this.targets());
    const run = {
      grab: () => this.onKeyLmbDown(e),
      grabToggle: () => this.onKeyGrabToggle(e),
      keyRmb: () => this.onKeyRmbDown(e),
      undo: () => this.undo(),
      selectAll: () => this.selectAll(v),
      deselect: () => { if (this.drag) { this.keyLmbCode = null; this.endDrag(true); } this.selection.clear(); closeMenu(); this.dirty(); },
      align: () => !e.repeat && (this.drag ? this.heldLayout('grid') : this.spread(this.targets(), v)),
      gather: () => !e.repeat && (this.drag ? this.heldLayout('back') : this.gather(this.targets())),
      spreadApart: () => !e.repeat && this.spreadApart(this.targets()),
      rotL: () => { this.markLocalActivity(); this.rotate(t(), -1); },
      rotR: () => { this.markLocalActivity(); this.rotate(t(), 1); },
      panUp: () => { this.heldKeys.add(code); this.dirty(); },
      panDown: () => { this.heldKeys.add(code); this.dirty(); },
      panLeft: () => { this.heldKeys.add(code); this.dirty(); },
      panRight: () => { this.heldKeys.add(code); this.dirty(); },
      flip: () => { this.markLocalActivity(); this.flip(this.targets()); },
      lock: () => { this.markLocalActivity(); this.toggleLock(this.targets()); },
      preview: () => this.togglePreview(),
      edges: () => this.toggleEdges(),
      ghost: () => this.toggleGhost(),
      newTable: () => this.newTableFromSelection(),
      handful: () => this.pour(S.handful),
      panel: () => this.panel.toggle(),
      pocket: () => this.pocket?.toggle(),
      minimap: () => this.minimap?.toggle(),
      magnifier: () => this.magnifier?.show(),
      fitBoard: () => v.fitBoard(),
      fitAll: () => v.fitAll(),
      parent: () => { const tb = C.table(this.mainView.table); if (tb?.parent) this.showTable(tb.parent); },
      chat: () => this.chat.focus(),
      clearChat: () => this.chat.clear(),
      help: () => openHelp(),
      zen: () => this.toggleZen(),
      perf: () => { setSettings({ showPerf: !getSettings().showPerf }); this.dirty(); },
      fullscreen: () => platform.toggleFullscreen(),
      zoomIn: () => this.zoomBy(1.25),
      zoomOut: () => this.zoomBy(0.8),
    };
    let handled = true;
    const zoneIdx = nav === 'zones' ? zoneIndexFor(e) : -1;
    const tblAct = tableActionFor(e);
    if (zoneIdx >= 0) {
      v.jumpSection(zoneIdx);
    } else if (action && run[action]) {
      run[action]();
    } else if (tblAct) {
      const entry = C.tableOrder()[tblAct.idx];
      if (entry) {
        if (tblAct.mode === 'send') this.sendToTable(this.targets(), entry.t.id);
        else if (tblAct.mode === 'window') this.openWindow(entry.t.id);
        else this.showTable(entry.t.id);
      }
    } else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }

  togglePreview() {
    if (this.opt.noPreview) { toast('The reference picture is off by room rules', 'info', 1500); return; }
    this.preview.toggle();
  }

  toggleEdges() {
    if (!this.edgesOnly && this.cheat('noEdgeHighlight', 'Edge highlight')) return;
    this.edgesOnly = !this.edgesOnly;
    setSettings({ edgeHighlight: this.edgesOnly });
    this.btnEdges.classList.toggle('on', this.edgesOnly);
    this.sceneChanged();
  }

  toggleGhost() {
    if (!this.ghost && this.cheat('noGhost', 'Ghost image')) return;
    this.ghost = !this.ghost;
    this.btnGhost.classList.toggle('on', this.ghost);
    if (this.ghost && !this.largestGroup(this.mainView.table)) toast('The ghost image appears once you join at least 2 pieces', 'info', 2500);
    this.sceneChanged();
  }

  // ======================= столы и окна =======================
  openRules() { openRoomSettings(this); }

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
    if (id === this.mainView.table && !opts.force) { toast('This table is already open full screen', 'info', 1500); return; }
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
    const S = getSettings();
    this.crumbs.innerHTML = '';
    const path = C.tablePath(this.mainView.table);
    const showCrumbs = path.length > 1;
    const showName = !!S.showPuzzleNames;
    if (this.btnPanel) {
      const curName = path[path.length - 1]?.name || 'Main table';
      this.btnPanel.dataset.tip = `Tables (Tab) · ${curName}`;
    }
    if (showCrumbs) {
      path.forEach((t, i) => {
        if (i) this.crumbs.append(el('span', { class: 'crumb-sep' }, '›'));
        this.crumbs.append(el('span', { class: 'crumb' + (i === path.length - 1 ? ' cur' : ''), onclick: () => this.showTable(t.id) },
          el('span', { class: 'dot', style: { background: t.color } }), t.name));
      });
    }
    this.crumbs.style.display = showCrumbs ? '' : 'none';
    if (this.hudRoomEl) this.hudRoomEl.style.display = (showName || showCrumbs) ? '' : 'none';
    this.leftPill?.classList.toggle('compact', !showName && !showCrumbs);
    this.hud?.scheduleLayout();
  }

  updatePlayers() {
    const C = this.client, S = getSettings();
    this.playersEl.innerHTML = '';
    this.playersEl.style.display = S.showUserList && C.players.length > 1 ? '' : 'none';
    for (const p of C.players) {
      const pts = (C.state.stats.points || {})[p.name] || 0;
      const tip = p.name + (p.host ? ' · ' + t('host') : '') + (p.id === C.you ? ' · ' + t('you') : '') + ' · ★ ' + pts;
      const btn = el('button', {
        class: 'hud-player-btn',
        'data-tip': tip,
        'data-notr': '',
        onclick: () => openPlayerCardModal(p, this),
      }, renderAvatar(p.card || p, { size: 28 }));
      this.playersEl.append(btn);
    }
    this.chat.root.classList.toggle('solo', C.players.length < 2 || !S.showChat);
  }

  markLocalActivity() {
    this.lastActivityAt = performance.now();
  }

  updateClock() {
    if (!this.timeValEl) return;
    const C = this.client;
    const now = performance.now();
    const dt = Math.max(0, Math.min(2000, now - this.localClockAt));
    this.localClockAt = now;
    if (!C.state.stats?.completedAt && this.lastActivityAt > 0 && now - this.lastActivityAt < 60000) {
      this.localClockMs += dt;
    }
    const ms = C.state.stats?.completedAt ? (C.state.stats.activeMs || 0) : this.localClockMs;
    const txt = fmtTime(ms);
    if (this.timeValEl.textContent !== txt) this.timeValEl.textContent = txt;
  }

  updateTopbar() {
    const C = this.client, S = getSettings();
    if (!this.progressEl) return;
    const p = C.progress();
    const placed = C.geo.count - Object.keys(C.state.groups).length;
    const showProg = S.showProgress !== false;
    const showCnt = S.showPieceCount !== false;
    const showPts = S.showPoints !== false;
    const showTm = S.showTimer !== false;
    const showProgWrap = showProg || showCnt || showPts;
    this.progressEl.style.display = showProgWrap ? '' : 'none';
    this.timeEl.style.display = showTm ? '' : 'none';
    if (this.centerPill) this.centerPill.style.display = (showProgWrap || showTm) ? '' : 'none';
    this.progressEl.innerHTML = '';
    if (showProg) {
      this.progressEl.append(
        el('div', { class: 'pbar' }, el('div', { class: 'pbar-fill', style: { width: (p * 100).toFixed(1) + '%' } })),
        el('span', { class: 'hud-pct' }, `${Math.floor(p * 100)}%`),
      );
    }
    if (showCnt) {
      this.progressEl.append(el('span', { class: 'hud-count' }, `${C.geo.count} pcs`));
    }
    const myPts = (C.state.stats.points || {})[C.me?.name || getSettings().nickname] || 0;
    if (showPts) {
      this.progressEl.append(el('span', { class: 'hud-points', 'data-tip': 'Points: 10 per join, a streak of joins gives more' }, '★ ' + myPts));
    }
    this.progressEl.dataset.tip = `Joined ${placed} of ${C.geo.count - 1}`;
    this.updateClock();
    this.hud?.scheduleLayout();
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
    const name = await promptBox('Room name', this.client.state.name);
    if (name && name.trim()) this.client.send({ t: 'rename', name: name.trim() });
  }

  async exit(force = false) {
    if (!force && this.client.isHost && this.client.players.length > 1) {
      if (!(await confirmBox('There are other players in the room. If you leave, the room closes for them too. Leave?', 'Leave'))) return;
    }
    this.onExit?.();
  }
}
