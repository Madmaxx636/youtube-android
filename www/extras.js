// Ideas adapted from SmartTube (https://github.com/yuliskov/SmartTube, MIT): blocking channels and hiding videos, DeArrow titles and
// thumbnails, dislike counts, speed and captions remembered per channel, and backup of the settings. Kept on this phone.
const read = (k, d) => { try { const v = localStorage.getItem('x.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem('x.' + k, JSON.stringify(v)); } catch {} };
const low = (s) => String(s || '').trim().toLowerCase();

// ---------- blocked channels and hidden videos ----------
export const blocked = {
  list: () => read('blocked', []),
  has(v) { const l = blocked.list(); return l.length > 0 && l.some((c) => (c.id && c.id === (v.channelId || v.authorId)) || (c.name && low(c.name) === low(v.channel || v.name))); },
  add(c) { if (!c.id && !c.name) return; const l = blocked.list().filter((x) => !(x.id === c.id && low(x.name) === low(c.name))); l.unshift({ id: c.id || '', name: c.name || '' }); write('blocked', l.slice(0, 500)); },
  remove(c) { write('blocked', blocked.list().filter((x) => !(x.id === c.id && x.name === c.name))); },
};
export const hidden = {
  has: (id) => read('hidden', []).includes(id),
  add(id) { const l = read('hidden', []).filter((x) => x !== id); l.push(id); write('hidden', l.slice(-1000)); },
};
export const keep = (v) => !v || (!(v.id && hidden.has(v.id)) && !blocked.has(v));
/** Filters whatever a feed call returns: a list, or an object with lists in it. */
export function filterFeed(r) {
  if (Array.isArray(r)) return r.filter(keep);
  if (r && typeof r === 'object') {
    const out = { ...r };
    for (const k of ['videos', 'related']) if (Array.isArray(out[k])) out[k] = out[k].filter(keep);
    if (Array.isArray(out.channels)) out.channels = out.channels.filter((c) => !blocked.has({ channelId: c.id, channel: c.name }));
    return out;
  }
  return r;
}

// ---------- DeArrow and dislike counts ----------
const branding = new Map();
export async function dearrow(id) {
  if (!/^[\w-]{11}$/.test(id || '')) return null;
  try {
    // only the first four characters of the id's hash are sent, so the service cannot tell which video this is
    const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
    const prefix = [...new Uint8Array(h)].slice(0, 2).map((b) => b.toString(16).padStart(2, '0')).join('');
    if (!branding.has(prefix)) { branding.set(prefix, fetch('https://sponsor.ajay.app/api/branding/' + prefix).then((r) => (r.ok ? r.json() : {})).catch(() => ({}))); if (branding.size > 300) branding.delete(branding.keys().next().value); }
    const b = (await branding.get(prefix))[id]; if (!b) return null;
    const ok = (x) => !x.original && (x.votes >= 0 || x.locked);
    const t = (b.titles || []).find(ok), th = (b.thumbnails || []).find((x) => ok(x) && x.timestamp != null);
    return { title: t ? t.title.replace(/(^|\s)>(?=\S)/g, '$1') : null, thumb: th ? `https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=${id}&time=${th.timestamp}` : null };
  } catch { return null; }
}
const votes = new Map();
export function dislikes(id) {   // an estimate from Return YouTube Dislike (YouTube no longer publishes the number)
  if (!votes.has(id)) { votes.set(id, fetch('https://returnyoutubedislikeapi.com/votes?videoId=' + encodeURIComponent(id)).then((r) => (r.ok ? r.json() : null)).then((d) => (d && typeof d.dislikes === 'number' ? d.dislikes : null)).catch(() => null)); if (votes.size > 200) votes.delete(votes.keys().next().value); }
  return votes.get(id);
}

// ---------- remembered per channel ----------
export const perChannel = {
  get: (ch) => (ch ? read('channel', {})[ch] || null : null),
  set(ch, patch) { if (!ch) return; const m = read('channel', {}); m[ch] = { ...(m[ch] || {}), ...patch }; const ks = Object.keys(m); if (ks.length > 500) delete m[ks[0]]; write('channel', m); },
};

// ---------- backup ----------
const BACKUP_KEYS = ['x.blocked', 'x.hidden', 'x.channel'];
export function backupText(settings) {
  const s = { ...settings }; delete s.musicMode;
  const extra = {}; for (const k of BACKUP_KEYS) { const v = localStorage.getItem(k); if (v) extra[k] = v; }
  return JSON.stringify({ app: 'youtube-android', v: 1, settings: s, extra });   // never the sign-in
}
export function parseBackup(text, defaults) {
  let b; try { b = JSON.parse(String(text).trim()); } catch { throw new Error('That is not a backup from this app.'); }
  if (!b || b.app !== 'youtube-android' || typeof b.settings !== 'object') throw new Error('That is not a backup from this app.');
  const settings = {}; for (const [k, v] of Object.entries(b.settings)) if (k in defaults && typeof v === typeof defaults[k]) settings[k] = v;
  return { settings, restore() { for (const k of BACKUP_KEYS) if (typeof b.extra?.[k] === 'string') { try { JSON.parse(b.extra[k]); localStorage.setItem(k, b.extra[k]); } catch {} } } };
}
