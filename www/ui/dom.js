// Small helpers: building elements, formatting numbers and times, storage.
import { icon } from './icons.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
export const ic = icon;
export { icon };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const SKIP = new Set([null, undefined, false, true]);
function add(el, kids) {
  for (const k of kids) {
    if (SKIP.has(k)) continue;
    if (Array.isArray(k)) add(el, k);
    else el.appendChild(k.nodeType ? k : document.createTextNode(String(k)));
  }
}
// h('div.card#id', { class: 'x', onclick() {}, style: {…} | '…', dataset: {…}, html: '…' }, ...children)
export function h(sel, props, ...kids) {
  if (props != null && (props.nodeType || typeof props !== 'object' || Array.isArray(props))) { kids.unshift(props); props = null; }
  const m = /^([a-z0-9-]*)((?:[.#][\w-]+)*)$/i.exec(sel);
  const el = document.createElement(m[1] || 'div');
  for (const part of m[2].match(/[.#][\w-]+/g) || []) { if (part[0] === '.') el.classList.add(part.slice(1)); else el.id = part.slice(1); }
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') for (const c of String(v).split(/\s+/)) c && el.classList.add(c);
      else if (k === 'style') { if (typeof v === 'string') el.style.cssText = v; else Object.assign(el.style, v); }
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  add(el, kids);
  return el;
}
export const empty = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

// numbers and times, the way the app writes them
export function fmtDur(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
}
export function parseDur(s) { const p = String(s || '').split(':').map(Number); if (p.some((x) => !Number.isFinite(x))) return 0; return p.reduce((a, x) => a * 60 + x, 0); }
export function fmtCount(n) {
  n = Number(n); if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1000) return String(n);
  const f = (x, u) => { const r = x < 10 ? Math.round(x * 10) / 10 : Math.round(x); return (r >= 1000 ? 1 : r) + (r >= 1000 ? { K: 'M', M: 'B' }[u] || u : u); };
  return n < 1e6 ? f(n / 1e3, 'K') : n < 1e9 ? f(n / 1e6, 'M') : f(n / 1e9, 'B');
}
export const fmtViews = (n) => { const c = fmtCount(n); return c ? c + ' views' : ''; };
export function dateText(s) { try { const d = new Date(s); if (!isNaN(d)) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch {} return String(s || ''); }

// storage for the interface itself (the backend keeps the account and the settings)
export const ls = {
  get(k, d) { try { const v = localStorage.getItem('ui.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ui.' + k, JSON.stringify(v)); } catch {} },
};

// An avatar for a channel with no picture: a coloured circle with the first letter, like a new Google account.
const AV_COLORS = ['#e53935', '#8e24aa', '#3949ab', '#039be5', '#00897b', '#7cb342', '#f4511e', '#6d4c41', '#546e7a', '#d81b60'];
export function initialAvatar(name, cls = 'av') {
  const s = String(name || '?').replace(/^@/, ''); let n = 0; for (const c of s) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return h('div.' + cls.replace(/\s+/g, '.') + '.ini', { style: { background: AV_COLORS[n % AV_COLORS.length] } }, (s[0] || '?').toUpperCase());
}
// Channel pictures that YouTube's lists leave out are looked up (three at once at most) and remembered. A video id can stand in for the channel.
const avCache = ls.get('avatars', {}), avFailed = new Set(), avWait = new Map(), avQueue = []; let avBusy = 0, avT = 0;
const avSave = () => { clearTimeout(avT); avT = setTimeout(() => { const k = Object.keys(avCache); for (const x of k.slice(0, Math.max(0, k.length - 1200))) delete avCache[x]; ls.set('avatars', avCache); }, 2000); };
export function channelLookup(channelId, videoId) {
  const key = /^UC[\w-]{22}$/.test(channelId || '') ? channelId : videoId ? 'v:' + videoId : '';
  if (!key || avFailed.has(key) || !window.api || !window.api.channelAvatar) return Promise.resolve(null);
  const hit = avCache[key]; if (hit) return Promise.resolve(typeof hit === 'string' ? { id: channelId, url: hit } : hit);
  if (!avWait.has(key)) avWait.set(key, new Promise((res) => { avQueue.push([key, channelId, videoId, res]); avPump(); }));
  return avWait.get(key);
}
function avPump() {
  while (avBusy < 3 && avQueue.length) {
    const [key, channelId, videoId, res] = avQueue.shift(); avBusy++;
    window.api.channelAvatar(/^UC[\w-]{22}$/.test(channelId || '') ? channelId : '', videoId).then((r) => {
      if (r && r.url) { avCache[key] = r; avCache[r.id] = r.url; avSave(); } else avFailed.add(key);
      res(r && r.url ? r : null);
    }).catch(() => { avFailed.add(key); res(null); }).finally(() => { avBusy--; avWait.delete(key); avPump(); });
  }
}
export function avatar(url, name, cls = 'av', channelId, videoId) {
  if (!url && channelId && typeof avCache[channelId] === 'string') url = avCache[channelId];
  if (!url && videoId && avCache['v:' + videoId]) url = avCache['v:' + videoId].url;
  if (!url) {
    const ini = initialAvatar(name, cls);
    if (channelId || videoId) channelLookup(channelId, videoId).then((r) => { if (r && ini.parentNode) ini.replaceWith(avatar(r.url, name, cls)); });
    return ini;
  }
  const img = h('img.' + cls.replace(/\s+/g, '.'), { src: url, alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' });
  img.onerror = () => img.replaceWith(initialAvatar(name, cls));
  return img;
}

// Text with links, #tags, @names and clickable times (description and comments): returns a list of nodes.
export function linkify(text) {
  const out = []; const s = String(text || '');
  const re = /(https?:\/\/[^\s<>"']+)|((?:\d{1,2}:)?\d{1,2}:\d{2})(?![\d:])|(#[\p{L}\p{N}_]+)|(@[\w.\-]{2,})/gu;
  let last = 0, m;
  while ((m = re.exec(s))) {
    const prev = s[m.index - 1];
    if (m[2] && prev && /[\w:]/.test(prev)) continue;
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[1]) {
      const url = m[1].replace(/[.,;:!?)\]]+$/, ''); re.lastIndex = m.index + url.length;
      out.push(h('a.lk', { dataset: { url } }, url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 48) + (url.length > 56 ? '…' : '')));
    } else if (m[2]) out.push(h('a.lk', { dataset: { t: String(parseDur(m[2])) } }, m[2]));
    else if (m[3]) out.push(h('a.lk', { dataset: { tag: m[3] } }, m[3]));
    else out.push(h('a.lk', { dataset: { at: m[4] } }, m[4]));
    last = re.lastIndex;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}
