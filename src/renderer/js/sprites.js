// Пути кусочков и готовые картинки-спрайты (упакованы в атласы, с уменьшенными копиями для отдаления)

const ATLAS = 4096;
// зазор между кусочками в атласе и выравнивание по 8 пикселей: на уменьшенных копиях (до 1/8)
// соседние кусочки не «подтекают» друг в друга тонкими полосками по краю
const GAP = 24;
const ALIGN = 8;
const up8 = (v) => Math.ceil(v / ALIGN) * ALIGN;
const BUDGET = { high: 170e6, medium: 85e6, low: 36e6 };

export function piecePath(p) {
  const o = p.outline;
  const path = new Path2D();
  path.moveTo(o[0], o[1]);
  for (let i = 2; i < o.length; i += 6) path.bezierCurveTo(o[i], o[i + 1], o[i + 2], o[i + 3], o[i + 4], o[i + 5]);
  path.closePath();
  return path;
}

/**
 * opts: { pieceShadow, pieceBevel, lightAngle, outline, quality, mipmaps }
 */
export async function buildSprites(geo, image, opts, onProgress) {
  const paths = geo.pieces.map(piecePath);
  const size = Math.min(geo.pw, geo.ph);
  const pad = Math.ceil(size * 0.07) + 4;
  const area = geo.width * geo.height * 2.4;
  const scale = Math.min(1, Math.sqrt((BUDGET[opts.quality] || BUDGET.high) / area));

  // направление на источник света (0 - сверху, 90 - справа)
  const a = ((opts.lightAngle ?? 315) * Math.PI) / 180;
  const lx = Math.sin(a), ly = -Math.cos(a);
  const bevel = opts.pieceBevel ?? 0.6, shadow = opts.pieceShadow ?? 0.55, outline = opts.outline ?? 0.35;
  const seamStyle = opts.seamStyle || 'classic';
  // «честный свет»: объём без направления - при повороте кусочка по блику не понять, как он повёрнут
  const fair = !!opts.fairLight;

  const atlases = [], backAtlases = [];
  const wantBacks = !!opts.backs;
  let actx = null, bctx = null, cx = 0, cy = 0, rowH = 0;
  const newAtlas = () => {
    const c = document.createElement('canvas');
    c.width = ATLAS; c.height = ATLAS;
    actx = c.getContext('2d');
    atlases.push(c);
    if (wantBacks) {
      const b = document.createElement('canvas');
      b.width = ATLAS; b.height = ATLAS;
      bctx = b.getContext('2d');
      backAtlases.push(b);
    }
    cx = 0; cy = 0; rowH = 0;
  };
  newAtlas();

  const lw = Math.max(0.8, size * 0.014);
  const sprites = new Array(geo.pieces.length);
  const t0 = performance.now();
  // рисует один кусочек (лицо или рубашку) в атлас
  const paint = (g, p, path, sx, sy, sw, sh, ox, oy, back) => {
    g.save();
    g.beginPath(); g.rect(sx, sy, sw, sh); g.clip();
    g.setTransform(scale, 0, 0, scale, sx - ox * scale, sy - oy * scale);
    if (shadow > 0) {
      g.save();
      g.shadowColor = `rgba(0,0,0,${0.55 * shadow})`;
      g.shadowBlur = Math.max(1.5, size * 0.04) * scale;
      g.shadowOffsetX = fair ? 0 : -lx * size * 0.022 * scale;
      g.shadowOffsetY = fair ? 0 : -ly * size * 0.022 * scale;
      g.fillStyle = '#000';
      g.fill(path);
      g.restore();
    }
    g.save();
    g.clip(path);
    if (back && opts.backImage) {
      // двусторонний пазл: на обороте вторая картинка, зеркально (как у настоящего кусочка)
      const W = geo.width;
      const x0 = Math.max(0, Math.floor(p.bbox.x0) - 1), y0 = Math.max(0, Math.floor(p.bbox.y0) - 1);
      const x1 = Math.min(W, Math.ceil(p.bbox.x1) + 1), y1 = Math.min(geo.height, Math.ceil(p.bbox.y1) + 1);
      g.save();
      g.translate(W, 0); g.scale(-1, 1);
      g.drawImage(opts.backImage, W - x1, y0, x1 - x0, y1 - y0, W - x1, y0, x1 - x0, y1 - y0);
      g.restore();
    } else if (back) {
      g.fillStyle = backFill(g, opts.backColor || '#cdb48c', opts.backPattern || 'cardboard');
      g.fillRect(p.bbox.x0 - 2, p.bbox.y0 - 2, p.bbox.x1 - p.bbox.x0 + 4, p.bbox.y1 - p.bbox.y0 + 4);
    } else {
      const x0 = Math.max(0, Math.floor(p.bbox.x0) - 1), y0 = Math.max(0, Math.floor(p.bbox.y0) - 1);
      const x1 = Math.min(geo.width, Math.ceil(p.bbox.x1) + 1), y1 = Math.min(geo.height, Math.ceil(p.bbox.y1) + 1);
      g.drawImage(image, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    }
    if (bevel > 0 && (seamStyle === 'groove' || (seamStyle === 'classic' && fair) || (seamStyle === 'cardboard' && fair))) {
      const m = seamStyle === 'cardboard' ? 1.35 : 1;
      g.lineWidth = lw * (seamStyle === 'groove' ? 2.6 : 3.2);
      g.strokeStyle = `rgba(0,0,0,${Math.min(0.85, 0.38 * bevel * m)})`;
      g.stroke(path);
      g.lineWidth = lw * 1.3;
      g.strokeStyle = `rgba(255,255,255,${Math.min(0.55, (seamStyle === 'groove' ? 0.16 : 0.3) * bevel * m)})`;
      g.stroke(path);
    } else if (bevel > 0 && (seamStyle === 'classic' || seamStyle === 'cardboard')) {
      const m = seamStyle === 'cardboard' ? 1.4 : 1;
      g.lineWidth = lw * (seamStyle === 'cardboard' ? 3.0 : 2.4);
      g.translate(-lx * lw, -ly * lw);
      g.strokeStyle = `rgba(255,255,255,${Math.min(0.8, 0.5 * bevel * m)})`;
      g.stroke(path);
      g.translate(lx * lw * 2, ly * lw * 2);
      g.strokeStyle = `rgba(0,0,0,${Math.min(0.85, 0.55 * bevel * m)})`;
      g.stroke(path);
    }
    g.restore();
    if ((outline > 0 && seamStyle !== 'seamless') || back) {
      g.lineWidth = lw * (seamStyle === 'reaggie' ? 0.45 : 0.6);
      g.strokeStyle = back && !opts.backImage
        ? 'rgba(60,45,25,0.55)'
        : seamStyle === 'reaggie'
          ? `rgba(60,60,60,${0.55 * outline})`
          : `rgba(0,0,0,${0.8 * outline})`;
      g.stroke(path);
    }
    g.restore();
  };
  for (let i = 0; i < geo.pieces.length; i++) {
    const p = geo.pieces[i];
    const ox = p.bbox.x0 - pad, oy = p.bbox.y0 - pad;
    const w0 = p.bbox.x1 - p.bbox.x0 + pad * 2, h0 = p.bbox.y1 - p.bbox.y0 + pad * 2;
    const sw = up8(Math.ceil(w0 * scale)), sh = up8(Math.ceil(h0 * scale));
    const w = sw / scale, h = sh / scale; // мировой размер ровно под пиксели атласа - без растяжения
    if (cx + sw > ATLAS) { cx = 0; cy = up8(cy + rowH + GAP); rowH = 0; }
    if (cy + sh > ATLAS) newAtlas();
    const sx = cx, sy = cy;
    cx = up8(cx + sw + GAP); rowH = Math.max(rowH, sh);
    paint(actx, p, paths[i], sx, sy, sw, sh, ox, oy, false);
    if (wantBacks) paint(bctx, p, paths[i], sx, sy, sw, sh, ox, oy, true);
    sprites[i] = { atlas: atlases.length - 1, sx, sy, sw, sh, ox, oy, w, h };
    if (i % 60 === 59) {
      onProgress?.((i + 1) / geo.pieces.length * (opts.mipmaps ? 0.85 : 1));
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  // уменьшенные копии - чтобы при отдалении кусочки выглядели чисто, без ряби
  const mips = async (base) => {
    const levels = [base];
    if (opts.mipmaps === false) return levels;
    let prev = base;
    for (let L = 1; L <= 3; L++) {
      const next = prev.map((src) => {
        const c = document.createElement('canvas');
        c.width = src.width / 2; c.height = src.height / 2;
        const g = c.getContext('2d');
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.drawImage(src, 0, 0, c.width, c.height);
        return c;
      });
      levels.push(next);
      prev = next;
      await new Promise((r) => setTimeout(r, 0));
    }
    return levels;
  };
  const levels = await mips(atlases);
  onProgress?.(0.95);
  const backLevels = wantBacks ? await mips(backAtlases) : null;
  onProgress?.(1);
  console.log(`sprites: ${geo.pieces.length} pcs, ${atlases.length} atlas, scale ${scale.toFixed(2)}, ${(performance.now() - t0) | 0} ms`);
  return { paths, sprites, scale, levels, backLevels, atlases, lw };
}

// Piece back tile generator (256x256 crisp tile shared by Canvas 2D and WebGL2)
const backCache = new Map();
export function backTileCanvas(color, pattern) {
  const key = color + ':' + pattern;
  let tile = backCache.get(key);
  if (!tile) {
    const S = 256;
    const c = document.createElement('canvas'); c.width = c.height = S;
    const g = c.getContext('2d');
    g.fillStyle = color; g.fillRect(0, 0, S, S);
    if (pattern === 'cardboard') {
      const img = g.getImageData(0, 0, S, S);
      for (let i = 0; i < img.data.length; i += 4) {
        const n = (Math.random() - 0.5) * 20;
        img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n * 0.8;
      }
      g.putImageData(img, 0, 0);
      g.strokeStyle = 'rgba(90,70,40,0.14)';
      g.lineWidth = 1.2;
      for (let i = 0; i < 48; i++) {
        g.beginPath();
        const y = Math.random() * S;
        g.moveTo(0, y);
        g.lineTo(S, y + (Math.random() - 0.5) * 14);
        g.stroke();
      }
    } else if (pattern === 'dots') {
      g.fillStyle = 'rgba(0,0,0,0.12)';
      for (let y = 16; y < S; y += 32) {
        for (let x = ((y / 32) | 0) % 2 ? 32 : 16; x < S; x += 32) {
          g.beginPath(); g.arc(x, y, 5.5, 0, Math.PI * 2); g.fill();
        }
      }
    } else if (pattern === 'stripes') {
      g.strokeStyle = 'rgba(0,0,0,0.1)'; g.lineWidth = 14;
      for (let k = -S; k < S * 2; k += 42.666) { g.beginPath(); g.moveTo(k, 0); g.lineTo(k + S, S); g.stroke(); }
    } else if (pattern === 'logo') {
      const piece = new Path2D('M30 18h10a8 8 0 1 1 14 0h10v12a8 8 0 1 0 0 14v12H54a8 8 0 1 1-14 0H30V44a8 8 0 1 0 0-14z');
      g.fillStyle = 'rgba(0,0,0,0.12)';
      for (const [cx, cy] of [[64, 64], [192, 192]]) {
        g.save();
        g.translate(cx, cy);
        g.scale(1.05, 1.05);
        g.translate(-47, -37);
        g.fill(piece);
        g.restore();
      }
    }
    tile = c;
    backCache.set(key, tile);
  }
  return tile;
}

export function backFill(ctx, color, pattern) {
  return ctx.createPattern(backTileCanvas(color, pattern), 'repeat');
}
