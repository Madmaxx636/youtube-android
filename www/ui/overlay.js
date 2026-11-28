// Bottom sheets, menus, dialogs and the snackbar.
import { h, ic, sleep } from './dom.js';

const open = [];
const layer = () => document.getElementById('layer');

export function sheet({ title, body, onClose, full = false, cls = '', grab = true, side = false } = {}) {
  const scrim = h('div.scrim');
  const head = title ? h('div.sh-head', h('h2', title), h('button.ib', { 'aria-label': 'Close', onclick: () => close() }, ic('close'))) : null;
  const bodyEl = h('div.sh-body', body);
  const el = h('div.sheet' + (full ? '.full' : '') + (side ? '.side' : '') + (cls ? '.' + cls : ''), grab && h('div.grab'), head, bodyEl);
  const wrap = h('div.overlay', scrim, el);
  let closed = false;
  const entry = { el, body: bodyEl, wrap, close };
  function close() {
    if (closed) return; closed = true;
    const i = open.indexOf(entry); if (i >= 0) open.splice(i, 1);
    wrap.classList.remove('in'); el.style.transform = ''; el.style.transition = '';
    setTimeout(() => wrap.remove(), 260);
    try { onClose && onClose(); } catch (e) { console.error(e); }
  }
  scrim.addEventListener('click', () => close());
  // drag the handle or the title down to dismiss
  let y0 = null, dy = 0, t0 = 0;
  const grabEls = [el.querySelector('.grab'), head].filter(Boolean);
  for (const g of grabEls) {
    g.addEventListener('touchstart', (e) => { y0 = e.touches[0].clientY; dy = 0; t0 = Date.now(); el.style.transition = 'none'; }, { passive: true });
    g.addEventListener('touchmove', (e) => { if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0); el.style.transform = `translateY(${dy}px)`; }, { passive: true });
    g.addEventListener('touchend', () => {
      if (y0 == null) return; y0 = null; el.style.transition = '';
      if (dy > 90 || (dy > 30 && Date.now() - t0 < 220)) close(); else el.style.transform = '';
    });
  }
  layer().appendChild(wrap);
  setTimeout(() => wrap.classList.add('in'), 20);
  open.push(entry);
  return entry;
}
export function closeTop() { const t = open[open.length - 1]; if (!t) return false; t.close(); return true; }
export const anyOpen = () => open.length > 0;

// A list of actions in a sheet: [{ icon, label, sub, onclick, danger, divider }]
export function menu(items, opts = {}) {
  const rows = items.filter(Boolean).map((it) => it.divider ? h('hr') : h('button.row' + (it.danger ? '.danger' : ''), {
    disabled: it.disabled, onclick: () => { s.close(); if (it.onclick) setTimeout(it.onclick, 30); },
  }, it.icon ? ic(it.icon) : h('span.ic-gap'), h('span.lbl', it.label, it.sub && h('small', it.sub)), it.trailing));
  const s = sheet({ title: opts.title, body: h('div.menu', rows), cls: opts.cls, onClose: opts.onClose });
  return s;
}
// Pick one of several values: resolves with the value, or null when dismissed.
export function pick({ title, options, value }) {
  return new Promise((resolve) => {
    let done = false;
    const rows = options.map(([v, label, sub]) => h('button.row.radio' + (v === value ? '.on' : ''), { onclick: () => { done = true; s.close(); resolve(v); } },
      h('span.rd'), h('span.lbl', label, sub && h('small', sub))));
    const s = sheet({ title, body: h('div.menu', rows), onClose: () => { if (!done) resolve(null); } });
  });
}
// A dialog with text and buttons: actions [{ label, value }]; resolves with the pressed button's value (or null).
export function dialog({ title, text, body, actions, input }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; wrap.classList.remove('in'); setTimeout(() => wrap.remove(), 200); const i = open.indexOf(entry); if (i >= 0) open.splice(i, 1); resolve(v); };
    const inp = input ? h('input.dlg-in', { type: 'text', placeholder: input.placeholder || '', value: input.value || '', autocapitalize: 'off', spellcheck: 'false' }) : null;
    const box = h('div.dialog', title && h('h2', title), text && h('p', text), body, inp,
      h('div.dlg-actions', (actions || [{ label: 'OK', value: true }]).map((a) => h('button.tb', { onclick: () => finish(inp && a.value ? inp.value : a.value) }, a.label))));
    const scrim = h('div.scrim', { onclick: () => finish(null) });
    const wrap = h('div.overlay.dlgwrap', scrim, box);
    const entry = { close: () => finish(null), wrap };
    layer().appendChild(wrap); open.push(entry);
    setTimeout(() => wrap.classList.add('in'), 20);
    if (inp) setTimeout(() => inp.focus(), 250);
  });
}
export const confirmDialog = (title, text, yes = 'OK', no = 'Cancel') => dialog({ title, text, actions: [{ label: no, value: false }, { label: yes, value: true }] });

let toastEl = null, toastTimer = 0;
export function toast(msg, o = {}) {
  clearTimeout(toastTimer); if (toastEl) toastEl.remove();
  const el = toastEl = h('div.toast', h('span', msg), o.action && h('button', { onclick: () => { el.remove(); o.onAction && o.onAction(); } }, o.action));
  document.getElementById('toasts').appendChild(el);
  setTimeout(() => el.classList.add('in'), 20);
  toastTimer = setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 260); }, o.ms || 3500);
}
