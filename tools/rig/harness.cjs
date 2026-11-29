// A test rig: serves ../../www like the Android shell does (https://appassets.androidplatform.net/assets/) in a hidden, muted Electron window,
// with a stand-in for the native bridge (network requests go through Node). It is for looking at the interface and calling the backend; it is not the app.
// Run:  npx electron harness.cjs --remote-debugging-port=9445 --mute-audio --no-sandbox --ozone-platform=headless --disable-gpu
const { app, BrowserWindow, ipcMain, session, net } = require('electron');
const http = require('http'), fs = require('fs'), path = require('path');
const WWW = path.resolve(__dirname, '../../www');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
let win;
app.commandLine.appendSwitch('mute-audio');
app.whenReady().then(async () => {
  session.defaultSession.protocol.handle('https', async (req) => {
    const u = new URL(req.url);
    if (u.hostname === 'appassets.androidplatform.net') {
      let p = u.pathname.replace(/^\/assets\//, ''); if (!p || p.endsWith('/')) p += 'index.html';
      const f = path.join(WWW, decodeURIComponent(p));
      if (!f.startsWith(WWW) || !fs.existsSync(f)) return new Response('not found', { status: 404 });
      return new Response(fs.readFileSync(f), { headers: { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' } });
    }
    return net.fetch(req, { bypassCustomProtocolHandlers: true });
  });
  ipcMain.handle('nf', async (_e, r) => {
    try {
      const headers = { ...(r.headers || {}) }; delete headers['content-length'];
      const res = await fetch(r.url, { method: r.method, headers, body: r.body ? Buffer.from(r.body, 'base64') : undefined, redirect: 'follow' });
      const buf = Buffer.from(await res.arrayBuffer()); const h = {}; res.headers.forEach((v, k) => (h[k] = v));
      return { status: res.status, headers: JSON.stringify(h), body: buf.toString('base64') };
    } catch (e) { return { error: String(e && e.message || e) }; }
  });
  win = new BrowserWindow({ width: 412, height: 915, show: false, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false, offscreen: true } });   // offscreen: drawn into memory, nothing is ever shown
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2 || /\[t\]/.test(msg)) console.log('[page]', msg.slice(0, 300)); });
  let lastFrame = null;
  win.webContents.setFrameRate(15);
  win.webContents.on('did-finish-load', () => win.setContentSize(412, 915));   // an offscreen window starts at 1x1
  win.webContents.on('paint', (_e, _dirty, image) => { lastFrame = image; });
  win.loadURL('https://appassets.androidplatform.net/assets/index.html');
  http.createServer(async (req, res) => {   // screenshots: GET /shot -> png; GET /size?w=&h=
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/size') { win.setSize(+u.searchParams.get('w') || 412, +u.searchParams.get('h') || 915); res.end('ok'); return; }
    await new Promise((r) => setTimeout(r, 300));
    const img = lastFrame || (await win.webContents.capturePage());   // the most recent frame the offscreen window drew
    res.setHeader('content-type', 'image/png'); res.end(img.toPNG());
  }).listen(9446, '127.0.0.1');
});
