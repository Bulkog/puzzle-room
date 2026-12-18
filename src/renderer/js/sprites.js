// Пути кусочков и готовые картинки-спрайты (упакованы в большие атласы)

const ATLAS = 4096;

export function piecePath(p) {
  const o = p.outline;
  const path = new Path2D();
  path.moveTo(o[0], o[1]);
  for (let i = 2; i + 5 < o.length + 1; i += 6) {
    path.bezierCurveTo(o[i], o[i + 1], o[i + 2], o[i + 3], o[i + 4], o[i + 5]);
  }
  path.closePath();
  return path;
}

/**
 * Готовит спрайты всех кусочков.
 * @returns {Promise<{paths:Path2D[], sprites:Array, scale:number, atlases:HTMLCanvasElement[]}>}
 */
export async function buildSprites(geo, image, onProgress) {
  const paths = geo.pieces.map(piecePath);
  const size = Math.min(geo.pw, geo.ph);
  const pad = Math.ceil(size * 0.06) + 4;
  // масштаб спрайтов: не больше 1:1 с картинкой и не слишком много памяти
  const area = geo.width * geo.height * 2.4;
  const budget = 120e6; // пикселей атласов
  const scale = Math.min(1, Math.sqrt(budget / area));

  const atlases = [];
  let atlas = null, actx = null, cx = 0, cy = 0, rowH = 0;
  const newAtlas = () => {
    atlas = document.createElement('canvas');
    atlas.width = ATLAS; atlas.height = ATLAS;
    actx = atlas.getContext('2d');
    atlases.push(atlas);
    cx = 0; cy = 0; rowH = 0;
  };
  newAtlas();

  const lw = Math.max(1, size * 0.012);
  const sprites = new Array(geo.pieces.length);
  const t0 = performance.now();
  for (let i = 0; i < geo.pieces.length; i++) {
    const p = geo.pieces[i];
    const ox = p.bbox.x0 - pad, oy = p.bbox.y0 - pad;
    const w = p.bbox.x1 - p.bbox.x0 + pad * 2, h = p.bbox.y1 - p.bbox.y0 + pad * 2;
    const sw = Math.ceil(w * scale), sh = Math.ceil(h * scale);
    if (cx + sw > ATLAS) { cx = 0; cy += rowH + 1; rowH = 0; }
    if (cy + sh > ATLAS) newAtlas();
    const sx = cx, sy = cy;
    cx += sw + 1; rowH = Math.max(rowH, sh);

    const g = actx;
    g.save();
    g.beginPath(); g.rect(sx, sy, sw, sh); g.clip();
    g.setTransform(scale, 0, 0, scale, sx - ox * scale, sy - oy * scale);
    const path = paths[i];
    // мягкая тень под кусочком
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.5)';
    g.shadowBlur = Math.max(2, size * 0.035) * scale;
    g.shadowOffsetX = size * 0.012 * scale;
    g.shadowOffsetY = size * 0.02 * scale;
    g.fillStyle = '#333';
    g.fill(path);
    g.restore();
    // картинка
    g.save();
    g.clip(path);
    {
      const x0 = Math.max(0, Math.floor(p.bbox.x0) - 1), y0 = Math.max(0, Math.floor(p.bbox.y0) - 1);
      const x1 = Math.min(geo.width, Math.ceil(p.bbox.x1) + 1), y1 = Math.min(geo.height, Math.ceil(p.bbox.y1) + 1);
      g.drawImage(image, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    }
    // объём: светлая грань сверху-слева, тёмная снизу-справа
    g.lineWidth = lw * 2.2;
    g.translate(lw * 0.9, lw * 0.9);
    g.strokeStyle = 'rgba(255,255,255,0.32)';
    g.stroke(path);
    g.translate(-lw * 1.8, -lw * 1.8);
    g.strokeStyle = 'rgba(0,0,0,0.38)';
    g.stroke(path);
    g.restore();
    g.lineWidth = lw * 0.7;
    g.strokeStyle = 'rgba(0,0,0,0.35)';
    g.stroke(path);
    g.restore();
    g.setTransform(1, 0, 0, 1, 0, 0);

    sprites[i] = { atlas: atlases.length - 1, sx, sy, sw, sh, ox, oy, w, h };
    if (i % 40 === 39) {
      onProgress?.((i + 1) / geo.pieces.length);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  onProgress?.(1);
  console.log(`sprites: ${geo.pieces.length} pcs, ${atlases.length} atlas, scale ${scale.toFixed(2)}, ${(performance.now() - t0) | 0} ms`);
  return { paths, sprites, scale, atlases, lw };
}

// Рубашка кусочка (обратная сторона) — картонная текстура
let backPattern = null;
export function backFill(ctx) {
  if (!backPattern) {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#c9b48f'; g.fillRect(0, 0, 128, 128);
    const img = g.getImageData(0, 0, 128, 128);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = (Math.random() - 0.5) * 26;
      img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n * 0.8;
    }
    g.putImageData(img, 0, 0);
    g.strokeStyle = 'rgba(120,95,60,0.18)';
    for (let i = 0; i < 30; i++) {
      g.beginPath(); const y = Math.random() * 128;
      g.moveTo(0, y); g.lineTo(128, y + (Math.random() - 0.5) * 10); g.stroke();
    }
    backPattern = c;
  }
  return ctx.createPattern(backPattern, 'repeat');
}
