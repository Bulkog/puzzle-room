// Uniform 2D Spatial Hash Grid with zero-allocation 32-bit integer cell keys.
// Provides O(1) point and rectangle candidate queries per table.

function cellKey(cx, cy) {
  return ((cx + 32768) << 16) | ((cy + 32768) & 0xffff);
}

export class SpatialHashGrid {
  constructor(cellSize = 128) {
    this.cellSize = Math.max(32, cellSize);
    this.invCell = 1 / this.cellSize;
    this.cells = new Map();
    this.version = -1;
  }

  clear() {
    this.cells.clear();
  }

  /**
   * Rebuilds the grid from `groups` (expected in ascending Z order so candidates
   * stored in each bucket are already sorted ascending by Z).
   */
  rebuild(groups, getBox, version = 0) {
    this.cells.clear();
    this.version = version;
    const inv = this.invCell;
    const cells = this.cells;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const b = getBox(g);
      if (!b) continue;
      const x0 = Math.floor(b.x0 * inv);
      const x1 = Math.floor(b.x1 * inv);
      const y0 = Math.floor(b.y0 * inv);
      const y1 = Math.floor(b.y1 * inv);
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const k = cellKey(cx, cy);
          let bucket = cells.get(k);
          if (!bucket) {
            bucket = [];
            cells.set(k, bucket);
          }
          bucket.push(g);
        }
      }
    }
  }

  /**
   * Returns candidate groups in the cell containing (wx, wy) in ascending Z order
   * (iterate backwards for topmost-first hit-testing).
   */
  queryPoint(wx, wy) {
    const cx = Math.floor(wx * this.invCell);
    const cy = Math.floor(wy * this.invCell);
    return this.cells.get(cellKey(cx, cy)) || null;
  }

  /**
   * Returns a deduplicated Set of candidate groups overlapping [x0, x1] x [y0, y1].
   */
  queryRect(x0, y0, x1, y1) {
    const inv = this.invCell;
    const cx0 = Math.floor(Math.min(x0, x1) * inv);
    const cx1 = Math.floor(Math.max(x0, x1) * inv);
    const cy0 = Math.floor(Math.min(y0, y1) * inv);
    const cy1 = Math.floor(Math.max(y0, y1) * inv);
    const out = new Set();
    const cells = this.cells;
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const bucket = cells.get(cellKey(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) out.add(bucket[i]);
      }
    }
    return out;
  }
}
