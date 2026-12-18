// Вид на один стол: камера, отрисовка, попадание курсором

import { ROT, invRotPoint, rectToWorld } from '../../shared/geometry.js';
import { backgroundTile } from './backgrounds.js';
import { backFill } from './sprites.js';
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
    this.ctx = this.canvas.getContext('2d');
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
    this.dpr = window.devicePixelRatio || 1;
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.canvas.style.width = this.w + 'px';
    this.canvas.style.height = this.h + 'px';
    this.bounds = this.canvas.getBoundingClientRect();
    if (this.pendingFit && this.w > 20 && this.h > 20) { const f = this.pendingFit; this.pendingFit = null; this.fit(f.box, f.margin); }
    this.game.dirty();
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
    this.cam.x = (box.x0 + box.x1) / 2;
    this.cam.y = (box.y0 + box.y1) / 2;
    this.cam.zoom = Math.min(this.w / bw, this.h / bh) * (1 - margin * 2);
    this.clampCam();
    this.game.dirty();
  }
  fitBoard() { this.fit(this.game.client.board, 0.02); }
  fitAll() { this.fit(this.game.client.tableBounds(this.table) || this.game.client.board); }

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
  render(now) {
    const G = this.game, C = G.client, art = G.art;
    this.clampCam();
    const ctx = this.ctx, dpr = this.dpr, z = this.cam.zoom;
    const offx = this.w / 2 - this.cam.x * z, offy = this.h / 2 - this.cam.y * z;
    const S = getSettings();
    const B = C.board;
    const size = Math.max(C.geo.pw, C.geo.ph);
    const tbl = C.table(this.table);
    const k = dpr * z;

    // фон вне стола
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = S.outsideColor;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // сам стол
    ctx.setTransform(k, 0, 0, k, offx * dpr, offy * dpr);
    const tableColor = tbl && this.table !== 'main' ? mix(S.tableColor, tbl.color, 0.22) : S.tableColor;
    const tile = backgroundTile(S.tableTexture, tableColor, S.textureStrength);
    const pat = ctx.createPattern(tile, 'repeat');
    const tw = (size * 2.6 * S.textureScale) / 256;
    pat.setTransform(new DOMMatrix([tw, 0, 0, tw, 0, 0]));
    const br = size * 0.6;
    if (S.boardShadow) {
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 40 * dpr;
      ctx.shadowOffsetY = 8 * dpr;
      roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br);
      ctx.fillStyle = tableColor;
      ctx.fill();
      ctx.restore();
    }
    roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br);
    ctx.fillStyle = pat;
    ctx.fill();
    ctx.lineWidth = Math.max(1 / z, size * 0.05);
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.stroke();

    // зона сборки в центре главного стола
    if (this.table === 'main' && S.showAssembly && C.assembly) {
      const A = C.assembly;
      const pad = size * 0.15;
      roundRect(ctx, A.x0 - pad, A.y0 - pad, A.x1 - A.x0 + pad * 2, A.y1 - A.y0 + pad * 2, size * 0.3);
      ctx.fillStyle = `rgba(255,255,255,${0.05 * S.assemblyOpacity})`;
      ctx.fill();
      ctx.setLineDash([size * 0.25, size * 0.18]);
      ctx.lineWidth = Math.max(1.2 / z, size * 0.03);
      ctx.strokeStyle = `rgba(255,255,255,${0.35 * S.assemblyOpacity})`;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const setGroupTransform = (pose) => {
      const m = ROT[pose.rot];
      ctx.setTransform(k * m[0], k * m[1], k * m[2], k * m[3], dpr * (z * pose.x + offx), dpr * (z * pose.y + offy));
    };
    const vx0 = -offx / z, vy0 = -offy / z, vx1 = (this.w - offx) / z, vy1 = (this.h - offy) / z;

    // подложка-призрак в системе координат самой большой группы
    if (G.ghost) {
      const big = G.largestGroup(this.table);
      if (big) {
        setGroupTransform(G.poseOf(big));
        ctx.globalAlpha = 0.22;
        ctx.drawImage(C.image, 0, 0, C.geo.width, C.geo.height);
        ctx.globalAlpha = 1;
      }
    }

    // уровень детализации спрайтов
    const levels = art.levels;
    let L = 0;
    if (levels.length > 1) {
      const ratio = art.scale / (z * dpr);
      L = Math.max(0, Math.min(levels.length - 1, Math.floor(Math.log2(Math.max(1, ratio)))));
    }
    const atl = levels[L], ls = 1 / (1 << L);

    const edgesOnly = G.edgesOnly;
    const selected = G.selection;
    const hover = S.hoverHighlight && G.hover && G.hover.view === this ? G.hover.g?.id : null;
    const backPat = backFill(ctx, S.backColor, S.backPattern);
    const drawGroup = (g, pose) => {
      const b = C.groupWorldBox(g, pose);
      if (b.x1 < vx0 || b.x0 > vx1 || b.y1 < vy0 || b.y0 > vy1) return false;
      setGroupTransform(pose);
      const pcs = sortedPieces(g);
      if (g.flipped) {
        ctx.fillStyle = backPat;
        for (const pid of pcs) {
          if (S.pieceShadow > 0) {
            ctx.save();
            ctx.shadowColor = `rgba(0,0,0,${0.5 * S.pieceShadow})`; ctx.shadowBlur = 4 * dpr; ctx.shadowOffsetY = 2 * dpr;
            ctx.fill(art.paths[pid]);
            ctx.restore();
          } else ctx.fill(art.paths[pid]);
          ctx.lineWidth = art.lw * 0.8;
          ctx.strokeStyle = 'rgba(60,45,25,0.55)';
          ctx.stroke(art.paths[pid]);
        }
      } else {
        for (const pid of pcs) {
          const sp = art.sprites[pid];
          ctx.globalAlpha = edgesOnly && !C.geo.pieces[pid].border && g.pieces.length === 1 ? 0.16 : 1;
          ctx.drawImage(atl[sp.atlas], sp.sx * ls, sp.sy * ls, sp.sw * ls, sp.sh * ls, sp.ox, sp.oy, sp.w, sp.h);
        }
        ctx.globalAlpha = 1;
      }
      return true;
    };
    const outline = (g, pose, color, width, alpha = 1) => {
      setGroupTransform(pose);
      ctx.globalAlpha = alpha;
      ctx.lineWidth = width / z;
      ctx.strokeStyle = color;
      for (const pid of g.pieces) ctx.stroke(art.paths[pid]);
      ctx.globalAlpha = 1;
    };
    const pulse = S.selectPulse ? 0.55 + 0.45 * Math.sin(now / 220) : 1;

    // удалённые перетаскивания
    const remotePose = new Map();
    for (const [by, d] of C.remoteDrags) {
      if (now - d.t > 4000) { C.remoteDrags.delete(by); continue; }
      if (d.table !== this.table) continue;
      for (const [gid, x, y, rot] of d.poses) remotePose.set(gid, { x, y, rot, table: d.table, by });
    }

    const list = G.sortedGroups(this.table);
    for (const g of list) {
      if (G.isDraggingLocal(g.id)) continue;
      const pose = remotePose.get(g.id) || G.poseOf(g, now);
      if (pose.table !== this.table) continue;
      if (!drawGroup(g, pose)) continue;
      if (selected.has(g.id)) outline(g, pose, S.selectColor, 3, pulse);
      else if (g.id === hover && !g.locked) outline(g, pose, 'rgba(255,255,255,0.55)', 2);
      const rp = remotePose.get(g.id);
      if (rp || (g.heldBy && g.heldBy !== C.you)) outline(g, pose, C.playerColor(rp ? rp.by : g.heldBy), 3);
    }

    // значки замка
    if (S.showLockBadges) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const g of list) {
        if (!g.locked) continue;
        const c = C.groupCenter(g, G.poseOf(g));
        const s = this.toScreen(c.x, c.y);
        if (s.x < -20 || s.y < -20 || s.x > this.w + 20 || s.y > this.h + 20) continue;
        ctx.fillStyle = 'rgba(0,0,0,0.5)';
        ctx.beginPath(); ctx.arc(s.x, s.y, 10, 0, Math.PI * 2); ctx.fill();
        ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('🔒', s.x, s.y + 1);
      }
    }

    // моё перетаскивание — рисуется в том виде, над которым курсор
    const D = G.drag;
    if (D && D.overView === this) {
      const lifted = D.items.reduce((a, it) => a + (C.group(it.gid)?.pieces.length || 0), 0) <= 40;
      for (const it of D.items) {
        const g = C.group(it.gid);
        if (!g) continue;
        const pose = G.dragPose(it, this);
        // тень «в воздухе»
        if (S.pieceShadow > 0 && lifted) {
          ctx.save();
          ctx.globalAlpha = 0.25 * S.pieceShadow;
          ctx.filter = 'blur(6px)';
          drawGroup(g, { ...pose, x: pose.x + size * 0.06, y: pose.y + size * 0.1 });
          ctx.restore();
          ctx.filter = 'none';
        }
        drawGroup(g, pose);
        outline(g, pose, D.items.length > 1 || selected.has(g.id) ? S.selectColor : 'rgba(255,255,255,0.75)', 2.5);
      }
    }

    // рамка выделения
    if (this.rect) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const a = this.toScreen(this.rect.x0, this.rect.y0), b = this.toScreen(this.rect.x1, this.rect.y1);
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      ctx.fillStyle = S.selectColor + '22';
      ctx.strokeStyle = S.selectColor;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
    }

    // курсоры других игроков
    if (S.showCursors) {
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
}
