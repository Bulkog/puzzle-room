// Настройки приложения (хранятся локально)

const KEY = 'puzzleroom.settings.v1';

const DEFAULTS = {
  nickname: '',
  color: '#e0a030',
  background: 'wood',      // wood | felt | dark | light | slate | custom
  customBg: '#3a4a3a',
  sound: true,
  volume: 0.6,
  emptyDrag: 'pan',        // что делает ЛКМ по пустому месту: pan | select
  zoomSpeed: 1,
  showCursors: true,
  showLockBadges: true,
  showPlayerNames: true,
  lastPort: 47800,
  lastJoinAddress: '',
  handful: 50,
  edgeHighlight: false,
};

let cache = null;

export function getSettings() {
  if (!cache) {
    try { cache = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { cache = { ...DEFAULTS }; }
    if (!cache.nickname) cache.nickname = 'Игрок' + Math.floor(Math.random() * 900 + 100);
  }
  return cache;
}

const listeners = new Set();
export function onSettings(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function setSettings(patch) {
  Object.assign(getSettings(), patch);
  localStorage.setItem(KEY, JSON.stringify(cache));
  for (const fn of listeners) fn(cache, patch);
}

// Мелкие локальные данные по комнате (камера, открытые окна)
export function roomLocal(roomKey) {
  const k = 'puzzleroom.room.' + roomKey;
  return {
    get() { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch { return {}; } },
    set(v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
}
