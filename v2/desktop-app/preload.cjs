'use strict'
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('xingyuDesktop', {
  getPlatform: () => ipcRenderer.invoke('xingyu:platform'),
  getHostConfig: () => ipcRenderer.invoke('xingyu:getHostConfig'),
  setHostConfig: next => ipcRenderer.invoke('xingyu:setHostConfig', next),
  openHostSettings: () => ipcRenderer.invoke('xingyu:openHostSettings'),
  syncClientUpdate: () => ipcRenderer.invoke('xingyu:syncClientUpdate'),
  reloadApp: () => ipcRenderer.invoke('xingyu:reloadApp'),
  requestMicPermission: () => ipcRenderer.invoke('xingyu:requestMicPermission'),
})
