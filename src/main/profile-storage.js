// Хранение переключаемых профилей и их аватаров:
// <userData>/profiles/profiles.json
// <userData>/profiles/avatars/<profileId>.<ext>
// <userData>/profiles/<profileId>/rooms/ - изолированные комнаты каждого профиля

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createProfile, migrateProfile } from '../shared/profile-logic.js';

function writeJsonAtomic(filePath, obj) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch {}
    fs.renameSync(tmp, filePath);
  }
}

function validId(id) {
  return typeof id === 'string' && /^[a-z0-9_-]{3,40}$/i.test(id);
}

export class ProfileStorage {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.baseDir = path.join(userDataDir, 'profiles');
    this.avatarsDir = path.join(this.baseDir, 'avatars');
    this.file = path.join(this.baseDir, 'profiles.json');
    fs.mkdirSync(this.baseDir, { recursive: true });
    fs.mkdirSync(this.avatarsDir, { recursive: true });
    this.data = this._loadOrInit();
  }

  _loadOrInit() {
    if (fs.existsSync(this.file)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        const list = Array.isArray(raw.profiles) ? raw.profiles.map(migrateProfile) : [];
        if (list.length) {
          const activeId = list.some((p) => p.id === raw.activeId) ? raw.activeId : list[0].id;
          const out = { v: 1, activeId, profiles: list };
          for (const p of list) fs.mkdirSync(this.roomsDir(p.id), { recursive: true });
          return out;
        }
      } catch (e) {
        console.error('profiles.json load failed, recreating', e);
      }
    }
    // Первый запуск: создаём дефолтный профиль и переносим старые комнаты из <userData>/rooms
    const id = 'p_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
    const first = createProfile({ id, name: 'Player', color: '#e9a84c' });
    first._fresh = true; // подсказка renderer синхронизировать ник/цвет из localStorage при первом старте
    const roomsDir = this.roomsDir(id);
    fs.mkdirSync(roomsDir, { recursive: true });
    this._migrateLegacyRooms(roomsDir);
    const out = { v: 1, activeId: id, profiles: [first] };
    this._save(out);
    return out;
  }

  _migrateLegacyRooms(targetRoomsDir) {
    const legacyDir = path.join(this.userDataDir, 'rooms');
    if (!fs.existsSync(legacyDir)) return;
    try {
      const entries = fs.readdirSync(legacyDir);
      for (const name of entries) {
        const src = path.join(legacyDir, name);
        const dst = path.join(targetRoomsDir, name);
        if (fs.existsSync(dst)) continue;
        try {
          fs.renameSync(src, dst);
        } catch {
          fs.cpSync(src, dst, { recursive: true });
          fs.rmSync(src, { recursive: true, force: true });
        }
      }
      // если старая папка осталась пустой - убираем её, чтобы не путать
      if (fs.readdirSync(legacyDir).length === 0) fs.rmdirSync(legacyDir);
    } catch (e) {
      console.error('legacy rooms migration failed', e);
    }
  }

  _save(data = this.data) {
    writeJsonAtomic(this.file, data);
  }

  roomsDir(id) {
    if (!validId(id)) throw new Error('bad profile id');
    return path.join(this.baseDir, id, 'rooms');
  }

  activeRoomsDir() {
    return this.roomsDir(this.data.activeId);
  }

  galleryDir(id) {
    if (!validId(id)) throw new Error('bad profile id');
    return path.join(this.baseDir, id, 'gallery');
  }

  activeGalleryDir() {
    return this.galleryDir(this.data.activeId);
  }

  activeProfile() {
    return this.data.profiles.find((p) => p.id === this.data.activeId) || this.data.profiles[0];
  }

  avatarDataUrl(profile) {
    if (!profile || profile.avatar?.kind !== 'custom' || !profile.avatar.file) return null;
    const file = path.basename(profile.avatar.file);
    const full = path.join(this.avatarsDir, file);
    if (!fs.existsSync(full)) return null;
    try {
      const buf = fs.readFileSync(full);
      const ext = path.extname(file).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/webp';
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch {
      return null;
    }
  }

  _attachAvatar(p) {
    return { ...p, avatarData: this.avatarDataUrl(p) };
  }

  getState() {
    return {
      activeId: this.data.activeId,
      profiles: this.data.profiles.map((p) => this._attachAvatar(p)),
    };
  }

  create({ name, color, avatarPreset } = {}) {
    const id = 'p_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
    const p = createProfile({ id, name: name || 'Player', color: color || '#e9a84c', avatarPreset });
    fs.mkdirSync(this.roomsDir(id), { recursive: true });
    this.data.profiles.push(p);
    this.data.activeId = id;
    this._save();
    return this.getState();
  }

  switchTo(id) {
    if (!validId(id)) throw new Error('bad profile id');
    const target = this.data.profiles.find((p) => p.id === id);
    if (!target) throw new Error('Profile not found');
    this.data.activeId = id;
    target.lastActiveAt = Date.now();
    fs.mkdirSync(this.roomsDir(id), { recursive: true });
    this._save();
    return this.getState();
  }

  saveProfile(updated) {
    if (!updated || !validId(updated.id)) throw new Error('bad profile');
    const idx = this.data.profiles.findIndex((p) => p.id === updated.id);
    if (idx < 0) throw new Error('Profile not found');
    const clean = migrateProfile(updated);
    delete clean._fresh;
    delete clean.avatarData;
    this.data.profiles[idx] = clean;
    this._save();
    return this._attachAvatar(clean);
  }

  saveAvatar(id, dataUrl) {
    if (!validId(id)) throw new Error('bad profile id');
    const p = this.data.profiles.find((x) => x.id === id);
    if (!p) throw new Error('Profile not found');
    if (!dataUrl) {
      this._removeAvatarFile(p);
      p.avatar = { kind: 'preset', id: 'puzzle' };
      this._save();
      return this._attachAvatar(p);
    }
    const m = /^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl));
    if (!m) throw new Error('Unsupported image format');
    if (String(dataUrl).length > 512 * 1024) throw new Error('Image is too large');
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const buf = Buffer.from(m[2], 'base64');
    this._removeAvatarFile(p);
    const filename = `${id}.${ext}`;
    fs.writeFileSync(path.join(this.avatarsDir, filename), buf);
    p.avatar = { kind: 'custom', file: filename };
    this._save();
    return this._attachAvatar(p);
  }

  _removeAvatarFile(p) {
    if (p?.avatar?.kind === 'custom' && p.avatar.file) {
      const full = path.join(this.avatarsDir, path.basename(p.avatar.file));
      try { if (fs.existsSync(full)) fs.unlinkSync(full); } catch {}
    }
  }

  delete(id) {
    if (!validId(id)) throw new Error('bad profile id');
    if (this.data.profiles.length <= 1) throw new Error('Cannot delete the only profile');
    const idx = this.data.profiles.findIndex((p) => p.id === id);
    if (idx < 0) throw new Error('Profile not found');
    const [removed] = this.data.profiles.splice(idx, 1);
    this._removeAvatarFile(removed);
    try { fs.rmSync(path.join(this.baseDir, id), { recursive: true, force: true }); } catch {}
    if (this.data.activeId === id) {
      this.data.activeId = this.data.profiles[0].id;
    }
    this._save();
    return this.getState();
  }
}
