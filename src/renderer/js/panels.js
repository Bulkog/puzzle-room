// Боковая панель со столами, окна мини-столов, окно с картинкой

import { el, MARKERS, confirmBox } from './ui.js';
import { MAIN_TABLE } from './client.js';
import { View } from './view.js';
import { getSettings } from './settings.js';
import { openTableEditor } from './dialogs.js';
import { iconSvg } from './icons.js';

let zTop = 10;

// Перетаскивание и изменение размера плавающих окон (за любой край и угол)
const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
function makeFloating(root, handle, onChange, minW = 240, minH = 160) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    const r = root.getBoundingClientRect();
    const parent = root.offsetParent.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      root.style.left = Math.max(-r.width + 80, Math.min(parent.width - 60, ev.clientX - parent.left - dx)) + 'px';
      root.style.top = Math.max(0, Math.min(parent.height - 30, ev.clientY - parent.top - dy)) + 'px';
    };
    const up = () => { handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); onChange?.(); };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
  for (const dir of EDGES) {
    const h = el('div', { class: 'rs rs-' + dir });
    root.append(h);
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation(); e.preventDefault();
      const r = root.getBoundingClientRect();
      const parent = root.offsetParent.getBoundingClientRect();
      const L0 = r.left - parent.left, T0 = r.top - parent.top;
      h.setPointerCapture(e.pointerId);
      document.body.classList.add('resizing');
      const move = (ev) => {
        const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
        let L = L0, T = T0, W = r.width, H = r.height;
        if (dir.includes('e')) W = Math.max(minW, r.width + dx);
        if (dir.includes('s')) H = Math.max(minH, r.height + dy);
        if (dir.includes('w')) { W = Math.max(minW, r.width - dx); L = L0 + r.width - W; }
        if (dir.includes('n')) { H = Math.max(minH, r.height - dy); T = Math.max(0, T0 + r.height - H); }
        Object.assign(root.style, { left: L + 'px', top: T + 'px', width: W + 'px', height: H + 'px' });
      };
      const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); onChange?.(); };
      h.addEventListener('pointermove', move);
      h.addEventListener('pointerup', up);
    });
  }
  root.addEventListener('pointerdown', () => { root.style.zIndex = ++zTop; }, true);
}

export class SidePanel {
  constructor(game) {
    this.game = game;
    this.isOpen = false;
    this.root = el('div', { class: 'side-panel' });
    this.tab = el('button', { class: 'side-tab', 'data-tip': 'Tables (Tab)', onclick: () => this.toggle(), html: iconSvg('chevron', 16) });
    this.content = el('div', { class: 'side-content' });
    this.root.append(this.content, this.tab);
    this.pending = false;
    this.render();
  }

  toggle() { this.open(!this.isOpen); }
  open(v) {
    this.isOpen = v;
    this.root.classList.toggle('open', v);
    this.tab.innerHTML = iconSvg(v ? 'chevronLeft' : 'chevron', 16);
    if (v) this.render();
  }

  scheduleRender() {
    if (this.pending) return;
    this.pending = true;
    setTimeout(() => { this.pending = false; this.render(); }, 120);
  }

  render() {
    const G = this.game, C = G.client;
    const c = this.content;
    c.innerHTML = '';
    // коробка
    const inBox = C.boxCount();
    const h = getSettings().handful;
    if (inBox) c.append(el('div', { class: 'sp-section' },
      el('div', { class: 'sp-title' }, el('span', { class: 'sp-title-ic', html: iconSvg('box', 16) }, ), 'Box'),
      el('div', { class: 'sp-box' },
        el('div', { class: 'sp-box-count' }, `Left in bag: ${inBox}`),
        el('div', { class: 'sp-row-btns' },
          el('button', { class: 'btn small', onclick: () => G.pour(h), title: 'Pour a handful into the centre of the main view (H)' }, `Handful (${Math.min(h, inBox)})`),
          el('button', { class: 'btn small primary', onclick: () => G.pour(inBox) }, 'All'))),
    ));

    // столы
    const list = el('div', { class: 'sp-tables' });
    C.tableOrder().forEach(({ t, depth }, idx) => {
      const count = C.tablePieceCount(t.id);
      const isMainView = G.mainView.table === t.id;
      const isWin = G.windows.has(t.id);
      const row = el('div', {
        class: 'sp-table' + (isMainView ? ' current' : '') + (isWin ? ' windowed' : ''),
        'data-table': t.id,
        style: { paddingLeft: 8 + depth * 16 + 'px' },
        title: 'Click - open as a window, double-click - full screen. You can drop pieces here.',
      },
      el('span', { class: 'sp-swatch', style: { background: t.color } }, MARKERS[t.marker] || ''),
      el('span', { class: 'sp-name' }, t.name),
      el('span', { class: 'sp-count' }, count),
      idx > 0 && idx <= 9 ? el('span', { class: 'sp-key', title: `${idx} - switch, Shift+${idx} - window, Alt+${idx} - send selection` }, idx) : null,
      el('span', { class: 'sp-actions' },
        el('button', { class: 'mini', 'data-tip': isWin ? 'Close window' : 'Open as a window', onclick: (e) => { e.stopPropagation(); isWin ? G.closeWindow(t.id) : G.openWindow(t.id); }, html: iconSvg('window', 15) }),
        el('button', { class: 'mini', 'data-tip': 'Full screen', onclick: (e) => { e.stopPropagation(); G.closeWindow(t.id); G.showTable(t.id); }, html: iconSvg('expand', 15) }),
        el('button', { class: 'mini', 'data-tip': 'Sub-table inside', onclick: (e) => { e.stopPropagation(); this.createChild(t.id); }, html: iconSvg('plus', 15) }),
        t.id !== MAIN_TABLE ? el('button', { class: 'mini', 'data-tip': 'Edit', onclick: (e) => { e.stopPropagation(); this.edit(t); }, html: iconSvg('edit', 15) }) : null,
        t.id !== MAIN_TABLE ? el('button', { class: 'mini danger', 'data-tip': 'Delete (pieces move to the parent table)', onclick: (e) => { e.stopPropagation(); this.remove(t); }, html: iconSvg('trash', 15) }) : null,
      ));
      let clickTimer = null;
      row.addEventListener('click', () => {
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => { if (t.id !== G.mainView.table) (isWin ? G.windows.get(t.id).focus() : G.openWindow(t.id)); }, 220);
      });
      row.addEventListener('dblclick', () => { clearTimeout(clickTimer); G.closeWindow(t.id); G.showTable(t.id); });
      list.append(row);
    });
    c.append(el('div', { class: 'sp-section grow' },
      el('div', { class: 'sp-title' },
        el('span', {}, el('span', { class: 'sp-title-ic', html: iconSvg('table', 16) }), 'Tables'),
        el('div', { class: 'row', style: { gap: '6px' } },
          el('button', { class: 'btn small', onclick: () => this.createChild(G.mainView.table), html: iconSvg('plus', 14) + '<span>Mini-table</span>' }),
          el('button', { class: 'mini mob-only', 'data-tip': 'Close', onclick: () => this.open(false), html: iconSvg('close', 16) }))),
      list,
      el('div', { class: 'sp-hint' }, 'Drag pieces onto a table\'s row to move them there. You can make sub-tables inside a mini-table - sort however you like.'),
    ));
    if (this.dropId) this.highlightDrop(this.dropId);
  }

  async createChild(parent) {
    const G = this.game, C = G.client;
    const res = await openTableEditor(G, { name: 'Mini-table ' + C.state.tables.length, parent, color: '#4a7bd0', marker: 'none' }, true);
    if (!res) return;
    const r = await C.request({ t: 'tableCreate', table: res }, 'tableCreated');
    if (r?.id && res.openWindow !== false) G.openWindow(r.id);
  }

  async edit(t) {
    const res = await openTableEditor(this.game, t, false);
    if (res) this.game.client.send({ t: 'tableUpdate', id: t.id, patch: res });
  }

  async remove(t) {
    const n = this.game.client.tablePieceCount(t.id);
    const parent = this.game.client.table(t.parent);
    if (!(await confirmBox(`Delete table "${t.name}"? ${n ? `${n} pieces and all sub-tables will move to "${parent?.name}".` : ''}`, 'Delete'))) return;
    this.game.client.send({ t: 'tableDelete', id: t.id });
  }

  tableAt(cx, cy) {
    if (!this.isOpen) return null;
    const e = document.elementFromPoint(cx, cy);
    const row = e?.closest?.('.sp-table');
    return row ? row.dataset.table : null;
  }

  highlightDrop(id) {
    this.dropId = id;
    for (const r of this.content.querySelectorAll('.sp-table')) r.classList.toggle('drop', r.dataset.table === id);
  }
}

export class TableWindow {
  constructor(game, tableId, opts = {}) {
    this.game = game;
    this.table = tableId;
    this.opts = opts;
    this.root = el('div', { class: 'twin' });
    this.title = el('div', { class: 'twin-title' });
    this.head = el('div', { class: 'twin-head' }, this.title,
      el('div', { class: 'twin-btns' },
        el('button', { class: 'mini', 'data-tip': 'Collapse', onclick: () => this.collapse(), html: iconSvg('collapse', 15) }),
        el('button', { class: 'mini', 'data-tip': 'Expand window', onclick: () => this.maximize(), html: iconSvg('maximize', 14) }),
        el('button', { class: 'mini', 'data-tip': 'Open full screen', onclick: () => { game.closeWindow(tableId); game.showTable(tableId); }, html: iconSvg('expand', 15) }),
        el('button', { class: 'mini', 'data-tip': 'Close window', onclick: () => game.closeWindow(tableId), html: iconSvg('close', 15) })));
    this.body = el('div', { class: 'twin-body' });
    this.root.append(this.head, this.body, el('div', { class: 'twin-grip' }));
    makeFloating(this.root, this.head, () => game.saveLayout());
    this.head.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) { game.closeWindow(tableId); game.showTable(tableId); } });
  }

  init() {
    const L = this.opts.layout;
    const i = this.opts.cascade ?? this.game.windows.size - 1;
    const layer = this.game.windowLayer.getBoundingClientRect();
    let w = L?.w || Math.min(520, layer.width * 0.4), h = L?.h || Math.min(380, layer.height * 0.45);
    let x = L?.x ?? Math.max(10, layer.width - w - 20 - i * 30), y = L?.y ?? 76 + i * 30;
    const T = this.opts.tile;
    if (T && !L) {
      // плиткой в правой части экрана
      const cols = T.n <= 2 ? 1 : 2, rows = Math.ceil(T.n / cols);
      const top = 76, bottom = 72;
      const areaW = layer.width * (cols === 1 ? 0.36 : 0.56), areaH = layer.height - top - bottom;
      w = areaW / cols - 10; h = Math.min(areaH / rows - 10, w * 0.8);
      x = layer.width - areaW - 12 + (T.i % cols) * (w + 10);
      y = top + Math.floor(T.i / cols) * (h + 10);
    }
    this.root.style.width = w + 'px';
    this.root.style.height = h + 'px';
    this.root.style.left = x + 'px';
    this.root.style.top = y + 'px';
    this.root.style.zIndex = ++zTop;
    this.view = this.game.addView(new View(this.game, this.body, this.table));
    if (L?.cam) this.view.cam = { ...L.cam }; else requestAnimationFrame(() => this.view.fitAll());
    if (L?.collapsed) this.collapse();
    this.updateHeader();
  }

  updateHeader() {
    const C = this.game.client;
    const t = C.table(this.table);
    if (!t) return;
    this.title.innerHTML = '';
    this.title.append(
      el('span', { class: 'sp-swatch', style: { background: t.color } }, MARKERS[t.marker] || ''),
      el('span', {}, C.tablePath(this.table).slice(1).map((x) => x.name).join(' › ') || t.name),
    );
    this.root.style.setProperty('--tcolor', t.color);
  }

  collapse() {
    this.root.classList.toggle('collapsed');
    this.game.saveLayout();
  }

  maximize() {
    if (this.saved) {
      Object.assign(this.root.style, this.saved);
      this.saved = null;
    } else {
      const s = this.root.style;
      this.saved = { left: s.left, top: s.top, width: s.width, height: s.height };
      const layer = this.game.windowLayer.getBoundingClientRect();
      Object.assign(s, { left: '8px', top: '8px', width: layer.width - 16 + 'px', height: layer.height - 16 + 'px' });
    }
    this.game.saveLayout();
  }

  focus() { this.root.style.zIndex = ++zTop; this.root.classList.add('flash'); setTimeout(() => this.root.classList.remove('flash'), 400); }

  serialize() {
    return {
      table: this.table,
      x: parseFloat(this.root.style.left), y: parseFloat(this.root.style.top),
      w: parseFloat(this.root.style.width), h: parseFloat(this.root.style.height),
      collapsed: this.root.classList.contains('collapsed'),
      cam: this.view?.cam,
    };
  }
}

export class PreviewWindow {
  constructor(game) {
    this.game = game;
    this.root = el('div', { class: 'twin preview hidden' });
    const head = el('div', { class: 'twin-head' }, el('div', { class: 'twin-title', html: iconSvg('image', 15) + '<span>Picture</span>' }),
      el('div', { class: 'twin-btns' }, el('button', { class: 'mini', onclick: () => this.toggle(), html: iconSvg('close', 15) })));
    this.img = el('img', { src: game.client.imageUrl, draggable: 'false' });
    const body = el('div', { class: 'twin-body preview-body' }, this.img);
    this.root.append(head, body, el('div', { class: 'twin-grip' }));
    makeFloating(this.root, head, () => game.saveLayout(), 160, 120);
    const C = game.client;
    const ar = C.geo.width / C.geo.height;
    this.root.style.width = (ar >= 1 ? 360 : 360 * ar) + 'px';
    this.root.style.height = (ar >= 1 ? 360 / ar + 34 : 360 + 34) + 'px';
    this.root.style.left = '20px';
    this.root.style.top = '76px';
  }
  isOpen() { return !this.root.classList.contains('hidden'); }
  toggle() {
    this.root.classList.toggle('hidden');
    this.root.style.zIndex = ++zTop;
    this.game.btnPreview?.classList.toggle('on', !this.root.classList.contains('hidden'));
  }
  serialize() {
    return { open: !this.root.classList.contains('hidden'), x: this.root.style.left, y: this.root.style.top, w: this.root.style.width, h: this.root.style.height };
  }
  restore(d) {
    Object.assign(this.root.style, { left: d.x, top: d.y, width: d.w, height: d.h });
    if (d.open) this.toggle();
  }
}
