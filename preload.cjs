const { contextBridge, ipcRenderer, webUtils } = require('electron');

const calls = [
  'thumbnail', 'clear-history', 'setting', 'note', 'delete-note', 'slide', 'photo-folder', 'recording', 'network', 'get-state', 'setup', 'portal', 'pair-again', 'reset-pair', 'password',
  'sign-out', 'more', 'hide', 'copy', 'link', 'send', 'browse', 'save', 'prepare-drag'
];
const api = Object.fromEntries(calls.map(name => [name, (...args) => ipcRenderer.invoke(`dock:${name}`, ...args)]));

contextBridge.exposeInMainWorld('sidecar', {
  ...api,
  onState: callback => ipcRenderer.on('dock:state', (_event, state) => callback(state)),
  drag: id => ipcRenderer.send('dock:drag', id)
});

// File objects stay in this isolated preload world. Only explicit OS drops reach the upload handler.
window.addEventListener('drop', async event => {
  if (!event.isTrusted || !document.body.classList.contains('can-drop')) return;
  const paths = Array.from(event.dataTransfer?.files || [], file => webUtils.getPathForFile(file)).filter(Boolean);
  if (!paths.length) return;
  event.preventDefault();
  window.dispatchEvent(new Event('sidecar-drop-start'));
  const result = await ipcRenderer.invoke('dock:upload', paths);
  window.dispatchEvent(new CustomEvent('sidecar-drop-end', { detail: JSON.stringify(result) }));
}, true);
