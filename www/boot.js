// Sets up window.api (what the desktop app's preload script provided) on top of the in-page backend and the native bridge,
// then starts the app.
import { handlers, on } from './backend.js';

const call = async (name, ...args) => {
  const fn = handlers[name];
  if (!fn) throw new Error('Not available in the Android app: ' + name);
  return fn(...args);
};
const B = window.AndroidBridge || {};
const none = () => Promise.resolve(null);
const VERSION = (window.AndroidBridge && AndroidBridge.version && AndroidBridge.version()) || '0.1.0';

// A simple in-page menu for what the desktop app shows as a native context menu.
function pageMenu(items) {
  return new Promise((resolve) => {
    const ov = document.createElement('div'); ov.className = 'ctx-overlay';
    const box = document.createElement('div'); box.className = 'ctx-box';
    for (const it of items || []) {
      if (it.type === 'separator') { box.appendChild(Object.assign(document.createElement('hr'), {})); continue; }
      const b = document.createElement('button'); b.textContent = (it.checked ? '✓ ' : '') + it.label; b.disabled = it.enabled === false;
      b.onclick = () => { ov.remove(); resolve(String(it.id)); }; box.appendChild(b);
    }
    ov.appendChild(box); ov.addEventListener('click', (e) => { if (e.target === ov) { ov.remove(); resolve(null); } });
    document.body.appendChild(ov);
  });
}

const cbs = { media: [], openVideo: [], update: [], download: [] };
window.__media = (cmd) => cbs.media.forEach((f) => f(cmd));      // called by the native media notification
window.__openVideo = (id) => cbs.openVideo.forEach((f) => f(id)); // called when a YouTube link is opened with this app

window.api = {
  home: (s) => call('yt:home', s), search: (q, f) => call('yt:search', q, f), suggest: (q) => call('yt:suggest', q),
  video: (id) => call('yt:video', id), comments: (id, s, c) => call('yt:comments', id, s, c), replies: (c, m) => call('yt:replies', c, m),
  commentReply: (c, t) => call('me:commentReply', c, t), commentLike: (c, o) => call('me:commentLike', c, o),
  channel: (id) => call('yt:channel', id), channelInfo: (id) => call('yt:channelInfo', id), channelTab: (id, t, s, c) => call('yt:channelTab', id, t, s, c),
  meProgress: () => call('me:progress'), stream: (id, q, force, safe, perf) => call('yt:stream', id, q, force, safe, perf),
  download: (id, k, o) => call('yt:download', id, k, o), openDownloads: none, relaunch: () => location.reload(), quit: () => B.finish && B.finish(),
  streamStats: () => Promise.resolve([]), relatedMore: (id) => call('yt:related-more', id), playerCheck: none,
  spellSuggest: () => null,
  // What the desktop app's preload offered for the log: warnings go to the shell's log file, the report is built here and in the shell.
  pageLog: (level, msg) => { try { B.log && B.log(level, String(msg)); } catch {} return Promise.resolve(); },
  report: async () => {
    let native = ''; try { native = B.report ? B.report() : ''; } catch (e) { native = '(the shell could not make its part: ' + e.message + ')'; }
    const st = await call('settings:get').catch(() => ({}));
    const accts = await call('auth:status').catch(() => null);
    const recent = (await call('dev:log', 0).catch(() => [])).slice(-80).map((l) => `${new Date(l.t).toTimeString().slice(0, 8)} ${l.level.toUpperCase()} ${l.src} ${l.msg}`).join('\n');
    return ['YouTube for Android bug report', native, '', 'Signed in: ' + (accts && accts.active ? 'yes' : 'no'), '', '--- settings ---', JSON.stringify(st), '', '--- backend, recent ---', recent].join('\n');
  },
  openLogs: () => Promise.resolve(false), share: (t) => { B.share ? B.share(String(t)) : B.copy && B.copy(String(t)); return Promise.resolve(true); },
  engineStatus: () => (B.ytdlpStatus ? B.ytdlpStatus() : 'not available'),
  engineUpdate: () => new Promise((res, rej) => {
    if (!B.ytdlpUpdate) return rej(new Error('The video engine is not available.'));
    const id = 'u' + Date.now(); window.__yd = window.__yd || {}; window.__yd[id] = { res, rej }; B.ytdlpUpdate(id);
  }),
  devLog: (s) => call('dev:log', s), devLogClear: () => call('dev:logClear'), devVerbose: (o) => call('dev:verbose', o),
  session: '', showFile: none, setZoom: () => {},
  authStatus: () => call('auth:status'), authBegin: () => call('auth:begin'), authCancel: () => call('auth:cancel'), authSwitch: (id) => call('auth:switch', id),
  authRemove: (id) => call('auth:remove', id), authChannels: () => call('auth:channels'), authSetChannel: (t, n) => call('auth:setChannel', t, n),
  onAuth: (cb) => on('auth', cb),
  meSubs: () => call('me:subs'), meSubsMore: (c) => call('me:subs-more', c), meHistory: () => call('me:history'), mePlaylists: () => call('me:playlists'),
  rate: (id, k) => call('me:rate', id, k), subscribe: (c, o) => call('me:subscribe', c, o), postComment: (id, t) => call('me:comment', id, t),
  addToPlaylist: (p, v) => call('me:addToPlaylist', p, v), playlist: (id) => call('yt:playlist', id), subsList: (id) => call('yt:subs-list', id),
  subsGet: (id, l, a) => call('yt:subs-get', id, l, a), downloadPlaylist: (id, k, o) => call('yt:download-playlist', id, k, o), cancelDownload: () => Promise.resolve(true),
  getSettings: () => call('settings:get'), setSettings: (p) => call('settings:set', p),
  pickDir: none, openExternal: (u) => { B.openExternal ? B.openExternal(String(u)) : window.open(u, '_blank'); return Promise.resolve(); },
  mini: () => Promise.resolve(), copy: (t) => { B.copy && B.copy(String(t)); return Promise.resolve(true); },
  historyStart: (id, t) => call('me:historyStart', id, t), historyTime: (id, t, m) => call('me:historyTime', id, t, m),
  prefetch: (id) => call('yt:prefetch', id), notify: () => Promise.resolve(false),
  onOpenVideo: (cb) => cbs.openVideo.push(cb),
  updateCheck: () => Promise.resolve({ status: 'none', current: VERSION }), updateState: () => Promise.resolve({ status: 'none', current: VERSION, auto: false }),
  updateInstall: none, updateRestart: none, onUpdate: (cb) => cbs.update.push(cb),
  contextMenu: pageMenu, onMedia: (cb) => cbs.media.push(cb), onDownload: (cb) => cbs.download.push(cb),
  miniCmd: () => {}, sendState: (s) => { try { B.playerState && B.playerState(JSON.stringify(s)); } catch {} }, onMiniState: () => {},
};

// The phone's back button: close what is open, leave full screen, or go back; returns false when there is nowhere left to go (the app then goes to the background).
window.__back = () => {
  const q = (s) => document.querySelector(s);
  const ov = q('.ctx-overlay'); if (ov) { ov.click(); return true; }
  if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return true; }
  const st = q('#settings'); if (st && !st.hidden) { st.hidden = true; return true; }
  const back = q('#nav-back'); if (back && !back.disabled) { back.click(); return true; }
  return false;
};

// Load the app's scripts in order, now that window.api exists.
for (const src of ['icons.js', 'settings-schema.js', 'app.js']) {
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.body.appendChild(s); });
}
