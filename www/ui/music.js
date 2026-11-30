// Music mode: one tap turns the whole app into a YouTube Music style app (Home, Explore, Library, search, albums, artists, playlists, now playing,
// queue and lyrics). The sound comes from the same player as the videos, audio only. One tap again brings the normal app back.
import { h, ic, fmtDur, parseDur, ls, debounce, clamp } from './dom.js';
import { S, setSetting, barColors, on } from './state.js';
import { sheet, menu, toast, closeTop } from './overlay.js';
import * as E from './engine.js';
import { app } from './app.js';

const api = () => window.api;
const M = { on: false, tab: 'home', stack: [], roots: {}, queue: [], idx: -1, shuffle: false, repeat: 'off', radio: false, lyricsFor: '', now: null };
let root, pagesEl, miniEl, navEl, nowEl, layerEl;
const BG = '#030303';

export const active = () => M.on;
export const playing = () => M.on && !E.video.paused;

// ---------- small pieces ----------
const logoSvg = '<svg viewBox="0 0 24 24" width="30" height="30"><circle cx="12" cy="12" r="12" fill="#f03"/><circle cx="12" cy="12" r="7.2" fill="none" stroke="#fff" stroke-width="1.4"/><path d="M10 8.6v6.8l5.6-3.4z" fill="#fff"/></svg>';
const logo = () => h('div.mlogo', h('span', { html: logoSvg }), h('b', 'Music'));
function pic(url, cls = '') {
  const im = h('img' + (cls ? '.' + cls : ''), { alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
  if (url) { im.src = url; im.onerror = () => { im.removeAttribute('src'); im.classList.add('noimg'); }; } else im.classList.add('noimg');
  return im;
}
const byline = (it) => it.sub || [it.artist, it.album && it.album.name].filter(Boolean).join(' • ');
function skeleton(n = 6) { return h('div.mskel', Array.from({ length: n }, () => h('div.mrow.sk', h('div.mth'), h('div.mtx', h('i'), h('i.s'))))); }
function failure(e, retry) {
  const off = navigator.onLine === false;
  return h('div.mempty', h('h3', off ? 'You are offline' : 'Something went wrong'), h('p', off ? 'Check your connection and try again.' : String((e && e.message) || e).slice(0, 140)), h('button.mpill', { onclick: retry }, 'Try again'));
}
// Fills `host` with what `fn` returns, with a placeholder while loading and a retry button when it fails.
async function fill(host, fn, render) {
  host.replaceChildren(skeleton());
  try { const r = await fn(); host.replaceChildren(...[].concat(render(r)).filter(Boolean)); }
  catch (e) { host.replaceChildren(failure(e, () => fill(host, fn, render))); }
}

// ---------- pages and navigation ----------
function newPage(o = {}) {
  const body = h('div.mbody'), scroller = h('div.mscroll', o.top || null, body);
  const el = h('section.mpage' + (o.cls ? '.' + o.cls : ''), scroller);
  if (o.top) scroller.classList.add('has-top');
  return { el, body, scroller };
}
function show(pg) {
  for (const x of pagesEl.children) x.hidden = x !== pg.el;
  if (!pg.el.parentNode) pagesEl.appendChild(pg.el);
  pg.el.hidden = false;
  navEl.classList.toggle('hide', M.stack.length > 0);
}
function push(pg) {
  M.stack.push(pg); show(pg);
}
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
  if (!M.roots[tab]) M.roots[tab] = ({ home: homePage, explore: explorePage, library: libraryPage })[tab]();
  show(M.roots[tab]);
  for (const b of navEl.querySelectorAll('button')) b.classList.toggle('on', b.dataset.tab === tab);
}

// ---------- top bar ----------
function topBar(extra) {
  const acct = S.account;
  return h('header.mtop', logo(), h('div.grow'),
    h('button.mswitch', { 'aria-label': 'Switch to video', onclick: () => leave() }, ic('videos'), h('span', 'Video')),
    h('button.mib', { 'aria-label': 'Cast', onclick: () => toast('No Cast devices found') }, ic('cast')),
    h('button.mib', { 'aria-label': 'Search', onclick: () => openSearch('') }, ic('search')),
    h('button.mib.av', { 'aria-label': 'Account', onclick: () => app.accountMenu && app.accountMenu() }, acct && acct.avatar ? pic(acct.avatar) : ic('you')),
    extra);
}

// ---------- items ----------
function open(it, list) {
  if (it.kind === 'song') return playList(list && list.length ? list : [it], Math.max(0, (list || [it]).indexOf(it)));
  if (it.kind === 'album') return openAlbum(it);
  if (it.kind === 'artist') return openArtist(it);
  if (it.kind === 'playlist') return openPlaylist(it);
}
function songMenu(it) {
  menu([
    { icon: 'next', label: 'Play next', onclick: () => { addToQueue(it, true); toast('Will play next'); } },
    { icon: 'queue', label: 'Add to queue', onclick: () => { addToQueue(it, false); toast('Added to queue'); } },
    it.artistId ? { icon: 'people', label: 'Go to artist', onclick: () => { closeNow(); openArtist({ id: it.artistId, title: it.artist }); } } : null,
    it.album && it.album.id ? { icon: 'playlist', label: 'Go to album', onclick: () => { closeNow(); openAlbum({ id: it.album.id, title: it.album.name, thumb: it.thumb }); } } : null,
    { icon: 'share', label: 'Share', onclick: () => { try { window.AndroidBridge.share('https://music.youtube.com/watch?v=' + it.id); } catch {} } },
  ].filter(Boolean));
}
function songRow(it, list, o = {}) {
  const cur = M.now && M.now.id === it.id;
  const lead = o.index != null ? h('span.mnum', String(o.index)) : h('div.mth', pic(it.thumb), cur ? h('span.mplay', ic('play')) : null);
  const row = h('div.mrow' + (cur ? '.cur' : ''), { dataset: { id: it.id }, onclick: () => open(it, list) }, lead,
    h('div.mtx', h('b', it.title), h('span', o.index != null ? (it.artist || it.sub || '') : byline(it))),
    it.duration && o.dur ? h('span.mdur', it.duration) : null,
    h('button.mib.sm', { 'aria-label': 'More', onclick: (e) => { e.stopPropagation(); songMenu(it); } }, ic('more')));
  return row;
}
function listItem(it, list) {   // an album, artist or playlist as a row (search results)
  const sub = it.sub || it.kind[0].toUpperCase() + it.kind.slice(1);
  return h('div.mrow', { onclick: () => open(it, list) }, h('div.mth' + (it.kind === 'artist' ? '.round' : ''), pic(it.thumb)), h('div.mtx', h('b', it.title), h('span', sub)));
}
function card(it) {
  return h('div.mcard' + (it.kind === 'artist' ? '.artist' : ''), { onclick: () => open(it) }, h('div.mart', pic(it.thumb)), h('b', it.title), h('span', it.sub || ''));
}
function shelf(sec, o = {}) {
  const items = sec.items, songs = items.every((i) => i.kind === 'song');
  const head = h('div.msh', h('h2', sec.title || ''), sec.sub ? h('p', sec.sub) : null);
  if (songs && !o.cards) {
    if (items.length <= 4 || o.list) return h('section.msec', head, h('div.mlist', items.map((it, i) => songRow(it, items))));
    const cols = []; for (let i = 0; i < items.length; i += 4) cols.push(h('div.qcol', items.slice(i, i + 4).map((it) => songRow(it, items))));
    return h('section.msec', head, h('div.hscroll.snap', cols));
  }
  return h('section.msec', head, h('div.hscroll', items.map((it) => (it.kind === 'song' ? songCard(it, items) : card(it)))));
}
function songCard(it, list) {
  return h('div.mcard', { onclick: () => open(it, list) }, h('div.mart', pic(it.thumb)), h('b', it.title), h('span', byline(it)));
}

// ---------- Home ----------
function homePage() {
  let chip = '';
  const chipsHost = h('div.mchips'), host = h('div.mhost');
  const pg = newPage({ top: h('div.mtophost', topBar(), chipsHost) });
  pg.body.append(host);
  const run = () => fill(host, () => api().muHome(chip), (r) => {
    chipsHost.replaceChildren(...r.chips.map((c) => h('button.mchip' + (c === chip ? '.on' : ''), { onclick: () => { chip = chip === c ? '' : c; run(); } }, c)));
    const recent = ls.get('mrecent', []);
    const out = [];
    if (recent.length && !chip) out.push(shelf({ title: 'Listen again', items: recent.slice(0, 12) }, { cards: true }));
    out.push(...r.sections.map((s) => shelf(s)));
    return out.length ? out : h('div.mempty', h('h3', 'Nothing here yet'));
  });
  run(); pg.reload = run;
  return pg;
}
// ---------- Explore ----------
function explorePage() {
  const host = h('div.mhost');
  const pg = newPage({ top: h('div.mtophost', topBar()) });
  pg.body.append(host);
  const run = () => fill(host, () => api().muExplore(), (r) => r.sections.map((s) => shelf(s)));
  run(); pg.reload = run;
  return pg;
}
// ---------- Library ----------
function libraryPage() {
  const host = h('div.mhost');
  const pg = newPage({ top: h('div.mtophost', topBar(), h('div.mtitle', h('h1', 'Library'))) });
  pg.body.append(host);
  const run = async () => {
    if (!S.signedIn) { host.replaceChildren(h('div.mempty', h('h3', 'Sign in to see your library'), h('p', 'Your liked songs and playlists show up here.'), h('button.mpill', { onclick: () => app.signIn && app.signIn('Sign in to use your music library.') }, 'Sign in'))); return; }
    host.replaceChildren(skeleton(4));
    const recent = ls.get('mrecent', []);
    const parts = [];
    let lib = null, libErr = null;
    try { lib = await api().muLibrary(); } catch (e) { libErr = e; }
    if (lib) {
      const liked = lib.liked || { kind: 'playlist', id: 'LM', auth: true, title: 'Liked music', sub: 'Auto playlist' };
      parts.push(h('div.mlist', h('div.mrow', { onclick: () => openPlaylist(liked) }, h('div.mth.liked', ic('likeOn')), h('div.mtx', h('b', 'Liked music'), h('span', liked.sub || 'Auto playlist')))));
      if (recent.length) parts.push(shelf({ title: 'Recently played', items: recent.slice(0, 20) }, { cards: true }));
      if (lib.playlists.length) parts.push(shelf({ title: 'Playlists', items: lib.playlists }, { cards: true }));
      if (lib.albums.length) parts.push(shelf({ title: 'Albums', items: lib.albums }, { cards: true }));
      if (lib.artists.length) parts.push(shelf({ title: 'Artists', items: lib.artists }, { cards: true }));
    } else {   // the music library could not be read: fall back to the ordinary playlists
      parts.push(h('div.mlist', h('div.mrow', { onclick: () => openPlaylist({ id: 'LL', title: 'Liked songs', sub: 'Auto playlist' }) }, h('div.mth.liked', ic('likeOn')), h('div.mtx', h('b', 'Liked songs'), h('span', 'Auto playlist')))));
      if (recent.length) parts.push(shelf({ title: 'Recently played', items: recent.slice(0, 20) }, { cards: true }));
      try {
        const pls = await api().mePlaylists();
        const items = pls.filter((p) => !['LL', 'WL'].includes(p.id)).map((p) => ({ kind: 'playlist', id: p.id, title: p.title, sub: p.meta || 'Playlist', thumb: p.thumb }));
        if (items.length) parts.push(shelf({ title: 'Playlists', items }, { cards: true }));
      } catch (e) { parts.push(failure(libErr || e, run)); }
    }
    host.replaceChildren(...parts);
  };
  run(); pg.reload = run; on('account', () => { if (M.on) run(); });
  return pg;
}

// ---------- album / playlist / artist ----------
function headerPage(title, thumb, sub, extra) {
  const pg = newPage({ cls: 'detail' });
  const bar = h('header.mtop.solid', h('button.mib', { 'aria-label': 'Back', onclick: () => back() }, ic('back')), h('div.grow'), h('button.mib', { 'aria-label': 'Search', onclick: () => openSearch('') }, ic('search')));
  pg.scroller.insertBefore(bar, pg.body);
  pg.head = h('div.mhead', h('div.mcover', pic(thumb)), h('h1', title), sub ? h('p', sub) : null, extra || null);
  pg.body.append(pg.head);
  return pg;
}
function actions(tracks) {
  const play = () => tracks.length && playList(tracks, 0);
  const shuf = () => { if (!tracks.length) return; M.shuffle = true; const i = Math.floor(Math.random() * tracks.length); playList(tracks, i); };
  return h('div.mact', h('button.mpill.pri', { onclick: play }, ic('play'), 'Play'), h('button.mpill', { onclick: shuf }, ic('shuffle'), 'Shuffle'));
}
function openAlbum(seed) {
  const pg = headerPage(seed.title || '', seed.thumb, seed.sub || '');
  const host = h('div.mhost'); pg.body.append(host); push(pg);
  fill(host, () => api().muAlbum(seed.id), (a) => {
    pg.head.querySelector('h1').textContent = a.title || seed.title || '';
    const cover = pg.head.querySelector('.mcover img'); if (a.thumb && cover) { cover.classList.remove('noimg'); cover.src = a.thumb; }
    const p = pg.head.querySelector('p') || pg.head.appendChild(h('p')); p.textContent = [a.artist, a.sub].filter(Boolean).join(' • ');
    if (a.artistId) p.onclick = () => openArtist({ id: a.artistId, title: a.artist });
    return [actions(a.tracks), h('div.mlist', a.tracks.map((t, i) => songRow(t, a.tracks, { index: i + 1, dur: true }))), a.description ? h('p.mdesc', a.description) : null];
  });
}
function openPlaylist(seed) {
  const pg = headerPage(seed.title || '', seed.thumb, seed.sub || '');
  const host = h('div.mhost'); pg.body.append(host); push(pg);
  fill(host, async () => {
    if (seed.auth) return api().muPrivate(seed.id);
    if (seed.id === 'LL' || seed.id === 'WL') {
      const r = await api().playlist(seed.id);
      return { title: r.title || seed.title, sub: r.total ? r.total + ' songs' : '', thumb: (r.videos[0] && r.videos[0].thumb) || '', tracks: r.videos.map((v) => ({ kind: 'song', id: v.id, title: v.title, sub: v.channel, thumb: v.thumb, artist: v.channel, artistId: v.channelId || '', artists: [], album: null, duration: v.duration || '' })) };
    }
    return api().muPlaylist(seed.id);
  }, (a) => {
    pg.head.querySelector('h1').textContent = a.title || seed.title || '';
    const cover = pg.head.querySelector('.mcover img'); if (a.thumb && cover) { cover.classList.remove('noimg'); cover.src = a.thumb; }
    const p = pg.head.querySelector('p') || pg.head.appendChild(h('p')); p.textContent = seed.auth && seed.sub ? seed.sub : (a.sub || '');
    const songs = a.tracks.filter((t) => t.kind === 'song');
    const list = h('div.mlist', songs.map((t) => songRow(t, songs, { dur: true })));
    const out = [actions(songs), list, a.description ? h('p.mdesc', a.description) : null];
    if (seed.auth && a.next) {   // long lists of your own come in pieces: a button reads the next one into the same queue
      let cursor = a.next;
      const more = h('button.mpill.more', { onclick: async () => {
        more.disabled = true; more.textContent = 'Loading…';
        try {
          const r = await api().muPrivate(seed.id, cursor); const have = new Set(songs.map((x) => x.id));
          for (const t of r.tracks.filter((x) => !have.has(x.id))) { songs.push(t); list.append(songRow(t, songs, { dur: true })); }
          cursor = r.next; if (!cursor) more.remove(); else { more.disabled = false; more.textContent = 'Show more'; }
        } catch (e) { more.disabled = false; more.textContent = 'Try again'; }
      } }, 'Show more');
      out.splice(2, 0, h('div.mmorewrap', more));
    }
    return out;
  });
}
function openArtist(seed) {
  const pg = headerPage(seed.title || '', seed.thumb, '', null); pg.head.classList.add('artist');
  const host = h('div.mhost'); pg.body.append(host); push(pg);
  fill(host, () => api().muArtist(seed.id), (a) => {
    pg.head.querySelector('h1').textContent = a.name || seed.title || '';
    const cover = pg.head.querySelector('.mcover img'); if (a.thumb && cover) { cover.classList.remove('noimg'); cover.src = a.thumb; }
    const p = pg.head.querySelector('p') || pg.head.appendChild(h('p')); p.textContent = a.sub || '';
    const first = a.sections.find((s) => s.items.every((i) => i.kind === 'song'));
    return [first ? actions(first.items) : null, ...a.sections.map((s) => shelf(s, s === first ? { list: true } : {})), a.description ? h('p.mdesc', a.description) : null];
  });
}

// ---------- search ----------
function openSearch(q0) {
  const pg = newPage({ cls: 'search' });
  const input = h('input', { type: 'search', placeholder: 'Search songs, albums, artists', enterkeyhint: 'search', autocomplete: 'off', value: q0 || '' });
  const clear = h('button.mib', { 'aria-label': 'Clear', onclick: () => { input.value = ''; input.focus(); draw(); } }, ic('close'));
  const bar = h('header.mtop.solid', h('button.mib', { 'aria-label': 'Back', onclick: () => back() }, ic('back')), h('div.msbox', input, clear));
  const chipsHost = h('div.mchips'), list = h('div.mhost');
  pg.scroller.insertBefore(h('div.mtophost', bar, chipsHost), pg.body); pg.body.append(list);
  let filter = '', seq = 0, last = '';
  const FILTERS = [['', 'All'], ['song', 'Songs'], ['video', 'Videos'], ['album', 'Albums'], ['artist', 'Artists'], ['playlist', 'Playlists']];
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
      const block = (title, items) => h('section.msec', title ? h('div.msh', h('h2', title)) : null, h('div.mlist', items.map((it) => (it.kind === 'song' ? songRow(it, items, { dur: true }) : listItem(it, items)))));
      if (filter) return r.sections.map((sec) => block(sec.title, sec.items));
      // all results: the top result first, then everything else grouped the way YouTube Music groups it
      const [top, ...rest] = r.sections, all = rest.flatMap((x) => x.items), seen = new Set(top.items.map((x) => x.kind + x.id));
      const groups = [['Songs', (x) => x.kind === 'song' && !x.video], ['Videos', (x) => x.kind === 'song' && x.video], ['Albums', (x) => x.kind === 'album'], ['Artists', (x) => x.kind === 'artist'], ['Playlists', (x) => x.kind === 'playlist']];
      const out = [block('Top result', top.items)];
      for (const [name, f] of groups) { const items = all.filter((x) => f(x) && !seen.has(x.kind + x.id)); if (items.length) out.push(block(name, items)); }
      return out;
    });
  }
  input.addEventListener('input', debounce(draw, 180));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(input.value); });
  push(pg); draw(); if (q0) run(q0); else setTimeout(() => input.focus(), 60);
}

// ---------- the queue and playing ----------
const songOnly = (l) => l.filter((x) => x && x.kind === 'song' && /^[\w-]{11}$/.test(x.id));
export function playList(items, index) {
  const songs = songOnly(items), start = items[index];
  M.queue = songs; M.idx = Math.max(0, songs.indexOf(start));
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
  M.now = t; paintNow(); markRows();
  const recent = ls.get('mrecent', []).filter((x) => x.id !== t.id); recent.unshift({ kind: 'song', id: t.id, title: t.title, sub: t.sub, thumb: t.thumb, artist: t.artist, artistId: t.artistId, album: t.album, artists: t.artists || [], duration: t.duration }); ls.set('mrecent', recent.slice(0, 30));
  E.open(t.id); E.state.quality = 'audio'; E.state.qualityFor = t.id;
  try { E.video.loop = false; } catch {}
  E.load(t.id, { quality: 'audio', start: 0 });
  media(t);
  if (M.queue.length - M.idx <= 2) extendRadio(t);
  if (fresh && M.queue.length === 1) extendRadio(t);
  if (nowEl.classList.contains('open') && M.lyricsFor !== t.id) M.lyricsFor = '';
}
// When the queue is nearly done, YouTube Music's own "up next" for the last song continues it.
async function extendRadio(t) {
  if (M.radio || M.repeat === 'all') return; M.radio = true;
  try {
    const r = await api().muUpNext(t.id);
    if (M.queue[M.queue.length - 1] !== t && M.queue.length - M.idx > 2) return;
    const have = new Set(M.queue.map((x) => x.id));
    const more = songOnly(r.items).filter((x) => !have.has(x.id));
    if (more.length) { M.queue.push(...more); refreshQueue(); }
  } catch {}
  M.radio = false;
}
function next(auto) {
  if (!M.queue.length) return;
  if (auto && M.repeat === 'one') { E.video.currentTime = 0; E.video.play().catch(() => {}); return; }
  if (M.idx < M.queue.length - 1) { M.idx++; startTrack(); }
  else if (M.repeat === 'all') { M.idx = 0; startTrack(); }
  else if (!auto) toast('Nothing left to play');
  else { paintNow(); }
}
function prev() {
  if (E.video.currentTime > 4 || M.idx === 0) { E.video.currentTime = 0; return; }
  M.idx--; startTrack();
}
function toggle() { if (!M.now) return; if (E.video.paused) E.video.play().catch(() => {}); else E.video.pause(); }
function media(t) {
  notify();
  try {
    if (!navigator.mediaSession) return;
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist || t.sub || '', album: (t.album && t.album.name) || '', artwork: t.thumb ? [{ src: t.thumb, sizes: '512x512' }] : [] });
    for (const [a, f] of [['play', toggle], ['pause', toggle], ['nexttrack', () => next(false)], ['previoustrack', prev]]) navigator.mediaSession.setActionHandler(a, f);
  } catch {}
}
// the notification / lock screen: tell the phone what is playing, and obey its buttons
let notifT = 0;
function notify() {
  clearTimeout(notifT);
  notifT = setTimeout(() => {
    try {
      if (!window.AndroidBridge || !AndroidBridge.musicNotif) return;
      if (!M.on || !M.now) return;
      const t = M.now, v = E.video;
      AndroidBridge.musicNotif(t.title || '', t.artist || t.sub || '', t.thumb || '', !v.paused, v.currentTime || 0, isFinite(v.duration) ? v.duration : 0);
    } catch {}
  }, 150);
}
window.__mediaCmd = (c) => {
  if (!M.on || !M.now) return;
  if (c === 'play') E.video.play().catch(() => {});
  else if (c === 'pause') E.video.pause();
  else if (c === 'next') next(false);
  else if (c === 'prev') prev();
  else if (c.startsWith('seek:')) E.video.currentTime = parseFloat(c.slice(5)) || 0;
};
for (const ev of ['play', 'pause', 'loadedmetadata', 'seeked']) E.video.addEventListener(ev, notify);
function markRows() { for (const r of root.querySelectorAll('.mrow[data-id]')) { const c = M.now && r.dataset.id === M.now.id; r.classList.toggle('cur', !!c); } }

// ---------- mini player and now playing ----------
function buildMini() {
  miniEl = h('div#mmini', { hidden: true },
    h('div.mbar', h('i')),
    h('div.mcur', { onclick: () => openNow() }, h('div.mth', pic('')), h('div.mtx', h('b'), h('span'))),
    h('button.mib', { 'aria-label': 'Play or pause', onclick: toggle }, ic('play')),
    h('button.mib', { 'aria-label': 'Next', onclick: () => next(false) }, ic('next')));
  return miniEl;
}
let nowParts = null;
function buildNow() {
  const art = h('div.nart', pic('')), title = h('h2'), artist = h('p'), seek = h('input.nseek', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Seek' });
  const tcur = h('span', '0:00'), tdur = h('span', '0:00');
  const bShuf = h('button.mib', { 'aria-label': 'Shuffle', onclick: () => { M.shuffle = !M.shuffle; paintNow(); if (M.shuffle && M.queue.length > 2) { const cur = M.queue[M.idx], rest = M.queue.slice(M.idx + 1).sort(() => Math.random() - 0.5); M.queue = [...M.queue.slice(0, M.idx + 1), ...rest]; refreshQueue(); } } }, ic('shuffle'));
  const bPrev = h('button.mib.big', { 'aria-label': 'Previous', onclick: prev }, ic('prev'));
  const bPlay = h('button.nplay', { 'aria-label': 'Play or pause', onclick: toggle }, ic('play'));
  const bNext = h('button.mib.big', { 'aria-label': 'Next', onclick: () => next(false) }, ic('next'));
  const bRep = h('button.mib', { 'aria-label': 'Repeat', onclick: () => { M.repeat = M.repeat === 'off' ? 'all' : M.repeat === 'all' ? 'one' : 'off'; paintNow(); } }, ic('repeat'));
  const bLike = h('button.mib', { 'aria-label': 'Like', onclick: async () => { if (!S.signedIn) return app.signIn && app.signIn('Sign in to like songs.'); const id = M.now && M.now.id; if (!id) return; try { const on = bLike.classList.toggle('on'); await api().rate(id, on ? 'like' : 'none'); toast(on ? 'Added to Liked songs' : 'Removed from Liked songs'); } catch (e) { bLike.classList.toggle('on'); toast('Could not change that: ' + e.message); } } }, ic('like'));
  const tabs = h('div.ntabs', ['UP NEXT', 'LYRICS', 'RELATED'].map((t) => h('button', { onclick: () => nowSheet(t) }, t)));
  nowEl = h('div#mnow', h('div.nbg'),
    h('header.ntop', h('button.mib', { 'aria-label': 'Minimize', onclick: () => closeNow() }, ic('down')), h('div.grow'), h('button.mib', { 'aria-label': 'Cast', onclick: () => toast('No Cast devices found') }, ic('cast')), h('button.mib', { 'aria-label': 'More', onclick: () => M.now && songMenu(M.now) }, ic('more'))),
    art, h('div.ninfo', h('div.ntx', title, artist), bLike),
    h('div.nseekw', seek, h('div.ntimes', tcur, tdur)),
    h('div.nctl', bShuf, bPrev, bPlay, bNext, bRep), tabs);
  let drag = false;
  seek.addEventListener('input', () => { drag = true; tcur.textContent = fmtDur((+seek.value / 1000) * (E.video.duration || 0)); seek.style.setProperty('--p', seek.value / 10 + '%'); });
  seek.addEventListener('change', () => { if (E.video.duration) E.video.currentTime = (+seek.value / 1000) * E.video.duration; drag = false; });
  nowParts = { art, title, artist, seek, tcur, tdur, bShuf, bPlay, bRep, bLike, get drag() { return drag; } };
  return nowEl;
}
function openNow() { if (!M.now) return; nowEl.classList.add('open'); paintNow(); barColors('#121212'); }
function closeNow() { nowEl.classList.remove('open'); barColors(BG); }
function paintNow() {
  const t = M.now; if (!nowParts) return;
  const playingNow = !E.video.paused;
  miniEl.hidden = !t;
  root.classList.toggle('has-mini', !!t);
  if (t) {
    const mi = miniEl.querySelector('.mth img'); if (mi.getAttribute('src') !== t.thumb) { mi.classList.remove('noimg'); if (t.thumb) mi.src = t.thumb; else { mi.removeAttribute('src'); mi.classList.add('noimg'); } }
    miniEl.querySelector('.mtx b').textContent = t.title; miniEl.querySelector('.mtx span').textContent = t.artist || t.sub || '';
    const ai = nowParts.art.querySelector('img'); if (ai.getAttribute('src') !== t.thumb) { ai.classList.remove('noimg'); if (t.thumb) ai.src = t.thumb; else { ai.removeAttribute('src'); ai.classList.add('noimg'); } }
    nowEl.querySelector('.nbg').style.backgroundImage = t.thumb ? `url("${t.thumb}")` : '';
    nowParts.title.textContent = t.title; nowParts.artist.textContent = t.artist || t.sub || '';
    nowParts.artist.onclick = t.artistId ? () => { closeNow(); openArtist({ id: t.artistId, title: t.artist }); } : null;
  }
  const pb = miniEl.querySelector('button:nth-of-type(1)'); pb.replaceChildren(ic(playingNow ? 'pause' : 'play'));
  nowParts.bPlay.replaceChildren(ic(playingNow ? 'pause' : 'play'));
  nowParts.bShuf.classList.toggle('on', M.shuffle);
  nowParts.bRep.classList.toggle('on', M.repeat !== 'off'); nowParts.bRep.classList.toggle('one', M.repeat === 'one');
}
function tick() {
  if (!M.on || !nowParts) return;
  const v = E.video, d = v.duration || 0, t = v.currentTime || 0, p = d ? (t / d) * 100 : 0;
  miniEl.querySelector('.mbar i').style.width = p + '%';
  if (!nowParts.drag) { nowParts.seek.value = d ? Math.round((t / d) * 1000) : 0; nowParts.seek.style.setProperty('--p', p + '%'); nowParts.tcur.textContent = fmtDur(t); }
  nowParts.tdur.textContent = fmtDur(d);
}
let sheetRef = null;
function refreshQueue() { if (sheetRef && sheetRef.render) sheetRef.render(); }
function nowSheet(which) {
  const t = M.now; if (!t) return;
  const body = h('div.mnsheet');
  const render = async () => {
    if (which === 'UP NEXT') {
      body.replaceChildren(h('div.mlist', M.queue.map((q, i) => h('div.mrow' + (i === M.idx ? '.cur' : ''), { onclick: () => { M.idx = i; startTrack(); sh.close(); } }, h('div.mth', pic(q.thumb), i === M.idx ? h('span.mplay', ic('play')) : null), h('div.mtx', h('b', q.title), h('span', byline(q))),
        h('button.mib.sm', { 'aria-label': 'Remove from queue', onclick: (e) => { e.stopPropagation(); if (i === M.idx) return; M.queue.splice(i, 1); if (i < M.idx) M.idx--; render(); } }, ic('close'))))));
      const c = body.querySelector('.cur'); if (c) setTimeout(() => c.scrollIntoView({ block: 'center' }), 30);
    } else if (which === 'LYRICS') {
      body.replaceChildren(h('div.mempty', h('p', 'Loading lyrics…')));
      try { const l = await api().muLyrics(t.id); body.replaceChildren(l.text ? h('div.mlyrics', h('pre', l.text), l.source ? h('small', l.source) : null) : h('div.mempty', h('h3', 'No lyrics for this song'))); }
      catch (e) { body.replaceChildren(failure(e, render)); }
    } else {
      body.replaceChildren(h('div.mempty', h('p', 'Loading…')));
      try { const r = await api().muUpNext(t.id); const items = songOnly(r.items).filter((x) => x.id !== t.id); body.replaceChildren(items.length ? h('div.mlist', items.map((it) => songRow(it, items, { dur: true }))) : h('div.mempty', h('h3', 'Nothing related found'))); }
      catch (e) { body.replaceChildren(failure(e, render)); }
    }
  };
  const sh = sheet({ title: which === 'UP NEXT' ? 'Up next' : which === 'LYRICS' ? 'Lyrics' : 'Related', body, full: true, onClose: () => { sheetRef = null; } });
  sheetRef = { render }; render();
}

// ---------- turning music mode on and off ----------
export function enter() {
  if (M.on) return;
  try { app.closeWatch && app.closeWatch(); } catch {}
  try { E.video.pause(); } catch {}
  M.on = true; document.body.classList.add('music-on'); root.hidden = false;
  barColors(BG);
  if (!M.roots[M.tab]) switchTab(M.tab); else show(M.stack.length ? M.stack[M.stack.length - 1] : M.roots[M.tab]);
  paintNow();
  setSetting('musicMode', true);
}
export function leave() {
  if (!M.on) return;
  try { E.video.pause(); E.reset(); E.state.id = null; } catch {}
  M.now = null; M.queue = []; M.idx = -1; closeNow(); paintNow();
  try { window.AndroidBridge && AndroidBridge.musicNotifOff && AndroidBridge.musicNotifOff(); } catch {}
  M.on = false; document.body.classList.remove('music-on'); root.hidden = true;
  barColors(null);   // the normal app's colours again
  setSetting('musicMode', false);
}
export const toggleMode = () => (M.on ? leave() : enter());

export function init() {
  layerEl = h('div#mlayer');
  pagesEl = h('main#mpages');
  navEl = h('nav#mnav', [['home', 'Home', 'home'], ['explore', 'Explore', 'compass'], ['library', 'Library', 'library']].map(([k, label, icn]) => h('button' + (k === 'home' ? '.on' : ''), { dataset: { tab: k }, onclick: () => switchTab(k) }, h('span.nvi', ic(icn)), h('span.nl', label))));
  root = h('div#music', { hidden: true }, pagesEl, buildMini(), navEl, buildNow());
  document.body.appendChild(root);
  const v = E.video;
  for (const ev of ['play', 'pause', 'playing', 'waiting', 'emptied']) v.addEventListener(ev, () => { if (M.on) paintNow(); });
  v.addEventListener('timeupdate', tick); v.addEventListener('durationchange', tick);
  v.addEventListener('ended', () => { if (M.on) next(true); });
  v.addEventListener('error', () => { if (M.on && M.now && v.currentSrc) { /* the engine reconnects by itself; skip ahead only when it gives up */ } });
  on('player:error', () => { if (M.on) { toast('Could not play this song'); setTimeout(() => next(true), 1200); } });
  if (S.settings.musicMode) enter();
}
