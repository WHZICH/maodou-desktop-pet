const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petAPI', {
  send(msg) {
    ipcRenderer.send('renderer-msg', msg);
  },
  onMessage(cb) {
    ipcRenderer.on('main-msg', (_event, msg) => cb(msg));
  },
});
