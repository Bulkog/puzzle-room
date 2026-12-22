// Settings modal: organized into clean, logical tabs with live piece preview

import { LANGS } from './i18n.js';
import { el, modal, toast, confirmBox } from './ui.js';
import { getSettings, setSettings, THEMES, DEFAULTS, applyThemePreset } from './settings.js';
import { TEXTURES, backgroundTile } from './backgrounds.js';
import { FONT_NAMES } from './theme.js';
import { sfx, VOICES, CHIMES, FANFARES, SOUND_SETS } from './sound.js';
import { MUSIC_STYLES } from './music.js';
import { generatePuzzle } from '../../shared/geometry.js';
import { piecePath, backFill } from './sprites.js';
import { iconSvg } from './icons.js';
import {
  ACTIONS, ZONE_ACTIONS, bindingsOf, setBinding,
  zoneBindingsOf, setZoneBinding, resetKeymap, prettyKey, comboOf,
  CONTROL_PRESETS, applyControlPreset,
} from './keys.js';
import { RULE_PRESETS } from './rules.js';
import { platform } from './platform.js';

const TABLE_COLORS = ['#5a4535', '#6b4a33', '#8a6a4a', '#2f5a3c', '#517151', '#8fbc8f', '#2c4a66', '#4682b4', '#7592ac', '#4d4170', '#896262', '#593e3e', '#a68836', '#222222', '#3b3f45', '#666666', '#bbbbbb', '#e8c9cf', '#d8cdb8'];
const OUTSIDE_COLORS = ['#15110d', '#0a0d17', '#101712', '#131019', '#101113', '#000000', '#2a2520', '#cdaab1', '#cfc3b0', '#ffffff'];
const BACK_COLORS = ['#cdb48c', '#e2cfb1', '#d8cfe2', '#cfc6b3', '#f2e6d8', '#bfb8a8', '#9c8466', '#5a6b7a', '#7a4b4b', '#2f3a2f', '#ffffff', '#222222'];
const SELECT_COLORS = ['#ffd27a', '#ffffff', '#7fd3ff', '#8ff0ff', '#e6ff8a', '#ff9d1f', '#ff4f8a', '#ffd1ff', '#9cff9c', '#ff5555'];

export function openSettings(game = null, startTab = 'appearance') {
  const S = getSettings();
  const tabs = [
    ['appearance', 'palette', 'Appearance'],
    ['table', 'table', 'Table'],
    ['pieces', 'shape', 'Pieces'],
    ['controls', 'mouse', 'Controls'],
    ['keys', 'keyboard', 'Keybindings'],
    ['sound', 'sound', 'Audio'],
    ['general', 'eye', 'General'],
    ['perf', 'sparkle', 'Performance'],
  ];
  const nav = el('div', { class: 'set-nav' });
  let M = null;
  const pane = el('div', { class: 'set-pane' });
  const body = el('div', { class: 'set-wrap' }, nav, pane);
  let current = BUILD[startTab] ? startTab : 'appearance';
  const show = (id) => {
    current = id;
    for (const b of nav.children) b.classList.toggle('on', b.dataset.tab === id);
    pane.innerHTML = '';
    pane.append(BUILD[id]());
    pane.scrollTop = 0;
  };
  for (const [id, ic, name] of tabs) {
    nav.append(el('button', { class: 'set-tab', 'data-tab': id, onclick: () => show(id) }, el('span', { html: iconSvg(ic, 18) }), name));
  }
  nav.append(el('div', { class: 'tb-spacer' }),
    el('button', {
      class: 'set-tab danger', onclick: async () => {
        if (!(await confirmBox('Reset all appearance and control settings to defaults? Your nickname and colour will stay.', 'Reset'))) return;
        const keep = { nickname: S.nickname, color: S.color, lastPort: S.lastPort, lastJoinAddress: S.lastJoinAddress };
        setSettings({ ...DEFAULTS, ...keep });
        show(current);
      },
    }, el('span', { html: iconSvg('reset', 18) }), 'Reset all'));
  M = modal({
    title: 'Settings', width: 900, cls: 'settings-modal', body,
  });
  show(current);
}

// ---------- form helpers ----------
function row(label, control, hint) {
  return el('div', { class: 'set-row' },
    el('div', { class: 'set-label' }, label, hint ? el('div', { class: 'set-hint' }, hint) : null),
    el('div', { class: 'set-ctrl' }, control));
}
function toggle(key, onChange) {
  const S = getSettings();
  const i = el('input', { type: 'checkbox', checked: !!S[key] });
  i.addEventListener('change', () => { setSettings({ [key]: i.checked }); onChange?.(i.checked); });
  return el('label', { class: 'switch' }, i, el('span', { class: 'slider-knob' }));
}
function slider(key, min, max, step, fmt = (v) => v, onInput) {
  const S = getSettings();
  const out = el('span', { class: 'set-val' }, fmt(S[key]));
  const i = el('input', { type: 'range', min, max, step, value: S[key] });
  i.addEventListener('input', () => { out.textContent = fmt(+i.value); setSettings({ [key]: +i.value }); onInput?.(+i.value); });
  return el('div', { class: 'set-slider' }, i, out);
}
function segmented(key, options, onChange) {
  const S = getSettings();
  const wrap = el('div', { class: 'seg' });
  for (const [val, label] of options) {
    wrap.append(el('button', {
      class: 'seg-btn' + (String(S[key]) === String(val) ? ' on' : ''),
      onclick: (e) => {
        setSettings({ [key]: val });
        for (const b of wrap.children) b.classList.remove('on');
        e.currentTarget.classList.add('on');
        onChange?.(val);
      },
    }, label));
  }
  return wrap;
}
function colors(key, palette, onChange) {
  const S = getSettings();
  const wrap = el('div', { class: 'swatches' });
  const custom = el('input', { type: 'color', value: S[key] || '#888888', title: 'Custom colour' });
  const render = () => {
    const cur = getSettings()[key];
    for (const b of wrap.querySelectorAll('.swatch')) b.classList.toggle('on', b.dataset.c === cur);
  };
  for (const c of palette) wrap.append(el('button', { class: 'swatch', 'data-c': c, style: { background: c }, title: c, onclick: () => { setSettings({ [key]: c }); custom.value = c; render(); onChange?.(c); } }));
  custom.addEventListener('input', () => { setSettings({ [key]: custom.value }); render(); onChange?.(custom.value); });
  wrap.append(el('label', { class: 'swatch custom', title: 'Custom colour' }, custom, '+'));
  render();
  return wrap;
}
function stackedRow(label, control, hint) {
  return el('div', { class: 'set-row stacked' },
    el('div', { class: 'set-label' }, label, hint ? el('div', { class: 'set-hint' }, hint) : null),
    el('div', { class: 'set-ctrl' }, control));
}
function styleCards(key, options, drawFn, onChange) {
  const wrap = el('div', { class: 'style-grid' });
  const canvases = [];
  const redrawAll = () => {
    const cur = getSettings()[key];
    for (const { val, btn, cv } of canvases) {
      btn.classList.toggle('on', String(cur) === String(val));
      drawFn(cv, val);
    }
  };
  for (const [val, label] of options) {
    const cv = el('canvas', {});
    const btn = el('button', {
      type: 'button',
      class: 'style-card' + (String(getSettings()[key]) === String(val) ? ' on' : ''),
      onclick: () => {
        setSettings({ [key]: val });
        redrawAll();
        onChange?.(val);
      },
    }, cv, el('span', {}, label));
    canvases.push({ val, btn, cv });
    wrap.append(btn);
  }
  setTimeout(redrawAll, 0);
  return { root: wrap, redraw: redrawAll };
}
function section(title, ...rows) {
  return el('div', { class: 'set-section' }, el('div', { class: 'set-section-title' }, title), ...rows);
}
const pct = (v) => Math.round(v * 100) + '%';

// ---------- tabs ----------
const BUILD = {
  appearance() {
    const S = getSettings();
    const grid = el('div', { class: 'theme-grid' });
    for (const [id, t] of Object.entries(THEMES)) {
      const tile = backgroundTile(t.table.tableTexture, t.table.tableColor, 1).toDataURL();
      grid.append(el('button', {
        class: 'theme-card' + (S.theme === id ? ' on' : ''),
        onclick: () => { applyThemePreset(id); for (const c of grid.children) c.classList.remove('on'); grid.children[Object.keys(THEMES).indexOf(id)].classList.add('on'); },
      },
      el('div', { class: 'theme-prev', style: { background: t.ui.bg } },
        el('div', { class: 'tp-bar', style: { background: t.ui.panel, borderColor: t.ui.line } },
          el('i', { style: { background: t.ui.accent } }), el('i', { style: { background: t.ui.muted } }), el('i', { style: { background: t.ui.muted } })),
        el('div', { class: 'tp-table', style: { backgroundImage: `url(${tile})`, backgroundSize: '60px' } },
          el('div', { class: 'tp-piece', style: { background: t.back } }), el('div', { class: 'tp-piece sel', style: { borderColor: t.select } }))),
      el('div', { class: 'theme-name' }, t.name)));
    }
    return el('div', {},
      section('Theme presets', el('div', { class: 'set-hint' }, 'Sets UI colours, table surface, piece back, and selection colour. You can tweak any part afterwards.'), grid),
      section('Interface style',
        row('Accent colour', el('div', { class: 'row' }, colors('accent', ['#e9a84c', '#d9925b', '#9ccf6a', '#5fb7e6', '#b592f0', '#e0708f', '#5b8cff', '#ff6b6b', '#3fb39c', '#d0d3d8']),
          el('button', { class: 'btn small', onclick: () => { setSettings({ accent: '' }); toast('Accent from theme', 'info', 1200); } }, 'From theme'))),
        row('Font', segmented('font', Object.entries(FONT_NAMES))),
        row('Interface scale', slider('uiScale', 0.75, 1.5, 0.05, pct), 'Size of buttons and text'),
        row('Corner rounding', slider('radius', 0, 22, 1, (v) => v + 'px')),
        row('Translucent panels', toggle('glass')),
        row('Interface animations', toggle('animations')),
      ),
      section('Floating toolbars',
        row('Button size', segmented('hudSize', [['compact', 'Compact'], ['normal', 'Normal'], ['large', 'Large']])),
        row('Idle toolbar opacity', slider('hudOpacity', 0.25, 1, 0.05, pct), 'Always opaque on hover'),
        row('Auto-hide toolbars', toggle('hudAutoHide'), 'Fades HUD out while puzzling; move cursor to edge or tap the top bar to reveal'),
        platform.caps.mobile ? row('Floating quick button', toggle('showMobileFab'), 'Draggable quick-actions button for touch play') : null,
        platform.caps.mobile ? row('Fade floating button when idle', toggle('mobFabAutoFade'), 'Dims the floating button automatically while puzzling') : null,
        row('Top-left room bar', toggle('showLeftPill')),
        row('Top-right tools bar', toggle('showRightPill')),
        row('Bottom zoom bar', toggle('showZoomPill')),
        row('Toolbar positions', el('button', { class: 'btn small', onclick: () => { setSettings({ hudPos: {} }); toast('Panels reset to default positions', 'info', 1200); } }, 'Reset positions'), 'Drag any toolbar by the dotted grip · F2 toggles Zen mode'),
      ),
    );
  },

  table() {
    const tex = el('div', { class: 'tex-grid' });
    let redrawFrames = () => {};
    const renderTex = () => {
      tex.innerHTML = '';
      const cur = getSettings();
      for (const [id, name] of Object.entries(TEXTURES)) {
        const url = backgroundTile(id, cur.tableColor, cur.textureStrength).toDataURL();
        tex.append(el('button', {
          class: 'tex-card' + (cur.tableTexture === id ? ' on' : ''),
          onclick: () => { setSettings({ tableTexture: id }); renderTex(); redrawFrames(); },
        }, el('div', { class: 'tex-prev', style: { backgroundImage: `url(${url})` } }), el('span', {}, name)));
      }
      redrawFrames();
    };
    const framePicker = styleCards('assemblyStyle', [
      ['dashed', 'Dashed'], ['solid', 'Solid'], ['corners', 'Corners'],
      ['double', 'Double'], ['glow', 'Glow'], ['none', 'None'],
    ], drawAssemblyPreview);
    redrawFrames = framePicker.redraw;
    renderTex();
    return el('div', {},
      section('Table surface', tex,
        row('Table colour', colors('tableColor', TABLE_COLORS, renderTex)),
        row('Texture resolution', segmented('tableTexRes', [['auto', 'Auto (zoom-sharp)'], [512, '512 px'], [1024, '1024 px'], [2048, '2048 px']]), 'Auto adds finer grain as you zoom in so pixels never show'),
        row('Texture strength', slider('textureStrength', 0, 2, 0.05, pct, () => { clearTimeout(this._t); this._t = setTimeout(renderTex, 200); })),
        row('Pattern scale', slider('textureScale', 0.3, 3, 0.05, pct)),
      ),
      section('Surroundings',
        row('Background colour', colors('outsideColor', OUTSIDE_COLORS)),
        row('Table shadow', toggle('boardShadow')),
      ),
      section('Assembly guide',
        row('Show assembly area', toggle('showAssembly'), 'Visual frame in the centre of the main table; pieces do not snap to it'),
        row('Frame size', segmented('assemblyFit', [['exact', 'Exact puzzle size'], ['padded', 'Slightly larger']], redrawFrames)),
        stackedRow('Frame style', framePicker.root),
        row('Frame opacity', slider('assemblyOpacity', 0.1, 2, 0.05, pct, redrawFrames)),
        row('Snap locked clusters to centre', toggle('lockCenterSnap'), 'When locking a nearby assembled border or cluster, gently align it pixel-perfectly to the centre frame'),
      ),
      section('Shape and lighting',
        row('Table corner rounding', slider('boardRadius', 0, 3, 0.05, pct)),
        row('Vignette', slider('vignette', 0, 1, 0.05, pct)),
        row('Table grid', toggle('tableGrid'), 'Subtle grid lines matching piece size'),
      ),
    );
  },

  pieces() {
    const prev = el('canvas', { class: 'piece-preview' });
    let redrawSeam = () => {};
    let redrawBack = () => {};
    let redrawRects = () => {};
    let redrawHl = () => {};
    let redrawDragHl = () => {};
    const redraw = () => {
      drawPiecePreview(prev);
      redrawSeam();
      redrawBack();
      redrawRects();
      redrawHl();
      redrawDragHl();
    };
    setTimeout(redraw, 0);
    const seamPicker = styleCards('seamStyle', [
      ['classic', 'Classic'], ['reaggie', 'Clean'], ['seamless', 'Seamless'],
      ['groove', 'Groove'], ['cardboard', 'Cardboard'],
    ], drawSeamPreview, redraw);
    redrawSeam = seamPicker.redraw;
    const backPicker = styleCards('backPattern', [
      ['cardboard', 'Cardboard'], ['plain', 'Plain'], ['dots', 'Polka dots'],
      ['stripes', 'Stripes'], ['logo', 'Logo'],
    ], drawBackPatternPreview, redraw);
    redrawBack = backPicker.redraw;
    const rectPicker = styleCards('rectStyle', [
      ['classic', 'Classic'], ['reaggie', 'Reaggie'], ['marching', 'Marching'],
      ['neon', 'Neon'], ['corners', 'Corners'], ['glass', 'Glass'], ['blueprint', 'Blueprint'],
    ], drawRectPreview);
    redrawRects = rectPicker.redraw;
    const hlPicker = styleCards('highlightStyle', [
      ['outer', 'Outer contour'], ['all', 'Every piece'], ['none', 'Off'],
    ], drawHighlightPreview, redraw);
    redrawHl = hlPicker.redraw;
    const dragHlPicker = styleCards('dragHighlight', [
      ['outer', 'Outer contour'], ['all', 'Every piece'], ['shadow', 'Dark shadow'], ['none', 'Off'],
    ], drawDragHighlightPreview, redraw);
    redrawDragHl = dragHlPicker.redraw;
    return el('div', {},
      el('div', { class: 'piece-preview-wrap' }, prev, el('div', { class: 'set-hint' }, 'Live preview of snapped seams, selection contour, and piece back.')),
      section('Edges and lighting',
        stackedRow('Edge & seam style', seamPicker.root),
        row('Hide seams when puzzle is complete', toggle('hideCompletedSeams'), 'Shows the finished picture cleanly without cut lines'),
        row('Shadow under pieces', slider('pieceShadow', 0, 1, 0.05, pct, redraw)),
        row('Relief (bevel)', slider('pieceBevel', 0, 1.5, 0.05, pct, redraw)),
        row('Light direction', slider('lightAngle', 0, 359, 1, (v) => lightName(v), redraw)),
        row('Outline', slider('outline', 0, 1, 0.05, pct, redraw)),
      ),
      section('Back side',
        row('Colour', colors('backColor', BACK_COLORS, redraw)),
        stackedRow('Pattern', backPicker.root),
      ),
      section('Selection and highlights',
        stackedRow('Selection box style', rectPicker.root),
        stackedRow('Highlight style', hlPicker.root),
        stackedRow('Highlight while dragging', dragHlPicker.root, 'Choose coloured contour, dark lift shadow only, or completely clean dragging'),
        row('Selection colour', colors('selectColor', SELECT_COLORS, redraw)),
        row('Pulsing selection', toggle('selectPulse')),
        row('Highlight under cursor', toggle('hoverHighlight')),
        row('Outline width', slider('selectWidth', 1, 6, 0.5, (v) => v + ' px', redraw)),
        row('Pulse speed', slider('pulseSpeed', 0.3, 3, 0.1, (v) => '×' + v.toFixed(1))),
      ),
      section('Behaviour',
        row('Smaller pieces on top', toggle('smallOnTop'), 'Keeps loose pieces visible above larger assembled sections'),
        row('Held piece scale', slider('dragLift', 1, 1.15, 0.01, (v) => '+' + Math.round((v - 1) * 100) + '%'), 'Enlarges pieces while dragging (0% = off)'),
        row('Flash on join', toggle('snapFlash')),
        row('Lock icon on locked pieces', toggle('showLockBadges'), 'Off by default so it does not cover the picture'),
        row('Dim locked pieces', slider('lockedDim', 0, 0.6, 0.05, pct), '0% keeps true colours when locked'),
        row('Non-edge brightness (edges mode)', slider('edgeDim', 0.03, 0.6, 0.01, pct)),
      ),
    );
  },

  controls() {
    const root = el('div', {});
    const S = getSettings();
    const curNav = S.keyNavMode;
    const curGrab = S.keymap?.grab || ['KeyG'];
    const presetCards = el('div', { class: 'ctrl-presets' }, ...CONTROL_PRESETS.map((p) => {
      const pGrab = p.patch.keymap?.grab || ['KeyG'];
      const active = curNav === p.patch.keyNavMode
        && S.pickMode === p.patch.pickMode
        && curGrab.includes('Space') === pGrab.includes('Space');
      return el('button', {
        type: 'button',
        class: 'ctrl-preset-card' + (active ? ' on' : ''),
        onclick: () => {
          applyControlPreset(p.id);
          toast(`${p.name}`, 'info', 1600);
          const parent = root.parentElement;
          if (parent) { parent.innerHTML = ''; parent.append(BUILD.controls()); }
        },
      }, el('div', { class: 'ctrl-preset-title' }, p.name), el('div', { class: 'ctrl-preset-desc' }, p.desc));
    }));

    root.append(
      section('Control schemes', el('div', { class: 'set-hint' }, 'One-click presets for mouse, WASD camera movement, or laptop trackpads. You can tweak any option below.'), presetCards),
      section('Mouse & trackpad',
        row('Pickup mode', segmented('pickMode', [['hold', 'Hold button'], ['click', 'Click to pick / drop']])),
        row('LMB on empty space', segmented('emptyDrag', [['select', 'Selection box'], ['pan', 'Pan table']]), 'Right or middle button always pans the table'),
        row('Rotate by clicking a piece', toggle('clickRotate'), 'LMB left, RMB right. When off, RMB on a piece opens the menu'),
        row('Zoom speed', slider('zoomSpeed', 0.3, 3, 0.1, (v) => '×' + v.toFixed(1))),
        row('Invert wheel', toggle('invertZoom')),
        row('Maximum zoom', segmented('maxZoom', [[2, 'Normal'], [4, 'Strong'], [8, 'Very strong']])),
        row('Wheel while holding pieces', segmented('wheelDuringDrag', [['zoom', 'Zoom'], ['rotate', 'Rotate']])),
        row('Drag threshold', slider('dragThreshold', 1, 12, 1, (v) => v + ' px'), 'Pixels of movement before a click becomes a drag'),
        row('Tap to move pieces (touch)', toggle('touchTapPlace'), 'Tap a piece to select it, then tap anywhere on the table to teleport and snap it there'),
      ),
      section('Keyboard',
        row('Table navigation keys', segmented('keyNavMode', [['wasd', 'Smooth pan (rebindable)'], ['zones', '9-zone jump'], ['off', 'Off']]), 'Pan keys (W/A/S/D) and rotate keys (Q/E) can all be remapped in Keybindings · Shift pans faster'),
        row('Keyboard pan speed', slider('panSpeed', 0.2, 5, 0.1, (v) => '×' + v.toFixed(1)), 'Camera movement speed when holding pan keys (Shift gives ×1.85 boost)'),
        el('div', { class: 'set-hint', style: { padding: '6px 0 2px' } }, 'Keyboard mouse keys (all rebindable in Keybindings): G / Space = hold LMB (drag or box-select), X = toggle pick / drop, C = hold RMB (pan table / menu).'),
        row('Handful size (H)', (() => {
          const i = el('input', { class: 'input small', type: 'number', min: 1, max: 2000, value: S.handful });
          i.addEventListener('change', () => setSettings({ handful: Math.max(1, +i.value | 0) }));
          return i;
        })(), 'Used in Box Mode'),
      ),
      section('Widgets',
        row('Mini-map', toggle('showMinimap'), 'Shortcut: M'),
        row('Mini-map size', slider('minimapSize', 140, 400, 10, (v) => v + ' px')),
        row('Magnifier zoom', slider('magnifierZoom', 1.5, 6, 0.1, (v) => '×' + v.toFixed(1)), 'Hold V to open'),
        row('Magnifier size', slider('magnifierSize', 140, 480, 10, (v) => v + ' px')),
        row('Pocket height', slider('pocketHeight', 100, 320, 10, (v) => v + ' px'), 'Shortcut: K'),
      ),
    );
    return root;
  },

  keys() {
    const wrap = el('div', {});
    const makeBindBtns = (id, keys, onSet) => {
      const btns = el('div', { class: 'key-btns' });
      for (let i = 0; i < Math.max(2, keys.length); i++) {
        const b = el('button', { class: 'key-btn' + (keys[i] ? '' : ' empty') }, keys[i] ? prettyKey(keys[i]) : '+');
        b.addEventListener('click', () => {
          b.textContent = 'press a key...'; b.classList.add('wait');
          const onKey = (e) => {
            if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(e.code)) return;
            e.preventDefault(); e.stopPropagation();
            window.removeEventListener('keydown', onKey, true);
            if (e.code === 'Escape') { render(); return; }
            onSet(id, i, e.code === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey ? null : comboOf(e));
            render();
          };
          window.addEventListener('keydown', onKey, true);
        });
        btns.append(b);
      }
      return btns;
    };
    const render = () => {
      wrap.innerHTML = '';
      wrap.append(
        el('div', { class: 'row' },
          el('div', { class: 'set-hint', style: { flex: 1 } }, 'Click a binding, then press a new key (Ctrl / Alt / Shift allowed). Esc cancels, Backspace clears.'),
          el('button', { class: 'btn small', onclick: () => { resetKeymap(); render(); } }, 'Default')),
        section('Camera movement',
          row('Keyboard pan speed', slider('panSpeed', 0.2, 5, 0.1, (v) => '×' + v.toFixed(1)), 'Movement speed when holding pan keys · Shift boosts speed')),
      );
      for (const [group, list] of ACTIONS) {
        const sec = section(group);
        if (group === 'Tables') {
          sec.append(el('div', { class: 'set-hint', style: { marginBottom: '6px' } }, 'Hold Shift + table key to open it in a floating window, or Alt + table key to send selected pieces there.'));
        }
        for (const [id, label] of list) {
          sec.append(row(label, makeBindBtns(id, bindingsOf(id), setBinding)));
        }
        wrap.append(sec);
      }
      const zoneSec = section('Table zones (9-zone jump mode)',
        el('div', { class: 'set-hint', style: { marginBottom: '6px' } }, 'Used when "9-zone jump" is enabled in Controls. Every zone key can be remapped or cleared.'));
      for (const [id, label] of ZONE_ACTIONS) {
        zoneSec.append(row(label, makeBindBtns(id, zoneBindingsOf(id), setZoneBinding)));
      }
      wrap.append(zoneSec);
    };
    render();
    return wrap;
  },

  sound() {
    const test = (fn) => el('button', { class: 'btn small', 'data-tip': 'Listen', onclick: fn }, '▶');
    const choose = (key, lib, kind) => {
      const sel = el('select', { class: 'input small sound-select' },
        ...Object.entries(lib).map(([id, [name]]) => el('option', { value: id, selected: getSettings()[key] === id }, name)));
      sel.addEventListener('change', () => { setSettings({ [key]: sel.value }); sfx.preview(kind, sel.value); });
      return el('div', { class: 'row' }, sel, test(() => sfx.preview(kind, getSettings()[key])));
    };
    const pane = el('div', {});
    const sets = el('div', { class: 'seg wrap' }, ...Object.entries(SOUND_SETS).map(([id, [name, vals]]) => el('button', {
      class: 'seg-btn', onclick: () => { setSettings(vals); sfx.preview('voice', vals.soundSnap); const p = pane.parentElement; if (p) { p.innerHTML = ''; p.append(BUILD.sound()); } },
    }, name)));
    const musicSel = el('select', { class: 'input small sound-select' },
      ...Object.entries(MUSIC_STYLES).filter(([id]) => id !== 'off').map(([id, name]) => el('option', { value: id, selected: getSettings().music === id }, name)));
    musicSel.addEventListener('change', () => setSettings({ music: musicSel.value, musicOn: true }));
    pane.append(
      section('Sound effects',
        row('Enable sounds', toggle('sound')),
        row('Master volume', slider('volume', 0, 1, 0.05, pct)),
        row('Room echo', slider('reverb', 0, 1.5, 0.05, pct, () => { clearTimeout(this._s); this._s = setTimeout(() => sfx.snap(true), 150); })),
        row('Pitch variation', slider('pitchVar', 0, 1.5, 0.05, pct), 'Subtle pitch shifts so clicks sound natural'),
        row('Stereo', toggle('stereo'), 'Spreads pouring sounds across left and right'),
        row('Chime on large joins', toggle('snapChime')),
        row('Other players\' sounds', toggle('remoteSounds')),
      ),
      section('Music',
        row('Background music', toggle('musicOn'), 'Generated procedurally on the fly'),
        row('Style', musicSel),
        row('Music volume', slider('musicVolume', 0, 1, 0.05, pct)),
        row('Duck music during room player', toggle('jukeboxDuck')),
        row('Room player volume', slider('jukeboxVolume', 0, 1, 0.05, pct), 'Local to you only'),
      ),
      section('Event sounds',
        row('Presets', sets, 'Applies a complete sound theme below'),
        row('Pick up', choose('soundPick', VOICES, 'voice')),
        row('Drop', choose('soundDrop', VOICES, 'voice')),
        row('Join', choose('soundSnap', VOICES, 'voice')),
        row('Rotate', choose('soundRotate', VOICES, 'voice')),
        row('Flip', choose('soundFlip', VOICES, 'voice')),
        row('Chat message', choose('soundChat', CHIMES, 'chat')),
        row('Puzzle complete', choose('soundComplete', FANFARES, 'complete')),
      ),
      section('Event volumes',
        row('Pick up', el('div', { class: 'row' }, slider('volPick', 0, 2, 0.05, pct), test(() => sfx.pick()))),
        row('Drop', el('div', { class: 'row' }, slider('volDrop', 0, 2, 0.05, pct), test(() => sfx.drop()))),
        row('Join', el('div', { class: 'row' }, slider('volSnap', 0, 2, 0.05, pct), test(() => sfx.snap()))),
        row('Chat', el('div', { class: 'row' }, slider('volChat', 0, 2, 0.05, pct), test(() => sfx.message()))),
        row('Interface', el('div', { class: 'row' }, slider('volUi', 0, 2, 0.05, pct), test(() => sfx.rotate()))),
      ),
    );
    return pane;
  },

  general() {
    return el('div', {},
      section('Language',
        row('Interface language', el('div', { 'data-notr': '' }, segmented('language', LANGS))),
      ),
      section('New rooms',
        row('Default puzzle setup', segmented('defaultCreateMode', [['random', 'Randomize'], ['exact', 'Custom']]), 'Initial mode selected when creating a new puzzle'),
        row('Default room rules', segmented('defaultRulePreset', RULE_PRESETS.map((p) => [p.id, p.name])), 'Initial helpers preset selected when creating a new puzzle room'),
      ),
      section('Library & Gallery',
        row('Show names on puzzle cards', toggle('showPuzzleNames'), 'When off, the name shows on hover'),
        row('Show names on gallery cards', toggle('showGalleryNames'), 'When off, the name shows on hover'),
        platform.caps.mobile ? row('Portrait phone grid', segmented('mobilePortraitCols', [['1', '1 column (wide)'], ['2', '2 columns']]), 'Card layout in vertical phone orientation') : null,
      ),
      section('HUD and overlays',
        row('Player list', toggle('showUserList')),
        row('Chat', toggle('showChat')),
        row('Mute chat sound', toggle('muteChat')),
        row('Other players\' cursors', toggle('showCursors')),
        row('Names on cursors', toggle('showNames')),
        row('Timer', toggle('showTimer')),
        row('Progress bar', toggle('showProgress')),
        row('Piece count', toggle('showPieceCount')),
        row('Score counter', toggle('showPoints')),
        row('Auto-hide toolbars', toggle('hudAutoHide'), 'Fades HUD out while puzzling'),
        row('Join "+10" pop-ups', toggle('showPointPopups'), 'Total score remains visible on the top bar'),
        row('Toast notifications', toggle('showToasts')),
      ),
      section('Panels and timing',
        row('Tables panel width', slider('panelWidth', 240, 480, 10, (v) => v + ' px')),
        row('Chat width', slider('chatWidth', 240, 560, 10, (v) => v + ' px')),
        row('Chat fade delay', slider('chatFade', 3, 60, 1, (v) => v + ' s')),
        row('Notification duration', slider('toastTime', 0.4, 3, 0.1, (v) => '×' + v.toFixed(1))),
        row('Tooltip delay', slider('tipDelay', 0, 1500, 50, (v) => v + ' ms')),
      ),
    );
  },

  perf() {
    return el('div', {},
      section('Renderer',
        row('Renderer', segmented('renderer', [['webgl2', 'WebGL2 (GPU, low RAM)'], ['canvas2d', 'Canvas 2D (Fallback)']]), 'Uses a single GPU texture instead of baked sprite atlases'),
        row('High-quality screen-space shadows', toggle('hqShadows'), 'Soft height-aware shadows between overlapping pieces (WebGL2)'),
        row('Render scale', slider('renderScale', 0.5, 1, 0.05, pct), 'Lower improves FPS on slower GPUs'),
        row('Frame rate limit', segmented('fpsCap', [[0, 'VSync (auto)'], [30, '30'], [60, '60'], [120, '120']])),
        row('Performance overlay (F3)', toggle('showPerf'), 'Shows live FPS and per-stage frame timings (bg / WebGL / blit / video)'),
        row('Backdrop blur behind panels', toggle('glassBlur'), 'Increases GPU load on some systems'),
      ),
      section('Canvas 2D fallback options',
        row('Sprite sharpness', segmented('quality', [['high', 'High'], ['medium', 'Medium'], ['low', 'Low']]), 'Only used in Canvas 2D fallback mode'),
        row('Mipmaps when zoomed out', toggle('mipmaps'), 'Only used in Canvas 2D fallback mode'),
      ),
    );
  },
};

function lightName(v) {
  const dirs = ['top', 'top right', 'right', 'bottom right', 'bottom', 'bottom left', 'left', 'top left'];
  return dirs[Math.round(v / 45) % 8] + ` (${v}°)`;
}

// Live preview of snapped pieces, selection contour, and piece back
let prevGeo = null, prevImg = null;
function ensurePrevAssets() {
  if (prevGeo) return;
  prevGeo = generatePuzzle({ cols: 3, rows: 3, width: 300, height: 300, seed: 'preview', chaos: 2 });
  prevImg = document.createElement('canvas'); prevImg.width = prevImg.height = 300;
  const g = prevImg.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 300, 300);
  gr.addColorStop(0, '#f6b26b'); gr.addColorStop(0.5, '#e06666'); gr.addColorStop(1, '#6fa8dc');
  g.fillStyle = gr; g.fillRect(0, 0, 300, 300);
  g.fillStyle = 'rgba(255,255,255,0.45)';
  const dots = [[55, 65, 22], [140, 85, 28], [230, 75, 18], [85, 175, 32], [180, 165, 24], [250, 220, 26], [65, 245, 20], [160, 255, 18]];
  for (const [cx, cy, r] of dots) { g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill(); }
}

function drawMiniBg(g, W, H, S) {
  const bgTile = backgroundTile(S.tableTexture, S.tableColor, S.textureStrength);
  const bgPat = g.createPattern(bgTile, 'repeat');
  bgPat.setTransform(new DOMMatrix([0.35, 0, 0, 0.35, 0, 0]));
  g.fillStyle = bgPat;
  g.fillRect(0, 0, W, H);
}

function drawAssemblyPreview(cv, style) {
  if (!cv.isConnected) return;
  const S = getSettings();
  const dpr = window.devicePixelRatio || 1;
  const W = 136, H = 54;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawMiniBg(g, W, H, S);
  const pad = S.assemblyFit === 'padded' ? 10 : 14;
  const x = pad + 18, y = 9, w = W - (pad + 18) * 2, h = H - 18;
  // Subtle puzzle ghost silhouette in center
  g.fillStyle = 'rgba(255,255,255,0.06)';
  g.fillRect(x + 2, y + 2, w - 4, h - 4);
  if (style === 'none') {
    g.strokeStyle = 'rgba(255,255,255,0.18)';
    g.lineWidth = 1;
    g.setLineDash([2, 3]);
    g.strokeRect(x, y, w, h);
    g.setLineDash([]);
    return;
  }
  const op = Math.max(0.2, Math.min(1, 0.55 * (S.assemblyOpacity ?? 1)));
  g.save();
  if (style === 'dashed') {
    g.fillStyle = `rgba(255,255,255,${0.05 * op})`;
    g.fillRect(x, y, w, h);
    g.strokeStyle = `rgba(255,255,255,${0.75 * op})`;
    g.lineWidth = 1.6;
    g.setLineDash([6, 4]);
    g.strokeRect(x, y, w, h);
  } else if (style === 'solid') {
    g.fillStyle = `rgba(255,255,255,${0.06 * op})`;
    g.fillRect(x, y, w, h);
    g.strokeStyle = `rgba(255,255,255,${0.8 * op})`;
    g.lineWidth = 1.8;
    g.strokeRect(x, y, w, h);
  } else if (style === 'corners') {
    const L = 11;
    g.strokeStyle = `rgba(255,255,255,${0.88 * op})`;
    g.lineWidth = 2.2;
    g.lineCap = 'round';
    g.beginPath();
    for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) {
      g.moveTo(cx + sx * L, cy); g.lineTo(cx, cy); g.lineTo(cx, cy + sy * L);
    }
    g.stroke();
  } else if (style === 'double') {
    g.strokeStyle = `rgba(255,255,255,${0.8 * op})`;
    g.lineWidth = 1.4;
    g.strokeRect(x, y, w, h);
    g.strokeStyle = `rgba(255,255,255,${0.48 * op})`;
    g.lineWidth = 1;
    g.strokeRect(x + 4, y + 4, w - 8, h - 8);
  } else if (style === 'glow') {
    const col = S.selectColor || '#ffd27a';
    g.shadowColor = col;
    g.shadowBlur = 8;
    g.strokeStyle = col;
    g.globalAlpha = Math.min(1, op * 1.15);
    g.lineWidth = 1.8;
    g.strokeRect(x, y, w, h);
  }
  g.restore();
}

function drawRectPreview(cv, rs) {
  if (!cv.isConnected) return;
  const S = getSettings();
  const dpr = window.devicePixelRatio || 1;
  const W = 136, H = 54;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawMiniBg(g, W, H, S);
  const col = S.selectColor || '#ffd27a';
  const x = 22, y = 9, w = W - 44, h = H - 18;
  const rr = (rad) => { g.beginPath(); g.roundRect(x, y, w, h, rad); };
  g.save();
  if (rs === 'marching') {
    rr(4); g.fillStyle = col + '20'; g.fill();
    g.lineWidth = 1.6; g.strokeStyle = 'rgba(0,0,0,0.65)'; g.stroke();
    g.strokeStyle = col; g.setLineDash([5, 4]); g.stroke();
  } else if (rs === 'neon') {
    rr(6); g.fillStyle = col + '22'; g.fill();
    g.shadowColor = col; g.shadowBlur = 9; g.lineWidth = 2; g.strokeStyle = col; g.stroke();
    g.shadowBlur = 0; g.lineWidth = 0.8; g.strokeStyle = 'rgba(255,255,255,0.85)'; g.stroke();
  } else if (rs === 'corners') {
    rr(2); g.fillStyle = col + '18'; g.fill();
    g.lineWidth = 0.8; g.strokeStyle = col + '55'; g.stroke();
    const L = 11;
    g.lineWidth = 2.4; g.strokeStyle = col; g.lineCap = 'round';
    g.beginPath();
    for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) {
      g.moveTo(cx + sx * L, cy); g.lineTo(cx, cy); g.lineTo(cx, cy + sy * L);
    }
    g.stroke();
  } else if (rs === 'glass') {
    rr(7);
    const gr = g.createLinearGradient(x, y, x, y + h);
    gr.addColorStop(0, 'rgba(255,255,255,0.22)');
    gr.addColorStop(1, 'rgba(255,255,255,0.05)');
    g.fillStyle = gr; g.fill();
    g.lineWidth = 1.4; g.strokeStyle = 'rgba(255,255,255,0.65)'; g.stroke();
  } else if (rs === 'blueprint') {
    g.fillStyle = 'rgba(56,189,248,0.16)'; g.fillRect(x, y, w, h);
    g.strokeStyle = 'rgba(125,211,252,0.25)'; g.lineWidth = 0.7;
    g.beginPath();
    for (let gx = x + 12; gx < x + w; gx += 12) { g.moveTo(gx, y); g.lineTo(gx, y + h); }
    for (let gy = y + 12; gy < y + h; gy += 12) { g.moveTo(x, gy); g.lineTo(x + w, gy); }
    g.stroke();
    g.strokeStyle = '#7dd3fc'; g.lineWidth = 1.5; g.strokeRect(x, y, w, h);
  } else if (rs === 'reaggie') {
    g.fillStyle = 'rgba(255,255,255,0.22)';
    g.fillRect(x, y, w, h);
  } else {
    rr(5); g.fillStyle = col + '22'; g.fill();
    g.lineWidth = 1.8; g.strokeStyle = col; g.stroke();
  }
  g.restore();
}

function drawSeamPreview(cv, seam) {
  if (!cv.isConnected) return;
  ensurePrevAssets();
  const S = getSettings();
  const dpr = window.devicePixelRatio || 1;
  const W = 136, H = 54;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawMiniBg(g, W, H, S);
  const paths = [piecePath(prevGeo.pieces[3]), piecePath(prevGeo.pieces[4])];
  const a = ((S.lightAngle ?? 315) * Math.PI) / 180, lx = Math.sin(a), ly = -Math.cos(a);
  const lw = 1.6;
  g.save();
  g.translate(32, -27);
  g.scale(0.36, 0.36);
  if (seam === 'reaggie' || seam === 'seamless') {
    g.lineWidth = lw * (1.8 + (S.outline ?? 0.35) * 2.2);
    g.strokeStyle = seam === 'reaggie' ? 'rgba(60,60,60,0.85)' : 'rgba(30,30,30,0.85)';
    for (const p of paths) g.stroke(p);
  }
  for (const p of paths) {
    g.save(); g.clip(p); g.drawImage(prevImg, 0, 0);
    if (seam === 'groove') {
      g.lineWidth = lw * 3.4; g.strokeStyle = 'rgba(0,0,0,0.52)'; g.stroke(p);
      g.lineWidth = lw * 1.4; g.strokeStyle = 'rgba(255,255,255,0.22)'; g.stroke(p);
    } else if (seam === 'classic' || seam === 'cardboard') {
      const m = seam === 'cardboard' ? 1.5 : 1;
      g.lineWidth = lw * (seam === 'cardboard' ? 3.8 : 2.8);
      g.translate(-lx * lw, -ly * lw); g.strokeStyle = `rgba(255,255,255,${Math.min(0.85, 0.55 * m)})`; g.stroke(p);
      g.translate(lx * lw * 2, ly * lw * 2); g.strokeStyle = `rgba(0,0,0,${Math.min(0.9, 0.6 * m)})`; g.stroke(p);
    }
    g.restore();
    if (seam !== 'seamless') {
      g.lineWidth = lw * (seam === 'reaggie' ? 0.55 : 0.85);
      g.strokeStyle = seam === 'reaggie' ? 'rgba(60,60,60,0.45)' : 'rgba(0,0,0,0.75)';
      g.stroke(p);
    }
  }
  g.restore();
}

function drawBackPatternPreview(cv, pat) {
  if (!cv.isConnected) return;
  const S = getSettings();
  const dpr = window.devicePixelRatio || 1;
  const W = 136, H = 54;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bp = backFill(g, S.backColor || '#cdb48c', pat);
  bp.setTransform(new DOMMatrix([0.45, 0, 0, 0.45, 0, 0]));
  g.fillStyle = bp;
  g.fillRect(0, 0, W, H);
}

function drawDragHighlightPreview(cv, mode) {
  if (!cv.isConnected) return;
  ensurePrevAssets();
  const S = getSettings();
  const dpr = window.devicePixelRatio || 1;
  const W = 136, H = 54;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawMiniBg(g, W, H, S);
  const paths = [piecePath(prevGeo.pieces[3]), piecePath(prevGeo.pieces[4])];
  const col = S.selectColor || '#ffd27a';
  const sw = Math.max(2, (S.selectWidth || 3) * 1.4);
  g.save();
  g.translate(32, -27);
  g.scale(0.36, 0.36);
  if (mode === 'shadow') {
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.82)';
    g.shadowBlur = 14;
    g.fillStyle = '#000';
    for (const p of paths) g.fill(p);
    g.restore();
  } else if (mode === 'outer') {
    g.lineWidth = sw * 3.4;
    g.lineJoin = 'round';
    g.strokeStyle = col;
    for (const p of paths) g.stroke(p);
  }
  for (const p of paths) {
    g.save(); g.clip(p); g.drawImage(prevImg, 0, 0); g.restore();
    g.lineWidth = 1.2; g.strokeStyle = 'rgba(0,0,0,0.42)'; g.stroke(p);
  }
  if (mode === 'all') {
    g.lineWidth = sw * 1.7;
    g.lineJoin = 'round';
    g.strokeStyle = col;
    for (const p of paths) g.stroke(p);
  }
  g.restore();
}

function drawHighlightPreview(cv, mode) {
  if (!cv.isConnected) return;
  ensurePrevAssets();
  const S = getSettings();
  const dpr = window.devicePixelRatio || 1;
  const W = 136, H = 54;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawMiniBg(g, W, H, S);
  const paths = [piecePath(prevGeo.pieces[3]), piecePath(prevGeo.pieces[4])];
  const s = 0.36, ox = 32, oy = -27;
  const col = S.selectColor || '#ffd27a';
  const sw = Math.max(2, (S.selectWidth || 3) * 1.4);
  g.save();
  g.translate(ox, oy);
  g.scale(s, s);
  if (mode === 'outer') {
    // Draw outer silhouette halo FIRST behind filled pieces so internal seam is clean!
    g.lineWidth = sw * 3.4;
    g.lineJoin = 'round';
    g.strokeStyle = col;
    for (const p of paths) g.stroke(p);
  }
  for (const p of paths) {
    g.save(); g.clip(p); g.drawImage(prevImg, 0, 0); g.restore();
    g.lineWidth = 1.2; g.strokeStyle = 'rgba(0,0,0,0.45)'; g.stroke(p);
  }
  if (mode === 'all') {
    g.lineWidth = sw * 1.7;
    g.lineJoin = 'round';
    g.strokeStyle = col;
    for (const p of paths) g.stroke(p);
  }
  g.restore();
}

function drawPiecePreview(cv) {
  if (!cv.isConnected) return;
  ensurePrevAssets();
  const S = getSettings();
  const dpr = window.devicePixelRatio || 1;
  const W = 360, H = 150;
  cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bgTile = backgroundTile(S.tableTexture, S.tableColor, S.textureStrength);
  const bgPat = g.createPattern(bgTile, 'repeat');
  bgPat.setTransform(new DOMMatrix([0.5, 0, 0, 0.5, 0, 0]));
  g.fillStyle = bgPat;
  g.fillRect(0, 0, W, H);
  const a = (S.lightAngle * Math.PI) / 180, lx = Math.sin(a), ly = -Math.cos(a);
  const seam = S.seamStyle || 'classic';
  const hlMode = S.highlightStyle || 'outer';
  const draw = (pids, ox, oy, mode) => {
    const s = 0.72, lw = 1.4;
    const paths = pids.map((pid) => piecePath(prevGeo.pieces[pid]));
    g.save();
    g.translate(ox, oy);
    g.scale(s, s);
    if (S.pieceShadow > 0) {
      g.save(); g.shadowColor = `rgba(0,0,0,${0.55 * S.pieceShadow})`; g.shadowBlur = 5; g.shadowOffsetX = -lx * 2.5; g.shadowOffsetY = -ly * 2.5;
      g.fillStyle = '#000'; for (const path of paths) g.fill(path); g.restore();
    }
    if (mode === 'sel' && hlMode === 'outer') {
      g.save();
      g.lineWidth = (S.selectWidth || 3) * 2.4;
      g.lineJoin = 'round';
      g.strokeStyle = S.selectColor;
      for (const path of paths) g.stroke(path);
      g.restore();
    }
    if (seam === 'reaggie' || seam === 'seamless') {
      g.save();
      g.lineWidth = lw * (1.8 + S.outline * 2.2);
      g.strokeStyle = seam === 'reaggie' ? `rgba(60,60,60,${0.5 + 0.5 * S.outline})` : `rgba(35,35,35,${0.5 + 0.5 * S.outline})`;
      for (const path of paths) g.stroke(path);
      g.restore();
    }
    for (const path of paths) {
      g.save(); g.clip(path);
      if (mode === 'back') {
        const bp = backFill(g, S.backColor, S.backPattern);
        bp.setTransform(new DOMMatrix([0.55, 0, 0, 0.55, 0, 0]));
        g.fillStyle = bp;
        g.fillRect(0, 0, 300, 300);
      } else {
        g.drawImage(prevImg, 0, 0);
      }
      if (S.pieceBevel > 0 && seam === 'groove') {
        g.lineWidth = lw * 2.8; g.strokeStyle = `rgba(0,0,0,${0.44 * S.pieceBevel})`; g.stroke(path);
        g.lineWidth = lw * 1.1; g.strokeStyle = `rgba(255,255,255,${0.16 * S.pieceBevel})`; g.stroke(path);
      } else if (S.pieceBevel > 0 && (seam === 'classic' || seam === 'cardboard')) {
        const m = seam === 'cardboard' ? 1.4 : 1;
        g.lineWidth = lw * (seam === 'cardboard' ? 3.0 : 2.4);
        g.translate(-lx * lw, -ly * lw); g.strokeStyle = `rgba(255,255,255,${Math.min(0.8, 0.5 * S.pieceBevel * m)})`; g.stroke(path);
        g.translate(lx * lw * 2, ly * lw * 2); g.strokeStyle = `rgba(0,0,0,${Math.min(0.85, 0.55 * S.pieceBevel * m)})`; g.stroke(path);
      }
      g.restore();
      if (S.outline > 0 && seam !== 'seamless') {
        g.lineWidth = lw * (seam === 'reaggie' ? 0.45 : 0.6);
        g.strokeStyle = seam === 'reaggie' ? `rgba(60,60,60,${0.42 * S.outline})` : `rgba(0,0,0,${0.8 * S.outline})`;
        g.stroke(path);
      }
      if (mode === 'sel' && hlMode === 'all') { g.lineWidth = (S.selectWidth || 3) * 1.15; g.strokeStyle = S.selectColor; g.stroke(path); }
    }
    g.restore();
  };
  draw([3, 4], 16, -34, 'sel');
  draw([1], 168, 36, 'face');
  draw([7], 210, -108, 'back');
}
