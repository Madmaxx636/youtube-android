// Videos saved on the phone, to watch without a connection. The files are kept inside the app, like YouTube's own downloads.
import { toast, pick, confirmDialog } from './overlay.js';

const api = () => window.api;
const items = new Map(); let active = {};
const watchers = new Set();
let wired = false;
function load() {
  const r = api().vdlList ? api().vdlList() : { items: [], active: {} };
  items.clear(); for (const m of r.items || []) items.set(m.id, m);
  active = r.active || {};
}
function onState(st) {
  if (!st || !st.id) return;
  if (st.state === 'downloading' || st.state === 'queued') active[st.id] = st.pct || 0;
  else {
    delete active[st.id];
    if (st.state === 'done') { load(); toast('Downloaded'); }
    else if (st.state === 'error') toast('Download failed: ' + (st.detail || 'unknown error'));
  }
  for (const f of watchers) f(st.id);
}
function ready() {
  if (wired || !api() || !api().onVdl) return;
  wired = true; api().onVdl(onState); load();
}
// f(id) is called when a video's download moves on; returns how to stop listening.
export function watchSaved(f) { ready(); watchers.add(f); return () => watchers.delete(f); }
export const savedList = () => { ready(); load(); return [...items.values()]; };
export const savedInfo = (id) => { ready(); return items.get(id); };
export const downloading = () => { ready(); return { ...active }; };
// The addresses the player uses for a saved video, or null.
export function savedStream(id) {
  const m = savedInfo(id); if (!m) return null;
  const base = 'https://appassets.androidplatform.net/offline/video/';
  return { video: base + m.video, audio: m.audio ? base + m.audio : '' };
}
export async function removeSaved(id) {
  if (!(await confirmDialog('Remove download?', 'The video will be deleted from this phone.', 'Remove'))) return;
  api().vdlRemove(id); load(); for (const f of watchers) f(id);
}
export async function downloadVideo(v) {
  ready();
  if (!api().vdlStart) return toast('Downloads are not available');
  if (items.has(v.id)) return removeSaved(v.id);
  if (v.id in active) { api().vdlCancel(v.id); return toast('Download cancelled'); }
  const q = await pick({ title: 'Download quality', value: '720', options: [['1080', '1080p'], ['720', '720p'], ['360', '360p']] });
  if (!q) return;
  active[v.id] = 0; for (const f of watchers) f(v.id);
  toast('Downloading…');
  try {
    const s = await api().stream(v.id, q, false, false, {});   // the same lookup that plays it
    const ok = (u) => /^https:\/\/[^/]+\.googlevideo\.com\/videoplayback/.test(u || '');
    if (!ok(s.video || s.audio) || (s.video && s.audio && !ok(s.audio))) throw new Error('This video cannot be saved (live streams cannot).');
    api().vdlStart(v.id, s.video || s.audio, s.video && s.audio ? s.audio : '', { title: v.title || '', channel: v.channel || '', channelId: v.channelId || '', duration: v.duration || '', thumb: v.thumb || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, quality: q });
  } catch (e) { delete active[v.id]; for (const f of watchers) f(v.id); toast('Could not download: ' + e.message); }
}
