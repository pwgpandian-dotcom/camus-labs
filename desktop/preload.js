const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', { saveServer: (url) => ipcRenderer.invoke('save-server', url) });
