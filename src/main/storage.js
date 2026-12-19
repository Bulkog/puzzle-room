// Хранение комнат на диске: <userData>/rooms/<id>/{state.json, image.*, thumb.jpg}

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRoomState, migrateState } from '../shared/room-logic.js';

export class Storage {
  constructor(baseDir) {
    this.dir = path.join(baseDir, 'rooms');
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
      chaos: o.chaos | 0, style: o.style === 'square' ? 'square' : 'classic',
      seed: crypto.randomBytes(8).toString('hex'),
      options: o.options || {},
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
    const tmp = path.join(dir, 'state.json.tmp');
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, path.join(dir, 'state.json'));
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
      cols: s.puzzle.cols, rows: s.puzzle.rows, chaos: s.puzzle.chaos, style: s.puzzle.style,
      seed: s.puzzle.seed + ':' + Date.now(),
      options: s.options,
    });
    fresh.puzzle.seed = s.puzzle.seed; // нарезка та же, раскладка новая
    fresh.createdAt = s.createdAt;
    this.saveState(fresh);
  }
}
