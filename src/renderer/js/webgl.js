// Shared WebGL2 Analytic Quadratic Bezier Piece Renderer.
// Renders all pieces directly from the single source image texture (+ optional back image)
// using packed RGBA32F quadratic Bezier curve textures, Slug/Lengyel winding raycast,
// and exact Cardano quadratic Bezier distance for AA, bevels, fairLight, outlines, and shadows.

import { backTileCanvas } from './sprites.js';

const CURVES_TEX_W = 2048;
const RANGES_TEX_W = 1024;
const INSTANCE_FLOATS = 20; // 5 x vec4

/**
 * Computes a 6-float affine UV transform [a, b, c, d, e, f] mapping puzzle UV (u, v) in [0,1]^2
 * to source image UV (imgU, imgV), supporting mirror (for physical two-sided backs),
 * 90-degree quarter-turn rotation, and fit modes ('stretch' | 'crop' | 'pad').
 */
export function computeFaceTransform(srcW, srcH, dstW, dstH, { fit = 'stretch', rot = 0, mirror = true } = {}) {
  const r = ((rot % 4) + 4) % 4;
  // Base transform: center around (0.5, 0.5)
  // Step 1: optional horizontal mirror in puzzle UV: u' = mirror ? (1 - u) : u
  let a = mirror ? -1 : 1, b = 0, c = mirror ? 0.5 : -0.5;
  let d = 0, e = 1, f = -0.5;

  // Step 2: aspect fit in centered space [-0.5, 0.5]^2
  const effSrcW = r % 2 === 1 ? srcH : srcW;
  const effSrcH = r % 2 === 1 ? srcW : srcH;
  const srcAspect = effSrcW / Math.max(1, effSrcH);
  const dstAspect = dstW / Math.max(1, dstH);
  let sx = 1, sy = 1;
  if (fit === 'crop') {
    if (srcAspect > dstAspect) sx = dstAspect / srcAspect;
    else sy = srcAspect / dstAspect;
  } else if (fit === 'pad') {
    if (srcAspect > dstAspect) sy = srcAspect / dstAspect;
    else sx = dstAspect / srcAspect;
  }
  a *= sx; b *= sx; c *= sx;
  d *= sy; e *= sy; f *= sy;

  // Step 3: quarter-turn rotation in UV space around (0, 0)
  const RC = [1, 0, -1, 0][r];
  const RS = [0, 1, 0, -1][r];
  const na = RC * a - RS * d;
  const nb = RC * b - RS * e;
  const nc = RC * c - RS * f + 0.5;
  const nd = RS * a + RC * d;
  const ne = RS * b + RC * e;
  const nf = RS * c + RC * f + 0.5;

  return { xf: [na, nb, nc, nd, ne, nf], pad: fit === 'pad' ? 1 : 0 };
}

function parseColorRGBA(str, alpha = 1) {
  if (!str) return [1, 1, 1, alpha];
  if (str[0] === '#') {
    let h = str.slice(1);
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const r = parseInt(h.slice(0, 2), 16) / 255;
    const g = parseInt(h.slice(2, 4), 16) / 255;
    const b = parseInt(h.slice(4, 6), 16) / 255;
    return [r, g, b, alpha];
  }
  const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(str);
  if (m) return [+m[1] / 255, +m[2] / 255, +m[3] / 255, m[4] !== undefined ? +m[4] * alpha : alpha];
  return [1, 1, 1, alpha];
}

// ============================================================
// GLSL Shaders (WebGL2 / GLSL ES 3.00)
// ============================================================

const COMMON_CURVE_HELPERS = /* glsl */ `
// Power-of-two bitmask fetch (avoids costly integer div/mod per curve on GPU)
vec4 fetchCurve(int idx) {
  return texelFetch(uCurvesTex, ivec2(idx & 2047, idx >> 11), 0);
}

// Exact Slug/Lengyel horizontal ray-crossing test
bool testInside(vec2 p, int startCurve, int endCurve) {
  int winding = 0;
  for (int i = startCurve; i < endCurve; i++) {
    vec4 t0 = fetchCurve(i * 2);
    vec4 t1 = fetchCurve(i * 2 + 1);
    if (t1.z > p.y) break;
    if (t1.w < p.y) continue;

    vec2 p0 = t0.xy, p1 = t0.zw, p2 = t1.xy;
    if (max(p0.x, max(p1.x, p2.x)) <= p.x) continue;
    if (min(p0.x, min(p1.x, p2.x)) > p.x) {
      winding += int(p2.y > p.y) - int(p0.y > p.y);
      continue;
    }

    vec2 a = p0 - p, b = p1 - p, c = p2 - p;
    uint code = uint(a.y > 0.0) | (uint(b.y > 0.0) << 1u) | (uint(c.y > 0.0) << 2u);
    if (code != 0u && code != 7u) {
      float A = a.y - 2.0 * b.y + c.y;
      float B = a.y - b.y;
      float C = a.y;
      float tA, tB;
      bool valid = true;
      if (abs(A) < 1e-5) {
        if (abs(B) < 1e-7) valid = false;
        else { tA = C / (2.0 * B); tB = tA; }
      } else {
        float discSq = B * B - A * C;
        if (discSq < 0.0) valid = false;
        else {
          float disc = sqrt(discSq);
          tA = (B - disc) / A;
          tB = (B + disc) / A;
        }
      }
      if (valid) {
        float Ax = a.x - 2.0 * b.x + c.x;
        float Bx2 = 2.0 * (a.x - b.x);
        if (((0x2Eu >> code) & 1u) != 0u) {
          float x1 = (Ax * tA - Bx2) * tA + a.x;
          if (x1 > 0.0) winding -= 1;
        }
        if (((0x74u >> code) & 1u) != 0u) {
          float x2 = (Ax * tB - Bx2) * tB + a.x;
          if (x2 > 0.0) winding += 1;
        }
      }
    }
  }
  return winding != 0;
}

// Exact distance^2 + vector (pos - closestPoint) to quadratic Bezier via Cardano solver
vec3 distToQuadBezier(vec2 pos, vec2 A, vec2 B, vec2 C) {
  vec2 a = B - A;
  vec2 b = A - 2.0 * B + C;
  vec2 c = a * 2.0;
  vec2 d = A - pos;
  float bb = dot(b, b);
  float aa2 = dot(a, a);
  // Scale-invariant collinearity check: avoids Float32 ULP cancellation in Cardano on straight edges
  if (bb <= 1e-5 * max(aa2, 1.0)) {
    vec2 ac = C - A;
    float t = clamp(dot(pos - A, ac) / max(dot(ac, ac), 1e-8), 0.0, 1.0);
    vec2 v = pos - (A + ac * t);
    return vec3(dot(v, v), v);
  }
  float kk = 1.0 / bb;
  float kx = kk * dot(a, b);
  float ky = kk * (2.0 * aa2 + dot(d, b)) / 3.0;
  float kz = kk * dot(d, a);
  float p = ky - kx * kx;
  float p3 = p * p * p;
  float q = kx * (2.0 * kx * kx - 3.0 * ky) + kz;
  float h = q * q + 4.0 * p3;
  if (h >= 0.0) {
    h = sqrt(h);
    vec2 x = (vec2(h, -h) - q) * 0.5;
    vec2 uv = sign(x) * pow(abs(x), vec2(1.0 / 3.0));
    float t = clamp(uv.x + uv.y - kx, 0.0, 1.0);
    vec2 v = d + (c + b * t) * t;
    return vec3(dot(v, v), -v);
  } else {
    float z = sqrt(-p);
    float ang = acos(clamp(q / (p * z * 2.0), -1.0, 1.0)) / 3.0;
    float m = cos(ang);
    float n = sin(ang) * 1.732050808;
    vec3 t = clamp(vec3(m + m, -n - m, n - m) * z - kx, 0.0, 1.0);
    vec2 v1 = d + (c + b * t.x) * t.x;
    vec2 v2 = d + (c + b * t.y) * t.y;
    vec2 v3 = d + (c + b * t.z) * t.z;
    float d1 = dot(v1, v1), d2 = dot(v2, v2), d3 = dot(v3, v3);
    vec3 best = (d1 < d2) ? vec3(d1, -v1) : vec3(d2, -v2);
    return (d3 < best.x) ? vec3(d3, -v3) : best;
  }
}

// Fast 2-segment quadratic polyline distance^2 (zero Cardano / trig / pow - ideal for soft shadows)
float distSqQuadFast(vec2 p, vec2 p0, vec2 p1, vec2 p2) {
  vec2 m = 0.25 * p0 + 0.5 * p1 + 0.25 * p2;
  vec2 e1 = m - p0;
  float t1 = clamp(dot(p - p0, e1) / max(dot(e1, e1), 1e-8), 0.0, 1.0);
  vec2 v1 = p - (p0 + e1 * t1);
  vec2 e2 = p2 - m;
  float t2 = clamp(dot(p - m, e2) / max(dot(e2, e2), 1e-8), 0.0, 1.0);
  vec2 v2 = p - (m + e2 * t2);
  return min(dot(v1, v1), dot(v2, v2));
}

// Finds minimum distance and delta vector within maxDist using exact sagitta capsule pre-reject
vec3 nearestCurve(vec2 p, int startCurve, int endCurve, float maxDist) {
  float minDist = maxDist;
  float minDistSq = maxDist * maxDist;
  vec2 bestDelta = vec2(0.0, 1.0);
  for (int i = startCurve; i < endCurve; i++) {
    vec4 t0 = fetchCurve(i * 2);
    vec4 t1 = fetchCurve(i * 2 + 1);
    if (t1.z > p.y + minDist) break;
    if (t1.w < p.y - minDist) continue;
    vec2 p0 = t0.xy, p1 = t0.zw, p2 = t1.xy;
    float minX = min(p0.x, min(p1.x, p2.x));
    float maxX = max(p0.x, max(p1.x, p2.x));
    if (p.x < minX - minDist || p.x > maxX + minDist) continue;
    vec2 e = p2 - p0;
    float tSeg = clamp(dot(p - p0, e) / max(dot(e, e), 1e-8), 0.0, 1.0);
    vec2 dSeg = p - (p0 + e * tSeg);
    float dSegSq = dot(dSeg, dSeg);
    vec2 sagV = p1 - 0.5 * (p0 + p2);
    float sagSq = dot(sagV, sagV) * 0.25;
    if (sagSq < 1e-4) {
      if (dSegSq < minDistSq) { minDistSq = dSegSq; minDist = sqrt(minDistSq); bestDelta = dSeg; }
      continue;
    }
    float bound = minDist + sqrt(sagSq);
    if (dSegSq >= bound * bound) continue;
    vec3 res = distToQuadBezier(p, p0, p1, p2);
    if (res.x < minDistSq) {
      minDistSq = res.x;
      minDist = sqrt(minDistSq);
      bestDelta = res.yz;
    }
  }
  return vec3(minDist, bestDelta);
}

// Fast single-pass inside + soft-shadow distance (no Cardano, half-res shadow pass)
float evalShadowFast(vec2 p, int startCurve, int endCurve, float maxDist, out bool inside) {
  int winding = 0;
  float minDistSq = maxDist * maxDist;
  for (int i = startCurve; i < endCurve; i++) {
    vec4 t0 = fetchCurve(i * 2);
    vec4 t1 = fetchCurve(i * 2 + 1);
    if (t1.z > p.y + maxDist) break;
    if (t1.w < p.y - maxDist) continue;

    vec2 p0 = t0.xy, p1 = t0.zw, p2 = t1.xy;
    float minX = min(p0.x, min(p1.x, p2.x));
    float maxX = max(p0.x, max(p1.x, p2.x));

    if (t1.z <= p.y && t1.w >= p.y && maxX > p.x) {
      if (minX > p.x) {
        winding += int(p2.y > p.y) - int(p0.y > p.y);
      } else {
        vec2 a = p0 - p, b = p1 - p, c = p2 - p;
        uint code = uint(a.y > 0.0) | (uint(b.y > 0.0) << 1u) | (uint(c.y > 0.0) << 2u);
        if (code != 0u && code != 7u) {
          float A = a.y - 2.0 * b.y + c.y;
          float B = a.y - b.y;
          float C = a.y;
          float tA, tB;
          bool valid = true;
          if (abs(A) < 1e-5) {
            if (abs(B) < 1e-7) valid = false;
            else { tA = C / (2.0 * B); tB = tA; }
          } else {
            float discSq = B * B - A * C;
            if (discSq < 0.0) valid = false;
            else {
              float disc = sqrt(discSq);
              tA = (B - disc) / A;
              tB = (B + disc) / A;
            }
          }
          if (valid) {
            float Ax = a.x - 2.0 * b.x + c.x;
            float Bx2 = 2.0 * (a.x - b.x);
            if (((0x2Eu >> code) & 1u) != 0u) {
              float x1 = (Ax * tA - Bx2) * tA + a.x;
              if (x1 > 0.0) winding -= 1;
            }
            if (((0x74u >> code) & 1u) != 0u) {
              float x2 = (Ax * tB - Bx2) * tB + a.x;
              if (x2 > 0.0) winding += 1;
            }
          }
        }
      }
    }

    if (p.x >= minX - maxDist && p.x <= maxX + maxDist) {
      float d2 = distSqQuadFast(p, p0, p1, p2);
      if (d2 < minDistSq) minDistSq = d2;
    }
  }
  inside = (winding != 0);
  return sqrt(minDistSq);
}

// Single-pass combined inside test + exact nearest edge distance with sagitta capsule pre-reject
vec3 evalPiece(vec2 p, int startCurve, int endCurve, float maxDist, out bool inside) {
  int winding = 0;
  float minDist = maxDist;
  float minDistSq = maxDist * maxDist;
  vec2 bestDelta = vec2(0.0, 1.0);
  for (int i = startCurve; i < endCurve; i++) {
    vec4 t0 = fetchCurve(i * 2);
    vec4 t1 = fetchCurve(i * 2 + 1);
    if (t1.z > p.y + minDist) break;
    if (t1.w < p.y - minDist) continue;

    vec2 p0 = t0.xy, p1 = t0.zw, p2 = t1.xy;
    float minX = min(p0.x, min(p1.x, p2.x));
    float maxX = max(p0.x, max(p1.x, p2.x));

    // Winding ray-crossing (only when curve Y-span contains p.y)
    if (t1.z <= p.y && t1.w >= p.y && maxX > p.x) {
      if (minX > p.x) {
        winding += int(p2.y > p.y) - int(p0.y > p.y);
      } else {
        vec2 a = p0 - p, b = p1 - p, c = p2 - p;
        uint code = uint(a.y > 0.0) | (uint(b.y > 0.0) << 1u) | (uint(c.y > 0.0) << 2u);
        if (code != 0u && code != 7u) {
          float A = a.y - 2.0 * b.y + c.y;
          float B = a.y - b.y;
          float C = a.y;
          float tA, tB;
          bool valid = true;
          if (abs(A) < 1e-5) {
            if (abs(B) < 1e-7) valid = false;
            else { tA = C / (2.0 * B); tB = tA; }
          } else {
            float discSq = B * B - A * C;
            if (discSq < 0.0) valid = false;
            else {
              float disc = sqrt(discSq);
              tA = (B - disc) / A;
              tB = (B + disc) / A;
            }
          }
          if (valid) {
            float Ax = a.x - 2.0 * b.x + c.x;
            float Bx2 = 2.0 * (a.x - b.x);
            if (((0x2Eu >> code) & 1u) != 0u) {
              float x1 = (Ax * tA - Bx2) * tA + a.x;
              if (x1 > 0.0) winding -= 1;
            }
            if (((0x74u >> code) & 1u) != 0u) {
              float x2 = (Ax * tB - Bx2) * tB + a.x;
              if (x2 > 0.0) winding += 1;
            }
          }
        }
      }
    }

    // Distance to quadratic Bezier with exact sagitta capsule reject (skips ~85% of Cardano calls!)
    if (p.x >= minX - minDist && p.x <= maxX + minDist) {
      vec2 e = p2 - p0;
      float tSeg = clamp(dot(p - p0, e) / max(dot(e, e), 1e-8), 0.0, 1.0);
      vec2 dSeg = p - (p0 + e * tSeg);
      float dSegSq = dot(dSeg, dSeg);
      vec2 sagV = p1 - 0.5 * (p0 + p2);
      float sagSq = dot(sagV, sagV) * 0.25;
      if (sagSq < 1e-4) {
        if (dSegSq < minDistSq) {
          minDistSq = dSegSq;
          minDist = sqrt(minDistSq);
          bestDelta = dSeg;
        }
      } else {
        float bound = minDist + sqrt(sagSq);
        if (dSegSq < bound * bound) {
          vec3 res = distToQuadBezier(p, p0, p1, p2);
          if (res.x < minDistSq) {
            minDistSq = res.x;
            minDist = sqrt(minDistSq);
            bestDelta = res.yz;
          }
        }
      }
    }
  }
  inside = (winding != 0);
  return vec3(minDist, bestDelta);
}
`;

const PIECE_VERT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPose0;     // pose.x, pose.y, cos(ang), sin(ang)
layout(location = 2) in vec4 aPose1;     // lift, cx, cy, flipS
layout(location = 3) in vec4 aPose2;     // fcx, alpha, pieceId, flags
layout(location = 4) in vec4 aHighlight; // r, g, b, a
layout(location = 5) in vec4 aExtra;     // highlightWidthPx, shadowLift, heightVal, 0

uniform sampler2D uPieceRangesTex;
uniform vec2 uImageSize;
uniform vec2 uCamPos;
uniform float uCamZoom;
uniform vec2 uViewport;
uniform float uPadImg;
uniform vec2 uShadowShift; // world-space shadow shift (0,0) in piece pass

out vec2 vImgPos;
out vec2 vUv;
flat out int vStartCurve;
flat out int vEndCurve;
flat out float vAlpha;
flat out int vFlags;
flat out vec2 vRotCS;
flat out vec4 vHighlight;
flat out float vHighlightImgW;
flat out float vHeightVal;
flat out vec4 vInnerBox;

vec4 fetchRange(int idx) {
  return texelFetch(uPieceRangesTex, ivec2(idx & 1023, idx >> 10), 0);
}

void main() {
  int pid = int(aPose2.z + 0.5);
  vec4 r0 = fetchRange(pid * 3);
  vec4 r1 = fetchRange(pid * 3 + 1);
  vInnerBox = fetchRange(pid * 3 + 2);

  vStartCurve = int(r0.x + 0.5);
  vEndCurve = vStartCurve + int(r0.y + 0.5);
  vAlpha = aPose2.y;
  vFlags = int(aPose2.w + 0.5);
  vRotCS = aPose0.zw;
  vHighlight = aHighlight;
  vHeightVal = aExtra.z;

  float lift = aPose1.x;
  float effZoom = max(uCamZoom * lift, 1e-4);
  vHighlightImgW = aExtra.x / effZoom;

  float pad = max(uPadImg, vHighlightImgW + 3.0 / effZoom);
  vec2 bmin = vec2(r1.x, r1.z) - pad;
  vec2 bmax = vec2(r1.y, r1.w) + pad;
  vec2 q = mix(bmin, bmax, aCorner);
  vImgPos = q;
  vUv = q / uImageSize;

  float c = aPose0.z, s = aPose0.w;
  vec2 worldPos = vec2(c * q.x - s * q.y, s * q.x + c * q.y) + aPose0.xy;
  if (lift != 1.0) {
    worldPos = aPose1.yz + (worldPos - aPose1.yz) * lift;
  }
  float flipS = aPose1.w;
  if (flipS != 1.0) {
    worldPos.x = aPose2.x + (worldPos.x - aPose2.x) * flipS;
  }
  worldPos += uShadowShift * aExtra.y;

  vec2 screen = (worldPos - uCamPos) * uCamZoom;
  vec2 ndc = vec2(screen.x / (uViewport.x * 0.5), -screen.y / (uViewport.y * 0.5));
  gl_Position = vec4(ndc, 1.0 - 2.0 * aExtra.z, 1.0);
}
`;

const PIECE_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uCurvesTex;
uniform sampler2D uImage;
uniform sampler2D uBackImage;
uniform sampler2D uBackTile;

uniform vec2 uLightDir;     // world-space light dir (sin(a), -cos(a))
uniform float uBevel;
uniform float uOutline;
uniform float uFairLight;
uniform float uPieceSize;
uniform float uHasBackImg;
uniform vec4 uBackXf0;      // a, b, c, d
uniform vec4 uBackXf1;      // e, f, padFlag, 0
uniform vec3 uBackColor;
uniform int uMode;          // 0 = full piece, 1 = shadow, 2 = per-piece highlight, 3 = height FBO, 4 = outer rim, 5 = outer halo fill, 6 = interior punch-out
uniform int uSeamStyle;     // 0 = classic, 1 = reaggie (clean), 2 = seamless, 3 = groove, 4 = cardboard

in vec2 vImgPos;
in vec2 vUv;
flat in int vStartCurve;
flat in int vEndCurve;
flat in float vAlpha;
flat in int vFlags;
flat in vec2 vRotCS;
flat in vec4 vHighlight;
flat in float vHighlightImgW;
flat in float vHeightVal;
flat in vec4 vInnerBox;

out vec4 fragColor;

${COMMON_CURVE_HELPERS}

vec3 sampleFaceColor(bool flipped, vec2 uvDx, vec2 uvDy, vec2 tileDx, vec2 tileDy) {
  if (!flipped) {
    return textureGrad(uImage, clamp(vUv, 0.0, 1.0), uvDx, uvDy).rgb;
  } else if (uHasBackImg > 0.5) {
    vec2 buv = vec2(
      uBackXf0.x * vUv.x + uBackXf0.y * vUv.y + uBackXf0.z,
      uBackXf0.w * vUv.x + uBackXf1.x * vUv.y + uBackXf1.y
    );
    vec2 buvDx = vec2(uBackXf0.x * uvDx.x + uBackXf0.y * uvDx.y, uBackXf0.w * uvDx.x + uBackXf1.x * uvDx.y);
    vec2 buvDy = vec2(uBackXf0.x * uvDy.x + uBackXf0.y * uvDy.y, uBackXf0.w * uvDy.x + uBackXf1.x * uvDy.y);
    if (uBackXf1.z > 0.5 && (buv.x < 0.0 || buv.x > 1.0 || buv.y < 0.0 || buv.y > 1.0)) {
      return uBackColor;
    }
    return textureGrad(uBackImage, clamp(buv, 0.0, 1.0), buvDx, buvDy).rgb;
  }
  return textureGrad(uBackTile, vImgPos / 144.0, tileDx, tileDy).rgb;
}

void main() {
  // Always compute derivatives before any control-flow / discard!
  vec2 uvDx = dFdx(vUv);
  vec2 uvDy = dFdy(vUv);
  vec2 tileDx = dFdx(vImgPos) / 144.0;
  vec2 tileDy = dFdy(vImgPos) / 144.0;
  float aa = max(max(length(vec2(dFdx(vImgPos.x), dFdy(vImgPos.x))), length(vec2(dFdx(vImgPos.y), dFdy(vImgPos.y)))), 1e-4);

  bool inSafe = vImgPos.x > vInnerBox.x && vImgPos.x < vInnerBox.y
             && vImgPos.y > vInnerBox.z && vImgPos.y < vInnerBox.w;

  // Mode 3: Height FBO pass for HQ screen-space shadows (0 curve loops inside safe interior!)
  if (uMode == 3) {
    if (!inSafe && !testInside(vImgPos, vStartCurve, vEndCurve)) discard;
    float h = clamp(vHeightVal, 0.0, 1.0);
    float hi = floor(h * 255.0) / 255.0;
    float lo = fract(h * 255.0);
    fragColor = vec4(hi, lo, 1.0, 1.0);
    return;
  }

  float lw = max(0.8, uPieceSize * 0.014);

  // Mode 1: Fast half-res analytical shadow pass (zero Cardano loops!)
  if (uMode == 1) {
    if (inSafe) {
      float a = uBevel * vAlpha;
      fragColor = vec4(0.0, 0.0, 0.0, a);
      return;
    }
    float blur = max(1.5, uPieceSize * 0.045);
    bool inside;
    float d = evalShadowFast(vImgPos, vStartCurve, vEndCurve, blur + aa, inside);
    if (inside) {
      float a = uBevel * vAlpha;
      fragColor = vec4(0.0, 0.0, 0.0, a);
      return;
    }
    if (d >= blur + aa) discard;
    float sCov = 1.0 - smoothstep(-blur * 0.2, blur, d);
    float a = sCov * uBevel * vAlpha;
    fragColor = vec4(0.0, 0.0, 0.0, a);
    return;
  }

  // Mode 4: Crisp outer border pass (drawn behind faces for Clean / Seamless styles)
  if (uMode == 4) {
    if (inSafe) discard;
    float rimW = max(lw * (0.9 + uOutline * 1.1), aa * 1.15);
    bool inside;
    vec3 nr = evalPiece(vImgPos, vStartCurve, vEndCurve, rimW + aa, inside);
    if (inside || nr.x >= rimW + aa) discard;
    float rCov = 1.0 - smoothstep(rimW - aa * 0.6, rimW + aa * 0.6, nr.x);
    float a = rCov * (0.45 + 0.55 * clamp(uOutline, 0.0, 1.0)) * vAlpha;
    vec3 col = (uSeamStyle == 1) ? vec3(0.24) : vec3(0.14);
    fragColor = vec4(col * a, a);
    return;
  }

  // Mode 5: Dilated outer halo fill (union via gl.MAX for uniform outer-contour highlight)
  if (uMode == 5) {
    if (vHighlight.a <= 0.001) discard;
    if (inSafe) {
      fragColor = vec4(vHighlight.rgb * vHighlight.a, vHighlight.a);
      return;
    }
    float hw = max(vHighlightImgW, aa * 1.25);
    bool inside;
    vec3 nr = evalPiece(vImgPos, vStartCurve, vEndCurve, hw + aa, inside);
    float cov = 1.0;
    if (!inside) {
      if (nr.x >= hw + aa) discard;
      cov = 1.0 - smoothstep(hw - aa * 0.75, hw + aa * 0.75, nr.x);
    }
    float a = cov * vHighlight.a;
    if (a <= 0.001) discard;
    fragColor = vec4(vHighlight.rgb * a, a);
    return;
  }

  // Mode 6: Exact interior punch-out mask (destination-out erase for outer-contour-only highlight)
  if (uMode == 6) {
    if (inSafe) {
      fragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
    bool inside;
    vec3 nr = evalPiece(vImgPos, vStartCurve, vEndCurve, aa * 1.25, inside);
    float cov = 1.0;
    if (!inside) {
      if (nr.x >= aa * 1.25) discard;
      cov = 1.0 - smoothstep(0.0, aa * 0.85, nr.x);
    }
    fragColor = vec4(0.0, 0.0, 0.0, cov);
    return;
  }

  // Mode 2: Highlight-only pass (for pulsing selection / hover over cached static layer)
  if (uMode == 2) {
    if (vHighlight.a <= 0.001) discard;
    float hw = max(vHighlightImgW * 0.65, aa);
    float padM = hw + aa;
    if (vImgPos.x > vInnerBox.x + padM && vImgPos.x < vInnerBox.y - padM
        && vImgPos.y > vInnerBox.z + padM && vImgPos.y < vInnerBox.w - padM) discard;
    vec3 nr = nearestCurve(vImgPos, vStartCurve, vEndCurve, padM);
    if (nr.x >= padM) discard;
    float band = 1.0 - smoothstep(hw - aa * 0.75, hw + aa * 0.75, nr.x);
    float a = band * vHighlight.a;
    if (a <= 0.001) discard;
    fragColor = vec4(vHighlight.rgb * a, a);
    return;
  }

  // Mode 0: Full piece pass
  bool flipped = (vFlags & 1) != 0;
  bool isSingle = (vFlags & 2) != 0;
  bool wantBevel = (uSeamStyle == 0 || uSeamStyle == 3 || uSeamStyle == 4) && uBevel > 0.0;
  float bevelW = wantBevel ? lw * (uSeamStyle == 4 ? 3.8 : 3.0) : 0.0;
  float outlineW = 0.0;
  if (uSeamStyle == 2) {
    // Seamless: zero internal seam on assembled clusters; crisp border on loose single pieces & procedural backs
    outlineW = (isSingle || (flipped && uHasBackImg < 0.5)) ? max(lw * 0.55, aa * 0.7) : 0.0;
  } else if (uSeamStyle == 1) {
    // Clean (ReAggie): crisp border on loose single pieces, ultra-subtle hairline on assembled seams
    outlineW = (uOutline > 0.0 || flipped || isSingle) ? max(lw * (isSingle ? 0.8 : 0.4), aa * 0.7) : 0.0;
  } else {
    outlineW = (uOutline > 0.0 || flipped) ? max(lw * (uSeamStyle == 3 ? 0.7 : 0.55), aa * 0.6) : 0.0;
  }
  float hlW = vHighlight.a > 0.001 ? max(vHighlightImgW * 0.65, aa) : 0.0;
  float maxDist = max(max(bevelW, outlineW), hlW) + aa * 1.5;

  // Fast interior path: strictly inside safeBox by maxDist -> 0 curve fetches, 0 Cardano math!
  if (vImgPos.x > vInnerBox.x + maxDist && vImgPos.x < vInnerBox.y - maxDist
      && vImgPos.y > vInnerBox.z + maxDist && vImgPos.y < vInnerBox.w - maxDist) {
    vec3 rgb = sampleFaceColor(flipped, uvDx, uvDy, tileDx, tileDy);
    fragColor = vec4(rgb * vAlpha, vAlpha);
    return;
  }

  bool inside;
  vec3 nr = evalPiece(vImgPos, vStartCurve, vEndCurve, maxDist, inside);
  float dist = nr.x;
  float sd = inside ? -dist : dist;

  if (sd > max(hlW, 0.0) + aa * 1.2) discard;

  // In seamless mode, slightly feather outer AA edge by +0.25*aa so adjacent snapped pieces never show subpixel gaps
  float aaShift = (uSeamStyle == 2) ? 0.25 * aa : 0.0;
  float cov = 1.0 - smoothstep(-0.5 * aa + aaShift, 0.5 * aa + aaShift, sd);

  vec3 rgb = sampleFaceColor(flipped, uvDx, uvDy, tileDx, tileDy);

  // Edge / bevel shading inside the piece
  if (inside && wantBevel && dist < bevelW) {
    float t = smoothstep(bevelW, 0.0, dist);
    if (uSeamStyle == 3) {
      // Groove: crisp isotropic dark recessed seam + subtle inner lip
      float groove = smoothstep(lw * 2.1, 0.0, dist) * 0.44 * uBevel;
      float lip = smoothstep(lw * 2.9, lw * 1.5, dist) * smoothstep(lw * 0.6, lw * 1.4, dist) * 0.16 * uBevel;
      rgb = mix(rgb, vec3(0.0), clamp(groove, 0.0, 0.8));
      rgb = mix(rgb, vec3(1.0), clamp(lip, 0.0, 0.35));
    } else if (uFairLight > 0.5) {
      // Isotropic bevel (no directional cue about rotation)
      float mult = (uSeamStyle == 4) ? 1.35 : 1.0;
      float outerDark = smoothstep(lw * 2.2, 0.0, dist) * 0.36 * uBevel * mult;
      float innerRim = smoothstep(lw * 2.6, lw * 1.1, dist) * smoothstep(lw * 0.2, lw * 0.9, dist) * 0.22 * uBevel * mult;
      rgb = mix(rgb, vec3(0.0), clamp(outerDark, 0.0, 0.8));
      rgb = mix(rgb, vec3(1.0), clamp(innerRim, 0.0, 0.55));
    } else {
      float c = vRotCS.x, s = vRotCS.y;
      vec2 localLight = vec2(c * uLightDir.x + s * uLightDir.y, -s * uLightDir.x + c * uLightDir.y);
      float len = max(length(nr.yz), 1e-5);
      vec2 outwardN = -nr.yz / len;
      float ndotl = dot(outwardN, localLight);
      float mult = (uSeamStyle == 4) ? 1.4 : 1.0;
      float power = (uSeamStyle == 4) ? pow(t, 0.72) : t;
      if (ndotl > 0.0) {
        rgb = mix(rgb, vec3(1.0), clamp(ndotl * power * 0.45 * uBevel * mult, 0.0, 0.78));
      } else {
        rgb = mix(rgb, vec3(0.0), clamp((-ndotl) * power * 0.52 * uBevel * mult, 0.0, 0.82));
      }
    }
  }

  // Edge outline
  if (outlineW > 0.0 && abs(sd) < outlineW + aa) {
    float oBand = 1.0 - smoothstep(outlineW - aa * 0.5, outlineW + aa * 0.5, abs(sd));
    vec3 oCol = (flipped && uHasBackImg < 0.5) ? vec3(0.235, 0.176, 0.098)
      : (uSeamStyle == 1 ? vec3(0.22) : vec3(0.0));
    float oAlpha = (flipped && uHasBackImg < 0.5) ? 0.55
      : (uSeamStyle == 1 ? (isSingle ? 0.75 : 0.4) * max(uOutline, isSingle ? 0.4 : 0.0)
      : (uSeamStyle == 2 ? (isSingle ? 0.65 * max(uOutline, 0.35) : 0.0)
      : 0.78 * uOutline));
    rgb = mix(rgb, oCol, oBand * oAlpha);
  }

  float finalA = cov * vAlpha;
  vec3 premul = rgb * finalA;

  // Optional inline highlight rim (e.g. remote drags or lifted pieces)
  if (hlW > 0.0 && abs(sd) < hlW + aa) {
    float hBand = (1.0 - smoothstep(hlW - aa * 0.75, hlW + aa * 0.75, abs(sd))) * vHighlight.a;
    premul = vHighlight.rgb * hBand + premul * (1.0 - hBand);
    finalA = hBand + finalA * (1.0 - hBand);
  }

  if (finalA <= 0.001) discard;
  fragColor = vec4(premul, finalA);
}
`;

// Fullscreen triangle vertex & Vogel disk screen-space shadow fragment shader (Option B: HQ Shadows)
const FULLSCREEN_VERT = /* glsl */ `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  vUv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const BLIT_TEX_FRAG = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uTex;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec4 c = texture(uTex, vUv);
  if (c.a <= 0.002) discard;
  fragColor = c;
}
`;

// Opaque inner-box Early-Z depth pre-pass (zero curves, zero discards -> hardware HSR/Hi-Z on piles!)
const DEPTH_PREPASS_VERT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aPose0;
layout(location = 2) in vec4 aPose1;
layout(location = 3) in vec4 aPose2;
layout(location = 5) in vec4 aExtra;

uniform sampler2D uPieceRangesTex;
uniform vec2 uCamPos;
uniform float uCamZoom;
uniform vec2 uViewport;

void main() {
  if (aPose2.y < 0.999) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  int pid = int(aPose2.z + 0.5);
  int idx = pid * 3 + 2;
  vec4 ib = texelFetch(uPieceRangesTex, ivec2(idx & 1023, idx >> 10), 0);
  if (ib.x >= ib.y || ib.z >= ib.w) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 q = mix(vec2(ib.x, ib.z), vec2(ib.y, ib.w), aCorner);
  float c = aPose0.z, s = aPose0.w;
  vec2 worldPos = vec2(c * q.x - s * q.y, s * q.x + c * q.y) + aPose0.xy;
  if (aPose1.x != 1.0) worldPos = aPose1.yz + (worldPos - aPose1.yz) * aPose1.x;
  if (aPose1.w != 1.0) worldPos.x = aPose2.x + (worldPos.x - aPose2.x) * aPose1.w;
  vec2 screen = (worldPos - uCamPos) * uCamZoom;
  vec2 ndc = vec2(screen.x / (uViewport.x * 0.5), -screen.y / (uViewport.y * 0.5));
  gl_Position = vec4(ndc, 1.0 - 2.0 * aExtra.z, 1.0);
}
`;

const DEPTH_PREPASS_FRAG = /* glsl */ `#version 300 es
precision lowp float;
void main() {}
`;

const VOGEL_SHADOW_FRAG = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uHeightTex;
uniform vec2 uTexelSize;
uniform vec2 uLightOffsetUv;
uniform float uRadiusPx;
uniform float uStrength;

in vec2 vUv;
out vec4 fragColor;

float readH(vec2 uv) {
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  vec4 c = texture(uHeightTex, uv);
  return c.r + c.g / 255.0;
}

void main() {
  float myH = readH(vUv);
  vec2 center = vUv - uLightOffsetUv;

  // 5-tap early-out for empty board pixels far from any piece
  if (myH < 0.0005) {
    vec2 r = uTexelSize * uRadiusPx;
    float probe = readH(center)
      + readH(center + vec2(r.x, 0.0)) + readH(center - vec2(r.x, 0.0))
      + readH(center + vec2(0.0, r.y)) + readH(center - vec2(0.0, r.y));
    if (probe < 0.0005) discard;
  }

  // Per-pixel hash rotation to turn banding into soft grain
  float rot = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
  float occ = 0.0;
  const int N = 16;
  for (int i = 0; i < N; i++) {
    float r = sqrt((float(i) + 0.5) / float(N)) * uRadiusPx;
    float th = float(i) * 2.39996323 + rot;
    vec2 ofs = vec2(cos(th), sin(th)) * r * uTexelSize;
    float h = readH(center + ofs);
    if (h > myH + 0.002) occ += 1.0;
  }
  float a = (occ / float(N)) * uStrength;
  if (a <= 0.002) discard;
  fragColor = vec4(0.0, 0.0, 0.0, a);
}
`;

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('WebGL2 shader compile error: ' + log);
  }
  return sh;
}

function linkProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error('WebGL2 program link error: ' + log);
  }
  return prog;
}

function safeImageSource(img, maxTexSize) {
  if (img.width <= maxTexSize && img.height <= maxTexSize) return img;
  let w = img.width, h = img.height;
  while (w > maxTexSize || h > maxTexSize) { w = Math.max(1, Math.floor(w / 2)); h = Math.max(1, Math.floor(h / 2)); }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);
  return c;
}

export class WebGLPuzzleRenderer {
  constructor({ geo, curveData, image, backImage = null, backTransform = null, onContextLost = null }) {
    this.geo = geo;
    this.curveData = curveData;
    this.image = image;
    this.backImage = backImage;
    this.backTransform = backTransform;
    this.onContextLost = onContextLost;
    this.disposed = false;
    this.lost = false;
    this.backTileKey = '';
    this.instanceData = new Float32Array(1024 * INSTANCE_FLOATS);
    this.instanceCap = 1024;
    this.hqFbo = null;
    this.hqTex = null;
    this.hqW = 0;
    this.hqH = 0;

    this.canvas = document.createElement('canvas');
    this.canvas.width = 1;
    this.canvas.height = 1;

    this._onLost = (e) => {
      e.preventDefault();
      this.lost = true;
      this.onContextLost?.();
    };
    this._onRestored = () => {
      if (this.disposed) return;
      try {
        this._initGL();
        this.lost = false;
      } catch (err) {
        console.error('WebGL2 restore failed:', err);
      }
    };
    this.canvas.addEventListener('webglcontextlost', this._onLost, false);
    this.canvas.addEventListener('webglcontextrestored', this._onRestored, false);

    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: true,
      stencil: false,
      premultipliedAlpha: true,
      desynchronized: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 context unavailable');
    this.gl = gl;
    this._initGL();
  }

  _initGL() {
    const gl = this.gl;
    this.maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.anisoExt = gl.getExtension('EXT_texture_filter_anisotropic')
      || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    this.maxAniso = this.anisoExt ? Math.min(8, gl.getParameter(this.anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0;

    // Compile programs
    this.prog = linkProgram(gl, PIECE_VERT, PIECE_FRAG);
    this.u = {
      uPieceRangesTex: gl.getUniformLocation(this.prog, 'uPieceRangesTex'),
      uCurvesTex: gl.getUniformLocation(this.prog, 'uCurvesTex'),
      uImage: gl.getUniformLocation(this.prog, 'uImage'),
      uBackImage: gl.getUniformLocation(this.prog, 'uBackImage'),
      uBackTile: gl.getUniformLocation(this.prog, 'uBackTile'),
      uImageSize: gl.getUniformLocation(this.prog, 'uImageSize'),
      uCamPos: gl.getUniformLocation(this.prog, 'uCamPos'),
      uCamZoom: gl.getUniformLocation(this.prog, 'uCamZoom'),
      uViewport: gl.getUniformLocation(this.prog, 'uViewport'),
      uPadImg: gl.getUniformLocation(this.prog, 'uPadImg'),
      uShadowShift: gl.getUniformLocation(this.prog, 'uShadowShift'),
      uLightDir: gl.getUniformLocation(this.prog, 'uLightDir'),
      uBevel: gl.getUniformLocation(this.prog, 'uBevel'),
      uOutline: gl.getUniformLocation(this.prog, 'uOutline'),
      uFairLight: gl.getUniformLocation(this.prog, 'uFairLight'),
      uPieceSize: gl.getUniformLocation(this.prog, 'uPieceSize'),
      uHasBackImg: gl.getUniformLocation(this.prog, 'uHasBackImg'),
      uBackXf0: gl.getUniformLocation(this.prog, 'uBackXf0'),
      uBackXf1: gl.getUniformLocation(this.prog, 'uBackXf1'),
      uBackColor: gl.getUniformLocation(this.prog, 'uBackColor'),
      uMode: gl.getUniformLocation(this.prog, 'uMode'),
      uSeamStyle: gl.getUniformLocation(this.prog, 'uSeamStyle'),
    };

    this.vogelProg = linkProgram(gl, FULLSCREEN_VERT, VOGEL_SHADOW_FRAG);
    this.vu = {
      uHeightTex: gl.getUniformLocation(this.vogelProg, 'uHeightTex'),
      uTexelSize: gl.getUniformLocation(this.vogelProg, 'uTexelSize'),
      uLightOffsetUv: gl.getUniformLocation(this.vogelProg, 'uLightOffsetUv'),
      uRadiusPx: gl.getUniformLocation(this.vogelProg, 'uRadiusPx'),
      uStrength: gl.getUniformLocation(this.vogelProg, 'uStrength'),
    };
    this.blitProg = linkProgram(gl, FULLSCREEN_VERT, BLIT_TEX_FRAG);
    this.buTex = gl.getUniformLocation(this.blitProg, 'uTex');
    this.depthProg = linkProgram(gl, DEPTH_PREPASS_VERT, DEPTH_PREPASS_FRAG);
    this.du = {
      uPieceRangesTex: gl.getUniformLocation(this.depthProg, 'uPieceRangesTex'),
      uCamPos: gl.getUniformLocation(this.depthProg, 'uCamPos'),
      uCamZoom: gl.getUniformLocation(this.depthProg, 'uCamZoom'),
      uViewport: gl.getUniformLocation(this.depthProg, 'uViewport'),
    };

    // Static quad + dynamic instanced VBO inside VAO
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    this.quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 0);

    this.instBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    const stride = INSTANCE_FLOATS * 4;
    for (let i = 0; i < 5; i++) {
      const loc = i + 1;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, stride, i * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);

    this.emptyVao = gl.createVertexArray();

    // Upload static curve and range+innerBox float textures (3 RGBA32F texels per piece)
    this.curvesTex = this._uploadFloatDataTex(this.curveData.curves, this.curveData.curveCount * 2, CURVES_TEX_W);
    const pc = this.curveData.pieceCount;
    const packedRanges = new Float32Array(pc * 12);
    const srcR = this.curveData.ranges;
    const srcIB = this.curveData.innerBoxes;
    for (let i = 0; i < pc; i++) {
      packedRanges.set(srcR.subarray(i * 8, i * 8 + 8), i * 12);
      if (srcIB) {
        packedRanges.set(srcIB.subarray(i * 4, i * 4 + 4), i * 12 + 8);
      } else {
        packedRanges[i * 12 + 8] = 1;
        packedRanges[i * 12 + 9] = -1;
        packedRanges[i * 12 + 10] = 1;
        packedRanges[i * 12 + 11] = -1;
      }
    }
    this.rangesTex = this._uploadFloatDataTex(packedRanges, pc * 3, RANGES_TEX_W);

    // Upload source image (+ optional back image)
    this.imageTex = this._uploadImageTex(this.image, true);
    this._imgTexW = this.image ? Math.min(this.image.width || 0, this.maxTexSize) : 0;
    this._imgTexH = this.image ? Math.min(this.image.height || 0, this.maxTexSize) : 0;
    this._imgTexMipmaps = true;
    this.backImageTex = this.backImage ? this._uploadImageTex(this.backImage, true) : this._createDummyTex();
    this.backTileTex = this._createDummyTex();
    this.backTileKey = '';

    // Precompute default or custom back FaceTransform
    this.updateBackTransform(this.backTransform);
  }

  updateImageTexture(source, { video = false } = {}) {
    if (this.disposed || this.lost || !this.imageTex || !source) return;
    const gl = this.gl;
    const sw = source.videoWidth || source.width || 0;
    const sh = source.videoHeight || source.height || 0;
    if (!sw || !sh) return;
    const src = (sw <= this.maxTexSize && sh <= this.maxTexSize) ? source : safeImageSource(source, this.maxTexSize);
    const nw = src.videoWidth || src.width || sw;
    const nh = src.videoHeight || src.height || sh;
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (video && this._imgTexMipmaps) {
      // Avoid regenerating mipmap pyramids 30x/sec for live video frames
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      this._imgTexMipmaps = false;
    }
    if (this._imgTexW === nw && this._imgTexH === nh) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      this._imgTexW = nw;
      this._imgTexH = nh;
    }
    if (!video && this._imgTexMipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  }

  updateBackTransform(bt) {
    this.backTransform = bt || null;
    const srcW = this.backImage ? this.backImage.width : this.geo.width;
    const srcH = this.backImage ? this.backImage.height : this.geo.height;
    const res = computeFaceTransform(srcW, srcH, this.geo.width, this.geo.height, {
      fit: bt?.fit || 'stretch',
      rot: bt?.rot || 0,
      mirror: true,
    });
    this._backXf = res.xf;
    this._backPad = res.pad;
  }

  _uploadFloatDataTex(srcFloats, texelCount, width) {
    const gl = this.gl;
    const height = Math.max(1, Math.ceil(texelCount / width));
    const buf = new Float32Array(width * height * 4);
    buf.set(srcFloats);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, buf);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  _uploadImageTex(img, mipmaps) {
    const gl = this.gl;
    const src = safeImageSource(img, this.maxTexSize);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    } else {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (this.anisoExt && this.maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this.maxAniso);
    }
    return tex;
  }

  _createDummyTex() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([205, 180, 140, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return tex;
  }

  _ensureBackTile(color, pattern) {
    const key = color + ':' + pattern;
    if (key === this.backTileKey) return;
    this.backTileKey = key;
    const tile = backTileCanvas(color, pattern);
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.backTileTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tile);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    if (this.anisoExt && this.maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this.maxAniso);
    }
  }

  _ensureSize(w, h) {
    if (this.canvas.width < w || this.canvas.height < h) {
      this.canvas.width = Math.max(this.canvas.width, w);
      this.canvas.height = Math.max(this.canvas.height, h);
    }
  }

  _ensureHqFbo(w, h) {
    const gl = this.gl;
    const fw = Math.max(1, Math.ceil(w * 0.5));
    const fh = Math.max(1, Math.ceil(h * 0.5));
    if (this.hqFbo && this.hqW === fw && this.hqH === fh) return;
    if (this.hqTex) gl.deleteTexture(this.hqTex);
    if (this.hqFbo) gl.deleteFramebuffer(this.hqFbo);
    this.hqW = fw;
    this.hqH = fh;
    this.hqTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.hqTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, fw, fh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.hqFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.hqFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.hqTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _ensureInstanceCap(n) {
    if (n <= this.instanceCap) return;
    let cap = this.instanceCap;
    while (cap < n) cap *= 2;
    const next = new Float32Array(cap * INSTANCE_FLOATS);
    next.set(this.instanceData);
    this.instanceData = next;
    this.instanceCap = cap;
  }

  /**
   * Renders a list of piece instances into the shared WebGL2 canvas (top-left region [0,0,pw,ph]).
   *
   * Each entry in `items`:
   *   { pid, x, y, c, s, lift, cx, cy, flipS, fcx, alpha, flipped, hlColor, hlAlpha, hlWidth, shadowLift }
   *
   * Returns `{ canvas, w: pw, h: ph }` ready to composite via `ctx.drawImage(canvas, 0, 0, pw, ph, 0, 0, pw, ph)`,
   * or null if nothing was drawn / context is lost.
   */
  renderBatch(items, { camX, camY, zoom, cssW, cssH, pw, ph, settings, fairLight, mode = 'full' }) {
    if (this.disposed || this.lost || !items.length || pw <= 0 || ph <= 0) return null;
    const gl = this.gl;
    this._ensureSize(pw, ph);
    this._ensureBackTile(settings.backColor || '#cdb48c', settings.backPattern || 'cardboard');

    const count = items.length;
    this._ensureInstanceCap(count);
    const data = this.instanceData;
    const invCount = 1 / (count + 1);
    for (let i = 0; i < count; i++) {
      const it = items[i];
      const off = i * INSTANCE_FLOATS;
      data[off] = it.x;
      data[off + 1] = it.y;
      data[off + 2] = it.c;
      data[off + 3] = it.s;

      data[off + 4] = it.lift ?? 1;
      data[off + 5] = it.cx ?? 0;
      data[off + 6] = it.cy ?? 0;
      data[off + 7] = it.flipS ?? 1;

      data[off + 8] = it.fcx ?? 0;
      data[off + 9] = it.alpha ?? 1;
      data[off + 10] = it.pid;
      data[off + 11] = (it.flipped ? 1 : 0) | (it.single ? 2 : 0);

      if (it.hlColor && (it.hlAlpha ?? 1) > 0) {
        const rgba = parseColorRGBA(it.hlColor, it.hlAlpha ?? 1);
        data[off + 12] = rgba[0];
        data[off + 13] = rgba[1];
        data[off + 14] = rgba[2];
        data[off + 15] = rgba[3];
      } else {
        data[off + 12] = 0; data[off + 13] = 0; data[off + 14] = 0; data[off + 15] = 0;
      }

      data[off + 16] = it.hlWidth ?? 0;
      data[off + 17] = it.shadowLift ?? 1;
      data[off + 18] = (i + 1) * invCount;
      data[off + 19] = 0;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.instBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, count * INSTANCE_FLOATS), gl.DYNAMIC_DRAW);

    // WebGL viewport Y=0 is bottom; map [0..pw, 0..ph] to top-left of this.canvas so drawImage(0,0,pw,ph) matches!
    const vpY = this.canvas.height - ph;

    const a = ((settings.lightAngle ?? 315) * Math.PI) / 180;
    const lx = Math.sin(a), ly = -Math.cos(a);
    const pieceSize = Math.min(this.geo.pw, this.geo.ph);
    const shadow = settings.pieceShadow ?? 0.55;
    const bevel = settings.pieceBevel ?? 0.6;
    const outline = settings.outline ?? 0.35;
    const seamMap = { classic: 0, reaggie: 1, seamless: 2, groove: 3, cardboard: 4 };
    const seamStyle = seamMap[settings.seamStyle] ?? 0;
    const backCol = parseColorRGBA(settings.backColor || '#cdb48c', 1);

    const bindCommon = () => {
      gl.useProgram(this.prog);
      gl.bindVertexArray(this.vao);

      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.rangesTex); gl.uniform1i(this.u.uPieceRangesTex, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.curvesTex); gl.uniform1i(this.u.uCurvesTex, 1);
      gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.imageTex); gl.uniform1i(this.u.uImage, 2);
      gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, this.backImageTex); gl.uniform1i(this.u.uBackImage, 3);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, this.backTileTex); gl.uniform1i(this.u.uBackTile, 4);

      gl.uniform2f(this.u.uImageSize, this.geo.width, this.geo.height);
      gl.uniform2f(this.u.uCamPos, camX, camY);
      gl.uniform1f(this.u.uCamZoom, zoom);
      gl.uniform2f(this.u.uViewport, cssW, cssH);
      gl.uniform2f(this.u.uLightDir, lx, ly);
      gl.uniform1f(this.u.uOutline, outline);
      gl.uniform1f(this.u.uFairLight, fairLight ? 1 : 0);
      gl.uniform1f(this.u.uPieceSize, pieceSize);
      gl.uniform1f(this.u.uHasBackImg, this.backImage ? 1 : 0);
      gl.uniform4f(this.u.uBackXf0, this._backXf[0], this._backXf[1], this._backXf[2], this._backXf[3]);
      gl.uniform4f(this.u.uBackXf1, this._backXf[4], this._backXf[5], this._backPad, 0);
      gl.uniform3f(this.u.uBackColor, backCol[0], backCol[1], backCol[2]);
      gl.uniform1i(this.u.uSeamStyle, seamStyle);
    };

    const useHqShadows = mode === 'full' && shadow > 0 && !!settings.hqShadows;
    const useFastHalfResShadow = mode === 'full' && shadow > 0 && !useHqShadows;

    // Optional half-res FBO pass: either HQ height buffer OR fast half-res soft shadows (4x fewer pixels!)
    if (useHqShadows || useFastHalfResShadow) {
      this._ensureHqFbo(pw, ph);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.hqFbo);
      gl.viewport(0, 0, this.hqW, this.hqH);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      bindCommon();
      if (useHqShadows) {
        gl.disable(gl.BLEND);
        gl.uniform1f(this.u.uPadImg, Math.max(2, pieceSize * 0.02));
        gl.uniform2f(this.u.uShadowShift, 0, 0);
        gl.uniform1i(this.u.uMode, 3);
      } else {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        const shOfs = pieceSize * 0.024;
        gl.uniform1f(this.u.uPadImg, Math.max(4, pieceSize * 0.075));
        gl.uniform2f(this.u.uShadowShift, fairLight ? 0 : -lx * shOfs, fairLight ? 0 : -ly * shOfs);
        gl.uniform1f(this.u.uBevel, 0.48 * shadow);
        gl.uniform1i(this.u.uMode, 1);
      }
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    // Clear target region on default framebuffer
    const useEarlyZ = mode === 'full' && count >= 8;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, vpY, pw, ph);
    gl.viewport(0, vpY, pw, ph);
    gl.clearColor(0, 0, 0, 0);
    if (useEarlyZ) {
      gl.depthMask(true);
      gl.clearDepth(1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    } else {
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    if (mode === 'highlight') {
      bindCommon();
      gl.uniform1f(this.u.uPadImg, Math.max(4, pieceSize * 0.05));
      gl.uniform2f(this.u.uShadowShift, 0, 0);
      gl.uniform1f(this.u.uBevel, bevel);
      gl.uniform1i(this.u.uMode, 2);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
    } else if (mode === 'outer_highlight') {
      // Pass A: Dilated silhouette union via gl.MAX (uniform alpha even where pieces overlap)
      bindCommon();
      gl.uniform1f(this.u.uPadImg, Math.max(4, pieceSize * 0.06));
      gl.uniform2f(this.u.uShadowShift, 0, 0);
      gl.uniform1f(this.u.uBevel, bevel);
      gl.blendEquation(gl.MAX);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.uniform1i(this.u.uMode, 5);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      // Pass B: Punch out piece interiors (destination-out) leaving only exact outer contour
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1i(this.u.uMode, 6);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      // Pass 1: Composite half-res shadows onto full-res framebuffer with linear filtering
      if (useHqShadows) {
        gl.useProgram(this.vogelProg);
        gl.bindVertexArray(this.emptyVao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.hqTex);
        gl.uniform1i(this.vu.uHeightTex, 0);
        gl.uniform2f(this.vu.uTexelSize, 1 / this.hqW, 1 / this.hqH);
        const ofsPx = pieceSize * 0.028 * zoom;
        const ox = fairLight ? 0 : (-lx * ofsPx) / cssW;
        const oy = fairLight ? 0 : (ly * ofsPx) / cssH; // Y-up UV
        gl.uniform2f(this.vu.uLightOffsetUv, ox, oy);
        gl.uniform1f(this.vu.uRadiusPx, Math.max(2, Math.min(18, pieceSize * 0.045 * zoom * 0.5)));
        gl.uniform1f(this.vu.uStrength, 0.52 * shadow);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.hqFbo);
        gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      } else if (useFastHalfResShadow) {
        gl.useProgram(this.blitProg);
        gl.bindVertexArray(this.emptyVao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.hqTex);
        gl.uniform1i(this.buTex, 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.hqFbo);
        gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }

      // Pass 1b: Outer border behind faces ONLY for Seamless mode with outline (ReAggie draws crisp border in Pass 2 directly!)
      if (seamStyle === 2 && outline > 0) {
        bindCommon();
        gl.uniform1f(this.u.uPadImg, Math.max(3, pieceSize * 0.035));
        gl.uniform2f(this.u.uShadowShift, 0, 0);
        gl.uniform1f(this.u.uBevel, bevel);
        gl.uniform1i(this.u.uMode, 4);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      }

      // Early-Z opaque inner-box depth pre-pass: hardware rejects occluded fragments of stacked lower pieces!
      if (useEarlyZ) {
        gl.useProgram(this.depthProg);
        gl.bindVertexArray(this.vao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.rangesTex);
        gl.uniform1i(this.du.uPieceRangesTex, 0);
        gl.uniform2f(this.du.uCamPos, camX, camY);
        gl.uniform1f(this.du.uCamZoom, zoom);
        gl.uniform2f(this.du.uViewport, cssW, cssH);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        gl.colorMask(false, false, false, false);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
        gl.colorMask(true, true, true, true);
        gl.depthMask(false);
        gl.depthFunc(gl.LEQUAL);
      }

      // Pass 2: Pieces (tighter padding + hardware Early-Z skip of hidden stacked layers)
      bindCommon();
      gl.uniform1f(this.u.uPadImg, Math.max(2, pieceSize * 0.02));
      gl.uniform2f(this.u.uShadowShift, 0, 0);
      gl.uniform1f(this.u.uBevel, bevel);
      gl.uniform1i(this.u.uMode, 0);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
      if (useEarlyZ) {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(true);
      }
    }

    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
    return { canvas: this.canvas, w: pw, h: ph };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this._onLost, false);
    this.canvas.removeEventListener('webglcontextrestored', this._onRestored, false);
    const gl = this.gl;
    if (gl && !this.lost) {
      if (this.curvesTex) gl.deleteTexture(this.curvesTex);
      if (this.rangesTex) gl.deleteTexture(this.rangesTex);
      if (this.imageTex) gl.deleteTexture(this.imageTex);
      if (this.backImageTex) gl.deleteTexture(this.backImageTex);
      if (this.backTileTex) gl.deleteTexture(this.backTileTex);
      if (this.hqTex) gl.deleteTexture(this.hqTex);
      if (this.hqFbo) gl.deleteFramebuffer(this.hqFbo);
      if (this.quadBuf) gl.deleteBuffer(this.quadBuf);
      if (this.instBuf) gl.deleteBuffer(this.instBuf);
      if (this.vao) gl.deleteVertexArray(this.vao);
      if (this.emptyVao) gl.deleteVertexArray(this.emptyVao);
      if (this.prog) gl.deleteProgram(this.prog);
      if (this.vogelProg) gl.deleteProgram(this.vogelProg);
      if (this.blitProg) gl.deleteProgram(this.blitProg);
      if (this.depthProg) gl.deleteProgram(this.depthProg);
      try { gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
    }
    this.gl = null;
    this.canvas.width = 1;
    this.canvas.height = 1;
  }
}
