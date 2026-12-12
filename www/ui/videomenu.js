// The menu on a video: queue, save, and the content controls adapted from SmartTube.
import { menu, toast } from './overlay.js';
import { app } from './app.js';
import { S, queue, progress, localHistory } from './state.js';
import { saveMenu } from './watch.js';
import { downloadVideo, savedInfo } from './offline.js';
import { blocked, hidden } from '../extras.js';

const secs = (d) => String(d || '').split(':').reduce((a, x) => a * 60 + (parseInt(x, 10) || 0), 0);
function drop(match) { for (const c of document.querySelectorAll('article[data-vid]')) if (match(c.dataset)) c.remove(); }
const tell = (token) => (token && S.signedIn ? window.api.feedback(token).then(() => true, () => false) : Promise.resolve(false));

export function videoMenu(v) {
  const t = v.tokens || {};
  const items = [
    { icon: 'queue', label: 'Add to queue', onclick: () => { queue.items.push(v); toast('Added to queue'); } },
    { icon: 'clock', label: 'Save to Watch later', onclick: () => saveMenu(v) },
    { icon: 'save', label: 'Save to playlist', onclick: () => saveMenu(v) },
    v.ownPlaylist ? { icon: 'trash', label: 'Remove from this playlist', onclick: async () => { try { await window.api.removeFromPlaylist(v.ownPlaylist, v.id); drop((d) => d.vid === v.id); toast('Removed from the playlist'); } catch (e) { toast('Could not remove: ' + e.message); } } } : null,
    { icon: 'download', label: savedInfo(v.id) ? 'Remove download' : 'Download', onclick: () => downloadVideo(v) },
    { icon: 'eye', label: 'Play without history', onclick: () => app.openVideo(v, { noHistory: true }) },
    { icon: 'check', label: 'Mark as watched', onclick: () => { const d = secs(v.duration) || 1; progress.set(v.id, d, 100); if (S.signedIn && window.api.historyStart) window.api.historyStart(v.id, Math.max(0, d - 2)).catch(() => {}); toast('Marked as watched'); } },
    { divider: true },
    { icon: 'block', label: 'Not interested', onclick: async () => { hidden.add(v.id); drop((d) => d.vid === v.id); const told = await tell(t.notInterested); toast(told ? 'Told YouTube; hidden here too' : 'Hidden on this phone'); } },
    v.channel || v.channelId ? { icon: 'block', label: "Don't recommend " + (v.channel || 'this channel'), onclick: async () => { const name = (v.channel || '').toLowerCase(); blocked.add({ id: v.channelId, name: v.channel }); drop((d) => (v.channelId && d.ch === v.channelId) || (name && d.chn === name)); const told = await tell(t.noChannel); toast((told ? 'Told YouTube. ' : '') + 'Blocked here. Settings, Blocked channels undoes it', { duration: 5000 }); } } : null,
    t.history ? { icon: 'trash', label: 'Remove from watch history', onclick: async () => { if (await tell(t.history)) { localHistory.remove(v.id); drop((d) => d.vid === v.id); toast('Removed from your history'); } else toast('YouTube did not remove it'); } } : null,
    { divider: true },
    { icon: 'share', label: 'Share', onclick: () => { try { window.AndroidBridge.share('https://youtu.be/' + v.id); } catch {} } },
  ];
  return menu(items.filter(Boolean), { title: v.title });
}
