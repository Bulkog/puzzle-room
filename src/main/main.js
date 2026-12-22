import { app, BrowserWindow, ipcMain, Menu, shell, clipboard, dialog, nativeImage } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Storage } from './storage.js';
import { GalleryStorage } from './gallery-storage.js';
import { ProfileStorage } from './profile-storage.js';
import {
  ARCHIVE_EXT, getProfileExportInfo, exportProfileArchive,
  inspectProfileArchive, importProfileArchive,
} from './profile-archive.js';
import { RoomHost, DEFAULT_PORT } from './host.js';
import { CloudflareTunnel } from './tunnel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Linux Wayland (e.g. Asahi/Mesa): avoid NV12 Y_UV 420 CpuRead GBM errors on video frames
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('disable-gpu-memory-buffer-video-frames');
  const prev = app.commandLine.getSwitchValue('disable-features');
  const feats = ['AcceleratedVideoDecodeLinuxGL', 'AcceleratedVideoDecodeLinuxZeroCopyGL', 'VaapiVideoDecoder'];
  app.commandLine.appendSwitch('disable-features', prev ? `${prev},${feats.join(',')}` : feats.join(','));
}

// Портативный режим: если рядом с программой лежит portable.txt,
// комнаты и настройки хранятся в папке data рядом с ней (а не в AppData / Temp)
if (app.isPackaged) {
  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
  if (fs.existsSync(path.join(exeDir, 'portable.txt'))) {
    const dataDir = path.join(exeDir, 'data');
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      app.setPath('userData', dataDir);
      app.setPath('sessionData', dataDir);
      app.setPath('temp', path.join(dataDir, 'temp'));
      app.setPath('crashDumps', path.join(dataDir, 'crashes'));
    } catch (e) { console.error('portable mode failed', e); }
  }
}

let win = null;
let profiles = null;
let storage = null;
let gallery = null;
let host = null;
let tunnel = null;
let saveTimer = null;
let pendingState = null;

function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (pendingState) {
    try { storage.saveState(pendingState); } catch (e) { console.error('save failed', e); }
    pendingState = null;
  }
}

function scheduleSave(state) {
  pendingState = state;
  if (!saveTimer) saveTimer = setTimeout(flushSave, 1500);
}

function closeHost() {
  tunnel?.stop();
  if (host) {
    flushSave();
    try { storage.saveState(host.room.s); } catch {}
    host.close();
    host = null;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#1c1a18',
    title: 'Puzzle Room',
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      autoplayPolicy: 'no-user-gesture-required', // фоновая музыка сразу, без клика
    },
  });
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
  // окно приложения никуда не уходит со своей страницы (например, если на него бросили ссылку)
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });
  win.on('closed', () => { win = null; });
}

app.whenReady().then(() => {
  profiles = new ProfileStorage(app.getPath('userData'));
  gallery = new GalleryStorage(profiles.activeGalleryDir(), {
    makeThumb: (buf) => {
      try {
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty()) return null;
        const sz = img.getSize();
        const resized = sz.width > 380 ? img.resize({ width: 380, quality: 'good' }) : img;
        return resized.toJPEG(82);
      } catch {
        return null;
      }
    },
  });
  storage = new Storage(profiles.activeRoomsDir(), { direct: true, gallery });
  tunnel = new CloudflareTunnel({
    resourcesPath: app.isPackaged ? process.resourcesPath : null,
    appDir: path.join(__dirname, '../..'),
    userDataDir: app.getPath('userData'),
    onStatus: (st) => {
      if (win && !win.isDestroyed()) win.webContents.send('tunnel:status', st);
    },
  });

  ipcMain.handle('profiles:get', () => profiles.getState());
  ipcMain.handle('profiles:create', (_e, opts) => {
    closeHost();
    const st = profiles.create(opts || {});
    storage.setDir(profiles.activeRoomsDir());
    gallery.setDir(profiles.activeGalleryDir());
    return st;
  });
  ipcMain.handle('profiles:switch', (_e, id) => {
    closeHost();
    const st = profiles.switchTo(id);
    storage.setDir(profiles.activeRoomsDir());
    gallery.setDir(profiles.activeGalleryDir());
    return st;
  });
  ipcMain.handle('profiles:save', (_e, p) => profiles.saveProfile(p));
  ipcMain.handle('profiles:saveAvatar', (_e, id, dataUrl) => profiles.saveAvatar(id, dataUrl));
  ipcMain.handle('profiles:delete', (_e, id) => {
    closeHost();
    const st = profiles.delete(id);
    storage.setDir(profiles.activeRoomsDir());
    gallery.setDir(profiles.activeGalleryDir());
    return st;
  });

  const pendingImports = new Map();
  ipcMain.handle('profiles:exportInfo', (_e, id) => {
    if (host) {
      flushSave();
      try { storage.saveState(host.room.s); } catch {}
    }
    return getProfileExportInfo(profiles, id);
  });
  ipcMain.handle('profiles:export', async (_e, id, opts) => {
    if (host) {
      flushSave();
      try { storage.saveState(host.room.s); } catch {}
    }
    const target = profiles.data.profiles.find((p) => p.id === id);
    if (!target) throw new Error('Profile not found');
    const safeName = String(target.name || 'profile').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').trim() || 'profile';
    const r = await dialog.showSaveDialog(win, {
      defaultPath: `${safeName}.${ARCHIVE_EXT}`,
      filters: [{ name: 'Puzzle Room Profile', extensions: [ARCHIVE_EXT] }],
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    const res = exportProfileArchive(profiles, id, r.filePath, opts || {});
    return { canceled: false, ...res };
  });
  ipcMain.handle('profiles:pickImport', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Puzzle Room Profile', extensions: [ARCHIVE_EXT] }],
    });
    if (r.canceled || !r.filePaths?.length) return { canceled: true };
    const filePath = r.filePaths[0];
    const summary = inspectProfileArchive(filePath);
    const token = crypto.randomBytes(12).toString('hex');
    pendingImports.set(token, filePath);
    while (pendingImports.size > 5) {
      const oldest = pendingImports.keys().next().value;
      pendingImports.delete(oldest);
    }
    return { canceled: false, token, summary };
  });
  ipcMain.handle('profiles:import', (_e, token, opts) => {
    const filePath = pendingImports.get(token);
    if (!filePath) throw new Error('No import file selected');
    closeHost();
    const res = importProfileArchive(profiles, filePath, opts || {});
    pendingImports.delete(token);
    storage.setDir(profiles.activeRoomsDir());
    gallery.setDir(profiles.activeGalleryDir());
    return res;
  });

  // Image Gallery & Packs
  ipcMain.handle('gallery:list', () => gallery.list(storage.list()));
  ipcMain.handle('gallery:pickFiles', async (_e, opts = {}) => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images & Videos', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'mp4', 'm4v', 'webm', 'mov', 'ogv'] }],
    });
    if (r.canceled || !r.filePaths?.length) return { canceled: true, added: 0, duplicates: 0, errors: 0 };
    return { canceled: false, ...gallery.importPaths(r.filePaths, { packId: opts.packId || null, autoPackFromFolder: false }) };
  });
  ipcMain.handle('gallery:pickFolder', async (_e, opts = {}) => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'multiSelections'],
    });
    if (r.canceled || !r.filePaths?.length) return { canceled: true, added: 0, duplicates: 0, errors: 0 };
    return { canceled: false, ...gallery.importPaths(r.filePaths, { packId: opts.packId || null, autoPackFromFolder: !opts.packId }) };
  });
  ipcMain.handle('gallery:importBuffers', (_e, entries, opts = {}) => gallery.importBuffers(entries || [], opts || {}));
  ipcMain.handle('gallery:importUrl', (_e, url, opts = {}) => gallery.importFromUrl(url, opts || {}));
  ipcMain.handle('gallery:readFile', (_e, id) => gallery.readFile(id));
  ipcMain.handle('gallery:saveThumb', (_e, id, thumbBuf, meta) => gallery.saveThumb(id, thumbBuf, meta));
  ipcMain.handle('gallery:updateMeta', (_e, id, patch) => gallery.updateMeta(id, patch));
  ipcMain.handle('gallery:batchMeta', (_e, ids, patch) => gallery.batchMeta(ids, patch));
  ipcMain.handle('gallery:markUsed', (_e, id, roomId) => gallery.markUsed(id, roomId));
  ipcMain.handle('gallery:delete', (_e, ids) => {
    storage.materializeGalleryItems(Array.isArray(ids) ? ids : [ids], gallery);
    return gallery.remove(ids);
  });
  ipcMain.handle('gallery:savePacks', (_e, packs) => gallery.savePacks(packs));
  const sendBooruProg = (p) => { if (win && !win.isDestroyed()) win.webContents.send('gallery:booruProgress', p); };
  gallery.setBooruListener(sendBooruProg);
  ipcMain.handle('gallery:cancelBooru', (_e, jobId = null) => gallery.cancelBooruJob(jobId));
  ipcMain.handle('gallery:booruQueueState', () => gallery.getBooruQueueState());
  ipcMain.handle('gallery:booruEnqueueDownload', (_e, opts = {}) => gallery.enqueueBooruDownload(opts || {}));
  ipcMain.handle('gallery:booruEnqueueTag', (_e, ids, opts = {}) => gallery.enqueueBooruTag(ids, opts || {}));
  ipcMain.handle('gallery:booruPause', (_e, jobId) => gallery.pauseBooruJob(jobId));
  ipcMain.handle('gallery:booruResume', (_e, jobId) => gallery.resumeBooruJob(jobId));
  ipcMain.handle('gallery:booruRemove', (_e, jobId) => gallery.removeBooruJob(jobId));
  ipcMain.handle('gallery:booruClearDone', () => gallery.clearFinishedBooruJobs());
  ipcMain.handle('gallery:booruRecheck', (_e, jobId) => gallery.recheckBooruJob(jobId));

  ipcMain.handle('rooms:list', () => storage.list());
  ipcMain.handle('rooms:create', (_e, o) => storage.create(o));
  ipcMain.handle('rooms:delete', (_e, id) => {
    if (host && host.roomId === id) closeHost();
    storage.remove(id);
    gallery.unlinkRoom(id);
    return true;
  });
  ipcMain.handle('rooms:rename', (_e, id, name) => { storage.rename(id, name); return true; });
  ipcMain.handle('rooms:reset', (_e, id) => {
    if (host && host.roomId === id) closeHost();
    storage.reset(id);
    return true;
  });
  ipcMain.handle('rooms:updateMeta', (_e, id, patch) => {
    const meta = storage.updateMeta(id, patch);
    if (host && host.roomId === id) host.room.s.meta = meta;
    return meta;
  });
  ipcMain.handle('rooms:batchMeta', (_e, ids, patch) => storage.batchUpdateMeta(ids, patch));
  ipcMain.handle('rooms:clearFolder', (_e, folderId) => storage.clearFolder(folderId));

  ipcMain.handle('room:open', async (_e, id) => {
    closeHost();
    const state = storage.loadState(id);
    const image = storage.loadImage(state);
    host = new RoomHost({ state, image, onChange: scheduleSave, timelinePath: storage.timelinePath(id), mediaDir: path.join(storage.roomDir(id), 'media') });
    const port = await host.startLocal();
    return { url: `ws://127.0.0.1:${port}/?k=${host.localKey}` };
  });
  ipcMain.handle('room:close', () => { closeHost(); return true; });
  ipcMain.handle('room:timeline', () => (host ? host.timelineText() : ''));
  ipcMain.handle('file:save', async (_e, { name, data, ext, label }) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: [{ name: label || ext.toUpperCase(), extensions: [ext] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, Buffer.from(data));
    return r.filePath;
  });
  ipcMain.handle('file:show', (_e, p) => { shell.showItemInFolder(p); return true; });

  ipcMain.handle('lan:start', async (_e, port) => {
    if (!host) throw new Error('The room isn\'t open');
    try {
      return await host.startLan(port || DEFAULT_PORT);
    } catch (e) {
      if (e.code === 'EADDRINUSE') throw new Error(`Port ${port || DEFAULT_PORT} is already in use. Try another one.`);
      throw e;
    }
  });
  ipcMain.handle('lan:stop', () => { tunnel?.stop(); host?.stopLan(); return true; });
  ipcMain.handle('lan:status', () => (host ? host.lanStatus() : { open: false }));
  ipcMain.handle('tunnel:start', async (_e, port) => {
    if (!host) throw new Error('The room isn\'t open');
    let st = host.lanStatus();
    if (!st.open) {
      try {
        await host.startLan(port || DEFAULT_PORT);
        st = host.lanStatus();
      } catch (e) {
        if (e.code === 'EADDRINUSE') throw new Error(`Port ${port || DEFAULT_PORT} is already in use. Try another one.`);
        throw e;
      }
    }
    return await tunnel.start(st.port);
  });
  ipcMain.handle('tunnel:stop', () => { tunnel?.stop(); return true; });
  ipcMain.handle('tunnel:status', () => (tunnel ? tunnel.status() : { state: 'idle' }));

  ipcMain.handle('win:fullscreen', () => { if (win) win.setFullScreen(!win.isFullScreen()); return win?.isFullScreen(); });
  ipcMain.handle('win:zoom', (_e, f) => { const z = Math.max(0.5, Math.min(2, +f || 1)); win?.webContents.setZoomFactor(z); return z; });
  ipcMain.handle('clipboard:write', (_e, text) => { clipboard.writeText(String(text)); return true; });
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, userData: app.getPath('userData') }));
  ipcMain.handle('app:openDataDir', () => shell.openPath(app.getPath('userData')));

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => closeHost());
app.on('window-all-closed', () => {
  closeHost();
  if (process.platform !== 'darwin') app.quit();
});
