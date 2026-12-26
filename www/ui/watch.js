// The watch page: player with controls, details, comments, suggested videos, the mini player and full screen.
import { place } from './layout.js';
import { h, ic, fmtDur, fmtCount, avatar, linkify, clamp } from './dom.js';
import { app } from './app.js';
import { dearrow, dislikes, perChannel } from '../extras.js';
import { S, on, setting, setSetting, ratings, isSubscribed, setSubscribed, ensureSubs, localHistory, progress, queue } from './state.js';
import { sheet, menu, pick, toast } from './overlay.js';
import { newPlaylist } from './screens/lists.js';
import { videoCard, shortsShelf, chips } from './cards.js';
import * as E from './engine.js';
import { downloadVideo, savedInfo, downloading, watchSaved } from './offline.js';

const { video } = E;
let el, wp, wd, ctl, cur = null, info = null, mode = 'closed', fs = false, ctlTimer = 0, ctlOn = true, ctx = null, related = [], seeking = false, nextTimer = 0;
const $ = (s, r = wp) => r.querySelector(s);
const hasApi = () => !!window.api;

export function init() {
  el = document.getElementById('watch');
  wp = h('div.wp', video,
    h('div.cue'), h('div.dbl.l'), h('div.dbl.r'), h('div.perr'), h('div.upnext'),
    h('div.ctl',
      h('div.c-top', h('button.ib.cb', { 'aria-label': 'Minimize', onclick: () => (fs ? exitFs() : minimize()) }, ic('down')), h('div.c-title'), h('div.grow'),
        h('button.auto', { 'aria-label': 'Autoplay', onclick: toggleAuto }, h('span.kn', ic('play'))),
        h('button.ib.cb', { 'aria-label': 'Cast', onclick: () => toast('No Cast devices found') }, ic('cast')),
        h('button.ib.cb.cc', { 'aria-label': 'Captions', onclick: captionsMenu }, ic('cc')),
        h('button.ib.cb', { 'aria-label': 'Settings', onclick: settingsMenu }, ic('settings'))),
      h('div.c-mid', h('button.mb', { 'aria-label': 'Previous', onclick: prev }, ic('prev')), h('button.mb.big.pp', { 'aria-label': 'Play or pause', onclick: toggle }, ic('play')), h('button.mb', { 'aria-label': 'Next', onclick: () => next(true) }, ic('next'))),
      h('div.c-bot', h('span.time', h('b.tn', '0:00'), ' / ', h('span.td', '0:00')), h('div.grow'), h('button.ib.cb.fsb', { 'aria-label': 'Full screen', onclick: () => (fs ? exitFs() : enterFs()) }, ic('fullscreen'))),
      h('div.seek', h('div.trk', h('div.buf'), h('div.pl')), h('div.knob'), h('div.pv', h('img'), h('span')))),
    h('div.thin', h('div.buf'), h('div.pl')));
  const mini = h('div.mini-ui', { onclick: () => expand() }, h('div.mt', h('b'), h('span')),
    h('button.ib', { 'aria-label': 'Play or pause', onclick: (e) => { e.stopPropagation(); toggle(); } }, ic('play')),
    h('button.ib', { 'aria-label': 'Close', onclick: (e) => { e.stopPropagation(); close(); } }, ic('close')), h('div.mbar', h('i')));
  wd = h('div.wd');
  el.append(wp, mini, wd);
  ctl = $('.ctl');
  bindPlayer(); bindGestures();
  app.openComments = (id) => { cur = cur && cur.id === id ? cur : { id }; openComments(); };
  app.openVideo = openVideo; app.watchBack = back; app.openVideoId = (id) => openVideo({ id, title: '', thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` });
  app.watchState = () => ({ mode, fs, id: cur && cur.id });
  window.addEventListener('resize', onResize); onResize();
  on('player:note', (m) => toast(m)); on('player:error', showErr);
}

// ---------- opening, closing, minimising ----------
export function openVideo(v, c) {
  if (!v || !v.id) return;
  ctx = c || null;
  if (cur && cur.id === v.id && mode !== 'closed') { expand(); return; }
  E.flushHistory();
  if (video.parentNode !== wp) { wp.insertBefore(video, wp.firstChild); video.loop = false; video.classList.remove('sv'); video.ontimeupdate = null; }
  cur = { ...v }; info = null; related = []; E.open(v.id); E.state.info = null;
  E.state.noHistory = !!(c && c.noHistory);   // "Play without history": nothing is added here or on YouTube
  if (!E.state.noHistory) localHistory.add(v.saved ? { ...v, saved: false, thumb: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg` } : v);
  mode = 'full'; el.className = 'full'; el.style.cssText = ''; document.getElementById('app').classList.add('watching');
  setMini(false); $('.perr').textContent = ''; $('.upnext').classList.remove('on'); clearTimeout(nextTimer);
  renderShell(); showCtl(true);
  const start = (setting('resume') && progress.get(v.id) && progress.get(v.id).pct < 95) ? progress.get(v.id).t : 0;
  E.state.speed = setting('rememberSpeed') ? (+setting('speed') || 1) : 1;
  E.state.quality = qualityPref(); E.state.qualityFor = v.id;
  E.load(v.id, { quality: qualityPref(), start });
  E.loadSegments(v.id);
  hasApi() && window.api.video(v.id).then((i) => { if (!cur || cur.id !== v.id) return; info = i; E.state.info = i; related = i.related || []; applyChannel(i.channelId); if (!E.state.noHistory) localHistory.add({ ...cur, title: i.title || cur.title, channel: i.channel, channelId: i.channelId, duration: cur.duration });
    Object.assign(cur, { title: i.title || cur.title, channel: i.channel, channelId: i.channelId, channelThumb: i.channelThumb || cur.channelThumb }); renderDetails(); drawTitle();
    const mem = setting('rememberPerChannel') ? perChannel.get(i.channelId) : null;
    if (mem && mem.subs !== undefined) { if (mem.subs !== 'off') { const [lang, a] = mem.subs.split('|'); if ((i.captionTracks || []).some((t) => t.lang === lang && !!t.auto === !!a)) { E.state.capKey = mem.subs; E.loadCaptions(v.id, lang, !!a); } } }
    else if (setting('subDefaultOn') && i.captionTracks && i.captionTracks.length) setCaptions(true);
    if (setting('prefetchNext')) { const n = related.find((x) => !x.isShort); n && window.api.prefetch(n.id).catch(() => {}); n && E.prefetchStream(n.id); }
  }).catch((e) => { console.log('[t] details: ' + (e && e.stack || e)); if (cur && cur.id === v.id && !info && !savedInfo(v.id)) $('.perr').textContent = 'Could not load this video: ' + e.message; });   // (a page problem after the details arrived must not cover a working player)
  if (S.signedIn) ensureSubs().then(() => cur && renderDetails());
}
const qualityPref = () => { const q = String(setting('quality')); return q === '0' ? 'auto' : q; };
const qualityNow = () => (E.state.qualityFor === (cur && cur.id) && E.state.quality) || qualityPref();   // this video's choice, else the saved default
export function minimize() { if (mode !== 'full') return; if (fs) exitFs(); mode = 'mini'; animateTo(1); }
export function expand() { if (mode !== 'mini') return; mode = 'full'; animateTo(0); }
export function close() {
  if (mode === 'closed') return; E.flushHistory(); E.saveProgress(); video.pause(); E.reset(); E.state.id = null; cur = null;
  if (fs) exitFs(); mode = 'closed'; el.className = ''; el.style.cssText = ''; setMini(false); document.getElementById('app').classList.remove('watching'); clearTimeout(nextTimer);
}
function setMini(on) { document.documentElement.style.setProperty('--mini', on ? '56px' : '0px'); }
function geom(p) {
  const W = innerWidth, H = innerHeight, nav = S.wide ? 0 : 56, sab = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sab')) || 0, sat = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat')) || 0;
  const L = S.wide ? 72 : 0, mh = 56, full = W - 0;
  return { W, H, nav, sab, sat, L, mh, ph: Math.min(full * 9 / 16, H * 0.6), mw: S.wide ? 360 : 100 };
}
function applyP(p) {
  if (!el) return; const g = geom(p); el.classList.toggle('dragging', p > 0 && p < 1);
  const top = p * (g.H - g.nav - g.sab - g.mh), full = g.H - g.sab, height = full + (g.mh - full) * p;   // the full player stops above the system buttons
  el.style.top = top + 'px'; el.style.height = height + 'px'; el.style.bottom = 'auto';
  const miniW = S.wide ? 360 : g.W, pw = g.W + (g.W * 0 + (S.wide ? 0 : 100 - g.W)) * p;
  const ph = (g.sat + g.ph) + (g.mh - (g.sat + g.ph)) * p;
  wp.style.width = (S.wide ? g.W : pw) + 'px'; wp.style.height = ph + 'px'; wp.style.paddingTop = (g.sat * (1 - p)) + 'px';
  wd.style.opacity = String(1 - p); el.style.setProperty('--p', p);
}
let animRaf = 0;
function animateTo(target) {
  clearTimeout(animRaf); el.classList.remove('full', 'mini'); const from = parseFloat(el.style.getPropertyValue('--p')) || (target ? 0 : 1); const t0 = performance.now(), D = 220;
  const step = (t) => { const k = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - k, 3); applyP(from + (target - from) * e); if (k < 1) animRaf = setTimeout(() => step(performance.now()), 16); else done(); };
  const done = () => { el.style.cssText = ''; wp.style.cssText = ''; wd.style.opacity = ''; el.className = target ? 'mini' : 'full'; setMini(!!target); if (target) showCtl(false); else showCtl(true); };
  animRaf = setTimeout(() => step(performance.now()), 0);
}
export function back() {
  if (mode === 'closed') return false;
  if (fs) { exitFs(); return true; }
  if (mode === 'full') { minimize(); return true; }
  return false;
}

// ---------- full screen ----------
export function enterFs() {
  if (mode !== 'full' || fs) return; fs = true; el.classList.add('fs'); document.getElementById('app').classList.add('fs-on');
  try { window.AndroidBridge.setImmersive && window.AndroidBridge.setImmersive(true); } catch {}
  try { const vw = video.videoWidth, vh = video.videoHeight; window.AndroidBridge.setOrientation && window.AndroidBridge.setOrientation(vh > vw ? 'portrait' : 'landscape'); } catch {}
  wp.querySelector('.fsb').replaceChildren(ic('fullscreenExit')); drawTitle(); showCtl(true);
}
export function exitFs() {
  if (!fs) return; fs = false; el.classList.remove('fs'); document.getElementById('app').classList.remove('fs-on');
  try { window.AndroidBridge.setImmersive && window.AndroidBridge.setImmersive(false); window.AndroidBridge.setOrientation && window.AndroidBridge.setOrientation('auto'); } catch {}
  wp.querySelector('.fsb').replaceChildren(ic('fullscreen')); drawTitle();
}
function onResize() {
  if (!el || window.__inPip || Date.now() - (window.__pipEnd || 0) < 1000) return;   // the small floating window is not a landscape phone
  if (mode === 'full' && !S.wide) { if (S.land && !fs) enterFs(); else if (!S.land && fs) exitFs(); }
}

// ---------- controls ----------
function showCtl(on) {
  ctlOn = on; wp.classList.toggle('ctl-on', on); clearTimeout(ctlTimer);
  if (on && !video.paused && !seeking) ctlTimer = setTimeout(() => showCtl(false), 3200);
}
function toggle() { if (video.paused) video.play().catch(() => {}); else video.pause(); showCtl(true); }
function toggleAuto() { const m = setting('autoplayMode') === 'off' ? 'endless' : 'off'; setSetting('autoplayMode', m); drawAuto(); toast('Autoplay is ' + (m === 'off' ? 'off' : 'on')); }
function drawAuto() { const a = $('.auto'); a.classList.toggle('on', setting('autoplayMode') !== 'off'); a.querySelector('.kn').replaceChildren(ic(setting('autoplayMode') !== 'off' ? 'play' : 'pause')); }
function drawTitle() { const t = $('.c-title'); t.textContent = fs && cur ? cur.title : ''; const m = el.querySelector('.mini-ui'); m.querySelector('b').textContent = cur ? cur.title : ''; m.querySelector('span').textContent = cur ? (cur.channel || '') : ''; }
function showErr(msg) { $('.perr').innerHTML = ''; $('.perr').append(h('div', msg), h('button.pill', { onclick: () => { $('.perr').textContent = ''; E.load(cur.id, { quality: qualityPref(), start: video.currentTime }); } }, 'Retry')); }
function bindPlayer() {
  const tn = $('.tn'), td = $('.td'), pl = $('.seek .pl'), bf = $('.seek .buf'), kn = $('.knob'), tpl = $('.thin .pl'), tbf = $('.thin .buf'), mbar = el.querySelector('.mbar i'), cue = $('.cue');
  const pp = () => { const ic1 = ic(video.paused ? 'play' : 'pause'); $('.pp').replaceChildren(ic(video.paused ? 'play' : 'pause')); el.querySelectorAll('.mini-ui .ib')[0].replaceChildren(ic1.cloneNode(true)); try { window.AndroidBridge.keepAwake && window.AndroidBridge.keepAwake(!video.paused); } catch {} };
  let diskAhead = 0;
  setInterval(() => { if (document.hidden || mode === 'closed') return; try { diskAhead = video.currentSrc && window.AndroidBridge.mediaAhead ? window.AndroidBridge.mediaAhead(video.currentSrc) : 0; } catch { diskAhead = 0; } }, 1000);
  const tick = () => {
    const d = video.duration || 0, t = video.currentTime || 0, p = d ? t / d * 100 : 0;
    if (!seeking) { tn.textContent = fmtDur(t); pl.style.width = p + '%'; kn.style.left = p + '%'; }
    td.textContent = fmtDur(d); tpl.style.width = p + '%'; mbar.style.width = p + '%';
    // what WebView holds (about 40 seconds at most) or what the app has already on disk ahead of the player, whichever reaches further
    let be = 0; const b = video.buffered; for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 1) be = Math.max(be, b.end(i));
    if (diskAhead > 0) be = Math.max(be, t + diskAhead);
    if (d && be) { const e = Math.min(100, be / d * 100); bf.style.width = e + '%'; tbf.style.width = e + '%'; }
    cue.textContent = E.cueAt(t); cue.style.display = cue.textContent ? '' : 'none';
  };
  video.addEventListener('timeupdate', tick); video.addEventListener('progress', tick); video.addEventListener('durationchange', tick);
  video.addEventListener('play', () => { pp(); showCtl(true); }); video.addEventListener('pause', () => { pp(); showCtl(true); });
  video.addEventListener('waiting', () => wp.classList.add('buffering')); video.addEventListener('playing', () => { wp.classList.remove('buffering'); $('.perr').textContent = ''; });
  video.addEventListener('canplay', () => wp.classList.remove('buffering'));
  video.addEventListener('ended', onEnded); drawAuto(); pp();
  // the seek bar
  const bar = $('.seek'), pv = $('.pv'), pvImg = pv.querySelector('img');
  const at = (e) => { const r = bar.getBoundingClientRect(); return clamp(((e.touches ? e.touches[0].clientX : e.clientX) - r.left) / r.width, 0, 1); };
  const move = (e) => {
    const f = at(e), d = video.duration || 0; pl.style.width = f * 100 + '%'; kn.style.left = f * 100 + '%'; tn.textContent = fmtDur(f * d);
    pv.style.left = clamp(f * 100, 12, 88) + '%'; pv.querySelector('span').textContent = fmtDur(f * d) + chapterAt(f * d); drawStory(pvImg, f * d); e.preventDefault();
  };
  bar.addEventListener('touchstart', (e) => { seeking = true; wp.classList.add('scrub'); move(e); e.stopPropagation(); }, { passive: false });
  bar.addEventListener('touchmove', (e) => { if (seeking) move(e); e.stopPropagation(); }, { passive: false });
  bar.addEventListener('touchend', (e) => { if (!seeking) return; const f = parseFloat(pl.style.width) / 100; seeking = false; wp.classList.remove('scrub'); if (video.duration) video.currentTime = f * video.duration; showCtl(true); e.stopPropagation(); });
  bar.addEventListener('mousedown', (e) => { seeking = true; wp.classList.add('scrub'); move(e); const mv = (ev) => move(ev), up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); const f = parseFloat(pl.style.width) / 100; seeking = false; wp.classList.remove('scrub'); if (video.duration) video.currentTime = f * video.duration; showCtl(true); }; addEventListener('mousemove', mv); addEventListener('mouseup', up); });
}
const chapterAt = (t) => { const c = info && info.chapters; if (!c || !c.length) return ''; let k = null; for (const x of c) if (x.t <= t) k = x; return k ? '  ·  ' + k.title : ''; };
function drawStory(img, t) {
  const s = info && info.storyboard; if (!s) { img.style.display = 'none'; return; }
  const per = s.cols * s.rows, idx = Math.min(s.count - 1, Math.floor(t / (s.interval / 1000 || 1))); const sheetN = Math.floor(idx / per), k = idx % per;
  const url = s.url.replace('$L', '2').replace('$N', 'M' + sheetN).replace('$M', String(sheetN)).replace('M$M', 'M' + sheetN);
  img.style.display = ''; img.style.width = s.w + 'px'; img.style.height = s.h + 'px'; img.parentNode.style.setProperty('--w', s.w + 'px');
  img.style.objectFit = 'none'; img.style.objectPosition = `-${(k % s.cols) * s.w}px -${Math.floor(k / s.cols) * s.h}px`;
  if (img.dataset.u !== url) { img.dataset.u = url; img.src = url; img.style.width = s.w + 'px'; img.style.height = s.h + 'px'; }
}
function bindGestures() {
  let tapT = 0, tapX = 0, tapTimer = 0, y0 = null, x0 = 0, dy = 0, dragging = false, startP = 0;
  wp.addEventListener('touchstart', (e) => { if (e.target.closest('button,.seek')) { y0 = null; return; } y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; dy = 0; dragging = false; }, { passive: true });
  wp.addEventListener('touchmove', (e) => {
    if (y0 == null || fs || mode !== 'full') return; dy = e.touches[0].clientY - y0;
    if (!dragging && dy > 12 && Math.abs(dy) > Math.abs(e.touches[0].clientX - x0)) { dragging = true; clearTimeout(animRaf); el.classList.remove('full'); }
    if (dragging) applyP(clamp(dy / (innerHeight * 0.55), 0, 1));
  }, { passive: true });
  wp.addEventListener('touchend', () => {
    if (!dragging) return; dragging = false; const p = parseFloat(el.style.getPropertyValue('--p')) || 0;
    if (p > 0.18) { mode = 'mini'; animateTo(1); } else { animateTo(0); }
    y0 = null; tapT = 0;
  });
  wp.addEventListener('click', (e) => {
    if (e.target.closest('button,.seek,.perr,.upnext')) return;
    const now = Date.now(), r = wp.getBoundingClientRect(), x = (e.clientX - r.left) / r.width;
    if (now - tapT < 320 && Math.abs(x - tapX) < 0.3 && (x < 0.4 || x > 0.6)) { clearTimeout(tapTimer); tapT = 0; skip(x < 0.5 ? -10 : 10); return; }
    tapT = now; tapX = x; clearTimeout(tapTimer); tapTimer = setTimeout(() => { if (ctlOn && !video.paused) showCtl(false); else showCtl(true); }, 280);
  });
}
function skip(s) {
  video.currentTime = clamp(video.currentTime + s, 0, video.duration || 1e9);
  const d = wp.querySelector(s < 0 ? '.dbl.l' : '.dbl.r'); d.textContent = Math.abs(s) + ' seconds'; d.classList.remove('go'); void d.offsetWidth; d.classList.add('go');
}
const prev = () => {
  if (video.currentTime > 5) { video.currentTime = 0; return; }
  const i = ctx && ctx.list && cur ? ctx.list.findIndex((x) => x.id === cur.id) : -1;
  if (i > 0) openVideo(ctx.list[i - 1], ctx); else toast('No previous video');
};

// ---------- next video ----------
function nextVideo() {
  if (queue.items.length) return { v: queue.items[0], kind: 'queue' };
  if (ctx && ctx.list) { const i = ctx.list.findIndex((x) => x.id === (cur && cur.id)); if (i >= 0 && ctx.list[i + 1]) return { v: ctx.list[i + 1], kind: 'list' }; }
  const r = related.find((x) => x.id !== (cur && cur.id) && !x.isShort); return r ? { v: r, kind: 'related' } : null;
}
function next(manual) {
  const n = nextVideo(); if (!n) { if (manual) toast('Nothing to play next'); return; }
  if (n.kind === 'queue') queue.items.shift();
  openVideo(n.v, n.kind === 'related' ? null : ctx);
}
function onEnded() {
  if (mode === 'closed') return;   // music mode plays through the same player: no video to follow up
  const n = nextVideo(); const mode_ = setting('autoplayMode');
  if (!n || mode_ === 'off' || (mode_ === 'queue' && n.kind === 'related')) { showCtl(true); return; }
  if (mode === 'mini' || !setting('endScreen')) { next(); return; }
  const box = $('.upnext'); let n_ = 5;
  const draw = () => box.replaceChildren(h('div.un-in', h('span', 'Up next in ' + n_), h('b', n.v.title), h('div.un-b', h('button.pill', { onclick: () => { clearTimeout(nextTimer); box.classList.remove('on'); } }, 'Cancel'), h('button.pill.pri', { onclick: () => { clearTimeout(nextTimer); box.classList.remove('on'); next(); } }, 'Play now'))));
  box.classList.add('on'); draw();
  const tickDown = () => { n_--; if (n_ <= 0) { box.classList.remove('on'); next(); } else { draw(); nextTimer = setTimeout(tickDown, 1000); } };
  nextTimer = setTimeout(tickDown, 1000);
}

// ---------- menus: quality, speed, captions ----------
async function settingsMenu() {
  const q = qualityNow(), cap = E.state.cues.length ? 'On' : 'Off';
  menu([
    { icon: 'tune', label: 'Quality', sub: q === 'auto' ? 'Auto (highest)' : q + 'p', onclick: qualityMenu },
    { icon: 'cc', label: 'Captions', sub: cap, onclick: captionsMenu },
    { icon: 'speed', label: 'Playback speed', sub: (E.state.speed === 1 ? 'Normal' : E.state.speed + '×'), onclick: speedMenu },
    { icon: 'volume', label: 'Volume boost', sub: +setting('volumeBoost') ? '+' + setting('volumeBoost') + ' dB' : 'Off', onclick: boostMenu },
    { icon: 'repeat', label: 'Loop video', sub: video.loop ? 'On' : 'Off', onclick: () => { video.loop = !video.loop; toast('Loop ' + (video.loop ? 'on' : 'off')); } },
    { icon: 'settings', label: 'Additional settings', onclick: () => app.openSettings && app.openSettings() },
  ], { cls: 'psheet' });
}
async function boostMenu() {
  const v = await pick({ title: 'Volume boost', value: +setting('volumeBoost') || 0, options: [[0, 'Off'], [3, '+3 dB'], [6, '+6 dB'], [9, '+9 dB'], [12, '+12 dB']] });
  if (v !== null) E.setBoost(v);
}
async function qualityMenu() {
  const v = await pick({ title: 'Quality for this video', value: qualityNow(), options: [['auto', 'Highest available (can stutter on phones)'], ['2160', '2160p (4K: heavy for a phone)'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p'], ['240', '240p'], ['144', '144p']] });
  if (!v) return; E.state.quality = v; E.state.qualityFor = cur.id;   // for this video only: the default is changed in Settings
  toast('Quality: ' + (v === 'auto' ? 'highest available' : v + 'p')); E.load(cur.id, { quality: v, start: video.currentTime });
}
// The speed last chosen for this channel (adapted from SmartTube).
function applyChannel(ch) { const m = setting('rememberPerChannel') ? perChannel.get(ch) : null; if (m && m.speed) { E.state.speed = m.speed; video.playbackRate = m.speed; } }
async function speedMenu() {
  const v = await pick({ title: 'Playback speed', value: E.state.speed, options: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((x) => [x, x === 1 ? 'Normal' : x + '×']) });
  if (v) { E.setSpeed(v); if (setting('rememberPerChannel') && cur) perChannel.set(cur.channelId, { speed: v }); }
}
async function captionsMenu() {
  const tracks = (info && info.captionTracks) || [];
  if (!tracks.length) return toast('Captions are not available for this video');
  const opts = [['off', 'Off'], ...tracks.map((t) => [t.lang + (t.auto ? '|a' : ''), t.name])];
  const v = await pick({ title: 'Captions', value: E.state.cues.length ? E.state.capKey : 'off', options: opts });
  if (!v) return;
  if (setting('rememberPerChannel') && cur) perChannel.set(cur.channelId, { subs: v });
  if (v === 'off') { E.state.cues = []; E.state.capKey = 'off'; return; }
  const [lang, a] = v.split('|'); E.state.capKey = v; E.loadCaptions(cur.id, lang, !!a);
}
function setCaptions(on) { if (!on || !info) return; const t = (info.captionTracks || []); const want = setting('subLang') || 'en'; const k = t.find((x) => x.lang.startsWith(want) && !x.auto) || (setting('subAllowAuto') && t.find((x) => x.lang.startsWith(want))); if (k) { E.state.capKey = k.lang + (k.auto ? '|a' : ''); E.loadCaptions(cur.id, k.lang, k.auto); } }

// ---------- the page below the player ----------
function renderShell() {
  wd.replaceChildren(h('div.w-main', h('div.w-title', h('h1', cur.title || ' ')), h('div.w-sub', cur.views || ' '),
    h('div.w-ch', avatar(cur.channelThumb, cur.channel, 'av', cur.channelId), h('div.w-chn', { onclick: () => cur && cur.channelId && app.openChannel(cur.channelId) }, h('b', cur.channel || ' '), h('span', ' ')))));
  wd.scrollTop = 0; drawTitle();
}
const num = (n) => (n == null || n === '' ? '' : typeof n === 'number' || /^\d+$/.test(String(n)) ? fmtCount(+n) : String(n));
// The Download button says where this video's download stands.
function paintDl(b) {
  const id = cur && cur.id, done = !!savedInfo(id), pct = downloading()[id];
  b.replaceChildren(ic(done ? 'downloadDone' : 'download'), h('span', done ? 'Downloaded' : pct != null ? pct + '%' : 'Download'));
  return b;
}
watchSaved((id) => { const b = cur && cur.id === id && wd && wd.querySelector('.act.dl'); if (b) paintDl(b); });
// The upload date as YouTube sets it out: day and month large, the year under it ("Nov 10" over "2014").
function dateStat(date) {
  const m = /(\d{1,2} [^\s,]+|[^\s,]+ \d{1,2}),? (\d{4})$/.exec(date || '');   // ("Streamed live on Jul 12, 2022" shows its date too)
  return h('div', h('b', m ? m[1] : date || '—'), h('span', m ? m[2] : ''));
}
function renderDetails() {
  if (!info || !cur) return;
  const likes = num(info.likes), views = info.views ? fmtCount(+info.views) + ' views' : cur.views;
  const tags = (String(info.description || '').match(/#[\p{L}\p{N}_]+/gu) || []).slice(0, 3).join(' ');
  const mine = ratings.get(cur.id);
  const subBtn = h('button.sub'); bindSubscribe(subBtn, info.channelId || cur.channelId);
  const actions = h('div.actions',
    h('div.seg', { style: place('acts', 'like') }, h('button.act' + (mine === 'like' ? '.on' : ''), { onclick: () => rate('like') }, ic(mine === 'like' ? 'likeOn' : 'like'), likes ? h('span', likes) : null), h('button.act.dis' + (mine === 'dislike' ? '.on' : ''), { 'aria-label': 'Dislike', onclick: () => rate('dislike') }, ic(mine === 'dislike' ? 'dislikeOn' : 'dislike'), h('span.dcount'))),
    h('button.act', { style: place('acts', 'share'), onclick: share }, ic('share'), h('span', 'Share')),
    paintDl(h('button.act.dl', { style: place('acts', 'download'), onclick: () => downloadVideo({ ...cur, title: info.title || cur.title, channel: info.channel || cur.channel }) })),
    h('button.act', { style: place('acts', 'save'), onclick: () => saveMenu(cur) }, ic('save'), h('span', 'Save')),
    h('button.act', { style: place('acts', 'clip'), onclick: () => toast('Clips are not available in this app') }, ic('clip'), h('span', 'Clip')));
  const main = [
    h('div.w-title', { onclick: openDescription }, h('h1', info.title || cur.title)),
    h('div.w-sub', { onclick: openDescription }, [views, info.published || info.relative || cur.published].filter(Boolean).join('  '), tags ? '  ' + tags : '', h('b', '  …more')),
    h('div.w-ch', { }, avatar(info.channelThumb || cur.channelThumb, info.channel || cur.channel, 'av', info.channelId || cur.channelId), h('div.w-chn', { onclick: () => app.openChannel(info.channelId || cur.channelId) }, h('b', info.channel || cur.channel), h('span', info.subs || ' ')), subBtn),
    actions, playlistTeaser(), chatTeaser(), commentsTeaser()];
  wd.replaceChildren(h('div.w-main', ...main), relatedBlock());   // the suggestions sit beside the rest on a wide screen
  extraInfo(cur.id);
}
function extraInfo(id) {
  if (setting('showDislikes')) dislikes(id).then((n) => { const el2 = wd.querySelector('.dcount'); if (el2 && cur && cur.id === id && n != null) el2.textContent = fmtCount(n); });
  if (setting('dearrow')) dearrow(id).then((r) => { const t = wd.querySelector('.w-title h1'); if (r && r.title && t && cur && cur.id === id) t.textContent = r.title; });
}
let relatedWatch = null;   // loads more suggestions near the end of the list; one at a time, or each old list stays in memory
function relatedBlock() {
  const box = h('div.rel');
  const list = h('div.rel-list' + (S.wide ? '.rows' : ''));
  const draw = (f) => {
    list.replaceChildren(); let n = 0;
    const shorts = related.filter((x) => x.isShort); let shelf = false;
    for (const v of related) {
      if (f === 'ch' && v.channelId !== info.channelId) continue;
      if (v.isShort) { if (!shelf && shorts.length > 1 && f === 'all') { shelf = true; const s = shortsShelf({ title: 'Shorts', items: shorts }); s && list.appendChild(s); } continue; }
      list.appendChild(videoCard(v, { variant: S.wide ? 'row' : undefined, ctx: { list: related } })); if (++n > 80) break;
    }
  };
  draw('all');
  box.append(chips(['All', 'From ' + (info.channel || 'channel'), 'Related'], 'All', (c) => draw(c.startsWith('From') ? 'ch' : 'all')), list);
  const sentinel = h('div.sentinel'); box.appendChild(sentinel); let busy = false, done = false;
  relatedWatch?.disconnect();
  const io = relatedWatch = new IntersectionObserver(async (e) => { if (!e.some((x) => x.isIntersecting) || busy || done || !cur) return; busy = true; try { const r = await window.api.relatedMore(cur.id); if (r.done || !r.videos.length) done = true; else { const seen = new Set(related.map((x) => x.id)); const fresh = r.videos.filter((x) => !seen.has(x.id)); if (!fresh.length) done = true; related.push(...fresh); draw('all'); } } catch { done = true; } busy = false; }, { root: wd, rootMargin: '600px' });
  setTimeout(() => { if (relatedWatch === io) io.observe(sentinel); }, 50);
  return box;
}
function drawSubscribe(btn) {
  const on_ = isSubscribed(btn.dataset.sub); btn.className = 'pill sub' + (on_ ? ' on' : ''); btn.replaceChildren(...(on_ ? [ic('bellOn'), 'Subscribed', ic('down')] : ['Subscribe']));
}
// One listener for every Subscribe button on screen: a listener per button would keep each page it was on in memory.
on('subs', () => document.querySelectorAll('button[data-sub]').forEach(drawSubscribe));
export function bindSubscribe(btn, channelId) {
  btn.dataset.sub = channelId || '';
  drawSubscribe(btn);
  btn.onclick = async (e) => {
    e.stopPropagation();
    if (!S.signedIn) return app.signIn('Sign in to subscribe to channels.');
    try { await setSubscribed(channelId, !isSubscribed(channelId)); drawSubscribe(btn); toast(isSubscribed(channelId) ? 'Subscribed' : 'Unsubscribed'); } catch (err) { toast('Could not change the subscription: ' + err.message); }
  };
}
app.bindSubscribe = bindSubscribe;
async function rate(kind) {
  if (!S.signedIn) return app.signIn('Sign in to like or dislike videos.');
  const now = ratings.get(cur.id) === kind ? '' : kind;
  try { await window.api.rate(cur.id, now || 'none'); } catch (e) { return toast('Rating failed: ' + e.message); }
  ratings.set(cur.id, now); renderDetails();
}
function share() { const url = 'https://youtu.be/' + cur.id; try { window.AndroidBridge.share ? window.AndroidBridge.share(url) : window.AndroidBridge.copy(url); } catch {} }
export function saveMenu(v) {
  const rows = [{ icon: 'clock', label: 'Watch later', onclick: async () => { if (!S.signedIn) return app.signIn('Sign in to save videos.'); try { await window.api.addToPlaylist('WL', v.id); toast('Saved to Watch later'); } catch (e) { toast('Could not save: ' + e.message); } } }];
  rows.push({ icon: 'queue', label: 'Add to queue', onclick: () => { queue.items.push(v); toast('Added to queue'); } });
  rows.push({ icon: 'playlist', label: 'Save to playlist', onclick: () => savePlaylist(v) });
  menu(rows, { title: 'Save video to…' });
}
async function savePlaylist(v) {
  if (!S.signedIn) return app.signIn('Sign in to save videos to playlists.');
  let lists = []; try { lists = await window.api.mePlaylists(); } catch (e) { return toast(e.message); }
  menu([{ icon: 'plus', label: 'New playlist', onclick: () => newPlaylist(v) }, ...lists.map((p) => ({ icon: 'playlist', label: p.title, onclick: async () => { try { await window.api.addToPlaylist(p.id, v.id); toast('Saved to ' + p.title); } catch (e) { toast('Could not save: ' + e.message); } } }))], { title: 'Save to playlist' });
}

// ---------- description ----------
function openDescription() {
  if (!info) return;
  const body = h('div.desc',
    h('h1', info.title),
    h('div.d-ch', avatar(info.channelThumb, info.channel, 'av', info.channelId), h('div', h('b', info.channel), h('span', info.subs || ''))),
    h('div.d-stats', h('div', h('b', num(info.likes) || '—'), h('span', 'Likes')), h('div', h('b', info.views ? fmtCount(+info.views) : String(cur.views || '').replace(/\s*views?$/i, '') || '—'), h('span', 'Views')), dateStat(info.published || info.relative)),
    info.chapters && info.chapters.length ? h('div.d-chap', h('h3', 'Chapters'), info.chapters.map((c) => h('button.chap', { onclick: () => { video.currentTime = c.t; s.close(); } }, h('b', fmtDur(c.t)), h('span', c.title)))) : null,
    (info.captionTracks || []).length ? h('button.pill.d-tr', { onclick: () => { s.close(); setTimeout(openTranscript, 60); } }, ic('cc'), 'Show transcript') : null,
    h('div.d-text', linkify(info.description || 'No description.')));
  body.addEventListener('click', linkClick);
  const s = sheet({ title: 'Description', body, full: true });
}
// The transcript: the captions as a list. The current line is marked, and a tap jumps to it.
function openTranscript(key) {
  const tracks = (info && info.captionTracks) || []; if (!tracks.length || !cur) return;
  const want = setting('subLang') || 'en', id = cur.id;
  const track = tracks.find((t) => t.lang + (t.auto ? '|a' : '') === key) || tracks.find((t) => t.lang.startsWith(want) && !t.auto) || tracks.find((t) => t.lang.startsWith(want)) || tracks[0];
  const list = h('div.tr-list', h('div.tr-note', 'Loading…'));
  const lang = tracks.length > 1 ? h('button.chip', { onclick: async () => { const v = await pick({ title: 'Transcript language', value: track.lang + (track.auto ? '|a' : ''), options: tracks.map((t) => [t.lang + (t.auto ? '|a' : ''), t.name]) }); if (v) { s.close(); setTimeout(() => openTranscript(v), 60); } } }, track.name) : null;
  let cues = [], rows = [], at = -1, closed = false;
  const follow = () => {
    if (!cur || cur.id !== id) return;
    let i = -1; while (i + 1 < cues.length && cues[i + 1].a <= video.currentTime + 0.2) i++;
    if (i === at) return;
    rows[at]?.classList.remove('on'); at = i; rows[i]?.classList.add('on'); rows[i]?.scrollIntoView({ block: 'center' });
  };
  const s = sheet({ title: 'Transcript', body: h('div', lang && h('div.tr-lang', lang), list), cls: 'csheet', onClose: () => { closed = true; video.removeEventListener('timeupdate', follow); } });
  window.api.subsGet(id, track.lang, !!track.auto).then((vtt) => {
    // automatic captions roll: a line shown again under the next one is listed only once
    let prev = []; cues = [];
    for (const c of E.parseVtt(vtt)) { const lines = c.t.split('\n').map((l) => l.trim()).filter(Boolean), fresh = lines.filter((l) => !prev.includes(l)); prev = lines; if (fresh.length) cues.push({ a: c.a, t: fresh.join(' ') }); }
    rows = cues.map((c) => h('button.tr-row', { onclick: () => { video.currentTime = c.a; video.play().catch(() => {}); } }, h('b', fmtDur(Math.floor(c.a))), h('span', c.t)));
    list.replaceChildren(...(rows.length ? rows : [h('div.tr-note', 'The transcript is empty.')]));
    if (!closed) { video.addEventListener('timeupdate', follow); follow(); }
  }, (e) => list.replaceChildren(h('div.tr-note', 'Could not load the transcript: ' + e.message)));
}
function linkClick(e) {
  const a = e.target.closest('a.lk'); if (!a) return;
  if (a.dataset.t) { video.currentTime = +a.dataset.t; video.play().catch(() => {}); }
  else if (a.dataset.url) { const m = /(?:youtu\.be\/|v=)([\w-]{11})/.exec(a.dataset.url); if (m) app.openVideoId(m[1]); else try { window.AndroidBridge.openExternal(a.dataset.url); } catch {} }
  else if (a.dataset.tag) { app.search(a.dataset.tag); }
}

// ---------- playlist you are playing from ----------
function playlistTeaser() {
  const list = ctx && ctx.list; if (!list || list.length < 2 || !cur) return null;
  const i = list.findIndex((x) => x.id === cur.id); if (i < 0) return null;
  const nx = list[i + 1];
  return h('button.cteaser.plt', { onclick: openPlaylistSheet },
    h('div.ct-h', h('b', ctx.title || 'Playlist'), h('span.cnt', (i + 1) + ' / ' + list.length), h('div.grow'), ic('expand')),
    h('div.ct-b', h('span', nx ? 'Next: ' + nx.title : 'Last video in the playlist')));
}
function openPlaylistSheet() {
  const list = ctx.list, i = list.findIndex((x) => x.id === cur.id);
  const rows = list.map((v, k) => h('button.plrow' + (k === i ? '.cur' : ''), { onclick: () => { sh.close(); if (k !== i) openVideo(v, ctx); } },
    h('span.pn', k === i ? ic('play') : String(k + 1)), h('img', { src: v.thumb || `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`, loading: 'lazy', alt: '' }), h('span.pt', h('b', v.title), h('small', v.channel || ''))));
  const sh = sheet({ title: (ctx.title || 'Playlist') + '  ·  ' + (i + 1) + ' / ' + list.length, body: h('div.pl-sheet', rows), full: true });
  setTimeout(() => { const c = sh.body.querySelector('.cur'); if (c) c.scrollIntoView({ block: 'center' }); }, 60);
}

// ---------- live chat (read only) ----------
function chatTeaser() {
  if (!info || !info.hasChat) return null;
  return h('button.cteaser', { onclick: openChat }, h('div.ct-h', h('b', 'Live chat'), h('div.grow'), ic('expand')), h('div.ct-b', h('span', 'Tap to read the chat')));
}
function chatRow(m) {
  const img = h('img.av.s', { src: m.avatar, alt: '', loading: 'lazy' });
  const text = h('span', m.parts.map((p) => (p.img ? h('img.emj', { src: p.img, alt: p.alt }) : p.text)));
  return h('div.chat-row.' + m.kind + (m.owner ? '.own' : '') + (m.mod ? '.mod' : ''), img, h('div', h('b', m.name + (m.amount ? ' · ' + m.amount : '')), text));
}
function openChat() {
  const id = cur.id, list = h('div.chatlist');
  let token = null, timer = 0, closed = false, stick = true;
  list.appendChild(h('div.empty', 'Loading chat…'));
  const sh = sheet({ title: 'Live chat', body: list, cls: 'csheet', onClose: () => { closed = true; clearTimeout(timer); if (token) window.api.chatClose(token).catch(() => {}); } });
  const box = sh.body;
  box.addEventListener('scroll', () => { stick = box.scrollHeight - box.scrollTop - box.clientHeight < 60; });
  const poll = async () => {
    const r = await window.api.chatRead(token).catch(() => null);
    if (closed) return;
    if (r && r.items.length) { list.querySelector('.empty')?.remove(); for (const m of r.items) list.appendChild(chatRow(m)); while (list.childElementCount > 200) list.firstChild.remove(); if (stick) box.scrollTop = box.scrollHeight; }
    if (r && r.ended) { list.appendChild(h('div.empty', 'Chat has ended.')); return; }
    if (cur && cur.id === id) timer = setTimeout(poll, 1000); else sh.close();
  };
  window.api.chatOpen(id).then((r) => {
    if (!r) { list.replaceChildren(h('div.empty', 'This video has no live chat.')); return; }
    token = r.token; if (closed) return window.api.chatClose(token);
    poll();
  }).catch((e) => list.replaceChildren(h('div.empty', 'Chat could not be loaded: ' + e.message)));
}

// ---------- comments ----------
function commentsTeaser() {
  const box = h('button.cteaser', { onclick: openComments }, h('div.ct-h', h('b', 'Comments'), h('span.cnt'), h('div.grow'), ic('expand')), h('div.ct-b', h('div.av.skel'), h('span', 'Loading…')));
  const id0 = cur.id, ask = (n) => window.api.comments(id0, 'TOP_COMMENTS').catch((e) => (n < 1 && !/turned off|not available/i.test(String(e && e.message)) ? new Promise((r) => setTimeout(r, 900)).then(() => ask(n + 1)) : Promise.reject(e)));   // one more try when the first fails
  ask(0).then((r) => {
    if (!cur) return; box.querySelector('.cnt').textContent = /^n\/?a$/i.test(String(r.total || '').trim()) ? '' : (r.total || '');
    const c = r.comments && r.comments[0];
    box.querySelector('.ct-b').replaceChildren(...(c ? [avatar(c.avatar, c.author, 'av s'), h('span', c.text)] : [h('span', 'Add a comment…')]));
  }).catch((e) => { box.querySelector('.ct-b').replaceChildren(h('span', /turned off|not available/i.test(String(e && e.message)) ? 'Comments are turned off for this video' : 'Could not load comments. Tap to try again')); });
  return box;
}
function openComments() {
  const id = cur.id; let sort = 'TOP_COMMENTS', more = null, busy = false;
  const list = h('div.clist'), moreEl = h('div.cmore');
  const body = h('div.cs', h('div.cs-sort', ['Top', 'Newest'].map((s, i) => h('button.chip' + (i === 0 ? '.sel' : ''), { onclick: (e) => { body.querySelectorAll('.cs-sort .chip').forEach((x) => x.classList.remove('sel')); e.currentTarget.classList.add('sel'); sort = i ? 'NEWEST_FIRST' : 'TOP_COMMENTS'; load(true); } }, s))),
    composer(id, () => load(true)), list, moreEl);
  const sh = sheet({ title: 'Comments', body, full: false, cls: 'csheet' });
  const body2 = sh.body;
  async function load(reset) {
    if (busy) return; busy = true; if (reset) { list.replaceChildren(h('div.empty', 'Loading…')); more = null; }
    try { const r = await window.api.comments(id, sort, reset ? null : more); if (reset) list.replaceChildren(); more = r.more; for (const c of r.comments) list.appendChild(commentView(c)); if (reset && !r.comments.length) list.replaceChildren(h('div.empty', 'No comments yet.')); } catch (e) { const off = /turned off|not available/i.test(String(e && e.message)); if (reset || off) list.replaceChildren(h('div.empty', off ? 'Comments are turned off for this video.' : 'Could not load comments (' + String(e && e.message || e).slice(0, 80) + ')')); if (!reset && !off) toast('Could not load more comments. Try again'); }
    moreEl.replaceChildren(more ? h('button.pill', { onclick: () => load(false) }, 'Show more comments') : ''); busy = false;
  }
  load(true);
  body2.addEventListener('scroll', () => { if (more && !busy && body2.scrollTop + body2.clientHeight > body2.scrollHeight - 300) load(false); });
}
function composer(id, done) {
  const inp = h('input', { placeholder: S.signedIn ? 'Add a comment…' : 'Sign in to comment', type: 'text', enterkeyhint: 'send' });
  const send = async () => { const t = inp.value.trim(); if (!t) return; try { await window.api.postComment(id, t); inp.value = ''; toast('Comment posted'); done(); } catch (e) { toast('Could not post: ' + e.message); } };
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
  if (!S.signedIn) inp.readOnly = true, inp.onclick = () => app.signIn('Sign in to write comments.');
  return h('div.compose', S.account ? avatar(S.account.avatar, S.account.name, 'av s') : h('div.av.s.ini', '?'), inp, h('button.ib', { onclick: send, 'aria-label': 'Send' }, ic('reply')));
}
function commentView(c, level = 0) {
  const replies = h('div.replies'); let shown = false;
  const like = h('button.cact' + (c.liked ? '.on' : ''), { onclick: async () => { if (!S.signedIn) return app.signIn('Sign in to like comments.'); try { await window.api.commentLike(c.id, !c.liked); c.liked = !c.liked; like.classList.toggle('on', c.liked); } catch (e) { toast(e.message); } } }, ic('like'), h('span', c.likes || ''));
  const row = h('div.cm', avatar(c.avatar, c.author, 'av s'), h('div.cm-b',
    c.pinned ? h('div.cm-pin', ic('pin'), 'Pinned') : null,
    h('div.cm-h', h('b' + (c.isOwner ? '.own' : ''), c.author), h('span', c.published)),
    h('div.cm-t', linkify(c.text)), h('div.cm-a', like, h('button.cact', { onclick: () => { if (!S.signedIn) return app.signIn('Sign in to reply.'); replyBox(); } }, ic('comment')),
      c.hearted ? h('span.heart', ic('heart')) : null),
    c.replies && c.replies !== '0' && c.hasReplies !== false && level === 0 ? h('button.rep', { onclick: async (e) => { if (shown) { replies.replaceChildren(); shown = false; return; } shown = true; replies.replaceChildren(h('div.empty', 'Loading…')); try { const r = await window.api.replies(c.id); replies.replaceChildren(...r.replies.map((x) => commentView(x, 1))); } catch (er) { replies.replaceChildren(h('div.empty', er.message)); } } }, c.replies + (c.replies === '1' ? ' reply' : ' replies')) : null, replies));
  const replyBox = () => { const i = h('input', { placeholder: 'Add a reply…', type: 'text' }); i.addEventListener('keydown', async (e) => { if (e.key === 'Enter' && i.value.trim()) { try { await window.api.commentReply(c.id, i.value.trim()); toast('Reply posted'); i.remove(); } catch (er) { toast(er.message); } } }); row.querySelector('.cm-b').appendChild(i); i.focus(); };
  return row;
}

addEventListener('pipchange', () => setTimeout(onResize, 1100));
