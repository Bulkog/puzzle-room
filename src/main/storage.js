// Хранение комнат на диске: <userData>/rooms/<id>/{state.json, image.*, thumb.jpg}

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRoomState, migrateState } from '../shared/room-logic.js';
import { sanitizeRoomMeta, sanitizeTags } from '../shared/library-logic.js';

export class Storage {
  constructor(baseDir, { direct = false, gallery = null } = {}) {
    this.dir = direct ? baseDir : path.join(baseDir, 'rooms');
    this.gallery = gallery;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  setGallery(gallery) {
    this.gallery = gallery || null;
  }

  setDir(dir) {
    this.dir = dir;
    fs.mkdirSync(this.dir, { recursive: true });
  }

  roomDir(id) {
    if (!/^[a-z0-9_-]+$/i.test(id)) throw new Error('bad room id');
    return path.join(this.dir, id);
  }

  list() {
    const out = [];
    for (const id of fs.readdirSync(this.dir)) {
      try {
        const s = this.loadState(id);
        const pieces = s.puzzle.cols * s.puzzle.rows;
        const groups = Object.keys(s.groups).length;
        const inBox = Object.values(s.groups).filter((g) => g.table === 'box').length;
        let thumb = null;
        const tp = path.join(this.roomDir(id), 'thumb.jpg');
        if (fs.existsSync(tp)) thumb = 'data:image/jpeg;base64,' + fs.readFileSync(tp).toString('base64');
        else if (s.image?.galleryId && this.gallery) thumb = this.gallery.thumbDataUrlById(s.image.galleryId);
        out.push({
          id, name: s.name, pieces, thumb,
          progress: pieces <= 1 ? 1 : (pieces - groups) / (pieces - 1),
          inBox,
          createdAt: s.createdAt,
          lastPlayedAt: s.stats?.lastPlayedAt || s.createdAt,
          completedAt: s.stats?.completedAt || null,
          activeMs: s.stats?.activeMs || 0,
          snaps: Object.values(s.stats?.snaps || {}).reduce((a, b) => a + b, 0),
          chaos: s.puzzle.chaos, style: s.puzzle.style,
          rotation: s.options?.rotation, flip: s.options?.flip, boxMode: s.options?.boxMode,
          meta: sanitizeRoomMeta(s.meta),
        });
      } catch (e) {
        // битая папка - пропускаем
      }
    }
    out.sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0));
    return out;
  }

  create(o) {
    const id = Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    const dir = this.roomDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const useGalleryRef = !!(o.galleryId && !o.image && this.gallery && this.gallery.readRawFile(o.galleryId));
    let imageFile = null;
    if (!useGalleryRef) {
      const ext = o.mime === 'image/png' ? 'png'
        : o.mime === 'image/webp' ? 'webp'
          : o.mime === 'video/mp4' ? 'mp4'
            : o.mime === 'video/webm' ? 'webm'
              : 'jpg';
      imageFile = 'image.' + ext;
      fs.writeFileSync(path.join(dir, imageFile), Buffer.from(o.image));
    }
    if (o.thumb) fs.writeFileSync(path.join(dir, 'thumb.jpg'), Buffer.from(o.thumb));
    if (o.backImage) fs.writeFileSync(path.join(dir, 'back.jpg'), Buffer.from(o.backImage));
    const backTransform = o.backTransform && typeof o.backTransform === 'object'
      ? {
          fit: ['stretch', 'crop', 'pad'].includes(o.backTransform.fit) ? o.backTransform.fit : 'crop',
          rot: (((o.backTransform.rot | 0) % 4) + 4) % 4,
        }
      : undefined;
    const crop = o.crop && typeof o.crop === 'object' && Number.isFinite(o.crop.w) && o.crop.w > 0 && Number.isFinite(o.crop.h) && o.crop.h > 0
      ? { x: +o.crop.x || 0, y: +o.crop.y || 0, w: +o.crop.w, h: +o.crop.h }
      : undefined;
    const state = createRoomState({
      id,
      name: String(o.name || 'Puzzle').slice(0, 80),
      image: {
        file: imageFile,
        ...(o.galleryId ? { galleryId: String(o.galleryId) } : {}),
        width: o.width | 0, height: o.height | 0, mime: o.mime,
        ...(o.isVideo ? { isVideo: true } : {}),
        ...(crop ? { crop } : {}),
        back: o.backImage ? 'back.jpg' : undefined,
        ...(backTransform ? { backTransform } : {}),
      },
      cols: o.cols | 0, rows: o.rows | 0,
      chaos: Math.max(0, Math.min(6, Math.round((+o.chaos || 0) * 100) / 100)), style: o.style === 'square' ? 'square' : 'classic',
      seed: crypto.randomBytes(8).toString('hex'),
      options: o.options || {},
      meta: o.meta,
    });
    this.saveState(state);
    return id;
  }

  loadState(id) {
    return migrateState(JSON.parse(fs.readFileSync(path.join(this.roomDir(id), 'state.json'), 'utf8')));
  }

  loadImage(state) {
    const dir = this.roomDir(state.id);
    const back = state.image.back && fs.existsSync(path.join(dir, state.image.back)) ? fs.readFileSync(path.join(dir, state.image.back)) : null;
    if (state.image.file) {
      const localPath = path.join(dir, path.basename(state.image.file));
      if (fs.existsSync(localPath)) {
        return { mime: state.image.mime || 'image/jpeg', data: fs.readFileSync(localPath), back };
      }
    }
    if (state.image.galleryId && this.gallery) {
      const raw = this.gallery.readRawFile(state.image.galleryId);
      if (raw) return { mime: raw.mime || state.image.mime || 'image/jpeg', data: raw.data, back };
    }
    throw new Error('Room image not found');
  }

  // Before deleting a gallery item, copy its media into any room still referencing it so no puzzle ever breaks.
  materializeGalleryItems(galleryIds = [], gallery = this.gallery) {
    if (!gallery || !Array.isArray(galleryIds) || !galleryIds.length) return 0;
    const targetSet = new Set(galleryIds);
    let count = 0;
    for (const id of fs.readdirSync(this.dir)) {
      try {
        const s = this.loadState(id);
        const gid = s.image?.galleryId;
        if (!gid || !targetSet.has(gid)) continue;
        const dir = this.roomDir(id);
        const hasLocal = s.image.file && fs.existsSync(path.join(dir, path.basename(s.image.file)));
        if (!hasLocal) {
          const raw = gallery.readRawFile(gid);
          if (!raw) continue;
          const ext = path.extname(raw.file).replace(/^\./, '') || 'jpg';
          const fname = 'image.' + ext;
          fs.writeFileSync(path.join(dir, fname), raw.data);
          s.image.file = fname;
          s.image.mime = raw.mime || s.image.mime;
        }
        delete s.image.galleryId;
        this.saveState(s);
        count++;
      } catch {}
    }
    return count;
  }

  timelinePath(id) { return path.join(this.roomDir(id), 'timeline.jsonl'); }

  saveState(state) {
    const dir = this.roomDir(state.id);
    const target = path.join(dir, 'state.json');
    const tmp = path.join(dir, 'state.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify(state));
    try {
      fs.renameSync(tmp, target);
    } catch {
      try { if (fs.existsSync(target)) fs.unlinkSync(target); } catch {}
      fs.renameSync(tmp, target);
    }
  }

  remove(id) {
    fs.rmSync(this.roomDir(id), { recursive: true, force: true });
  }

  rename(id, name) {
    const s = this.loadState(id);
    s.name = String(name || s.name).slice(0, 80);
    this.saveState(s);
  }

  // Сбросить прогресс: всё обратно в коробку (столы удаляются)
  reset(id) {
    const s = this.loadState(id);
    const fresh = createRoomState({
      id: s.id, name: s.name, image: s.image,
      cols: s.puzzle.cols, rows: s.puzzle.rows, chaos: s.puzzle.chaos, style: s.puzzle.style, cutV: s.puzzle.cutV ?? 1,
      seed: s.puzzle.seed + ':' + Date.now(),
      options: s.options,
      meta: s.meta,
    });
    fresh.puzzle.seed = s.puzzle.seed; // нарезка та же, раскладка новая
    fresh.createdAt = s.createdAt;
    this.saveState(fresh);
  }

  updateMeta(id, patch = {}) {
    const s = this.loadState(id);
    const cur = sanitizeRoomMeta(s.meta);
    let tags = patch.tags !== undefined ? sanitizeTags(patch.tags) : cur.tags;
    if (Array.isArray(patch.addTags) && patch.addTags.length) {
      tags = sanitizeTags([...tags, ...patch.addTags]);
    }
    if (Array.isArray(patch.removeTags) && patch.removeTags.length) {
      const rem = new Set(sanitizeTags(patch.removeTags));
      tags = tags.filter((t) => !rem.has(t));
    }
    const next = { ...cur, ...patch, tags };
    delete next.addTags;
    delete next.removeTags;
    s.meta = sanitizeRoomMeta(next);
    this.saveState(s);
    return s.meta;
  }

  batchUpdateMeta(ids = [], patch = {}) {
    let updated = 0;
    for (const id of ids) {
      try {
        this.updateMeta(id, patch);
        updated++;
      } catch {}
    }
    return updated;
  }

  clearFolder(folderId) {
    if (!folderId) return 0;
    let cleared = 0;
    for (const id of fs.readdirSync(this.dir)) {
      try {
        const s = this.loadState(id);
        if (s.meta?.folderId === folderId) {
          s.meta.folderId = null;
          this.saveState(s);
          cleared++;
        }
      } catch {}
    }
    return cleared;
  }
}
