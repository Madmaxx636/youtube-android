import { setting } from './state.js';
import { dearrow } from '../extras.js';
// Video cards, Shorts shelves, playlist and channel rows, chips, and the endless feed.
import { place } from './layout.js';
import { h, ic, avatar, channelLookup } from './dom.js';
import { app } from './app.js';
import { S, progress } from './state.js';
import * as engine from './engine.js';

export const thumbOf = (id) => (id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : '');
// Lists usually carry small pictures (480x360 with black bars, or 320x180); sddefault is the same picture at 640x480 and exists for every video.
// (maxresdefault and hq720 are NOT used: for many videos they are a stale frame YouTube picked, not the uploader's thumbnail, or a grey placeholder.)
// Skipped when saving data or power. A missing one comes as a small grey placeholder (or a 404): then the normal original is used.
const YT_VI = /^(https:\/\/i\.ytimg\.com\/vi\/[\w-]{11}\/)(?:default|mqdefault|hqdefault|sddefault|hq720|maxresdefault)\.jpg(?:\?.*)?$/;
export function sharpThumb(url, id) {
  if (S.settings.dataSaver || S.settings.powerSaver) return url || thumbOf(id);
  const m = YT_VI.exec(url || '');
  if (m) return m[1] + 'sddefault.jpg';
  return url || (id ? `https://i.ytimg.com/vi/${id}/sddefault.jpg` : '');
}
export function sharpImg(url, id, attrs = {}) {
  const want = sharpThumb(url, id), img = h('img', { src: want, ...attrs });
  const m = YT_VI.exec(url || '');
  const back = m ? m[1] + 'hqdefault.jpg' : (url && url !== want ? url : id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : '');
  if (back && back !== want) {
    const fall = () => { img.onerror = null; img.onload = null; img.src = back; };
    img.onerror = fall;
    img.onload = () => { if (img.src === want && img.naturalWidth <= 320) fall(); };
  }
  return img;
}
export const meta = (v) => [v.channel, v.views, v.published].filter(Boolean).join(' · ');
const live = (v) => (v.badges || []).includes('LIVE');
function badge(v) {
  if (live(v)) return h('span.badge.live', ic('live'), 'LIVE');
  if ((v.badges || []).includes('UPCOMING')) return h('span.badge', 'UPCOMING');
  return v.duration ? h('span.badge', v.duration) : null;
}
function bar(v) {
  const p = progress.get(v.id); const pct = Math.max(v.watchedPct || 0, p ? p.pct : 0);
  return pct > 1 ? h('span.prog', h('i', { style: { width: Math.min(100, pct) + '%' } })) : null;
}
export function videoCard(v, o = {}) {
  const th = h('div.th', sharpImg(v.thumb, v.id, { loading: 'lazy', decoding: 'async', alt: '', draggable: 'false' }), badge(v), bar(v));
  const more = h('button.ib.more', { 'aria-label': 'More options', onclick: (e) => { e.stopPropagation(); app.videoMenu(v); } }, ic('more'));
  const open = () => app.openVideo(v, o.ctx);
  const tag = (card) => { card.dataset.vid = v.id || ''; card.dataset.ch = v.channelId || ''; card.dataset.chn = (v.channel || '').toLowerCase(); if (setting('dearrow')) dearrow(v.id).then((r) => { if (!r) return; const t = card.querySelector('h3'), im = th.querySelector('img'); if (r.title && t) t.textContent = r.title; if (r.thumb && im) { im.onerror = null; const old = im.src; im.onerror = () => { im.onerror = null; im.src = old; }; im.src = r.thumb; } }); return card; };
  if (o.variant === 'row') return tag(h('article.vc.row', { onclick: open }, th, h('div.txt', h('h3', v.title), h('p.meta', meta(v))), more));
  const av = avatar(v.channelThumb, v.channel, 'av', v.channelId, v.id);
  if (!v.channelId && v.id) channelLookup('', v.id).then((r) => { if (r) v.channelId = r.id; });
  av.addEventListener('click', (e) => { if (v.channelId) { e.stopPropagation(); app.openChannel(v.channelId); } });
  return tag(h('article.vc', { onclick: open }, th, h('div.info', av, h('div.txt', h('h3', v.title), h('p.meta', meta(v))), more)));
}
export function playlistCard(p) {
  return h('article.vc.pl', { onclick: () => app.openPlaylist(p.id) },
    h('div.th', sharpImg(p.thumb, '', { loading: 'lazy', alt: '' }), h('span.plcount', ic('playlist'), p.count || '')),
    h('div.info', h('div.txt', h('h3', p.title), h('p.meta', p.meta || 'Playlist')), h('button.ib.more', { onclick: (e) => e.stopPropagation() }, ic('more'))));
}
export function channelRow(c) {
  const sub = h('button.pill.sub', 'Subscribe');
  app.bindSubscribe && app.bindSubscribe(sub, c.id);
  return h('article.crow', { onclick: () => app.openChannel(c.id) }, avatar(c.thumb || c.avatar, c.name, 'av xl'),
    h('div.txt', h('h3', c.name), h('p.meta', [c.handle, c.subs].filter(Boolean).join(' · ')), c.desc && !/^n\/?a$/i.test(String(c.desc).trim()) && h('p.meta.desc', c.desc)), sub);
}
export function shortCard(s) {
  return h('div.sc', { onclick: () => app.openShorts(s.id, s._list) }, h('img', { src: s.thumb, loading: 'lazy', alt: '', draggable: 'false' }),
    h('div.sc-t', h('b', s.title), h('span', s.views)));
}
export function shortsShelf(it) {
  if (S.settings.hideShorts) return null;
  it.items.forEach((s) => (s._list = it.items));
  return h('section.shelf', h('header', ic('shorts', 'red'), h('h2', it.title || 'Shorts')), h('div.hs', it.items.map(shortCard)));
}
export function chips(list, sel, onPick, o = {}) {
  const row = h('div.chips');
  if (o.explore) row.appendChild(h('button.chip.ico', { 'aria-label': 'Explore', onclick: o.explore }, ic('compass')));
  list.forEach((c) => row.appendChild(h('button.chip' + (c === sel ? '.sel' : ''), { style: o.group ? place(o.group, c) : null, onclick: (e) => { row.querySelectorAll('.chip.sel').forEach((x) => x.classList.remove('sel')); e.currentTarget.classList.add('sel'); onPick(c); } }, c)));
  return row;
}
export function renderItem(it, o = {}) {
  switch (it.type) {
    case 'video': return videoCard(it, o);
    case 'short': return videoCard(it, o);
    case 'shorts': return shortsShelf(it);
    case 'playlist': return playlistCard(it);
    case 'channel': return channelRow(it);
  }
  return null;
}
export const skeletons = (n = 3) => h('div.sks', Array.from({ length: n }, () => h('div.vc.sk', h('div.th'), h('div.info', h('div.av'), h('div.txt', h('div.l1'), h('div.l2'))))));
export function emptyState(title, text, action) {
  return h('div.empty', h('h2', title), text && h('p', text), action && h('button.pill.pri', { onclick: action.onclick }, action.label));
}

// The connection is back: lists still on a page that could not load try again by themselves.
addEventListener('online', () => { for (const wait of [1500, 5000, 12000]) setTimeout(() => document.querySelectorAll('.feed.failed').forEach((el) => el.feed.reset()), wait); });

// A list that is thrown away (its page closed, its tab replaced) must stop watching for its own end, or the watching keeps it in memory.
export const dropFeeds = (el) => el.querySelectorAll('.feed').forEach((f) => f.feed?.stop());

// An endless list: loads a first page, then more as the end comes near.
export class Feed {
  constructor(scroller, opts) {
    this.sc = scroller; this.o = opts; this.el = h('div.feed' + (opts.row ? '.rows' : '')); this.gen = 0;
    this.io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) this.loadMore(); }, { root: scroller, rootMargin: '900px 0px' });
    this.sentinel = h('div.sentinel');
    this.el.feed = this;
  }
  stop() { this.gen++; this.more = null; this.io.disconnect(); }
  async reset() {
    const gen = ++this.gen; this.more = null; this.busy = false; this.failed = false; this.io.disconnect(); this.el.classList.remove('failed');
    this.el.replaceChildren(skeletons(this.o.skeletons || 3));
    try {
      const r = await this.o.load();
      if (gen !== this.gen) return;
      if (!r.items.length && (navigator.onLine === false || this.failed)) throw new Error('No internet connection');
      this.el.replaceChildren(); this.add(r.items); this.more = r.more;
      if (this.o.prepare) setTimeout(() => { if (gen === this.gen) for (const it of r.items.filter((x) => x.type === 'video').slice(0, 2)) engine.prefetchStream(it.id); }, 1500);   // the top videos are the likeliest to be opened
      if (!r.items.length) this.el.appendChild(this.o.empty || emptyState('Nothing here yet'));
    } catch (e) {
      if (gen !== this.gen) return;
      this.failed = true; this.el.classList.add('failed'); this.el.replaceChildren(this.err(e, () => this.reset()));
    }
    this.watch();
  }
  err(e, retry) { const off = navigator.onLine === false || /No internet/.test(String(e && e.message)); return h('div.empty', h('h2', off ? 'You are offline' : 'Something went wrong'), h('p', off ? 'Check your connection and try again.' : String(e && e.message || e).slice(0, 160)), h('button.pill.pri', { onclick: retry }, 'Try again')); }
  add(items) { for (const it of items) { const n = renderItem(it, this.o.card || {}); if (n) this.el.appendChild(n); } }
  watch() { this.sentinel.remove(); if (this.more) { this.el.appendChild(this.sentinel); this.io.observe(this.sentinel); } }
  async loadMore() {
    if (!this.more || this.busy) return; const gen = this.gen; this.busy = true;
    try {
      const r = await (this.o.loadMore ? this.o.loadMore(this.more) : window.api.mMore(this.more));
      if (gen !== this.gen) return;
      this.sentinel.remove(); this.add(r.items); this.more = r.items.length ? r.more : null;
    } catch (e) { this.more = null; }
    this.busy = false; if (gen === this.gen) { this.io.disconnect(); this.watch(); }
  }
}
