// Экспорт и импорт профилей в переносимый бинарный пакет (.prprofile)
// Формат PRPF v1:
//   [0..3]   ASCII 'PRPF'
//   [4..5]   uint16 BE version (1)
//   [6..9]   uint32 BE manifestLength
//   [10..]   UTF-8 JSON manifest
//   [...]    сырые / gzip-сжатые бинарные блобы (аватар, картинки комнат, state.json, timeline.jsonl)

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createProfile, migrateProfile, levelFromXp } from '../shared/profile-logic.js';
import { migrateState } from '../shared/room-logic.js';
import { sanitizeFolders } from '../shared/library-logic.js';
import { sanitizeGalleryPacks, sanitizeGalleryItem, extForMime } from '../shared/gallery-logic.js';

export const ARCHIVE_MAGIC = Buffer.from('PRPF', 'ascii');
export const ARCHIVE_VERSION = 1;
export const ARCHIVE_EXT = 'prprofile';

const HEADER_SIZE = 10;
const CHUNK_SIZE = 256 * 1024;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_AVATAR_BYTES = 512 * 1024;
const MAX_THUMB_BYTES = 256 * 1024;
const MAX_GZIP_OUT_BYTES = 64 * 1024 * 1024;

function validRoomId(id) {
  return typeof id === 'string' && /^[a-z0-9_-]{2,64}$/i.test(id);
}

export function detectImageExt(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) return 'webp';
  return null;
}

function extToMime(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  if (e === 'png') return 'image/png';
  if (e === 'webp') return 'image/webp';
  return 'image/jpeg';
}

function safeImageFile(name, fallback = 'image.jpg') {
  const base = path.basename(String(name || ''));
  if (/^[a-z0-9_.-]+\.(jpg|jpeg|png|webp|gif|bmp|avif|mp4|m4v|webm|mov|ogv)$/i.test(base)) return base;
  return fallback;
}

function readProfileGallery(galleryDir) {
  const out = { packs: [], items: [], totalBytes: 0 };
  if (!galleryDir || !fs.existsSync(galleryDir)) return out;
  const idxPath = path.join(galleryDir, 'index.json');
  if (!fs.existsSync(idxPath)) return out;
  try {
    const raw = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    out.packs = sanitizeGalleryPacks(raw.packs);
    const filesDir = path.join(galleryDir, 'files');
    const thumbsDir = path.join(galleryDir, 'thumbs');
    for (const it of Array.isArray(raw.items) ? raw.items : []) {
      if (!it?.id || !it.file) continue;
      const safeFile = safeImageFile(it.file, '');
      if (!safeFile) continue;
      const filePath = path.join(filesDir, safeFile);
      const fileBytes = fileSizeSafe(filePath);
      if (!fileBytes) continue;
      const safeThumb = it.thumb ? safeImageFile(it.thumb, '') : '';
      const thumbPath = safeThumb ? path.join(thumbsDir, safeThumb) : null;
      const thumbBytes = thumbPath ? fileSizeSafe(thumbPath) : 0;
      out.items.push({
        meta: { ...it, file: safeFile, thumb: thumbBytes ? safeThumb : null },
        filePath,
        thumbPath: thumbBytes ? thumbPath : null,
        bytes: fileBytes + thumbBytes,
      });
      out.totalBytes += fileBytes + thumbBytes;
    }
  } catch {}
  return out;
}

function fileSizeSafe(p) {
  try {
    const st = fs.statSync(p);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

function listProfileRooms(roomsDir, galleryDir = null) {
  const out = [];
  if (!fs.existsSync(roomsDir)) return out;
  const galMap = new Map();
  if (galleryDir) {
    const gal = readProfileGallery(galleryDir);
    for (const entry of gal.items) galMap.set(entry.meta.id, entry);
  }
  for (const id of fs.readdirSync(roomsDir)) {
    if (!validRoomId(id)) continue;
    const dir = path.join(roomsDir, id);
    const statePath = path.join(dir, 'state.json');
    if (!fs.existsSync(statePath)) continue;
    try {
      const state = migrateState(JSON.parse(fs.readFileSync(statePath, 'utf8')));
      let imageFile = safeImageFile(state.image?.file, 'image.jpg');
      let imagePath = state.image?.file ? path.join(dir, imageFile) : '';
      let galEntry = null;
      if (!imagePath || !fs.existsSync(imagePath)) {
        galEntry = state.image?.galleryId ? galMap.get(state.image.galleryId) : null;
        if (!galEntry) continue;
        imagePath = galEntry.filePath;
        imageFile = 'image.' + (path.extname(galEntry.meta.file).replace(/^\./, '') || 'jpg');
      }

      const backFile = state.image?.back ? safeImageFile(state.image.back, '') : null;
      const backPath = backFile ? path.join(dir, backFile) : null;
      const hasBack = !!(backPath && fs.existsSync(backPath));

      const thumbPath = path.join(dir, 'thumb.jpg');
      const hasThumb = fs.existsSync(thumbPath);

      const timelinePath = path.join(dir, 'timeline.jsonl');
      const hasTimeline = fs.existsSync(timelinePath);

      const pieces = state.puzzle.cols * state.puzzle.rows;
      const groups = Object.keys(state.groups || {}).length;
      const progress = pieces <= 1 ? 1 : (pieces - groups) / (pieces - 1);

      const stateBytes = fileSizeSafe(statePath);
      const imageBytes = fileSizeSafe(imagePath) + (hasBack ? fileSizeSafe(backPath) : 0) + (hasThumb ? fileSizeSafe(thumbPath) : 0);
      const timelineBytes = hasTimeline ? fileSizeSafe(timelinePath) : 0;

      let thumb = null;
      if (hasThumb && fileSizeSafe(thumbPath) <= MAX_THUMB_BYTES) {
        try {
          thumb = 'data:image/jpeg;base64,' + fs.readFileSync(thumbPath).toString('base64');
        } catch {}
      }

      out.push({
        id,
        dir,
        state,
        name: state.name || 'Puzzle',
        pieces,
        progress,
        lastPlayedAt: state.stats?.lastPlayedAt || state.createdAt || 0,
        completedAt: state.stats?.completedAt || null,
        imageFile,
        imagePath,
        backFile: hasBack ? backFile : null,
        backPath: hasBack ? backPath : null,
        thumbPath: hasThumb ? thumbPath : null,
        hasThumb,
        thumb,
        timelinePath: hasTimeline ? timelinePath : null,
        hasTimeline,
        stateBytes,
        imageBytes,
        timelineBytes,
        totalBytes: stateBytes + imageBytes + timelineBytes,
      });
    } catch {
      // битая папка комнаты - пропускаем
    }
  }
  out.sort((a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0));
  return out;
}

// Сводка профиля и его комнат для диалога экспорта
export function getProfileExportInfo(profileStorage, profileId) {
  const p = profileStorage.data.profiles.find((x) => x.id === profileId);
  if (!p) throw new Error('Profile not found');

  let avatarBytes = 0;
  let hasCustomAvatar = false;
  if (p.avatar?.kind === 'custom' && p.avatar.file) {
    const full = path.join(profileStorage.avatarsDir, path.basename(p.avatar.file));
    avatarBytes = fileSizeSafe(full);
    hasCustomAvatar = avatarBytes > 0;
  }

  const rooms = listProfileRooms(profileStorage.roomsDir(profileId), profileStorage.galleryDir(profileId)).map((r) => ({
    id: r.id,
    name: r.name,
    pieces: r.pieces,
    progress: r.progress,
    completedAt: r.completedAt,
    thumb: r.thumb,
    hasTimeline: r.hasTimeline,
    imageBytes: r.imageBytes,
    stateBytes: r.stateBytes,
    timelineBytes: r.timelineBytes,
    totalBytes: r.totalBytes,
  }));

  const gal = readProfileGallery(profileStorage.galleryDir(profileId));
  const friendsBytes = Buffer.byteLength(JSON.stringify(p.friends || []), 'utf8');
  const progressBytes = Buffer.byteLength(JSON.stringify({ xp: p.xp, achievements: p.achievements, stats: p.stats }), 'utf8');
  const appearanceBytes = avatarBytes + 1024;

  return {
    profile: {
      id: p.id,
      name: p.name,
      level: levelFromXp(p.xp).level,
      hasCustomAvatar,
      achievementsCount: Object.keys(p.achievements || {}).length,
      friendsCount: (p.friends || []).length,
      puzzlesCompleted: p.stats?.puzzlesCompleted || 0,
      snaps: p.stats?.snaps || 0,
    },
    sizes: { appearanceBytes, progressBytes, friendsBytes, galleryBytes: gal.totalBytes },
    gallery: { count: gal.items.length, packsCount: gal.packs.length, totalBytes: gal.totalBytes },
    rooms,
  };
}

// Экспорт профиля в бинарный файл PRPF (.prprofile)
export function exportProfileArchive(profileStorage, profileId, filePath, options = {}) {
  const p = profileStorage.data.profiles.find((x) => x.id === profileId);
  if (!p) throw new Error('Profile not found');

  const incAppearance = options.appearance !== false;
  const incProgress = options.progress !== false;
  const incFriends = options.friends !== false;
  const incRooms = options.rooms !== false;
  const incTimelines = incRooms && options.timelines !== false;
  const incGallery = options.gallery !== false;
  const wantedRoomIds = Array.isArray(options.roomIds) ? new Set(options.roomIds) : null;

  const blobEntries = []; // { key, encoding, size, buf? | filePath? }
  const blobsMeta = {};
  let cursor = 0;

  const addBufferBlob = (key, buf, encoding = 'raw') => {
    blobsMeta[key] = { offset: cursor, length: buf.length, encoding };
    blobEntries.push({ key, encoding, size: buf.length, buf });
    cursor += buf.length;
  };

  const addFileBlob = (key, srcPath) => {
    const size = fileSizeSafe(srcPath);
    blobsMeta[key] = { offset: cursor, length: size, encoding: 'raw' };
    blobEntries.push({ key, encoding: 'raw', size, filePath: srcPath });
    cursor += size;
  };

  // Профильная часть манифеста
  const exportedProfile = {
    name: p.name,
    color: p.color,
    createdAt: p.createdAt,
  };

  let avatarMeta = null;
  if (incAppearance) {
    exportedProfile.bio = p.bio || '';
    exportedProfile.frame = p.frame || 'none';
    exportedProfile.banner = p.banner || 'warm_wood';
    exportedProfile.title = p.title || 'newcomer';
    exportedProfile.showcase = Array.isArray(p.showcase) ? p.showcase.slice(0, 3) : [];
    exportedProfile.avatar = p.avatar?.kind === 'custom'
      ? { kind: 'custom' }
      : { kind: 'preset', id: p.avatar?.id || 'puzzle' };

    if (p.avatar?.kind === 'custom' && p.avatar.file) {
      const avPath = path.join(profileStorage.avatarsDir, path.basename(p.avatar.file));
      if (fs.existsSync(avPath)) {
        const avBuf = fs.readFileSync(avPath);
        const ext = detectImageExt(avBuf);
        if (ext && avBuf.length <= MAX_AVATAR_BYTES) {
          addBufferBlob('avatar', avBuf, 'raw');
          avatarMeta = { blob: 'avatar', ext, mime: extToMime(ext), size: avBuf.length };
        }
      }
    }
  }

  if (incProgress) {
    exportedProfile.xp = p.xp || 0;
    exportedProfile.achievements = p.achievements || {};
    exportedProfile.stats = p.stats || {};
  }

  if (incFriends) {
    exportedProfile.friends = Array.isArray(p.friends) ? p.friends : [];
  }

  if (incRooms && Array.isArray(p.folders) && p.folders.length) {
    exportedProfile.folders = sanitizeFolders(p.folders);
  }

  // Комнаты и их картинки
  const exportedRooms = [];
  if (incRooms) {
    const allRooms = listProfileRooms(profileStorage.roomsDir(profileId), profileStorage.galleryDir(profileId));
    for (const r of allRooms) {
      if (wantedRoomIds && !wantedRoomIds.has(r.id)) continue;

      const prefix = `room:${r.id}:`;
      const stateGz = zlib.gzipSync(fs.readFileSync(path.join(r.dir, 'state.json')));
      addBufferBlob(prefix + 'state', stateGz, 'gzip');
      addFileBlob(prefix + 'image', r.imagePath);

      const roomBlobs = {
        state: prefix + 'state',
        image: prefix + 'image',
      };

      if (r.hasThumb && r.thumbPath) {
        addFileBlob(prefix + 'thumb', r.thumbPath);
        roomBlobs.thumb = prefix + 'thumb';
      }
      if (r.backFile && r.backPath) {
        addFileBlob(prefix + 'back', r.backPath);
        roomBlobs.back = prefix + 'back';
      }
      let hasTimeline = false;
      let timelineBytes = 0;
      if (incTimelines && r.hasTimeline && r.timelinePath) {
        const tlGz = zlib.gzipSync(fs.readFileSync(r.timelinePath));
        addBufferBlob(prefix + 'timeline', tlGz, 'gzip');
        roomBlobs.timeline = prefix + 'timeline';
        hasTimeline = true;
        timelineBytes = tlGz.length;
      }

      exportedRooms.push({
        id: r.id,
        name: r.name,
        pieces: r.pieces,
        progress: r.progress,
        completedAt: r.completedAt,
        imageFile: r.imageFile,
        backFile: r.backFile,
        hasThumb: r.hasThumb,
        hasTimeline,
        totalBytes: stateGz.length + r.imageBytes + timelineBytes,
        timelineBytes,
        blobs: roomBlobs,
      });
    }
  }

  // Image gallery & packs
  let exportedGallery = null;
  if (incGallery) {
    const gal = readProfileGallery(profileStorage.galleryDir(profileId));
    if (gal.items.length || gal.packs.length) {
      const gItems = [];
      for (const entry of gal.items) {
        const prefix = `gal:${entry.meta.id}:`;
        addFileBlob(prefix + 'file', entry.filePath);
        const blobs = { file: prefix + 'file' };
        if (entry.thumbPath) {
          addFileBlob(prefix + 'thumb', entry.thumbPath);
          blobs.thumb = prefix + 'thumb';
        }
        gItems.push({ ...entry.meta, blobs });
      }
      exportedGallery = {
        packs: gal.packs,
        items: gItems,
        totalBytes: gal.totalBytes,
      };
    }
  }

  const manifest = {
    v: ARCHIVE_VERSION,
    exportedAt: Date.now(),
    includes: {
      appearance: incAppearance,
      progress: incProgress,
      friends: incFriends,
      rooms: incRooms && exportedRooms.length > 0,
      timelines: incTimelines && exportedRooms.some((r) => r.hasTimeline),
      gallery: !!exportedGallery,
    },
    profile: exportedProfile,
    avatar: avatarMeta,
    rooms: exportedRooms,
    gallery: exportedGallery,
    blobs: blobsMeta,
  };

  const manifestBuf = Buffer.from(JSON.stringify(manifest), 'utf8');
  if (manifestBuf.length > MAX_MANIFEST_BYTES) {
    throw new Error('Profile manifest exceeds the size limit');
  }

  const header = Buffer.alloc(HEADER_SIZE);
  ARCHIVE_MAGIC.copy(header, 0);
  header.writeUInt16BE(ARCHIVE_VERSION, 4);
  header.writeUInt32BE(manifestBuf.length, 6);

  const tmpPath = filePath + '.tmp';
  let outFd = null;
  try {
    outFd = fs.openSync(tmpPath, 'w');
    fs.writeSync(outFd, header);
    fs.writeSync(outFd, manifestBuf);

    const chunk = Buffer.allocUnsafe(CHUNK_SIZE);
    for (const entry of blobEntries) {
      if (entry.buf) {
        fs.writeSync(outFd, entry.buf);
      } else if (entry.filePath) {
        const inFd = fs.openSync(entry.filePath, 'r');
        try {
          let remaining = entry.size;
          let pos = 0;
          while (remaining > 0) {
            const toRead = Math.min(CHUNK_SIZE, remaining);
            const n = fs.readSync(inFd, chunk, 0, toRead, pos);
            if (n <= 0) throw new Error('Unexpected end of file while exporting');
            fs.writeSync(outFd, chunk, 0, n);
            pos += n;
            remaining -= n;
          }
        } finally {
          fs.closeSync(inFd);
        }
      }
    }
    fs.closeSync(outFd);
    outFd = null;

    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch {}
      fs.renameSync(tmpPath, filePath);
    }
  } catch (e) {
    if (outFd != null) { try { fs.closeSync(outFd); } catch {} }
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
    throw e;
  }

  return {
    filePath,
    size: fileSizeSafe(filePath),
    roomsCount: exportedRooms.length,
    galleryCount: exportedGallery?.items?.length || 0,
    includes: manifest.includes,
  };
}

// Чтение и валидация заголовка + манифеста
function openArchiveForRead(filePath) {
  const st = fs.statSync(filePath);
  if (!st.isFile() || st.size < HEADER_SIZE) {
    throw new Error('File is not a Puzzle Room profile archive');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(HEADER_SIZE);
    const n = fs.readSync(fd, header, 0, HEADER_SIZE, 0);
    if (n < HEADER_SIZE || !header.subarray(0, 4).equals(ARCHIVE_MAGIC)) {
      throw new Error('File is not a Puzzle Room profile archive');
    }
    const version = header.readUInt16BE(4);
    if (version !== ARCHIVE_VERSION) {
      throw new Error(`Unsupported profile archive version: ${version}`);
    }
    const manifestLen = header.readUInt32BE(6);
    if (manifestLen <= 0 || manifestLen > MAX_MANIFEST_BYTES || HEADER_SIZE + manifestLen > st.size) {
      throw new Error('Profile archive is corrupted');
    }

    const manifestBuf = Buffer.alloc(manifestLen);
    const mn = fs.readSync(fd, manifestBuf, 0, manifestLen, HEADER_SIZE);
    if (mn < manifestLen) throw new Error('Profile archive is corrupted');

    let manifest;
    try {
      manifest = JSON.parse(manifestBuf.toString('utf8'));
    } catch {
      throw new Error('Profile archive is corrupted');
    }

    const blobBase = HEADER_SIZE + manifestLen;
    const blobs = manifest?.blobs && typeof manifest.blobs === 'object' ? manifest.blobs : {};
    for (const [key, b] of Object.entries(blobs)) {
      if (
        !b ||
        !Number.isInteger(b.offset) || b.offset < 0 ||
        !Number.isInteger(b.length) || b.length < 0 ||
        blobBase + b.offset + b.length > st.size
      ) {
        throw new Error(`Profile archive is corrupted (${key})`);
      }
    }

    return { fd, fileSize: st.size, blobBase, manifest };
  } catch (e) {
    try { fs.closeSync(fd); } catch {}
    throw e;
  }
}

function readBlobBuffer(fd, blobBase, blobs, key, maxRawBytes = MAX_GZIP_OUT_BYTES) {
  const b = blobs?.[key];
  if (!b) return null;
  if (b.length > maxRawBytes) throw new Error('Archive data block is too large');
  const buf = Buffer.alloc(b.length);
  if (b.length > 0) {
    const n = fs.readSync(fd, buf, 0, b.length, blobBase + b.offset);
    if (n < b.length) throw new Error('Profile archive is corrupted');
  }
  if (b.encoding === 'gzip') {
    return zlib.gunzipSync(buf, { maxOutputLength: MAX_GZIP_OUT_BYTES });
  }
  return buf;
}

function copyBlobToFile(fd, blobBase, blobs, key, destPath) {
  const b = blobs?.[key];
  if (!b) return false;
  if (b.encoding === 'gzip') {
    const data = readBlobBuffer(fd, blobBase, blobs, key, MAX_GZIP_OUT_BYTES);
    fs.writeFileSync(destPath, data);
    return true;
  }
  const outFd = fs.openSync(destPath, 'w');
  try {
    const chunk = Buffer.allocUnsafe(CHUNK_SIZE);
    let remaining = b.length;
    let pos = blobBase + b.offset;
    while (remaining > 0) {
      const toRead = Math.min(CHUNK_SIZE, remaining);
      const n = fs.readSync(fd, chunk, 0, toRead, pos);
      if (n <= 0) throw new Error('Profile archive is corrupted');
      fs.writeSync(outFd, chunk, 0, n);
      pos += n;
      remaining -= n;
    }
  } finally {
    fs.closeSync(outFd);
  }
  return true;
}

// Быстрый просмотр содержимого архива для диалога импорта (без распаковки больших картинок)
export function inspectProfileArchive(filePath) {
  const { fd, fileSize, blobBase, manifest } = openArchiveForRead(filePath);
  try {
    const p = manifest.profile || {};
    const inc = manifest.includes || {};
    let avatarData = null;
    if (manifest.avatar?.blob && manifest.blobs?.[manifest.avatar.blob]) {
      const meta = manifest.blobs[manifest.avatar.blob];
      if (meta.length <= MAX_AVATAR_BYTES) {
        const avBuf = readBlobBuffer(fd, blobBase, manifest.blobs, manifest.avatar.blob, MAX_AVATAR_BYTES);
        const ext = detectImageExt(avBuf);
        if (ext) avatarData = `data:${extToMime(ext)};base64,${avBuf.toString('base64')}`;
      }
    }

    const roomsRaw = Array.isArray(manifest.rooms) ? manifest.rooms : [];
    const rooms = roomsRaw.map((r) => {
      let thumb = null;
      const thumbKey = r?.blobs?.thumb;
      if (thumbKey && manifest.blobs?.[thumbKey] && manifest.blobs[thumbKey].length <= MAX_THUMB_BYTES) {
        try {
          const tb = readBlobBuffer(fd, blobBase, manifest.blobs, thumbKey, MAX_THUMB_BYTES);
          const ext = detectImageExt(tb);
          if (ext) thumb = `data:${extToMime(ext)};base64,${tb.toString('base64')}`;
        } catch {}
      }
      return {
        id: String(r.id || ''),
        name: String(r.name || 'Puzzle'),
        pieces: Number(r.pieces) || 0,
        progress: Number(r.progress) || 0,
        completedAt: r.completedAt || null,
        hasTimeline: !!r.hasTimeline,
        totalBytes: Number(r.totalBytes) || 0,
        timelineBytes: Number(r.timelineBytes) || 0,
        thumb,
      };
    });

    const lv = levelFromXp(Number(p.xp) || 0);
    const galMan = manifest.gallery && typeof manifest.gallery === 'object' ? manifest.gallery : null;
    const galItemsCount = Array.isArray(galMan?.items) ? galMan.items.length : 0;
    const galPacksCount = Array.isArray(galMan?.packs) ? galMan.packs.length : 0;
    return {
      version: manifest.v || ARCHIVE_VERSION,
      exportedAt: Number(manifest.exportedAt) || 0,
      fileSize,
      includes: {
        appearance: !!inc.appearance,
        progress: !!inc.progress,
        friends: !!inc.friends,
        rooms: !!inc.rooms && rooms.length > 0,
        timelines: !!inc.timelines && rooms.some((r) => r.hasTimeline),
        gallery: !!inc.gallery && (galItemsCount > 0 || galPacksCount > 0),
      },
      gallery: {
        count: galItemsCount,
        packsCount: galPacksCount,
        totalBytes: Number(galMan?.totalBytes) || 0,
      },
      profile: {
        name: String(p.name || 'Player').slice(0, 24),
        bio: String(p.bio || ''),
        color: p.color || '#e9a84c',
        frame: p.frame || 'none',
        banner: p.banner || 'warm_wood',
        title: p.title || 'newcomer',
        avatar: p.avatar || { kind: 'preset', id: 'puzzle' },
        avatarData,
        xp: Number(p.xp) || 0,
        level: lv.level,
        achievementsCount: p.achievements && typeof p.achievements === 'object' ? Object.keys(p.achievements).length : 0,
        puzzlesCompleted: Number(p.stats?.puzzlesCompleted) || 0,
        snaps: Number(p.stats?.snaps) || 0,
        friendsCount: Array.isArray(p.friends) ? p.friends.length : 0,
      },
      rooms,
    };
  } finally {
    fs.closeSync(fd);
  }
}

// Идемпотентное объединение статистики двух профилей
export function mergeProfileStats(cur, imp) {
  const a = cur || {};
  const b = imp || {};
  const out = { ...a };

  const maxKeys = [
    'snaps', 'puzzlesCompleted', 'piecesCompleted', 'maxPuzzlePieces',
    'activeMs', 'roomsCreated', 'tablesCreated', 'videosExported', 'flips',
    'coopPuzzles', 'coopSnaps', 'maxCoopPlayers', 'fairPlayPuzzles',
    'rotationPuzzles', 'flipPuzzles', 'squarePuzzles', 'chaosMaxPuzzles',
    'fastPuzzles', 'boxEmptied', 'bestSnapBurst', 'streakDays', 'bestStreakDays',
    'friendCount',
  ];
  for (const k of maxKeys) {
    out[k] = Math.max(Number(a[k]) || 0, Number(b[k]) || 0);
  }

  out.completedRoomIds = [...new Set([
    ...(Array.isArray(a.completedRoomIds) ? a.completedRoomIds : []),
    ...(Array.isArray(b.completedRoomIds) ? b.completedRoomIds : []),
  ])];

  for (const mapKey of ['migratedRoomSnaps', 'migratedRoomMs']) {
    const m = { ...(a[mapKey] || {}) };
    for (const [rid, val] of Object.entries(b[mapKey] || {})) {
      m[rid] = Math.max(Number(m[rid]) || 0, Number(val) || 0);
    }
    out[mapKey] = m;
  }

  // Дневник активности
  const daily = {};
  for (const [day, d] of Object.entries(a.daily || {})) {
    daily[day] = {
      snaps: Number(d?.snaps) || 0,
      puzzles: Number(d?.puzzles) || 0,
      activeMs: Number(d?.activeMs) || 0,
    };
  }
  for (const [day, d] of Object.entries(b.daily || {})) {
    const curD = daily[day] || { snaps: 0, puzzles: 0, activeMs: 0 };
    daily[day] = {
      snaps: Math.max(curD.snaps, Number(d?.snaps) || 0),
      puzzles: Math.max(curD.puzzles, Number(d?.puzzles) || 0),
      activeMs: Math.max(curD.activeMs, Number(d?.activeMs) || 0),
    };
  }
  out.daily = daily;

  return out;
}

// Объединение списков друзей без дубликатов (ключ - uid)
export function mergeFriends(curList, impList, selfUid = null) {
  const map = new Map();
  for (const f of Array.isArray(curList) ? curList : []) {
    if (f?.uid && f.uid !== selfUid) map.set(f.uid, { ...f });
  }
  for (const f of Array.isArray(impList) ? impList : []) {
    if (!f?.uid || f.uid === selfUid) continue;
    const prev = map.get(f.uid);
    if (!prev) {
      map.set(f.uid, { ...f });
    } else {
      const newer = (Number(f.lastSeenAt) || 0) >= (Number(prev.lastSeenAt) || 0) ? f : prev;
      map.set(f.uid, {
        ...prev,
        ...newer,
        avatarData: newer.avatarData || prev.avatarData || f.avatarData || null,
        note: prev.note || f.note || '',
        lastAddress: newer.lastAddress || prev.lastAddress || f.lastAddress || '',
        addedAt: Math.min(Number(prev.addedAt) || Date.now(), Number(f.addedAt) || Date.now()),
        lastSeenAt: Math.max(Number(prev.lastSeenAt) || 0, Number(f.lastSeenAt) || 0),
        coopSessions: Math.max(Number(prev.coopSessions) || 0, Number(f.coopSessions) || 0),
        coopPuzzles: Math.max(Number(prev.coopPuzzles) || 0, Number(f.coopPuzzles) || 0),
        coopMs: Math.max(Number(prev.coopMs) || 0, Number(f.coopMs) || 0),
      });
    }
  }
  return [...map.values()];
}

function saveImportedAvatar(profileStorage, targetProfile, fd, blobBase, manifest) {
  if (!manifest.avatar?.blob || !manifest.blobs?.[manifest.avatar.blob]) return false;
  const buf = readBlobBuffer(fd, blobBase, manifest.blobs, manifest.avatar.blob, MAX_AVATAR_BYTES);
  const ext = detectImageExt(buf);
  if (!ext || buf.length > MAX_AVATAR_BYTES) return false;
  profileStorage._removeAvatarFile(targetProfile);
  const filename = `${targetProfile.id}.${ext}`;
  fs.writeFileSync(path.join(profileStorage.avatarsDir, filename), buf);
  targetProfile.avatar = { kind: 'custom', file: filename };
  return true;
}

function uniqueRoomId(roomsDir, preferredId) {
  if (validRoomId(preferredId) && !fs.existsSync(path.join(roomsDir, preferredId))) {
    return preferredId;
  }
  for (let i = 0; i < 10; i++) {
    const id = Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
    if (!fs.existsSync(path.join(roomsDir, id))) return id;
  }
  return Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
}

// Image gallery & packs: merges into what the profile already has, duplicates are found by SHA-256
function importGallery(fd, blobBase, manifest, galDir, isNew) {
  const filesDir = path.join(galDir, 'files');
  const thumbsDir = path.join(galDir, 'thumbs');
  const idxPath = path.join(galDir, 'index.json');
  fs.mkdirSync(filesDir, { recursive: true });
  fs.mkdirSync(thumbsDir, { recursive: true });

  const cur = { v: 1, packs: [], items: [] };
  if (!isNew && fs.existsSync(idxPath)) {
    const parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    cur.packs = sanitizeGalleryPacks(parsed.packs);
    cur.items = (Array.isArray(parsed.items) ? parsed.items : []).map(sanitizeGalleryItem).filter(Boolean);
  }
  const have = new Set(cur.packs.map((pk) => pk.id));
  cur.packs = sanitizeGalleryPacks([...cur.packs, ...sanitizeGalleryPacks(manifest.gallery.packs).filter((pk) => !have.has(pk.id))]);
  const packIds = new Set(cur.packs.map((pk) => pk.id));
  const seenSha = new Set(cur.items.map((x) => x.sha256).filter(Boolean));
  const seenIds = new Set(cur.items.map((x) => x.id));
  let count = 0;
  for (const it of Array.isArray(manifest.gallery.items) ? manifest.gallery.items : []) {
    const fileBlob = typeof it?.blobs?.file === 'string' && Object.hasOwn(manifest.blobs, it.blobs.file) ? it.blobs.file : null;
    const thumbBlob = typeof it?.blobs?.thumb === 'string' && Object.hasOwn(manifest.blobs, it.blobs.thumb) ? it.blobs.thumb : null;
    const gid = 'g_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex');
    const src = sanitizeGalleryItem({ ...it, id: validRoomId(it?.id) && !seenIds.has(it.id) ? it.id : gid });
    if (!fileBlob || !src || (src.sha256 && seenSha.has(src.sha256))) continue;
    const file = `${src.id}.${extForMime(src.mime)}`;
    const thumb = thumbBlob ? `${src.id}.jpg` : null;
    copyBlobToFile(fd, blobBase, manifest.blobs, fileBlob, path.join(filesDir, file));
    if (thumb) copyBlobToFile(fd, blobBase, manifest.blobs, thumbBlob, path.join(thumbsDir, thumb));
    seenIds.add(src.id);
    if (src.sha256) seenSha.add(src.sha256);
    cur.items.push({ ...src, file, thumb, packId: packIds.has(src.packId) ? src.packId : null });
    count++;
  }
  const tmp = idxPath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cur, null, 2));
  fs.renameSync(tmp, idxPath);
  return count;
}

// Импорт профиля из файла PRPF
export function importProfileArchive(profileStorage, filePath, options = {}) {
  const { fd, blobBase, manifest } = openArchiveForRead(filePath);
  try {
    const mode = options.mode === 'merge' ? 'merge' : 'new';
    const inc = manifest.includes || {};
    const imp = manifest.profile || {};

    const doAppearance = !!inc.appearance && options.appearance !== false;
    const doProgress = !!inc.progress && options.progress !== false;
    const doFriends = !!inc.friends && options.friends !== false;
    const doRooms = !!inc.rooms && options.rooms !== false;
    const doTimelines = doRooms && !!inc.timelines && options.timelines !== false;
    const doGallery = !!inc.gallery && options.gallery !== false;
    const wantedRoomIds = Array.isArray(options.roomIds) ? new Set(options.roomIds) : null;

    let target;
    let isNew = false;

    if (mode === 'merge') {
      const targetId = options.targetProfileId || profileStorage.data.activeId;
      target = profileStorage.data.profiles.find((p) => p.id === targetId);
      if (!target) throw new Error('Profile not found');
    } else {
      isNew = true;
      const newId = 'p_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
      const customName = typeof options.name === 'string' && options.name.trim()
        ? options.name.trim().slice(0, 24)
        : String(imp.name || 'Player').slice(0, 24);
      target = createProfile({
        id: newId,
        name: customName,
        color: imp.color || '#e9a84c',
      });
    }

    // Оформление и аватар
    if (doAppearance) {
      target.bio = String(imp.bio || '').slice(0, 140);
      if (imp.color) target.color = imp.color;
      if (imp.frame) target.frame = imp.frame;
      if (imp.banner) target.banner = imp.banner;
      if (imp.title) target.title = imp.title;
      if (Array.isArray(imp.showcase)) target.showcase = imp.showcase.slice(0, 3);

      const savedCustom = saveImportedAvatar(profileStorage, target, fd, blobBase, manifest);
      if (!savedCustom) {
        profileStorage._removeAvatarFile(target);
        target.avatar = imp.avatar?.kind === 'preset'
          ? { kind: 'preset', id: imp.avatar.id || 'puzzle' }
          : { kind: 'preset', id: 'puzzle' };
      }
    }

    // Уровень, достижения и статистика
    if (doProgress) {
      if (isNew) {
        target.xp = Number(imp.xp) || 0;
        target.achievements = imp.achievements && typeof imp.achievements === 'object' ? { ...imp.achievements } : {};
        target.stats = mergeProfileStats(target.stats, imp.stats);
        if (Number(imp.createdAt) > 0) target.createdAt = Number(imp.createdAt);
      } else {
        target.xp = Math.max(Number(target.xp) || 0, Number(imp.xp) || 0);
        const mergedAch = { ...(target.achievements || {}) };
        for (const [aid, ts] of Object.entries(imp.achievements || {})) {
          const tNum = Number(ts) || Date.now();
          if (!mergedAch[aid] || tNum < mergedAch[aid]) mergedAch[aid] = tNum;
        }
        target.achievements = mergedAch;
        target.stats = mergeProfileStats(target.stats, imp.stats);
        if (Number(imp.createdAt) > 0) {
          target.createdAt = Math.min(Number(target.createdAt) || Date.now(), Number(imp.createdAt));
        }
      }
    }

    // Друзья
    let importedFriendsCount = 0;
    if (doFriends && Array.isArray(imp.friends)) {
      importedFriendsCount = imp.friends.length;
      if (isNew) {
        target.friends = imp.friends.filter((f) => f?.uid && f.uid !== target.id).map((f) => ({ ...f }));
      } else {
        target.friends = mergeFriends(target.friends, imp.friends, target.id);
      }
    }

    // Папки библиотеки (переносятся вместе с комнатами)
    if (doRooms && Array.isArray(imp.folders) && imp.folders.length) {
      const impFolders = sanitizeFolders(imp.folders);
      if (isNew) {
        target.folders = impFolders;
      } else {
        const curFolders = sanitizeFolders(target.folders);
        const existingIds = new Set(curFolders.map((f) => f.id));
        target.folders = sanitizeFolders([
          ...curFolders,
          ...impFolders.filter((f) => !existingIds.has(f.id)),
        ]);
      }
    }

    // Мигрируем и нормализуем структуру профиля
    const clean = migrateProfile(target);
    delete clean._fresh;
    delete clean.avatarData;

    const roomsDir = profileStorage.roomsDir(clean.id);
    fs.mkdirSync(roomsDir, { recursive: true });

    // Комнаты с картинками
    let importedRoomsCount = 0;
    let importedGalleryCount = 0;
    try {
      if (doRooms && Array.isArray(manifest.rooms)) {
        for (const r of manifest.rooms) {
          if (wantedRoomIds && !wantedRoomIds.has(r.id)) continue;
          if (!r?.blobs?.state || !r?.blobs?.image) continue;

          const roomId = uniqueRoomId(roomsDir, r.id);
          const roomDir = path.join(roomsDir, roomId);
          fs.mkdirSync(roomDir, { recursive: true });
          try {
            const stateBuf = readBlobBuffer(fd, blobBase, manifest.blobs, r.blobs.state, MAX_GZIP_OUT_BYTES);
            const state = migrateState(JSON.parse(stateBuf.toString('utf8')));
            state.id = roomId;

            const imageFile = safeImageFile(r.imageFile || state.image?.file, 'image.jpg');
            state.image = { ...(state.image || {}), file: imageFile };
            delete state.image.galleryId; // картинка едет вместе с комнатой, ссылка вела в чужую галерею
            copyBlobToFile(fd, blobBase, manifest.blobs, r.blobs.image, path.join(roomDir, imageFile));

            if (r.blobs.thumb) {
              copyBlobToFile(fd, blobBase, manifest.blobs, r.blobs.thumb, path.join(roomDir, 'thumb.jpg'));
            }

            if (r.blobs.back) {
              const backFile = safeImageFile(r.backFile || state.image?.back, 'back.jpg');
              state.image.back = backFile;
              copyBlobToFile(fd, blobBase, manifest.blobs, r.blobs.back, path.join(roomDir, backFile));
            } else {
              delete state.image.back;
            }

            if (doTimelines && r.blobs.timeline) {
              copyBlobToFile(fd, blobBase, manifest.blobs, r.blobs.timeline, path.join(roomDir, 'timeline.jsonl'));
            }

            fs.writeFileSync(path.join(roomDir, 'state.json'), JSON.stringify(state));
            importedRoomsCount++;
          } catch (e) {
            try { fs.rmSync(roomDir, { recursive: true, force: true }); } catch {}
            throw e;
          }
        }
      }
      if (doGallery && manifest.gallery && typeof manifest.gallery === 'object') {
        importedGalleryCount = importGallery(fd, blobBase, manifest, profileStorage.galleryDir(clean.id), isNew);
      }
    } catch (e) {
      if (isNew) {
        profileStorage._removeAvatarFile(clean);
        try { fs.rmSync(path.join(profileStorage.baseDir, clean.id), { recursive: true, force: true }); } catch {}
      }
      throw e;
    }

    if (isNew) {
      profileStorage.data.profiles.push(clean);
      profileStorage.data.activeId = clean.id;
    } else {
      const idx = profileStorage.data.profiles.findIndex((p) => p.id === clean.id);
      if (idx >= 0) profileStorage.data.profiles[idx] = clean;
    }
    profileStorage._save();

    return {
      state: profileStorage.getState(),
      imported: {
        profileId: clean.id,
        profileName: clean.name,
        mode,
        roomsCount: importedRoomsCount,
        galleryCount: importedGalleryCount,
        friendsCount: importedFriendsCount,
        achievementsCount: doProgress ? Object.keys(imp.achievements || {}).length : 0,
      },
    };
  } finally {
    fs.closeSync(fd);
  }
}
