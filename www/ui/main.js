import { h } from './dom.js';
import { app } from './app.js';
import { applyLayout } from './layout.js';
import * as updates from './updates.js';
import { S, loadState, applyTheme, measure, on, queue } from './state.js';
import * as nav from './nav.js';
import * as ov from './overlay.js';
import { createHome } from './screens/home.js';
import * as watch from './watch.js';
import * as E from './engine.js';
import * as music from './music.js';
import { createShorts, openShortById } from './screens/shorts.js';
import { signIn, accountMenu, bugReport } from './screens/account.js';
import { openSettings } from './screens/settings.js';
import { openSearch, showResults } from './screens/search.js';
import { createSubs, createYou, openPlaylist, openChannel, openNotifications, openExplore, openHistory } from './screens/lists.js';

export async function start() {
  const root = document.getElementById('app');
  await loadState(); applyLayout();
  readAhead(); applyTheme(); measure();
  window.addEventListener('resize', measure);
  // focusing a text box must not slide the fixed layout up: keep the frame itself from scrolling
  for (const el of [root, document.body, document.documentElement, document.getElementById('pages')]) el && el.addEventListener('scroll', () => { if (el.scrollTop) el.scrollTop = 0; }, { passive: true });
  nav.mount(root);
  for (const el of [root, document.getElementById('pages')]) el.addEventListener('scroll', () => { if (el.scrollTop) el.scrollTop = 0; }, { passive: true });
  Object.assign(app, {
    toast: ov.toast, goHome: () => nav.switchTab('home'), back: nav.back,
    signIn, accountMenu, bugReport, openSettings, closeWatch: watch.close, goShorts: () => nav.switchTab('shorts'),
    openChannel, openPlaylist, openNotifications, openExplore, openHistory,
    search: (q, run) => (run ? showResults(q) : openSearch(q)),
    videoMenu: (v) => ov.menu([{ icon: 'queue', label: 'Add to queue', onclick: () => { queue.items.push(v); ov.toast('Added to queue'); } }, { icon: 'clock', label: 'Save to Watch later', onclick: () => watch.saveMenu(v) }, { icon: 'save', label: 'Save to playlist', onclick: () => watch.saveMenu(v) }, { icon: 'download', label: 'Download', onclick: () => ov.toast('Downloads are not available yet') }, { icon: 'share', label: 'Share', onclick: () => { try { window.AndroidBridge.share('https://youtu.be/' + v.id); } catch {} } }]),
    openShorts: (id) => openShortById(id), createMenu: () => ov.menu([{ icon: 'shorts', label: 'Create a Short', onclick: () => ov.toast('Creating videos is not available in this app') }, { icon: 'videos', label: 'Upload a video', onclick: () => ov.toast('Uploading is not available in this app') }, { icon: 'live', label: 'Go live', onclick: () => ov.toast('Going live is not available in this app') }]),
    musicMode: () => music.toggleMode(),
    openUrl: (u) => { try { window.AndroidBridge.openExternal(u); } catch {} },
  });
  // Opening a channel, list or search from the full-size player: the player shrinks to its bar first, or the page would open hidden behind it.
  for (const k of ['openChannel', 'openPlaylist', 'openNotifications', 'openExplore', 'openHistory', 'search']) { const f = app[k]; app[k] = (...a) => { try { watch.minimize(); } catch {} return f(...a); }; }
  nav.registerRoot('home', createHome);
  nav.registerRoot('shorts', createShorts);
  nav.registerRoot('subs', createSubs);
  nav.registerRoot('you', createYou);
  watch.init();
  music.init();
  updates.init();
  window.__app = app; import('./engine.js').then((E) => (window.__E = E));
  window.__ui = { back: () => (music.active() ? music.back() : nav.back()), openVideoId: (id) => app.openVideoId(id), wantsPip: () => !!(S.settings.pip && !music.active() && app.watchState && app.watchState().mode === 'full' && !E.video.paused) };
  // The shell must decide at the moment you leave the app, so tell it ahead of time whether a picture-in-picture window is wanted.
  let pipSent = null;
  const pipTell = () => { const w = window.__ui.wantsPip(); if (w !== pipSent) { pipSent = w; try { window.AndroidBridge && AndroidBridge.setPip && AndroidBridge.setPip(w); } catch {} } };
  for (const ev of ['play', 'pause', 'ended', 'emptied']) E.video.addEventListener(ev, pipTell);
  setInterval(pipTell, 1000);
  // how far the app reads ahead of the player: much less when saving data, somewhat less when saving power
  function readAhead() { try { window.AndroidBridge && AndroidBridge.setReadAhead && AndroidBridge.setReadAhead(S.settings.dataSaver ? 20 : S.settings.powerSaver ? 60 : 180); } catch {} }
  readAhead(); on('setting', (k) => { if (k === 'dataSaver' || k === 'powerSaver') readAhead(); });
  window.__pip = (on) => { window.__inPip = !!on; if (!on) window.__pipEnd = Date.now(); root.classList.toggle('pip', on); dispatchEvent(new Event('pipchange')); };
  window.api.onOpenVideo((id) => app.openVideoId(id));
  nav.start();
}
