// Cubic-to-quadratic Bezier curve packer and analytic JS hit-testing.
// Pure ESM, zero dependencies, no JIT/codegen reliance.

const CURVE_STRIDE = 8; // [p0x, p0y, p1x, p1y, p2x, p2y, cMinY, cMaxY]
const RANGE_STRIDE = 8; // [startCurve, curveCount, isBorder, 0, minX, maxX, minY, maxY]

export { CURVE_STRIDE, RANGE_STRIDE };

/**
 * Checks whether cubic control points (cp1, cp2) are collinear with segment (p0, p3).
 */
function isStraightCubic(x0, y0, cp1x, cp1y, cp2x, cp2y, x3, y3) {
  const dx = x3 - x0, dy = y3 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return true;
  const c1 = (cp1x - x0) * dy - (cp1y - y0) * dx;
  const c2 = (cp2x - x0) * dy - (cp2y - y0) * dx;
  const epsSq = 1e-6 * lenSq;
  return c1 * c1 <= epsSq && c2 * c2 <= epsSq;
}

/**
 * In-place insertion sort of curve slices [start, start + count) ascending by cMinY (offset 6).
 */
function sortPieceCurves(curves, start, count) {
  for (let i = 1; i < count; i++) {
    const base = (start + i) * CURVE_STRIDE;
    const k0 = curves[base], k1 = curves[base + 1], k2 = curves[base + 2], k3 = curves[base + 3];
    const k4 = curves[base + 4], k5 = curves[base + 5], k6 = curves[base + 6], k7 = curves[base + 7];
    let j = i - 1;
    while (j >= 0 && curves[(start + j) * CURVE_STRIDE + 6] > k6) {
      const src = (start + j) * CURVE_STRIDE;
      const dst = src + CURVE_STRIDE;
      curves[dst] = curves[src];
      curves[dst + 1] = curves[src + 1];
      curves[dst + 2] = curves[src + 2];
      curves[dst + 3] = curves[src + 3];
      curves[dst + 4] = curves[src + 4];
      curves[dst + 5] = curves[src + 5];
      curves[dst + 6] = curves[src + 6];
      curves[dst + 7] = curves[src + 7];
      j--;
    }
    const ins = (start + j + 1) * CURVE_STRIDE;
    curves[ins] = k0; curves[ins + 1] = k1; curves[ins + 2] = k2; curves[ins + 3] = k3;
    curves[ins + 4] = k4; curves[ins + 5] = k5; curves[ins + 6] = k6; curves[ins + 7] = k7;
  }
}

/**
 * Converts every piece's cubic Bezier outline in `geo` into packed quadratic Bezier curves.
 * Each cubic splits into 2 quadratics via de Casteljau at t = 0.5 (straight segments emit 1).
 * Curves per piece are sorted ascending by cMinY for early-break raycasting.
 *
 * Returns { curves: Float32Array, ranges: Float32Array, curveCount: number, pieceCount: number }.
 */
export function buildCurveData(geo) {
  const pieceCount = geo.pieces.length;
  // Pass 1: count exact total quadratics so we allocate a single tight Float32Array.
  let totalCurves = 0;
  for (let pid = 0; pid < pieceCount; pid++) {
    const o = geo.pieces[pid].outline;
    let x0 = o[0], y0 = o[1];
    for (let i = 2; i < o.length; i += 6) {
      const cp1x = o[i], cp1y = o[i + 1], cp2x = o[i + 2], cp2y = o[i + 3], x3 = o[i + 4], y3 = o[i + 5];
      totalCurves += isStraightCubic(x0, y0, cp1x, cp1y, cp2x, cp2y, x3, y3) ? 1 : 2;
      x0 = x3; y0 = y3;
    }
  }

  const curves = new Float32Array(totalCurves * CURVE_STRIDE);
  const ranges = new Float32Array(pieceCount * RANGE_STRIDE);
  const innerBoxes = new Float32Array(pieceCount * 4); // conservative safe interior box [ix0, ix1, iy0, iy1]
  let cursor = 0;

  for (let pid = 0; pid < pieceCount; pid++) {
    const p = geo.pieces[pid];
    const o = p.outline;
    const startCurve = cursor;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

    const emitQuad = (p0x, p0y, p1x, p1y, p2x, p2y) => {
      const cMinX = p0x < p1x ? (p0x < p2x ? p0x : p2x) : (p1x < p2x ? p1x : p2x);
      const cMaxX = p0x > p1x ? (p0x > p2x ? p0x : p2x) : (p1x > p2x ? p1x : p2x);
      const cMinY = p0y < p1y ? (p0y < p2y ? p0y : p2y) : (p1y < p2y ? p1y : p2y);
      const cMaxY = p0y > p1y ? (p0y > p2y ? p0y : p2y) : (p1y > p2y ? p1y : p2y);
      if (cMinX < minX) minX = cMinX;
      if (cMaxX > maxX) maxX = cMaxX;
      if (cMinY < minY) minY = cMinY;
      if (cMaxY > maxY) maxY = cMaxY;
      const off = cursor * CURVE_STRIDE;
      curves[off] = p0x;
      curves[off + 1] = p0y;
      curves[off + 2] = p1x;
      curves[off + 3] = p1y;
      curves[off + 4] = p2x;
      curves[off + 5] = p2y;
      curves[off + 6] = cMinY;
      curves[off + 7] = cMaxY;
      cursor++;
    };

    let x0 = o[0], y0 = o[1];
    for (let i = 2; i < o.length; i += 6) {
      const cp1x = o[i], cp1y = o[i + 1], cp2x = o[i + 2], cp2y = o[i + 3], x3 = o[i + 4], y3 = o[i + 5];
      if (isStraightCubic(x0, y0, cp1x, cp1y, cp2x, cp2y, x3, y3)) {
        emitQuad(x0, y0, (x0 + x3) * 0.5, (y0 + y3) * 0.5, x3, y3);
      } else {
        // De Casteljau split at t = 0.5 -> two quadratics with exact tangent & midpoint continuity
        const m01x = (x0 + cp1x) * 0.5, m01y = (y0 + cp1y) * 0.5;
        const m12x = (cp1x + cp2x) * 0.5, m12y = (cp1y + cp2y) * 0.5;
        const m23x = (cp2x + x3) * 0.5, m23y = (cp2y + y3) * 0.5;
        const m012x = (m01x + m12x) * 0.5, m012y = (m01y + m12y) * 0.5;
        const m123x = (m12x + m23x) * 0.5, m123y = (m12y + m23y) * 0.5;
        const midx = (m012x + m123x) * 0.5, midy = (m012y + m123y) * 0.5;

        const q1x = (3 * m01x - x0 + 3 * m012x - midx) * 0.25;
        const q1y = (3 * m01y - y0 + 3 * m012y - midy) * 0.25;
        const q2x = (3 * m123x - midx + 3 * m23x - x3) * 0.25;
        const q2y = (3 * m123y - midy + 3 * m23y - y3) * 0.25;

        emitQuad(x0, y0, q1x, q1y, midx, midy);
        emitQuad(midx, midy, q2x, q2y, x3, y3);
      }
      x0 = x3; y0 = y3;
    }

    const count = cursor - startCurve;
    sortPieceCurves(curves, startCurve, count);

    const rOff = pid * RANGE_STRIDE;
    ranges[rOff] = startCurve;
    ranges[rOff + 1] = count;
    ranges[rOff + 2] = p.border ? 1 : 0;
    ranges[rOff + 3] = 0;
    ranges[rOff + 4] = minX;
    ranges[rOff + 5] = maxX;
    ranges[rOff + 6] = minY;
    ranges[rOff + 7] = maxY;

    // Compute conservative axis-aligned safe interior box containing p.center and disjoint from all curve hulls.
    // Every point inside [ix0+d, ix1-d] x [iy0+d, iy1-d] is guaranteed inside the piece and >= d away from all edges.
    const ibOff = pid * 4;
    const cx = p.center ? p.center.x : (minX + maxX) * 0.5;
    const cy = p.center ? p.center.y : (minY + maxY) * 0.5;
    let ix0 = minX, ix1 = maxX, iy0 = minY, iy1 = maxY;
    let validInner = pointInPiece({ curves, ranges }, pid, cx, cy);
    if (validInner) {
      for (let ci = startCurve; ci < cursor; ci++) {
        const off = ci * CURVE_STRIDE;
        const p0x = curves[off], p1x = curves[off + 2], p2x = curves[off + 4];
        const bx0 = p0x < p1x ? (p0x < p2x ? p0x : p2x) : (p1x < p2x ? p1x : p2x);
        const bx1 = p0x > p1x ? (p0x > p2x ? p0x : p2x) : (p1x > p2x ? p1x : p2x);
        const by0 = curves[off + 6];
        const by1 = curves[off + 7];
        if (bx1 <= ix0 || bx0 >= ix1 || by1 <= iy0 || by0 >= iy1) continue;
        let bestArea = -1, bestSide = -1;
        const h = iy1 - iy0, w = ix1 - ix0;
        if (bx1 < cx) { const a = (ix1 - bx1) * h; if (a > bestArea) { bestArea = a; bestSide = 0; } }
        if (bx0 > cx) { const a = (bx0 - ix0) * h; if (a > bestArea) { bestArea = a; bestSide = 1; } }
        if (by1 < cy) { const a = w * (iy1 - by1); if (a > bestArea) { bestArea = a; bestSide = 2; } }
        if (by0 > cy) { const a = w * (by0 - iy0); if (a > bestArea) { bestArea = a; bestSide = 3; } }
        if (bestSide === 0) ix0 = bx1;
        else if (bestSide === 1) ix1 = bx0;
        else if (bestSide === 2) iy0 = by1;
        else if (bestSide === 3) iy1 = by0;
        else { validInner = false; break; }
      }
    }
    if (validInner && ix1 > ix0 + 1 && iy1 > iy0 + 1) {
      innerBoxes[ibOff] = ix0;
      innerBoxes[ibOff + 1] = ix1;
      innerBoxes[ibOff + 2] = iy0;
      innerBoxes[ibOff + 3] = iy1;
    } else {
      innerBoxes[ibOff] = 1;
      innerBoxes[ibOff + 1] = -1;
      innerBoxes[ibOff + 2] = 1;
      innerBoxes[ibOff + 3] = -1;
    }
  }

  return { curves, ranges, innerBoxes, curveCount: cursor, pieceCount };
}

/**
 * Exact Slug/Lengyel horizontal ray-crossing point-in-piece test in image pixel coordinates.
 * Runs directly on the flat Float32Array curve buffer with zero allocations.
 */
export function pointInPiece(curveData, pid, px, py) {
  const ranges = curveData.ranges;
  const rOff = pid * RANGE_STRIDE;
  if (px < ranges[rOff + 4] || px > ranges[rOff + 5] || py < ranges[rOff + 6] || py > ranges[rOff + 7]) {
    return false;
  }
  const start = ranges[rOff];
  const end = start + ranges[rOff + 1];
  const curves = curveData.curves;
  let winding = 0;

  for (let i = start; i < end; i++) {
    const off = i * CURVE_STRIDE;
    const cMinY = curves[off + 6];
    if (cMinY > py) break;
    if (curves[off + 7] < py) continue;

    const p0x = curves[off], p0y = curves[off + 1];
    const p1x = curves[off + 2], p1y = curves[off + 3];
    const p2x = curves[off + 4], p2y = curves[off + 5];

    const maxX = p0x > p1x ? (p0x > p2x ? p0x : p2x) : (p1x > p2x ? p1x : p2x);
    if (maxX <= px) continue;
    const minX = p0x < p1x ? (p0x < p2x ? p0x : p2x) : (p1x < p2x ? p1x : p2x);
    if (minX > px) {
      winding += (p2y > py ? 1 : 0) - (p0y > py ? 1 : 0);
      continue;
    }

    const ay = p0y - py, by = p1y - py, cy = p2y - py;
    const code = (ay > 0 ? 1 : 0) | (by > 0 ? 2 : 0) | (cy > 0 ? 4 : 0);
    if (code === 0 || code === 7) continue;

    const A = ay - 2 * by + cy;
    const B = ay - by;
    const C = ay;
    let tA, tB;
    if (Math.abs(A) < 1e-5) {
      if (Math.abs(B) < 1e-7) continue;
      tA = tB = C / (2 * B);
    } else {
      const discSq = B * B - A * C;
      if (discSq < 0) continue;
      const disc = Math.sqrt(discSq);
      tA = (B - disc) / A;
      tB = (B + disc) / A;
    }
    const ax = p0x - px, bx = p1x - px, cx = p2x - px;
    const Ax = ax - 2 * bx + cx;
    const Bx2 = 2 * (ax - bx);
    if ((0x2e >>> code) & 1) {
      const x1 = (Ax * tA - Bx2) * tA + ax;
      if (x1 > 0) winding -= 1;
    }
    if ((0x74 >>> code) & 1) {
      const x2 = (Ax * tB - Bx2) * tB + ax;
      if (x2 > 0) winding += 1;
    }
  }
  return winding !== 0;
}
