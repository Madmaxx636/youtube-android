// Sets up window.api (what the desktop app's preload script provided) on top of the in-page backend and the native bridge,
// then starts the app.
import { handlers, on } from './backend.js';
import { filterFeed } from './extras.js';

const call = async (name, ...args) => {
  const fn = handlers[name];
  if (!fn) throw new Error('Not available in the Android app: ' + name);
  return fn(...args);
};
const B = window.AndroidBridge || {};
const VERSION = (window.AndroidBridge && AndroidBridge.version && AndroidBridge.version()) || '0.1.0';

const cbs = { openVideo: [], update: [], dl: [] };
window.__dlState = (st) => cbs.dl.forEach((f) => f(st));   // the native downloader's progress
const vdlCbs = [];
window.__vdlState = (st) => vdlCbs.forEach((f) => f(st));   // the same, for saved videos
window.__updState = (st) => cbs.update.forEach((f) => f(st));   // the native updater's progress
window.__openVideo = (id) => cbs.openVideo.forEach((f) => f(id)); // called when a YouTube link is opened with this app

const feed = (name) => (...a) => call(name, ...a).then(filterFeed);   // blocked channels and hidden videos drop out
window.api = {
  suggest: (q) => call('yt:suggest', q),
  video: feed('yt:video'), comments: (id, s, c) => call('yt:comments', id, s, c), replies: (c, m) => call('yt:replies', c, m), postComments: (p, c) => call('yt:postComments', p, c),
  commentReply: (c, t) => call('me:commentReply', c, t), commentLike: (c, o) => call('me:commentLike', c, o),
  channelInfo: (id) => call('yt:channelInfo', id), channelTab: (id, t, s, c) => call('yt:channelTab', id, t, s, c),
  meProgress: () => call('me:progress'), stream: (id, q, force, safe, perf) => call('yt:stream', id, q, force, safe, perf),
  relatedMore: feed('yt:related-more'),
  report: async () => {
    let native = ''; try { native = B.report ? B.report() : ''; } catch (e) { native = '(the shell could not make its part: ' + e.message + ')'; }
    const st = await call('settings:get').catch(() => ({}));
    const accts = await call('auth:status').catch(() => null);
    const recent = (await call('dev:log', 0).catch(() => [])).slice(-80).map((l) => `${new Date(l.t).toTimeString().slice(0, 8)} ${l.level.toUpperCase()} ${l.src} ${l.msg}`).join('\n');
    return ['YouTube for Android bug report', native, '', 'Signed in: ' + (accts && accts.active ? 'yes' : 'no'), '', '--- settings ---', JSON.stringify(st), '', '--- backend, recent ---', recent].join('\n');
  },
  share: (t) => { B.share ? B.share(String(t)) : B.copy && B.copy(String(t)); return Promise.resolve(true); },
  engineStatus: () => (B.ytdlpStatus ? B.ytdlpStatus() : 'not available'),
  engineUpdate: () => new Promise((res, rej) => {
    if (!B.ytdlpUpdate) return rej(new Error('The video engine is not available.'));
    const id = 'u' + Date.now(); window.__yd = window.__yd || {}; window.__yd[id] = { res, rej }; B.ytdlpUpdate(id);
  }),
  authStatus: () => call('auth:status'), authBegin: () => call('auth:begin'), authCancel: () => call('auth:cancel'), authSwitch: (id) => call('auth:switch', id),
  authRemove: (id) => call('auth:remove', id), authChannels: () => call('auth:channels'), authSetChannel: (t, n) => call('auth:setChannel', t, n),
  onAuth: (cb) => on('auth', cb),
  muHome: (c) => call('mu:home', c), muExplore: () => call('mu:explore'), muTuners: (v) => call('mu:tuners', v), muTune: (v, p, q) => call('mu:tune', v, p, q), muSearch: (q, f) => call('mu:search', q, f), muAlbum: (id) => call('mu:album', id), muArtist: (id) => call('mu:artist', id), muPlaylist: (id) => call('mu:playlist', id), muUpNext: (v, p) => call('mu:upnext', v, p), muLyrics: (v) => call('mu:lyrics', v), muLibrary: () => call('mu:library'), muSave: (p, o) => call('mu:save', p, o), muLibraryIds: () => call('mu:libraryIds'),
  createPlaylist: (t, v, p) => call('me:createPlaylist', t, v, p), removeFromPlaylist: (p, v) => call('me:removeFromPlaylist', p, v), deletePlaylist: (p) => call('me:deletePlaylist', p), renamePlaylist: (p, t) => call('me:renamePlaylist', p, t),
  dlStart: (id, url, meta) => { B.dlStart(id, url, JSON.stringify(meta || {})); }, dlList: () => { try { return JSON.parse(B.dlList()); } catch { return { items: [], active: {}, bytes: 0 }; } },
  dlRemove: (id) => { try { return B.dlRemove(id); } catch { return false; } }, onDl: (cb) => cbs.dl.push(cb),
  vdlStart: (id, v, a, meta) => B.vdlStart(id, v, a, JSON.stringify(meta || {})), vdlCancel: (id) => B.vdlCancel && B.vdlCancel(id), vdlRemove: (id) => { try { return B.vdlRemove(id); } catch { return false; } },
  vdlList: () => { try { return JSON.parse(B.vdlList()); } catch { return { items: [], active: {} }; } }, onVdl: (cb) => vdlCbs.push(cb), muPrivate: (id, c) => call('mu:private', id, c),
  chatOpen: (id) => call('yt:chatOpen', id), chatRead: (t) => call('yt:chatRead', t), chatClose: (t) => call('yt:chatClose', t),
  mHome: (c, s) => call('m:home', c, s), mSearch: (q, f) => call('m:search', q, f), mMore: (t) => call('m:more', t), mShorts: (s) => call('m:shorts', s),
  meSubs: feed('me:subs'), meSubsMore: (c) => call('me:subs-more', c), meHistory: () => call('me:history'), mePlaylists: () => call('me:playlists'),
  feedback: (t) => call('me:feedback', t), rate: (id, k) => call('me:rate', id, k), subscribe: (c, o) => call('me:subscribe', c, o), postComment: (id, t) => call('me:comment', id, t),
  addToPlaylist: (p, v) => call('me:addToPlaylist', p, v), playlist: (id) => call('yt:playlist', id),
  subsGet: (id, l, a) => call('yt:subs-get', id, l, a),
  getSettings: () => call('settings:get'), setSettings: (p) => call('settings:set', p),
  historyStart: (id, t) => call('me:historyStart', id, t), historyTime: (id, t, m) => call('me:historyTime', id, t, m),
  prefetch: (id) => call('yt:prefetch', id), channelAvatar: (id, videoId) => call('yt:avatar', id, videoId), prefetchStream: (id, q, perf) => call('yt:prefetch-stream', id, q, perf),
  onOpenVideo: (cb) => cbs.openVideo.push(cb),
  updateCheck: () => call('app:updateCheck', VERSION),
  updateStart: (url, sha) => { try { B.updateStart(url, sha); } catch (e) { return Promise.reject(e); } return Promise.resolve(true); },
  updateAllow: () => { try { B.updateAllow(); } catch {} }, updateCanInstall: () => { try { return B.updateCanInstall(); } catch { return false; } },
  diagnose: () => call('app:diagnose', VERSION), repair: (w) => call('app:repair', w), clearCaches: () => { try { B.clearCaches(); } catch {} },
  onUpdate: (cb) => cbs.update.push(cb),
};

// The phone's back button: the interface closes what is open, or goes back; false means nowhere left to go (the app then goes to the background).
window.__back = () => (window.__ui ? window.__ui.back() : false);

const { start } = await import('./ui/main.js');
start();
