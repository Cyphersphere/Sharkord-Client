const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pickerAPI', {
  onSources: (cb) => ipcRenderer.on('sources', (_, s) => cb(s)),
  select:    (id) => ipcRenderer.send('picker-selected', id),
  cancel:    ()   => ipcRenderer.send('picker-cancelled'),
})
