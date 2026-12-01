// Test-only isolated bridge; it accepts no source URLs or native handles.
const { contextBridge, ipcRenderer, webFrame } = require('electron')
contextBridge.exposeInMainWorld('ftElectron', {
  getNativePlayerZoomFactor: () => webFrame.getZoomFactor(),
  startNativePlayer: (videoId, frame) => ipcRenderer.invoke('native-test-start', videoId, frame),
  stopNativePlayer: () => ipcRenderer.invoke('native-test-stop'),
  controlNativePlayer: (command, value) => ipcRenderer.invoke('native-test-control', command, value),
  getNativePlayerSnapshot: () => ipcRenderer.invoke('native-test-snapshot'),
  // Fixture-only aliases for the unshipped embedded-player component.
  startNativeEmbed: (videoId, frame, lease) => ipcRenderer.invoke('native-test-embed-start', videoId, frame, lease),
  stopNativeEmbed: lease => ipcRenderer.invoke('native-test-embed-stop', lease),
  setNativeEmbedFrame: (lease, frame) => ipcRenderer.invoke('native-test-embed-frame', lease, frame),
  getNativeEmbedSnapshot: lease => ipcRenderer.invoke('native-test-embed-snapshot', lease)
})
