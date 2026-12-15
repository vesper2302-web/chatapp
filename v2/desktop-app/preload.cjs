'use strict'
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('xingyuDesktop', {
  getPlatform: () => ipcRenderer.invoke('xingyu:platform'),
})
