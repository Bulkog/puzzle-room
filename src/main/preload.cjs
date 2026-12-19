const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  listRooms: () => ipcRenderer.invoke('rooms:list'),
  createRoom: (o) => ipcRenderer.invoke('rooms:create', o),
  deleteRoom: (id) => ipcRenderer.invoke('rooms:delete', id),
  renameRoom: (id, name) => ipcRenderer.invoke('rooms:rename', id, name),
  resetRoom: (id) => ipcRenderer.invoke('rooms:reset', id),
  updateRoomMeta: (id, patch) => ipcRenderer.invoke('rooms:updateMeta', id, patch),
  batchRoomMeta: (ids, patch) => ipcRenderer.invoke('rooms:batchMeta', ids, patch),
  clearRoomFolder: (folderId) => ipcRenderer.invoke('rooms:clearFolder', folderId),
  openRoom: (id) => ipcRenderer.invoke('room:open', id),
  closeRoom: () => ipcRenderer.invoke('room:close'),
  lanStart: (port) => ipcRenderer.invoke('lan:start', port),
  lanStop: () => ipcRenderer.invoke('lan:stop'),
  lanStatus: () => ipcRenderer.invoke('lan:status'),
  tunnelStart: (port) => ipcRenderer.invoke('tunnel:start', port),
  tunnelStop: () => ipcRenderer.invoke('tunnel:stop'),
  tunnelStatus: () => ipcRenderer.invoke('tunnel:status'),
  onTunnelStatus: (fn) => {
    const h = (_e, st) => fn(st);
    ipcRenderer.on('tunnel:status', h);
    return () => ipcRenderer.removeListener('tunnel:status', h);
  },
  toggleFullscreen: () => ipcRenderer.invoke('win:fullscreen'),
  setZoom: (f) => ipcRenderer.invoke('win:zoom', f),
  copy: (text) => ipcRenderer.invoke('clipboard:write', text),
  timeline: () => ipcRenderer.invoke('room:timeline'),
  saveFile: (o) => ipcRenderer.invoke('file:save', o),
  showFile: (p) => ipcRenderer.invoke('file:show', p),
  info: () => ipcRenderer.invoke('app:info'),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
  getProfiles: () => ipcRenderer.invoke('profiles:get'),
  createProfile: (o) => ipcRenderer.invoke('profiles:create', o),
  switchProfile: (id) => ipcRenderer.invoke('profiles:switch', id),
  saveProfile: (p) => ipcRenderer.invoke('profiles:save', p),
  saveProfileAvatar: (id, dataUrl) => ipcRenderer.invoke('profiles:saveAvatar', id, dataUrl),
  deleteProfile: (id) => ipcRenderer.invoke('profiles:delete', id),
  getProfileExportInfo: (id) => ipcRenderer.invoke('profiles:exportInfo', id),
  exportProfile: (id, opts) => ipcRenderer.invoke('profiles:export', id, opts),
  pickProfileImport: () => ipcRenderer.invoke('profiles:pickImport'),
  importProfile: (token, opts) => ipcRenderer.invoke('profiles:import', token, opts),
});
