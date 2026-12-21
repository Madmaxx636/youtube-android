// Playback: one <video> for the picture and a hidden <audio> that follows it (the two arrive as separate streams),
// reconnecting, SponsorBlock, captions and reporting to the YouTube history.
import { savedStream } from './offline.js';
import { S, setting, setSetting as setSettingNow, progress, emit } from './state.js';

export const video = Object.assign(document.createElement('video'), { playsInline: true, preload: 'auto' });
video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', '');
const api = () => window.api;
const log = (...a) => { try { console.log('[t]', ...a); } catch {} };

// ---------- volume boost ----------
// Extra gain with a limiter behind it. Only the separate sound stream goes through this: Web Audio is silent for sources
// it may not read, so an element is wired in only when its address is one the app's own proxy serves.
let actx = null, boostGain = null, boostOff = false;   // boostOff: it failed once, so plain sound until the app restarts
const boostDb = () => (boostOff ? 0 : Math.max(0, Math.min(12, +setting('volumeBoost') || 0)));
const boostable = (src) => /^https:\/\/[^/]+\.googlevideo\.com\/videoplayback/.test(src || '') || /^https:\/\/appassets\.androidplatform\.net\//.test(src || '');
function wire(a) {
  try {
    if (!actx) {
      actx = new AudioContext();
      boostGain = actx.createGain();
      const limit = actx.createDynamicsCompressor();
      limit.threshold.value = -2; limit.knee.value = 0; limit.ratio.value = 20; limit.attack.value = 0.002; limit.release.value = 0.1;
      boostGain.connect(limit); limit.connect(actx.destination);
      actx.onstatechange = () => { if (actx.state !== 'running' && !video.paused) actx.resume().catch(() => {}); };
    }
    a.node = actx.createMediaElementSource(a); a.node.connect(boostGain);
    boostGain.gain.value = Math.pow(10, boostDb() / 20);
  } catch (e) { boostOff = true; log('volume boost unavailable', e.message); }
}
function newAudio(src) {
  const a = new Audio(); a.preload = 'auto';
  if (boostDb() && boostable(src)) { a.crossOrigin = 'anonymous'; wire(a); }
  a.addEventListener('error', () => { if (a === audio && audioActive && audioUrl) { if (a.node) boostOff = true; audioFailed('error'); } });
  return a;
}
let audio = newAudio(), audioUrl = '', audioActive = false, audioGo = false, audioArm = null, loadSeq = 0, lastHardSeek = 0;
export const state = { id: null, info: null, quality: 'auto', speed: 1, segments: [], cues: [], error: null, via: '' };
const reconnects = { n: 0, t: 0, skip: [], timer: 0 };
// Sound formats the player could not play for this video (their format numbers; the lookup leaves them out), and what the lookup picked.
let avoidFor = null, audioAvoid = [], picked = {};

// sameSource: only the format is wrong, so the same way of finding the video is asked again at once, for another format.
function reconnect(why, sameSource) {
  if (!state.id) return false;
  // (adapted from SmartTube) A stream that gives out in the last seconds is simply the end: reloading would start the video again.
  if (isFinite(video.duration) && video.duration > 30 && video.currentTime >= video.duration - 5) { log('failed at the very end', why); video.dispatchEvent(new Event('ended')); return false; }
  const now = Date.now(); if (now - reconnects.t > 120000) { reconnects.n = 0; reconnects.skip = []; }
  if (reconnects.n >= 4) { log('reconnect refused', why); return false; }
  reconnects.n++; reconnects.t = now; log('reconnect', why); emit('player:note', 'Reconnecting…');
  // When it never got going, or failed twice, find the video another way instead of asking the same source again.
  if (!sameSource && (video.currentTime < 3 || reconnects.n >= 2) && state.via && !reconnects.skip.includes(state.via)) reconnects.skip.push(state.via);
  const id = state.id, start = video.currentTime || 0;
  clearTimeout(reconnects.timer);   // each further try waits longer, so a server asking to be left alone is
  reconnects.timer = setTimeout(() => { if (state.id === id) load(id, { quality: state.quality, start, safe: reconnects.n >= 2 }).catch(() => {}); }, sameSource ? 0 : (reconnects.n - 1) * 1500);
  return true;
}
function swapAudio(src, t) {
  const old = audio, a = newAudio(src); a.src = src; audioUrl = src;
  try { old.node?.disconnect(); } catch {}
  if (t > 0.5) { try { a.currentTime = t; } catch {} }
  audio = a; audioActive = true;
  try { old.pause(); old.removeAttribute('src'); old.load(); } catch {}
  audioGo = false; audioArm = null; if (!video.paused) armAudio();
}
// "No supported streams": this format cannot be played here (a Dolby track, say), so the same address never will. Ask for another format.
// `el` is the element that failed, `info` what the lookup said about its address. Returns true when another format is being asked for.
function formatRefused(el, info) {
  const e = el.error, msg = (e && e.message) || '';
  if (!(e && e.code === 4 && /not.?supported|no supported streams/i.test(msg) && info?.itag && audioAvoid.length < 4)) return false;
  if (!audioAvoid.includes(info.itag)) audioAvoid.push(info.itag);
  return reconnect('sound format ' + info.itag + ' cannot be played', true);
}
const audioFix = { n: 0, t: 0 };
function audioFailed(why) {
  if (!audioActive || !state.id) return;
  const now = Date.now(); if (now - audioFix.t > 60000) audioFix.n = 0;
  audioFix.t = now; audioFix.n++;
  const e = audio.error, ai = picked.audio;
  log('sound failed', why, audioFix.n, e ? `[code ${e.code} ${(e.message || '').slice(0, 110)}]` : '', ai ? `(format ${ai.itag} ${ai.mime} from ${ai.client || '?'})` : '');
  if (formatRefused(audio, ai)) return;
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
  if (!state.id || video.paused || video.ended || video.seeking || !video.currentSrc) { vStall.n = 0; return; }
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
  // the sound element is replaced when the boost has to be wired in (or taken out)
  const split = !!(s.video && s.audio);
  if (audio.node || (split && boostDb() && boostable(s.audio))) { try { audio.node?.disconnect(); } catch {} audio = newAudio(split ? s.audio : ''); }
  if (audio.node) actx.resume().catch(() => {});
  video.src = s.video || s.audio;
  if (s.video && s.audio) { audio.src = s.audio; audioUrl = s.audio; audioActive = true; }
  if (t > 0.5) { try { video.currentTime = t; if (audioActive) audio.currentTime = t; } catch {} }
  video.playbackRate = state.speed;
  await Promise.race([Promise.all([ready(video), audioActive ? ready(audio) : null]), new Promise((r) => setTimeout(r, 6000))]);
  if (my !== loadSeq) return;
  if (play) video.play().catch(() => {});
}
// Playback starts once the picture and the sound are both found and ready.
export async function load(id, o = {}) {
  const my = ++loadSeq; state.error = null;
  const perf = { data: !!setting('dataSaver'), power: !!setting('powerSaver') };
  if (reconnects.skip.length) perf.skip = reconnects.skip.slice();
  if (avoidFor !== id) { avoidFor = id; audioAvoid = []; }
  if (audioAvoid.length) perf.avoid = audioAvoid.slice();
  // a video saved on the phone plays from there (unless the files just failed to play)
  const kept = !o.safe && savedStream(id);
  if (kept) { state.via = 'saved'; state.limited = false; picked = {}; await apply(kept, o.start || 0, o.autoplay !== false, my); return; }
  let s;
  try { s = await api().stream(id, o.quality || state.quality || 'auto', false, !!o.safe, perf); }
  catch (e) { if (my === loadSeq) { state.error = e.message || String(e); emit('player:error', state.error); } return; }
  if (my !== loadSeq || state.id !== id) return;
  state.via = s.via || ''; state.limited = !!s.limited; picked = s.info || {};
  if (s.info) { const d = (x) => (x ? `${x.itag || '?'} ${x.mime || ''} ${x.client || ''}`.trim() : 'none'); log('stream: picture', d(s.info.video), '· sound', d(s.info.audio), '· via', s.via || 'ytdlp', audioAvoid.length ? '· avoiding ' + audioAvoid.join(' ') : ''); }
  if (/^plain:/.test(s.via || '')) emit('player:note', 'YouTube refused the full-quality stream for this video, so it plays at 360p.');
  await apply(s, o.start || 0, o.autoplay !== false, my);
}
// Looks a video up ahead of opening it (the lookup takes a while on a phone). Quietly does nothing when saving data.
export function prefetchStream(id, quality) {
  if (!id || !setting('prefetchNext') || setting('dataSaver') || setting('powerSaver') || !api().prefetchStream) return;
  const q = quality || String(setting('quality')); try { api().prefetchStream(id, q === '0' ? 'auto' : q, { data: false, power: false }).catch(() => {}); } catch {}
}
export function open(id) { clearTimeout(reconnects.timer); reconnects.skip = []; state.noHistory = false; state.id = id; state.segments = []; state.cues = []; histSent = null; lastSave = 0; reconnects.n = 0; }
// Changing the boost takes effect on what is playing.
export function setBoost(db) {
  boostOff = false; setSettingNow('volumeBoost', db);
  if (audio.node && boostGain) { boostGain.gain.value = Math.pow(10, boostDb() / 20); actx.resume().catch(() => {}); return; }
  if (boostDb() && state.id) load(state.id, { quality: state.quality, start: video.currentTime || 0 }).catch(() => {});
}
export function setSpeed(s) { state.speed = s; video.playbackRate = s; if (setting('rememberSpeed')) import('./state.js').then((m) => m.setSetting('speed', s)); }
video.addEventListener('error', () => {
  if (!(state.id && video.currentSrc)) return;
  const e = video.error; log('video error', e && e.code, e ? (e.message || '').slice(0, 110) : '');
  if (!audioActive && picked.audio && !picked.video && formatRefused(video, picked.audio)) return;   // a sound-only stream (Music) that cannot be decoded
  reconnect('video error');
});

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
export function parseVtt(text) {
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
const histOn = () => S.signedIn && !state.noHistory && !setting('pauseHistory') && setting('syncHistory') !== false;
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
