'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('douzy', {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    sidecar: () => ipcRenderer.invoke('sidecar:info'),
    chooseFolder: (p) => ipcRenderer.invoke('dialog:chooseFolder', p),
    openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
    showItemInFolder: (p) => ipcRenderer.invoke('shell:showItemInFolder', p),
    openMedia: (p) => ipcRenderer.invoke('shell:openMedia', p),
    openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
    onLoginResult: (cb) => {
      const h = (_evt, res) => cb(res);
      ipcRenderer.on('login:result', h);
      return () => ipcRenderer.removeListener('login:result', h);
    },
  },
  login: {
    open: () => ipcRenderer.invoke('login:open'),
    logout: () => ipcRenderer.invoke('login:logout'),
  },
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  },
});
