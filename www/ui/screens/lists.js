// Subscriptions, You, history, playlists, channels, notifications and Explore.
import { h, ic, avatar, linkify } from '../dom.js';
import { app } from '../app.js';
import { S, on, localHistory, ensureSubs } from '../state.js';
import { page, push, pop } from '../nav.js';
import { Feed, dropFeeds, videoCard, sharpImg, playlistCard, emptyState, skeletons, renderItem } from '../cards.js';
import { topBar } from './home.js';
import { menu, toast, sheet, dialog, confirmDialog } from '../overlay.js';
import { savedList, downloading, watchSaved } from '../offline.js';

const api = () => window.api;
const toItems = (vs) => vs.map((v) => ({ ...v, type: v.isShort ? 'short' : 'video' }));
const signInPrompt = (title, text) => h('div.empty.signin', h('div.bigic', ic('subs')), h('h2', title), h('p', text), h('button.pill.pri', { onclick: () => app.signIn() }, 'Sign in'));

// ---------- subscriptions ----------
export function createSubs() {
  const p = page({ tab: 'subs', cls: 'subs', onRefresh: () => build(true) });
  const hdr = h('header.hdr', topBar()); p.scroller.insertBefore(hdr, p.body); p.hdr = hdr;
  async function build(force) {
    dropFeeds(p.body); p.body.replaceChildren();
    if (!S.signedIn) { p.body.appendChild(signInPrompt("Don't miss new videos", 'Sign in to see updates from your favourite YouTube channels')); return; }
    if (force) S.subsLoaded = false, S.subsData = null;
    const strip = h('div.strip'), feedHost = h('div');
    p.body.append(strip, feedHost);
    let data; try { await ensureSubs(); data = S.subsData || (S.subsData = await api().meSubs()); } catch (e) { feedHost.appendChild(emptyState('Something went wrong', e.message)); return; }
    strip.replaceChildren(...data.channels.slice(0, 30).map((c) => h('button.sch', { onclick: () => app.openChannel(c.id) }, avatar(c.avatar, c.name, 'av xl'), h('span', c.name))), h('button.sch.all', { onclick: () => openChannelList(data.channels) }, h('span.allb', 'All')));
    const feed = new Feed(p.scroller, { load: async () => ({ items: toItems(data.videos), more: data.next || null }), loadMore: async (cur) => { const r = await api().meSubsMore(cur); return { items: toItems(r.videos), more: r.next || null }; }, skeletons: 2 });
    feedHost.appendChild(feed.el); feed.reset();
  }
  build(); on('account', () => p.el.isConnected && build());
  p.onReselect = () => build(true);
  return p;
}
function openChannelList(channels) {
  const p = page({ cls: 'chlist', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('h1.pt', 'All subscriptions')) });
  p.body.append(...channels.map((c) => h('div.crow', { onclick: () => app.openChannel(c.id) }, avatar(c.avatar, c.name, 'av xl'), h('div.txt', h('h3', c.name), h('p.meta', c.handle || '')))));
  push(p);
}

// ---------- You ----------
export function createYou() {
  const p = page({ tab: 'you', cls: 'you', onRefresh: () => build() });
  const hdr = h('header.hdr', h('div.bar', h('div.grow'), h('button.ib', { 'aria-label': 'Cast', onclick: () => toast('No Cast devices found') }, ic('cast')), h('button.ib', { 'aria-label': 'Notifications', onclick: () => app.openNotifications() }, ic('bell')), h('button.ib', { 'aria-label': 'Search', onclick: () => app.search('') }, ic('search')), h('button.ib', { 'aria-label': 'Settings', onclick: () => app.openSettings() }, ic('settings')))); p.scroller.insertBefore(hdr, p.body); p.hdr = hdr;
  async function build() {
    p.body.replaceChildren();
    const a = S.account;
    p.body.appendChild(h('div.me', a ? avatar(a.avatar, a.name, 'av huge') : h('div.av.huge.ini.anon', ic('you')), h('div.me-t', h('h1', a ? a.name : 'Sign in'), h('p', a ? (a.channel || 'Signed in') : 'Sign in to sync your history, playlists and subscriptions'))));
    p.body.appendChild(h('div.chips.acts', a ? [h('button.chip', { onclick: () => app.accountMenu() }, ic('people'), 'Switch account'), h('button.chip', { onclick: () => app.accountMenu() }, ic('you'), 'Account')] : [h('button.chip.pri', { onclick: () => app.signIn() }, 'Sign in')]));
    // history shelf
    let hist = [];
    if (S.signedIn) { try { hist = await api().meHistory(); } catch {} } else hist = localHistory.list();
    const shelf = (title, onAll, children) => h('section.yshelf', h('header', h('h2', title), onAll && h('button.pill', { onclick: onAll }, 'View all')), children);
    p.body.appendChild(shelf('History', () => openHistory(), hist.length ? h('div.hs.small', hist.slice(0, 12).map((v) => h('div.mv', { onclick: () => app.openVideo(v) }, h('div.th', sharpImg(v.thumb, v.id, { loading: 'lazy' }), v.duration ? h('span.badge', v.duration) : null), h('b', v.title), h('span', v.channel), h('button.ib.sm.mm', { onclick: (e) => { e.stopPropagation(); app.videoMenu(v); } }, ic('more'))))) : h('p.hint', 'Videos you watch will show up here')));
    if (S.signedIn) {
      let pls = []; try { pls = await api().mePlaylists(); } catch {}
      if (pls.length) p.body.appendChild(shelf('Playlists', () => openPlaylists(pls), h('div.hs.small', pls.slice(0, 12).map((x) => h('div.mv.pl', { onclick: () => app.openPlaylist(x.id) }, h('div.th', h('img', { src: x.thumb, loading: 'lazy' })), h('b', x.title), h('span', x.meta || 'Playlist'))))));
    }
    const item = (icon, label, fn) => h('button.row', { onclick: fn }, ic(icon), h('span.lbl', label));
    p.body.appendChild(h('div.ylist',
      item('videos', 'Your videos', () => (S.signedIn ? app.toast('Open your channel from Account') : app.signIn())),
      item('download', 'Downloads', () => openDownloads()),
      item('clock', 'Watch later', () => (S.signedIn ? app.openPlaylist('WL') : app.signIn())),
      item('like', 'Liked videos', () => (S.signedIn ? app.openPlaylist('LL') : app.signIn())),
      h('hr'), item('settings', 'Settings', () => app.openSettings()), item('help', 'Help & feedback', () => app.bugReport())));
  }
  build(); on('account', () => p.el.isConnected && build());
  p.onShow = () => { if (p._shown) build(); p._shown = true; };
  return p;
}
// Videos saved on the phone, and the ones still coming.
export function openDownloads() {
  const p = page({ cls: 'dls', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('h1.pt', 'Downloads')) });
  const box = h('div.feed'); p.body.appendChild(box);
  const draw = () => {
    const coming = Object.entries(downloading()).map(([id, pct]) => h('div.dl-row', h('span', `Downloading… ${pct}%`), h('button.pill', { onclick: () => api().vdlCancel(id) }, 'Cancel')));
    const done = savedList().map((m) => renderItem({ type: 'video', id: m.id, title: m.title, channel: m.channel, channelId: m.channelId, duration: m.duration, views: Math.max(1, Math.round((m.size || 0) / 1e6)) + ' MB', published: m.quality ? m.quality + 'p' : '', thumb: `https://appassets.androidplatform.net/offline/video/${m.id}.jpg`, saved: true }, { variant: 'row' }));
    box.replaceChildren(...coming, ...done.filter(Boolean));
    if (!box.childElementCount) box.appendChild(h('div.empty', h('h2', 'No downloads'), h('p', 'Choose Download under a video to watch it without a connection.')));
  };
  const stop = watchSaved(() => (p.el.isConnected ? draw() : stop()));
  p.destroy = stop;
  draw(); push(p);
}
export function openHistory() {
  const p = page({ cls: 'hist', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('h1.pt', 'History'), h('div.grow'), !S.signedIn && h('button.ib', { 'aria-label': 'Clear history', onclick: () => { localHistory.clear(); pop(); } }, ic('trash'))) });
  const feed = new Feed(p.scroller, { row: true, card: { variant: 'row' }, load: async () => ({ items: toItems(S.signedIn ? await api().meHistory() : localHistory.list()), more: null }), empty: emptyState('Nothing watched yet') });
  p.body.appendChild(feed.el); feed.reset(); push(p);
}
function openPlaylists(pls) {
  const p = page({ cls: 'pls', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('h1.pt', 'Playlists')) });
  p.body.append(h('button.pill.newpl', { onclick: () => newPlaylist() }, ic('plus'), 'New playlist'), h('div.feed', pls.map(playlistCard))); push(p);
}
const askName = async (title, value, ok) => {
  const name = await dialog({ title, input: { placeholder: 'Title', value }, actions: [{ label: 'Cancel', value: false }, { label: ok, value: true }] });
  return typeof name === 'string' ? name.trim() : '';
};
export async function newPlaylist(video) {
  if (!S.signedIn) return app.signIn('Sign in to make playlists.');
  const name = await askName('New playlist', '', 'Create'); if (!name) return;
  try { await api().createPlaylist(name, video ? [video.id] : [], 'PRIVATE'); toast(video ? `Made "${name}" with this video` : `Made "${name}"`); }
  catch (e) { toast('Could not make the playlist: ' + e.message); }
}
// A playlist you can rename, delete and take videos out of.
const ownPlaylist = (pl, id) => S.signedIn && /^PL/.test(id) && ['You', S.account.channel, S.account.name].filter(Boolean).includes(pl.author);

// ---------- a playlist ----------
export function openPlaylist(id) {
  const p = page({ cls: 'plist', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('div.grow'), h('button.ib', { 'aria-label': 'Search', onclick: () => app.search('') }, ic('search')), h('button.ib', { 'aria-label': 'More', onclick: () => more && more() }, ic('more'))) });
  let more = null;
  p.body.appendChild(skeletons(1)); push(p);
  api().playlist(id).then((pl) => {
    const vids = pl.videos || [];
    const first = vids[0];
    if (ownPlaylist(pl, id)) {
      for (const v of vids) v.ownPlaylist = id;
      more = () => menu([
        { icon: 'edit', label: 'Rename playlist', onclick: async () => { const name = await askName('Rename playlist', pl.title, 'Save'); if (!name) return; try { await api().renamePlaylist(id, name); pl.title = name; p.body.querySelector('.plh h1').textContent = name; toast('Renamed'); } catch (e) { toast('Could not rename: ' + e.message); } } },
        { icon: 'trash', label: 'Delete playlist', onclick: async () => { if (!(await confirmDialog('Delete playlist?', `"${pl.title}" will be deleted from your account.`, 'Delete'))) return; try { await api().deletePlaylist(id); toast('Playlist deleted'); pop(); } catch (e) { toast('Could not delete: ' + e.message); } } },
      ], { title: pl.title });
    }
    p.body.replaceChildren(
      h('div.plh', h('div.th', first ? h('img', { src: pl.cover || first.thumb }) : null), h('h1', pl.title), h('p.meta', [pl.author, pl.total ? (/videos?/i.test(String(pl.total)) ? String(pl.total) : pl.total + ' videos') : '', pl.updated].filter(Boolean).join(' · ')),
        h('div.plb', h('button.pill.pri', { onclick: () => first && app.openVideo(first, { list: vids, title: pl.title }) }, ic('play'), 'Play all'), h('button.pill', { onclick: () => { const s = vids.slice().sort(() => Math.random() - .5); s[0] && app.openVideo(s[0], { list: s, title: pl.title + ' (shuffled)' }); } }, ic('shuffle'), 'Shuffle'))),
      h('div.feed.rows', vids.map((v) => videoCard(v, { variant: 'row', ctx: { list: vids, title: pl.title } }))));
  }).catch((e) => p.body.replaceChildren(emptyState('Could not load this playlist', e.message)));
}

// ---------- a channel ----------
export function openChannel(id) {
  if (!id) return;
  const p = page({ cls: 'chan', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('div.grow'), h('button.ib', { 'aria-label': 'Search', onclick: () => app.search('') }, ic('search')), h('button.ib', { 'aria-label': 'More', onclick: () => {} }, ic('more'))) });
  p.body.appendChild(skeletons(1)); push(p);
  api().channelInfo(id).then((c) => {
    const sub = h('button'); app.bindSubscribe(sub, id);
    const tabs = h('div.tabs'); const content = h('div.tabc');
    const head = h('div.chead', c.banner ? h('img.banner', { src: c.banner }) : null,
      h('div.ch-row', avatar(c.avatar, c.name, 'av huge'), h('div.ch-t', h('h1', c.name), h('p.meta', [c.handle, c.subs, c.videosCount].filter(Boolean).join(' · ')))),
      c.description ? h('button.ch-desc', { onclick: () => showTab('About') }, h('span', c.description.split('\n')[0]), ic('right')) : null, h('div.ch-sub', sub));
    p.body.replaceChildren(head, tabs, content);
    const names = c.tabs;
    let cur = '', feed = null;
    function showTab(t) {
      cur = t; tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.textContent === t)); dropFeeds(content); content.replaceChildren();
      if (t === 'About') return about(content, c);
      if (t === 'Posts') return posts(content, c);
      feed = new Feed(p.scroller, { load: () => chanTab(id, t), loadMore: (m) => chanMore(m, t), skeletons: 2, empty: emptyState('Nothing here yet') });
      content.appendChild(feed.el); feed.el.classList.toggle('grid2', t === 'Shorts'); feed.reset();
    }
    names.forEach((t) => tabs.appendChild(h('button', { onclick: () => showTab(t) }, t)));
    showTab(names.includes('Home') ? 'Home' : names[0]);
  }).catch((e) => p.body.replaceChildren(emptyState('Could not load this channel', e.message)));
}
async function chanTab(id, t, cont) {
  const r = await api().channelTab(id, t, null, cont);
  if (r.shelves) { const items = []; for (const sh of r.shelves) { if (sh.videos.length) { items.push({ type: 'hdr', title: sh.title }); items.push(...toItems(sh.videos).slice(0, 6)); } else if (sh.playlists.length) { items.push({ type: 'hdr', title: sh.title }); items.push(...sh.playlists.slice(0, 4).map((x) => ({ ...x, type: 'playlist' }))); } } return { items, more: null }; }
  if (r.playlists) return { items: r.playlists.map((x) => ({ ...x, type: 'playlist' })), more: r.more };
  return { items: toItems(r.videos || []), more: r.more };
}
const chanMore = async (m, t) => { const r = await api().channelTab('', t, null, m); return r.playlists ? { items: r.playlists.map((x) => ({ ...x, type: 'playlist' })), more: r.more } : { items: toItems(r.videos || []), more: r.more }; };
// The channel's Posts tab: words with pictures, a video, a playlist or a poll.
function posts(box, ch) {
  const list = h('div.posts'), more = h('button.pill', { hidden: true }, 'Show more posts');
  let next = null;
  const load = async () => {
    more.disabled = true;
    try {
      const r = await api().channelTab(ch.id, 'Posts', null, next || undefined);
      list.querySelector('.empty')?.remove();
      for (const p of r.posts) list.appendChild(postCard(p, ch.id));
      if (!list.childElementCount) list.appendChild(emptyState('Nothing here yet'));
      next = r.more; more.hidden = !next;
    } catch (e) { toast(e.message); }
    more.disabled = false;
  };
  more.onclick = load;
  list.appendChild(h('div.empty', 'Loading posts…'));
  box.append(list, more); load();
}
function postCard(p, channelId) {
  const text = h('div.post-text', linkify(p.text));
  text.addEventListener('click', (e) => { const a = e.target.closest('a.lk'); if (a && a.dataset.url) app.openUrl(a.dataset.url); });
  return h('article.post',
    h('header', h('img', { src: p.avatar, alt: '' }), h('b', p.author), h('span', p.published)), text,
    p.images.length ? h('div.post-imgs' + (p.images.length > 1 ? '.many' : ''), p.images.map((u) => h('img', { src: u, alt: '', loading: 'lazy' }))) : null,
    p.video ? videoCard({ ...p.video, type: 'video' }) : null,
    p.playlist ? playlistCard({ ...p.playlist, type: 'playlist' }) : null,
    p.poll ? h('div.post-poll', p.poll.choices.map((c) => h('div', c)), h('small', p.poll.total)) : null,
    h('footer', h('span', ic('like'), p.likes), h('button', { onclick: () => postComments(p, channelId) }, ic('comment'), p.comments || 'Comments')));
}
function postComments(p, channelId) {
  const list = h('div.post-clist', h('div.empty', 'Loading comments…'));
  sheet({ title: 'Comments', body: list, cls: 'csheet' });
  api().postComments(p.id, channelId).then((cs) => list.replaceChildren(...(cs.length ? cs.map((c) => h('div.pc', avatar(c.avatar, c.author, 'av s'), h('div', h('b', c.author), h('small', c.published), h('p', c.text), c.likes ? h('small', ic('like'), c.likes) : null))) : [h('div.empty', 'No comments.')])))
    .catch((e) => list.replaceChildren(h('div.empty', 'Could not load the comments: ' + e.message)));
}
function about(box, c) {
  api().channelTab(c.id, 'About').then((r) => { const a = r.about || {}; box.replaceChildren(h('div.about', h('h3', 'Description'), h('p.dtext', c.description || a.description || ''), h('h3', 'More info'),
    ...[['subs', a.subs], ['videos', a.videos], ['views', a.views], ['joined', a.joined], ['country', a.country]].filter((x) => x[1]).map((x) => h('p.meta.big', x[1])),
    ...(a.links || []).map((l) => h('button.row', { onclick: () => app.openUrl(l.url) }, ic('link'), h('span.lbl', l.title || l.text, h('small', l.text)))))); }).catch(() => {});
}

// ---------- notifications and Explore ----------
export function openNotifications() {
  const p = page({ cls: 'notif', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('h1.pt', 'Notifications')) });
  push(p);
  if (!S.signedIn) { p.body.appendChild(signInPrompt('Stay up to date', 'Sign in to see new videos from the channels you subscribe to')); return; }
  p.body.appendChild(skeletons(2));
  ensureSubs().then(async () => { const d = S.subsData || (S.subsData = await api().meSubs()); p.body.replaceChildren(h('div.feed.rows', toItems(d.videos).slice(0, 30).map((v) => videoCard(v, { variant: 'row' })))); }).catch((e) => p.body.replaceChildren(emptyState('Could not load', e.message)));
}
const CATS = [['trending', 'Trending', 'trending today'], ['music', 'Music', 'music'], ['gaming', 'Gaming', 'gaming'], ['news', 'News', 'news'], ['live', 'Live', 'live now'], ['sports', 'Sports', 'sports'], ['learning', 'Learning', 'educational']];
export function openExplore() {
  const p = page({ cls: 'explore', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('h1.pt', 'Explore')) });
  p.body.append(h('div.cats', CATS.map(([i, l, q]) => h('button.cat', { onclick: () => app.search(q, true) }, ic(i), h('span', l))))); push(p);
}
