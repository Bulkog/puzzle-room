// Настройки приложения (хранятся локально) и темы оформления

const KEY = 'puzzleroom.settings.v2';

// Темы: цвета интерфейса + подходящий стол, рубашка и выделение
export const THEMES = {
  cozy: {
    name: 'Cozy evening',
    ui: { bg: '#1e1915', panel: '#2a231d', panel2: '#362d25', line: '#4b3f33', text: '#f3e8d8', muted: '#b4a48e', accent: '#e9a84c', accentText: '#2a1a05' },
    table: { tableTexture: 'wool', tableColor: '#5a4535', outsideColor: '#15110d' }, back: '#cdb48c', select: '#ffd27a',
  },
  cafe: {
    name: 'Coffee shop',
    ui: { bg: '#231a14', panel: '#30241b', panel2: '#3d2f24', line: '#57442f', text: '#f7ecdf', muted: '#c2ab92', accent: '#d9925b', accentText: '#2a1408' },
    table: { tableTexture: 'leather', tableColor: '#6b4a33', outsideColor: '#1a120c' }, back: '#e2cfb1', select: '#ffcf8a',
  },
  forest: {
    name: 'Forest cabin',
    ui: { bg: '#18201a', panel: '#213027', panel2: '#2b3d31', line: '#3d5444', text: '#e9f1e4', muted: '#a3b8a4', accent: '#9ccf6a', accentText: '#142008' },
    table: { tableTexture: 'felt', tableColor: '#2f5a3c', outsideColor: '#101712' }, back: '#cdbf98', select: '#e6ff8a',
  },
  sea: {
    name: 'Sea breeze',
    ui: { bg: '#141c25', panel: '#1c2834', panel2: '#253545', line: '#36495d', text: '#e4eef7', muted: '#98adc2', accent: '#5fb7e6', accentText: '#05202f' },
    table: { tableTexture: 'sheer', tableColor: '#2c4a66', outsideColor: '#0d141b' }, back: '#cfc6b3', select: '#8ff0ff',
  },
  lavender: {
    name: 'Lavender',
    ui: { bg: '#1d1a24', panel: '#28233a', panel2: '#332d49', line: '#4a4166', text: '#efe9fb', muted: '#b2a8cf', accent: '#b592f0', accentText: '#1d0f33' },
    table: { tableTexture: 'jacquard', tableColor: '#4d4170', outsideColor: '#131019' }, back: '#d8cfe2', select: '#ffd1ff',
  },
  sakura: {
    name: 'Sakura',
    ui: { bg: '#f7ecee', panel: '#fff6f7', panel2: '#f6e1e5', line: '#e5c6cd', text: '#4a2f36', muted: '#8f6d75', accent: '#e0708f', accentText: '#ffffff' },
    table: { tableTexture: 'sheer', tableColor: '#e8c9cf', outsideColor: '#cdaab1' }, back: '#f2e6d8', select: '#ff4f8a',
  },
  daylight: {
    name: 'Bright day',
    ui: { bg: '#efe9df', panel: '#fbf7f0', panel2: '#ede5d8', line: '#d7cbb8', text: '#3b3127', muted: '#867a6b', accent: '#c9862e', accentText: '#ffffff' },
    table: { tableTexture: 'wood', tableColor: '#b98d62', outsideColor: '#cfc3b0' }, back: '#d9c7a6', select: '#ff9d1f',
  },
  midnight: {
    name: 'Midnight',
    ui: { bg: '#0e1220', panel: '#151b2e', panel2: '#1d253d', line: '#2c3757', text: '#e3e8f7', muted: '#8f9bc0', accent: '#5b8cff', accentText: '#ffffff' },
    table: { tableTexture: 'none', tableColor: '#222a40', outsideColor: '#0a0d17' }, back: '#bfb8a8', select: '#7fd3ff',
  },
  graphite: {
    name: 'Graphite',
    ui: { bg: '#18191b', panel: '#222326', panel2: '#2c2e32', line: '#3c3f44', text: '#ececec', muted: '#9c9fa5', accent: '#d0d3d8', accentText: '#111111' },
    table: { tableTexture: 'leather2', tableColor: '#3b3f45', outsideColor: '#101113' }, back: '#c8c2b6', select: '#ffffff',
  },
};

export const DEFAULTS = {
  // профиль
  language: 'en',
  defaultRulePreset: 'fair',   // fair | normal | assisted | all
  defaultCreateMode: 'random', // random | exact
  showPuzzleNames: false,      // show names on puzzle cards (off by default)
  showGalleryNames: false,     // show file names on gallery cards (off by default)
  booruCreds: {},              // optional per-site API credentials for Booru downloads
  dismissedHolidays: [],
  nickname: '',
  color: '#e9a84c',
  // интерфейс
  theme: 'cozy',
  accent: '',            // пусто - из темы
  uiScale: 1,
  font: 'system',        // system | rounded | serif | mono
  radius: 12,
  glass: true,           // полупрозрачные панели
  glassBlur: false,      // размытие под панелями (красиво, но нагружает видеокарту)
  animations: true,
  showUserList: true,
  showChat: true,
  muteChat: false,
  showNames: true,
  showCursors: true,
  showTimer: true,
  showProgress: true,
  showPieceCount: true,
  showLockBadges: false,
  showPoints: true,        // общий счёт на панели
  showPointPopups: true,   // всплывающие «+10» над кусочками
  showToasts: true,
  // стол
  tableTexture: 'wool',  // none | wool | sheer | leather | leather2 | jacquard | wood | felt | cork | marble
  tableTexRes: 'auto',   // auto (zoom-adaptive) | 512 | 1024 | 2048
  tableColor: '#5a4535',
  outsideColor: '#15110d',
  textureScale: 1,
  textureStrength: 1,
  showAssembly: true,    // подсветка зоны сборки в центре
  assemblyOpacity: 1,
  boardShadow: true,
  // кусочки
  seamStyle: 'classic',  // classic | reaggie | seamless | groove | cardboard
  hideCompletedSeams: true, // remove internal cut lines when puzzle is 100% solved
  pieceShadow: 0.55,
  pieceBevel: 0.6,
  lightAngle: 315,
  outline: 0.35,
  backColor: '#cdb48c',
  backPattern: 'cardboard', // cardboard | plain | dots | stripes | logo
  selectColor: '#ffd27a',
  selectPulse: true,
  highlightStyle: 'outer', // outer | all | none
  dragHighlight: 'outer',  // outer | all | none
  hoverHighlight: false,
  edgeHighlight: false,
  // управление
  pickMode: 'hold',      // hold - держать кнопку, click - клик взять / клик положить
  emptyDrag: 'select',   // select - рамка, pan - двигать стол
  zoomSpeed: 1,
  invertZoom: false,
  maxZoom: 4,
  rotateWithClicks: true,
  clickRotate: true,       // клик по кусочку: ЛКМ - повернуть влево, ПКМ - вправо
  keyNavMode: 'wasd',      // wasd (smooth pan) | zones (QWEASDZXC 9-zone jump) | off
  panSpeed: 1,             // smooth keyboard pan speed multiplier
  keyGrabMode: 'hold',     // hold (acts like LMB) | toggle (tap to pick / drop)
  // звук
  sound: true,
  volume: 0.6,
  volPick: 1,
  volDrop: 1,
  volSnap: 1,
  volChat: 1,
  volUi: 1,
  // какой звук на какое действие (библиотека в sound.js)
  soundPick: 'cardboard', soundDrop: 'soft', soundSnap: 'wood', soundRotate: 'tick', soundFlip: 'paper', soundChat: 'bell', soundComplete: 'arp',
  // фоновая музыка (сочиняется на ходу, music.js)
  musicOn: true, music: 'piano', musicVolume: 0.35,
  // проигрыватель комнаты
  jukeboxVolume: 0.7, jukeboxMute: false, jukeboxOpen: false, jukeboxDuck: true,
  // quality
  renderer: 'webgl2',    // webgl2 | canvas2d
  hqShadows: false,      // optional screen-space Vogel disk shadows (WebGL2)
  quality: 'high',       // high | medium | low (Canvas 2D fallback)
  mipmaps: true,
  renderScale: 1,        // table render scale
  fpsCap: 0,             // 0 - uncapped
  showPerf: false,       // live FPS & frame-time breakdown overlay (F3)
  // ещё интерфейс
  hudPos: {},
  hudOpacity: 1,
  hudSize: 'normal',     // compact | normal | large
  hudAutoHide: false,    // fade HUD bars out automatically while puzzling
  showMobileFab: true,   // floating quick-actions button on touch devices
  mobFabAutoFade: true,  // dim floating quick-actions button while puzzling
  mobilePortraitCols: '1', // '1' (wide edge-to-edge) | '2' (2-column grid) on portrait phones
  showLeftPill: true,
  showRightPill: true,
  showZoomPill: true,
  tipDelay: 380,
  toastTime: 1,
  panelWidth: 300,
  chatWidth: 320,
  chatFade: 12,
  // ещё стол
  assemblyStyle: 'dashed', // dashed | solid | corners | double | glow | none
  assemblyFit: 'exact',    // exact | padded
  lockCenterSnap: false,   // snap nearby locked groups to exact assembly center
  boardRadius: 0.6,
  vignette: 0.25,
  tableGrid: false,
  // ещё кусочки
  rectStyle: 'classic',    // classic | marching | neon | corners | glass | blueprint
  selectWidth: 3,
  pulseSpeed: 1,
  dragLift: 1,
  snapFlash: true,
  lockedDim: 0,
  edgeDim: 0.16,
  smallOnTop: true,
  // ещё управление
  dragThreshold: 3,
  touchTapPlace: false,  // tap a piece then tap destination to move/snap it on touch screens
  wheelDuringDrag: 'zoom', // zoom | rotate
  keymap: {},
  zoneKeymap: {},
  // мини-карта, лупа, карман
  showMinimap: false,
  minimapSize: 220,
  magnifierZoom: 2.5,
  magnifierSize: 260,
  pocketOpen: false,
  pocketHeight: 150,
  // ещё звук
  reverb: 0.5,
  pitchVar: 0.5,
  stereo: true,
  snapChime: true,
  remoteSounds: true,
  // видео
  videoSeconds: 30,
  videoRes: 1080,
  videoFps: 30,
  videoFormat: 'mp4',
  videoOverlay: true,
  videoHold: 3,
  videoSmooth: true,
  videoCamera: 'board',
  // прочее
  handful: 50,
  lastPort: 47800,
  lastJoinAddress: '',
  libraryView: null,
};

// Какие настройки требуют перерисовки кусочков
export const SPRITE_KEYS = ['seamStyle', 'pieceShadow', 'pieceBevel', 'lightAngle', 'outline', 'quality', 'mipmaps', 'backColor', 'backPattern'];

let cache = null;

export function getSettings() {
  if (!cache) {
    let old = {};
    try { old = JSON.parse(localStorage.getItem('puzzleroom.settings.v1') || '{}'); } catch {}
    let cur = null;
    try { cur = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch {}
    cache = { ...DEFAULTS, ...(cur || { nickname: old.nickname || '', color: old.color || DEFAULTS.color, lastPort: old.lastPort || 47800, lastJoinAddress: old.lastJoinAddress || '' }) };
    if (!cache.nickname) cache.nickname = 'Player' + Math.floor(Math.random() * 900 + 100);
    // обновления значений по умолчанию для старых настроек
    if ((cache.settingsRev || 0) < 1) { cache.showLockBadges = false; cache.settingsRev = 1; }
    if ((cache.settingsRev || 0) < 2) { cache.hoverHighlight = false; cache.settingsRev = 2; }
    if ((cache.settingsRev || 0) < 3) {
      cache.dragLift = 1;
      cache.lockedDim = 0;
      cache.smallOnTop = true;
      cache.settingsRev = 3;
    }
    if ((cache.settingsRev || 0) < 4) {
      // раньше была только галочка «прыжки по столу»: выключенная остаётся выключенной
      cache.keyNavMode = cache.boardKeys === false ? 'off' : 'zones';
      if (cache.libraryView && typeof cache.libraryView === 'object') cache.libraryView.hideCompleted = false;
    }
    if ((cache.settingsRev || 0) < 6) {
      // лишнее из прошлых версий
      for (const k of ['boardKeys', 'wasdRotateQE']) delete cache[k];
      cache.settingsRev = 6;
    }
    const isMobileEnv = typeof window !== 'undefined' && !window.api && (!!window.AndroidBridge || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || ''));
    if (isMobileEnv && (cache.mobileUiRev || 0) < 2) {
      if ((cache.mobileUiRev || 0) < 1) {
        cache.showProgress = false;
        cache.showPieceCount = false;
        cache.showPoints = false;
        cache.showTimer = false;
        cache.showZoomPill = false;
      }
      cache.hudAutoHide = true;
      cache.mobFabAutoFade = true;
      cache.mobileUiRev = 2;
      try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch {}
    }
  }
  return cache;
}

const listeners = new Set();
export function onSettings(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function setSettings(patch) {
  Object.assign(getSettings(), patch);
  localStorage.setItem(KEY, JSON.stringify(cache));
  for (const fn of listeners) { try { fn(cache, patch); } catch (e) { console.error(e); } }
}

// Применить тему целиком (интерфейс + стол + кусочки)
export function applyThemePreset(id) {
  const t = THEMES[id];
  if (!t) return;
  setSettings({ theme: id, accent: '', ...t.table, backColor: t.back, selectColor: t.select });
}

export function resetSettings(keys) {
  const patch = {};
  for (const k of keys) patch[k] = DEFAULTS[k];
  setSettings(patch);
}

// Мелкие локальные данные по комнате (камера, открытые окна)
export function roomLocal(roomKey) {
  const k = 'puzzleroom.room.' + roomKey;
  return {
    get() { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch { return {}; } },
    set(v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
}
