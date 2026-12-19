// Хранение комнат на диске: <userData>/rooms/<id>/{state.json, image.*, thumb.jpg}

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRoomState, migrateState } from '../shared/room-logic.js';
import { sanitizeRoomMeta, sanitizeTags } from '../shared/library-logic.js';

export class Storage {
  constructor(baseDir, { direct = false } = {}) {
    this.dir = direct ? baseDir : path.join(baseDir, 'rooms');
    fs.mkdirSync(this.dir, { recursive: true });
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
        // битая папка — пропускаем
      }
    }
    out.sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0));
    return out;
  }

  create(o) {
    const id = Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    const dir = this.roomDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const ext = o.mime === 'image/png' ? 'png' : o.mime === 'image/webp' ? 'webp' : 'jpg';
    fs.writeFileSync(path.join(dir, 'image.' + ext), Buffer.from(o.image));
    if (o.thumb) fs.writeFileSync(path.join(dir, 'thumb.jpg'), Buffer.from(o.thumb));
    if (o.backImage) fs.writeFileSync(path.join(dir, 'back.jpg'), Buffer.from(o.backImage));
    const state = createRoomState({
      id,
      name: String(o.name || 'Пазл').slice(0, 80),
      image: { file: 'image.' + ext, width: o.width | 0, height: o.height | 0, mime: o.mime, back: o.backImage ? 'back.jpg' : undefined },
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
    return { mime: state.image.mime || 'image/jpeg', data: fs.readFileSync(path.join(dir, state.image.file)), back };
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
