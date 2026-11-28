const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('backup', {
  search: query => ipcRenderer.invoke('search', query),
  resolve: (id, start) => ipcRenderer.invoke('resolve', id, start),
  cancel: () => ipcRenderer.send('cancel'),
  onProgress: callback => { const listener = (_event, source) => callback(source); ipcRenderer.on('progress', listener); return () => ipcRenderer.removeListener('progress', listener) },
})
