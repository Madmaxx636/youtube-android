import { h, ic } from '../dom.js';
import { app } from '../app.js';
import { S, on } from '../state.js';
import { page } from '../nav.js';
import { Feed, chips } from '../cards.js';

export const logo = () => h('button.logo', { 'aria-label': 'YouTube', onclick: () => app.goHome() },
  h('span.lm', { html: '<svg viewBox="0 0 28 20" width="28" height="20"><rect width="28" height="20" rx="5.5" fill="#f03"/><path d="M11.2 5.6v8.8l7.6-4.4z" fill="#fff"/></svg>' }), h('span.wm', 'YouTube'));

// The bar at the top of Home, Subscriptions and You: logo, cast, notifications, search (and a wide search box on tablets).
export function topBar(o = {}) {
  const bell = h('button.ib.bell', { 'aria-label': 'Notifications', onclick: () => app.openNotifications() }, ic('bell'));
  const wideSearch = h('button.sbox', { onclick: () => app.search('') }, ic('search'), h('span', 'Search'));
  return h('div.bar', o.left || logo(), h('div.grow'), wideSearch, h('div.grow.w'), h('button.ib.musicbtn', { 'aria-label': 'Music mode', onclick: () => app.musicMode() }, ic('music')), h('button.ib', { 'aria-label': 'Cast', onclick: () => app.toast('No Cast devices found') }, ic('cast')), bell,
    h('button.ib.srch', { 'aria-label': 'Search', onclick: () => app.search('') }, ic('search')), o.right);
}
export const CHIPS = ['Music', 'Gaming', 'Live', 'News', 'Podcasts', 'Cooking', 'Technology', 'Sports', 'Movies', 'Comedy', 'Science', 'Travel', 'Fitness', 'Art', 'Cars'];

export function createHome() {
  let chip = 'All';
  const p = page({ tab: 'home', cls: 'home', hdr: null, onRefresh: () => feed.reset() });
  const hdr = h('header.hdr', topBar(), chips(['All', ...CHIPS], 'All', (c) => { chip = c; feed.reset(); p.scroller.scrollTop = 0; }, { explore: () => app.openExplore() }));
  p.scroller.insertBefore(hdr, p.body); p.hdr = hdr;
  const feed = new Feed(p.scroller, { load: () => window.api.mHome(chip === 'All' ? '' : chip), skeletons: 3, prepare: true });
  p.body.appendChild(feed.el);
  feed.reset(); p.feed = feed;
  import('../nav.js').then(() => {});
  let sy = 0; p.scroller.addEventListener('scroll', () => { sy = p.scroller.scrollTop; }, { passive: true });
  p.onReselect = () => feed.reset();
  on('account', () => { if (p.el.isConnected) feed.reset(); });
  return p;
}
