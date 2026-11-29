const { ipcRenderer } = require('electron');
const base = {
  fetch(json) { const r = JSON.parse(json); ipcRenderer.invoke('nf', r).then((x) => window.__nfDone(r.id, x.status || 0, x.headers || '{}', x.body || '', x.error || '')); },
  insets() { return '24,0,0,0'; }, version() { return 'rig-test'; },
  ytdlp(id) { setTimeout(() => window.__ytdlpDone && window.__ytdlpDone(id, '', 'no video engine in the rig'), 10); },
  ytdlpStatus() { return 'error rig'; }, mediaAhead() { return 0; },
};
window.AndroidBridge = new Proxy(base, { get: (t, k) => (k in t ? t[k] : () => ''), has: () => true });
