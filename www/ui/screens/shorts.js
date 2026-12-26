// The Shorts tab: one full-screen video at a time, swipe up for the next.
import { h, ic, avatar } from '../dom.js';
import { app } from '../app.js';
import { S, ratings } from '../state.js';
import { page } from '../nav.js';
import * as E from '../engine.js';
import { toast } from '../overlay.js';

let active = null, items = [], more = null, loading = false, p = null, list = null, io = null, wanted = '', loads = 0;
const api = () => window.api;

export function createShorts() {
  p = page({ tab: 'shorts', cls: 'shorts', hdr: null });
  list = h('div.slist'); p.scroller.classList.add('snap'); p.body.appendChild(list);
  p.el.appendChild(h('div.s-top', h('div.grow'), h('button.ib', { 'aria-label': 'Search', onclick: () => app.search('') }, ic('search')), h('button.ib', { 'aria-label': 'More', onclick: () => app.createMenu() }, ic('more'))));
  io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting && e.intersectionRatio > 0.7) activate(+e.target.dataset.i); }, { root: p.scroller, threshold: [0.7] });
  p.onShow = () => { app.closeWatch && app.closeWatch(); if (!items.length) { first(wanted); wanted = ''; } else if (active != null) activate(active, true); };
  p.onHide = () => { E.video.pause(); E.reset(); E.state.id = null; };
  return p;
}
async function first(seed) {
  const mine = ++loads; io.disconnect();
  list.replaceChildren(h('div.empty', 'Loading Shorts…'));
  try { const r = await api().mShorts(seed || undefined); if (mine !== loads) return; items = r.items; more = r.more; list.replaceChildren(); draw(0); } catch (e) { if (mine !== loads) return; list.replaceChildren(h('div.empty', h('h2', 'Shorts are not available'), h('p', e.message), h('button.pill.pri', { onclick: () => first(seed) }, 'Try again'))); }
}
function draw(from) {
  for (let i = from; i < items.length; i++) {
    const s = items[i];
    const el = h('section.short', { dataset: { i } }, h('img.sposter', { src: s.thumb, alt: '' }), h('div.vslot'),
      h('div.srail',
        railBtn(ratings.get(s.id) === 'like' ? 'likeOn' : 'like', 'Like', async (b) => { if (!S.signedIn) return app.signIn('Sign in to like videos.'); const now = ratings.get(s.id) === 'like' ? '' : 'like'; try { await api().rate(s.id, now || 'none'); ratings.set(s.id, now); b.replaceChildren(ic(now ? 'likeOn' : 'like'), h('span', 'Like')); } catch (e) { toast(e.message); } }),
        railBtn('dislike', 'Dislike', async () => { if (!S.signedIn) return app.signIn('Sign in to rate videos.'); try { await api().rate(s.id, 'dislike'); toast('Disliked'); } catch (e) { toast(e.message); } }),
        railBtn('comment', 'Comments', () => app.openComments && app.openComments(s.id)),
        railBtn('share', 'Share', () => { try { window.AndroidBridge.share('https://youtube.com/shorts/' + s.id); } catch {} }),
        railBtn('more', '', () => app.videoMenu(s))),
      info(s),
      h('div.sbar', h('i')));
    bind(el, s);
    el.addEventListener('click', (e) => { if (e.target.closest('.srail,.sinfo')) return; if (E.video.paused) E.video.play().catch(() => {}); else E.video.pause(); el.classList.toggle('paused', E.video.paused); });
    list.appendChild(el); io.observe(el);
  }
}
// The channel and title over the video.
const info = (s) => h('div.sinfo', h('div.sch2', s.channelThumb ? avatar(s.channelThumb, s.channel, 'av s') : null, h('b', s.channel ? (s.channel.startsWith('@') ? s.channel : '@' + s.channel.replace(/\s+/g, '')) : ''), s.channelId ? h('button.pill.sub', 'Subscribe') : null), h('p', s.title));
const bind = (el, s) => { const sub = el.querySelector('.pill.sub'); if (sub) app.bindSubscribe(sub, s.channelId); };
// A Short that came as a bare link learns the rest (channel picture, Subscribe) when you reach it.
async function fill(el, s) {
  if (s.channelId || s.filling) return; s.filling = true;
  try {
    const d = await api().video(s.id);
    Object.assign(s, { title: d.title || s.title, channel: d.channel || s.channel, channelId: d.channelId || '', channelThumb: d.channelThumb || '' });
    el.querySelector('.sinfo')?.replaceWith(info(s)); bind(el, s);
  } catch {}
  s.filling = false;
}
const railBtn = (icon, label, fn) => { const b = h('button.rb', { onclick: (e) => { e.stopPropagation(); fn(b); } }, ic(icon), label && h('span', label)); return b; };
function activate(i, force) {
  if (active === i && !force) return; active = i;
  const s = items[i], el = list.children[i]; if (!s || !el) return;
  fill(el, s);
  const v = E.video; v.pause(); el.querySelector('.vslot').appendChild(v); v.loop = true; v.muted = false; v.classList.add('sv');
  E.open(s.id); E.load(s.id, { quality: '720' });
  for (const nx of [items[i + 1], items[i + 2]]) if (nx) E.prefetchStream(nx.id, '720');   // the next ones are looked up while this one plays
  const bar = el.querySelector('.sbar i'); v.ontimeupdate = () => { if (v.duration) bar.style.width = (v.currentTime / v.duration * 100) + '%'; };
  if (i >= items.length - 3 && more && !loading) { loading = true; api().mMore(more).then((r) => { const n = items.length; items.push(...r.items); more = r.items.length ? r.more : null; draw(n); }).catch(() => (more = null)).finally(() => (loading = false)); }
}
export function openShortById(id) {
  items = []; active = null; wanted = id; app.goShorts && app.goShorts();   // (coming from another tab, onShow loads it)
  if (wanted) { wanted = ''; first(id); }
}
