const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  saveProject: (args) => ipcRenderer.invoke('save-project', args),
  openProject: () => ipcRenderer.invoke('open-project'),
  askExport: () => ipcRenderer.invoke('ask-export'),
  exportTxt: (args) => ipcRenderer.invoke('export-txt', args),
  markerMenu: (pos) => ipcRenderer.invoke('marker-menu', pos),
  confirm: (args) => ipcRenderer.invoke('confirm', args),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
  pushState: (s) => ipcRenderer.send('push-state', s),
  phoneInfo: () => ipcRenderer.invoke('phone-info'),
  onRemoteOps: (cb) => ipcRenderer.on('remote-ops', (_e, ops) => cb(ops)),
  onPhoneClients: (cb) => ipcRenderer.on('phone-clients', (_e, n) => cb(n)),
  relayStatus: () => ipcRenderer.invoke('relay-status'),
  micAccess: () => ipcRenderer.invoke('mic-access'),
  onRelayStatus: (cb) => ipcRenderer.on('relay-status', (_e, s) => cb(s))
});
