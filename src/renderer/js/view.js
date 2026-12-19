// Вид на один стол: камера, отрисовка, попадание курсором

import { ROT, invRotPoint, rectToWorld } from '../../shared/geometry.js';
import { backgroundTile } from './backgrounds.js';
import { getSettings } from './settings.js';
import { mix } from './theme.js';

const sortedPiecesCache = new WeakMap();
function sortedPieces(g) {
  let s = sortedPiecesCache.get(g);
  if (!s || s.len !== g.pieces.length) {
    s = { len: g.pieces.length, list: [...g.pieces].sort((a, b) => a - b) };
    sortedPiecesCache.set(g, s);
  }
  return s.list;
}

let hitCtx = null;
function hctx() {
  if (!hitCtx) hitCtx = document.createElement('canvas').getContext('2d');
  return hitCtx;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export class View {
  constructor(game, host, tableId, opts = {}) {
    this.game = game;
    this.host = host;
    this.table = tableId;
    this.isMain = !!opts.main;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'view-canvas';
    this.canvas.tabIndex = 0;
    host.append(this.canvas);
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.cam = { x: 0, y: 0, zoom: 0.5 };
    this.w = 1; this.h = 1; this.dpr = 1;
    this.rect = null;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  destroy() { this.ro.disconnect(); this.canvas.remove(); }

  resize() {
    const r = this.host.getBoundingClientRect();
    this.dpr = (window.devicePixelRatio || 1) * (getSettings().renderScale || 1);
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.canvas.style.width = this.w + 'px';
    this.canvas.style.height = this.h + 'px';
    this.bounds = this.canvas.getBoundingClientRect();
    if (this.pendingFit && this.w > 20 && this.h > 20) { const f = this.pendingFit; this.pendingFit = null; this.fit(f.box, f.margin); }
    this.game.dirty();
    this.onResized?.();
  }

  updateBounds() { this.bounds = this.canvas.getBoundingClientRect(); }
  setTable(id) { this.table = id; this.game.dirty(); }

  toWorld(clientX, clientY) {
    const b = this.bounds;
    return { x: (clientX - b.left - this.w / 2) / this.cam.zoom + this.cam.x, y: (clientY - b.top - this.h / 2) / this.cam.zoom + this.cam.y };
  }
  toScreen(wx, wy) {
    return { x: (wx - this.cam.x) * this.cam.zoom + this.w / 2, y: (wy - this.cam.y) * this.cam.zoom + this.h / 2 };
  }
  contains(clientX, clientY) {
    const b = this.bounds;
    return clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom;
  }

  zoomLimits() {
    const C = this.game.client, B = C.board;
    const size = Math.max(C.geo.pw, C.geo.ph);
    const fitZ = Math.min(this.w / (B.x1 - B.x0), this.h / (B.y1 - B.y0));
    return { min: fitZ * 0.45, max: (getSettings().maxZoom * 220) / size };
  }

  clampCam() {
    if (this.free) return;
    const B = this.game.client.board;
    const lim = this.zoomLimits();
    this.cam.zoom = Math.max(lim.min, Math.min(lim.max, this.cam.zoom));
    const mx = this.w / 2 / this.cam.zoom * 0.6, my = this.h / 2 / this.cam.zoom * 0.6;
    this.cam.x = Math.max(B.x0 - mx, Math.min(B.x1 + mx, this.cam.x));
    this.cam.y = Math.max(B.y0 - my, Math.min(B.y1 + my, this.cam.y));
  }

  zoomAt(clientX, clientY, factor) {
    const before = this.toWorld(clientX, clientY);
    this.cam.zoom *= factor;
    this.clampCam();
    const after = this.toWorld(clientX, clientY);
    this.cam.x += before.x - after.x;
    this.cam.y += before.y - after.y;
    this.clampCam();
    this.game.dirty();
  }

  fit(box, margin = 0.06) {
    const B = this.game.client.board;
    if (!box) box = B;
    if (this.w <= 20 || this.h <= 20) { this.pendingFit = { box, margin }; return; }
    const bw = Math.max(50, box.x1 - box.x0), bh = Math.max(50, box.y1 - box.y0);
    // на главном виде сверху и снизу плавающие панели — не прячем стол под ними
    const top = this.isMain ? 68 : 0, bottom = this.isMain ? 62 : 0;
    const aw = this.w * (1 - margin * 2), ah = Math.max(50, (this.h - top - bottom) * (1 - margin * 2));
    this.cam.zoom = Math.min(aw / bw, ah / bh);
    this.cam.x = (box.x0 + box.x1) / 2;
    this.cam.y = (box.y0 + box.y1) / 2 - ((top - bottom) / 2) / this.cam.zoom;
    this.clampCam();
    this.game.dirty();
  }
  fitBoard() { this.fit(this.game.client.board, 0.02); }
  fitAll() {
    const C = this.game.client;
    let b = C.tableBounds(this.table);
    if (!b && this.table === 'main') { // стол пуст (всё в коробке) — показываем зону сборки с запасом
      const A = C.assembly, m = (A.x1 - A.x0) * 0.35;
      b = { x0: A.x0 - m, y0: A.y0 - m, x1: A.x1 + m, y1: A.y1 + m };
    }
    this.fit(b || C.board);
  }

  // 9 частей стола: 0..8 слева-направо, сверху-вниз
  jumpSection(i) {
    const B = this.game.client.board;
    const w = (B.x1 - B.x0) / 3, h = (B.y1 - B.y0) / 3;
    const cx = i % 3, cy = Math.floor(i / 3);
    this.fit({ x0: B.x0 + cx * w, y0: B.y0 + cy * h, x1: B.x0 + (cx + 1) * w, y1: B.y0 + (cy + 1) * h }, 0.02);
  }

  // ---------- попадание ----------
  hitTest(wx, wy) {
    const G = this.game, C = G.client;
    const list = G.sortedGroups(this.table);
    const ctx = hctx();
    for (let i = list.length - 1; i >= 0; i--) {
      const g = list[i];
      if (G.isDraggingLocal(g.id)) continue;
      const pose = G.poseOf(g);
      if (pose.table !== this.table) continue;
      const b = C.groupWorldBox(g, pose);
      if (wx < b.x0 || wx > b.x1 || wy < b.y0 || wy > b.y1) continue;
      const [qx, qy] = invRotPoint(pose.rot, wx - pose.x, wy - pose.y);
      for (const pid of g.pieces) {
        const pb = C.geo.pieces[pid].bbox;
        if (qx < pb.x0 || qx > pb.x1 || qy < pb.y0 || qy > pb.y1) continue;
        if (ctx.isPointInPath(G.art.paths[pid], qx, qy)) return { g, pid };
      }
    }
    return null;
  }

  groupsInRect(r) {
    const G = this.game, C = G.client;
    const x0 = Math.min(r.x0, r.x1), x1 = Math.max(r.x0, r.x1), y0 = Math.min(r.y0, r.y1), y1 = Math.max(r.y0, r.y1);
    const out = [];
    for (const g of G.sortedGroups(this.table)) {
      if (g.locked) continue;
      const pose = G.poseOf(g);
      for (const pid of g.pieces) {
        const c = C.geo.pieces[pid].center;
        const w = rectToWorld(pose, { x0: c.x, y0: c.y, x1: c.x, y1: c.y });
        if (w.x0 >= x0 && w.x0 <= x1 && w.y0 >= y0 && w.y0 <= y1) { out.push(g); break; }
      }
    }
    return out;
  }

  // ---------- отрисовка ----------
  // Нижний слой (стол + лежащие кусочки) кэшируется и перерисовывается, только когда
  // меняется сцена или камера. Каждый кадр поверх рисуется лишь то, что движется.
  render(now) {
    const G = this.game, C = G.client, art = G.art;
    this.clampCam();
    const S = getSettings();
    const ctx = this.ctx, dpr = this.dpr, z = this.cam.zoom;
    const offx = this.w / 2 - this.cam.x * z, offy = this.h / 2 - this.cam.y * z;
    const k = dpr * z;
    const size = Math.max(C.geo.pw, C.geo.ph);

    // что рисуется отдельно (не в кэше): моё перетаскивание, анимации, чужие перетаскивания
    const remotePose = new Map();
    for (const [by, d] of C.remoteDrags) {
      if (now - d.t > 4000) { C.remoteDrags.delete(by); G.sceneVersion++; continue; }
      if (d.table !== this.table) continue;
      for (const [gid, x, y, rot] of d.poses) remotePose.set(gid, { x, y, rot, table: d.table, by });
    }
    const live = new Set();
    if (G.drag) for (const id of G.drag.ids) live.add(id);
    for (const id of G.anims.keys()) live.add(id);
    for (const id of G.flipAnims.keys()) live.add(id);
    if (G.spreadSim) for (const a of G.spreadSim.items) live.add(a.g.id);
    for (const id of remotePose.keys()) live.add(id);
    const sig = live.size > 300 ? 'n' + live.size + ':' + now : [...live].join(',');

    const key = `${this.cam.x}|${this.cam.y}|${z}|${this.canvas.width}|${this.canvas.height}|${this.table}|${G.sceneVersion}|${art.scale}|${sig}`;
    if (key !== this.layerKey) {
      this.layerKey = key;
      this.renderLayer(live, now);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.layer, 0, 0);

    const setT = (pose) => {
      const m = ROT[pose.rot];
      ctx.setTransform(k * m[0], k * m[1], k * m[2], k * m[3], dpr * (z * pose.x + offx), dpr * (z * pose.y + offy));
    };
    const outline = (g, pose, color, width, alpha = 1) => {
      setT(pose);
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width / z;
      ctx.strokeStyle = color;
      for (const pid of g.pieces) ctx.stroke(art.paths[pid]);
      ctx.globalAlpha = 1;
    };
    const vis = this.visibleRect();
    const list = G.sortedGroups(this.table);

    // движущиеся кусочки поверх кэша
    for (const g of list) {
      if (!live.has(g.id) || G.isDraggingLocal(g.id)) continue;
      const pose = remotePose.get(g.id) || G.poseOf(g, now);
      if (pose.table !== this.table) continue;
      this.drawGroup(ctx, g, pose, vis, k, offx, offy);
      const rp = remotePose.get(g.id);
      if (rp) outline(g, pose, C.playerColor(rp.by), 3);
    }

    // выделение, подсветка, чужие захваты
    const sel = G.selection;
    const pulse = S.selectPulse ? 0.55 + 0.45 * Math.sin((now / 240) * (S.pulseSpeed || 1)) : 1;
    const hover = S.hoverHighlight && G.hover && G.hover.view === this ? G.hover.g : null;
    for (const g of list) {
      const isSel = sel.has(g.id), held = g.heldBy && g.heldBy !== C.you;
      if (!isSel && !held && g !== hover) continue;
      if (G.isDraggingLocal(g.id)) continue;
      const pose = remotePose.get(g.id) || G.poseOf(g, now);
      if (isSel) outline(g, pose, S.selectColor, S.selectWidth || 3, pulse);
      else if (held && !remotePose.has(g.id)) outline(g, pose, C.playerColor(g.heldBy), 3);
      else if (g === hover && !g.locked) outline(g, pose, 'rgba(255,255,255,0.55)', 2);
    }

    // моё перетаскивание — в том виде, над которым курсор
    const D = G.drag;
    if (D && D.overView === this) {
      for (const it of D.items) {
        const g = C.group(it.gid);
        if (!g) continue;
        let pose = G.dragPose(it, this);
        const lift = S.dragLift || 1;
        if (lift !== 1) {
          // кусочек в руке чуть крупнее — будто приподнят над столом
          const pw = this.toWorld(D.cx, D.cy);
          pose = { ...pose, x: pw.x + (pose.x - pw.x) * lift, y: pw.y + (pose.y - pw.y) * lift };
          const kk = k * lift;
          const m = ROT[pose.rot];
          const ox = offx, oy = offy;
          this.drawGroup(ctx, g, pose, vis, kk, ox, oy, lift);
        } else this.drawGroup(ctx, g, pose, vis, k, offx, offy);
        if (lift === 1) outline(g, pose, D.items.length > 1 || sel.has(g.id) ? S.selectColor : 'rgba(255,255,255,0.75)', 2.5);
      }
    }

    // вспышки соединений
    if (G.flashes.length) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      G.flashes = G.flashes.filter((f) => now - f.t0 < 600);
      for (const f of G.flashes) {
        if (f.table !== this.table) continue;
        const t = (now - f.t0) / 600, s = this.toScreen(f.x, f.y);
        ctx.strokeStyle = `rgba(255,255,255,${0.6 * (1 - t)})`;
        ctx.lineWidth = 3 * (1 - t) + 0.5;
        ctx.beginPath(); ctx.arc(s.x, s.y, 10 + t * size * z * 0.9, 0, Math.PI * 2); ctx.stroke();
      }
    }
    // «+12» над местом соединения, поднимается и тает
    if (G.floats.length) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      G.floats = G.floats.filter((f) => now - f.t0 < 1300);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const f of G.floats) {
        if (f.table !== this.table) continue;
        const t = (now - f.t0) / 1300, s = this.toScreen(f.x, f.y);
        const y = s.y - 18 - t * 46, a = t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85;
        const big = 1 + Math.min(10, f.combo || 0) * 0.06;
        ctx.globalAlpha = Math.max(0, a);
        ctx.font = `800 ${Math.round(20 * big)}px system-ui, 'Segoe UI', sans-serif`;
        ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.55)';
        ctx.strokeText(f.text, s.x, y);
        ctx.fillStyle = f.combo >= 3 ? '#ffd36b' : '#ffffff';
        ctx.fillText(f.text, s.x, y);
        if (f.combo >= 2) {
          ctx.font = `700 12px system-ui, 'Segoe UI', sans-serif`;
          ctx.strokeText('×' + (1 + 0.1 * f.combo).toFixed(1), s.x, y + 17);
          ctx.fillText('×' + (1 + 0.1 * f.combo).toFixed(1), s.x, y + 17);
        }
      }
      ctx.globalAlpha = 1; ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
    }
    if (G.celebrate && this.isMain) this.drawCelebrate(ctx, now, k, offx, offy);

    // рамка выделения
    if (this.rect) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const a = this.toScreen(this.rect.x0, this.rect.y0), b = this.toScreen(this.rect.x1, this.rect.y1);
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      ctx.fillStyle = S.selectColor + '1f';
      ctx.strokeStyle = S.selectColor;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      roundRect(ctx, x, y, w, h, 6);
      ctx.fill(); ctx.stroke();
      ctx.setLineDash([]);
    }

    // курсоры других игроков
    if (S.showCursors && C.cursors.size) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const [, c] of C.cursors) {
        if (c.table !== this.table || now - c.ts > 10000) continue;
        const s = this.toScreen(c.x, c.y);
        ctx.fillStyle = c.color; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + 4, s.y + 15); ctx.lineTo(s.x + 7.5, s.y + 9.5); ctx.lineTo(s.x + 14, s.y + 9);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        if (S.showNames) {
          ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
          const tw = ctx.measureText(c.name).width;
          ctx.fillStyle = c.color;
          roundRect(ctx, s.x + 12, s.y + 14, tw + 12, 19, 9); ctx.fill();
          ctx.fillStyle = '#111';
          ctx.fillText(c.name, s.x + 18, s.y + 17);
        }
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // блик по собранной картине
  drawCelebrate(ctx, now, k, offx, offy) {
    const G = this.game, C = G.client, c = G.celebrate;
    const g = C.group(c.gid);
    const t = (now - c.t0) / 2200;
    if (!g || t > 1) { G.celebrate = null; G.sceneChanged(); return; }
    const m = ROT[g.rot], dpr = this.dpr, z = this.cam.zoom;
    ctx.setTransform(k * m[0], k * m[1], k * m[2], k * m[3], dpr * (z * g.x + offx), dpr * (z * g.y + offy));
    const W = C.geo.width, H = C.geo.height;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
    const x = -W * 0.6 + t * W * 2.2;
    const gr = ctx.createLinearGradient(x, 0, x + W * 0.35, H * 0.35);
    gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.5, `rgba(255,255,255,${0.45 * Math.sin(Math.PI * Math.min(1, t * 1.4))})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
    // «пресс»: короткая светлая волна по краю картины
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = Math.max(2 / z, Math.min(C.geo.pw, C.geo.ph) * 0.12 * (1 - t));
    ctx.strokeStyle = `rgba(255,240,200,${0.6 * (1 - t)})`;
    ctx.strokeRect(0, 0, W, H);
    ctx.restore();
  }

  visibleRect() {
    const z = this.cam.zoom;
    const offx = this.w / 2 - this.cam.x * z, offy = this.h / 2 - this.cam.y * z;
    return { x0: -offx / z, y0: -offy / z, x1: (this.w - offx) / z, y1: (this.h - offy) / z };
  }

  // уровень уменьшенной копии атласа под текущий зум
  mipLevel(levels) {
    if (!levels || levels.length < 2) return 0;
    const ratio = this.game.art.scale / (this.cam.zoom * this.dpr);
    return Math.max(0, Math.min(levels.length - 1, Math.floor(Math.log2(Math.max(1, ratio)))));
  }

  drawGroup(ctx, g, pose, vis, k, offx, offy, lift = 1) {
    const G = this.game, C = G.client, art = G.art;
    const S = getSettings();
    const b = C.groupWorldBox(g, pose);
    if (lift === 1 && (b.x1 < vis.x0 || b.x0 > vis.x1 || b.y1 < vis.y0 || b.y0 > vis.y1)) return false;
    let m = ROT[pose.rot];
    const dpr = this.dpr, z = this.cam.zoom;
    if (pose.ang !== undefined) { const c = Math.cos(pose.ang), s = Math.sin(pose.ang); m = [c, s, -s, c]; } // плавный поворот
    const kk = k * (pose.lift || 1);
    let a = kk * m[0], b2 = kk * m[1], c2 = kk * m[2], d = kk * m[3];
    let e = dpr * (z * pose.x + offx), f = dpr * (z * pose.y + offy);
    if (pose.lift && pose.lift !== 1) {
      // приподнять при перевороте — масштаб вокруг центра группы
      const cc = C.groupCenter(g, pose), cx = dpr * (z * cc.x + offx), cy = dpr * (z * cc.y + offy);
      e = cx + (e - cx) * pose.lift; f = cy + (f - cy) * pose.lift;
    }
    if (pose.flipS !== undefined) {
      // переворот: сжимаем по горизонтали экрана вокруг центра кусочка
      const sx = dpr * (z * pose.fcx + offx);
      a *= pose.flipS; c2 *= pose.flipS; e = sx + (e - sx) * pose.flipS;
    }
    ctx.setTransform(a, b2, c2, d, e, f);
    const flipped = pose.face !== undefined ? pose.face : g.flipped;
    const useBack = flipped && art.backLevels;
    const levels = useBack ? art.backLevels : art.levels;
    const L = this.mipLevel(levels);
    const atl = levels[L], ls = 1 / (1 << L);
    const pcs = sortedPieces(g);
    if (flipped && !art.backLevels) {
      // запасной вариант (рубашки ещё не готовы)
      ctx.fillStyle = '#cdb48c';
      for (const pid of pcs) ctx.fill(art.paths[pid]);
      return true;
    }
    const dim = G.edgesOnly && g.pieces.length === 1 && !flipped;
    const lockA = g.locked && S.lockedDim > 0 ? 1 - S.lockedDim : 1;
    ctx.globalAlpha = lockA;
    for (const pid of pcs) {
      const sp = art.sprites[pid];
      if (dim && !C.geo.pieces[pid].border) ctx.globalAlpha = S.edgeDim ?? 0.16;
      ctx.drawImage(atl[sp.atlas], sp.sx * ls, sp.sy * ls, sp.sw * ls, sp.sh * ls, sp.ox, sp.oy, sp.w, sp.h);
      if (dim) ctx.globalAlpha = lockA;
    }
    ctx.globalAlpha = 1;
    return true;
  }

  renderLayer(live, now) {
    const G = this.game, C = G.client;
    if (!this.layer || this.layer.width !== this.canvas.width || this.layer.height !== this.canvas.height) {
      this.layer = document.createElement('canvas');
      this.layer.width = this.canvas.width; this.layer.height = this.canvas.height;
      this.lctx = this.layer.getContext('2d', { alpha: false });
    }
    const ctx = this.lctx, dpr = this.dpr, z = this.cam.zoom;
    const offx = this.w / 2 - this.cam.x * z, offy = this.h / 2 - this.cam.y * z;
    const k = dpr * z;
    const S = getSettings();
    const B = C.board;
    const size = Math.max(C.geo.pw, C.geo.ph);
    const tbl = C.table(this.table);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = S.outsideColor;
    ctx.fillRect(0, 0, this.layer.width, this.layer.height);

    // стол и мягкая тень (без shadowBlur — он очень медленный)
    ctx.setTransform(k, 0, 0, k, offx * dpr, offy * dpr);
    const br = size * (S.boardRadius ?? 0.6);
    if (S.boardShadow) {
      const step = Math.max(2 / z, size * 0.06);
      for (let i = 6; i >= 1; i--) {
        roundRect(ctx, B.x0 - i * step * 0.6, B.y0 - i * step * 0.4, B.x1 - B.x0 + i * step * 1.2, B.y1 - B.y0 + i * step * 1.4, br + i * step);
        ctx.fillStyle = `rgba(0,0,0,${0.06})`;
        ctx.fill();
      }
    }
    const tableColor = tbl && this.table !== 'main' ? mix(S.tableColor, tbl.color, 0.22) : S.tableColor;
    if (this.patKey !== tableColor + S.tableTexture + S.textureStrength) {
      this.patKey = tableColor + S.tableTexture + S.textureStrength;
      this.pat = ctx.createPattern(backgroundTile(S.tableTexture, tableColor, S.textureStrength), 'repeat');
    }
    const tw = (size * 2.6 * S.textureScale) / 256;
    this.pat.setTransform(new DOMMatrix([tw, 0, 0, tw, 0, 0]));
    roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br);
    ctx.fillStyle = this.pat;
    ctx.fill();
    ctx.lineWidth = Math.max(1 / z, size * 0.04);
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.stroke();

    if (S.tableGrid) {
      ctx.save();
      roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br); ctx.clip();
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.lineWidth = Math.max(1 / z, size * 0.015);
      ctx.beginPath();
      for (let x = Math.ceil(B.x0 / size) * size; x < B.x1; x += size) { ctx.moveTo(x, B.y0); ctx.lineTo(x, B.y1); }
      for (let y = Math.ceil(B.y0 / size) * size; y < B.y1; y += size) { ctx.moveTo(B.x0, y); ctx.lineTo(B.x1, y); }
      ctx.stroke();
      ctx.restore();
    }
    if (S.vignette > 0) {
      const cx = (B.x0 + B.x1) / 2, cy = (B.y0 + B.y1) / 2, rr = Math.hypot(B.x1 - B.x0, B.y1 - B.y0) / 2;
      const vg = ctx.createRadialGradient(cx, cy, rr * 0.35, cx, cy, rr);
      vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, `rgba(0,0,0,${0.5 * S.vignette})`);
      roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br);
      ctx.fillStyle = vg; ctx.fill();
    }
    if (this.table === 'main' && S.showAssembly && S.assemblyStyle !== 'none' && C.assembly) {
      const A = C.assembly, pad = size * 0.15;
      const x0 = A.x0 - pad, y0 = A.y0 - pad, w = A.x1 - A.x0 + pad * 2, h = A.y1 - A.y0 + pad * 2;
      ctx.lineWidth = Math.max(1.2 / z, size * 0.03);
      ctx.strokeStyle = `rgba(255,255,255,${0.3 * S.assemblyOpacity})`;
      if (S.assemblyStyle === 'corners') {
        const L = Math.min(w, h) * 0.08;
        ctx.beginPath();
        for (const [cx, cy, sx, sy] of [[x0, y0, 1, 1], [x0 + w, y0, -1, 1], [x0, y0 + h, 1, -1], [x0 + w, y0 + h, -1, -1]]) {
          ctx.moveTo(cx + sx * L, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * L);
        }
        ctx.lineWidth *= 2; ctx.stroke();
      } else {
        roundRect(ctx, x0, y0, w, h, size * 0.3);
        ctx.fillStyle = `rgba(255,255,255,${0.04 * S.assemblyOpacity})`;
        ctx.fill();
        if (S.assemblyStyle === 'dashed') ctx.setLineDash([size * 0.25, size * 0.18]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (G.ghost) {
      const big = G.largestGroup(this.table);
      if (big) {
        const pose = G.poseOf(big), m = ROT[pose.rot];
        ctx.setTransform(k * m[0], k * m[1], k * m[2], k * m[3], dpr * (z * pose.x + offx), dpr * (z * pose.y + offy));
        ctx.globalAlpha = 0.22;
        ctx.drawImage(C.image, 0, 0, C.geo.width, C.geo.height);
        ctx.globalAlpha = 1;
      }
    }

    const vis = this.visibleRect();
    const list = G.sortedGroups(this.table);
    for (const g of list) {
      if (live.has(g.id)) continue;
      this.drawGroup(ctx, g, g, vis, k, offx, offy);
    }

    if (S.showLockBadges) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const g of list) {
        if (!g.locked || live.has(g.id)) continue;
        const c = C.groupCenter(g);
        const s = this.toScreen(c.x, c.y);
        if (s.x < -20 || s.y < -20 || s.x > this.w + 20 || s.y > this.h + 20) continue;
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.beginPath(); ctx.arc(s.x, s.y, 10, 0, Math.PI * 2); ctx.fill();
        ctx.fillText('🔒', s.x, s.y + 1);
      }
    }
  }
}
