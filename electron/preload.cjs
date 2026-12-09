// Gives the editor page the few native features it uses in the desktop app.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  /** Native "choose folder" dialog; resolves to the folder's path, or null if cancelled. */
  pickFolder: (defaultPath) => ipcRenderer.invoke('pick-folder', defaultPath),
  /** Show a file or folder in Finder / the file manager. */
  revealPath: (p) => ipcRenderer.invoke('reveal-path', p),
  /** Open a folder in Finder / the file manager; resolves to '' or an error message. */
  openFolder: (p) => ipcRenderer.invoke('open-folder', p),
  /** Open another editor window, on `project` (opened on the server first) or the project picker. */
  newWindow: (project, opts) => ipcRenderer.invoke('new-window', project, opts),
  /** Present `main`'s PDF: slides on another display, presenter view on this one. */
  present: (opts) => ipcRenderer.invoke('present-start', opts),
  /** End the presentation (closes its windows). */
  presentEnd: () => ipcRenderer.invoke('present-end'),
  /** Swap the presentation's displays; resolves to false when there's only one window. */
  presentSwap: () => ipcRenderer.invoke('present-swap'),
  /** Inject mouse or key input into this presentation window (the presenter working the Rerun viewer). */
  presentInput: (ev) => ipcRenderer.invoke('present-input', ev),
});
