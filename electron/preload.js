const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overloadDesktop', {
  isDesktop: true,
  setTheme(theme) {
    ipcRenderer.send('overload:set-theme', theme === 'dark' ? 'dark' : 'light');
  },
});
