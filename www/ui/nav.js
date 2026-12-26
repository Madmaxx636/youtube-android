// The frame of the app: pages in a stack per tab, the bottom bar (phone) or rail (tablet), and the back button.
import { place } from './layout.js';
import { h, ic } from './dom.js';
import { S, on, barColors, ensureSubs } from './state.js';
import { app } from './app.js';
import { closeTop } from './overlay.js';
import { dropFeeds } from './cards.js';

const stacks = { home: [], shorts: [], subs: [], you: [] };
const roots = {};           // tab -> function that builds its first page
export let tab = 'home';
let pagesEl, bnav, rail, statusBg;
const TABS = [['home', 'Home', 'home', 'home-o'], ['shorts', 'Shorts', 'shorts', 'shorts-o'], ['create'], ['subs', 'Subscriptions', 'subs', 'subs-o'], ['you', 'You', 'you', 'you-o']];

export function registerRoot(t, fn) { roots[t] = fn; }
export function mount(app_) {
  statusBg = h('div#statusbg');
  pagesEl = h('main#pages');
  bnav = h('nav#bnav');
  rail = h('nav#rail');
  app_.append(pagesEl, statusBg, bnav, rail, h('div#watch'), h('div#layer'), h('div#toasts'));
  drawBars(); on('account', drawBars);
}
function drawBars() {
  for (const bar of [bnav, rail]) {
    bar.replaceChildren(...TABS.map(([id, label, f, o]) => {
      if (id === 'create') return h('button.nv.create', { 'aria-label': 'Create', style: place('tabs', 'create'), onclick: () => app.createMenu() }, ic('plus-o'));
      const icn = id === 'you' && S.account ? h('img.nv-av', { src: S.account.avatar, alt: '' }) : h('span.nvi', ic(f), ic(o));
      return h('button.nv' + (id === tab ? '.on' : ''), { dataset: { tab: id }, style: place('tabs', id), onclick: () => switchTab(id) }, icn, h('span.nl', label));
    }));
  }
  if (rail.firstChild && rail.querySelector('.create')) { rail.insertBefore(rail.querySelector('.create'), rail.firstChild); rail.querySelector('.create').style.order = '-1'; }
}
export function page(opts = {}) {
  const scroller = h('div.scroll'); const hdr = opts.hdr ? h('header.hdr', opts.hdr) : null;
  const body = h('div.body' + (opts.cls ? '.' + opts.cls : ''));
  scroller.append(...[hdr, body].filter(Boolean));
  const el = h('section.page' + (opts.cls ? '.p-' + opts.cls : ''), scroller);
  const p = { el, scroller, hdr, body, tab: opts.tab || tab, ...opts };
  if (hdr && opts.autoHide !== false) autoHide(scroller, hdr);
  if (opts.onRefresh) pullToRefresh(scroller, opts.onRefresh);
  return p;
}
function autoHide(sc, hdr) {
  let last = 0, acc = 0;
  sc.addEventListener('scroll', () => {
    const y = sc.scrollTop, d = y - last; last = y;
    if (y <= 4) { hdr.classList.remove('off'); sc.classList.remove('hoff'); acc = 0; return; }
    acc = (d > 0) === (acc > 0) ? acc + d : d;
    if (acc > 14 && y > hdr.offsetHeight) { hdr.classList.add('off'); sc.classList.add('hoff'); } else if (acc < -10) { hdr.classList.remove('off'); sc.classList.remove('hoff'); }
  }, { passive: true });
}
function pullToRefresh(sc, run) {
  const spin = h('div.ptr', h('div.ring')); sc.parentNode ? sc.parentNode.appendChild(spin) : setTimeout(() => sc.parentNode.appendChild(spin));
  let y0 = null, dy = 0, busy = false;
  sc.addEventListener('touchstart', (e) => { y0 = sc.scrollTop <= 0 && !busy ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  sc.addEventListener('touchmove', (e) => {
    if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0);
    if (sc.scrollTop > 0) { y0 = null; return; }
    const d = Math.min(90, dy * 0.45); spin.style.transform = `translate(-50%, ${d - 40}px)`; spin.style.opacity = Math.min(1, d / 50);
    spin.firstChild.style.transform = `rotate(${dy * 3}deg)`;
  }, { passive: true });
  sc.addEventListener('touchend', async () => {
    if (y0 == null) return; y0 = null;
    if (dy * 0.45 > 56 && !busy) { busy = true; spin.classList.add('spinning'); spin.style.transform = 'translate(-50%, 24px)'; spin.style.opacity = 1; try { await run(); } catch {} spin.classList.remove('spinning'); busy = false; }
    spin.style.transform = 'translate(-50%, -48px)'; spin.style.opacity = 0;
  });
}
const top = (t = tab) => stacks[t][stacks[t].length - 1];
export const current = () => top();
function showPage(p) { p.el.hidden = false; if (p._y != null) p.scroller.scrollTop = p._y; p.onShow && p.onShow(); }
function hidePage(p) { p._y = p.scroller.scrollTop; p.el.hidden = true; p.onHide && p.onHide(); }
export function push(p, t = tab) {
  if (t !== tab) switchTab(t);
  const cur = top(); if (cur) hidePage(cur);
  stacks[tab].push(p); pagesEl.appendChild(p.el); p.el.hidden = false;
  p.el.animate([{ transform: 'translateX(28px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 200, easing: 'cubic-bezier(.2,0,0,1)' });
  p.onShow && p.onShow(); barState();
}
export function pop() {
  const st = stacks[tab]; if (st.length <= 1) return false;
  const p = st.pop(); p.onHide && p.onHide(); p.destroy && p.destroy(); dropFeeds(p.el);
  const el = p.el; el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120 }).onfinish = () => el.remove();
  showPage(top()); barState(); return true;
}
export function switchTab(t) {
  if (t === tab && top()) { const st = stacks[t]; while (st.length > 1) pop(); const p = top(); if (p.scroller.scrollTop > 0) p.scroller.scrollTo({ top: 0, behavior: 'smooth' }); else p.onReselect && p.onReselect(); return; }
  const cur = top(); if (cur) hidePage(cur);
  tab = t;
  if (!stacks[t].length) { const p = roots[t](); stacks[t].push(p); pagesEl.appendChild(p.el); }
  showPage(top()); drawBars(); barState(); app.tabChanged && app.tabChanged(t);
}
function barState() {
  const shorts = tab === 'shorts';
  document.getElementById('app').classList.toggle('on-shorts', shorts);
  barColors(shorts ? '#000000' : null);
}
export function back() {
  if (closeTop()) return true;
  if (app.watchBack && app.watchBack()) return true;
  if (pop()) return true;
  if (tab !== 'home') { switchTab('home'); return true; }
  return false;
}
export function start() { switchTab('home'); if (S.signedIn) ensureSubs(); }
