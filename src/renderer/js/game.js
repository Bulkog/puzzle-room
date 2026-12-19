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
import { planSort, planSpread, planGrid } from './sorting.js';
import { BoxOverlay } from './box.js';
import { iconSvg } from './icons.js';
import { Hud } from './hud.js';
import { actionFor } from './keys.js';
import { openVideo } from './video.js';
import { Jukebox } from './jukebox.js';
import { Pocket, Minimap, Magnifier } from './extras.js';
import { CHEATS } from './rules.js';
import { t } from './i18n.js';
import { ACH_MAP } from '../../shared/profile-logic.js';
import { recordEvent, syncCoopPlayers, addOrUpdateFriend, enqueueToast } from './profile.js';
import { renderAvatar, openPlayerCardModal, showFriendRequestDialog, openProfileModal } from './profile-ui.js';

const DRAG_SEND_MS = 45;
const CURSOR_SEND_MS = 60;
const SECTION_KEYS = ['KeyQ', 'KeyW', 'KeyE', 'KeyA', 'KeyS', 'KeyD', 'KeyZ', 'KeyX', 'KeyC'];

export class Game {
  constructor(client, { onExit, joinAddress = '' }) {
    this.client = client;
    this.onExit = onExit;
    this.joinAddress = joinAddress;
    this.snapTimes = [];
    this.lastTrackedMs = client.state.stats?.activeMs || 0;
    this.coopSessionSeen = new Set();
    this.hadBoxPieces = client.boxCount() > 0;
    this.selection = new Set();
    this.hover = null;
    this.drag = null;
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
    const loading = el('div', { class: 'loading' }, el('div', { class: 'loading-title' }, 'Нарезаю кусочки…'), el('div', { class: 'bar' }, el('div', { class: 'bar-fill' })));
    root.append(loading);
    { const o = this.client.state.options; this.lightKey = [o.flip, o.rotation, o.fairLight].join(); }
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
    if (this.client.players.length > 1) {
      recordEvent({ type: 'coopPlayers', count: this.client.players.length }, { client: this.client });
      syncCoopPlayers(this.client.players, { address: this.joinAddress, sessionSeen: this.coopSessionSeen });
    }
  }

  makeSprites(onProgress) {
    const S = getSettings();
    const C = this.client;
    const backs = !!C.state.options.flip || Object.values(C.state.groups).some((g) => g.flipped);
    return buildSprites(C.geo, C.image, {
      pieceShadow: S.pieceShadow, pieceBevel: S.pieceBevel, lightAngle: S.lightAngle, outline: S.outline, quality: S.quality, mipmaps: S.mipmaps,
      backs, backColor: S.backColor, backPattern: S.backPattern,
      fairLight: !!C.state.options.rotation && C.state.options.fairLight !== false,
      backImage: C.backImage || null,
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
    if ('renderScale' in patch) for (const v of this.views) v.resize();
    if ('hudPos' in patch || 'hudSize' in patch || 'showZoomPill' in patch) { this.zoomPill && (this.zoomPill.style.display = getSettings().showZoomPill ? '' : 'none'); this.hud?.layout(); }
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
    window.removeEventListener('mousedown', this.onChordDown, true);
    window.removeEventListener('mouseup', this.onChordUp, true);
    for (const v of this.views) v.destroy();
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
    this.timeEl = el('div', { class: 'hud-time' });
    this.playersEl = el('div', { class: 'hud-players' });
    this.btnEdges = b('edges', 'Только края (B)', () => this.toggleEdges());
    this.btnGhost = b('ghost', 'Подложка под собранной частью (O)', () => this.toggleGhost());
    this.btnPreview = b('image', 'Картинка-образец (R)', () => this.togglePreview());
    this.btnPanel = b('menu', 'Столы (Tab)', () => this.panel.toggle());

    this.hud = new Hud(this.topbar);
    this.hud.add('left', el('div', { class: 'hud-pill hud-left' },
      this.btnPanel,
      el('div', { class: 'hud-room' },
        el('div', { class: 'tb-room-name', 'data-tip': 'Переименовать', onclick: () => this.renameRoom() }, C.state.name),
        this.crumbs)));
    this.hud.add('center', el('div', { class: 'hud-pill hud-center' }, this.progressEl, this.timeEl));
    this.btnLayout = b('layout', 'Раскладка и сортировка', (e) => this.sortMenu(e.currentTarget));
    this.btnVideo = b('film', 'Видео сборки', () => openVideo(this));
    this.btnMusic = b('music', 'Проигрыватель комнаты — музыка за очки', () => this.jukebox.toggle());
    this.hud.add('right', el('div', { class: 'hud-pill hud-right' },
      this.btnPreview, this.btnEdges, this.btnGhost, this.btnLayout,
      b('pocket', 'Карман (K)', () => this.pocket.toggle()),
      b('map', 'Мини-карта (M)', () => this.minimap.toggle()),
      el('span', { class: 'hud-sep' }),
      this.playersEl,
      b('wifi', C.isHost ? 'Пригласить друга и права игроков' : 'Сеть', () => openInvite(this)),
      b('chart', 'Статистика', () => openStats(this)),
      b('user', 'Профиль', () => openProfileModal({ game: this })),
      this.btnVideo,
      this.btnMusic,
      b('palette', 'Внешний вид и настройки', () => openSettings(this)),
      b('sliders', 'Правила комнаты — читы и ограничения для всех игроков', () => this.openRules()),
      b('help', 'Управление (F1)', () => openHelp()),
      el('span', { class: 'hud-sep' }),
      b('expand', 'Полный экран (F11)', () => window.api.toggleFullscreen()),
      b('exit', 'Выйти в список комнат', () => this.exit(), 'exit')));

    // зум
    this.zoomEl = el('span', { class: 'zoom-val', 'data-tip': 'Весь стол (Home)', onclick: () => this.mainView.fitBoard() }, '100%');
    const zb = (ic, tip, fn) => el('button', { class: 'hud-btn small', 'data-tip': tip, onclick: fn, html: iconSvg(ic, 17) });
    this.zoomPill = this.hud.add('zoom', el('div', { class: 'hud-pill hud-zoom' },
      zb('minus', 'Отдалить (−)', () => this.zoomBy(0.8)),
      this.zoomEl,
      zb('plus', 'Приблизить (+)', () => this.zoomBy(1.25)),
      el('span', { class: 'hud-sep' }),
      zb('home', 'Весь стол (Home)', () => this.mainView.fitBoard()),
      zb('focus', 'Все кусочки (End)', () => this.mainView.fitAll()),
      zb('undo', 'Отменить (Ctrl+Z)', () => this.undo())));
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
    this.minimap?.applyRules();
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
        toast('Этот кусочек сейчас держит другой игрок', 'warn', 1800);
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
        if (!first) { this.art = await this.makeSprites(); this.sceneChanged(); }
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
      this.updateTopbar();
      const cur = C.state.stats?.activeMs || 0;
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
        toast(`${m.name} принял запрос в друзья!`, 'info', 3500);
      } else {
        toast(`${m.name} отклонил запрос в друзья`, 'info', 3000);
      }
    });
    on('kicked', (m) => { toast(m.reason || 'Комната закрыта', 'warn', 5000); this.exit(true); });
    on('close', () => { toast('Соединение с комнатой потеряно', 'error', 5000); this.exit(true); });
    on('error', (m) => toast(m.text || 'Ошибка', 'error'));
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
    if (S.fpsCap > 0 && now - (this.lastFrame || 0) < 1000 / S.fpsCap - 1) return;
    this.lastFrame = now;
    const spreading = this.spreadStep(now);
    const heldAnim = this.stepHeldLayout(now);
    for (const [id, f] of this.flipAnims) if (now - f.t0 > f.dur) { this.flipAnims.delete(id); this.sceneChanged(); }
    const animating = spreading || heldAnim || this.flipAnims.size > 0 || this.floats.length > 0 || this.anims.size > 0 || this.client.remoteDrags.size > 0 || (S.selectPulse && this.selection.size > 0) || this.flashes.length > 0 || !!this.celebrate;
    if (!this.isDirty && !animating) return;
    this.isDirty = false;
    for (const [gid, a] of this.anims) if (now > a.t0 + a.dur) { this.anims.delete(gid); this.sceneVersion++; }
    for (const v of this.views) v.render(now);
    this.minimap?.tick(now);
    this.box?.tick();
    this.updateZoomLabel();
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
      this.onChordDown = (e) => { if (this.drag && (e.button === 1 || e.button === 2)) { e.preventDefault(); this.chordDown(e); } };
      this.onChordUp = (e) => { if (this.drag?.rpan && e.button === this.drag.rpan.button) this.chordUp(e); };
      window.addEventListener('mousedown', this.onChordDown, true);
      window.addEventListener('mouseup', this.onChordUp, true);
    }
  }

  onHoverMove(v, e) {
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
    closeMenu();
    v.updateBounds();
    v.canvas.focus({ preventScroll: true });
    this.activeView = v;
    const w = v.toWorld(e.clientX, e.clientY);
    this.lastPointer = { x: e.clientX, y: e.clientY };
    const S = getSettings();
    const C = this.client;

    // кусочек в руке + ПКМ (или колёсико): тянешь — стол едет под кусочком, просто клик ПКМ — поворот
    if (this.drag && (e.button === 2 || e.button === 1)) { this.chordDown(e); return; }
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

  // Кусочки в руке: Пробел — плавно расползаются в ровную сетку вокруг курсора,
  // Shift+Пробел — плавно съёживаются обратно, как были.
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
    // клик ПКМ, пока держишь кусочки, — кладём их на место и показываем меню для них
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
      // клик по кусочку рубашкой вверх — перевернуть
      if (g && g.flipped && g.pieces.length === 1) {
        this.endDrag(true);
        this.flip([g.id]);
        return;
      }
      if (S.pickMode === 'click') {
        D.clickMode = true;
        this.showHint('Кусочек в руке: клик — положить, ← → — повернуть, ПКМ — меню, Esc — вернуть на место');
        return;
      }
      const rotated = D.items.some((it) => this.client.group(it.gid)?.rot !== it.rot);
      if (rotated) { this.finishDrag(D); return; }
      const ids = D.items.map((it) => it.gid);
      this.endDrag(true);
      // клик ЛКМ по кусочку — поворот влево (ПКМ — вправо)
      if (this.opt.rotation && S.clickRotate !== false) this.rotate(ids, -1);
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
      // плавно: группа поворачивается вокруг своего центра
      this.anims.set(id, { fx: g.x, fy: g.y, t0: performance.now(), dur: 200, spin: { from: g.rot, dir, cx: c.x, cy: c.y } });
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
    for (const id of singles) { const g = C.group(id); this.startFlipAnim(id, g.flipped); g.flipped = !g.flipped; }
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

  // Ctrl+колесо — плавно раздвинуть/сдвинуть выделенные; Shift+колесо — кучка медленно расползается.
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
    // мягкое расталкивание соседей, через сетку — быстро даже для сотен кусочков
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
    if (this.opt[key]) { toast(`${what} выключено правилами комнаты`, 'info', 1600); return true; }
    return false;
  }

  spread(ids, view = this.activeView || this.mainView) {
    if (this.cheat('noAlign', 'Ровная раскладка выделенных')) return;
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
    if (this.cheat('noSpreadAll', 'Авто-раскладка всех кусочков')) return;
    const C = this.client;
    const singles = this.sortedGroups(view.table).filter((g) => g.pieces.length === 1 && !g.locked && !(g.heldBy && g.heldBy !== C.you));
    if (!singles.length) { toast('На этом столе нет отдельных кусочков', 'info'); return; }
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
    recordEvent({ type: 'tableCreate', n: 1 }, { client: C });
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
    if (this.cheat({ edges: 'noAutoEdges', color: 'noAutoColor', shape: 'noAutoShape' }[mode], 'Эта авто-сортировка')) return;
    if (!this.client.can('tables')) { toast('Хозяин запретил создавать мини-столы', 'warn'); return; }
    const C = this.client;
    const v = this.activeView || this.mainView;
    const plan = await planSort(C, this, v.table, mode, param);
    if (!plan) return;
    if (plan.skipped) toast(`Перевёрнутые рубашкой вверх (${plan.skipped}) не сортировались — переверни их`, 'warn', 4000);
    if (!plan.items.length) { toast('Нечего сортировать: нужны отдельные кусочки лицом вверх', 'info'); return; }
    this.selection.clear();
    const r = await C.request({ t: 'batch', tables: plan.tables, items: plan.items }, 'batchDone');
    if (plan.tables.length) recordEvent({ type: 'tableCreate', n: plan.tables.length }, { client: C });
    sfx.pour(40);
    const nTables = plan.tables.length + new Set(plan.reused).size;
    toast(plan.tables.length ? `Разложено по ${nTables} мини-столам` : `Добавлено на уже созданные столы: ${plan.items.length} шт.`, 'info');
    this.panel.open(true);
    if (r?.map) {
      const ids = [...plan.tables.map((t) => r.map[t.tmp]), ...new Set(plan.reused)].filter(Boolean).slice(0, 6);
      ids.forEach((id, i) => { if (!this.windows.has(id)) this.openWindow(id, { tile: { i, n: ids.length } }); });
    }
  }

  sortMenu(anchor) {
    const r = anchor.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 4, this.sortItems());
  }

  sortItems() {
    const t = this.targets();
    return [
      this.opt.noSpreadAll ? null : { icon: 'grid', label: 'Разложить ровно все отдельные кусочки', action: () => this.spreadAllLoose() },
      this.opt.noAlign ? null : { icon: 'layout', label: 'Разложить выделенные ровно (плавно)', key: 'Пробел', action: () => this.spread(t), disabled: !t.length },
      { icon: 'spread', label: 'Раскидать выделенные (хаотично)', key: 'Alt+Пробел', action: () => this.spreadApart(t), disabled: t.length < 2 },
      { icon: 'gather', label: 'Собрать выделенные в кучку', key: 'Shift+Пробел', action: () => this.gather(t), disabled: !t.length },
      '-',
      this.opt.noAutoEdges ? null : { icon: 'frame', label: 'Авто: края и середина', action: () => this.autoSort('edges') },
      this.opt.noAutoColor ? null : { icon: 'color', label: 'Авто: по цвету', sub: [3, 4, 5, 6, 8].map((k) => ({ label: `${k} групп`, action: () => this.autoSort('color', k) })) },
      this.opt.noAutoShape ? null : { icon: 'shape', label: 'Авто: по форме (кол-во ушек)', action: () => this.autoSort('shape') },
      '-',
      { icon: 'flip', label: 'Перевернуть все лицом вверх', action: () => this.client.send({ t: 'options', patch: { flipAllUp: true } }), disabled: !Object.values(this.client.state.groups).some((g) => g.flipped) },
    ];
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
        this.opt.rotation ? { icon: 'rotcw', label: 'Повернуть по часовой', key: '→', action: () => this.rotate(ids, 1), disabled: hit.g.locked } : null,
        this.opt.rotation ? { icon: 'rotccw', label: 'Повернуть против', key: '←', action: () => this.rotate(ids, -1), disabled: hit.g.locked } : null,
        (this.opt.flip || hit.g.flipped) ? { icon: 'flip', label: hit.g.flipped ? 'Перевернуть лицом вверх' : 'Перевернуть', key: 'F', action: () => this.flip(ids.length ? ids : [hit.g.id]), disabled: hit.g.pieces.length > 1 || hit.g.locked } : null,
        !this.opt.noLock ? { icon: hit.g.locked ? 'unlock' : 'lock', label: hit.g.locked ? 'Открепить' : 'Закрепить на месте', key: 'Ctrl+клик', action: () => this.toggleLock(hit.g.locked ? [hit.g.id] : ids) } : null,
        '-',
        { icon: 'send', label: `Отправить на стол (${n})`, sub: tablesSub.length ? tablesSub : [{ label: 'Нет других столов', disabled: true }], disabled: !n },
        { icon: 'add', label: 'Новый мини-стол из выделенного', key: 'N', action: () => this.newTableFromSelection(), disabled: !n },
        '-',
        this.opt.noAlign ? null : { icon: 'layout', label: 'Разложить ровно', key: 'Пробел', action: () => this.spread(ids), disabled: n < 2 },
        { icon: 'spread', label: 'Раскидать хаотично', key: 'Alt+Пробел', action: () => this.spreadApart(ids), disabled: n < 2 },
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
    this.onKeyUp = (e) => { if (this.magnifier && actionFor({ ...e, ctrlKey: false, altKey: false, shiftKey: false, code: e.code }) === 'magnifier') this.magnifier.hide(); };
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    this.unsub.push(() => window.removeEventListener('keyup', this.onKeyUp, true));
  }

  keyDown(e) {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || document.querySelector('.modal-back')) return;
    const C = this.client, S = getSettings();
    const v = this.activeView || this.mainView;
    const code = e.code;
    const action = actionFor(e);
    const t = () => (this.drag ? [] : this.targets());
    const run = {
      undo: () => this.undo(),
      selectAll: () => this.selectAll(v),
      deselect: () => { if (this.drag?.clickMode) this.endDrag(true); this.selection.clear(); closeMenu(); this.dirty(); },
      align: () => !e.repeat && (this.drag ? this.heldLayout('grid') : this.spread(this.targets(), v)),
      gather: () => !e.repeat && (this.drag ? this.heldLayout('back') : this.gather(this.targets())),
      spreadApart: () => !e.repeat && this.spreadApart(this.targets()),
      rotL: () => this.rotate(t(), -1),
      rotR: () => this.rotate(t(), 1),
      panUp: () => { v.cam.y -= 120 / v.cam.zoom; this.dirty(); },
      panDown: () => { v.cam.y += 120 / v.cam.zoom; this.dirty(); },
      flip: () => this.flip(this.targets()),
      lock: () => this.toggleLock(this.targets()),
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
      fullscreen: () => window.api.toggleFullscreen(),
      zoomIn: () => this.zoomBy(1.25),
      zoomOut: () => this.zoomBy(0.8),
    };
    let handled = true;
    if (action && run[action]) run[action]();
    else if (S.boardKeys && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && SECTION_KEYS.includes(code)) v.jumpSection(SECTION_KEYS.indexOf(code));
    else if (/^Digit[0-9]$/.test(code) && !e.ctrlKey) {
      const n = +code.slice(5);
      const entry = C.tableOrder()[n];
      if (entry) {
        if (e.altKey) this.sendToTable(this.targets(), entry.t.id);
        else if (e.shiftKey && n > 0) this.openWindow(entry.t.id);
        else this.showTable(entry.t.id);
      }
    }
    else handled = false;
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }

  togglePreview() {
    if (this.opt.noPreview) { toast('Картинка-образец отключена правилами комнаты', 'info', 1500); return; }
    this.preview.toggle();
  }

  toggleEdges() {
    if (!this.edgesOnly && this.cheat('noEdgeHighlight', 'Подсветка краёв')) return;
    this.edgesOnly = !this.edgesOnly;
    setSettings({ edgeHighlight: this.edgesOnly });
    this.btnEdges.classList.toggle('on', this.edgesOnly);
    this.sceneChanged();
  }

  toggleGhost() {
    if (!this.ghost && this.cheat('noGhost', 'Подложка')) return;
    this.ghost = !this.ghost;
    this.btnGhost.classList.toggle('on', this.ghost);
    if (this.ghost && !this.largestGroup(this.mainView.table)) toast('Подложка появится, когда соберёшь хотя бы 2 кусочка вместе', 'info', 2500);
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
      const pts = (C.state.stats.points || {})[p.name] || 0;
      const tip = p.name + (p.host ? ' · ' + t('хозяин') : '') + (p.id === C.you ? ' · ' + t('ты') : '') + ' · ★ ' + pts;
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
    const myPts = (C.state.stats.points || {})[C.me?.name || getSettings().nickname] || 0;
    if (S.showPoints !== false) this.progressEl.append(el('span', { class: 'hud-points', 'data-tip': 'Очки: 10 за соединение, серия соединений подряд — больше' }, '★ ' + myPts));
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
