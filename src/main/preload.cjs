const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  listRooms: () => ipcRenderer.invoke('rooms:list'),
  createRoom: (o) => ipcRenderer.invoke('rooms:create', o),
  deleteRoom: (id) => ipcRenderer.invoke('rooms:delete', id),
  renameRoom: (id, name) => ipcRenderer.invoke('rooms:rename', id, name),
  resetRoom: (id) => ipcRenderer.invoke('rooms:reset', id),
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
});
