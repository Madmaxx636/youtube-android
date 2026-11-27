// Playback: one <video> for the picture and a hidden <audio> that follows it (the two arrive as separate streams),
// reconnecting, SponsorBlock, captions and reporting to the YouTube history.
import { S, setting, progress, emit } from './state.js';

export const video = Object.assign(document.createElement('video'), { playsInline: true, preload: 'auto' });
video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', '');
const api = () => window.api;
const log = (...a) => { try { console.log('[t]', ...a); } catch {} };

function newAudio() {
  const a = new Audio(); a.preload = 'auto';
  a.addEventListener('error', () => { if (a === audio && audioActive && audioUrl) audioFailed('error'); });
  return a;
}
let audio = newAudio(), audioUrl = '', audioActive = false, audioGo = false, audioArm = null, loadSeq = 0, lastHardSeek = 0;
export const state = { id: null, info: null, quality: 'auto', speed: 1, segments: [], cues: [], error: null, via: '' };
const reconnects = { n: 0, t: 0 };

function reconnect(why) {
  if (!state.id || state.quick) return false;
  const now = Date.now(); if (now - reconnects.t > 120000) reconnects.n = 0;
  if (reconnects.n >= 4) { log('reconnect refused', why); return false; }
  reconnects.n++; reconnects.t = now; log('reconnect', why); emit('player:note', 'Reconnecting…');
  load(state.id, { quality: state.quality, start: video.currentTime || 0, safe: reconnects.n >= 2, noFast: true }).catch(() => {});
  return true;
}
function swapAudio(src, t) {
  const old = audio, a = newAudio(); a.src = src; audioUrl = src;
  if (t > 0.5) { try { a.currentTime = t; } catch {} }
  audio = a; audioActive = true;
  try { old.pause(); old.removeAttribute('src'); old.load(); } catch {}
  audioGo = false; audioArm = null; if (!video.paused) armAudio();
}
const audioFix = { n: 0, t: 0 };
function audioFailed(why) {
  if (!audioActive || !state.id || state.quick) return;
  const now = Date.now(); if (now - audioFix.t > 60000) audioFix.n = 0;
  audioFix.t = now; audioFix.n++; log('sound failed', why, audioFix.n);
  if (audioFix.n <= 2) swapAudio(audioUrl, video.currentTime); else reconnect('sound: ' + why);
}
function syncAudio(hard) {
  if (!audioActive) return;
  audio.volume = video.volume; audio.muted = video.muted;
  const base = video.playbackRate || 1;
  if (!audioGo) { audio.playbackRate = base; return; }
  if (audio.paused || audio.seeking || audio.readyState < 3) return;
  const d = audio.currentTime - video.currentTime;
  if (hard || Math.abs(d) > 0.6) { if (hard || Date.now() - lastHardSeek > 2000) { lastHardSeek = Date.now(); audio.currentTime = video.currentTime; } audio.playbackRate = base; return; }
  audio.playbackRate = Math.abs(d) > 0.04 ? base * (1 - Math.max(-0.05, Math.min(0.05, d * 0.5))) : base;
}
const stopAudioClock = () => { audioGo = false; audioArm = null; if (audioActive) audio.pause(); };
const armAudio = () => { if (audioActive && !video.paused) { audioGo = false; audioArm = { t: video.currentTime, at: Date.now() }; } };
video.addEventListener('playing', armAudio);
video.addEventListener('timeupdate', () => {
  if (audioArm && !video.paused && !video.seeking && video.currentTime > audioArm.t + 0.01) { audioArm = null; audioGo = true; audio.currentTime = video.currentTime; syncAudio(false); audio.play().catch(() => {}); }
});
for (const ev of ['pause', 'waiting', 'seeking', 'ended', 'emptied']) video.addEventListener(ev, stopAudioClock);
video.addEventListener('seeked', () => { if (!video.paused) armAudio(); else if (audioActive) audio.currentTime = video.currentTime; });
video.addEventListener('ratechange', () => syncAudio(false));
video.addEventListener('volumechange', () => syncAudio(false));
setInterval(() => { if (audioActive && audioGo && !video.paused && !video.seeking) syncAudio(false); }, 500);
const wd = { v: 0, a: 0, stall: 0 };
let vStall = { t: -1, n: 0 };
setInterval(() => {   // the picture itself stuck while the sound goes on (a stream that stopped answering): look the video up again
  if (!state.id || state.quick || video.paused || video.ended || video.seeking || !video.currentSrc) { vStall.n = 0; return; }
  if (Math.abs(video.currentTime - vStall.t) < 0.05) { if (++vStall.n >= 8) { vStall.n = 0; log('picture stalled for 8 s'); reconnect('picture stalled'); } } else vStall.n = 0;
  vStall.t = video.currentTime;
}, 1000);
setInterval(() => {
  if (!state.id) return;
  const playing = !video.paused && !video.ended && !video.seeking && video.readyState >= 3;
  if (!audioActive || !playing) { wd.stall = 0; wd.v = video.currentTime; wd.a = audio.currentTime; return; }
  if (audio.error) { audioFailed('error state'); return; }
  if (audio.ended || (isFinite(audio.duration) && video.currentTime >= audio.duration - 0.3)) { wd.stall = 0; wd.v = video.currentTime; wd.a = audio.currentTime; return; }
  if (audioArm && Date.now() - audioArm.at > 3000) { audioArm = null; audioGo = true; audio.currentTime = video.currentTime; syncAudio(false); audio.play().catch(() => {}); }
  else if (!audioGo && !audioArm) armAudio();
  else if (audioGo && audio.paused && !audio.ended) audio.play().catch(() => {});
  const vAdv = video.currentTime - wd.v, aAdv = audio.currentTime - wd.a;
  if (audioGo && vAdv > 0.6 && aAdv < 0.2) { if (++wd.stall >= 6) { wd.stall = 0; audioFailed('stalled'); } } else wd.stall = 0;
  wd.v = video.currentTime; wd.a = audio.currentTime;
}, 1000);

export function reset() {
  stopAudioClock(); video.pause(); video.removeAttribute('src'); video.load();
  audio.removeAttribute('src'); audio.load(); audioActive = false;
}
const ready = (el) => (el.readyState >= 3 ? Promise.resolve() : new Promise((r) => el.addEventListener('canplay', r, { once: true })));
// Starts playing a set of addresses (at `t` seconds); `play` says whether it should run once ready.
async function apply(s, t, play, my) {
  reset();
  video.src = s.video || s.audio;
  if (s.video && s.audio) { audio.src = s.audio; audioUrl = s.audio; audioActive = true; }
  if (t > 0.5) { try { video.currentTime = t; if (audioActive) audio.currentTime = t; } catch {} }
  video.playbackRate = state.speed;
  await Promise.race([Promise.all([ready(video), audioActive ? ready(audio) : null]), new Promise((r) => setTimeout(r, 6000))]);
  if (my !== loadSeq) return;
  if (play) video.play().catch(() => {});
}
// A quick lookup lets the video start in a few seconds; the slow one (yt-dlp, 30 to 40 seconds on a phone) then takes over at the same place.
export async function load(id, o = {}) {
  const my = ++loadSeq; state.error = null;
  const perf = { data: !!setting('dataSaver'), power: !!setting('powerSaver') };
  const quality = o.quality || state.quality || 'auto', stale = () => my !== loadSeq || state.id !== id;
  const full = api().stream(id, quality, false, !!o.safe, perf);
  let fullDone = false, fullRes = null, fullErr = null;
  full.then((s) => { fullRes = s; }, (e) => { fullErr = e; }).finally(() => { fullDone = true; });
  let s = null, quick = false;
  if (!o.safe && !o.noFast && api().streamFast) {
    const fast = api().streamFast(id, quality).catch(() => null);
    s = await Promise.race([full.catch(() => null), fast.then((f) => (f && !fullDone ? f : new Promise(() => {})))]);
    if (s && s !== fullRes) quick = true;
    if (!s) { try { s = await full; } catch (e) { s = null; } }
  } else { try { s = await full; } catch (e) { s = null; } }
  if (stale()) return;
  if (!s) { const e = fullErr || new Error('No playable stream found.'); state.error = e.message || String(e); emit('player:error', state.error); return; }
  state.via = s.via || (quick ? 'quick' : ''); state.limited = !!s.limited; state.quick = quick;
  await apply(s, o.start || 0, o.autoplay !== false, my);
  if (quick) {
    log('playing from the quick lookup; waiting for the full one');
    await full.catch(() => null);
    if (stale() || !fullRes) { state.quick = false; return; }
    state.quick = false; state.via = fullRes.via || '';
    const t = video.currentTime || 0, wasPlaying = !video.paused && !video.ended;
    log('switching to the full lookup at ' + t.toFixed(1));
    await apply(fullRes, t, wasPlaying, my);
  }
}
export function open(id) { state.id = id; state.segments = []; state.cues = []; histSent = null; lastSave = 0; reconnects.n = 0; }
export function setSpeed(s) { state.speed = s; video.playbackRate = s; if (setting('rememberSpeed')) import('./state.js').then((m) => m.setSetting('speed', s)); }
video.addEventListener('error', () => { if (state.quick) { log('quick address failed; waiting for the full lookup'); return; } if (state.id && video.currentSrc) { log('video error', video.error && video.error.code); reconnect('video error'); } });

// ---------- SponsorBlock ----------
const SB = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'music_offtopic', 'filler'];
export async function loadSegments(id) {
  state.segments = [];
  if (!setting('sponsorblock')) return;
  try {
    const on = SB.filter((k) => setting('sbc_' + k)); if (!on.length) return;
    const r = await fetch(`https://sponsor.ajay.app/api/skipSegments?videoID=${id}&categories=${encodeURIComponent(JSON.stringify(on))}`);
    if (r.ok && state.id === id) state.segments = (await r.json()).map((s) => ({ a: s.segment[0], b: s.segment[1], cat: s.category }));
  } catch {}
}
let lastSkip = 0;
video.addEventListener('timeupdate', () => {
  for (const s of state.segments) {
    if (video.currentTime >= s.a && video.currentTime < s.b - 0.3 && Date.now() - lastSkip > 800) { lastSkip = Date.now(); video.currentTime = s.b; emit('player:note', 'Skipped ' + s.cat.replace('_', ' ')); break; }
  }
});

// ---------- captions ----------
function parseVtt(text) {
  const cues = [];
  for (const block of text.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n'); const i = lines.findIndex((l) => l.includes('-->')); if (i < 0) continue;
    const m = /((?:\d+:)?\d+:\d+\.\d+)\s*-->\s*((?:\d+:)?\d+:\d+\.\d+)/.exec(lines[i]); if (!m) continue;
    const sec = (s) => s.split(':').reduce((a, x) => a * 60 + parseFloat(x), 0);
    const t = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
    if (t) cues.push({ a: sec(m[1]), b: sec(m[2]), t });
  }
  // YouTube's automatic captions repeat the previous line while a new one scrolls in; keep each line once
  return cues.filter((c, k) => !(k > 0 && cues[k - 1].t === c.t && c.a - cues[k - 1].b < 0.1));
}
export async function loadCaptions(id, lang, auto) { state.cues = []; try { state.cues = parseVtt(await api().subsGet(id, lang, auto)); } catch (e) { emit('player:note', 'Captions are not available'); } emit('player:cues'); }
export const cueAt = (t) => { let out = ''; for (const c of state.cues) { if (t >= c.a && t <= c.b) out += (out ? '\n' : '') + c.t; } return out; };

// ---------- progress and history ----------
let lastSave = 0, histSent = null, histLast = 0, histWarned = false;
export function saveProgress(done) {
  if (!state.id || !video.duration || !isFinite(video.duration)) return;
  progress.set(state.id, done ? video.duration : video.currentTime, done ? 100 : (video.currentTime / video.duration) * 100);
}
video.addEventListener('pause', () => { if (video.currentSrc) saveProgress(); });
video.addEventListener('timeupdate', () => { if (Date.now() - lastSave > 4000) { lastSave = Date.now(); saveProgress(); } });
const histOn = () => S.signedIn && !setting('pauseHistory') && setting('syncHistory') !== false;
video.addEventListener('playing', () => {
  if (!state.id || histSent === state.id || !histOn()) return;
  histSent = state.id; histLast = Date.now();
  api().historyStart(state.id, video.currentTime || 0).catch((e) => { if (!histWarned) { histWarned = true; emit('player:note', 'Could not add to your YouTube history'); } });
});
const histTime = (mode) => { if (state.id && histSent === state.id && histOn() && video.currentTime > 0) api().historyTime(state.id, video.currentTime, mode || 'final').catch(() => {}); };
video.addEventListener('pause', () => { if (!video.ended) histTime('paused'); });
video.addEventListener('ended', () => { saveProgress(true); histTime('final'); });
video.addEventListener('timeupdate', () => { if (histSent === state.id && Date.now() - histLast > 30000) { histLast = Date.now(); histTime('playing'); } });
window.addEventListener('pagehide', () => histTime('final'));
export const flushHistory = () => histTime('final');
