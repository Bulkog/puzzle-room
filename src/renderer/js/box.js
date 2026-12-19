// Коробка с пазлом (режим «Начать с коробки»): крышка, лоток и прозрачный пакет с кусочками

import { el } from './ui.js';
import { getSettings } from './settings.js';
import { CUT_STYLES } from '../../shared/geometry.js';
import { sfx } from './sound.js';
import { MAIN_TABLE } from './client.js';
import { backFill } from './sprites.js';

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
      el('div', { class: 'lid-badge' }, el('b', {}, C.geo.count), el('span', {}, 'кусочков')),
      el('div', { class: 'lid-band' },
        el('div', { class: 'lid-name' }, C.state.name),
        el('div', { class: 'lid-meta' },
          `${C.geo.cols} × ${C.geo.rows}`, ' · ', CUT_STYLES[C.state.puzzle.chaos]?.name || '',
          C.state.options.rotation ? ' · с поворотом' : '', C.state.options.flip ? ' · с переворотом' : '')));
    this.bag = el('canvas', { class: 'bag' });
    const tray = el('div', { class: 'box-tray' }, el('div', { class: 'tray-inner' }, this.bag));
    const scene = el('div', { class: 'box-scene' + (this.opened ? ' opened' : '') }, tray, lid);
    const actions = el('div', { class: 'box-actions' });
    if (!this.opened) {
      actions.append(el('button', { class: 'btn primary big', onclick: () => this.open(scene, actions) }, '📦 Открыть коробку'));
    } else this.fillActions(actions);
    this.root.append(scene, actions,
      el('div', { class: 'box-hint' }, this.opened ? 'Пакет можно высыпать целиком или горстями — остаток всегда в панели слева (Tab)' : 'Внутри — пакет с перемешанными кусочками'));
    requestAnimationFrame(() => this.redrawBag());
  }

  open(scene, actions) {
    this.opened = true;
    this.state = 'open';
    sfx.open();
    scene.classList.add('opened');
    actions.innerHTML = '';
    this.fillActions(actions);
    this.root.querySelector('.box-hint').textContent = 'Пакет можно высыпать целиком или горстями — остаток всегда в панели слева (Tab)';
    this.game.saveLayout();
  }

  fillActions(actions) {
    const G = this.game, C = G.client;
    const h = getSettings().handful;
    actions.append(...[
      el('button', { class: 'btn primary big', onclick: () => G.pour(C.boxCount()) }, 'Высыпать пакет на стол'),
      el('button', { class: 'btn big', onclick: () => G.pour(h) }, `Горсть (${Math.min(h, C.boxCount())})`),
      C.state.options.noSpreadAll ? null : el('button', {
        class: 'btn big', title: 'Высыпать и сразу аккуратно разложить вокруг зоны сборки',
        onclick: () => { G.pour(C.boxCount()); setTimeout(() => G.spreadAllLoose(G.mainView), 1300); },
      }, 'Высыпать и разложить'),
    ].filter(Boolean));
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

    // кусочки внутри — плотнее книзу
    g.save();
    g.clip(bagPath);
    g.fillStyle = 'rgba(255,255,255,0.05)';
    g.fillRect(0, 0, W, H);
    const lvl = art.levels[Math.min(2, art.levels.length - 1)], ls = 1 / (1 << Math.min(2, art.levels.length - 1));
    const n = Math.min(160, C.geo.count);
    const size = Math.min(C.geo.pw, C.geo.ph);
    const target = Math.max(22, Math.min(40, Math.sqrt((W * H * 1.9) / n)));
    const k = target / size;
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const back = backFill(g, S.backColor, S.backPattern);
    for (let i = 0; i < n * 1.6; i++) {
      const pid = Math.floor(rnd() * C.geo.count);
      const sp = art.sprites[pid];
      const x = 8 + rnd() * (W - 16);
      const y = top + 6 + Math.pow(rnd(), 0.55) * (H - top - 6);
      g.save();
      g.translate(x, y);
      g.rotate(rnd() * Math.PI * 2);
      g.scale(k, k);
      const p = C.geo.pieces[pid];
      g.translate(-p.center.x, -p.center.y);
      if (C.state.options.flip && rnd() < 0.45) {
        g.fillStyle = back;
        g.fill(art.paths[pid]);
        g.strokeStyle = 'rgba(60,45,25,0.5)'; g.lineWidth = art.lw; g.stroke(art.paths[pid]);
      } else {
        g.drawImage(lvl[sp.atlas], sp.sx * ls, sp.sy * ls, sp.sw * ls, sp.sh * ls, sp.ox, sp.oy, sp.w, sp.h);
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
