// Pure image complexity analyzer and smart gameplay randomizer for puzzle creation.
// Works on raw RGBA pixel buffers so it runs both in Chromium Canvas and Node unit tests.

export const RANDOM_INTENSITIES = {
  chill: {
    id: 'chill',
    name: 'Chill',
    desc: 'Smaller counts, gentler cuts, rare rotation, tidy start',
    min: 80,
    max: 300,
    chaosRange: [0, 1.5],
    rotChance: 0.15,
    flipChance: 0.0,
    boxChance: 0.15,
    orderRange: [55, 100],
    squareChance: 0.0,
    rulePool: ['all', 'assisted', 'normal'],
  },
  balanced: {
    id: 'balanced',
    name: 'Balanced',
    desc: 'Wide piece variety, mixed cuts, occasional rotation, flip or box start',
    min: 150,
    max: 700,
    chaosRange: [0, 2.5],
    rotChance: 0.45,
    flipChance: 0.22,
    boxChance: 0.30,
    orderRange: [20, 95],
    squareChance: 0.06,
    rulePool: ['normal', 'assisted', 'normal', 'fair', 'all'],
  },
  spicy: {
    id: 'spicy',
    name: 'Spicy',
    desc: 'Larger puzzles, wilder cuts, frequent rotation, face-down and messy starts',
    min: 300,
    max: 1100,
    chaosRange: [0.5, 3.5],
    rotChance: 0.78,
    flipChance: 0.48,
    boxChance: 0.45,
    orderRange: [0, 60],
    squareChance: 0.14,
    rulePool: ['fair', 'normal', 'fair', 'assisted'],
  },
};

/**
 * Analyze an RGBA image buffer for flat/solid-colour areas, colour richness, and detail density.
 * Recommended input size: ~160..240 px on the longest side (runs in a few milliseconds).
 */
export function analyzeImageData(rgba, width, height) {
  const w = Math.max(1, width | 0);
  const h = Math.max(1, height | 0);
  const block = Math.max(2, Math.min(4, Math.floor(Math.min(w, h) / 16) || 2));
  const bxCount = Math.max(1, Math.floor(w / block));
  const byCount = Math.max(1, Math.floor(h / block));
  const nBlocks = bxCount * byCount;

  const meanR = new Float32Array(nBlocks);
  const meanG = new Float32Array(nBlocks);
  const meanB = new Float32Array(nBlocks);
  const devArr = new Float32Array(nBlocks);

  // 8x8x8 quantized RGB histogram (512 bins) for colour entropy and dominant colour share
  const hist = new Uint32Array(512);
  let totalPixels = 0;

  for (let by = 0; by < byCount; by++) {
    const y0 = by * block;
    for (let bx = 0; bx < bxCount; bx++) {
      const x0 = bx * block;
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      for (let dy = 0; dy < block; dy++) {
        let idx = ((y0 + dy) * w + x0) * 4;
        for (let dx = 0; dx < block; dx++) {
          const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
          sr += r; sg += g; sb += b; cnt++;
          hist[((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5)]++;
          totalPixels++;
          idx += 4;
        }
      }
      const mr = sr / cnt, mg = sg / cnt, mb = sb / cnt;
      let mad = 0;
      for (let dy = 0; dy < block; dy++) {
        let idx = ((y0 + dy) * w + x0) * 4;
        for (let dx = 0; dx < block; dx++) {
          mad += Math.abs(rgba[idx] - mr) + Math.abs(rgba[idx + 1] - mg) + Math.abs(rgba[idx + 2] - mb);
          idx += 4;
        }
      }
      const bi = by * bxCount + bx;
      meanR[bi] = mr;
      meanG[bi] = mg;
      meanB[bi] = mb;
      devArr[bi] = mad / (cnt * 3); // average per-channel MAD inside block
    }
  }

  let flatBlocks = 0;
  let detailBlocks = 0;
  for (let by = 0; by < byCount; by++) {
    for (let bx = 0; bx < bxCount; bx++) {
      const bi = by * bxCount + bx;
      const mr = meanR[bi], mg = meanG[bi], mb = meanB[bi];
      let maxDiff = 0;
      if (bx > 0) {
        const j = bi - 1;
        maxDiff = Math.max(maxDiff, (Math.abs(mr - meanR[j]) + Math.abs(mg - meanG[j]) + Math.abs(mb - meanB[j])) / 3);
      }
      if (bx + 1 < bxCount) {
        const j = bi + 1;
        maxDiff = Math.max(maxDiff, (Math.abs(mr - meanR[j]) + Math.abs(mg - meanG[j]) + Math.abs(mb - meanB[j])) / 3);
      }
      if (by > 0) {
        const j = bi - bxCount;
        maxDiff = Math.max(maxDiff, (Math.abs(mr - meanR[j]) + Math.abs(mg - meanG[j]) + Math.abs(mb - meanB[j])) / 3);
      }
      if (by + 1 < byCount) {
        const j = bi + bxCount;
        maxDiff = Math.max(maxDiff, (Math.abs(mr - meanR[j]) + Math.abs(mg - meanG[j]) + Math.abs(mb - meanB[j])) / 3);
      }
      const dev = devArr[bi];
      if (dev < 6.5 && maxDiff < 9.5) flatBlocks++;
      if (dev >= 12 || maxDiff >= 20) detailBlocks++;
    }
  }

  let entropy = 0;
  let maxBin = 0;
  const invTotal = totalPixels > 0 ? 1 / totalPixels : 0;
  for (let i = 0; i < 512; i++) {
    const c = hist[i];
    if (!c) continue;
    if (c > maxBin) maxBin = c;
    const p = c * invTotal;
    entropy -= p * Math.log2(p);
  }

  const flatRatio = flatBlocks / nBlocks;
  const detailRatio = detailBlocks / nBlocks;
  const dominantColorRatio = maxBin * invTotal;
  const colorRichness = Math.max(0, Math.min(1, entropy / 7.0));

  // Combined uniformity metric: catches both huge solid backgrounds and smooth low-detail expanses.
  const uniformity = Math.max(flatRatio, dominantColorRatio * 0.92);

  // Recommended upper piece limit so flat/solid regions never turn into tedious identical pieces.
  let rawCap = 2500;
  if (uniformity > 0.12) {
    const t = Math.min(1, (uniformity - 0.12) / 0.88);
    rawCap = 60 + 2440 * Math.pow(1 - t, 3.8);
  }
  const colorScale = 0.72 + 0.28 * colorRichness;
  const recommendedMax = Math.max(40, Math.min(2500, Math.round((rawCap * colorScale) / 10) * 10));

  // Friendly 0..100 detail score for UI display
  const richness = Math.round(Math.max(0, Math.min(100, (1 - uniformity) * 65 + colorRichness * 20 + detailRatio * 15)));
  const flatPct = Math.round(flatRatio * 100);
  const dominantPct = Math.round(dominantColorRatio * 100);

  let rating = 'balanced';
  let label = 'Balanced detail';
  if (uniformity >= 0.45) {
    rating = 'warn';
    label = 'Lots of solid colour';
  } else if (uniformity >= 0.26) {
    rating = 'mid';
    label = 'Some flat areas';
  } else if (richness >= 68) {
    rating = 'rich';
    label = 'Rich detail';
  }

  return {
    flatRatio,
    detailRatio,
    dominantColorRatio,
    colorRichness,
    uniformity,
    flatPct,
    dominantPct,
    richness,
    recommendedMax,
    rating,
    label,
  };
}

/**
 * Roll a complete, image-aware puzzle setup.
 * Respects per-category toggles so the user can lock any dimension they want to control manually.
 */
export function rollSmartPuzzle(cfg, analysis = null, rng = Math.random) {
  const preset = RANDOM_INTENSITIES[cfg.intensity] || RANDOM_INTENSITIES.balanced;
  const lo0 = Math.max(2, Math.min(5000, Math.round(Math.min(cfg.min, cfg.max)) || preset.min));
  const hi0 = Math.max(lo0, Math.min(5000, Math.round(Math.max(cfg.min, cfg.max)) || preset.max));
  const smart = cfg.smartBalance !== false && !!analysis;
  const flatness = smart ? analysis.uniformity : 0;

  const out = {};

  // 1. Piece count
  if (cfg.rollCount !== false) {
    let effHi = hi0;
    let capped = false;
    if (smart && analysis.recommendedMax < hi0) {
      effHi = Math.max(lo0, analysis.recommendedMax);
      capped = true;
    }
    // Bias distribution gently lower when the image has notable flat expanses
    const u = rng();
    const bias = smart && flatness > 0.25 ? 1 + (flatness - 0.25) * 1.4 : 1;
    const t = Math.pow(u, bias);
    const raw = Math.floor(lo0 + t * (effHi - lo0 + 1));
    out.target = Math.max(lo0, Math.min(effHi, raw));
    out.effectiveMax = effHi;
    out.wasCapped = capped;
  }

  // 2. Cut style (chaos + optional square no-tabs)
  if (cfg.rollCut !== false) {
    let [cMin, cMax] = preset.chaosRange;
    let sqChance = preset.squareChance;
    if (smart && flatness >= 0.35) {
      // On flat images, square no-tab pieces are miserable, while moderate organic tabs (0.5..2.0)
      // actually give unique shapes that make solid areas much more enjoyable to assemble!
      sqChance = 0;
      cMin = Math.max(0.5, cMin);
      cMax = Math.min(2.25, Math.max(cMin + 0.5, cMax));
    }
    const isSquare = sqChance > 0 && rng() < sqChance;
    out.square = isSquare;
    if (isSquare) {
      out.chaos = 0;
    } else {
      const steps = Math.max(1, Math.round((cMax - cMin) / 0.25));
      out.chaos = Number((cMin + Math.floor(rng() * (steps + 1)) * 0.25).toFixed(2));
    }
  }

  // 3. Rotation
  if (cfg.rollRotation !== false) {
    let p = preset.rotChance;
    if (smart && flatness >= 0.45 && (out.target || hi0) > 250) p *= 0.5;
    out.rotation = rng() < p;
  }

  // 4. Face-down pieces
  if (cfg.rollFlip !== false) {
    let p = preset.flipChance;
    if (smart && flatness >= 0.5) p *= 0.5;
    out.flip = cfg.hasBackImage ? true : rng() < p;
  }

  // 5. Layout / Box mode
  if (cfg.rollLayout !== false) {
    out.box = rng() < preset.boxChance;
    const [oMin, oMax] = preset.orderRange;
    out.order = Math.round(oMin + rng() * (oMax - oMin));
  }

  // 6. Optional helpers/rules preset
  if (cfg.rollRules) {
    const pool = preset.rulePool || ['normal', 'assisted', 'all'];
    out.rulePreset = pool[Math.floor(rng() * pool.length)];
  }

  return out;
}
