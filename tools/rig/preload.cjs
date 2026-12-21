const { ipcRenderer } = require('electron');
const base = {
  fetch(json) { const r = JSON.parse(json); ipcRenderer.invoke('nf', r).then((x) => window.__nfDone(r.id, x.status || 0, x.headers || '{}', x.body || '', x.error || '')); },
  insets() { return '24,0,0,0'; }, version() { return 'rig-test'; },
  ytdlp(id, argsJson) { ipcRenderer.invoke('ytdlp', JSON.parse(argsJson)).then((x) => window.__ytdlpDone && window.__ytdlpDone(id, x.out || '', x.err || '')); },
  ytdlpStatus() { return 'error rig'; }, mediaAhead() { return 0; },
};
window.AndroidBridge = new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => ''), has: () => true });
