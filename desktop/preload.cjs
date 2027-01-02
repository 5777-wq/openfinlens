// desktop/preload.cjs —— 安全桥接层（contextIsolation: true, nodeIntegration: false, sandbox: true）
const { contextBridge, ipcRenderer } = require('electron');

const tagElectron = () => {
  try {
    const r = document.documentElement;
    if (!r) return;
    r.classList.add('ofl-electron', `ofl-platform-${process.platform}`);
  } catch { /* ignore */ }
};
tagElectron();
window.addEventListener('DOMContentLoaded', tagElectron, { once: true });

contextBridge.exposeInMainWorld('OpenFinDesktop', {
  isDesktop: true,
  hasCustomTitlebar: true,
  platform: process.platform,
  switchMode: (mode) => ipcRenderer.invoke('ofl:switch-mode', mode),
  getMode: () => ipcRenderer.invoke('ofl:get-mode'),
  getStatus: () => ipcRenderer.invoke('ofl:get-status'),
  syncSnapshots: () => ipcRenderer.invoke('ofl:sync-snapshots'),
  refreshPage: () => ipcRenderer.invoke('ofl:refresh'),
  setTheme: (theme) => ipcRenderer.invoke('ofl:set-theme', theme),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('ofl:toggle-top'),
  openAcademy: () => ipcRenderer.invoke('ofl:open-academy'),
});
