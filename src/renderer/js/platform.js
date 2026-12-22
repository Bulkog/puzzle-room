// Platform adapter boundary wrapping Electron's window.api (preload.cjs) on desktop,
// or IndexedDB + in-process LocalRoomHost (platform-mobile.js) on Android / GrapheneOS / Web.

import { mobilePlatform } from './platform-mobile.js';

const api = typeof window !== 'undefined' ? window.api : null;

const electronPlatform = api ? {
  caps: {
    hostLan: !!api.lanStart,
    tunnel: !!api.tunnelStart,
    profiles: !!api.getProfiles,
    fileExport: !!api.saveFile,
    nativeFullscreen: !!api.toggleFullscreen,
    dataDir: !!api.openDataDir,
    gallery: !!api.galleryList,
    mobile: false,
    booru: !!api.galleryDownloadBooru,
  },

  // Rooms
  listRooms: () => api.listRooms(),
  createRoom: (o) => api.createRoom(o),
  deleteRoom: (id) => api.deleteRoom(id),
  renameRoom: (id, name) => api.renameRoom(id, name),
  resetRoom: (id) => api.resetRoom(id),
  updateRoomMeta: (id, patch) => api.updateRoomMeta(id, patch),
  batchRoomMeta: (ids, patch) => api.batchRoomMeta(ids, patch),
  clearRoomFolder: (folderId) => api.clearRoomFolder(folderId),
  openRoom: (id) => api.openRoom(id),
  closeRoom: () => api.closeRoom(),
  timeline: () => api.timeline(),

  // Networking & Cloudflare Tunnel
  lanStart: (port) => api.lanStart(port),
  lanStop: () => api.lanStop(),
  lanStatus: () => api.lanStatus(),
  tunnelStart: (port) => api.tunnelStart(port),
  tunnelStop: () => api.tunnelStop(),
  tunnelStatus: () => api.tunnelStatus(),
  onTunnelStatus: (fn) => (api.onTunnelStatus ? api.onTunnelStatus(fn) : () => {}),

  // Profiles
  getProfiles: () => api.getProfiles(),
  createProfile: (o) => api.createProfile(o),
  switchProfile: (id) => api.switchProfile(id),
  saveProfile: (p) => api.saveProfile(p),
  saveProfileAvatar: (id, dataUrl) => api.saveProfileAvatar(id, dataUrl),
  deleteProfile: (id) => api.deleteProfile(id),
  getProfileExportInfo: (id) => api.getProfileExportInfo(id),
  exportProfile: (id, opts) => api.exportProfile(id, opts),
  pickProfileImport: () => api.pickProfileImport(),
  importProfile: (token, opts) => api.importProfile(token, opts),

  // Window, Clipboard & Files
  toggleFullscreen: () => api.toggleFullscreen?.(),
  setZoom: (f) => api.setZoom?.(f),
  copy: (text) => (api.copy ? api.copy(text) : navigator.clipboard?.writeText?.(String(text))),
  saveFile: (o) => api.saveFile(o),
  showFile: (p) => api.showFile(p),
  info: () => (api.info ? api.info() : Promise.resolve({ version: '0.9.0', platform: 'desktop', userData: '' })),
  openDataDir: () => api.openDataDir?.(),

  // Image Gallery & Packs
  galleryList: () => api.galleryList(),
  galleryPickFiles: (opts) => api.galleryPickFiles(opts),
  galleryPickFolder: (opts) => api.galleryPickFolder(opts),
  galleryImportBuffers: (entries, opts) => api.galleryImportBuffers(entries, opts),
  galleryImportUrl: (url, opts) => api.galleryImportUrl(url, opts),
  galleryReadFile: (id) => api.galleryReadFile(id),
  gallerySaveThumb: (id, thumb, meta) => api.gallerySaveThumb(id, thumb, meta),
  galleryUpdateMeta: (id, patch) => api.galleryUpdateMeta(id, patch),
  galleryBatchMeta: (ids, patch) => api.galleryBatchMeta(ids, patch),
  galleryMarkUsed: (id, roomId) => api.galleryMarkUsed(id, roomId),
  galleryDelete: (ids) => api.galleryDelete(ids),
  gallerySavePacks: (packs) => api.gallerySavePacks(packs),
  galleryLookupTags: (ids, opts) => api.galleryLookupTags(ids, opts),
  galleryDownloadBooru: (opts) => api.galleryDownloadBooru(opts),
  galleryCancelBooru: (jobId) => api.galleryCancelBooru(jobId),
  galleryBooruQueueState: () => api.galleryBooruQueueState ? api.galleryBooruQueueState() : Promise.resolve({ jobs: [] }),
  galleryBooruEnqueueDownload: (opts) => api.galleryBooruEnqueueDownload(opts),
  galleryBooruEnqueueTag: (ids, opts) => api.galleryBooruEnqueueTag(ids, opts),
  galleryBooruPause: (jobId) => api.galleryBooruPause(jobId),
  galleryBooruResume: (jobId) => api.galleryBooruResume(jobId),
  galleryBooruRemove: (jobId) => api.galleryBooruRemove(jobId),
  galleryBooruClearDone: () => api.galleryBooruClearDone(),
  galleryBooruRecheck: (jobId) => api.galleryBooruRecheck(jobId),
  onBooruProgress: (fn) => (api.onBooruProgress ? api.onBooruProgress(fn) : () => {}),
} : null;

export const platform = electronPlatform || mobilePlatform;
