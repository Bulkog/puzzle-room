// Вид на один стол: камера, отрисовка, попадание курсором

import { ROT, invRotPoint, rectToWorld } from '../../shared/geometry.js';
import { backgroundTile } from './backgrounds.js';
import { backFill } from './sprites.js';
import { getSettings } from './settings.js';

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
    this.rect = null; // рамка выделения в мировых координатах
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
  }

  destroy() {
    this.ro.disconnect();
    this.canvas.remove();
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.canvas.style.width = this.w + 'px';
    this.canvas.style.height = this.h + 'px';
    this.bounds = this.canvas.getBoundingClientRect();
    this.game.dirty();
  }

  updateBounds() { this.bounds = this.canvas.getBoundingClientRect(); }

  setTable(id) {
    this.table = id;
    this.game.dirty();
  }

  toWorld(clientX, clientY) {
    const b = this.bounds;
    const sx = clientX - b.left, sy = clientY - b.top;
    return { x: (sx - this.w / 2) / this.cam.zoom + this.cam.x, y: (sy - this.h / 2) / this.cam.zoom + this.cam.y };
  }

  toScreen(wx, wy) {
    return { x: (wx - this.cam.x) * this.cam.zoom + this.w / 2, y: (wy - this.cam.y) * this.cam.zoom + this.h / 2 };
  }

  contains(clientX, clientY) {
    const b = this.bounds;
    return clientX >= b.left && clientX <= b.right && clientY >= b.top && clientY <= b.bottom;
  }

  zoomAt(clientX, clientY, factor) {
    const before = this.toWorld(clientX, clientY);
    this.cam.zoom = Math.max(0.02, Math.min(8, this.cam.zoom * factor));
    const after = this.toWorld(clientX, clientY);
    this.cam.x += before.x - after.x;
    this.cam.y += before.y - after.y;
    this.game.dirty();
  }

  fit(box, margin = 0.12) {
    if (!box) {
      const geo = this.game.client.geo;
      box = { x0: -geo.width / 2, y0: -geo.height / 2, x1: geo.width / 2, y1: geo.height / 2 };
    }
    const bw = Math.max(50, box.x1 - box.x0), bh = Math.max(50, box.y1 - box.y0);
    this.cam.x = (box.x0 + box.x1) / 2;
    this.cam.y = (box.y0 + box.y1) / 2;
    this.cam.zoom = Math.max(0.02, Math.min(3, Math.min(this.w / bw, this.h / bh) * (1 - margin * 2)));
    this.game.dirty();
  }

  fitAll() { this.fit(this.game.client.tableBounds(this.table)); }

  // ---------- попадание ----------
  hitTest(wx, wy, { includeLocked = true } = {}) {
    const G = this.game;
    const C = G.client;
    const list = G.sortedGroups(this.table);
    const ctx = hctx();
    for (let i = list.length - 1; i >= 0; i--) {
      const g = list[i];
      if (G.isDraggingLocal(g.id)) continue;
      if (!includeLocked && g.locked) continue;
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
    const ctx = this.ctx, dpr = this.dpr, z = this.cam.zoom;
    const offx = this.w / 2 - this.cam.x * z, offy = this.h / 2 - this.cam.y * z;
    const S = getSettings();

    // фон (двигается вместе со столом)
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const tile = backgroundTile(S.background, S.customBg);
    const pat = ctx.createPattern(tile, 'repeat');
    const bgScale = Math.max(0.15, z) * dpr;
    pat.setTransform(new DOMMatrix([bgScale, 0, 0, bgScale, offx * dpr, offy * dpr]));
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const tbl = C.table(this.table);
    if (tbl && this.table !== 'main') {
      ctx.fillStyle = tbl.color + '22';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }

    const k = dpr * z;
    const setGroupTransform = (pose) => {
      const m = ROT[pose.rot];
      ctx.setTransform(k * m[0], k * m[1], k * m[2], k * m[3], dpr * (z * pose.x + offx), dpr * (z * pose.y + offy));
    };

    // визуальные границы в мировых координатах
    const vx0 = -offx / z, vy0 = -offy / z, vx1 = (this.w - offx) / z, vy1 = (this.h - offy) / z;

    // подложка-призрак: прозрачная картинка в системе координат самой большой группы
    if (G.ghost) {
      const big = G.largestGroup(this.table);
      if (big) {
        const pose = G.poseOf(big);
        setGroupTransform(pose);
        ctx.globalAlpha = 0.22;
        ctx.drawImage(C.image, 0, 0, C.geo.width, C.geo.height);
        ctx.globalAlpha = 1;
      }
    }

    const edgesOnly = G.edgesOnly;
    const selected = G.selection;
    const hover = G.hover && G.hover.view === this ? G.hover.g?.id : null;
    const drawGroup = (g, pose, alphaMul = 1) => {
      const b = C.groupWorldBox(g, pose);
      if (b.x1 < vx0 || b.x0 > vx1 || b.y1 < vy0 || b.y0 > vy1) return false;
      setGroupTransform(pose);
      const pcs = sortedPieces(g);
      if (g.flipped) {
        ctx.globalAlpha = alphaMul;
        ctx.fillStyle = backFill(ctx);
        for (const pid of pcs) {
          ctx.save();
          ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 4 * dpr; ctx.shadowOffsetY = 2 * dpr;
          ctx.fill(art.paths[pid]);
          ctx.restore();
          ctx.lineWidth = art.lw * 0.8;
          ctx.strokeStyle = 'rgba(80,60,30,0.6)';
          ctx.stroke(art.paths[pid]);
        }
      } else {
        for (const pid of pcs) {
          const sp = art.sprites[pid];
          const isEdge = C.geo.pieces[pid].border;
          ctx.globalAlpha = alphaMul * (edgesOnly && !isEdge && g.pieces.length === 1 ? 0.18 : 1);
          ctx.drawImage(art.atlases[sp.atlas], sp.sx, sp.sy, sp.sw, sp.sh, sp.ox, sp.oy, sp.w, sp.h);
        }
      }
      ctx.globalAlpha = 1;
      return true;
    };
    const outline = (g, pose, color, width) => {
      setGroupTransform(pose);
      ctx.lineWidth = width / z;
      ctx.strokeStyle = color;
      for (const pid of g.pieces) ctx.stroke(art.paths[pid]);
    };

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
      let pose = remotePose.get(g.id) || G.poseOf(g, now);
      if (pose.table !== this.table) continue;
      if (!drawGroup(g, pose)) continue;
      if (selected.has(g.id)) outline(g, pose, '#ffd34d', 3);
      else if (g.id === hover && !g.locked) outline(g, pose, 'rgba(255,255,255,0.55)', 2);
      const rp = remotePose.get(g.id);
      if (rp || (g.heldBy && g.heldBy !== C.you)) outline(g, pose, C.playerColor(rp ? rp.by : g.heldBy), 3);
    }

    // значки замка
    if (S.showLockBadges) {
      for (const g of list) {
        if (!g.locked) continue;
        const c = C.groupCenter(g, G.poseOf(g));
        const s = this.toScreen(c.x, c.y);
        if (s.x < -20 || s.y < -20 || s.x > this.w + 20 || s.y > this.h + 20) continue;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.beginPath(); ctx.arc(s.x, s.y, 11, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('🔒', s.x, s.y + 1);
      }
    }

    // моё перетаскивание — рисуется в том виде, над которым курсор
    const D = G.drag;
    if (D && D.overView === this) {
      for (const it of D.items) {
        const g = C.group(it.gid);
        if (!g) continue;
        const pose = G.dragPose(it, this);
        ctx.save();
        drawGroup(g, pose);
        ctx.restore();
        outline(g, pose, D.items.length > 1 || selected.has(g.id) ? '#ffd34d' : 'rgba(255,255,255,0.7)', 2.5);
      }
    }

    // рамка выделения
    if (this.rect) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const a = this.toScreen(this.rect.x0, this.rect.y0), b = this.toScreen(this.rect.x1, this.rect.y1);
      ctx.fillStyle = 'rgba(255,211,77,0.12)';
      ctx.strokeStyle = '#ffd34d';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      ctx.setLineDash([]);
    }

    // курсоры других игроков
    if (S.showCursors) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const [id, c] of C.cursors) {
        if (c.table !== this.table || now - c.ts > 10000) continue;
        const s = this.toScreen(c.x, c.y);
        ctx.fillStyle = c.color; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + 4, s.y + 15); ctx.lineTo(s.x + 7.5, s.y + 9.5); ctx.lineTo(s.x + 14, s.y + 9);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        if (S.showPlayerNames) {
          ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
          const tw = ctx.measureText(c.name).width;
          ctx.fillStyle = c.color;
          ctx.fillRect(s.x + 12, s.y + 14, tw + 10, 18);
          ctx.fillStyle = '#111';
          ctx.fillText(c.name, s.x + 17, s.y + 17);
        }
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
}
