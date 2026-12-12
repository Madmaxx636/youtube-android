import { h, ic, debounce } from '../dom.js';
import { app } from '../app.js';
import { S, searches } from '../state.js';
import { page, push, pop } from '../nav.js';
import { Feed, chips } from '../cards.js';
import { menu } from '../overlay.js';

const FILTERS = [['All', ''], ['Videos', 'video'], ['Channels', 'channel'], ['Playlists', 'playlist'], ['Live', 'live'], ['Today', 'today'], ['Under 3 minutes', 'short']];

// The search page: a text box with the recent searches and suggestions under it.
export function openSearch(initial = '') {
  const input = h('input', { type: 'text', placeholder: 'Search YouTube', value: initial, enterkeyhint: 'search', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'true' });
  const clear = h('button.ib.sm', { 'aria-label': 'Clear', onclick: () => { input.value = ''; input.focus(); draw(); } }, ic('close'));
  const mic = h('button.ib.mic', { 'aria-label': 'Voice search', onclick: () => app.toast('Voice search is not available') }, ic('mic'));
  const p = page({ tab: undefined, cls: 'search', hdr: h('div.bar.sbr', h('button.ib', { 'aria-label': 'Back', onclick: () => pop() }, ic('back')), h('div.sfield', input, clear), mic), autoHide: false });
  const list = h('div.sug'); p.body.appendChild(list);
  const go = (q) => { q = q.trim(); if (!q) return; searches.add(q); showResults(q, true); };
  // A long press on a recent search offers to remove it (like the official app).
  const holdToRemove = (el, text) => {
    let t = 0, fired = false;
    const stop = () => clearTimeout(t);
    el.addEventListener('touchstart', () => { fired = false; t = setTimeout(async () => { fired = true; if (await confirmRemove(text)) { searches.remove(text); draw(); } }, 550); }, { passive: true });
    for (const ev of ['touchend', 'touchmove', 'touchcancel']) el.addEventListener(ev, stop, { passive: true });
    el.addEventListener('click', (e) => { if (fired) { e.stopImmediatePropagation(); e.preventDefault(); fired = false; } }, true);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    return el;
  };
  const confirmRemove = (text) => new Promise((res) => {
    menu([{ icon: 'close', label: 'Remove "' + (text.length > 30 ? text.slice(0, 30) + '…' : text) + '" from your history', onclick: () => res(true) }], { onClose: () => setTimeout(() => res(false), 100) });
  });
  const row = (text, kind, q) => (kind === 'recent' ? holdToRemove : (x) => x)(h('div.srow', { onclick: () => go(text) }, ic(kind === 'recent' ? 'history' : 'search'), h('span', text),
    h('button.ib.sm', { 'aria-label': 'Put in the search box', onclick: (e) => { e.stopPropagation(); input.value = text + ' '; input.focus(); draw(); } }, ic('back', 'rot'))), text);
  let seq = 0;
  async function draw() {
    const q = input.value; clear.style.display = q ? '' : 'none'; const my = ++seq;
    if (!q.trim()) { list.replaceChildren(...searches.list().map((s) => row(s, 'recent'))); return; }
    const recent = searches.list().filter((s) => s.toLowerCase().startsWith(q.toLowerCase())).slice(0, 3);
    list.replaceChildren(...recent.map((s) => row(s, 'recent')));
    try { const s = await window.api.suggest(q); if (my !== seq) return; list.replaceChildren(...recent.map((x) => row(x, 'recent')), ...s.filter((x) => !recent.includes(x)).slice(0, 10).map((x) => row(x, 's'))); } catch {}
  }
  const dd = debounce(draw, 120);
  input.addEventListener('input', dd);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { input.blur(); go(input.value); } });
  push(p); draw(); setTimeout(() => { input.focus(); if (initial) input.setSelectionRange(initial.length, initial.length); }, 260);
  return p;
}
export function showResults(q, replaceSearchPage) {
  let filter = '';
  const label = h('span', q);
  const p = page({ tab: undefined, cls: 'results', hdr: null, autoHide: true });
  const hdr = h('header.hdr', h('div.bar.sbr', h('button.ib', { 'aria-label': 'Back', onclick: () => pop() }, ic('back')), h('div.sfield.res', { onclick: () => openSearch(q) }, label), h('button.ib', { 'aria-label': 'Voice search', onclick: () => app.toast('Voice search is not available') }, ic('mic')),
    h('button.ib', { 'aria-label': 'More options', onclick: () => menu([{ icon: 'tune', label: 'Search filters', onclick: () => {} }, { icon: 'cast', label: 'Cast', onclick: () => app.toast('No Cast devices found') }]) }, ic('more'))),
    chips(FILTERS.map((f) => f[0]), 'All', (c) => { filter = FILTERS.find((f) => f[0] === c)[1]; feed.reset(); p.scroller.scrollTop = 0; }));
  p.scroller.insertBefore(hdr, p.body); p.hdr = hdr;
  const feed = new Feed(p.scroller, { load: () => window.api.mSearch(q, filter), skeletons: 3, prepare: true });
  p.body.appendChild(feed.el); feed.reset();
  if (replaceSearchPage) pop();   // the search box page gives way to the results
  push(p);
  return p;
}
