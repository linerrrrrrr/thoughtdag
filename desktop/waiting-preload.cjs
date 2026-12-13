// The reminder never receives the main window's filesystem or agent bridges.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('waitingPopup', {
  onRequest: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on('waiting:request', listener);
    ipcRenderer.send('waiting:ready');
    return () => { ipcRenderer.removeListener('waiting:request', listener); };
  },
  resize: (token, height) => ipcRenderer.send('waiting:resize', token, height),
  act: (action) => ipcRenderer.send('waiting:action', action),
});
