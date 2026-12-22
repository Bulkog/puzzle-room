// Видео сборки: проигрываем записанные ходы и кодируем в MP4/WebM прямо в приложении.
// В запись попадают только моменты, когда кусочки двигались, - простой комнаты не тратит время видео.

import { el, modal, toast } from './ui.js';
import { t } from './i18n.js';
import { getSettings, setSettings } from './settings.js';
import { ROT, rectToWorld } from '../../shared/geometry.js';
import { backgroundTile } from './backgrounds.js';
import { iconSvg } from './icons.js';
import { fmtTime } from './ui.js';
import { recordEvent } from './profile.js';
import { platform } from './platform.js';

let _mp4Mod = null;
let _webmMod = null;
async function loadMp4Muxer() {
  if (!_mp4Mod) _mp4Mod = await import('../../../node_modules/mp4-muxer/build/mp4-muxer.mjs');
  return _mp4Mod;
}
async function loadWebmMuxer() {
  if (!_webmMod) _webmMod = await import('../../../node_modules/webm-muxer/build/webm-muxer.mjs');
  return _webmMod;
}

function parseTimeline(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch {}
  }
  return out;
}

export async function openVideo(game) {
  const C = game.client;
  if (!C.isHost) { toast('The host makes the video - the move recording is kept on their computer', 'info', 3500); return; }
  if (!window.VideoEncoder) { toast('This build can\'t encode video', 'error'); return; }
  const lines = parseTimeline(await platform.timeline());
  const moves = lines.filter((l) => l.u || l.d).length;
  const S = getSettings();
  const body = el('div', { class: 'video-dlg' });
  if (!moves) {
    body.append(el('p', {}, C.state.options.record === false
      ? 'Move recording is off in the room rules. Turn it on and everything from then on will be recorded.'
      : 'Nothing to show yet. Recording runs only while pieces move - assemble something and come back.'));
    modal({ title: 'Assembly video', width: 480, body });
    return;
  }
  const first = lines.find((l) => l.u || l.d)?.t, last = [...lines].reverse().find((l) => l.u || l.d)?.t;
  const seg = (key, opts, onChange) => {
    const wrap = el('div', { class: 'seg' });
    for (const [v, label] of opts) wrap.append(el('button', {
      class: 'seg-btn' + (String(getSettings()[key]) === String(v) ? ' on' : ''),
      onclick: (e) => { setSettings({ [key]: v }); for (const b of wrap.children) b.classList.remove('on'); e.currentTarget.classList.add('on'); onChange?.(); },
    }, label));
    return wrap;
  };
  const row = (label, ctrl, hint) => el('div', { class: 'set-row' }, el('div', { class: 'set-label' }, label, hint ? el('div', { class: 'set-hint' }, hint) : null), el('div', { class: 'set-ctrl' }, ctrl));
  const durVal = el('span', { class: 'set-val' }, S.videoSeconds + ' s');
  const dur = el('input', { type: 'range', min: 5, max: 240, step: 5, value: S.videoSeconds });
  dur.addEventListener('input', () => { durVal.textContent = dur.value + ' s'; setSettings({ videoSeconds: +dur.value }); });
  const holdVal = el('span', { class: 'set-val' }, (S.videoHold ?? 3) + ' s');
  const hold = el('input', { type: 'range', min: 0, max: 10, step: 1, value: S.videoHold ?? 3 });
  hold.addEventListener('input', () => { holdVal.textContent = hold.value + ' s'; setSettings({ videoHold: +hold.value }); });
  const overlay = el('input', { type: 'checkbox', checked: S.videoOverlay });
  overlay.addEventListener('change', () => setSettings({ videoOverlay: overlay.checked }));
  const smooth = el('input', { type: 'checkbox', checked: S.videoSmooth !== false });
  smooth.addEventListener('change', () => setSettings({ videoSmooth: smooth.checked }));
  const status = el('div', { class: 'video-status' });
  const bar = el('div', { class: 'bar' }, el('div', { class: 'bar-fill' }));
  const go = el('button', { class: 'btn primary big wide', html: iconSvg('film', 18) + '<span>Make video</span>' });
  let cancel = { v: false };
  body.append(
    el('p', { class: 'sp-muted' }, `Recorded moves: ${moves}. Elapsed time from first to last move: ${fmtTime(last - first)} - only active movement is included.`),
    row('Duration', el('div', { class: 'set-slider' }, dur, durVal)),
    row('Final frame', el('div', { class: 'set-slider' }, hold, holdVal), 'How long to show the result at the end'),
    row('Resolution', seg('videoRes', [[720, '720p'], [1080, '1080p'], [1440, '1440p'], [2160, '4K']])),
    row('Frames per second', seg('videoFps', [[24, '24'], [30, '30'], [60, '60']])),
    row('Format', seg('videoFormat', [['mp4', 'MP4'], ['webm', 'WebM']]), 'MP4 plays everywhere'),
    row('Camera', seg('videoCamera', [['board', 'Whole table'], ['assembly', 'Assembly area'], ['follow', 'Follow the assembly']])),
    row('Smooth piece motion', el('label', { class: 'switch' }, smooth, el('span', { class: 'slider-knob' }))),
    row('Name and progress in frame', el('label', { class: 'switch' }, overlay, el('span', { class: 'slider-knob' }))),
    status, bar, go,
  );
  bar.style.display = 'none';
  const m = modal({ title: 'Assembly video', width: 640, body, onClose: () => { cancel.v = true; } });
  go.addEventListener('click', async () => {
    if (go.dataset.busy) { cancel.v = true; return; }
    go.dataset.busy = '1';
    cancel = { v: false };
    go.innerHTML = '<span>Cancel</span>';
    bar.style.display = '';
    try {
      const res = await renderVideo(game, lines, getSettings(), (p, text) => { bar.firstChild.style.width = Math.round(p * 100) + '%'; status.textContent = text; }, cancel);
      if (!res) { status.textContent = 'Cancelled'; return; }
      status.textContent = 'Saving…';
      const safe = C.state.name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'puzzle';
      const path = await platform.saveFile({ name: t(`${safe} - timelapse.${res.ext}`), data: res.buffer, ext: res.ext, label: t(res.ext === 'mp4' ? 'MP4 video' : 'WebM video') });
      if (path) {
        recordEvent({ type: 'videoExport' });
        status.innerHTML = '';
        status.append(el('span', {}, 'Done! '), el('a', { href: '#', onclick: (e) => { e.preventDefault(); platform.showFile(path); } }, 'Show in folder'));
      } else status.textContent = 'Not saved';
    } catch (e) {
      console.error(e);
      status.textContent = 'Error: ' + e.message;
    } finally {
      delete go.dataset.busy;
      go.innerHTML = iconSvg('film', 18) + '<span>Make video</span>';
    }
  });
}

async function makeEncoder(format, W, H, fps) {
  const bitrate = Math.round(W * H * fps * 0.14);
  if (format === 'mp4') {
    for (const codec of ['avc1.640033', 'avc1.640028', 'avc1.4d0033', 'avc1.42E033']) {
      const cfg = { codec, width: W, height: H, bitrate, framerate: fps, avc: { format: 'avc' } };
      try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return { cfg, ext: 'mp4', lib: await loadMp4Muxer(), mcodec: 'avc' }; } catch {}
    }
  }
  for (const [codec, mcodec] of [['vp09.00.41.08', 'V_VP9'], ['vp09.00.10.08', 'V_VP9'], ['vp8', 'V_VP8']]) {
    const cfg = { codec, width: W, height: H, bitrate, framerate: fps };
    try { if ((await VideoEncoder.isConfigSupported(cfg)).supported) return { cfg, ext: 'webm', lib: await loadWebmMuxer(), mcodec }; } catch {}
  }
  throw new Error('No suitable video codec found');
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

export async function renderVideo(game, lines, S, onProgress, cancel) {
  const C = game.client, art = game.art, geo = C.geo;
  const H = +S.videoRes || 1080, W = Math.round((H * 16) / 9 / 2) * 2;
  const fps = +S.videoFps || 30;
  const F = Math.max(1, Math.round((+S.videoSeconds || 30) * fps));
  const holdF = Math.round((S.videoHold ?? 3) * fps);
  const enc = await makeEncoder(S.videoFormat, W, H, fps);
  const muxer = new enc.lib.Muxer({ target: new enc.lib.ArrayBufferTarget(), video: { codec: enc.mcodec, width: W, height: H, frameRate: fps }, ...(enc.ext === 'mp4' ? { fastStart: 'in-memory' } : {}) });
  let encErr = null;
  const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { encErr = e; } });
  encoder.configure(enc.cfg);

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });

  // состояние для проигрывания
  const groups = new Map();
  let zc = 0;
  const A = S.videoSmooth !== false ? Math.max(2, Math.round(fps * 0.22)) : 1;
  const apply = (line, frame) => {
    for (const e of line.snap || line.u || []) {
      const [id, table, x, y, rot, fl, pieces] = e;
      let g = groups.get(id);
      if (!g) { g = { id, pieces: pieces || [], x, y, rot, px: x, py: y, f0: -999 }; groups.set(id, g); }
      if (pieces) g.pieces = pieces;
      const cur = pose(g, frame);
      g.px = cur.x; g.py = cur.y;
      g.table = table; g.x = x; g.y = y; g.prot = g.rot; g.rot = rot; g.flipped = !!fl;
      g.f0 = line.snap ? -999 : frame;
      g.z = ++zc;
    }
    for (const id of line.d || []) groups.delete(id);
  };
  const pose = (g, frame) => {
    const t = Math.min(1, (frame - g.f0) / A);
    if (t >= 1 || g.prot !== g.rot) return { x: g.x, y: g.y, rot: g.rot };
    const e = 1 - Math.pow(1 - t, 3);
    return { x: g.px + (g.x - g.px) * e, y: g.py + (g.y - g.py) * e, rot: g.rot };
  };

  const snapIdx = lines.findIndex((l) => l.snap);
  if (snapIdx >= 0) apply(lines[snapIdx], 0);
  const events = lines.filter((l, i) => (l.u || l.d) && i > snapIdx);
  const N = events.length;

  const B = C.board, AZ = C.assembly;
  const size = Math.max(geo.pw, geo.ph);
  const fitCam = (box, pad = 0.04) => {
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    const z = Math.min(W / bw, H / bh) * (1 - pad * 2);
    return { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2, z };
  };
  const camMode = S.videoCamera || 'board';
  let cam = camMode === 'assembly'
    ? fitCam({ x0: AZ.x0 - size, y0: AZ.y0 - size, x1: AZ.x1 + size, y1: AZ.y1 + size })
    : fitCam(B);
  const followTarget = () => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
    for (const g of groups.values()) {
      if (g.table !== 'main' || g.pieces.length < 2) continue;
      const b = rectToWorld(g, C._calcBox(g, true));
      x0 = Math.min(x0, b.x0); y0 = Math.min(y0, b.y0); x1 = Math.max(x1, b.x1); y1 = Math.max(y1, b.y1); n++;
    }
    if (!n) return fitCam({ x0: AZ.x0 - size, y0: AZ.y0 - size, x1: AZ.x1 + size, y1: AZ.y1 + size });
    const minW = (AZ.x1 - AZ.x0) * 0.6, minH = (AZ.y1 - AZ.y0) * 0.6;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const w = Math.max(minW, (x1 - x0) * 1.5), h = Math.max(minH, (y1 - y0) * 1.5);
    return fitCam({ x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 });
  };

  const tile = backgroundTile(S.tableTexture, S.tableColor, S.textureStrength);
  const pat = ctx.createPattern(tile, 'repeat');
  const total = geo.count;

  const drawFrame = (frame, holding) => {
    if (camMode === 'follow') {
      const t = followTarget();
      const k = frame === 0 ? 1 : 0.06;
      cam = { x: cam.x + (t.x - cam.x) * k, y: cam.y + (t.y - cam.y) * k, z: cam.z * Math.pow(t.z / cam.z, k) };
    }
    const z = cam.z, ox = W / 2 - cam.x * z, oy = H / 2 - cam.y * z;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = S.outsideColor; ctx.fillRect(0, 0, W, H);
    ctx.setTransform(z, 0, 0, z, ox, oy);
    const br = size * (S.boardRadius ?? 0.6);
    roundRect(ctx, B.x0, B.y0, B.x1 - B.x0, B.y1 - B.y0, br);
    const tw = (size * 2.6 * S.textureScale) / tile.width;
    pat.setTransform(new DOMMatrix([tw, 0, 0, tw, 0, 0]));
    ctx.fillStyle = pat; ctx.fill();
    if (S.showAssembly && S.assemblyStyle !== 'none') {
      roundRect(ctx, AZ.x0 - size * 0.15, AZ.y0 - size * 0.15, AZ.x1 - AZ.x0 + size * 0.3, AZ.y1 - AZ.y0 + size * 0.3, size * 0.3);
      ctx.setLineDash(S.assemblyStyle === 'dashed' ? [size * 0.25, size * 0.18] : []);
      ctx.lineWidth = size * 0.03; ctx.strokeStyle = `rgba(255,255,255,${0.3 * S.assemblyOpacity})`; ctx.stroke(); ctx.setLineDash([]);
    }
    const list = [...groups.values()].filter((g) => g.table === 'main').sort((a, b) => a.z - b.z);
    if (game.gl && !game.gl.lost) {
      const batch = [];
      for (const g of list) {
        const p = pose(g, frame);
        const m = ROT[p.rot];
        for (const pid of g.pieces) {
          batch.push({ pid, x: p.x, y: p.y, c: m[0], s: m[1], lift: 1, cx: 0, cy: 0, flipS: 1, fcx: 0, alpha: 1, flipped: g.flipped });
        }
      }
      const solvedSeamless = groups.size === 1 && S.hideCompletedSeams !== false;
      const res = game.gl.renderBatch(batch, {
        camX: cam.x, camY: cam.y, zoom: z, cssW: W, cssH: H, pw: W, ph: H,
        settings: solvedSeamless ? { ...S, seamStyle: 'seamless' } : S,
        fairLight: !!C.state.options.rotation && C.state.options.fairLight !== false, mode: 'full',
      });
      if (res) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(res.canvas, 0, 0, res.w, res.h, 0, 0, W, H);
      }
    } else if (art?.levels && art?.sprites) {
      const ratio = art.scale / z;
      for (const g of list) {
        const p = pose(g, frame);
        const m = ROT[p.rot];
        ctx.setTransform(z * m[0], z * m[1], z * m[2], z * m[3], z * p.x + ox, z * p.y + oy);
        const levels = g.flipped && art.backLevels ? art.backLevels : art.levels;
        const L = Math.max(0, Math.min(levels.length - 1, Math.floor(Math.log2(Math.max(1, ratio)))));
        const atl = levels[L], ls = 1 / (1 << L);
        for (const pid of g.pieces) {
          const sp = art.sprites[pid];
          ctx.drawImage(atl[sp.atlas], sp.sx * ls, sp.sy * ls, sp.sw * ls, sp.sh * ls, sp.ox, sp.oy, sp.w, sp.h);
        }
      }
    }
    if (S.videoOverlay) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const u = H / 1080;
      const prog = total <= 1 ? 1 : (total - groups.size) / (total - 1);
      const label = t(`${C.state.name}`), sub = holding && prog >= 0.999 ? t('Complete!') : t(`${Math.floor(prog * 100)}%  ·  ${total} pieces`);
      ctx.font = `700 ${Math.round(30 * u)}px system-ui, 'Segoe UI', sans-serif`;
      const tw1 = ctx.measureText(label).width;
      ctx.font = `500 ${Math.round(22 * u)}px system-ui, 'Segoe UI', sans-serif`;
      const tw2 = ctx.measureText(sub).width;
      const bw = Math.max(tw1, tw2) + 48 * u, bh = 96 * u;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      roundRect(ctx, 32 * u, H - bh - 32 * u, bw, bh, 18 * u); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.textBaseline = 'top';
      ctx.font = `700 ${Math.round(30 * u)}px system-ui, 'Segoe UI', sans-serif`;
      ctx.fillText(label, 56 * u, H - bh - 32 * u + 16 * u);
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.font = `500 ${Math.round(22 * u)}px system-ui, 'Segoe UI', sans-serif`;
      ctx.fillText(sub, 56 * u, H - bh - 32 * u + 56 * u);
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.fillRect(32 * u, H - 32 * u - 6 * u, bw, 6 * u);
      ctx.fillStyle = S.accent || '#e9a84c';
      ctx.fillRect(32 * u, H - 32 * u - 6 * u, bw * prog, 6 * u);
    }
  };

  let applied = 0;
  const totalFrames = F + holdF;
  for (let i = 0; i < totalFrames; i++) {
    if (cancel.v) { encoder.close(); return null; }
    if (encErr) throw encErr;
    if (i < F) {
      const want = Math.round(((i + 1) / F) * N);
      while (applied < want) apply(events[applied++], i);
    }
    drawFrame(i, i >= F);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    while (encoder.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 4));
    if (i % 5 === 0) {
      onProgress(i / totalFrames, `Frame ${i + 1} of ${totalFrames}`);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  await encoder.flush();
  encoder.close();
  muxer.finalize();
  onProgress(1, 'Done');
  return { buffer: muxer.target.buffer, ext: enc.ext };
}
