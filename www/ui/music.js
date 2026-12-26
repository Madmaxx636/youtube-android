// Music mode: one tap turns the whole app into a YouTube Music style app until it is switched back. Laid out after the current YouTube Music app:
// Home, Search (with Explore folded in) and Library along the bottom, artwork-led album, playlist and artist pages, a now-playing screen with the
// queue underneath, lyrics, your library (saving albums and playlists, liking songs, making playlists, following artists) and downloads that
// play without a connection. The sound comes from the same player as the videos, audio only.
import { h, ic, fmtDur, ls, debounce } from './dom.js';
import { S, setSetting, barColors, on } from './state.js';
import { sheet, menu, toast, closeTop, dialog, confirmDialog, pick } from './overlay.js';
import * as E from './engine.js';
import { initCar } from './car.js';
import { app } from './app.js';

const api = () => window.api;
const M = { on: false, tab: 'home', stack: [], roots: {}, queue: [], idx: -1, shuffle: false, repeat: 'off', radio: false, now: null, from: '', sleepAt: 0, speed: 1, loaded: '', pending: '', resume: null, fails: 0 };
let tuners = { id: '', list: [], on: '' }, lyr = null;
let root, pagesEl, miniEl, navEl, nowEl;
const BG = '#030303';
const saved = new Set();          // ids of albums and playlists in your library
const following = new Set();      // artists in your library
const DL = { items: new Map(), active: {} };   // downloads: id -> details, and what is downloading (id -> percent)

export const active = () => M.on;
export const playing = () => M.on && !E.video.paused;

// ---------- small pieces ----------
const logoSvg = '<svg viewBox="0 0 24 24" width="30" height="30"><circle cx="12" cy="12" r="12" fill="#f03"/><circle cx="12" cy="12" r="7.2" fill="none" stroke="#fff" stroke-width="1.4"/><path d="M10 8.6v6.8l5.6-3.4z" fill="#fff"/></svg>';
const logo = () => h('div.mlogo', h('span', { html: logoSvg }), h('b', 'Music'));
// Artwork at a size that stays sharp where it is shown: video thumbnails go to their full-size versions (max resolution for the big
// artwork, 640x480 elsewhere) and Google-hosted covers are asked for at the size needed. Each step falls back to the next if it is missing.
const YTVI = /^https:\/\/i\d?\.ytimg\.com\/vi(?:_webp)?\/([\w-]{11})\//;
function artUrls(url, big) {
  if (!url) return [];
  const m = YTVI.exec(url); if (m) { const b = 'https://i.ytimg.com/vi/' + m[1] + '/'; return big ? [b + 'maxresdefault.jpg', b + 'sddefault.jpg', b + 'hqdefault.jpg', url] : [b + 'sddefault.jpg', b + 'hqdefault.jpg', url]; }
  if (/googleusercontent\.com|ggpht\.com/.test(url)) { const n = big ? 1080 : 400; return [url.replace(/=w\d+-h\d+[^&]*$/, `=w${n}-h${n}-l90-rj`).replace(/=s\d+[^&]*$/, '=s' + n), url]; }
  return [url];
}
function loadArt(im, url, big) {
  const list = artUrls(url, big); let k = 0;
  im.dataset.art = url || '';
  const next = () => { if (k >= list.length) { im.removeAttribute('src'); im.classList.add('noimg'); return; } im.classList.remove('noimg'); im.src = list[k++]; };
  im.onerror = next;
  im.onload = () => { if (im.naturalWidth <= 120 && k < list.length && YTVI.test(im.src)) next(); };   // (a missing video picture can come back as a 120px grey placeholder)
  if (list.length) next(); else im.classList.add('noimg');
}
function pic(url, cls = '', big = false) {
  const im = h('img' + (cls ? '.' + cls : ''), { alt: '', loading: big ? 'eager' : 'lazy', decoding: 'async', draggable: 'false' });
  loadArt(im, url, big);
  return im;
}
const setPic = (img, url, big = true) => { if (!img || img.dataset.art === (url || '')) return; loadArt(img, url, big); };
const byline = (it) => it.sub || [it.artist, it.album && it.album.name].filter(Boolean).join(' • ');
const cover = (it) => (DL.items.get(it.id) && DL.items.get(it.id).cover) || it.thumb;
function skeleton(n = 6) { return h('div.mskel', Array.from({ length: n }, () => h('div.mrow.sk', h('div.mth'), h('div.mtx', h('i'), h('i.s'))))); }
function failure(e, retry) {
  const off = navigator.onLine === false;
  return h('div.mempty', h('h3', off ? 'You are offline' : 'Something went wrong'), h('p', off ? 'Your downloads still play: Library, Downloads.' : String((e && e.message) || e).slice(0, 140)),
    off ? h('button.mpill', { onclick: () => { switchTab('library'); M.roots.library.setChip && M.roots.library.setChip('downloads'); } }, 'Downloads') : h('button.mpill', { onclick: retry }, 'Try again'));
}
async function fill(host, fn, render) {
  host.replaceChildren(skeleton());
  try { const r = await fn(); host.replaceChildren(...[].concat(render(r)).filter(Boolean)); markRows(); }
  catch (e) { host.replaceChildren(failure(e, () => fill(host, fn, render))); }
}
const needSignIn = (why) => { if (S.signedIn) return false; app.signIn && app.signIn(why); return true; };
const share = (url) => { try { window.AndroidBridge.share(url); } catch { try { navigator.clipboard.writeText(url); toast('Link copied'); } catch {} } };

// ---------- pages and navigation ----------
function newPage(o = {}) {
  const body = h('div.mbody'), scroller = h('div.mscroll', o.top || null, body);
  const el = h('section.mpage' + (o.cls ? '.' + o.cls : ''), scroller);
  return { el, body, scroller };
}
function show(pg) {
  for (const x of pagesEl.children) x.hidden = x !== pg.el;
  if (!pg.el.parentNode) pagesEl.appendChild(pg.el);
  pg.el.hidden = false;
  if (pg.onShow) pg.onShow();
}
function push(pg) { M.stack.push(pg); show(pg); }
export function back() {
  if (!M.on) return false;
  if (closeTop()) return true;
  if (nowEl.classList.contains('open')) { closeNow(); return true; }
  if (M.stack.length) { const pg = M.stack.pop(); pg.el.remove(); show(M.stack.length ? M.stack[M.stack.length - 1] : M.roots[M.tab]); return true; }
  if (M.tab !== 'home') { switchTab('home'); return true; }
  return false;
}
function switchTab(tab) {
  if (M.roots[tab] && tab === M.tab && !M.stack.length) { M.roots[tab].scroller.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  for (const pg of M.stack) pg.el.remove(); M.stack = [];
  M.tab = tab;
  if (!M.roots[tab]) M.roots[tab] = ({ home: homePage, search: searchTab, library: libraryPage })[tab]();
  show(M.roots[tab]);
  for (const b of navEl.querySelectorAll('button')) { const on = b.dataset.tab === tab; b.classList.toggle('on', on); b.querySelector('.nvi').replaceChildren(ic(NAV.find((n) => n[0] === b.dataset.tab)[on ? 3 : 2])); }
}
const NAV = [['home', 'Home', 'home-o', 'home'], ['search', 'Search', 'search', 'searchFill'], ['library', 'Library', 'bookmark', 'bookmarkOn']];

// ---------- top bar ----------
function avatarBtn() {
  const acct = S.account;
  return h('button.mib.av', { 'aria-label': 'Account', onclick: () => accountMenu() }, acct && acct.avatar ? pic(acct.avatar) : ic('you'));
}
function accountMenu() {
  menu([
    { icon: 'videos', label: 'Switch to YouTube', sub: 'Leave music mode', onclick: () => leave() },
    S.signedIn ? { icon: 'you', label: S.account.name || 'Account', sub: 'Switch account or sign out', onclick: () => app.accountMenu && app.accountMenu() } : { icon: 'you', label: 'Sign in', onclick: () => app.signIn && app.signIn() },
    { icon: 'timer', label: 'Sleep timer', sub: M.sleepAt ? 'Stops in ' + Math.max(1, Math.round((M.sleepAt - Date.now()) / 60000)) + ' min' : '', onclick: sleepMenu },
    { icon: 'download', label: 'Downloads', onclick: () => { switchTab('library'); M.roots.library.setChip('downloads'); } },
    { icon: 'settings', label: 'Settings', onclick: () => { leave(); app.openSettings && app.openSettings(); } },
  ], { title: 'Music' });
}
function topBar(title) {
  return h('header.mtop', title ? h('h1.mt1', title) : logo(), h('div.grow'),
    h('button.mswitch', { 'aria-label': 'Switch to video', onclick: () => leave() }, ic('videos'), h('span', 'Video')),
    h('button.mib', { 'aria-label': 'Cast', onclick: () => toast('No Cast devices found') }, ic('cast')),
    avatarBtn());
}

// ---------- items, menus and rows ----------
function open(it, list, from) {
  if (it.kind === 'song') return playList(list && list.length ? list : [it], Math.max(0, (list || [it]).indexOf(it)), from);
  if (it.kind === 'album') return openAlbum(it);
  if (it.kind === 'artist') return openArtist(it);
  if (it.kind === 'playlist') return openPlaylist(it);
}
async function startRadio(it) {
  toast('Starting radio…');
  try { const r = await api().muUpNext(it.id); const songs = songOnly([it, ...r.items.filter((x) => x.id !== it.id)]); playList(songs, 0, (it.title || '') + ' Radio'); }
  catch (e) { toast('Could not start the radio: ' + e.message); }
}
function songMenu(it, ctx = {}) {
  const liked = M.liked.has(it.id), have = DL.items.has(it.id), getting = it.id in DL.active;
  menu([
    { icon: 'radio', label: 'Start radio', onclick: () => startRadio(it) },
    { icon: 'next', label: 'Play next', onclick: () => { addToQueue(it, true); toast('Will play next'); } },
    { icon: 'queue', label: 'Add to queue', onclick: () => { addToQueue(it, false); toast('Added to queue'); } },
    { icon: liked ? 'likeOn' : 'like', label: liked ? 'Remove from liked songs' : 'Add to liked songs', onclick: () => like(it, !liked) },
    { icon: 'playlistAdd', label: 'Save to playlist', onclick: () => saveToPlaylist([it]) },
    { icon: have ? 'downloadDone' : 'download', label: have ? 'Remove download' : getting ? 'Downloading… ' + DL.active[it.id] + '%' : 'Download', onclick: () => (have ? removeDownload(it) : download([it])) },
    ctx.queueIdx != null && ctx.queueIdx !== M.idx ? { icon: 'close', label: 'Remove from queue', onclick: () => { M.queue.splice(ctx.queueIdx, 1); if (ctx.queueIdx < M.idx) M.idx--; refreshQueue(); } } : null,
    ctx.ownPlaylist ? { icon: 'trash', label: 'Remove from playlist', onclick: async () => { try { await api().removeFromPlaylist(ctx.ownPlaylist, it.id); toast('Removed from the playlist'); ctx.onRemoved && ctx.onRemoved(); } catch (e) { toast('Could not remove it: ' + e.message); } } } : null,
    it.album && it.album.id ? { icon: 'playlist', label: 'Go to album', onclick: () => { closeNow(); openAlbum({ id: it.album.id, title: it.album.name, thumb: it.thumb }); } } : null,
    it.artistId ? { icon: 'people', label: 'Go to artist', onclick: () => { closeNow(); openArtist({ id: it.artistId, title: it.artist }); } } : null,
    { icon: 'share', label: 'Share', onclick: () => share('https://music.youtube.com/watch?v=' + it.id) },
  ], { title: it.title });
}
function collectionMenu(it, tracks) {
  const pl = it.playlistId || (it.kind === 'playlist' ? it.id : '');
  const isSaved = pl && saved.has(pl);
  menu([
    tracks && tracks.length ? { icon: 'shuffle', label: 'Shuffle play', onclick: () => shufflePlay(tracks, it.title) } : null,
    tracks && tracks.length ? { icon: 'radio', label: 'Start radio', onclick: () => startRadio(tracks[0]) } : null,
    tracks && tracks.length ? { icon: 'next', label: 'Play next', onclick: () => { [...tracks].reverse().forEach((t) => addToQueue(t, true)); toast(tracks.length + ' songs will play next'); } } : null,
    tracks && tracks.length ? { icon: 'queue', label: 'Add to queue', onclick: () => { tracks.forEach((t) => addToQueue(t, false)); toast(tracks.length + ' songs added to the queue'); } } : null,
    pl && !it.own ? { icon: isSaved ? 'bookmarkOn' : 'bookmark', label: isSaved ? 'Remove from library' : 'Save to library', onclick: () => toggleSave(it, !isSaved) } : null,
    tracks && tracks.length ? { icon: 'download', label: 'Download', onclick: () => download(tracks) } : null,
    tracks && tracks.length ? { icon: 'playlistAdd', label: 'Save to playlist', onclick: () => saveToPlaylist(tracks) } : null,
    it.own ? { icon: 'trash', label: 'Delete playlist', danger: true, onclick: async () => { if (!(await confirmDialog('Delete playlist?', `"${it.title}" will be deleted from your account.`, 'Delete'))) return; try { await api().deletePlaylist(pl); toast('Playlist deleted'); back(); refreshLibrary(); } catch (e) { toast('Could not delete it: ' + e.message); } } } : null,
    pl ? { icon: 'share', label: 'Share', onclick: () => share('https://music.youtube.com/playlist?list=' + pl) } : null,
  ], { title: it.title });
}
function songRow(it, list, o = {}) {
  const lead = o.index != null ? h('span.mnum', String(o.index)) : h('div.mth' + (it.video ? '.wide' : ''), pic(cover(it)));
  const dl = DL.items.has(it.id) ? ic('downloadDone', 'mdl') : null;
  return h('div.mrow', { dataset: { id: it.id }, onclick: () => open(it, list, o.from) }, lead,
    h('div.mtx', h('b', it.title), h('span', dl, o.index != null ? [it.artist || it.sub || '', it.duration].filter(Boolean).join(' • ') : [byline(it), o.dur && it.duration].filter(Boolean).join(' • '))),
    h('button.mib.sm', { 'aria-label': 'More', onclick: (e) => { e.stopPropagation(); songMenu(it, o.ctx || {}); } }, ic('more')));
}
function listItem(it, list) {   // an album, artist or playlist as a row
  const sub = it.sub || it.kind[0].toUpperCase() + it.kind.slice(1);
  return h('div.mrow', { onclick: () => open(it, list) }, h('div.mth' + (it.kind === 'artist' ? '.round' : ''), it.icon ? h('div.mthi', ic(it.icon)) : pic(it.thumb)), h('div.mtx', h('b', it.title), h('span', sub)),
    it.kind !== 'artist' ? h('button.mib.sm', { 'aria-label': 'More', onclick: (e) => { e.stopPropagation(); collectionMenu(it); } }, ic('more')) : null);
}
function card(it, list) {
  return h('div.mcard' + (it.kind === 'artist' ? '.artist' : ''), { onclick: () => open(it, list) }, h('div.mart', pic(it.thumb)), h('b', it.title), h('span', it.kind === 'song' ? byline(it) : it.sub || ''));
}
function shelf(sec, o = {}) {
  const items = sec.items, songs = items.every((i) => i.kind === 'song');
  const head = h('div.msh', h('div.grow', sec.sub ? h('p', sec.sub) : null, h('h2', sec.title || '')), o.playAll ? h('button.mtag', { onclick: () => playList(songOnly(items), 0, sec.title) }, 'Play all') : null);
  if (songs && !o.cards) {
    if (items.length <= 4 || o.list) return h('section.msec', head, h('div.mlist', items.map((it) => songRow(it, items, { from: sec.title }))));
    const cols = []; for (let i = 0; i < items.length; i += 4) cols.push(h('div.qcol', items.slice(i, i + 4).map((it) => songRow(it, items, { from: sec.title }))));
    return h('section.msec', head, h('div.hscroll.snap', cols));
  }
  return h('section.msec', head, h('div.hscroll', items.map((it) => card(it, items))));
}

// ---------- your library: liking, saving, following, playlists ----------
M.liked = new Set(ls.get('mliked', []));
async function like(it, yes) {
  if (needSignIn('Sign in to like songs.')) return;
  try { await api().rate(it.id, yes ? 'like' : 'none'); if (yes) M.liked.add(it.id); else M.liked.delete(it.id); ls.set('mliked', [...M.liked].slice(-2000)); toast(yes ? 'Added to Liked music' : 'Removed from Liked music'); paintNow(); }
  catch (e) { toast('Could not change that: ' + e.message); }
}
async function toggleSave(it, yes) {
  if (needSignIn('Sign in to save to your library.')) return false;
  const pl = it.playlistId || it.id;
  try { await api().muSave(pl, yes); if (yes) saved.add(pl); else saved.delete(pl); toast(yes ? 'Saved to library' : 'Removed from library'); refreshLibrary(); return true; }
  catch (e) { toast('Could not change that: ' + e.message); return false; }
}
async function loadLibraryIds() {
  if (!S.signedIn) return;
  try { const r = await api().muLibraryIds(); saved.clear(); r.playlists.forEach((x) => saved.add(x)); following.clear(); r.artists.forEach((x) => following.add(x)); } catch {}
}
async function saveToPlaylist(tracks) {
  if (needSignIn('Sign in to save to a playlist.')) return;
  const ids = songOnly(tracks).map((t) => t.id); if (!ids.length) return;
  let lib = null; try { lib = await api().muLibrary(); } catch (e) { toast('Could not load your playlists: ' + e.message); return; }
  const me = [S.account && S.account.channel, S.account && S.account.name].filter(Boolean).map((x) => String(x).toLowerCase());
  const mine = lib.playlists.filter((p) => p.own || me.includes(String(p.sub || '').split(' • ')[0].toLowerCase()));   // only your own playlists can take songs
  const s = menu([
    { icon: 'plus', label: 'New playlist', onclick: () => newPlaylist(ids) },
    { divider: true },
    ...mine.map((p) => ({ icon: 'playlist', label: p.title, sub: p.sub, onclick: async () => {
      try { for (const v of ids) await api().addToPlaylist(p.id, v); toast(ids.length > 1 ? `${ids.length} songs saved to ${p.title}` : 'Saved to ' + p.title); }
      catch (e) { toast('Could not save it: ' + e.message); }
    } })),
  ], { title: 'Save to playlist' });
  return s;
}
async function newPlaylist(ids = []) {
  if (needSignIn('Sign in to make playlists.')) return;
  const name = await dialog({ title: 'New playlist', input: { placeholder: 'Title' }, actions: [{ label: 'Cancel', value: false }, { label: 'Create', value: true }] });
  if (!name || typeof name !== 'string' || !name.trim()) return;
  const who = await pick({ title: 'Who can see it?', value: 'PRIVATE', options: [['PRIVATE', 'Private', 'Only you'], ['UNLISTED', 'Unlisted', 'Anyone with the link'], ['PUBLIC', 'Public', 'Anyone can find it']] });
  if (!who) return;
  try { await api().createPlaylist(name.trim(), ids, who); toast(ids.length ? `Made "${name.trim()}" with ${ids.length} song${ids.length === 1 ? '' : 's'}` : `Made "${name.trim()}"`); refreshLibrary(); }
  catch (e) { toast('Could not make the playlist: ' + e.message); }
}
async function followArtist(id, yes) {
  if (needSignIn('Sign in to subscribe to artists.')) return false;
  try { await api().subscribe(id, yes); if (yes) { following.add(id); S.subIds && S.subIds.add(id); } else { following.delete(id); S.subIds && S.subIds.delete(id); } toast(yes ? 'Subscribed' : 'Unsubscribed'); refreshLibrary(); return true; }
  catch (e) { toast('Could not change that: ' + e.message); return false; }
}

// ---------- downloads ----------
function loadDownloads() {
  const r = api().dlList ? api().dlList() : { items: [], active: {} };
  DL.items.clear(); for (const m of r.items || []) DL.items.set(m.id, m);
  DL.active = r.active || {}; DL.bytes = r.bytes || 0;
}
const dlQueue = []; let dlBusy = false;
function download(tracks) {
  const songs = songOnly(tracks).filter((t) => !DL.items.has(t.id) && !(t.id in DL.active) && !dlQueue.some((q) => q.id === t.id));
  if (!songs.length) { toast('Already downloaded'); return; }
  dlQueue.push(...songs); songs.forEach((t) => { DL.active[t.id] = 0; });
  toast(songs.length > 1 ? `Downloading ${songs.length} songs` : 'Downloading…');
  pumpDownloads(); refreshDownloads(); paintNow();
}
async function pumpDownloads() {
  if (dlBusy) return; const t = dlQueue.shift(); if (!t) return; dlBusy = true;
  try {
    const s = await api().stream(t.id, 'audio', false, false, {});   // the same lookup that plays it; the address is good for hours
    const url = s.audio || s.video; if (!url) throw new Error('No sound address');
    api().dlStart(t.id, url, { id: t.id, title: t.title, artist: t.artist || '', artistId: t.artistId || '', sub: byline(t), thumb: t.thumb || '', album: t.album || null, duration: t.duration || '' });
  } catch (e) { delete DL.active[t.id]; dlBusy = false; toast(`Could not download "${t.title}": ${e.message}`); pumpDownloads(); refreshDownloads(); }
}
function onDownloadState(st) {
  if (!st || !st.id) return;
  if (st.state === 'downloading' || st.state === 'queued') DL.active[st.id] = st.pct || 0;
  else {
    delete DL.active[st.id]; dlBusy = false;
    if (st.state === 'done') loadDownloads();
    else if (st.state === 'error') toast('A download failed: ' + (st.detail || 'unknown error'));
    pumpDownloads();
    if (!dlQueue.length && !Object.keys(DL.active).length && st.state === 'done') toast('Downloads finished');
  }
  refreshDownloads(); if (M.now && M.now.id === st.id) paintNow();
}
async function removeDownload(it) { if (api().dlRemove(it.id)) { DL.items.delete(it.id); toast('Download removed'); refreshDownloads(); paintNow(); } }
let dlRefreshT = 0;
function refreshDownloads() {
  clearTimeout(dlRefreshT);
  dlRefreshT = setTimeout(() => {
    const lib = M.roots.library; if (lib && lib.chip === 'downloads') lib.draw();
    if (root) for (const b of root.querySelectorAll('.mdlbtn')) b.paint();
    // rows already on screen get (or lose) their small "downloaded" mark
    if (root) for (const r of root.querySelectorAll('.mrow[data-id]')) {
      const has = DL.items.has(r.dataset.id), mark = r.querySelector('svg.mdl'), sub = r.querySelector('.mtx span');
      if (has && !mark && sub) sub.prepend(ic('downloadDone', 'mdl')); else if (!has && mark) mark.remove();
    }
  }, 120);
}
const offlineUrl = (id) => { const m = DL.items.get(id); return m && m.file ? 'https://appassets.androidplatform.net/offline/' + m.file : ''; };

// ---------- Home ----------
function homePage() {
  let chip = '';
  const chipsHost = h('div.mchips'), host = h('div.mhost');
  const pg = newPage({ top: h('div.mtophost', topBar(), chipsHost) });
  pg.body.append(host);
  const run = () => fill(host, () => api().muHome(chip), (r) => {
    chipsHost.replaceChildren(...r.chips.map((c) => h('button.mchip' + (c === chip ? '.on' : ''), { onclick: () => { if (/podcast/i.test(c)) return openExploreTile('podcasts', c); chip = chip === c ? '' : c; run(); } }, c)));
    const recent = ls.get('mrecent', []), out = [];
    if (recent.length && !chip) out.push(listenAgain(recent.slice(0, 12)));
    out.push(...r.sections.map((s) => shelf(s, { playAll: s.items.every((i) => i.kind === 'song') })));
    return out.length ? out : h('div.mempty', h('h3', 'Nothing here yet'));
  });
  run(); pg.reload = run;
  return pg;
}
function listenAgain(items) {   // a two-row grid of small squares, like the app's "Listen again"
  return h('section.msec', h('div.msh', h('div.grow', h('p', S.account ? S.account.name : ''), h('h2', 'Listen again'))),
    h('div.lagrid', items.map((it) => h('div.lacell', { onclick: () => open(it, items, 'Listen again') }, h('div.mart', pic(it.thumb)), h('b', it.title)))));
}

// ---------- Search tab (Explore folded in) ----------
function searchTab() {
  const host = h('div.mhost'), recentHost = h('div.mlist');
  const pill = h('button.msearchpill', { onclick: () => openSearch('') }, ic('search'), h('span', 'Search songs, artists, podcasts'));
  const pg = newPage({ top: h('div.mtophost', h('header.mtop.stop', pill, h('div.mmicw', h('button.mib.round', { 'aria-label': 'Search', onclick: () => openSearch('') }, ic('mic'))))) });
  const tiles = h('div.mtiles', [['newRel', 'New releases', 'new'], ['trending', 'Charts', 'charts'], ['mood', 'Moods & genres', 'moods'], ['podcast', 'Podcasts', 'podcasts']].map(([icn, label, k]) =>
    h('button.mtile', { onclick: () => openExploreTile(k, label) }, ic(icn), h('b', label))));
  pg.body.append(recentHost, tiles, host);
  const drawRecent = () => recentHost.replaceChildren(...ls.get('msearches', []).slice(0, 6).map((t) => h('div.mrow.srow', { onclick: () => openSearch(t, true) }, ic('history'), h('div.mtx', h('b', t)),
    h('button.mib.sm', { 'aria-label': 'Put in the search box', onclick: (e) => { e.stopPropagation(); openSearch(t + ' '); } }, ic('back', 'rot')))));
  pg.onShow = drawRecent; drawRecent();
  const run = () => fill(host, () => api().muExplore(), (r) => r.sections.map((s) => shelf(s, { playAll: s.items.every((i) => i.kind === 'song') })));
  run(); pg.reload = run;
  return pg;
}
function openExploreTile(k, label) {
  const pg = detailBar(newPage({ cls: 'plain' }), label); const host = h('div.mhost'); pg.body.append(h('h1.mbig', label), host); push(pg);
  if (k === 'moods') {
    fill(host, () => api().muHome(''), (r) => h('div.mmoods', r.chips.filter((c) => !/podcast/i.test(c)).map((c, i) => h('button.mmood', { style: `--c:${['#ff4e45', '#3ea6ff', '#ffcc00', '#2ba640', '#9c27b0', '#ff7a00', '#00bfa5', '#e91e63'][i % 8]}`, onclick: () => openMood(c) }, c))));
  } else if (k === 'podcasts') {
    fill(host, () => api().muSearch('podcasts', 'playlist'), (r) => r.sections.map((s) => h('section.msec', h('div.mlist', s.items.map((it) => listItem(it, s.items))))));
  } else {
    fill(host, () => api().muExplore(), (r) => {
      const want = k === 'new' ? /new|release|album|single/i : /chart|top|trend/i;
      const secs = r.sections.filter((s) => want.test(s.title)); return (secs.length ? secs : r.sections).map((s) => shelf(s, { list: k === 'charts', playAll: s.items.every((i) => i.kind === 'song') }));
    });
  }
}
function openMood(chip) {
  const pg = detailBar(newPage({ cls: 'plain' }), chip); const host = h('div.mhost'); pg.body.append(h('h1.mbig', chip), host); push(pg);
  fill(host, () => api().muHome(chip), (r) => r.sections.map((s) => shelf(s, { playAll: s.items.every((i) => i.kind === 'song') })));
}

// ---------- search results ----------
function openSearch(q0, runNow) {
  const pg = newPage({ cls: 'search' });
  const input = h('input', { type: 'search', placeholder: 'Search songs, artists, podcasts', enterkeyhint: 'search', autocomplete: 'off', value: q0 || '' });
  const clear = h('button.mib', { 'aria-label': 'Clear', onclick: () => { input.value = ''; input.focus(); draw(); } }, ic('close'));
  const bar = h('header.mtop.solid', h('button.mib', { 'aria-label': 'Back', onclick: () => back() }, ic('back')), h('div.msbox', input, clear));
  const chipsHost = h('div.mchips'), list = h('div.mhost');
  pg.scroller.insertBefore(h('div.mtophost', bar, chipsHost), pg.body); pg.body.append(list);
  let filter = '', seq = 0, last = '';
  const FILTERS = [['', 'All'], ['song', 'Songs'], ['video', 'Videos'], ['album', 'Albums'], ['artist', 'Artists'], ['playlist', 'Community playlists']];
  const remember = (q) => { const l = ls.get('msearches', []).filter((x) => x !== q); l.unshift(q); ls.set('msearches', l.slice(0, 20)); };
  const row = (text, kind) => h('div.mrow.srow', { onclick: () => { input.value = text; run(text); } }, ic(kind === 'recent' ? 'history' : 'search'), h('div.mtx', h('b', text)),
    h('button.mib.sm', { 'aria-label': 'Put in the search box', onclick: (e) => { e.stopPropagation(); input.value = text + ' '; input.focus(); draw(); } }, ic('back', 'rot')));
  async function draw() {
    const q = input.value.trim(); clear.style.display = input.value ? '' : 'none'; chipsHost.replaceChildren(); const my = ++seq;
    if (!q) { list.replaceChildren(...ls.get('msearches', []).map((t) => row(t, 'recent'))); return; }
    list.replaceChildren(...ls.get('msearches', []).filter((t) => t.toLowerCase().startsWith(q.toLowerCase())).slice(0, 3).map((t) => row(t, 'recent')));
    try { const s = await api().suggest(q); if (my === seq) list.replaceChildren(...s.slice(0, 8).map((t) => row(t, 'suggest'))); } catch {}
  }
  async function run(q) {
    q = q.trim(); if (!q) return; remember(q); last = q; input.blur();
    chipsHost.replaceChildren(...FILTERS.map(([k, label]) => h('button.mchip' + (k === filter ? '.on' : ''), { onclick: () => { filter = k; run(last); } }, label)));
    fill(list, () => api().muSearch(q, filter), (r) => {
      if (!r.sections.length) return h('div.mempty', h('h3', 'No results for "' + q + '"'));
      const block = (title, items) => h('section.msec', title ? h('div.msh', h('h2', title)) : null, h('div.mlist', items.map((it) => (it.kind === 'song' ? songRow(it, items, { dur: true, from: q }) : listItem(it, items)))));
      if (filter) return r.sections.map((sec) => block(sec.title, sec.items));
      const [top, ...rest] = r.sections, all = rest.flatMap((x) => x.items), seen = new Set(top.items.map((x) => x.kind + x.id));
      const groups = [['Songs', (x) => x.kind === 'song' && !x.video], ['Videos', (x) => x.kind === 'song' && x.video], ['Albums', (x) => x.kind === 'album'], ['Artists', (x) => x.kind === 'artist'], ['Community playlists', (x) => x.kind === 'playlist']];
      const out = [topResult(top.items)];
      for (const [name, f] of groups) { const items = all.filter((x) => f(x) && !seen.has(x.kind + x.id)); if (items.length) out.push(block(name, items)); }
      return out;
    });
  }
  input.addEventListener('input', debounce(draw, 180));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(input.value); });
  push(pg); draw(); if (runNow && q0) run(q0); else setTimeout(() => input.focus(), 60);
}
function topResult(items) {   // the first result as a card with its own play button, like the app
  const it = items[0]; if (!it) return null;
  const rest = items.slice(1);
  const big = h('div.mtop1', { onclick: () => open(it, songOnly(items)) }, h('div.mth' + (it.kind === 'artist' ? '.round' : ''), pic(it.thumb)), h('div.mtx', h('b', it.title), h('span', it.kind === 'song' ? byline(it) : it.sub || it.kind)),
    it.kind === 'song' || it.kind === 'album' || it.kind === 'playlist' ? h('button.mplaybtn', { 'aria-label': 'Play', onclick: (e) => { e.stopPropagation(); it.kind === 'song' ? playList([it], 0) : open(it); } }, ic('play')) : null);
  return h('section.msec', h('div.msh', h('h2', 'Top result')), big, rest.length ? h('div.mlist', rest.map((x) => (x.kind === 'song' ? songRow(x, items, { dur: true }) : listItem(x, items)))) : null);
}

// ---------- Library ----------
function libraryPage() {
  const chipsHost = h('div.mchips'), tools = h('div.mltools'), host = h('div.mhost');
  const pg = newPage({ top: h('div.mtophost', topBar('Library'), chipsHost, tools) });
  pg.body.append(host);
  const fab = h('button.mfab', { onclick: () => newPlaylist([]) }, ic('plus'), h('span', 'New'));
  pg.el.append(fab);
  let lib = null, err = null, sort = ls.get('mlibSort', 'recent'), grid = ls.get('mlibGrid', false);
  pg.chip = ls.get('mlibChip', 'playlists');
  const CHIPS = [['playlists', 'Playlists'], ['songs', 'Songs'], ['albums', 'Albums'], ['artists', 'Artists'], ['downloads', 'Downloads'], ['history', 'History']];
  const sorted = (arr) => (sort === 'az' ? [...arr].sort((a, b) => a.title.localeCompare(b.title)) : arr);
  function draw() {
    chipsHost.replaceChildren(...CHIPS.map(([k, label]) => h('button.mchip' + (k === pg.chip ? '.on' : ''), { onclick: () => { pg.chip = k; ls.set('mlibChip', k); draw(); } }, label)));
    tools.replaceChildren(...[h('button.msort', { onclick: () => { sort = sort === 'recent' ? 'az' : 'recent'; ls.set('mlibSort', sort); draw(); } }, h('span', sort === 'recent' ? 'Recent activity' : 'A–Z'), ic('dropdown')), h('div.grow'),
      pg.chip !== 'songs' && pg.chip !== 'downloads' ? h('button.mib.sm', { 'aria-label': grid ? 'List view' : 'Grid view', onclick: () => { grid = !grid; ls.set('mlibGrid', grid); draw(); } }, ic(grid ? 'listView' : 'grid')) : null].filter(Boolean));
    fab.hidden = pg.chip !== 'playlists' || !S.signedIn;
    tools.hidden = pg.chip === 'history';   // history is always newest first
    if (pg.chip === 'downloads') return drawDownloads();
    if (pg.chip === 'history') return drawHistory();
    if (!S.signedIn) { host.replaceChildren(h('div.mempty', h('h3', 'Sign in to see your library'), h('p', 'Your liked songs, playlists, albums and artists show up here. Downloads work without signing in.'), h('button.mpill', { onclick: () => app.signIn && app.signIn('Sign in to use your music library.') }, 'Sign in'))); return; }
    if (!lib) { host.replaceChildren(err ? failure(err, load) : skeleton(6)); return; }
    const view = (items) => (grid ? h('div.mgrid', items.map((it) => card(it, items))) : h('div.mlist', items.map((it) => listItem(it, items))));
    if (pg.chip === 'playlists') {
      const liked = Object.assign({ icon: 'likeOn' }, lib.liked || { kind: 'playlist', id: 'LM', auth: true, title: 'Liked music', sub: 'Auto playlist' });
      const dls = { kind: 'playlist', id: '__dl', title: 'Downloads', sub: DL.items.size === 1 ? '1 song' : DL.items.size + ' songs', icon: 'downloadDone' };
      const me = [S.account && S.account.channel, S.account && S.account.name].filter(Boolean).map((x) => String(x).toLowerCase());
      // your own playlists can be edited and deleted; ones you saved from others can be taken out of the library instead
      host.replaceChildren(view([liked, dls, ...sorted(lib.playlists.map((p) => Object.assign(p, { own: p.own || me.includes(String(p.sub || '').split(' • ')[0].toLowerCase()) })))]));
    } else if (pg.chip === 'albums') host.replaceChildren(lib.albums.length ? view(sorted(lib.albums)) : h('div.mempty', h('h3', 'No saved albums'), h('p', 'Tap the bookmark on an album to save it here.')));
    else if (pg.chip === 'artists') host.replaceChildren(lib.artists.length ? view(sorted(lib.artists)) : h('div.mempty', h('h3', 'No artists yet'), h('p', 'Subscribe to an artist to see them here.')));
    else if (pg.chip === 'songs') { const p = lib.liked || { id: 'LM' }; host.replaceChildren(skeleton(6)); fill(host, () => api().muPrivate('LM'), (r) => {
        const songs = r.tracks.slice(), list = h('div.mlist', sorted(songs).map((t) => songRow(t, songs, { from: 'Liked music' })));
        let cursor = r.next; const more = cursor ? h('button.mpill.more', { onclick: async () => {   // 1,000+ liked songs come 90 at a time
          more.disabled = true; more.textContent = 'Loading…';
          try { const n = await api().muPrivate('LM', cursor); const have = new Set(songs.map((t) => t.id)); for (const t of n.tracks.filter((t) => !have.has(t.id))) { songs.push(t); list.append(songRow(t, songs, { from: 'Liked music' })); } cursor = n.next; if (!cursor) more.remove(); else { more.disabled = false; more.textContent = 'Show more'; } }
          catch (e) { more.disabled = false; more.textContent = 'Try again'; }
        } }, 'Show more') : null;
        return [h('div.mact.left', h('button.mpill', { onclick: () => shufflePlay(songs, 'Liked music') }, ic('shuffle'), 'Shuffle')), list, more ? h('div.mmorewrap', more) : null];
      }); }
  }
  function drawHistory() {
    const all = ls.get('mhistory', []);
    if (!all.length) return void host.replaceChildren(h('div.mempty', h('h3', 'Nothing played yet'), h('p', 'Songs you play on this phone are listed here.')));
    const day = (at) => { const d = new Date(at), now = new Date(); if (d.toDateString() === now.toDateString()) return 'Today'; now.setDate(now.getDate() - 1); return d.toDateString() === now.toDateString() ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }); };
    const groups = new Map(); for (const x of all) { const k = day(x.at); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
    host.replaceChildren(...[...groups].flatMap(([k, items]) => [h('div.msh', h('h2', k)), h('div.mlist', items.map((t) => songRow(t, items, { from: 'History' })))]),
      h('div.mact.left', h('button.mpill', { onclick: () => { ls.set('mhistory', []); draw(); } }, 'Clear history')));
  }
  function drawDownloads() {
    const items = [...DL.items.values()].map((m) => ({ kind: 'song', id: m.id, title: m.title || m.id, sub: m.sub || m.artist || '', artist: m.artist, artistId: m.artistId, album: m.album, duration: m.duration, thumb: m.cover ? 'https://appassets.androidplatform.net' + m.cover : m.thumb }));
    const act = Object.entries(DL.active);
    const mb = (DL.bytes || 0) / 1048576;
    host.replaceChildren(...[
      act.length ? h('div.mdlbar', ic('download'), h('span', `Downloading ${act.length} song${act.length === 1 ? '' : 's'}…`)) : null,
      items.length ? h('div.mact.left', h('button.mpill.pri', { onclick: () => playList(items, 0, 'Downloads') }, ic('play'), 'Play'), h('button.mpill', { onclick: () => shufflePlay(items, 'Downloads') }, ic('shuffle'), 'Shuffle'), h('span.mdlsize', mb >= 1 ? mb.toFixed(0) + ' MB' : '')) : null,
      items.length ? h('div.mlist', sorted(items).map((t) => songRow(t, items, { from: 'Downloads' }))) : h('div.mempty', h('h3', 'No downloads'), h('p', 'Tap ⋮ on a song, album or playlist and choose Download to listen without a connection.'))].filter(Boolean));
  }
  async function load() {
    if (!S.signedIn) { draw(); return; }
    err = null; draw();
    try { lib = await api().muLibrary(); saved.clear(); lib.playlists.concat(lib.albums).forEach((x) => saved.add(x.id)); following.clear(); lib.artists.forEach((x) => following.add(x.id)); }
    catch (e) { err = e; }
    draw();
  }
  pg.draw = draw; pg.reload = load; pg.setChip = (k) => { pg.chip = k; draw(); };
  load(); on('account', () => { if (M.on) { lib = null; load(); } });
  return pg;
}
function refreshLibrary() { const lib = M.roots.library; if (lib) lib.reload(); }

// ---------- album / playlist / artist ----------
function detailBar(pg, title, extra) {
  const bar = h('header.mtop.float', h('button.mib', { 'aria-label': 'Back', onclick: () => back() }, ic('back')), h('b.mbt', title || ''), h('div.grow'), extra || null);
  pg.scroller.insertBefore(bar, pg.body); pg.bar = bar;
  pg.scroller.addEventListener('scroll', () => bar.classList.toggle('solid', pg.scroller.scrollTop > 220), { passive: true });
  return pg;
}
function hero(pg, o) {   // the artwork-led header of album and playlist pages
  const bg = h('div.mhbg'), art = h('div.mhart', pic(o.thumb, '', true)), title = h('h1', o.title || ''), desc = h('p.mhdesc'), meta = h('p.mhmeta', o.sub || '');
  const acts = h('div.mhact'), right = h('div.mhright');
  pg.body.append(h('div.mhero', bg, art, title, desc, meta, h('div.mhrow', acts, h('div.grow'), right)));
  return { bg, art, title, desc, meta, acts, right };
}
function heroFill(x, a, tracks, it, o = {}) {
  x.title.textContent = a.title || it.title || ''; pg_title(x, a.title || it.title);
  if (a.thumb) { setPic(x.art.querySelector('img'), a.thumb); x.bg.style.backgroundImage = `url("${a.thumb}")`; }
  else if (it.thumb) x.bg.style.backgroundImage = `url("${it.thumb}")`;
  if (a.description) { x.desc.textContent = a.description; x.desc.onclick = () => x.desc.classList.toggle('all'); } else x.desc.remove();
  x.meta.replaceChildren(...(o.meta || [a.sub || it.sub || '']));
  const pl = a.playlistId || (it.kind === 'playlist' ? it.id : '');
  const own = !!o.own;
  const saveBtn = pl && !own && it.id !== 'LM' ? h('button.mround', { 'aria-label': 'Save to library', onclick: async () => { const yes = !saved.has(pl); if (await toggleSave({ ...it, playlistId: pl }, yes)) saveBtn.replaceChildren(ic(saved.has(pl) ? 'bookmarkOn' : 'bookmark')); } }, ic(saved.has(pl) ? 'bookmarkOn' : 'bookmark')) : null;
  const dlBtn = h('button.mround.mdlbtn', { 'aria-label': 'Download', onclick: () => (tracks.every((t) => DL.items.has(t.id)) ? toast('Already downloaded') : download(tracks)) });
  const paintDl = () => { const all = tracks.length && tracks.every((t) => DL.items.has(t.id)), some = tracks.some((t) => t.id in DL.active); dlBtn.replaceChildren(ic(all ? 'downloadDone' : 'download')); dlBtn.classList.toggle('busy', some); };
  dlBtn.paint = paintDl; paintDl();
  x.acts.replaceChildren(...[dlBtn, saveBtn, h('button.mround', { 'aria-label': 'Share', onclick: () => share(pl ? 'https://music.youtube.com/playlist?list=' + pl : 'https://music.youtube.com/browse/' + it.id) }, ic('share'))].filter(Boolean));
  x.right.replaceChildren(...[o.shuffle ? h('button.mib', { 'aria-label': 'Shuffle', onclick: () => shufflePlay(tracks, a.title) }, ic('shuffle')) : null,
    h('button.mbigplay', { 'aria-label': 'Play', onclick: () => tracks.length && playList(tracks, 0, a.title || it.title) }, ic('play'))].filter(Boolean));
}
function pg_title(x, t) { const pg = M.stack[M.stack.length - 1]; if (pg && pg.bar) pg.bar.querySelector('.mbt').textContent = t || ''; }
function shufflePlay(tracks, from) { const s = songOnly(tracks); if (!s.length) return; M.shuffle = true; playList(s, Math.floor(Math.random() * s.length), from); }
function openAlbum(seed) {
  const pg = newPage({ cls: 'detail' });
  let tracks = [], data = null;
  detailBar(pg, '', [h('button.mib', { 'aria-label': 'Start radio', onclick: () => tracks[0] && startRadio(tracks[0]) }, ic('radio')), h('button.mib', { 'aria-label': 'More', onclick: () => collectionMenu({ ...seed, playlistId: data && data.playlistId }, tracks) }, ic('more'))]);
  const x = hero(pg, { title: seed.title, thumb: seed.thumb, sub: seed.sub }); const host = h('div.mhost'); pg.body.append(host); push(pg);
  fill(host, () => api().muAlbum(seed.id), (a) => {
    data = a; tracks = a.tracks;
    const art = a.artistId ? h('a.mlink', { onclick: () => openArtist({ id: a.artistId, title: a.artist }) }, a.artist) : a.artist;
    heroFill(x, a, tracks, { ...seed, kind: 'album' }, { meta: [art, a.artist ? ' • ' : '', a.sub || 'Album'] });
    return [h('div.mlist', a.tracks.map((t, i) => songRow(t, a.tracks, { index: i + 1, from: a.title }))), a.second ? h('p.mdesc.small', a.second) : null];
  });
}
function openPlaylist(seed) {
  if (seed.id === '__dl') { switchTab('library'); M.roots.library.setChip('downloads'); return; }
  const pg = newPage({ cls: 'detail' });
  let songs = [];
  const own = !!seed.own;
  detailBar(pg, '', [h('button.mib', { 'aria-label': 'Start radio', onclick: () => songs[0] && startRadio(songs[0]) }, ic('radio')), h('button.mib', { 'aria-label': 'More', onclick: () => collectionMenu({ ...seed, own }, songs) }, ic('more'))]);
  const x = hero(pg, { title: seed.title, thumb: seed.thumb, sub: seed.sub }); const host = h('div.mhost'); pg.body.append(host); push(pg);
  const load = () => fill(host, async () => {
    if (seed.auth) return api().muPrivate(seed.id);
    if (seed.id === 'LL' || seed.id === 'WL') {
      const r = await api().playlist(seed.id);
      return { title: r.title || seed.title, sub: r.total ? r.total + ' songs' : '', thumb: (r.videos[0] && r.videos[0].thumb) || '', tracks: r.videos.map((v) => ({ kind: 'song', id: v.id, title: v.title, sub: v.channel, thumb: v.thumb, artist: v.channel, artistId: v.channelId || '', artists: [], album: null, duration: v.duration || '' })) };
    }
    return api().muPlaylist(seed.id);
  }, (a) => {
    songs = a.tracks.filter((t) => t.kind === 'song');
    heroFill(x, { ...a, title: a.title || seed.title, thumb: seed.id === 'LM' ? '' : a.thumb || seed.thumb }, songs, { ...seed, kind: 'playlist' }, { shuffle: true, own, meta: [seed.auth && seed.sub ? seed.sub : (a.sub || '')] });
    if (seed.id === 'LM') { x.art.replaceChildren(h('div.mhliked', ic('likeOn'))); }
    const ctx = own ? { ownPlaylist: seed.id, onRemoved: load } : {};
    const list = h('div.mlist', songs.map((t) => songRow(t, songs, { from: a.title || seed.title, ctx })));
    const out = [list];
    if (seed.auth && a.next) {
      let cursor = a.next;
      const more = h('button.mpill.more', { onclick: async () => {
        more.disabled = true; more.textContent = 'Loading…';
        try {
          const r = await api().muPrivate(seed.id, cursor); const have = new Set(songs.map((t) => t.id));
          for (const t of r.tracks.filter((t) => !have.has(t.id))) { songs.push(t); list.append(songRow(t, songs, { from: a.title || seed.title, ctx })); }
          cursor = r.next; if (!cursor) more.remove(); else { more.disabled = false; more.textContent = 'Show more'; }
        } catch (e) { more.disabled = false; more.textContent = 'Try again'; }
      } }, 'Show more');
      out.push(h('div.mmorewrap', more));
    }
    return out;
  });
  load();
}
function openArtist(seed) {
  const pg = newPage({ cls: 'detail.artist' });
  let top = [];
  detailBar(pg, '', [h('button.mib', { 'aria-label': 'More', onclick: () => menu([{ icon: 'share', label: 'Share', onclick: () => share('https://music.youtube.com/channel/' + seed.id) }], { title: seed.title }) }, ic('more'))]);
  const bg = h('div.marbg', pic(seed.thumb, '', true)), name = h('h1', seed.title || ''), sub = h('p'), row = h('div.mhrow');
  pg.body.append(h('div.marhero', bg, h('div.marshade'), h('div.martx', name, sub)), row);
  const host = h('div.mhost'); pg.body.append(host); push(pg);
  fill(host, () => api().muArtist(seed.id), (a) => {
    name.textContent = a.name || seed.title || ''; pg_title(null, a.name); sub.textContent = a.sub || '';
    if (a.thumb) setPic(bg.querySelector('img'), a.thumb);
    const first = a.sections.find((s) => s.items.length && s.items.every((i) => i.kind === 'song'));
    top = first ? first.items : [];
    const chId = a.channelId || seed.id;
    let isOn = following.has(seed.id) || following.has(chId) || (S.subIds && S.subIds.has && (S.subIds.has(chId) || S.subIds.has(seed.id)));
    const subBtn = h('button.msub' + (isOn ? '.on' : ''), { onclick: async () => { if (await followArtist(chId, !isOn)) { isOn = !isOn; subBtn.classList.toggle('on', isOn); subBtn.firstChild.textContent = isOn ? 'Subscribed' : 'Subscribe'; } } }, h('span', isOn ? 'Subscribed' : 'Subscribe'), a.subs ? h('small', a.subs) : null);
    row.replaceChildren(...[subBtn, h('div.grow'), top.length ? h('button.mib', { 'aria-label': 'Start radio', onclick: () => startRadio(top[0]) }, ic('radio')) : null, top.length ? h('button.mbigplay', { 'aria-label': 'Play', onclick: () => shufflePlay(top, a.name) }, ic('play')) : null].filter(Boolean));
    return [...a.sections.map((s) => shelf(s, s === first ? { list: true, playAll: true } : {})), a.description ? h('section.msec', h('div.msh', h('h2', 'About')), h('p.mdesc', a.description)) : null];
  });
}

// ---------- the queue and playing ----------
const songOnly = (l) => l.filter((x) => x && x.kind === 'song' && /^[\w-]{11}$/.test(x.id));
export function playList(items, index, from) {
  const songs = songOnly(items), start = items[index];
  M.queue = songs.slice(); M.idx = Math.max(0, songs.indexOf(start)); M.from = from || M.from || ''; tuners = { id: '', list: [], on: '' };
  if (M.shuffle && songs.length > 1) { const cur = songs[M.idx]; const rest = songs.filter((x) => x !== cur).sort(() => Math.random() - 0.5); M.queue = [cur, ...rest]; M.idx = 0; }
  startTrack(true);
}
function addToQueue(it, next) {
  if (!songOnly([it]).length) return;
  M.queue = M.queue.filter((x, i) => x.id !== it.id || i === M.idx);
  if (!M.queue.length) { M.queue = [it]; M.idx = 0; startTrack(true); return; }
  if (next) M.queue.splice(M.idx + 1, 0, it); else M.queue.push(it);
  refreshQueue();
}
async function startTrack(fresh) {
  const t = M.queue[M.idx]; if (!t) return;
  M.now = t; M.loaded = ''; M.pending = t.id; if (M.resume && M.resume.id !== t.id) M.resume = null;
  const at = M.resume ? M.resume.at : 0;
  paintNow(); markRows(); refreshQueue();
  const past = ls.get('mhistory', []); if (past[0]?.id !== t.id) { past.unshift({ kind: 'song', id: t.id, title: t.title, sub: t.sub, thumb: t.thumb, artist: t.artist, artistId: t.artistId, album: t.album, duration: t.duration, at: Date.now() }); ls.set('mhistory', past.slice(0, 200)); }
  const recent = ls.get('mrecent', []).filter((x) => x.id !== t.id); recent.unshift({ kind: 'song', id: t.id, title: t.title, sub: t.sub, thumb: t.thumb, artist: t.artist, artistId: t.artistId, album: t.album, artists: t.artists || [], duration: t.duration }); ls.set('mrecent', recent.slice(0, 30));
  E.open(t.id); E.state.quality = 'audio'; E.state.qualityFor = t.id;
  try { E.video.loop = false; } catch {}
  const off = offlineUrl(t.id);
  if (off) { try { E.reset && E.reset(); } catch {} E.state.id = t.id; E.video.src = off; if (at) E.video.currentTime = at; E.video.play().catch(() => {}); }   // saved on the phone: no lookup, no connection needed
  else E.load(t.id, { quality: 'audio', start: at });
  keepQueue(); media(t); if (lyr) loadLyrics();
  if (M.queue.length - M.idx <= 2 && navigator.onLine !== false) extendRadio(t);
}
const autoplay = () => ls.get('mautoplay', true);
async function extendRadio(t) {   // when the queue is nearly done, YouTube Music's own "up next" for the last song continues it
  if (!autoplay() || M.radio || M.repeat === 'all') return; M.radio = true;
  const queue = M.queue;
  try {
    const r = await api().muUpNext(t.id);
    const have = new Set(M.queue.map((x) => x.id));
    const more = songOnly(r.items).filter((x) => !have.has(x.id));
    // if the queue was replaced meanwhile, these belong to the old one
    if (M.queue === queue && more.length) { M.queue.push(...more); refreshQueue(); }
  } catch {} finally { M.radio = false; }
}
function next(auto) {
  if (!M.queue.length) return;
  if (auto && M.sleepAt === -1) { M.sleepAt = 0; E.video.pause(); toast('Sleep timer: stopped at the end of the song'); return; }
  if (auto && M.repeat === 'one') { E.video.currentTime = 0; E.video.play().catch(() => {}); return; }
  if (M.idx < M.queue.length - 1) { M.idx++; startTrack(); }
  else if (M.repeat === 'all') { M.idx = 0; startTrack(); }
  else if (!auto) toast('Nothing left to play');
  else paintNow();
}
function prev() {
  if ((M.loaded === M.now?.id && E.video.currentTime > 4) || M.idx === 0) { E.video.currentTime = 0; return; }
  M.idx--; startTrack();
}
// a queue brought back from last time is not loaded until play is pressed
function play() { if (!M.now) return; if (M.pending !== M.now.id) return void startTrack(); E.video.play().catch(() => {}); }
function toggle() { if (!M.now) return; if (M.pending !== M.now.id || E.video.paused) play(); else E.video.pause(); }
// ---------- kept between visits ----------
let keptAt = 0;
function keepQueue() {
  if (!M.on || !M.now || M.idx < 0) return;
  const from = Math.max(0, M.idx - 10);
  const at = M.resume && M.resume.id === M.now.id ? M.resume.at : M.loaded === M.now.id ? Math.floor(E.video.currentTime || 0) : 0;
  ls.set('mqueue', { q: M.queue.slice(from, from + 100), idx: M.idx - from, at, shuffle: M.shuffle, repeat: M.repeat, from: M.from });
  keptAt = Date.now();
}
function bringBack() {
  const s = ls.get('mqueue', null);
  if (M.now || !s?.q?.[s.idx]) return;
  M.queue = s.q; M.idx = s.idx; M.now = s.q[s.idx]; M.shuffle = !!s.shuffle; M.repeat = s.repeat || 'off'; M.from = s.from || ''; M.loaded = ''; M.pending = '';
  M.resume = { id: M.now.id, at: s.at || 0 };
}
function media(t) {
  notify();
  try {
    if (!navigator.mediaSession) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || t.sub || '', album: (t.album && t.album.name) || '', artwork: t.thumb ? [{ src: t.thumb, sizes: '512x512' }] : [] });
    for (const [a, f] of [['play', play], ['pause', () => E.video.pause()], ['nexttrack', () => next(false)], ['previoustrack', prev]]) navigator.mediaSession.setActionHandler(a, f);
  } catch {}
}
let notifT = 0;
function notify() {   // the notification and lock screen: tell the phone what is playing
  clearTimeout(notifT);
  notifT = setTimeout(() => {
    try {
      if (!window.AndroidBridge || !AndroidBridge.musicNotif || !M.on || !M.now) return;
      const t = M.now, v = E.video;
      AndroidBridge.musicNotif(t.title || '', t.artist || t.sub || '', t.thumb || '', !v.paused, v.currentTime || 0, isFinite(v.duration) ? v.duration : 0);
      if (car) car.queue();
    } catch {}
  }, 150);
}
window.__mediaCmd = (c) => {
  if (!M.on || !M.now) { if (c === 'play' && car) car.resume(); return; }
  if (c === 'play') play();
  else if (c === 'pause') E.video.pause();
  else if (c === 'next') next(false);
  else if (c === 'prev') prev();
  else if (c.startsWith('seek:')) E.video.currentTime = parseFloat(c.slice(5)) || 0;
};
for (const ev of ['play', 'pause', 'loadedmetadata', 'seeked']) E.video.addEventListener(ev, notify);
function markRows() { if (!root) return; for (const r of root.querySelectorAll('.mrow[data-id]')) r.classList.toggle('cur', !!M.now && r.dataset.id === M.now.id); }

// sleep timer
let sleepT = 0;
function sleepMenu() {
  const set = (min) => { clearTimeout(sleepT); M.sleepAt = 0; if (min === 0) { toast('Sleep timer off'); return; } if (min === -1) { M.sleepAt = -1; toast('Stops at the end of this song'); return; } M.sleepAt = Date.now() + min * 60000; sleepT = setTimeout(() => { E.video.pause(); M.sleepAt = 0; toast('Sleep timer: music stopped'); }, min * 60000); toast(`Stops in ${min} minutes`); };
  menu([[5, '5 minutes'], [10, '10 minutes'], [15, '15 minutes'], [30, '30 minutes'], [45, '45 minutes'], [60, '1 hour'], [-1, 'End of song'], [0, 'Turn off timer']].map(([m, label]) => ({ icon: m === 0 ? 'close' : 'timer', label, onclick: () => set(m) })), { title: 'Sleep timer' });
}

function speedMenu() {
  menu([0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => ({ icon: M.speed === v ? 'check' : 'speed', label: v === 1 ? 'Normal' : v + '×', onclick: () => { M.speed = v; E.video.defaultPlaybackRate = E.video.playbackRate = v; } })), { title: 'Playback speed' });
}

// ---------- mini player and now playing ----------
function buildMini() {
  miniEl = h('div#mmini', { hidden: true },
    h('div.mbar', h('i')),
    h('div.mcur', { onclick: () => openNow() }, h('div.mth', pic('')), h('div.mtx', h('b'), h('span'))),
    h('button.mib', { 'aria-label': 'Cast', onclick: () => toast('No Cast devices found') }, ic('cast')),
    h('button.mib', { 'aria-label': 'Play or pause', onclick: toggle }, ic('play')));
  // swipe the mini player sideways for the next or previous song, up to open the player
  let x0 = null, y0 = null;
  miniEl.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  miniEl.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null; if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy)) (dx < 0 ? next(false) : prev()); else if (dy < -50) openNow(); }, { passive: true });
  return miniEl;
}
let NP = null;
function buildNow() {
  const art = h('div.nart', pic('', '', true)), title = h('h2'), artist = h('p'), seek = h('input.nseek', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Seek' });
  const tcur = h('span', '0:00'), tdur = h('span', '0:00');
  const bShuf = h('button.mib', { 'aria-label': 'Shuffle', onclick: () => { M.shuffle = !M.shuffle; if (M.shuffle && M.queue.length > 2) { const rest = M.queue.slice(M.idx + 1).sort(() => Math.random() - 0.5); M.queue = [...M.queue.slice(0, M.idx + 1), ...rest]; refreshQueue(); } paintNow(); } }, ic('shuffle'));
  const bPrev = h('button.mib.big', { 'aria-label': 'Previous', onclick: prev }, ic('prev'));
  const bPlay = h('button.nplay', { 'aria-label': 'Play or pause', onclick: toggle }, ic('play'));
  const bNext = h('button.mib.big', { 'aria-label': 'Next', onclick: () => next(false) }, ic('next'));
  const bRep = h('button.mib', { 'aria-label': 'Repeat', onclick: () => { M.repeat = M.repeat === 'off' ? 'all' : M.repeat === 'all' ? 'one' : 'off'; paintNow(); toast(M.repeat === 'off' ? 'Repeat off' : M.repeat === 'all' ? 'Repeat all' : 'Repeat one'); } }, ic('repeat'));
  const bLike = h('button.nchip.like', { 'aria-label': 'Like', onclick: () => M.now && like(M.now, !M.liked.has(M.now.id)) }, ic('like'));
  const bDis = h('button.nchip.dis', { 'aria-label': 'Dislike', onclick: async () => { if (!M.now || needSignIn('Sign in to rate songs.')) return; try { await api().rate(M.now.id, 'dislike'); toast('Disliked. Skipping.'); next(false); } catch (e) { toast('Could not do that: ' + e.message); } } }, ic('dislike'));
  const bSave = h('button.nchip', { onclick: () => M.now && saveToPlaylist([M.now]) }, ic('playlistAdd'), h('span', 'Save'));
  const bLyr = h('button.nchip', { onclick: () => lyricsSheet() }, ic('lyrics'), h('span', 'Lyrics'));
  const bDl = h('button.nchip', { onclick: () => { if (!M.now) return; DL.items.has(M.now.id) ? removeDownload(M.now) : download([M.now]); } }, ic('download'), h('span', 'Download'));
  const bShare = h('button.nchip', { onclick: () => M.now && share('https://music.youtube.com/watch?v=' + M.now.id) }, ic('share'), h('span', 'Share'));
  const upLabel = h('b'), upNextBar = h('button.nup', { onclick: () => queueSheet() }, h('i.ngrab'), h('span', 'Up next'), upLabel);
  nowEl = h('div#mnow', h('div.nbg'), h('div.nshade'),
    h('header.ntop', h('button.mib', { 'aria-label': 'Minimize', onclick: () => closeNow() }, ic('down')), h('div.grow'),
      h('button.mib', { 'aria-label': 'Cast', onclick: () => toast('No Cast devices found') }, ic('cast')),
      h('button.mib', { 'aria-label': 'More', onclick: () => M.now && nowMenu() }, ic('more'))),
    art, h('div.ninfo', h('div.ntx', title, artist)),
    h('div.nctl', bShuf, bPrev, bPlay, bNext, bRep),
    h('div.nseekw', seek, h('div.ntimes', tcur, tdur)),
    h('div.nchips', h('div.nseg', bLike, h('i.nsep'), bDis), bSave, bLyr, bDl, bShare),
    upNextBar);
  let drag = false;
  seek.addEventListener('input', () => { drag = true; tcur.textContent = fmtDur((+seek.value / 1000) * (E.video.duration || 0)); seek.style.setProperty('--p', seek.value / 10 + '%'); });
  seek.addEventListener('change', () => { if (E.video.duration) E.video.currentTime = (+seek.value / 1000) * E.video.duration; drag = false; });
  // swipe the artwork sideways for the next or previous song, and down to close
  let x0 = null, y0 = null;
  art.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  art.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null; if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy)) (dx < 0 ? next(false) : prev()); else if (dy > 90) closeNow(); }, { passive: true });
  NP = { art, title, artist, seek, tcur, tdur, bShuf, bPlay, bRep, bLike, bDl, upLabel, get drag() { return drag; } };
  return nowEl;
}
function nowMenu() {
  const t = M.now;
  menu([
    { icon: 'radio', label: 'Start radio', onclick: () => startRadio(t) },
    { icon: 'timer', label: 'Sleep timer', sub: M.sleepAt > 0 ? 'Stops in ' + Math.max(1, Math.round((M.sleepAt - Date.now()) / 60000)) + ' min' : M.sleepAt === -1 ? 'At the end of the song' : '', onclick: sleepMenu },
    { icon: 'speed', label: 'Playback speed', sub: M.speed === 1 ? 'Normal' : M.speed + '×', onclick: speedMenu },
    { icon: 'videos', label: 'Watch the video', onclick: () => { const id = t.id; leave(); setTimeout(() => app.openVideo && app.openVideo({ id, title: t.title, channel: t.artist }), 200); } },
    { icon: 'playlist', label: 'Related', onclick: () => relatedSheet() },
    t.album && t.album.id ? { icon: 'playlist', label: 'Go to album', onclick: () => { closeNow(); openAlbum({ id: t.album.id, title: t.album.name, thumb: t.thumb }); } } : null,
    t.artistId ? { icon: 'people', label: 'Go to artist', onclick: () => { closeNow(); openArtist({ id: t.artistId, title: t.artist }); } } : null,
  ], { title: t.title });
}
function openNow() { if (!M.now) return; nowEl.classList.add('open'); paintNow(); barColors('#121212'); }
function closeNow() { nowEl.classList.remove('open'); barColors(BG); }
function paintNow() {
  const t = M.now; if (!NP) return;
  const playingNow = !E.video.paused;
  miniEl.hidden = !t; root.classList.toggle('has-mini', !!t);
  if (t) {
    setPic(miniEl.querySelector('.mth img'), cover(t), false);
    miniEl.querySelector('.mtx b').textContent = t.title; miniEl.querySelector('.mtx span').textContent = t.artist || t.sub || '';
    setPic(NP.art.querySelector('img'), cover(t));
    nowEl.querySelector('.nbg').style.backgroundImage = t.thumb ? `url("${cover(t)}")` : '';
    NP.title.textContent = t.title; NP.artist.textContent = t.artist || t.sub || '';
    NP.artist.onclick = t.artistId ? () => { closeNow(); openArtist({ id: t.artistId, title: t.artist }); } : null;
    const liked = M.liked.has(t.id); NP.bLike.classList.toggle('on', liked); NP.bLike.replaceChildren(ic(liked ? 'likeOn' : 'like'));
    const have = DL.items.has(t.id), getting = t.id in DL.active;
    NP.bDl.replaceChildren(ic(have ? 'downloadDone' : 'download'), h('span', have ? 'Downloaded' : getting ? (DL.active[t.id] || 0) + '%' : 'Download'));
    const nx = M.queue[M.idx + 1]; NP.upLabel.textContent = M.from ? 'Playing from ' + M.from : nx ? nx.title : '';
  }
  miniEl.querySelector('button:last-of-type').replaceChildren(ic(playingNow ? 'pause' : 'play'));
  NP.bPlay.replaceChildren(ic(playingNow ? 'pause' : 'play'));
  NP.bShuf.classList.toggle('on', M.shuffle);
  NP.bRep.classList.toggle('on', M.repeat !== 'off'); NP.bRep.classList.toggle('one', M.repeat === 'one');
}
function tick() {
  if (!M.on || !NP) return;
  const v = E.video, d = v.duration || 0, t = v.currentTime || 0, p = d ? (t / d) * 100 : 0;
  miniEl.querySelector('.mbar i').style.width = p + '%';
  if (!NP.drag) { NP.seek.value = d ? Math.round((t / d) * 1000) : 0; NP.seek.style.setProperty('--p', p + '%'); NP.tcur.textContent = fmtDur(t); }
  NP.tdur.textContent = fmtDur(d);
}
// The queue, as in the app: "Playing from", a Save button (makes a playlist of the queue), and the songs with handles to drag them into another order.
let queueRef = null;
function refreshQueue() { if (queueRef) queueRef(); if (M.on && car) car.queue(); }
async function paintTuners(host) {   // Popular, Discover, Deep cuts…: they belong to the song the queue started from
  const x = M.now; if (!x) return;
  if (!tuners.id) tuners = { id: x.id, list: [], on: '', load: api().muTuners(x.id).catch(() => []) };
  const mine = tuners; mine.list = await mine.load;
  if (mine !== tuners || !host.isConnected || !mine.list.length) return;
  host.replaceChildren(...[{ title: 'All' }, ...mine.list].map((c) => h('button.mchip' + ((c.playlistId ? c.title === mine.on : !mine.on) ? '.on' : ''), { onclick: () => tune(c) }, c.title)));
}
async function tune(c) {
  const seed = tuners.id, now = M.now; if (!seed || !now) return;
  try {
    const r = c.playlistId ? await api().muTune(seed, c.playlistId, c.params) : await api().muUpNext(seed);
    if (M.now !== now) return;
    const more = songOnly(r.items).filter((x) => x.id !== now.id); if (!more.length) return toast('Nothing there.');
    M.queue = [now, ...more]; M.idx = 0; tuners.on = c.playlistId ? c.title : ''; keepQueue(); refreshQueue();
  } catch (e) { toast('Could not change the queue: ' + e.message); }
}
let car = null;   // Android Auto's side of the player
function queueSheet() {
  if (!M.now) return;
  const list = h('div.mlist.mq'), head = h('div.mqhead'), auto = h('div.mqauto'), chips = h('div.mchips');
  const body = h('div.mnsheet', head, auto, chips, list);
  const render = () => {
    const knob = h('span.sw' + (autoplay() ? '.on' : ''), h('i'));
    auto.replaceChildren(h('button.mqsw', { role: 'switch', 'aria-checked': String(autoplay()), onclick: () => { ls.set('mautoplay', !autoplay()); render(); if (autoplay() && M.now) extendRadio(M.now); } },
      h('span.grow', h('b', 'Autoplay'), h('small', 'Keeps adding similar songs')), knob));
    paintTuners(chips);
    head.replaceChildren(h('div.grow', h('small', 'Playing from'), h('b', M.from || 'Your queue')), h('button.mpill', { onclick: () => saveToPlaylist(M.queue) }, ic('playlistAdd'), 'Save'));
    list.replaceChildren(...M.queue.map((q, i) => {
      const handle = h('button.mib.sm.mdrag', { 'aria-label': 'Drag to move' }, ic('drag'));
      const r = h('div.mrow' + (i === M.idx ? '.cur' : ''), { dataset: { i } }, h('div.mth', pic(cover(q)), i === M.idx ? h('span.mplay', ic(E.video.paused ? 'play' : 'pause')) : null), h('div.mtx', h('b', q.title), h('span', [q.artist || q.sub, q.duration].filter(Boolean).join(' • '))), handle);
      r.onclick = () => { if (i !== M.idx) { M.idx = i; startTrack(); } };
      r.oncontextmenu = (e) => { e.preventDefault(); songMenu(q, { queueIdx: i }); };
      let lp = 0; r.addEventListener('touchstart', () => { lp = setTimeout(() => songMenu(q, { queueIdx: i }), 550); }, { passive: true }); r.addEventListener('touchend', () => clearTimeout(lp)); r.addEventListener('touchmove', () => clearTimeout(lp), { passive: true });
      dragToMove(handle, r, i);
      return r;
    }));
  };
  function dragToMove(handle, row, from) {
    handle.addEventListener('touchstart', (e) => {
      e.stopPropagation(); const y0 = e.touches[0].clientY, hgt = row.offsetHeight; let to = from;
      row.classList.add('dragging');
      const move = (ev) => { ev.preventDefault(); const dy = ev.touches[0].clientY - y0; row.style.transform = `translateY(${dy}px)`; to = Math.max(0, Math.min(M.queue.length - 1, from + Math.round(dy / hgt))); };
      const end = () => {
        handle.removeEventListener('touchmove', move); handle.removeEventListener('touchend', end); row.classList.remove('dragging'); row.style.transform = '';
        if (to !== from) { const cur = M.queue[M.idx]; const [x] = M.queue.splice(from, 1); M.queue.splice(to, 0, x); M.idx = M.queue.indexOf(cur); }
        render();
      };
      handle.addEventListener('touchmove', move, { passive: false }); handle.addEventListener('touchend', end);
    }, { passive: true });
    handle.onclick = (e) => e.stopPropagation();
  }
  const sh = sheet({ title: 'Up next', body, full: true, onClose: () => { queueRef = null; } });
  queueRef = render; render();
  const c = list.querySelector('.cur'); if (c) setTimeout(() => c.scrollIntoView({ block: 'center' }), 40);
  return sh;
}
function lyricsSheet() {
  if (!M.now) return;
  const body = h('div.mnsheet.mlyrics'), view = { body, id: '', lines: [], els: [], at: -1, touched: 0 };
  body.addEventListener('touchmove', () => { view.touched = Date.now(); }, { passive: true });   // reading ahead: stop following for a moment
  lyr = view;
  sheet({ title: 'Lyrics', body, full: true, onClose: () => { if (lyr === view) lyr = null; } });
  loadLyrics();
}
async function loadLyrics() {   // also when the song changes with the sheet open
  const view = lyr, t = M.now; if (!view || !t || view.id === t.id) return;
  view.id = t.id; view.lines = []; view.els = []; view.at = -1;
  view.body.replaceChildren(h('div.mempty', h('p', 'Loading lyrics…')));
  try {
    const l = await api().muLyrics(t.id); if (lyr !== view || view.id !== t.id) return;
    const share1 = h('button.mpill.mlshare', { onclick: () => share('https://music.youtube.com/watch?v=' + t.id) }, ic('share'), 'Share');
    if (l.lines) {   // words that light up as they are sung; choosing a line jumps to it
      view.lines = l.lines;
      view.els = l.lines.map((x) => h('button.mline', { onclick: () => { view.touched = 0; if (M.pending !== t.id) M.resume = { id: t.id, at: x.t }; else E.video.currentTime = x.t; play(); } }, x.text || '♪'));
      view.body.replaceChildren(...view.els, ...[l.source ? h('small', l.source) : null, share1].filter(Boolean)); follow();
    } else view.body.replaceChildren(l.text ? h('div', h('pre', l.text), l.source ? h('small', l.source) : null, share1) : h('div.mempty', h('p', 'No lyrics for this song.')));
  } catch (e) { if (lyr === view) view.body.replaceChildren(failure(e, () => { view.id = ''; loadLyrics(); })); }
}
function follow() {
  const v = lyr; if (!v || !v.els.length || v.id !== M.now?.id || M.loaded !== v.id) return;
  const now = (E.video.currentTime || 0) + 0.25; let i = -1; while (i + 1 < v.lines.length && v.lines[i + 1].t <= now) i++;
  if (i === v.at) return;
  v.at = i; v.els.forEach((el, k) => { el.classList.toggle('on', k === i); el.classList.toggle('past', k < i); });
  if (i >= 0 && Date.now() - v.touched > 4000) v.els[i].scrollIntoView({ block: 'center', behavior: 'smooth' });
}
async function relatedSheet() {
  const t = M.now; if (!t) return;
  const body = h('div.mnsheet', h('div.mempty', h('p', 'Loading…')));
  sheet({ title: 'Related', body, full: true });
  try { const r = await api().muUpNext(t.id); const items = songOnly(r.items).filter((x) => x.id !== t.id); body.replaceChildren(items.length ? h('div.mlist', items.map((it) => songRow(it, items, { dur: true, from: 'Related' }))) : h('div.mempty', h('h3', 'Nothing related found'))); }
  catch (e) { body.replaceChildren(failure(e, relatedSheet)); }
}

// ---------- turning music mode on and off ----------
export function enter() {
  if (M.on) return;
  try { app.closeWatch && app.closeWatch(); } catch {}
  try { E.video.pause(); } catch {}
  M.on = true; document.body.classList.add('music-on'); root.hidden = false;
  barColors(BG); loadDownloads(); loadLibraryIds();
  if (!M.roots[M.tab]) switchTab(M.tab); else show(M.stack.length ? M.stack[M.stack.length - 1] : M.roots[M.tab]);
  bringBack(); paintNow(); if (M.resume && NP) NP.tcur.textContent = fmtDur(M.resume.at);
  setSetting('musicMode', true);
}
export function leave() {
  if (!M.on) return;
  keepQueue();
  try { E.video.pause(); E.reset(); E.state.id = null; } catch {}
  M.loaded = M.pending = ''; M.resume = null; M.now = null; M.queue = []; M.idx = -1; closeNow(); paintNow();
  try { window.AndroidBridge && AndroidBridge.musicNotifOff && AndroidBridge.musicNotifOff(); } catch {}
  M.on = false; document.body.classList.remove('music-on'); root.hidden = true;
  barColors(null);
  setSetting('musicMode', false);
}
export const toggleMode = () => (M.on ? leave() : enter());

export function init() {
  pagesEl = h('main#mpages');
  navEl = h('nav#mnav', NAV.map(([k, label, icn]) => h('button' + (k === 'home' ? '.on' : ''), { dataset: { tab: k }, onclick: () => switchTab(k) }, h('span.nvi', ic(k === 'home' ? 'home' : icn)), h('span.nl', label))));
  root = h('div#music', { hidden: true }, pagesEl, buildMini(), navEl, buildNow());
  document.body.appendChild(root);
  const v = E.video;
  for (const ev of ['play', 'pause', 'playing', 'waiting', 'emptied']) v.addEventListener(ev, () => { if (M.on) { paintNow(); if (queueRef) queueRef(); } });
  v.addEventListener('timeupdate', tick); v.addEventListener('durationchange', tick);
  // while the next song is being looked up the element still holds the old one: its position and its end are not the new song's
  v.addEventListener('loadedmetadata', () => { if (M.on && M.now && E.state.id === M.now.id) { M.loaded = M.now.id; M.resume = null; M.fails = 0; v.defaultPlaybackRate = v.playbackRate = M.speed; } });
  v.addEventListener('playing', () => { if (M.on && v.playbackRate !== M.speed) v.playbackRate = M.speed; });
  v.addEventListener('timeupdate', () => { if (!M.on) return; follow(); if (Date.now() - keptAt > 5000) keepQueue(); });
  v.addEventListener('pause', keepQueue);
  document.addEventListener('visibilitychange', keepQueue); window.addEventListener('pagehide', keepQueue);
  v.addEventListener('ended', () => { if (M.on && M.loaded === M.now?.id) next(true); });
  on('player:error', () => {
    if (!M.on) return;
    try { v.pause(); } catch {}
    M.pending = M.loaded = '';
    // a few in a row mean the problem is not this song: stop going through the queue
    if (++M.fails >= 3) return toast('Several songs in a row could not be played.');
    toast('Could not play this song'); const at = M.idx, q = M.queue; setTimeout(() => { if (M.queue === q && M.idx === at) next(true); }, 1200);
  });
  try { api().onDl && api().onDl(onDownloadState); } catch {}
  if (S.settings.musicMode) enter();
  car = initCar({
    enter, playList,
    now: () => M.now, queue: () => M.queue, index: () => M.idx,
    jump: (n) => { if (M.on && M.queue[n]) { M.idx = n; startTrack(); } },
    downloads: () => { loadDownloads(); return [...DL.items.values()].map((x) => ({ ...x, kind: 'song' })); },
    play,
  });
}
