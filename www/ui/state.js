// What the whole interface shares: settings, the signed-in account, the theme, the screen size class, and small local records.
import { ls } from './dom.js';

export const DEFAULTS = {
  theme: 'auto',
  quality: '1080', fps: '0', codec: 'auto', maxBitrate: true, audioLang: 'original', audioCodec: 'auto', maxVideoBitrate: '0', maxAudioBitrate: '0',
  dataSaver: false, dataSaverRes: '480', powerSaver: false, powerRes: '720', prefetchNext: true,
  autoplayMode: 'endless', resume: true, syncHistory: true, pauseHistory: false, watchedAt: '50', rememberSpeed: true, speed: 1, volumeBoost: 0,
  sponsorblock: true, sbc_sponsor: true, sbc_selfpromo: true, sbc_interaction: true, sbc_intro: true, sbc_outro: true, sbc_preview: false, sbc_music_offtopic: false, sbc_filler: false,
  subDefaultOn: false, subLang: 'en', subAllowAuto: true, subSize: 100,
  signinFallback: true, musicMode: false, layout: {}, autoUpdate: true, dearrow: false, showDislikes: true, rememberPerChannel: true, hideShorts: false, searchHistory: true, pip: true, endScreen: true, touchMode: 'on',
};

const listeners = new Map();
export const on = (ev, cb) => { (listeners.get(ev) || listeners.set(ev, new Set()).get(ev)).add(cb); return () => listeners.get(ev)?.delete(cb); };
export const emit = (ev, ...a) => { for (const cb of listeners.get(ev) || []) { try { cb(...a); } catch (e) { console.error(e); } } };

export const S = {
  settings: { ...DEFAULTS },
  account: null,          // { id, name, avatar, channel } of the signed-in account
  accounts: [],
  wide: false,            // 600 dp or wider: navigation rail, grids, two-column pages
  land: false,
  dark: true,
  subIds: new Set(),      // channels you subscribe to (known once the subscriptions list has loaded)
  subsLoaded: false,
  get signedIn() { return !!this.account; },
};

const api = () => window.api;

export async function loadState() {
  try { S.settings = { ...DEFAULTS, ...(await api().getSettings()) }; } catch {}
  await refreshAccount();
  api().onAuth((m) => { if (m && (m.state === 'done' || m.state === 'update')) { setAccounts(m); emit('account'); } });
}
function setAccounts(st) {
  S.accounts = st.accounts || [];
  S.account = S.accounts.find((a) => a.id === st.active) || null;
}
export async function refreshAccount() {
  try { setAccounts(await api().authStatus()); } catch { S.account = null; }
  if (!S.account) { S.subIds = new Set(); S.subsLoaded = false; }
  emit('account');
}
export async function setSetting(k, v) {
  S.settings[k] = v;
  try { await api().setSettings({ [k]: v }); } catch {}
  emit('setting', k, v);
  if (k === 'theme') applyTheme();
}
export const setting = (k) => S.settings[k];

// ---------- theme and screen size ----------
const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
export function applyTheme() {
  const t = S.settings.theme;
  S.dark = t === 'dark' || (t !== 'light' && mqDark.matches);
  document.documentElement.dataset.theme = S.dark ? 'dark' : 'light';
  barColors();
  emit('theme');
}
mqDark.addEventListener?.('change', () => { if (S.settings.theme === 'auto') applyTheme(); });
let barOverride = null;
// The phone's status bar and navigation bar follow the page's colour (the shell does the painting).
export function barColors(override) {
  if (override !== undefined) barOverride = override;
  const bg = barOverride || (S.dark ? '#0f0f0f' : '#ffffff');
  const dark = barOverride ? false : !S.dark;      // "dark icons" only on a light bar (the black Shorts bar needs light ones)
  try { window.AndroidBridge?.setBars?.(bg, dark); } catch {}
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', bg);
}
export function measure() {
  const w = window.innerWidth, hgt = window.innerHeight;
  S.wide = Math.min(w, hgt) >= 600; S.land = w > hgt;   // tablet = smallest side 600 dp or more, like the platform's own rule
  const app = document.getElementById('app');
  if (app) { app.classList.toggle('wide', S.wide); app.classList.toggle('xl', S.wide && w >= 1000); app.classList.toggle('land', S.land); app.classList.toggle('compact', !S.wide); }
  emit('layout');
}
// The shell reports the sizes of the system bars (in CSS pixels) so the page can stay clear of them.
window.__setInsets = (t, r, b, l) => {
  const s = document.documentElement.style;
  s.setProperty('--sat', t + 'px'); s.setProperty('--sar', r + 'px'); s.setProperty('--sab', b + 'px'); s.setProperty('--sal', l + 'px');
};

try { const v = window.AndroidBridge && AndroidBridge.insets && AndroidBridge.insets(); if (v) window.__setInsets(...v.split(',')); } catch {}

// ---------- subscriptions (for the Subscribe buttons) ----------
let subsPromise = null;
export function ensureSubs() {
  if (!S.signedIn) return Promise.resolve();
  if (S.subsLoaded) return Promise.resolve();
  if (!subsPromise) subsPromise = api().meSubs().then((r) => { S.subIds = new Set((r.channels || []).map((c) => c.id)); S.subsLoaded = true; S.subsData = r; emit('subs'); }).catch(() => {}).finally(() => { subsPromise = null; });
  return subsPromise;
}
export const isSubscribed = (id) => S.subIds.has(id);
export async function setSubscribed(id, on) {
  await api().subscribe(id, on);
  if (on) S.subIds.add(id); else S.subIds.delete(id);
  if (S.subsData) { S.subsData = null; S.subsLoaded = true; }
  emit('subs');
}

// ---------- local records: ratings, progress, watch history, recent searches ----------
export const ratings = { get: (id) => (ls.get('ratings', {})[id] || ''), set(id, r) { const m = ls.get('ratings', {}); if (r) m[id] = r; else delete m[id]; ls.set('ratings', m); } };
export const progress = {
  all: () => ls.get('progress', {}),
  get: (id) => ls.get('progress', {})[id] || null,
  set(id, t, pct) { const m = ls.get('progress', {}); m[id] = { t, pct }; const ks = Object.keys(m); if (ks.length > 400) for (const k of ks.slice(0, ks.length - 400)) delete m[k]; ls.set('progress', m); },
};
export const localHistory = {
  list: () => ls.get('history', []),
  add(v) { const l = ls.get('history', []).filter((x) => x.id !== v.id); l.unshift({ id: v.id, title: v.title, channel: v.channel, channelId: v.channelId, thumb: v.thumb || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, duration: v.duration, views: v.views, published: v.published, t: Date.now() }); ls.set('history', l.slice(0, 150)); },
  remove(id) { ls.set('history', ls.get('history', []).filter((x) => x.id !== id)); },
  clear() { ls.set('history', []); },
};
export const searches = {
  list: () => ls.get('searches', []),
  add(q) { if (!S.settings.searchHistory) return; q = String(q).trim(); if (!q) return; ls.set('searches', [q, ...ls.get('searches', []).filter((x) => x !== q)].slice(0, 30)); },
  remove(q) { ls.set('searches', ls.get('searches', []).filter((x) => x !== q)); },
  clear() { ls.set('searches', []); },
};
export const queue = { items: [] };
