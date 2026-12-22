// Коробка с пазлом (режим «Начать с коробки»): крышка, лоток и прозрачный пакет с кусочками

import { el, contextMenu } from './ui.js';
import { getSettings } from './settings.js';
import { CUT_STYLES, cutStyleName } from '../../shared/geometry.js';
import { sfx } from './sound.js';
import { MAIN_TABLE } from './client.js';
import { backFill, piecePath } from './sprites.js';

const PIECE_SVG = 'M30 18h10a8 8 0 1 1 14 0h10v12a8 8 0 1 0 0 14v12H54a8 8 0 1 1-14 0H30V44a8 8 0 1 0 0-14z';

export class BoxOverlay {
  constructor(game) {
    this.game = game;
    this.opened = false;
    this.root = el('div', { class: 'box-overlay hidden' });
  }

  visible() {
    const G = this.game, C = G.client;
    return !!C.state.options.boxMode && C.boxCount() === C.geo.count && G.mainView?.table === MAIN_TABLE;
  }

  update() {
    const vis = this.visible();
    const state = vis ? (this.opened ? 'open' : 'closed') : 'hidden';
    if (state === this.state) return;
    this.state = state;
    this.root.classList.toggle('hidden', !vis);
    if (vis) this.render();
  }

  render() {
    const G = this.game, C = G.client;
    const S = getSettings();
    this.root.innerHTML = '';
    const lid = el('div', { class: 'box-lid' },
      el('img', { class: 'lid-img', src: C.imageUrl, draggable: 'false' }),
      el('div', { class: 'lid-gloss' }),
      el('div', { class: 'lid-brand' },
        el('span', { class: 'lid-icon', html: `<svg viewBox="22 6 50 62" width="18" height="18"><path d="${PIECE_SVG}" fill="currentColor"/></svg>` }),
        'Puzzle Room'),
      el('div', { class: 'lid-badge' }, el('b', {}, C.geo.count), el('span', {}, 'pieces')),
      el('div', { class: 'lid-band' },
        el('div', { class: 'lid-name' }, C.state.name),
        el('div', { class: 'lid-meta' },
          `${C.geo.cols} × ${C.geo.rows}`, ' · ', cutStyleName(C.state.puzzle.chaos),
          C.state.options.rotation ? ' · with rotation' : '', C.state.options.flip ? ' · with flip' : '')));
    this.bag = el('canvas', { class: 'bag', 'data-tip': 'Click - pour the whole bag · RMB - a handful and more' });
    const tray = el('div', { class: 'box-tray' }, el('div', { class: 'tray-inner' }, this.bag));
    const scene = el('div', { class: 'box-scene' + (this.opened ? ' opened' : '') }, tray, lid);
    lid.setAttribute('data-tip', 'Click to open the box');
    lid.addEventListener('click', () => { if (!this.opened) this.open(scene); });
    this.bag.addEventListener('click', (e) => { if (this.opened && e.button === 0) G.pour(C.boxCount()); });
    this.bag.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!this.opened) return;
      const h = getSettings().handful;
      contextMenu(e.clientX, e.clientY, [
        { icon: 'box', label: 'Pour the whole bag', action: () => G.pour(C.boxCount()) },
        { icon: 'spread', label: `Pour a handful (${Math.min(h, C.boxCount())})`, key: 'H', action: () => G.pour(h) },
        C.state.options.noSpreadAll ? null : { icon: 'grid', label: 'Pour and lay out around the assembly area', action: () => { G.pour(C.boxCount()); setTimeout(() => G.spreadAllLoose(G.mainView), 1300); } },
      ].filter(Boolean));
    });
    this.hint = el('div', { class: 'box-hint' }, this.hintText());
    this.root.append(scene, this.hint);
    requestAnimationFrame(() => this.redrawBag());
  }

  hintText() {
    return this.opened
      ? 'Click the bag to pour everything · RMB on the bag or H - a handful · the rest is always in the left panel (Tab)'
      : 'Click the box to open it';
  }

  open(scene) {
    this.opened = true;
    this.state = 'open';
    sfx.open();
    scene.classList.add('opened');
    this.hint.textContent = this.hintText();
    this.game.saveLayout();
    setTimeout(() => this.redrawBag(), 650);
  }

  // пакет перерисовываем, когда меняется зум: кусочки в нём такого же размера, как на столе
  tick() {
    if (this.state !== 'open' || !this.bag) return;
    const z = this.game.mainView.cam.zoom;
    if (!this.bagZoom || Math.abs(z / this.bagZoom - 1) > 0.03) this.redrawBag();
  }

  // точка на столе, откуда «летят» кусочки при высыпании
  pourOrigin() {
    const v = this.game.mainView;
    if (!this.bag || this.root.classList.contains('hidden')) return null;
    const r = this.bag.getBoundingClientRect();
    if (!r.width) return null;
    v.updateBounds();
    return v.toWorld(r.left + r.width / 2, r.top + r.height / 2);
  }

  // Прозрачный пакет: внутри настоящие кусочки этого пазла
  redrawBag() {
    const cv = this.bag;
    const G = this.game, C = G.client, art = G.art;
    if (!cv || !art || !cv.isConnected) return;
    const S = getSettings();
    const r = cv.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(10, r.width), H = Math.max(10, r.height);
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    const bagPath = new Path2D();
    const top = 22;
    bagPath.moveTo(10, top);
    bagPath.lineTo(W - 10, top);
    bagPath.bezierCurveTo(W - 2, H * 0.4, W - 4, H * 0.8, W - 16, H - 6);
    bagPath.quadraticCurveTo(W / 2, H + 4, 16, H - 6);
    bagPath.bezierCurveTo(4, H * 0.8, 2, H * 0.4, 10, top);
    bagPath.closePath();

    // кусочки внутри - плотнее книзу
    g.save();
    g.clip(bagPath);
    g.fillStyle = 'rgba(255,255,255,0.05)';
    g.fillRect(0, 0, W, H);
    // кусочки в пакете ровно такого размера, какими они будут на столе при текущем зуме
    const size = Math.max(C.geo.pw, C.geo.ph);
    const zoom = G.mainView.cam.zoom;
    this.bagZoom = zoom;
    const k = Math.max(zoom, 7 / size);
    const pieceArea = (size * k) * (size * k);
    const n = Math.min(C.geo.count, 1400, Math.ceil(((W - 16) * (H - top)) / pieceArea * 0.9));
    const useAtlases = !!(art.levels && art.sprites);
    const ratio = (art.scale || 1) / k;
    const L = useAtlases ? Math.max(0, Math.min(art.levels.length - 1, Math.floor(Math.log2(Math.max(1, ratio))))) : 0;
    const lvl = useAtlases ? art.levels[L] : null, ls = 1 / (1 << L);
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const back = backFill(g, S.backColor, S.backPattern);
    const ids = Array.from({ length: C.geo.count }, (_, i) => i);
    for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
    const pathCache = new Map();
    const getPath = (pid) => {
      if (art.paths?.[pid]) return art.paths[pid];
      let pt = pathCache.get(pid);
      if (!pt) { pt = piecePath(C.geo.pieces[pid]); pathCache.set(pid, pt); }
      return pt;
    };
    for (let i = 0; i < n * 1.8; i++) {
      const pid = ids[i % ids.length];
      const x = 8 + rnd() * (W - 16);
      const y = top + 6 + Math.pow(rnd(), 0.5) * (H - top - 6);
      g.save();
      g.translate(x, y);
      g.rotate(C.state.options.rotation ? rnd() * Math.PI * 2 : (rnd() - 0.5) * 0.5);
      g.scale(k, k);
      const p = C.geo.pieces[pid];
      g.translate(-p.center.x, -p.center.y);
      const down = C.state.options.flip && rnd() < 0.45;
      if (useAtlases) {
        const sp = art.sprites[pid];
        if (down && art.backLevels) {
          g.drawImage(art.backLevels[L][sp.atlas], sp.sx * ls, sp.sy * ls, sp.sw * ls, sp.sh * ls, sp.ox, sp.oy, sp.w, sp.h);
        } else if (down) {
          const pt = getPath(pid);
          g.fillStyle = back;
          g.fill(pt);
          g.strokeStyle = 'rgba(60,45,25,0.5)'; g.lineWidth = art.lw; g.stroke(pt);
        } else {
          g.drawImage(lvl[sp.atlas], sp.sx * ls, sp.sy * ls, sp.sw * ls, sp.sh * ls, sp.ox, sp.oy, sp.w, sp.h);
        }
      } else {
        const pt = getPath(pid);
        g.save();
        g.clip(pt);
        if (down && C.backImage) {
          const IW = C.geo.width;
          g.save(); g.translate(IW, 0); g.scale(-1, 1);
          g.drawImage(C.backImage, 0, 0, IW, C.geo.height);
          g.restore();
        } else if (down) {
          g.fillStyle = back;
          g.fillRect(p.bbox.x0 - 2, p.bbox.y0 - 2, p.bbox.x1 - p.bbox.x0 + 4, p.bbox.y1 - p.bbox.y0 + 4);
        } else {
          const x0 = Math.max(0, Math.floor(p.bbox.x0) - 1), y0 = Math.max(0, Math.floor(p.bbox.y0) - 1);
          const x1 = Math.min(C.geo.width, Math.ceil(p.bbox.x1) + 1), y1 = Math.min(C.geo.height, Math.ceil(p.bbox.y1) + 1);
          g.drawImage(C.image, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
        }
        g.restore();
        g.strokeStyle = down && !C.backImage ? 'rgba(60,45,25,0.5)' : 'rgba(0,0,0,0.35)';
        g.lineWidth = art.lw || 1.2;
        g.stroke(pt);
      }
      g.restore();
    }
    // пластик: лёгкая дымка и блики
    const haze = g.createLinearGradient(0, 0, W, H);
    haze.addColorStop(0, 'rgba(255,255,255,0.22)');
    haze.addColorStop(0.45, 'rgba(255,255,255,0.04)');
    haze.addColorStop(1, 'rgba(255,255,255,0.14)');
    g.fillStyle = haze;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.lineCap = 'round';
    for (let i = 0; i < 7; i++) {
      g.lineWidth = 1 + rnd() * 3;
      g.globalAlpha = 0.25 + rnd() * 0.4;
      const x0 = rnd() * W, y0 = top + rnd() * H * 0.3;
      g.beginPath();
      g.moveTo(x0, y0);
      g.bezierCurveTo(x0 + (rnd() - 0.5) * 60, y0 + H * 0.3, x0 + (rnd() - 0.5) * 60, y0 + H * 0.5, x0 + (rnd() - 0.5) * 40, y0 + H * (0.4 + rnd() * 0.4));
      g.stroke();
    }
    g.globalAlpha = 1;
    const shine = g.createLinearGradient(0, 0, W * 0.4, 0);
    shine.addColorStop(0, 'rgba(255,255,255,0)');
    shine.addColorStop(0.5, 'rgba(255,255,255,0.28)');
    shine.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = shine;
    g.fillRect(W * 0.12, 0, W * 0.16, H);
    g.restore();
    // контур пакета
    g.lineWidth = 1.5;
    g.strokeStyle = 'rgba(255,255,255,0.55)';
    g.stroke(bagPath);
    // запаянный верх с зубчиками
    g.fillStyle = 'rgba(235,240,245,0.55)';
    g.beginPath();
    g.moveTo(6, 6); g.lineTo(W - 6, 6); g.lineTo(W - 8, top + 2); g.lineTo(8, top + 2); g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.7)';
    g.lineWidth = 1;
    g.beginPath();
    for (let x = 8; x < W - 8; x += 6) { g.moveTo(x, 9); g.lineTo(x + 3, top - 1); }
    g.stroke();
    g.fillStyle = 'rgba(0,0,0,0.25)';
    g.beginPath(); g.arc(W / 2, 14, 4, 0, Math.PI * 2); g.fill();
  }
}
