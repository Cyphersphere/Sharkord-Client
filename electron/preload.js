const { contextBridge, ipcRenderer } = require('electron')

// With contextIsolation, window in the preload and window in the page are
// different proxy objects — custom events on one are invisible to the other.
// document IS the same shared DOM node in both contexts, so dispatching on
// document reliably crosses the isolation boundary.
ipcRenderer.on('ptt-down', () =>
  document.dispatchEvent(new CustomEvent('__srd_ptt_down')))

ipcRenderer.on('ptt-up', () =>
  document.dispatchEvent(new CustomEvent('__srd_ptt_up')))

contextBridge.exposeInMainWorld('electronAPI', {
  getConfig:    ()  => ipcRenderer.invoke('get-config'),
  loadSettings: ()  => ipcRenderer.invoke('load-settings'),
  saveSettings: (s) => ipcRenderer.invoke('save-settings', s),
})
