// Вид на один стол: камера, отрисовка, попадание курсором

import { ROT, invRotPoint, rectToWorld } from '../../shared/geometry.js';
import { backgroundTile, backgroundDetailTile } from './backgrounds.js';
import { getSettings } from './settings.js';
import { mix } from './theme.js';
import { pointInPiece } from './curves.js';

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
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (rad <= 0.01) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

const TOUCH_MOVE_DPR = 1.25; // чёткость кусочков, пока стол двигают пальцами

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
    this.dpr = (window.devicePixelRatio || 1) * (getSettings().renderScale || 1);
    // именно clientWidth: пока окно плавно появляется, оно чуть уменьшено, и getBoundingClientRect врёт
    this.w = Math.max(1, this.host.clientWidth); this.h = Math.max(1, this.host.clientHeight);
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
    // на главном виде сверху и снизу плавающие панели - не прячем стол под ними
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
    if (!b && this.table === 'main') { // стол пуст (всё в коробке) - показываем зону сборки с запасом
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

  // ---------- hit-testing (O(1) SpatialHashGrid + analytic Bezier ray-crossing) ----------
  hitTest(wx, wy) {
    const G = this.game, C = G.client;
    const grid = G.spatialGrid ? G.spatialGrid(this.table) : null;
    const candidates = grid ? grid.queryPoint(wx, wy) : G.sortedGroups(this.table);
    const curveData = G.curveData;
    const ctx = curveData ? null : hctx();

    // Pass 1: exact curve hit-test (topmost Z first)
    if (candidates) {
      for (let i = candidates.length - 1; i >= 0; i--) {
        const g = candidates[i];
        if (G.isDraggingLocal(g.id)) continue;
        const pose = G.poseOf(g);
        if (pose.table !== this.table) continue;
        const b = C.groupWorldBox(g, pose);
        if (wx < b.x0 || wx > b.x1 || wy < b.y0 || wy > b.y1) continue;
        const [qx, qy] = invRotPoint(pose.rot, wx - pose.x, wy - pose.y);
        for (const pid of g.pieces) {
          const pb = C.geo.pieces[pid].bbox;
          if (qx < pb.x0 || qx > pb.x1 || qy < pb.y0 || qy > pb.y1) continue;
          if (curveData ? pointInPiece(curveData, pid, qx, qy) : ctx.isPointInPath(G.art.paths[pid], qx, qy)) {
            return { g, pid };
          }
        }
      }
    }

    // Pass 2: small screen-space forgiveness margin (~4.5px / zoom) for zoomed-out clicking
    const margin = 4.5 / Math.max(this.cam.zoom, 1e-4);
    const nearSet = grid ? grid.queryRect(wx - margin, wy - margin, wx + margin, wy + margin) : G.sortedGroups(this.table);
    if (nearSet) {
      const near = Array.isArray(nearSet) ? nearSet : [...nearSet].sort((a, b) => a.z - b.z);
      for (let i = near.length - 1; i >= 0; i--) {
        const g = near[i];
        if (G.isDraggingLocal(g.id)) continue;
        const pose = G.poseOf(g);
        if (pose.table !== this.table) continue;
        const b = C.groupWorldBox(g, pose);
        if (wx < b.x0 - margin || wx > b.x1 + margin || wy < b.y0 - margin || wy > b.y1 + margin) continue;
        const [qx, qy] = invRotPoint(pose.rot, wx - pose.x, wy - pose.y);
        for (const pid of g.pieces) {
          const pc = C.geo.pieces[pid].core;
          if (qx >= pc.x0 - margin && qx <= pc.x1 + margin && qy >= pc.y0 - margin && qy <= pc.y1 + margin) {
            return { g, pid };
          }
        }
      }
    }
    return null;
  }

  groupsInRect(r) {
    const G = this.game, C = G.client;
    const x0 = Math.min(r.x0, r.x1), x1 = Math.max(r.x0, r.x1), y0 = Math.min(r.y0, r.y1), y1 = Math.max(r.y0, r.y1);
    const grid = G.spatialGrid ? G.spatialGrid(this.table) : null;
    const candidates = grid ? grid.queryRect(x0, y0, x1, y1) : G.sortedGroups(this.table);
    const out = [];
    for (const g of candidates) {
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
    if (!art || (art.webgl && (!G.gl || G.gl.lost))) return; // видеокарта перезапустилась, кусочки готовятся заново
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

    const useGL = !!(G.gl && !G.gl.lost);
    const fairLight = !!C.state.options.rotation && C.state.options.fairLight !== false;
    const isSolved = Object.keys(C.state.groups).length === 1;
    const effS = (isSolved && S.hideCompletedSeams !== false) ? { ...S, seamStyle: 'seamless' } : S;
    const hlStyle = S.highlightStyle || 'outer';
    const dragHlStyle = S.dragHighlight || 'outer';
    const vis = this.visibleRect();
    const list = G.sortedGroups(this.table);
    const sel = G.selection;
    const pulse = S.selectPulse ? 0.55 + 0.45 * Math.sin((now / 240) * (S.pulseSpeed || 1)) : 1;
    const hover = S.hoverHighlight && G.hover && G.hover.view === this ? G.hover.g : null;
    const D = G.drag;

    const camKey = `${this.cam.x}|${this.cam.y}|${z}|${this.canvas.width}|${this.canvas.height}|${this.table}`;
    const camMoved = this._lastCamKey !== camKey;
    this._lastCamKey = camKey;
    const pc = S.showPerf ? G._perf?._cur : null;
    if (pc && this.isMain) pc.buf = `${this.canvas.width}x${this.canvas.height}@${dpr.toFixed(1)}`;

    // Fast direct-to-screen path when panning/zooming or playing live video in WebGL2:
    // avoids copying a full HiDPI WebGL buffer into offscreen `this.layer` and then again into `this.canvas`!
    const directMode = useGL && (camMoved || !!C.video);
    if (directMode) {
      if (pc && this.isMain) pc.mode = 'direct';
      // Cache static 2D board background separately so live video frames never redraw the 2D table!
      const bgKey = `${camKey}|${G.sceneVersion}|${S.tableColor}|${S.tableTexture}|${S.textureStrength}|${S.textureScale}|${S.tableTexRes}|${S.outsideColor}|${S.boardShadow}|${S.tableGrid}|${S.vignette}|${S.showAssembly}|${S.assemblyStyle}|${S.assemblyFit}|${S.assemblyOpacity}|${G.ghost ? 1 : 0}`;
      const bt0 = pc ? performance.now() : 0;
      if (C.video && !camMoved) {
        if (!this.bgLayer || this.bgLayer.width !== this.canvas.width || this.bgLayer.height !== this.canvas.height) {
          this.bgLayer = document.createElement('canvas');
          this.bgLayer.width = this.canvas.width; this.bgLayer.height = this.canvas.height;
          this.bgCtx = this.bgLayer.getContext('2d', { alpha: false });
          this.bgKey = '';
        }
        if (this.bgKey !== bgKey) {
          this.bgKey = bgKey;
          this.drawBoardBg(this.bgCtx, this.bgLayer.width, this.bgLayer.height, vis);
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(this.bgLayer, 0, 0);
      } else {
        this.drawBoardBg(ctx, this.canvas.width, this.canvas.height, vis);
      }
      if (pc) pc.bg += performance.now() - bt0;
      this.layerKey = '';
      // Draw resting pieces directly from WebGL2 onto screen canvas (single blit!)
      const staticBatch = [];
      for (const g of list) {
        if (live.has(g.id)) continue;
        this._pushGroupGL(staticBatch, g, g, vis, S, { forceCluster: isSolved && S.hideCompletedSeams !== false });
      }
      if (staticBatch.length) {
        const gt0 = pc ? performance.now() : 0;
        // Пальцы двигают стол: на экране ×3 каждый кадр в полном разрешении телефону не под силу.
        // Пока картинка едет, разницы не видно, а как только остановится - перерисуем чётко (settleAt).
        const q = G.touch && camMoved ? Math.min(1, TOUCH_MOVE_DPR / dpr) : 1;
        if (q < 1) G.settleAt = now + 120;
        const res = G.gl.renderBatch(staticBatch, {
          camX: this.cam.x, camY: this.cam.y, zoom: z, cssW: this.w, cssH: this.h,
          pw: Math.max(1, Math.round(this.canvas.width * q)), ph: Math.max(1, Math.round(this.canvas.height * q)),
          settings: q < 1 && effS.hqShadows ? { ...effS, hqShadows: false } : effS, fairLight, mode: 'full',
        });
        const gt1 = pc ? performance.now() : 0;
        if (pc) { pc.gl += gt1 - gt0; pc.pcs += staticBatch.length; }
        if (res) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(res.canvas, 0, 0, res.w, res.h, 0, 0, this.canvas.width, this.canvas.height);
          if (pc) { pc.blit += performance.now() - gt1; pc.blits++; }
        }
      }
      if (S.showLockBadges) this.drawLockBadges(ctx, list, live);
    } else {
      if (pc && this.isMain) pc.mode = 'cache';
      const key = `${camKey}|${G.sceneVersion}|${G.videoVersion || 0}|${art.scale}|${useGL ? 1 : 0}|${sig}`;
      if (key !== this.layerKey) {
        this.layerKey = key;
        const lt0 = pc ? performance.now() : 0;
        this.renderLayer(live, now);
        if (pc) pc.bg += performance.now() - lt0;
      }
      const dt0 = pc ? performance.now() : 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.layer, 0, 0);
      if (pc) pc.blit += performance.now() - dt0;
    }

    if (useGL) {
      const blitGL = (batch, mode, settingsObj = effS) => {
        if (!batch.length) return;
        const ot0 = pc ? performance.now() : 0;
        const res = G.gl.renderBatch(batch, {
          camX: this.cam.x, camY: this.cam.y, zoom: z, cssW: this.w, cssH: this.h,
          pw: this.canvas.width, ph: this.canvas.height, settings: settingsObj, fairLight, mode,
        });
        const ot1 = pc ? performance.now() : 0;
        if (pc) { pc.ovl += ot1 - ot0; pc.pcs += batch.length; }
        if (res) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(res.canvas, 0, 0, res.w, res.h, 0, 0, this.canvas.width, this.canvas.height);
          if (pc) { pc.blit += performance.now() - ot1; pc.blits++; }
        }
      };

      // 1) Highlights for resting (non-live) groups on top of cached layer
      if (hlStyle !== 'none') {
        const hlBatch = [];
        for (const g of list) {
          if (live.has(g.id) || G.isDraggingLocal(g.id)) continue;
          const isSel = sel.has(g.id), held = g.heldBy && g.heldBy !== C.you;
          if (!isSel && !held && g !== hover) continue;
          const pose = G.poseOf(g, now);
          let hlColor = null, hlWidth = 0, hlAlpha = 1;
          if (isSel) { hlColor = S.selectColor; hlWidth = S.selectWidth || 3; hlAlpha = pulse; }
          else if (held) { hlColor = C.playerColor(g.heldBy); hlWidth = 3; }
          else if (g === hover && !g.locked) { hlColor = 'rgba(255,255,255,0.55)'; hlWidth = 2; }
          if (hlColor) this._pushGroupGL(hlBatch, g, pose, vis, S, { hlColor, hlWidth, hlAlpha });
        }
        blitGL(hlBatch, hlStyle === 'outer' ? 'outer_highlight' : 'highlight', S);
      }

      // 2) Live moving / animating / remote-dragged / local-dragged pieces
      const liveBatch = [];
      const liveOuterHlBatch = [];
      for (const g of list) {
        if (!live.has(g.id) || G.isDraggingLocal(g.id)) continue;
        const pose = remotePose.get(g.id) || G.poseOf(g, now);
        if (pose.table !== this.table) continue;
        const rp = remotePose.get(g.id);
        const isSel = sel.has(g.id), held = g.heldBy && g.heldBy !== C.you;
        let hlColor = null, hlWidth = 0, hlAlpha = 1;
        if (rp) { hlColor = C.playerColor(rp.by); hlWidth = 3; }
        else if (hlStyle !== 'none') {
          if (isSel) { hlColor = S.selectColor; hlWidth = S.selectWidth || 3; hlAlpha = pulse; }
          else if (held) { hlColor = C.playerColor(g.heldBy); hlWidth = 3; }
          else if (g === hover && !g.locked) { hlColor = 'rgba(255,255,255,0.55)'; hlWidth = 2; }
        }
        const useOuter = hlColor && (rp ? hlStyle === 'outer' : hlStyle === 'outer');
        this._pushGroupGL(liveBatch, g, pose, vis, S, {
          hlColor: useOuter ? null : hlColor,
          hlWidth: useOuter ? 0 : hlWidth,
          hlAlpha: useOuter ? 0 : hlAlpha,
          forceCluster: isSolved && S.hideCompletedSeams !== false,
        });
        if (useOuter) this._pushGroupGL(liveOuterHlBatch, g, pose, vis, S, { hlColor, hlWidth, hlAlpha });
      }
      const dragSrc = D && D.overView && D.overView.table === this.table ? D.overView : null;
      const dragBatch = [];
      if (dragSrc) {
        const lift = S.dragLift || 1;
        const pw = lift !== 1 ? dragSrc.toWorld(D.cx, D.cy) : null;
        for (const it of D.items) {
          const g = C.group(it.gid);
          if (!g) continue;
          const pose = G.dragPose(it, dragSrc);
          const wantColorHl = dragHlStyle === 'outer' || dragHlStyle === 'all';
          const hlColor = wantColorHl ? (D.items.length > 1 || sel.has(g.id) ? S.selectColor : 'rgba(255,255,255,0.75)') : null;
          const hlWidth = wantColorHl ? (S.selectWidth || 2.5) : 0;
          const useOuter = dragHlStyle === 'outer';
          const commonExtra = {
            liftOverride: lift,
            liftCenter: pw,
            shadowLift: dragHlStyle === 'none' ? 1 : (lift !== 1 ? 1.55 : 1.25),
            skipCull: lift !== 1,
            forceCluster: isSolved && S.hideCompletedSeams !== false,
          };
          this._pushGroupGL(dragBatch, g, pose, vis, S, {
            ...commonExtra,
            hlColor: useOuter ? null : hlColor,
            hlWidth: useOuter ? 0 : hlWidth,
            hlAlpha: useOuter ? 0 : 1,
          });
          if (useOuter) this._pushGroupGL(liveOuterHlBatch, g, pose, vis, S, { ...commonExtra, hlColor, hlWidth, hlAlpha: 1 });
        }
      }
      blitGL(liveBatch, 'full', effS);
      if (dragBatch.length) {
        const dragEffS = dragHlStyle === 'none'
          ? { ...effS, pieceShadow: 0, hqShadows: false }
          : dragHlStyle === 'shadow'
            ? { ...effS, pieceShadow: Math.max(effS.pieceShadow ?? 0.55, 0.78), hqShadows: false }
            : effS;
        blitGL(dragBatch, 'full', dragEffS);
      }
      blitGL(liveOuterHlBatch, 'outer_highlight', S);
    } else {
      const setT = (pose) => {
        let m = ROT[pose.rot];
        if (pose.ang !== undefined) { const c = Math.cos(pose.ang), s = Math.sin(pose.ang); m = [c, s, -s, c]; }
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

      // moving pieces above cache
      for (const g of list) {
        if (!live.has(g.id) || G.isDraggingLocal(g.id)) continue;
        const pose = remotePose.get(g.id) || G.poseOf(g, now);
        if (pose.table !== this.table) continue;
        this.drawGroup(ctx, g, pose, vis, k, offx, offy);
        const rp = remotePose.get(g.id);
        if (rp && hlStyle !== 'none') outline(g, pose, C.playerColor(rp.by), 3);
      }

      // selection, hover, remote holds
      if (hlStyle !== 'none') {
        for (const g of list) {
          const isSel = sel.has(g.id), held = g.heldBy && g.heldBy !== C.you;
          if (!isSel && !held && g !== hover) continue;
          if (G.isDraggingLocal(g.id)) continue;
          const pose = remotePose.get(g.id) || G.poseOf(g, now);
          if (isSel) outline(g, pose, S.selectColor, S.selectWidth || 3, pulse);
          else if (held && !remotePose.has(g.id)) outline(g, pose, C.playerColor(g.heldBy), 3);
          else if (g === hover && !g.locked) outline(g, pose, 'rgba(255,255,255,0.55)', 2);
        }
      }

      // local drag
      const dragSrc2d = D && D.overView && D.overView.table === this.table ? D.overView : null;
      if (dragSrc2d) {
        for (const it of D.items) {
          const g = C.group(it.gid);
          if (!g) continue;
          let pose = G.dragPose(it, dragSrc2d);
          const lift = S.dragLift || 1;
          if (lift !== 1) {
            const pw = dragSrc2d.toWorld(D.cx, D.cy);
            pose = { ...pose, x: pw.x + (pose.x - pw.x) * lift, y: pw.y + (pose.y - pw.y) * lift };
            const kk = k * lift;
            this.drawGroup(ctx, g, pose, vis, kk, offx, offy, lift);
          } else this.drawGroup(ctx, g, pose, vis, k, offx, offy);
          if (dragHlStyle === 'outer' || dragHlStyle === 'all') {
            outline(g, pose, D.items.length > 1 || sel.has(g.id) ? S.selectColor : 'rgba(255,255,255,0.75)', S.selectWidth || 2.5);
          } else if (dragHlStyle === 'shadow') {
            outline(g, pose, 'rgba(0,0,0,0.55)', (S.selectWidth || 2.5) + 1.5);
          }
        }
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

    // Selection box (multiple visual styles; clamped corner radius prevents inversion when tiny)
    if (this.rect) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const a = this.toScreen(this.rect.x0, this.rect.y0), b = this.toScreen(this.rect.x1, this.rect.y1);
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      if (w >= 1 || h >= 1) {
        const col = S.selectColor || '#ffd27a';
        const rs = S.rectStyle || 'classic';
        ctx.save();
        if (rs === 'marching') {
          roundRect(ctx, x, y, w, h, 4);
          ctx.fillStyle = col + '18';
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = 'rgba(0,0,0,0.65)';
          ctx.stroke();
          ctx.strokeStyle = col;
          ctx.setLineDash([6, 6]);
          ctx.lineDashOffset = -(now / 35) % 12;
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (rs === 'neon') {
          roundRect(ctx, x, y, w, h, 7);
          ctx.fillStyle = col + '1c';
          ctx.fill();
          ctx.shadowColor = col;
          ctx.shadowBlur = 12;
          ctx.lineWidth = 2;
          ctx.strokeStyle = col;
          ctx.stroke();
          ctx.shadowBlur = 0;
          ctx.lineWidth = 0.8;
          ctx.strokeStyle = 'rgba(255,255,255,0.85)';
          ctx.stroke();
        } else if (rs === 'corners') {
          roundRect(ctx, x, y, w, h, 2);
          ctx.fillStyle = col + '14';
          ctx.fill();
          ctx.lineWidth = 0.8;
          ctx.strokeStyle = col + '44';
          ctx.stroke();
          const L = Math.max(4, Math.min(18, w * 0.28, h * 0.28));
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = col;
          ctx.lineCap = 'round';
          ctx.beginPath();
          for (const [cx, cy, sx, sy] of [[x, y, 1, 1], [x + w, y, -1, 1], [x, y + h, 1, -1], [x + w, y + h, -1, -1]]) {
            ctx.moveTo(cx + sx * L, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * L);
          }
          ctx.stroke();
        } else if (rs === 'glass') {
          roundRect(ctx, x, y, w, h, 8);
          const gr = ctx.createLinearGradient(x, y, x, y + Math.max(1, h));
          gr.addColorStop(0, 'rgba(255,255,255,0.18)');
          gr.addColorStop(1, col + '22');
          ctx.fillStyle = gr;
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = 'rgba(255,255,255,0.6)';
          ctx.stroke();
          if (w > 6 && h > 6) {
            roundRect(ctx, x + 2, y + 2, w - 4, h - 4, 6);
            ctx.lineWidth = 1;
            ctx.strokeStyle = col + 'cc';
            ctx.stroke();
          }
        } else if (rs === 'blueprint') {
          ctx.fillStyle = col + '16';
          ctx.fillRect(x, y, w, h);
          if (w > 18 && h > 18) {
            ctx.save();
            ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
            ctx.strokeStyle = col + '26';
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let gx = x + 16; gx < x + w; gx += 16) { ctx.moveTo(gx, y); ctx.lineTo(gx, y + h); }
            for (let gy = y + 16; gy < y + h; gy += 16) { ctx.moveTo(x, gy); ctx.lineTo(x + w, gy); }
            ctx.stroke();
            ctx.restore();
          }
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = col;
          ctx.strokeRect(x, y, w, h);
          ctx.fillStyle = col;
          for (const [cx, cy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
            ctx.fillRect(cx - 2.5, cy - 2.5, 5, 5);
          }
        } else if (rs === 'reaggie') {
          ctx.fillStyle = 'rgba(255,255,255,0.2)';
          ctx.fillRect(x, y, w, h);
        } else {
          ctx.fillStyle = col + '1f';
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([6, 4]);
          roundRect(ctx, x, y, w, h, 6);
          ctx.fill(); ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }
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

  _pushGroupGL(batch, g, pose, vis, S, extra = null) {
    const G = this.game, C = G.client;
    if (!extra?.skipCull && pose.ang === undefined) {
      const b = C.groupWorldBox(g, pose);
      const pad = Math.max(C.geo.pw, C.geo.ph) * 0.25;
      if (b.x1 + pad < vis.x0 || b.x0 - pad > vis.x1 || b.y1 + pad < vis.y0 || b.y0 - pad > vis.y1) return false;
    }
    let c, s;
    if (pose.ang !== undefined) {
      c = Math.cos(pose.ang);
      s = Math.sin(pose.ang);
    } else {
      const m = ROT[pose.rot];
      c = m[0]; s = m[1];
    }
    const lift = extra?.liftOverride ?? (pose.lift || 1);
    let cx = 0, cy = 0;
    if (lift !== 1) {
      const cc = extra?.liftCenter || C.groupCenter(g, pose);
      cx = cc.x; cy = cc.y;
    }
    const flipS = pose.flipS !== undefined ? pose.flipS : 1;
    const fcx = pose.fcx !== undefined ? pose.fcx : 0;
    const flipped = pose.face !== undefined ? pose.face : g.flipped;
    const dim = G.edgesOnly && g.pieces.length === 1 && !flipped;
    const lockA = g.locked && S.lockedDim > 0 ? 1 - S.lockedDim : 1;
    const pcs = sortedPieces(g);
    const hlColor = extra?.hlColor || null;
    const hlAlpha = extra?.hlAlpha ?? 1;
    const hlWidth = extra?.hlWidth ?? 0;
    const shadowLift = extra?.shadowLift ?? (lift > 1 ? 1.3 : 1);

    const single = !extra?.forceCluster && g.pieces.length === 1;
    // Per-piece frustum culling for multi-piece clusters so zooming into a huge assembled cluster
    // only submits the few on-screen pieces instead of hundreds of off-screen pieces!
    let doPieceCull = false;
    let lMinX = -Infinity, lMaxX = Infinity, lMinY = -Infinity, lMaxY = Infinity;
    if (pcs.length > 1 && !extra?.skipCull && lift === 1 && flipS === 1) {
      doPieceCull = true;
      const pad = Math.max(C.geo.pw, C.geo.ph) * 0.25;
      const wx0 = vis.x0 - pad - pose.x, wx1 = vis.x1 + pad - pose.x;
      const wy0 = vis.y0 - pad - pose.y, wy1 = vis.y1 + pad - pose.y;
      // Inverse rotate the 4 corners of the visible world rect into piece-local image space
      const xA = c * wx0 + s * wy0, yA = -s * wx0 + c * wy0;
      const xB = c * wx1 + s * wy0, yB = -s * wx1 + c * wy0;
      const xC = c * wx0 + s * wy1, yC = -s * wx0 + c * wy1;
      const xD = c * wx1 + s * wy1, yD = -s * wx1 + c * wy1;
      lMinX = Math.min(xA, xB, xC, xD);
      lMaxX = Math.max(xA, xB, xC, xD);
      lMinY = Math.min(yA, yB, yC, yD);
      lMaxY = Math.max(yA, yB, yC, yD);
    }
    for (let i = 0; i < pcs.length; i++) {
      const pid = pcs[i];
      if (doPieceCull) {
        const pb = C.geo.pieces[pid].bbox;
        if (pb.x1 < lMinX || pb.x0 > lMaxX || pb.y1 < lMinY || pb.y0 > lMaxY) continue;
      }
      const alpha = dim && !C.geo.pieces[pid].border ? (S.edgeDim ?? 0.16) : lockA;
      batch.push({ pid, x: pose.x, y: pose.y, c, s, lift, cx, cy, flipS, fcx, alpha, flipped, single, hlColor, hlAlpha, hlWidth, shadowLift });
    }
    return true;
  }

  drawGroup(ctx, g, pose, vis, k, offx, offy, lift = 1) {
    const G = this.game, C = G.client, art = G.art;
    const S = getSettings();
    if (lift === 1 && pose.ang === undefined) {
      const b = C.groupWorldBox(g, pose);
      if (b.x1 < vis.x0 || b.x0 > vis.x1 || b.y1 < vis.y0 || b.y0 > vis.y1) return false;
    }
    let m = ROT[pose.rot];
    const dpr = this.dpr, z = this.cam.zoom;
    if (pose.ang !== undefined) { const c = Math.cos(pose.ang), s = Math.sin(pose.ang); m = [c, s, -s, c]; } // плавный поворот
    const kk = k * (pose.lift || 1);
    let a = kk * m[0], b2 = kk * m[1], c2 = kk * m[2], d = kk * m[3];
    let e = dpr * (z * pose.x + offx), f = dpr * (z * pose.y + offy);
    if (pose.lift && pose.lift !== 1) {
      // приподнять при перевороте - масштаб вокруг центра группы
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
    if (!flipped && S.hideCompletedSeams !== false && Object.keys(C.state.groups).length === 1) {
      const lockA = g.locked && S.lockedDim > 0 ? 1 - S.lockedDim : 1;
      ctx.globalAlpha = lockA;
      ctx.drawImage(C.image, 0, 0, C.geo.width, C.geo.height);
      ctx.globalAlpha = 1;
      return true;
    }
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

  drawBoardBg(ctx, targetW, targetH, vis) {
    const G = this.game, C = G.client;
    const dpr = this.dpr, z = this.cam.zoom;
    const offx = this.w / 2 - this.cam.x * z, offy = this.h / 2 - this.cam.y * z;
    const k = dpr * z;
    const S = getSettings();
    const B = C.board;
    const size = Math.max(C.geo.pw, C.geo.ph);
    const tbl = C.table(this.table);
    const br = size * (S.boardRadius ?? 0.6);
    const fullyInsideBoard = vis.x0 > B.x0 + br && vis.x1 < B.x1 - br && vis.y0 > B.y0 + br && vis.y1 < B.y1 - br;

    if (!fullyInsideBoard) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = S.outsideColor;
      ctx.fillRect(0, 0, targetW, targetH);
    }

    // стол и мягкая тень (без shadowBlur - он очень медленный)
    ctx.setTransform(k, 0, 0, k, offx * dpr, offy * dpr);
    if (S.boardShadow && !fullyInsideBoard) {
      const step = Math.max(2 / z, size * 0.06);
      for (let i = 6; i >= 1; i--) {
        roundRect(ctx, B.x0 - i * step * 0.6, B.y0 - i * step * 0.4, B.x1 - B.x0 + i * step * 1.2, B.y1 - B.y0 + i * step * 1.4, br + i * step);
        ctx.fillStyle = `rgba(0,0,0,${0.06})`;
        ctx.fill();
      }
    }
    const tableColor = tbl && this.table !== 'main' ? mix(S.tableColor, tbl.color, 0.22) : S.tableColor;
    const texResMode = S.tableTexRes || 'auto';
    const tileRes = texResMode === 'auto' ? 1024 : Math.max(256, Math.min(2048, +texResMode || 512));
    const patKey = `${tableColor}|${S.tableTexture}|${S.textureStrength}|${tileRes}|${texResMode}`;
    if (this.patKey !== patKey) {
      this.patKey = patKey;
      const tile = backgroundTile(S.tableTexture, tableColor, S.textureStrength, tileRes);
      this.patTileW = tile.width;
      this.pat = ctx.createPattern(tile, 'repeat');
      this.detailPat = (texResMode === 'auto' && S.tableTexture !== 'none' && S.textureStrength > 0)
        ? ctx.createPattern(backgroundDetailTile(S.tableTexture, S.textureStrength), 'repeat')
        : null;
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'low';
    const worldTileSize = size * 2.6 * S.textureScale;
    const tw = worldTileSize / (this.patTileW || 512);
    this.pat.setTransform(new DOMMatrix([tw, 0, 0, tw, 0, 0]));
    const vx0 = Math.max(B.x0, vis.x0), vy0 = Math.max(B.y0, vis.y0);
    const vx1 = Math.min(B.x1, vis.x1), vy1 = Math.min(B.y1, vis.y1);
    const vw = Math.max(0, vx1 - vx0), vh = Math.max(0, vy1 - vy0);
    ctx.fillStyle = this.pat;
    if (fullyInsideBoard) {
      ctx.fillRect(vx0, vy0, vw, vh);
    } else {
      roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br);
      ctx.fill();
    }

    // Zoom-adaptive fine micro-grain octave: uses fast hardware source-over clamped to visible rect
    if (this.detailPat && vw > 0 && vh > 0) {
      const screenTilePx = worldTileSize * z * dpr;
      const ratio = screenTilePx / (this.patTileW || 512);
      if (ratio > 1.05) {
        const log2R = Math.log2(ratio);
        const oct = Math.floor(log2R);
        const frac = log2R - oct;
        ctx.save();
        if (!fullyInsideBoard) ctx.clip();
        const scaleA = tw / Math.pow(2, oct + 1);
        ctx.globalAlpha = Math.min(0.24, (oct === 0 ? frac : 1) * 0.22);
        this.detailPat.setTransform(new DOMMatrix([scaleA, 0, 0, scaleA, 0, 0]));
        ctx.fillStyle = this.detailPat;
        ctx.fillRect(vx0, vy0, vw, vh);
        ctx.restore();
      }
    }

    if (!fullyInsideBoard) {
      roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br);
      ctx.lineWidth = Math.max(1 / z, size * 0.04);
      ctx.strokeStyle = 'rgba(0,0,0,0.22)';
      ctx.stroke();
    }

    if (S.tableGrid) {
      ctx.save();
      if (!fullyInsideBoard) { roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br); ctx.clip(); }
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.lineWidth = Math.max(1 / z, size * 0.015);
      ctx.beginPath();
      for (let x = Math.ceil(vx0 / size) * size; x < vx1; x += size) { ctx.moveTo(x, vy0); ctx.lineTo(x, vy1); }
      for (let y = Math.ceil(vy0 / size) * size; y < vy1; y += size) { ctx.moveTo(vx0, y); ctx.lineTo(vx1, y); }
      ctx.stroke();
      ctx.restore();
    }
    if (S.vignette > 0) {
      const cx = (B.x0 + B.x1) / 2, cy = (B.y0 + B.y1) / 2, rr = Math.hypot(B.x1 - B.x0, B.y1 - B.y0) / 2;
      const vg = ctx.createRadialGradient(cx, cy, rr * 0.35, cx, cy, rr);
      vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, `rgba(0,0,0,${0.5 * S.vignette})`);
      ctx.fillStyle = vg;
      if (fullyInsideBoard) ctx.fillRect(vx0, vy0, vw, vh);
      else { roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br); ctx.fill(); }
    }
    if (this.table === 'main' && S.showAssembly && S.assemblyStyle !== 'none' && C.assembly) {
      const A = C.assembly;
      const exactFit = (S.assemblyFit || 'exact') === 'exact';
      const pad = exactFit ? 0 : size * 0.15;
      const rad = exactFit ? 0 : size * 0.3;
      const x0 = A.x0 - pad, y0 = A.y0 - pad, w = A.x1 - A.x0 + pad * 2, h = A.y1 - A.y0 + pad * 2;
      const op = S.assemblyOpacity ?? 1;
      ctx.save();
      ctx.lineWidth = Math.max(1.2 / z, size * 0.028);
      ctx.strokeStyle = `rgba(255,255,255,${0.32 * op})`;
      if (S.assemblyStyle === 'corners') {
        const L = Math.min(w, h) * 0.08;
        ctx.beginPath();
        for (const [cx, cy, sx, sy] of [[x0, y0, 1, 1], [x0 + w, y0, -1, 1], [x0, y0 + h, 1, -1], [x0 + w, y0 + h, -1, -1]]) {
          ctx.moveTo(cx + sx * L, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + sy * L);
        }
        ctx.lineWidth *= 2; ctx.stroke();
      } else if (S.assemblyStyle === 'double') {
        roundRect(ctx, x0, y0, w, h, rad);
        ctx.fillStyle = `rgba(255,255,255,${0.035 * op})`;
        ctx.fill();
        ctx.stroke();
        const g2 = Math.max(3 / z, size * 0.09);
        roundRect(ctx, x0 - g2, y0 - g2, w + g2 * 2, h + g2 * 2, rad ? rad + g2 : 0);
        ctx.strokeStyle = `rgba(255,255,255,${0.18 * op})`;
        ctx.lineWidth *= 0.8;
        ctx.stroke();
      } else if (S.assemblyStyle === 'glow') {
        roundRect(ctx, x0, y0, w, h, rad);
        ctx.fillStyle = `rgba(255,255,255,${0.045 * op})`;
        ctx.fill();
        ctx.shadowColor = S.selectColor || '#ffd27a';
        ctx.shadowBlur = Math.max(8, 14 * dpr);
        ctx.strokeStyle = `rgba(255,255,255,${0.48 * op})`;
        ctx.stroke();
      } else {
        roundRect(ctx, x0, y0, w, h, rad);
        ctx.fillStyle = `rgba(255,255,255,${0.04 * op})`;
        ctx.fill();
        if (S.assemblyStyle === 'dashed') ctx.setLineDash([size * 0.25, size * 0.18]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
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
  }

  drawLockBadges(ctx, list, live) {
    const C = this.game.client, dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const g of list) {
      if (!g.locked || live.has(g.id)) continue;
      const c = C.groupCenter(g);
      const s = this.toScreen(c.x, c.y);
      if (s.x < -20 || s.y < -20 || s.x > this.w + 20 || s.y > this.h + 20) continue;
      ctx.fillStyle = 'rgba(0,0,0,0.52)';
      ctx.beginPath(); ctx.arc(s.x, s.y, 10, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(s.x, s.y - 2, 3, Math.PI, 0);
      ctx.stroke();
      roundRect(ctx, s.x - 4.5, s.y - 1.5, 9, 7, 1.5);
      ctx.fill();
    }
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
    const vis = this.visibleRect();
    this.drawBoardBg(ctx, this.layer.width, this.layer.height, vis);

    const list = G.sortedGroups(this.table);
    const isSolved = Object.keys(C.state.groups).length === 1;
    const effS = (isSolved && S.hideCompletedSeams !== false) ? { ...S, seamStyle: 'seamless' } : S;
    if (G.gl && !G.gl.lost) {
      const batch = [];
      for (const g of list) {
        if (live.has(g.id)) continue;
        this._pushGroupGL(batch, g, g, vis, S, { forceCluster: isSolved && S.hideCompletedSeams !== false });
      }
      if (batch.length) {
        const fairLight = !!C.state.options.rotation && C.state.options.fairLight !== false;
        const res = G.gl.renderBatch(batch, {
          camX: this.cam.x, camY: this.cam.y, zoom: z, cssW: this.w, cssH: this.h,
          pw: this.layer.width, ph: this.layer.height, settings: effS, fairLight, mode: 'full',
        });
        if (res) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(res.canvas, 0, 0, res.w, res.h, 0, 0, this.layer.width, this.layer.height);
        }
      }
    } else {
      for (const g of list) {
        if (live.has(g.id)) continue;
        this.drawGroup(ctx, g, g, vis, k, offx, offy);
      }
    }

    if (S.showLockBadges) this.drawLockBadges(ctx, list, live);
  }
}
