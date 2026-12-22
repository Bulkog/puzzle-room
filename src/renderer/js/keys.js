// Клавиши: действия и их сочетания (можно переназначить в настройках)
import { getSettings, setSettings } from './settings.js';

export const ACTIONS = [
  ['Pieces', [
    ['grab', 'Left mouse button (hold: drag / box-select)', ['KeyG']],
    ['grabToggle', 'Pick up / drop piece (toggle)', ['KeyX']],
    ['keyRmb', 'Right mouse button (hold: pan table / menu)', ['KeyC']],
    ['rotL', 'Rotate counter-clockwise', ['KeyQ', 'ArrowLeft']],
    ['rotR', 'Rotate clockwise', ['KeyE', 'ArrowRight']],
    ['flip', 'Flip', ['KeyF']],
    ['lock', 'Lock / unlock', ['KeyL']],
    ['align', 'Lay out the selection neatly', ['Space']],
    ['gather', 'Gather the selection into a pile', ['Shift+Space']],
    ['spreadApart', 'Scatter the selection chaotically', ['Alt+Space']],
    ['selectAll', 'Select everything on the table', ['Ctrl+KeyA']],
    ['deselect', 'Deselect / put back from hand', ['Escape']],
    ['undo', 'Undo', ['Ctrl+KeyZ']],
    ['handful', 'Pour a handful from the box', ['KeyH']],
  ]],
  ['View', [
    ['fitBoard', 'Whole table', ['Home']],
    ['fitAll', 'All pieces', ['End']],
    ['zoomIn', 'Zoom in', ['Equal', 'NumpadAdd']],
    ['zoomOut', 'Zoom out', ['Minus', 'NumpadSubtract']],
    ['panUp', 'Move the table up', ['KeyW', 'ArrowUp']],
    ['panDown', 'Move the table down', ['KeyS', 'ArrowDown']],
    ['panLeft', 'Move the table left', ['KeyA']],
    ['panRight', 'Move the table right', ['KeyD']],
    ['preview', 'Reference picture', ['KeyR', 'KeyP']],
    ['edges', 'Edge highlight', ['KeyB']],
    ['ghost', 'Ghost image', ['KeyO']],
    ['minimap', 'Mini-map', ['KeyM']],
    ['magnifier', 'Magnifier (hold)', ['KeyV']],
    ['zen', 'Zen mode (hide UI)', ['F2']],
    ['perf', 'Performance overlay', ['F3']],
    ['fullscreen', 'Full screen', ['F11']],
  ]],
  ['Tables', [
    ['panel', 'Tables panel', ['Tab']],
    ['pocket', 'Pocket', ['KeyK']],
    ['newTable', 'New mini-table', ['KeyN']],
    ['parent', 'To the parent table', ['Backspace']],
    ['table0', 'Switch to main table', ['Digit0']],
    ['table1', 'Switch to table 1', ['Digit1']],
    ['table2', 'Switch to table 2', ['Digit2']],
    ['table3', 'Switch to table 3', ['Digit3']],
    ['table4', 'Switch to table 4', ['Digit4']],
    ['table5', 'Switch to table 5', ['Digit5']],
    ['table6', 'Switch to table 6', ['Digit6']],
    ['table7', 'Switch to table 7', ['Digit7']],
    ['table8', 'Switch to table 8', ['Digit8']],
    ['table9', 'Switch to table 9', ['Digit9']],
  ]],
  ['Other', [
    ['chat', 'Chat', ['Enter']],
    ['clearChat', 'Clear chat', ['Delete']],
    ['help', 'Help', ['F1']],
  ]],
];

export const ZONE_ACTIONS = [
  ['zone0', 'Zone 1 (top-left)', ['KeyQ']],
  ['zone1', 'Zone 2 (top-center)', ['KeyW']],
  ['zone2', 'Zone 3 (top-right)', ['KeyE']],
  ['zone3', 'Zone 4 (middle-left)', ['KeyA']],
  ['zone4', 'Zone 5 (center)', ['KeyS']],
  ['zone5', 'Zone 6 (middle-right)', ['KeyD']],
  ['zone6', 'Zone 7 (bottom-left)', ['KeyZ']],
  ['zone7', 'Zone 8 (bottom-center)', ['KeyX']],
  ['zone8', 'Zone 9 (bottom-right)', ['KeyC']],
];

const DEFAULT_MAP = {};
for (const [, list] of ACTIONS) for (const [id, , keys] of list) DEFAULT_MAP[id] = keys;
const DEFAULT_ZONE_MAP = {};
for (const [id, , keys] of ZONE_ACTIONS) DEFAULT_ZONE_MAP[id] = keys;

export function comboOf(e) {
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && e.code !== 'ShiftLeft' && e.code !== 'ShiftRight') parts.push('Shift');
  parts.push(e.code);
  return parts.join('+');
}

export function keymap() {
  const over = getSettings().keymap || {};
  const map = { ...DEFAULT_MAP, ...over };
  const rev = new Map();
  for (const [id, keys] of Object.entries(map)) for (const k of keys || []) if (k) rev.set(k, id);
  return { map, rev };
}

export function actionFor(e) {
  const rev = keymap().rev;
  const exact = rev.get(comboOf(e));
  if (exact) return exact;
  const base = rev.get(e.code);
  // Allow Shift + pan key (holding Shift for faster WASD pan before pressing W/A/S/D)
  if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (base === 'panUp' || base === 'panDown' || base === 'panLeft' || base === 'panRight') return base;
  }
  // Allow modifiers (Ctrl/Shift/Alt) with virtual mouse keys just like real LMB/RMB
  if (base === 'grab' || base === 'grabToggle' || base === 'keyRmb') return base;
  return null;
}

export function tableActionFor(e) {
  const rev = keymap().rev;
  const exact = rev.get(comboOf(e));
  if (exact && /^table([0-9])$/.test(exact)) {
    return { idx: +exact.slice(5), mode: 'switch' };
  }
  if (!e.ctrlKey && !e.metaKey && (e.shiftKey || e.altKey)) {
    const base = rev.get(e.code);
    if (base && /^table([0-9])$/.test(base)) {
      const idx = +base.slice(5);
      if (e.altKey && !e.shiftKey) return { idx, mode: 'send' };
      if (e.shiftKey && !e.altKey && idx > 0) return { idx, mode: 'window' };
    }
  }
  return null;
}

export function bindingsOf(id) { return keymap().map[id] || []; }

export function setBinding(id, idx, combo) {
  const S = getSettings();
  const km = { ...(S.keymap || {}) };
  const cur = [...(km[id] || DEFAULT_MAP[id] || [])];
  // убираем это сочетание у других действий
  if (combo) {
    for (const [other, keys] of Object.entries({ ...DEFAULT_MAP, ...km })) {
      if (other !== id && (keys || []).includes(combo)) km[other] = keys.filter((k) => k !== combo);
    }
  }
  cur[idx] = combo;
  km[id] = cur.filter(Boolean);
  setSettings({ keymap: km });
}

export function zoneKeymap() {
  const over = getSettings().zoneKeymap || {};
  const map = { ...DEFAULT_ZONE_MAP, ...over };
  const rev = new Map();
  for (const [id, keys] of Object.entries(map)) for (const k of keys || []) if (k) rev.set(k, +id.slice(4));
  return { map, rev };
}

/** Keys that really work for an action right now: in 9-zone mode QWEASDZXC belong to the zones. */
export function activeBindingsOf(id) {
  const keys = bindingsOf(id);
  if (getSettings().keyNavMode !== 'zones') return keys;
  const { rev } = zoneKeymap();
  return keys.filter((k) => !rev.has(k));
}

export function zoneBindingsOf(id) { return zoneKeymap().map[id] || []; }

export function zoneIndexFor(e) {
  const idx = zoneKeymap().rev.get(comboOf(e));
  return idx !== undefined ? idx : -1;
}

export function setZoneBinding(id, idx, combo) {
  const S = getSettings();
  const zm = { ...(S.zoneKeymap || {}) };
  const cur = [...(zm[id] || DEFAULT_ZONE_MAP[id] || [])];
  if (combo) {
    for (const [other, keys] of Object.entries({ ...DEFAULT_ZONE_MAP, ...zm })) {
      if (other !== id && (keys || []).includes(combo)) zm[other] = keys.filter((k) => k !== combo);
    }
  }
  cur[idx] = combo;
  zm[id] = cur.filter(Boolean);
  setSettings({ zoneKeymap: zm });
}

export function resetKeymap() { setSettings({ keymap: {}, zoneKeymap: {} }); }

export const CONTROL_PRESETS = [
  {
    id: 'classic',
    name: 'Classic (9-zone jump)',
    desc: 'Hold LMB to drag, QWE/ASD/ZXC jump across 9 table zones, arrows rotate',
    patch: {
      pickMode: 'hold',
      emptyDrag: 'select',
      keyNavMode: 'zones',
      keymap: {
        panUp: ['ArrowUp'],
        panDown: ['ArrowDown'],
        panLeft: [],
        panRight: [],
        rotL: ['ArrowLeft'],
        rotR: ['ArrowRight'],
      },
    },
  },
  {
    id: 'wasd',
    name: 'WASD + Keyboard mouse',
    desc: 'Smooth W/A/S/D table pan, Q/E rotate, G = hold LMB, X = toggle pick/drop, C = hold RMB',
    patch: {
      pickMode: 'hold',
      emptyDrag: 'select',
      keyNavMode: 'wasd',
      keymap: {},
    },
  },
  {
    id: 'trackpad',
    name: 'Laptop / Trackpad',
    desc: 'Space/G = hold LMB (drag / box-select), X = toggle pick/drop, C = hold RMB (pan table), W/A/S/D pan, Q/E rotate',
    patch: {
      pickMode: 'hold',
      emptyDrag: 'select',
      keyNavMode: 'wasd',
      keymap: { grab: ['Space', 'KeyG'], grabToggle: ['KeyX'], keyRmb: ['KeyC'], align: ['KeyT'] },
    },
  },
];

export function applyControlPreset(id) {
  const p = CONTROL_PRESETS.find((x) => x.id === id);
  if (!p) return null;
  setSettings({ ...p.patch });
  return p;
}

const NAMES = {
  Space: 'Space', Escape: 'Esc', Backspace: 'Backspace', Enter: 'Enter', Delete: 'Delete', Tab: 'Tab',
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Equal: '+', Minus: '−', NumpadAdd: 'Num +', NumpadSubtract: 'Num −',
  Home: 'Home', End: 'End', PageUp: 'PgUp', PageDown: 'PgDn',
};
export function prettyKey(combo) {
  if (!combo) return '-';
  return combo.split('+').map((p) => NAMES[p] || p.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ')).join(' + ');
}
