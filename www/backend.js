// Backend for the Android app. It runs inside the page (the Android shell has no Node), talks to YouTube with youtubei.js,
// and sends every network request through the native bridge so the browser's cross-origin rules do not get in the way.
// Most of the code below is the desktop app's main process, kept as close to it as possible.
import { Innertube, Constants, Utils, Platform, Player, YT } from './lib/youtubei.js';
import { makeChecks, lineInfo } from './streamcheck.js';

// The library logs the whole page objects it cannot read, and a browser keeps those alive for its console, which used up the page's memory.
try { Utils.Log.setLevel(Utils.Log.Level.NONE); } catch {}

const crypto = { randomBytes: (n) => { const b = crypto_.getRandomValues(new Uint8Array(n)); return { toString: (enc) => { let s = ''; for (const x of b) s += x.toString(16).padStart(2, '0'); if (enc === 'hex') return s; const bin = String.fromCharCode(...b); return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); } }; } };
const crypto_ = globalThis.crypto;

// ---------- storage (the shell keeps it in the app's private storage) ----------
const ls = {
  get(k, d) { try { const v = localStorage.getItem('yt.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('yt.' + k, JSON.stringify(v)); } catch {} },
};
const acc = { read() { return ls.get('accounts', { active: null, accounts: [] }); }, write(o) { ls.set('accounts', o); } };
const seal = (o) => ({ enc: false, data: JSON.stringify(o) });
const unseal = (r) => JSON.parse(r.data);
const keyringOk = () => false;
const store = { read() { return ls.get('settings', {}); }, write(o) { ls.set('settings', o); } };
const logRing = [];
const dlog = (level, ...a) => { if ((level === 'warn' || level === 'error') && window.AndroidBridge && AndroidBridge.log) { try { AndroidBridge.log(level, 'backend: ' + a.map((x) => (typeof x === 'string' ? x : x?.message || '[object]')).join(' ').slice(0, 600)); } catch {} } logRing.push({ t: Date.now(), level, src: 'app', msg: a.map((x) => (typeof x === 'string' ? x : x?.message || JSON.stringify(x))).join(' ').slice(0, 400) }); if (logRing.length > 1000) logRing.shift(); };
const listeners = { auth: [] };
export const on = (ev, cb) => { const l = (listeners[ev] ||= []); l.push(cb); return () => { const i = l.indexOf(cb); if (i >= 0) l.splice(i, 1); }; };
const pushAuth = (m) => [...(listeners.auth || [])].forEach((cb) => cb(m));

// ---------- network: every request goes through the native bridge ----------
export const nativeFetch = (input, init = {}) => new Promise((resolve, reject) => {
  const req = input instanceof Request ? input : null;
  const url = req ? req.url : String(input), method = (init.method || req?.method || 'GET').toUpperCase();
  const h = new Headers(init.headers || req?.headers || {}); const headers = {}; h.forEach((v, k) => (headers[k] = v));
  const send = (bodyB64) => {
    const id = Math.random().toString(36).slice(2);
    window.__nf = window.__nf || {}; window.__nf[id] = { resolve, reject };
    window.AndroidBridge.fetch(JSON.stringify({ id, url, method, headers, body: bodyB64 || '' }));
  };
  const body = init.body ?? null;
  if (body == null) return send('');
  const enc = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  if (typeof body === 'string') return send(enc(new TextEncoder().encode(body)));
  if (body instanceof Uint8Array) return send(enc(body));
  if (body instanceof ArrayBuffer) return send(enc(new Uint8Array(body)));
  new Response(body).arrayBuffer().then((ab) => send(enc(new Uint8Array(ab))), reject);
});
// The native side calls this when a request finishes.
window.__nfDone = (id, status, headersJson, b64, error) => {
  const p = window.__nf?.[id]; if (!p) return; delete window.__nf[id];
  if (error) return p.reject(new TypeError(error));
  const bin = atob(b64 || ''), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  // the body arrives already decoded, so a leftover content-encoding or length would be wrong
  const hd = new Headers(); try { for (const [k, v] of Object.entries(JSON.parse(headersJson || '{}'))) { if (/^(content-encoding|content-length|transfer-encoding)$/i.test(k)) continue; try { hd.append(k, v); } catch {} } } catch {}
  p.resolve(new Response([204, 205, 304].includes(status) ? null : u8, { status, headers: hd }));
};
const fetch = nativeFetch;

// ---------- accounts ----------
let yt = null, ytPromise = null, ytAuth = null, authPromise = null, pendingLogin = null;
function resetSession() { yt = null; ytPromise = null; ytAuth = null; authPromise = null; }
// The library's own player download parses the whole 2.7 MB player script, which is far too heavy for a phone (and crashed the test browser),
// so it is skipped. The iOS client's stream addresses need no unscrambling; the only thing taken from the player is its signature
// timestamp, which the signed-in TV request needs, and a pattern match on the script finds that.
const mkTube = (opts = {}) => Innertube.create({ generate_session_locally: true, retrieve_player: false, fetch: nativeFetch, ...opts });
async function playerSts() {
  const c = ls.get('sts', null);
  if (c && c.v && Date.now() - c.at < 6 * 3600e3) return c.v;
  try {
    const ia = await (await nativeFetch('https://www.youtube.com/iframe_api')).text();
    const id = /player\\?\/([\w-]{8})\\?\//.exec(ia)?.[1]; if (!id) throw new Error('no player id');
    const js = await (await nativeFetch(`https://www.youtube.com/s/player/${id}/player_es6.vflset/en_US/base.js`)).text();
    const v = +/signatureTimestamp[:=]\s*(\d{5})/.exec(js)?.[1];
    if (!v) throw new Error('no timestamp');
    ls.set('sts', { v, at: Date.now() }); return v;
  } catch (e) { dlog('warn', 'signature timestamp:', e); return c?.v || 0; }
}

// Public data (search, playback, comments, channels, public playlists) always uses an anonymous session.
async function innertube() {
  if (yt) return yt;
  if (!ytPromise) ytPromise = mkTube().catch((e) => { ytPromise = null; throw e; });
  yt = await ytPromise;
  return yt;
}
// The TV player wants its own timestamp format: the web player's five digits with 001 added.
const tvSts = (i) => { const v = String(i.session.player?.signature_timestamp || ''); return +(v.length === 5 ? v + '001' : v) || 0; };
async function buildAuthSession() {
  const st = acc.read(), a = st.accounts.find((x) => x.id === st.active);
  if (!a) throw new Error('Sign in first.');
  const opts = {};
  if (a.onBehalfOf) opts.on_behalf_of_user = a.onBehalfOf;
  const i = await mkTube(opts);
  i.session.player = { signature_timestamp: await playerSts() };
  i.session.on('update-credentials', ({ credentials }) => {
    const s2 = acc.read(), x = s2.accounts.find((y) => y.id === a.id);
    if (x) { x.creds = seal(credentials); acc.write(s2); }
  });
  await i.session.signIn(unseal(a.creds));
  try { i.session.context.client.visitorData = ''; } catch {}
  const exec = i.actions.execute.bind(i.actions);
  i.actions.execute = (endpoint, args = {}) => exec(endpoint, { ...args, client: 'TV' });
  return i;
}
async function authed() {
  if (!acc.read().active) throw new Error('Sign in first.');
  if (ytAuth) return ytAuth;
  if (!authPromise) authPromise = buildAuthSession().catch((e) => { authPromise = null; throw e; });
  ytAuth = await authPromise;
  return ytAuth;
}
async function whoami(i) {
  try {
    const info = await i.account.getInfo();
    const it = info.contents?.contents?.[0] || info.contents;
    return { name: txt(it?.account_name) || 'Google account', avatar: thumb(it?.account_photo) };
  } catch { return { name: 'Google account', avatar: '' }; }
}
const publicAccounts = () => { const st = acc.read(); return { active: st.active, encrypted: keyringOk(), accounts: st.accounts.map((a) => ({ id: a.id, name: a.name, avatar: a.avatar, channel: a.channelName || '' })) }; };

const rt = (x) => x?.simpleText ?? (x?.runs || []).map((r) => r.text).join('');
function tilesOf(data) {
  const out = [];
  const walk = (o) => { if (!o || typeof o !== 'object') return; if (o.tileRenderer) { out.push(o.tileRenderer); return; } for (const v of Object.values(o)) walk(v); };
  walk(data);
  return out;
}
// Browse a TV page and follow its continuation token for a few more pages.
async function tvPages(i, browseId, maxPages = 3, from = null) {
  const all = [], seen = new Set();
  all.next = ''; // where the next page starts, when there is one (so a feed can be read further later)
  let res = await i.actions.execute('/browse', from ? { continuation: from } : { browseId });
  for (let n = 0; ; n++) {
    // YouTube sometimes returns the same page again for a continuation; only keep tiles we have not seen.
    const fresh = tilesOf(res.data).filter((t) => { const k = t.contentId || rt(t.metadata?.tileMetadataRenderer?.title); if (!k || seen.has(k)) return false; seen.add(k); return true; });
    all.push(...fresh);
    if (n > 0 && !fresh.length) { all.next = ''; break; }
    const tok = /"nextContinuationData":\{"continuation":"([^"]+)"/.exec(JSON.stringify(res.data))?.[1];
    all.next = tok || '';
    if (n + 1 >= maxPages || !tok) break;
    res = await i.actions.execute('/browse', { continuation: tok });
  }
  return all;
}
// How long ago, in minutes, from YouTube's text ("5 hours ago", "Streamed 2 days ago"); null when it names no time (upcoming videos).
function ageMinutes(t) {
  const m = /(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago/i.exec(String(t || ''));
  if (!m) return null;
  return +m[1] * { second: 1 / 60, minute: 1, hour: 60, day: 1440, week: 10080, month: 43200, year: 525600 }[m[2].toLowerCase()];
}
// YouTube's subscriptions feed for TV is a ranked mix, not a time line: put the newest uploads first (a stable sort, so ties keep YouTube's order).
function newestFirst(videos) {
  return videos.map((v, i) => [v, i, ageMinutes(v.published)]).sort((a, b) => (a[2] == null) - (b[2] == null) || (a[2] ?? 0) - (b[2] ?? 0) || a[1] - b[1]).map((x) => x[0]);
}
const histInfos = new Map();
const checkId = (id) => { if (!/^[\w-]{11}$/.test(String(id || ''))) throw new Error('Bad video id.'); return id; };
const checkLang = (l) => { if (!/^[\w-]{2,24}$/.test(String(l || ''))) throw new Error('Bad language.'); return l; };
const tileLines = (t) => (t.metadata?.tileMetadataRenderer?.lines || []).map((l) => (l.lineRenderer?.items || []).map((x) => rt(x.lineItemRenderer?.text)).filter((s) => s && s !== '•'));
const tileThumb = (t) => fixUrl((t.header?.tileHeaderRenderer?.thumbnail?.thumbnails || []).slice(-1)[0]?.url);
// The tile's own menu carries one-time tokens for "Not interested", "Don't recommend channel" and "Remove from watch history".
function tileTokens(t) {
  const out = {};
  for (const m of t.onLongPressCommand?.showMenuCommand?.menu?.menuRenderer?.items || []) {
    const it = m.menuServiceItemRenderer; if (!it) continue;
    const label = rt(it.text) || '', tok = /"feedbackToken":"([\w-]{20,})"/.exec(JSON.stringify(it))?.[1]; if (!tok) continue;
    if (/not interested/i.test(label)) out.notInterested = tok; else if (/recommend/i.test(label)) out.noChannel = tok; else if (/remove from watch history/i.test(label)) out.history = tok;
  }
  return out;
}
function tileVideo(t) {
  const type = t.contentType;
  if (type !== 'TILE_CONTENT_TYPE_VIDEO' && type !== 'TILE_CONTENT_TYPE_SHORTS') return null;
  const id = t.onSelectCommand?.watchEndpoint?.videoId || t.onSelectCommand?.reelWatchEndpoint?.videoId || t.contentId;
  if (!/^[\w-]{11}$/.test(id || '')) return null;
  const lines = tileLines(t), flat = lines.flat();
  const published = flat.find((x) => /\bago\b|^(streamed|premiered)/i.test(x)) || '';
  const views = flat.find((x) => /\b(views?|watching)\b/i.test(x)) || '';
  const first = lines[0]?.[0] || '';
  const duration = (t.header?.tileHeaderRenderer?.thumbnailOverlays || []).map((o) => rt(o.thumbnailOverlayTimeStatusRenderer?.text)).find(Boolean) || '';
  return {
    id, title: rt(t.metadata?.tileMetadataRenderer?.title), channel: first && first !== views && first !== published ? first : '',
    channelId: /"browseId":"(UC[\w-]{22})"/.exec(JSON.stringify(t))?.[1] || '', channelThumb: '',
    views, published, duration, thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, isShort: type === 'TILE_CONTENT_TYPE_SHORTS',
    tokens: tileTokens(t),
    watchedPct: Number((t.header?.tileHeaderRenderer?.thumbnailOverlays || []).map((o) => o.thumbnailOverlayResumePlaybackRenderer?.percentDurationWatched).find((x) => x != null)) || 0,
  };
}
const tileVideos = (tiles) => { const seen = new Set(); return tiles.map(tileVideo).filter((v) => v && !seen.has(v.id) && seen.add(v.id)); };
function tilePlaylist(t) {
  if (t.contentType !== 'TILE_CONTENT_TYPE_PLAYLIST' || !t.contentId) return null;
  return { id: t.contentId, title: rt(t.metadata?.tileMetadataRenderer?.title), count: '', meta: tileLines(t).flat().join(' • '), thumb: tileThumb(t) };
}
function tileChannel(t) {
  if (t.contentType !== 'TILE_CONTENT_TYPE_CHANNEL' || !/^UC[\w-]{22}$/.test(t.contentId || '')) return null;
  const l = tileLines(t).flat();
  return { id: t.contentId, name: rt(t.metadata?.tileMetadataRenderer?.title), handle: l[0] || '', avatar: tileThumb(t) };
}
const PRIVATE_LISTS = { WL: 'Watch later', LL: 'Liked videos' };
async function privatePlaylist(id) {
  const i = await authed();
  const vids = tileVideos(await tvPages(i, 'VL' + id, 12));
  return { id, title: PRIVATE_LISTS[id] || 'Playlist', author: 'You', total: String(vids.length), videos: vids };
}
const txt = (t) => {
  if (t == null) return '';
  if (typeof t === 'string') return t;
  if (typeof t.text === 'string') return t.text;
  const s = t.toString?.();
  return s && s !== '[object Object]' ? s : '';
};
const fixUrl = (u) => (typeof u === 'string' && u.startsWith('//') ? 'https:' + u : u || '');
const thumb = (a) => (a && a.length ? fixUrl(a[a.length - 1].url) : '');

function mapVideo(v) {
  const id = v.id || v.video_id || v.content_id || v.on_tap_endpoint?.payload?.videoId;
  if (!id) return null;
  return {
    id,
    title: txt(v.title) || txt(v.metadata?.title) || txt(v.overlay_metadata?.primary_text),
    channel: txt(v.author?.name) || txt(v.short_byline_text) || '',
    channelId: v.author?.id || '',
    channelThumb: thumb(v.author?.thumbnails),
    views: txt(v.short_view_count) || txt(v.view_count) || txt(v.overlay_metadata?.secondary_text) || '',
    published: txt(v.published) || '',
    duration: txt(v.duration) || v.length_text?.text || '',
    thumb: thumb(v.thumbnails) || (Array.isArray(v.thumbnail) ? thumb(v.thumbnail) : '') || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    isShort: v.type === 'ShortsLockupView' || v.type === 'ReelItem',
    snippet: txt(v.description_snippet) || (v.snippets || []).map((s) => txt(s.text)).join(' '),
    badges: [v.is_live || v.is_upcoming ? (v.is_live ? 'LIVE' : 'UPCOMING') : '', ...(v.badges || []).map((b) => b.label || txt(b.text) || '')].filter(Boolean).slice(0, 4),
    verified: !!v.author?.is_verified,
    watchedPct: Number((v.thumbnail_overlays || []).find((o) => o.type === 'ThumbnailOverlayResumePlayback')?.percent_duration_watched) || 0,
  };
}

function collectVideos(nodes, out = []) {
  for (const n of nodes || []) {
    if (['Video', 'Movie', 'CompactVideo', 'GridVideo', 'PlaylistVideo', 'ReelItem', 'ShortsLockupView'].includes(n.type)) {
      const m = mapVideo(n);
      if (m) out.push(m);
    } else if (n.type === 'LockupView' && n.content_type === 'VIDEO') {
      const id = n.content_id;
      const meta = n.metadata;
      const rows = meta?.metadata?.metadata_rows || [];
      const parts = rows.flatMap((r) => (r.metadata_parts || []).map((p) => txt(p.text))).filter(Boolean);
      // Layout differs between search results ([channel, views, date]) and channel tabs ([views, date]),
      // so classify each part by what it looks like instead of by position.
      const isDate = (p) => /\bago\b|^(streamed|premiered|scheduled)/i.test(p);
      const isViews = (p) => /\b(views?|watching|waiting)\b/i.test(p);
      const published = parts.find(isDate) || '';
      // Related videos send the count bare ("277K"), with no word to go by. It sits in the same row as the date, which keeps a
      // channel whose name is a number from being taken for one.
      const dateRow = rows.map((r) => (r.metadata_parts || []).map((p) => txt(p.text))).find((r) => r.some(isDate)) || [];
      const bare = dateRow.find((p) => /^\d+(\.\d+)?[KMB]?$/.test(p));
      const views = parts.find(isViews) || (bare ? bare + ' views' : '');
      const channel = parts.find((p) => p !== published && p !== views) || '';
      let duration = '';
      try {
        for (const o of n.content_image?.overlays || []) for (const b of o.badges || []) if (/^\d+:\d{2}/.test(txt(b.text))) duration = txt(b.text);
      } catch {}
      let channelId = '';
      try { channelId = /UC[\w-]{22}/.exec(JSON.stringify(meta?.metadata || {}))?.[0] || ''; } catch {}
      out.push({
        id, title: txt(meta?.title), channel, channelId, channelThumb: fixUrl(meta?.image?.avatar?.image?.[0]?.url),
        views, published, duration, thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, isShort: false,
      });
    } else {
      const inner = n.contents || n.items || n.content?.contents || n.videos;
      if (Array.isArray(inner)) collectVideos(inner, out);
    }
  }
  return out;
}


function mapPlaylist(p) {
  const id = p.id || p.content_id;
  if (!id) return null;
  if (p.type === 'LockupView') {
    let count = '';
    try { for (const o of p.content_image?.overlays || []) for (const b of o.badges || []) if (/\d/.test(txt(b.text))) count = txt(b.text); } catch {}
    return { id, title: txt(p.metadata?.title), count, thumb: thumb(p.content_image?.primary_thumbnail?.image) };
  }
  return { id, title: txt(p.title), count: txt(p.video_count) || txt(p.video_count_short) || '', thumb: thumb(p.thumbnails) || thumb(p.thumbnail) };
}
function collectPlaylists(nodes, out = []) {
  for (const n of nodes || []) {
    if (['Playlist', 'GridPlaylist'].includes(n.type) || (n.type === 'LockupView' && (n.content_type === 'PLAYLIST' || n.content_type === 'STATION'))) { const m = mapPlaylist(n); if (m) out.push(m); }
    else { const inner = n.contents || n.items || n.content?.contents; if (Array.isArray(inner)) collectPlaylists(inner, out); }
  }
  return out;
}
// ---------- channel helpers ----------
const chanCache = new Map(), chanConts = new Map();
async function getChannel(id) {
  if (!/^UC[\w-]{22}$/.test(id || '')) throw new Error('Not a channel id.');
  const hit = chanCache.get(id);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.ch;
  const ch = await (await innertube()).getChannel(id);
  chanCache.set(id, { ch, at: Date.now() });
  while (chanCache.size > 20) chanCache.delete(chanCache.keys().next().value);
  return ch;
}
function mapChannelNode(n) {
  const id = n.id || n.content_id;
  if (!/^UC[\w-]{22}$/.test(id || '')) return null;
  const parts = (n.metadata?.metadata?.metadata_rows || []).flatMap((r) => (r.metadata_parts || []).map((p) => txt(p.text))).filter(Boolean);
  return {
    id, name: txt(n.author?.name) || txt(n.title) || txt(n.metadata?.title),
    avatar: thumb(n.author?.thumbnails) || thumb(n.thumbnails) || fixUrl(n.content_image?.image?.[0]?.url),
    subs: txt(n.subscribers) || parts.find((p) => /subscribers?/i.test(p)) || '', handle: parts.find((p) => p.startsWith('@')) || '',
  };
}

// ---------- comment helpers ----------
const commentThreads = new Map(), commentViews = new Map(), commentFeeds = new Map(), replyMore = new Map();
const capMap = (map, n) => { while (map.size > n) map.delete(map.keys().next().value); };
// A post on a channel's Posts tab: words, plus pictures, a video, a playlist or a poll.
function mapPost(p) {
  if (!p?.id) return null;
  const a = p.attachment, largest = (t) => fixUrl([...(t || [])].sort((x, y) => (y.width || 0) - (x.width || 0))[0]?.url);
  const post = {
    id: p.id, author: txt(p.author?.name), avatar: fixUrl(p.author?.thumbnails?.[0]?.url), published: txt(p.published), text: txt(p.content),
    likes: txt(p.vote_count), comments: txt(p.action_buttons?.reply_button?.text), images: [], video: null, poll: null, playlist: null,
  };
  if (a?.type === 'BackstageImage') post.images = [largest(a.image)];
  else if (a?.type === 'PostMultiImage') post.images = (a.images || []).map((x) => largest(x.image));
  else if (a?.type === 'Video') post.video = mapVideo(a);
  else if (a?.type === 'Playlist') post.playlist = collectPlaylists([a])[0] || null;
  else if (a?.choices) post.poll = { total: txt(a.total_votes), choices: a.choices.map((c) => txt(c.text)) };
  post.images = post.images.filter(Boolean);
  return post;
}

function mapComment(cm, level = 0) {
  if (!cm || !cm.comment_id) return null;
  commentViews.set(cm.comment_id, cm); capMap(commentViews, 900);
  const likes = String(cm.like_count ?? '');
  return {
    id: cm.comment_id, author: txt(cm.author?.name), authorId: cm.author?.id || '',
    avatar: fixUrl(cm.author?.thumbnails?.[0]?.url || cm.author?.avatar_thumbnail_url || ''),
    text: txt(cm.content), likes: likes && likes !== '0' ? likes : '', liked: !!cm.is_liked,
    published: typeof cm.published_time === 'string' ? cm.published_time : txt(cm.published_time),
    isOwner: !!cm.author_is_channel_owner, pinned: !!cm.is_pinned, hearted: !!cm.is_hearted, member: !!cm.is_member, level,
  };
}

// The stats pings are not innertube calls, so the library does not attach the sign-in to them; do it here.
async function statsPing(i, url, client, params) {
  const u = new URL(url.replace('https://s.', 'https://www.'));
  u.searchParams.set('ns', 'yt'); u.searchParams.set('ver', '2');
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const oauth = i.session.oauth;
  if (oauth.shouldRefreshToken()) await oauth.refreshAccessToken();
  return nativeFetch(u.toString(), { headers: { Authorization: `Bearer ${oauth.oauth2_tokens.access_token}`, 'User-Agent': 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version' } });
}

const relInfos = new Map(); // the loaded video pages, kept so more suggested videos can be fetched from them
const chanOfVideo = new Map();
const infoCache = new Map(), captionUrls = new Map();
let prefetching = 0;
function videoInfo(id) {
  const hit = infoCache.get(id);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.p;
  const p = (async () => {
    const i = await innertube();
    let info;
    for (let n = 0; ; n++) {   // the library now and then trips on a half-ready session or an odd answer; asking again works
      try { info = await i.getInfo(id); break; }
      catch (e) { if (n >= 2) throw e; console.log('[t] video details failed (' + String(e && e.message || e).slice(0, 80) + '), asking again'); await new Promise((r) => setTimeout(r, 500 * (n + 1))); }
    }
    const b = info.basic_info;
    const related = collectVideos(info.watch_next_feed || []);
    relInfos.set(id, info); if (relInfos.size > 8) relInfos.delete(relInfos.keys().next().value);
    const r = {
      id, title: b.title || txt(info.primary_info?.title), channel: b.author || txt(info.secondary_info?.owner?.author?.name), channelId: b.channel_id || info.secondary_info?.owner?.author?.id,
      views: b.view_count ?? (parseInt(String(txt(info.primary_info?.view_count?.view_count)).replace(/[^\d]/g, ''), 10) || undefined), likes: b.like_count, description: b.short_description || txt(info.secondary_info?.description),
      duration: b.duration, keywords: b.keywords || [], isLive: b.is_live, hasChat: !!info.livechat && !info.livechat.is_replay,
      published: txt(info.primary_info?.published) || '',
      relative: txt(info.primary_info?.relative_date) || '',
      channelThumb: thumb(info.secondary_info?.owner?.author?.thumbnails) || '',
      subs: (() => { const t = txt(info.secondary_info?.owner?.subscriber_count) || ''; return /^n\/?a$/i.test(t.trim()) ? '' : t; })(),   // ("N/A" when the channel hides its count)
      related,
      loudnessDb: (() => { const v = info.page?.[0]?.player_config?.audio_config?.loudness_db; return typeof v === 'number' ? v : null; })(),
      storyboard: (() => {
        try {
          const bs = (info.storyboards?.boards || []).filter((b) => b.template_url && b.thumbnail_width >= 80 && b.thumbnail_count > 0);
          const b = bs.find((x) => x.thumbnail_width === 160) || bs[bs.length - 1]; if (!b) return null;
          return { url: b.template_url, w: b.thumbnail_width, h: b.thumbnail_height, cols: b.columns, rows: b.rows, count: b.thumbnail_count, interval: b.interval };
        } catch { return null; }
      })(),
      chapters: (() => {
        try {
          const mm = info.player_overlays?.decorated_player_bar?.player_bar?.markers_map;
          const ch = mm?.find((m) => m.marker_key === 'DESCRIPTION_CHAPTERS')?.value?.chapters || [];
          return ch.map((c) => ({ t: (c.time_range_start_millis || 0) / 1000, title: c.title?.text || String(c.title || ''), thumb: fixUrl((c.thumbnail || [])[0]?.url || '') })).filter((c) => c.title);
        } catch { return []; }
      })(),
    };
    // Captions come with the details, so no second yt-dlp run is needed just to list them.
    let tracks = (info.captions?.caption_tracks || []).filter((t) => t.base_url && t.language_code);
    if (!tracks.length) {   // the web answer often leaves the caption list out; the app clients still give it
      for (const client of ['IOS', 'ANDROID', 'TV_EMBEDDED']) {
        try {
          const alt = await i.getBasicInfo(id, { client });
          tracks = (alt.captions?.caption_tracks || []).filter((t) => t.base_url && t.language_code);
          if (tracks.length) { console.log('[t] captions found through the ' + client + ' client (' + tracks.length + ')'); break; }
        } catch {}
      }
    }
    captionUrls.set(id, tracks.map((t) => ({ lang: t.language_code, auto: t.kind === 'asr', url: t.base_url })));
    capMap(captionUrls, 60);
    r.captionTracks = tracks.map((t) => ({ lang: t.language_code, name: String(t.name?.text || t.language_code).replace(/\s*\(auto-generated\)/i, ' (auto)'), auto: t.kind === 'asr' }));
    return r;
  })();
  infoCache.set(id, { p, at: Date.now() }); capMap(infoCache, 40);
  p.catch(() => infoCache.delete(id));
  return p;
}


// ---------- yt-dlp on the phone (the shell runs it) ----------
const DEF = { quality: '1080', fps: 0, codec: 'auto', maxVideoBitrate: 0, audioCodec: 'auto', maxAudioBitrate: 0, dataSaverRes: '480', powerRes: '720' };
const cfg2 = () => ({ ...DEF, ...store.read() });
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
function vcodecFilter(c) {
  return c === 'avc1' ? "[vcodec^=avc1]" : c === 'vp9' ? "[vcodec~='^vp0?9']" : c === 'av01' ? "[vcodec^=av01]" : '';
}
function acodecFilter(c) { return c === 'aac' ? '[acodec^=mp4a]' : c === 'opus' ? '[acodec=opus]' : ''; }
// Streaming format: strictest match first, then progressively looser fallbacks so something always plays.
// Highest bitrate first: at the chosen resolution take the format with the most video and audio bitrate (yt-dlp's own
// default order prefers newer codecs even when they carry less data).
// 'lang' goes first so the original audio always wins over dubbed tracks (the bitrate order alone picked a dub on some videos).
const sortArgs = (c, cap = 0) => {
  const f = [];
  if (c.audioLang !== 'any') f.push('lang');
  // The size cap is part of the order, not a filter on height: an upright 1080p video is 1920 high, and a height filter held
  // it to 480p. yt-dlp's "res" is the shorter side, and "res:1080" takes the largest that does not pass it.
  if (cap) f.push('res:' + cap);
  // 'proto' keeps plain https formats ahead of the HLS ones: HLS lists an estimated peak bitrate that is often far above what the
  // file really holds, so sorting by it picked slow-starting HLS streams with no extra quality.
  if (c.maxBitrate !== false) f.push(...(cap ? [] : ['res']), 'fps', 'proto', 'vbr', 'tbr', 'abr', 'asr');
  return f.length ? ['-S', f.join(',')] : [];
};
// A specific audio language (say "es") is asked for first; if the video has no such track the normal pick is used.
const audioLangFilter = (c) => (/^[a-z]{2,3}(-[A-Za-z0-9]+)?$/.test(c.audioLang || '') ? `[language^=${c.audioLang}]` : '');
// Only AAC and Opus: a video with surround sound also offers Dolby tracks (AC-3, E-AC-3) with the highest bitrate, and the bitrate order picked
// one of those, which many players cannot decode (on the desktop app it left videos without any sound). Stereo goes first, as everywhere else here.
const PLAYABLE_AUDIO = "[acodec~='^(mp4a|opus)']", STEREO = '[audio_channels<=?2]';
// The largest picture wanted, as its shorter side in pixels ("1080p" is 1080 wide on an upright video); 0 for no limit.
// Data saver and power saving lower it.
function sizeCap(quality, c, perf = {}) {
  if (quality === 'audio') return 0;
  const cap = quality === 'best' || quality === 'auto' ? 0 : num(quality) || 0; // 'auto' is the highest the video offers
  const lim = Math.min(perf.data ? num(c.dataSaverRes) || 480 : Infinity, perf.power ? num(c.powerRes) || 720 : Infinity);
  return Number.isFinite(lim) ? (cap ? Math.min(cap, lim) : lim) : cap;
}
function streamFormat(quality, c, perf = {}) {
  const abrCap = perf.data ? Math.min(num(c.maxAudioBitrate) || 999, 96) : num(c.maxAudioBitrate);
  const abr = abrCap && abrCap < 999 ? `[abr<=${abrCap}]` : '';
  const ac = acodecFilter(c.audioCodec) || PLAYABLE_AUDIO;   // the codec chosen in Settings, otherwise any the player can play
  const lf = audioLangFilter(c);
  const no = (perf.avoid || []).map((i) => `[format_id!^=${i}]`).join('');   // sound formats the player already failed on for this video
  if (quality === 'audio') return [lf && `ba${lf}${ac}${STEREO}${abr}${no}`, `ba${ac}${STEREO}${abr}${no}`, `ba${ac}${abr}${no}`, `ba${PLAYABLE_AUDIO}${no}`, `ba${abr}${no}`, `ba${no}`].filter(Boolean).filter((f, i, all) => all.indexOf(f) === i).join('/');
  const cap = sizeCap(quality, c, perf);
  const fps = num(c.fps) ? `[fps<=${num(c.fps)}]` : '';
  const br = num(c.maxVideoBitrate) ? `[tbr<=${num(c.maxVideoBitrate)}]` : '';
  // "auto" prefers H.264 up to 1080p (best hardware decoding); above that YouTube only offers VP9/AV1.
  const vc = c.codec === 'auto' ? (cap && cap <= 1080 ? vcodecFilter('avc1') : '') : vcodecFilter(c.codec);
  // strictest first; a plain combined stream comes before a sound the player cannot play (a picture without sound is the last resort)
  return [lf && `bv*${fps}${br}${vc}+ba${lf}${ac}${STEREO}${abr}${no}`, `bv*${fps}${br}${vc}+ba${ac}${STEREO}${abr}${no}`, `bv*${fps}${br}${vc}+ba${ac}${abr}${no}`, `bv*${fps}${br}+ba${PLAYABLE_AUDIO}${abr}${no}`, `bv*${fps}+ba${PLAYABLE_AUDIO}${no}`, `bv*+ba${PLAYABLE_AUDIO}${no}`, `b`, `bv*+ba${no}`].filter(Boolean).filter((f, i, all) => all.indexOf(f) === i).join('/');
}
window.__yd = {};
window.__ytdlpDone = (id, out, err) => { const p = window.__yd[id]; if (!p) return; delete window.__yd[id]; if (err) p.rej(new Error(err)); else p.res(out); };
const engineReady = () => !!(window.AndroidBridge && window.AndroidBridge.ytdlp);
const ytdlp = (args) => new Promise((res, rej) => {
  const id = Math.random().toString(36).slice(2); window.__yd[id] = { res, rej };
  window.AndroidBridge.ytdlp(id, JSON.stringify(args));
});
// Tries stream addresses before the player gets them, and finds the plain 360p stream when nothing else works (see streamcheck.js).
const checks = makeChecks({ fetch: nativeFetch, ua: () => navigator.userAgent, ytdlp: (a) => ytdlp(a), log: (level, msg) => dlog(level, msg) });
const ytdlpCache = new Map();
const ytdlpForget = (id) => { for (const k of [...ytdlpCache.keys()]) if (k.startsWith(JSON.stringify([id]).slice(0, -1) + ',')) ytdlpCache.delete(k); };   // (the lookups of this video)
async function ytdlpStreams(id, quality, perf) {
  const c = cfg2(), q = quality || c.quality || 'auto', key = JSON.stringify([id, q, c.codec, c.fps, c.audioCodec, c.audioLang, c.maxVideoBitrate, c.maxAudioBitrate, !!perf?.data, !!perf?.power, (perf?.avoid || []).join('.')]);
  const hit = ytdlpCache.get(key); if (hit && Date.now() - hit.at < 25 * 60 * 1000) return hit.v;
  const args = ['-g', '-f', streamFormat(q, c, perf || {}), ...sortArgs(perf?.data || perf?.power ? { maxBitrate: false, audioLang: 'any' } : c, sizeCap(q, c, perf || {})), '--no-playlist', `https://www.youtube.com/watch?v=${id}`];
  // Skipping yt-dlp's HLS lookup saves most of a second; the odd video that only has HLS is asked again the full way.
  const out = await ytdlp(['--extractor-args', 'youtube:skip=hls', ...args]).catch(() => ytdlp(args));
  const lines = out.trim().split('\n').filter(Boolean);
  if (!lines.length) throw new Error('No playable stream found.');
  const v = q === 'audio' ? { video: null, audio: lines[0] } : lines.length > 1 ? { video: lines[0], audio: lines[1] } : { video: lines[0], audio: null };
  ytdlpCache.set(key, { v, at: Date.now() }); capMap(ytdlpCache, 20);
  return v;
}

// ---------- streams: youtubei.js asks YouTube as the Android app does and unscrambles the addresses; the page plays them directly ----------
const cfg = () => store.read();
const resolveCache2 = new Map();
// A picture's size as YouTube names it: the shorter side, so an upright 1080x1920 is 1080p.
const shortSide = (f) => Math.min(f.width || f.height || 0, f.height || 0);
const heightOf = (q) => (q === 'auto' || !q ? 1080 : /^\d+$/.test(String(q)) ? +q : 1080);
async function pickStreams(id, quality, clients, avoid) {
  const yti = await innertube();
  let info = null, fallback = null, lastErr = null;
  const usable = (f) => f.url || f.signature_cipher || f.cipher;   // some entries come without an address (they cannot be played)
  // The iOS client hands out addresses for every size; the Android one now leaves the separate video and sound out, so it is only a fallback.
  for (const client of clients || ['IOS', 'ANDROID', 'ANDROID_VR', 'TV_EMBEDDED']) {
    try {
      const t1 = Date.now(); const i = await yti.getBasicInfo(id, { client }); console.log('[t] ' + client + ' info ' + (Date.now() - t1) + ' ms');
      const sd0 = i.streaming_data, ad = (sd0?.adaptive_formats || []).filter(usable);
      if (ad.some((f) => f.has_video) && ad.some((f) => f.has_audio)) { info = i; break; }
      if (!fallback && (sd0?.formats || []).some(usable)) fallback = i;
      lastErr = new Error(i.playability_status?.reason || i.playability_status?.status || 'No streams');
    } catch (e) { lastErr = e; }
  }
  info = info || fallback;
  if (!info) throw new Error(lastErr?.message || 'No playable stream found.');
  const sd = info.streaming_data, player = yti.session.player;
  const url = async (f) => (f.url || (await f.decipher(player)));
  const want = cfg().audioLang;
  const audios = (sd.adaptive_formats || []).filter((f) => f.has_audio && !f.has_video && usable(f) && !f.is_drc);
  let aud = audios;
  const lang = (f) => f.language || f.audio_track?.id?.split('.')?.[0] || '';
  if (want && want !== 'original' && audios.some((f) => lang(f).startsWith(want))) aud = audios.filter((f) => lang(f).startsWith(want));
  else { const orig = audios.filter((f) => f.audio_track?.audio_is_default); if (orig.length) aud = orig; }
  if (avoid?.length) { const a = aud.filter((f) => !avoid.map(String).includes(String(f.itag))); if (a.length) aud = a; }   // formats the player could not play
  const ac = cfg().audioCodec, opus = aud.filter((f) => /opus/.test(f.mime_type)), mp4a = aud.filter((f) => /mp4a/.test(f.mime_type));
  const pool = ac === 'opus' && opus.length ? opus : mp4a.length ? mp4a : aud;   // AAC plays everywhere unless Opus is asked for
  const bestAudio = pool.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
  if (quality === 'audio') { if (!bestAudio) throw new Error('No audio stream.'); return { video: null, audio: await url(bestAudio), dur: info.basic_info.duration }; }
  const h = heightOf(quality);
  const vids = (sd.adaptive_formats || []).filter((f) => f.has_video && !f.has_audio && f.height && shortSide(f) <= h && usable(f));
  const avc = vids.filter((f) => /avc1/.test(f.mime_type)), vp9 = vids.filter((f) => /vp09|vp9/.test(f.mime_type));
  // H.264 decodes in hardware on nearly every phone; VP9 only for sizes H.264 does not offer
  const cc = cfg().codec, av1 = vids.filter((f) => /av01/.test(f.mime_type));
  const bestH = Math.max(0, ...vids.map(shortSide));
  const pickFrom = cc === 'vp9' && vp9.length ? vp9 : cc === 'av01' && av1.length ? av1 : avc.some((f) => shortSide(f) === bestH) ? avc : vp9.length ? vp9 : vids;
  const video = pickFrom.sort((a, b) => shortSide(b) - shortSide(a) || (b.bitrate || 0) - (a.bitrate || 0))[0];
  if (video && bestAudio) return { video: await url(video), audio: await url(bestAudio), height: video.height, dur: info.basic_info.duration };
  // fall back to a combined stream (360p)
  const comb = (sd.formats || []).filter(usable).sort((a, b) => (b.height || 0) - (a.height || 0))[0];
  if (!comb) throw new Error('No playable stream found.');
  return { video: await url(comb), audio: null, height: comb.height, dur: info.basic_info.duration };
}

// Two lookups at a time, at most six waiting: looking up every video on screen at once froze the page.
const prefetchQ = [];
function pumpPrefetch() {
  while (prefetching < 2 && prefetchQ.length) {
    const id = prefetchQ.shift(); prefetching++;
    videoInfo(id).catch(() => {}).finally(() => { prefetching--; pumpPrefetch(); });
  }
}
// The first page of comments. youtubei.js builds the comments request token itself, and for some videos YouTube answers that with an empty page
// ("The comments page did not have any content"). The website instead takes the token from the watch page, so that is the second way to ask.
async function firstComments(i, id, sort) {
  const newest = sort === 'NEWEST_FIRST';
  let lastErr;
  for (let n = 0; n < 2; n++) {   // a dropped connection is common enough to ask once more
    try { return await i.getComments(id, newest ? 'NEWEST_FIRST' : 'TOP_COMMENTS'); }
    catch (e) { lastErr = e; if (!/fetch failed|Failed to fetch|ECONN|ETIMEDOUT|socket|network/i.test(String(e && (e.message || e)))) break; await new Promise((r) => setTimeout(r, 500)); }
  }
  try {
    const nx = await i.actions.execute('/next', { videoId: id, parse: false });
    const s = JSON.stringify(nx.data);
    let tok = newest ? /"title":"Newest first"[\s\S]{0,800}?"token":"([^"]+)"/.exec(s)?.[1] : null;
    if (!tok) tok = /"sectionIdentifier":"comment-item-section"[\s\S]{0,4000}?"token":"([^"]+)"/.exec(s)?.[1];
    if (!tok) throw new Error(/isn.t available|unavailable/i.test(s) ? 'This video is not available.' : 'Comments are turned off for this video.');
    const res = await i.actions.execute('/next', { continuation: tok });
    return new YT.Comments(i.actions, res.data);
  } catch (e2) { throw e2; }
}

export const handlers = {
  async 'yt:search'(q, filters = {}) {
    const i = await innertube();
    const res = await i.search(q, filters);
    return { videos: collectVideos(res.results || []), playlists: collectPlaylists(res.results || []), channels: (res.results || []).filter((r) => r.type === 'Channel').map((c) => ({ id: c.id, name: txt(c.author?.name), thumb: thumb(c.author?.thumbnails), subs: txt(c.subscriber_count) })) };
  },
  async 'yt:suggest'(q) {
    const i = await innertube();
    return i.getSearchSuggestions(q);
  },
  async 'yt:video'(id) { checkId(id); return videoInfo(id); },
  // Starts resolving a video's stream and details ahead of time (hovering a video, the next one in line), so opening it is quick.
  // Starts looking a video up ahead of time (hovering, the next one in line).
  'yt:prefetch'(id, perf, urgent) {
    checkId(id);
    if (!prefetchQ.includes(id)) { urgent ? prefetchQ.unshift(id) : prefetchQ.push(id); while (prefetchQ.length > 6) prefetchQ.pop(); }
    pumpPrefetch();
    return true;
  },
  // ----- comments: pages, replies, and (signed in) reply / like -----
  async 'yt:comments'(id, sort, cont) {
    if (!cont) checkId(id);
    let feed, first = false;
    if (cont) {
      const prev = commentFeeds.get(cont); if (!prev) throw new Error('That list expired. Reload the comments.');
      // the list stays available until the next page has really arrived, so "Try again" after a dropped connection still works
      for (let n = 0; ; n++) { try { feed = await prev.getContinuation(); break; } catch (e) { if (n >= 1 || !/fetch failed|Failed to fetch|ECONN|ETIMEDOUT|socket|network/i.test(String(e && e.message))) throw e; await new Promise((r) => setTimeout(r, 500)); } }
      commentFeeds.delete(cont);
    } else {
      feed = await firstComments(await innertube(), id, sort); first = true;
    }
    let more = null;
    if (feed.has_continuation) { more = crypto.randomBytes(6).toString('hex'); commentFeeds.set(more, feed); capMap(commentFeeds, 30); }
    const comments = (feed.contents || []).map((th) => {
      const c = mapComment(th.comment); if (!c) return null;
      c.hasReplies = !!th.has_replies; c.replies = String(th.comment?.reply_count || '');
      commentThreads.set(c.id, th); capMap(commentThreads, 400);
      return c;
    }).filter(Boolean);
    return { comments, more: !!more && more, total: first ? txt(feed.header?.comments_count) : undefined };
  },
  async 'yt:postComments'(postId, channelId) {
    if (!/^[\w-]{10,60}$/.test(String(postId || '')) || !/^UC[\w-]{22}$/.test(String(channelId || ''))) throw new Error('Bad post.');
    const feed = await (await innertube()).getPostComments(postId, channelId);
    return (feed.contents || []).map((th) => mapComment(th.comment)).filter(Boolean);
  },
  async 'yt:replies'(commentId, more) {
    // This comment format returns reply items directly (the library's own helper expects threads), so fetch them here.
    const th = commentThreads.get(commentId); if (!th) throw new Error('Reload the comments to see replies.');
    let endpoint;
    if (more) { endpoint = replyMore.get(commentId); if (!endpoint) throw new Error('There are no more replies.'); }
    else { endpoint = th.comment_replies_data?.contents?.[0]?.endpoint; if (!endpoint) throw new Error('This comment has no replies.'); }
    const resp = await endpoint.call((await innertube()).actions, { parse: true });
    const found = []; let next = null;
    for (const act of resp.on_response_received_endpoints || []) {
      for (const n of act.contents || []) {
        if (n.type === 'CommentView') found.push(n);
        else if (n.type === 'CommentThread' && n.comment) found.push(n.comment);
        else if (n.type === 'ContinuationItem') next = n.button?.endpoint || n.endpoint;
      }
    }
    if (next) replyMore.set(commentId, next); else replyMore.delete(commentId);
    return { replies: found.map((c) => mapComment(c, 1)).filter(Boolean), more: !!next };
  },
  async 'me:commentReply'(commentId, text) {
    const cm = commentViews.get(commentId); if (!cm) throw new Error('Reload the comments and try again.');
    if (!String(text).trim()) throw new Error('Reply is empty.');
    cm.setActions((await authed()).actions); await cm.reply(String(text)); return true;
  },
  async 'me:commentLike'(commentId, on) {
    const cm = commentViews.get(commentId); if (!cm) throw new Error('Reload the comments and try again.');
    cm.setActions((await authed()).actions); if (on) await cm.like(); else await cm.unlike(); return true;
  },
  async 'yt:channelInfo'(id) {
    const ch = await getChannel(id);
    const hc = ch.header?.content;
    const rows = (hc?.metadata?.metadata_rows || []).map((r) => (r.metadata_parts || []).map((p) => txt(p.text))).flat();
    const imgUrl = (x) => fixUrl((Array.isArray(x) ? x : x?.image || x?.thumbnails || []).map((t) => t.url).slice(-1)[0]);
    const desc = typeof hc?.description?.description === 'string' ? hc.description.description : txt(hc?.description?.description);
    return {
      id, name: txt(hc?.title?.text) || txt(hc?.title) || txt(ch.metadata?.title),
      handle: rows.find((x) => x.startsWith('@')) || '', subs: rows.find((x) => /subscribers?/i.test(x)) || '', videosCount: rows.find((x) => /\bvideos?\b/i.test(x)) || '',
      avatar: (imgUrl(hc?.image?.avatar) || thumb(ch.metadata?.avatar)).replace(/=s\d+-/, '=s176-'),
      banner: imgUrl(hc?.banner?.image || hc?.banner).replace(/=w\d+-/, '=w1707-'),
      description: desc || ch.metadata?.description || '',
      tabs: [...(ch.tabs || []).filter((t) => ['Home', 'Videos', 'Shorts', 'Live', 'Playlists'].includes(t)), ...(ch.tabs?.some((t) => t === 'Posts' || t === 'Community') ? ['Posts'] : []), 'About'],
    };
  },
  async 'yt:channelTab'(id, tab, sort, cont) {
    const pack = (feed, shape) => {
      let more = null;
      if (feed.has_continuation) { more = crypto.randomBytes(6).toString('hex'); chanConts.set(more, feed); while (chanConts.size > 30) chanConts.delete(chanConts.keys().next().value); }
      return { ...shape(feed), more, sorts: Array.isArray(feed.filters) && feed.filters.length ? feed.filters : null };
    };
    const vids = (feed) => ({ videos: collectVideos(feed.videos || []) });
    const lists = (feed) => ({ playlists: collectPlaylists(feed.playlists || feed.videos || []) });
    const posts = (feed) => ({ posts: (feed.posts || []).map(mapPost).filter(Boolean) });
    if (cont) {
      const feed = chanConts.get(cont); if (!feed) throw new Error('That list expired. Reload the tab.');
      chanConts.delete(cont);
      return pack(await feed.getContinuation(), tab === 'Playlists' ? lists : tab === 'Posts' ? posts : vids);
    }
    const ch = await getChannel(id);
    const sorted = async (feed) => (sort && sort !== 'Latest' && Array.isArray(feed.filters) && feed.filters.includes(sort) ? feed.applyFilter(sort) : feed);
    if (tab === 'Videos') return pack(await sorted(await ch.getVideos()), vids);
    if (tab === 'Shorts') return pack(await sorted(await ch.getShorts()), vids);
    if (tab === 'Live') return pack(await sorted(await ch.getLiveStreams()), vids);
    if (tab === 'Playlists') return pack(await ch.getPlaylists(), lists);
    if (tab === 'Posts') return pack(await ch.getCommunity(), posts);
    if (tab === 'About') {
      const m = (await ch.getAbout()).metadata || {};
      const links = (m.links || []).map((l) => {
        // Each link keeps its real address behind a YouTube redirect (the "q" parameter).
        let url = l.link?.endpoint?.payload?.url || l.link?.runs?.[0]?.endpoint?.payload?.url || l.endpoint?.metadata?.url || '';
        try { const u = new URL(url); if (u.pathname === '/redirect') url = u.searchParams.get('q') || url; } catch {}
        return { title: txt(l.title), text: txt(l.link), url, icon: fixUrl(l.favicon?.[0]?.url) };
      }).filter((l) => /^https?:\/\//.test(l.url));
      return { about: { description: txt(m.description), subs: txt(m.subscriber_count), videos: txt(m.video_count), views: txt(m.view_count), joined: txt(m.joined_date), country: txt(m.country), links } };
    }
    // Home: the channel's own shelves (radios, mixes, featured channels, ...)
    const h = await ch.getHome(), shelves = [];
    for (const sh of h.shelves || []) {
      const items = sh.content?.items || sh.content?.contents || [];
      const s = { title: txt(sh.title), videos: collectVideos(items), playlists: collectPlaylists(items), channels: items.map(mapChannelNode).filter(Boolean) };
      if (s.videos.length || s.playlists.length || s.channels.length) shelves.push(s);
    }
    if (!shelves.length) { const v = collectVideos(h.videos || []); if (v.length) shelves.push({ title: 'Videos', videos: v, playlists: [], channels: [] }); }
    return { shelves };
  },
  // Just the picture of a channel, for places where the lists YouTube sent did not carry one.
  async 'yt:avatar'(id, videoId) {
    // A video can stand in for the channel (the TV lists name no channel): find it first.
    if (!/^UC[\w-]{22}$/.test(String(id || ''))) {
      checkId(videoId);
      id = chanOfVideo.get(videoId) || (await (await innertube()).getBasicInfo(videoId)).basic_info?.channel_id;
      if (!/^UC[\w-]{22}$/.test(String(id || ''))) throw new Error('No channel for that video.');
      chanOfVideo.set(videoId, id); capMap(chanOfVideo, 300);
    }
    const ch = await (await innertube()).getChannel(id);
    return { id, url: (thumb(ch.metadata?.avatar) || '').replace(/=s\d+-/, '=s88-') };
  },
  async 'yt:channel'(id) {
    const i = await innertube();
    const ch = await i.getChannel(id);
    let vids = [];
    try { const v = await ch.getVideos(); vids = collectVideos(v.videos || v.contents?.contents || []); } catch {}
    return { id, name: txt(ch.metadata?.title), avatar: thumb(ch.metadata?.avatar), description: ch.metadata?.description || '', videos: vids };
  },
  'auth:status'() {
    // Right after sign-in the account name can be missing; fill it in the background and tell the UI when it arrives.
    const st = acc.read(), a = st.accounts.find((x) => x.id === st.active);
    if (a && a.name === 'Google account') {
      authed().then(whoami).then((w) => {
        if (w.name === 'Google account') return;
        const s2 = acc.read(), x = s2.accounts.find((y) => y.id === a.id);
        if (x) { x.name = w.name; if (w.avatar) x.avatar = w.avatar; acc.write(s2); pushAuth({ state: 'update', ...publicAccounts() }); }
      }).catch(() => {});
    }
    return publicAccounts();
  },
  async 'auth:begin'() {
    const i = await mkTube();
    const mine = (pendingLogin = Symbol('login'));
    i.session.on('auth-pending', (d) => mine === pendingLogin && pushAuth({ state: 'pending', code: d.user_code, url: d.verification_url }));
    i.session.on('auth-error', (e) => mine === pendingLogin && pushAuth({ state: 'error', error: String(e?.message || e) }));
    i.session.on('auth', async ({ credentials }) => {
      if (mine !== pendingLogin) return;
      pendingLogin = null;
      const who = await whoami(i);
      const st = acc.read();
      const id = 'a' + Date.now().toString(36);
      st.accounts.push({ id, name: who.name, avatar: who.avatar, creds: seal(credentials) });
      st.active = id; acc.write(st);
      resetSession();
      pushAuth({ state: 'done', ...publicAccounts() });
    });
    i.session.signIn().catch((e) => mine === pendingLogin && pushAuth({ state: 'error', error: String(e?.message || e) }));
    return true;
  },
  'auth:cancel'() { pendingLogin = null; return true; },
  'auth:switch'(id) { const st = acc.read(); if (st.accounts.some((a) => a.id === id)) { st.active = id; acc.write(st); resetSession(); } return publicAccounts(); },
  async 'auth:remove'(id) {
    const st = acc.read();
    try { if (st.active === id) { const i = await innertube(); if (i.session.logged_in) await i.session.signOut(); } } catch {}
    st.accounts = st.accounts.filter((a) => a.id !== id);
    if (st.active === id) st.active = st.accounts[0]?.id || null;
    acc.write(st); resetSession();
    return publicAccounts();
  },
  // Brand accounts / channels under the signed-in Google account.
  async 'auth:channels'() {
    const i = await authed();
    const x = await i.actions.execute('/account/accounts_list', { requestType: 'ACCOUNTS_LIST_REQUEST_TYPE_CHANNEL_SWITCHER', callCircumstance: 'SWITCHING_USERS_FULL' });
    const items = [];
    const walk = (o) => { if (!o || typeof o !== 'object') return; if (o.accountItem) { items.push(o.accountItem); return; } for (const v of Object.values(o)) walk(v); };
    walk(x.data);
    return items.map((it) => {
      const ds = /"datasyncIdToken":"([^"]+)"/.exec(JSON.stringify(it))?.[1] || '';
      return { name: rt(it.accountName), handle: rt(it.channelHandle) || rt(it.accountByline), avatar: fixUrl((it.accountPhoto?.thumbnails || []).slice(-1)[0]?.url), selected: !!it.isSelected, token: ds.includes('||') ? ds.split('||')[0] : '' };
    });
  },
  async 'auth:setChannel'(token, name) {
    const st = acc.read(), a = st.accounts.find((x) => x.id === st.active);
    if (!a) throw new Error('Sign in first.');
    if (token) { a.onBehalfOf = token; a.channelName = name || ''; } else { delete a.onBehalfOf; delete a.channelName; }
    acc.write(st); resetSession();
    return publicAccounts();
  },

  // ----- signed-in data -----
  async 'me:subs'() {
    const i = await authed();
    const [vt, ct] = await Promise.all([tvPages(i, 'FEsubscriptions', 5), tvPages(i, 'FEchannels', 2).catch(() => [])]);
    const channels = ct.map(tileChannel).filter(Boolean);
    const byName = new Map(channels.map((c) => [c.name, c.id]));
    const videos = newestFirst(tileVideos(vt).map((v) => ({ ...v, channelId: v.channelId || byName.get(v.channel) || '' })));
    return { videos, channels, next: vt.next };
  },
  // The next uploads in the subscriptions feed, from where the last load stopped.
  async 'me:subs-more'(cursor) {
    const i = await authed(), vt = await tvPages(i, 'FEsubscriptions', 4, String(cursor));
    return { videos: newestFirst(tileVideos(vt)), next: vt.next };
  },
  // YouTube's own resume positions for recently watched videos, so every thumbnail can show its progress bar.
  async 'me:progress'() { const i = await authed(); return tileVideos(await tvPages(i, 'FEhistory', 8)).filter((v) => v.watchedPct > 0).map((v) => ({ id: v.id, pct: v.watchedPct })); },
  // Sends one of those tokens (what the same menu item does on YouTube). Only YouTube saying it was processed counts.
  async 'me:feedback'(token) {
    if (!/^[\w-]{20,}$/.test(String(token || ''))) throw new Error('YouTube did not offer that for this video.');
    const i = await authed();
    const d = (await i.actions.execute('/feedback', { feedbackTokens: [String(token)] })).data || {};
    const fr = d.feedbackResponses;
    if (d.error || !Array.isArray(fr) || !fr.length || !fr.every((x) => x && x.isProcessed === true)) throw new Error('YouTube did not accept it.');
    return true;
  },
  async 'me:history'() { const i = await authed(); return tileVideos(await tvPages(i, 'FEhistory', 2)); },
  async 'me:playlists'() { const i = await authed(); return (await tvPages(i, 'FEplaylist_aggregation', 2)).map(tilePlaylist).filter(Boolean); },
  async 'me:rate'(id, kind) {
    checkId(id);
    const i = await authed();
    // The library still sends the video as a bare string; YouTube now wants {videoId}.
    const path = kind === 'like' ? '/like/like' : kind === 'dislike' ? '/like/dislike' : '/like/removelike';
    await i.actions.execute(path, { target: { videoId: id } });
    return true;
  },
  async 'me:subscribe'(channelId, on) {
    const i = await authed();
    if (on) await i.interact.subscribe(channelId); else await i.interact.unsubscribe(channelId);
    return true;
  },
  async 'me:comment'(id, text) {
    checkId(id);
    const i = await authed();
    if (!String(text).trim()) throw new Error('Comment is empty.');
    await i.interact.comment(id, String(text));
    return true;
  },
  async 'me:addToPlaylist'(playlistId, videoId) { const i = await authed(); await i.playlist.addVideos(playlistId, [videoId]); return true; },
  async 'yt:playlist'(id) {
    if (PRIVATE_LISTS[id] && acc.read().active) return privatePlaylist(id);
    const i = await innertube();
    let pl;
    try { pl = await i.getPlaylist(id); }
    catch (e) { if (acc.read().active) return privatePlaylist(id); throw e; }
    const info = pl.info || {};
    let vids = collectVideos(pl.videos || []);
    for (let n = 0; n < 20 && pl.has_continuation; n++) { pl = await pl.getContinuation(); vids = vids.concat(collectVideos(pl.videos || [])); }
    return {
      id, title: txt(info.title), author: txt(info.author?.name), authorId: info.author?.id || '', authorThumb: thumb(info.author?.thumbnails),
      description: txt(info.description), views: txt(info.views), updated: txt(info.last_updated),
      cover: thumb(info.thumbnails), total: txt(info.total_items) || String(vids.length), videos: vids,
    };
  },
  async 'yt:subs-get'(id, lang, auto) {
    checkId(id); checkLang(lang);
    await videoInfo(id);
    const t = (captionUrls.get(id) || []).find((x) => x.lang === lang && x.auto === !!auto);
    if (!t) throw new Error('No captions for that language.');
    const r = await nativeFetch(t.url + (t.url.includes('?') ? '&' : '?') + 'fmt=vtt');
    const text = r.ok ? await r.text() : '';
    if (!text.startsWith('WEBVTT')) throw new Error('YouTube did not return captions.');
    return text;
  },

  'settings:get'() { return store.read(); },
  'settings:set'(patch) { const s = { ...store.read(), ...patch }; store.write(s); return s; },
  async 'yt:related-more'(id) {
    const info = relInfos.get(String(id)); if (!info) return { videos: [], done: true };
    try { await info.getWatchNextContinuation(); } catch { return { videos: [], done: true }; }
    return { videos: collectVideos(info.watch_next_feed || []), done: false };
  },
  'dev:log'(since) { return logRing.filter((l) => l.t > (+since || 0)); },
  async 'me:historyStart'(id, start) {
    checkId(id);
    const i = await authed();
    const tv = Constants?.CLIENTS?.TV || { NAME: 'TVHTML5', VERSION: '7.20260311.12.00' };
    // The tracking addresses must come from a player request made while signed in, otherwise YouTube does not tie the view to your account.
    // SmartTube's finding: the playback nonce (cpn) has to be sent in the player request itself and then reused in the pings; a nonce YouTube never saw is ignored.
    const cpn = crypto.randomBytes(12).toString('base64url').slice(0, 16);
    let pt = null;
    try {
      const raw = await i.actions.execute('/player', {
        videoId: id, cpn, contentCheckOk: true, racyCheckOk: true, parse: false,
        // The same playback context SmartTube sends (without the signature timestamp the TV player answers "The page needs to be reloaded").
        playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS', lactMilliseconds: 60000, isInlinePlaybackNoAd: true, signatureTimestamp: tvSts(i) }, devicePlaybackCapabilities: { supportsVp9Encoding: true, supportXhr: false } },
      });
      const t = (raw.data || raw).playbackTracking, d0 = raw.data || raw;
      console.info(`history: player ${d0.playabilityStatus?.status || '?'}${d0.playabilityStatus?.reason ? ' (' + d0.playabilityStatus.reason + ')' : ''}, streams ${d0.streamingData ? 'yes' : 'no'}, tracking ${Object.keys(t || {}).join(',') || 'none'}`);
      if (t?.videostatsPlaybackUrl?.baseUrl) pt = { videostats_playback_url: t.videostatsPlaybackUrl.baseUrl, videostats_watchtime_url: t.videostatsWatchtimeUrl?.baseUrl };
    } catch {}
    if (!pt?.videostats_playback_url) { const info = await (await innertube()).getInfo(id); pt = info.page?.[0]?.playback_tracking || info.playback_tracking; }
    if (!pt?.videostats_playback_url) throw new Error('YouTube gave no playback tracking for this video.');
    const client = { name: tv.NAME, version: tv.VERSION };
    histInfos.set(id, { pt, cpn, client, last: +start || 0 }); capMap(histInfos, 20);
    const r = await statsPing(i, pt.videostats_playback_url, client, { cpn, cmt: (+start || 0).toFixed(3) });
    if (!r.ok) throw new Error('YouTube answered ' + r.status);
    return true;
  },
  // mode: 'playing' (a regular report), 'paused', or 'final' (the video was left or ended). Each report covers the stretch watched since the last one.
  async 'me:historyTime'(id, seconds, mode) {
    const h = histInfos.get(String(id)); if (!h?.pt?.videostats_watchtime_url) return false;
    const t = Math.max(0, +seconds || 0), st = Math.min(h.last || 0, t);
    const p = { cpn: h.cpn, st: st.toFixed(3), et: t.toFixed(3), cmt: t.toFixed(3) };
    if (mode === 'final') p.final = '1';
    h.last = t;
    const r = await statsPing(await authed(), h.pt.videostats_watchtime_url, h.client, p);
    return r.ok;
  },
};

// ---------- typed feeds for the phone interface (home, search, Shorts) ----------
// Each call returns { items, more }: items are { type: 'video' | 'short' | 'shorts' (a shelf) | 'playlist' | 'channel', ... } in page order,
// and 'more' is a token to pass back for the next page (or null at the end).
const pagers = new Map();
const chats = new Map();
function chatLine(item) {
  const kind = { LiveChatTextMessage: 'text', LiveChatPaidMessage: 'paid', LiveChatPaidSticker: 'sticker', LiveChatMembershipItem: 'member' }[item?.type];
  if (!kind) return null;
  const msg = item.message || item.header_subtext;
  const parts = (msg?.runs || []).map((r) => (r.emoji?.is_custom ? { img: fixUrl(r.emoji.image?.[0]?.url), alt: r.emoji.shortcuts?.[0] || '' } : { text: r.text || '' }));
  if (!parts.length && txt(msg)) parts.push({ text: txt(msg) });
  const a = item.author;
  return { id: item.id, kind, name: txt(a?.name), avatar: fixUrl(a?.thumbnails?.[0]?.url), mod: !!a?.is_moderator, owner: !!a?.is_creator, parts, amount: txt(item.purchase_amount) };
}
const newPager = (next) => { const tok = crypto.randomBytes(6).toString('hex'); pagers.set(tok, next); capMap(pagers, 60); return tok; };
function mapNodes(nodes, out = [], depth = 0, seen = new WeakSet()) {
  if (depth > 5) return out;
  for (const n of nodes || []) {
    if (!n || typeof n !== 'object' || seen.has(n)) continue;
    seen.add(n);
    const t = n.type;
    if (['Video', 'Movie', 'CompactVideo', 'GridVideo', 'PlaylistVideo', 'ReelItem', 'ShortsLockupView'].includes(t) || (t === 'LockupView' && n.content_type === 'VIDEO')) {
      for (const m of collectVideos([n])) out.push({ ...m, type: m.isShort ? 'short' : 'video' });
    } else if (t === 'ReelShelf' || ((t === 'RichShelf' || t === 'Shelf') && /shorts/i.test(txt(n.title)))) {
      const items = collectVideos(n.items || n.contents || n.content?.contents || []).map((v) => ({ ...v, isShort: true, type: 'short' }));
      if (items.length >= 2) out.push({ type: 'shorts', title: txt(n.title) || 'Shorts', items });
    } else if (['Playlist', 'GridPlaylist'].includes(t) || (t === 'LockupView' && (n.content_type === 'PLAYLIST' || n.content_type === 'STATION'))) {
      const m = mapPlaylist(n); if (m) out.push({ ...m, type: 'playlist' });
    } else if (t === 'Channel' || t === 'GridChannel') {
      const parts = [txt(n.subscriber_count), txt(n.video_count)].filter(Boolean);
      out.push({ type: 'channel', id: n.id, name: txt(n.author?.name) || txt(n.title), thumb: thumb(n.author?.thumbnails) || thumb(n.thumbnails), handle: parts.find((p) => p.startsWith('@')) || '', subs: parts.find((p) => /subscribers?/i.test(p)) || '', desc: txt(n.description_snippet) });
    } else {
      const inner = n.contents || n.items || n.videos || (n.content ? (Array.isArray(n.content) ? n.content : [n.content]) : null);
      if (Array.isArray(inner)) mapNodes(inner, out, depth + 1, seen);
    }
  }
  return out;
}
// Shorts that arrive one after another (a shelf the library flattened) go back into one shelf.
function groupShorts(items) {
  const out = []; let run = [];
  const flush = () => { if (run.length >= 3) out.push({ type: 'shorts', title: 'Shorts', items: run }); else out.push(...run); run = []; };
  for (const it of items) { if (it.type === 'short') run.push(it); else { flush(); out.push(it); } }
  flush(); return out;
}
const dedupe = (items, seen) => items.filter((x) => { const k = x.type === 'shorts' ? 's:' + (x.items[0]?.id || Math.random()) : x.type + ':' + (x.id || ''); if (seen.has(k)) return false; seen.add(k); return true; });
const SEARCH_FILTERS = { video: { type: 'video' }, channel: { type: 'channel' }, playlist: { type: 'playlist' }, live: { features: ['live'] }, today: { upload_date: 'today' }, short: { duration: 'under_three_mins' } };
function searchPage(res, seen = new Set()) {
  const items = groupShorts(dedupe(mapNodes(res.results || []), seen));
  let more = null;
  if (res.has_continuation) more = newPager(async () => searchPage(await res.getContinuation(), seen));
  return { items, more };
}
const HOME_TOPICS = ['trending today', 'new music videos', 'gaming', 'technology', 'documentary', 'science', 'cooking', 'sports highlights', 'travel vlog', 'movie trailers', 'podcast', 'live now', 'news', 'comedy', 'diy projects', 'art', 'animals', 'cars', 'fitness', 'history'];
async function anonHome(seeds, from = 0, seen = new Set()) {
  const i = await innertube();
  const topics = []; const pool = seeds && seeds.length ? seeds : HOME_TOPICS;
  for (let n = 0; n < 6; n++) topics.push(pool[(from + n) % pool.length]);
  const res = await Promise.allSettled(topics.map((t) => i.search(t)));
  if (res.every((r) => r.status === 'rejected')) throw res[0].reason;   // say what went wrong, rather than "Nothing here yet"
  const lists = res.map((r) => (r.status === 'fulfilled' ? mapNodes(r.value.results || []).slice(0, 14) : []));
  const mixed = [];
  for (let n = 0; n < 14; n++) for (const l of lists) if (l[n]) mixed.push(l[n]);
  const items = groupShorts(dedupe(mixed, seen));
  return { items, more: items.length && from < 60 ? newPager(() => anonHome(seeds, from + 6, seen)) : null };
}
async function tvHome(from = '') {
  const i = await authed();
  const tiles = await tvPages(i, 'FEwhat_to_watch', 2, from || null);
  const items = groupShorts(tileVideos(tiles).map((v) => ({ ...v, type: v.isShort ? 'short' : 'video' })));
  return { items, more: tiles.next ? newPager(() => tvHome(tiles.next)) : null };
}
handlers['m:home'] = async (chip, seeds) => {
  if (chip) return searchPage(await (await innertube()).search(chip, { type: 'video' }));
  if (acc.read().active) { try { const r = await tvHome(); if (r.items.length >= 8) return r; } catch (e) { dlog('warn', 'home feed:', e); } }
  return anonHome(seeds);
};
// Live chat, read only. The library keeps asking YouTube for new messages; the page collects what has arrived.
handlers['yt:chatOpen'] = async (id) => {
  checkId(id);
  const info = relInfos.get(id) || await (await innertube()).getInfo(id);
  if (!info.livechat || info.livechat.is_replay) return null;
  for (const [t, c] of chats) if (Date.now() - c.at > 15000) { c.chat.stop(); chats.delete(t); } // left behind by a closed page
  const chat = info.getLiveChat();
  const st = { chat, queue: [], ended: false, at: Date.now() };
  const take = (a) => {
    const m = a.type === 'AddChatItemAction' ? chatLine(a.item) : null;
    if (m) st.queue.push(m);
    if (st.queue.length > 250) st.queue.splice(0, st.queue.length - 250);
  };
  chat.on('start', (c) => (c.actions || []).forEach(take));
  chat.on('chat-update', take);
  chat.on('error', (e) => console.log('[t] chat: ' + String(e && e.message || e).slice(0, 100)));
  chat.on('end', () => { st.ended = true; });
  chat.start();
  const token = crypto_.randomUUID();
  chats.set(token, st);
  return { token };
};
handlers['yt:chatRead'] = async (token) => {
  const st = chats.get(token); if (!st) return { items: [], ended: true };
  st.at = Date.now();
  return { items: st.queue.splice(0), ended: st.ended };
};
handlers['yt:chatClose'] = async (token) => { chats.get(token)?.chat.stop(); chats.delete(token); return true; };
// A chip's name, or the choices from the filter sheet. Anything youtubei.js does not know is dropped (it would be ignored silently).
const FILTER_VALUES = { type: ['video', 'shorts', 'channel', 'playlist', 'movie'], upload_date: ['today', 'week', 'month', 'year'], duration: ['under_three_mins', 'three_to_twenty_mins', 'over_twenty_mins'], features: ['live', '4k', 'hd', 'subtitles'], prioritize: ['popularity'] };
function searchFilters(f) {
  if (!f || typeof f !== 'object') return SEARCH_FILTERS[f] || {};
  const out = {};
  for (const [k, ok] of Object.entries(FILTER_VALUES)) {
    if (!ok.includes(f[k])) continue;
    out[k] = k === 'features' ? [f[k]] : f[k];
  }
  return out;
}
handlers['m:search'] = async (q, filter) => searchPage(await (await innertube()).search(String(q), searchFilters(filter)));
handlers['m:more'] = async (token) => { const next = pagers.get(token); if (!next) throw new Error('That list expired. Pull down to refresh.'); pagers.delete(token); return next(); };
// Shorts: a first short to start from (given, or found by searching), then YouTube's own "what comes next" list for it.
// youtubei.js silently ignores a filter value it does not know ("short" used to let hour-long videos in).
const SHORTS_SEARCH = { type: 'video', duration: 'under_three_mins' };
handlers['m:shorts'] = async (seed) => {
  const i = await innertube();
  let first = seed, srch = null;
  const shortsOf = (res) => mapNodes(res || []).flatMap((x) => (x.type === 'shorts' ? x.items : [x])).filter((x) => x.id && (x.type === 'video' || x.type === 'short')).map((v) => ({ ...v, type: 'short', isShort: true }));
  if (!first) {
    srch = await i.search('shorts', SHORTS_SEARCH);
    first = shortsOf(srch.results)[0]?.id;
    if (!first) throw new Error('No Shorts found.');
  }
  const seen = new Set();
  const info = await i.getShortsVideoInfo(first);
  // Most "what comes next" entries are only a link to a Short, sometimes with its details attached.
  const reelEntry = (e) => {
    const pl = e?.payload; if (!pl?.videoId) return null;
    const d = pl.unserializedPrefetchData?.playerResponse?.videoDetails || {};
    return { id: pl.videoId, title: d.title || '', channel: d.author || '', channelId: d.channelId || '', views: '', published: '', duration: '', thumb: fixUrl(pl.thumbnail?.thumbnails?.slice(-1)[0]?.url) || `https://i.ytimg.com/vi/${pl.videoId}/hqdefault.jpg` };
  };
  const mapEntries = (arr) => dedupe([...(arr || [])].flatMap((e) => { const r = reelEntry(e); return r ? [r] : mapNodes([e]); }).map((v) => ({ ...v, type: 'short', isShort: true })), seen);
  const items = mapEntries(info.watch_next_feed || []);
  if (!items.some((x) => x.id === first)) items.unshift({ type: 'short', id: first, title: info.basic_info?.title || '', channel: info.basic_info?.author || '', channelId: info.basic_info?.channel_id || '', thumb: `https://i.ytimg.com/vi/${first}/hqdefault.jpg` });
  let given = (info.watch_next_feed || []).length;
  // Bare entries get their title and channel name from YouTube's public embed information (this works even when video details are refused).
  const named = (list) => Promise.all(list.map(async (x) => {
    if (x.title) return x;
    try {
      const r = await nativeFetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + x.id));
      if (r.ok) { const d = await r.json(); x.title = d.title || ''; x.channel = x.channel || d.author_name || ''; }
    } catch {}
    return x;
  }));
  await named(items);
  // YouTube's own "what comes next" list is sometimes empty: then the feed is built from Shorts search results instead.
  if (items.length < 4) {
    try {
      srch = srch || await i.search('shorts', SHORTS_SEARCH);
      items.push(...dedupe(shortsOf(srch.results), seen));
      let cur = srch;
      const spager = () => newPager(async () => {
        if (!cur.has_continuation) return { items: [], more: null };
        cur = await cur.getContinuation();
        const fresh = dedupe(shortsOf(cur.results), seen);
        return { items: fresh, more: cur.has_continuation ? spager() : null };
      });
      console.log('[t] Shorts feed built from search: ' + items.length);
      return { items, more: spager() };
    } catch (e) { console.log('[t] Shorts search fallback failed: ' + String(e && e.message || e).slice(0, 100)); }
  }
  const pager = () => newPager(async () => {
    await info.getWatchNextContinuation();
    const all = info.watch_next_feed || []; const fresh = await named(mapEntries(all.slice(given))); given = all.length;
    return { items: fresh, more: fresh.length ? pager() : null };
  });
  return { items, more: pager() };
};


// ---------- stream addresses with your sign-in (SmartTube's way): the fallback for when yt-dlp is turned away or fails ----------
// Asks YouTube as an older TV app, signed in with the account's own login, then unscrambles the addresses with the function from the
// player script. That function runs in a sandboxed frame (solver.html: no access to the app, no network), never in the app's own page.
// (The desktop app can also carry a BotGuard token for the stricter cases; that needs a page under youtube.com's name, so not here.)
const COBALT_OLD_UA = 'Mozilla/5.0 (DirectFB; Linux x86_64) Cobalt/4.13031-qa (unlike Gecko) Starboard/1';
const TV_PAGE_UA = 'Mozilla/5.0 (Linux armeabi-v7a; Android 7.1.2; Fire OS 6.0) Cobalt/22.lts.3.306369-gold (unlike Gecko) v8/8.8.278.8-jit gles Starboard/13, Amazon_ATV_mediatek8695_2019/NS6294 (Amazon, AFTMM, Wireless) com.amazon.firetv.youtube/22.3.r2.v66.0';
const tvState = { env: null, player: null, playerAt: 0, last: null };
let solverFrame = null, solverReady = null, solverSeq = 0;
const solverCalls = new Map();
window.addEventListener('message', (e) => {
  if (!solverFrame || e.source !== solverFrame.contentWindow) return;
  const m = e.data || {}, p = solverCalls.get(m.id); if (!p) return;
  solverCalls.delete(m.id); if (m.ok) p.res(m.value); else p.rej(new Error(m.err));
});
function solverPage() {
  if (!solverReady) solverReady = new Promise((res, rej) => {
    const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts'); f.style.display = 'none'; f.src = 'solver.html';
    f.onload = () => res(f); f.onerror = () => rej(new Error('The solver page did not load.')); document.body.appendChild(f); solverFrame = f;
  });
  return solverReady;
}
// yt-dlp (running on the phone) hands its challenge-solving script to the page: the WebView's engine does in seconds what yt-dlp's own needs half a minute for.
window.__jscSolve = async (id) => {
  try {
    const f = await solverPage(), code = window.AndroidBridge.jscCode(id);
    const out = await new Promise((res, rej) => {
      const cid = ++solverSeq; solverCalls.set(cid, { res, rej });
      setTimeout(() => { if (solverCalls.delete(cid)) rej(new Error('The solver took too long.')); }, 120000);
      f.contentWindow.postMessage({ id: cid, run: code }, '*');
    });
    window.AndroidBridge.jscDone(id, String(out || ''), '');
  } catch (e) { window.AndroidBridge.jscDone(id, '', String(e && e.message || e)); }
};
async function evalSandbox(code, ms = 15000) {
  const f = await solverPage();
  return new Promise((res, rej) => {
    const id = ++solverSeq; solverCalls.set(id, { res, rej });
    setTimeout(() => { if (solverCalls.delete(id)) rej(new Error('The script took too long.')); }, ms);
    f.contentWindow.postMessage({ id, code }, '*');
  });
}
async function tvPlayer() {
  if (tvState.player && Date.now() - tvState.playerAt < 3 * 3600e3) return tvState.player;
  Platform.shim.eval = async (data) => evalSandbox(`(function () {\n${data.output}\n})()`);
  tvState.player = await Player.create(undefined, nativeFetch);
  tvState.playerAt = Date.now();
  return tvState.player;
}
async function tvEnv() {
  if (tvState.env && Date.now() - tvState.env.at < 20 * 60e3) return tvState.env;
  const page = await (await nativeFetch('https://www.youtube.com/tv', { headers: { 'User-Agent': TV_PAGE_UA } })).text();
  const pickRe = (re) => { const m = re.exec(page); return m ? m[1] : null; };
  let visitorData = (pickRe(/"visitorData":"(.*?)"/) || '').replace(/\\u003d/gi, '=').replace(/\\u0026/gi, '&');
  // some answers are a bare shell without it; the visitor id the library made for this session works as well
  if (!visitorData) visitorData = (await innertube()).session.context.client.visitorData || '';
  if (!visitorData) throw new Error('No visitor data for the TV request.');
  return (tvState.env = { at: Date.now(), visitorData });
}
const codecOf = (f) => { const m = /codecs="([^"]+)"/.exec(f.mimeType || ''); return m ? m[1] : ''; };
function pickTvFormats(sd, quality, c, perf = {}) {
  const ok = (f) => !!(f.url || f.signatureCipher || f.cipher);
  const adaptive = (sd.adaptiveFormats || []).filter(ok), combined = (sd.formats || []).filter(ok);
  const bps = (f) => f.averageBitrate || f.bitrate || 0;
  let audios = adaptive.filter((f) => /^audio\//.test(f.mimeType || ''));
  const original = audios.filter((f) => !f.audioTrack || f.audioTrack.audioIsDefault);
  const lang = /^[a-z]{2,3}(-[A-Za-z0-9]+)?$/.test(c.audioLang || '') ? c.audioLang : '';
  if (lang) { const l = audios.filter((f) => (f.audioTrack?.id || '').startsWith(lang)); if (l.length) audios = l; else if (original.length) audios = original; } else if (original.length) audios = original;
  const ac = c.audioCodec === 'aac' ? /mp4a/ : c.audioCodec === 'opus' ? /opus/ : null;
  if (ac) { const a = audios.filter((f) => ac.test(codecOf(f))); if (a.length) audios = a; }
  const abr = perf.data ? Math.min(num(c.maxAudioBitrate) || 999, 96) : num(c.maxAudioBitrate);
  if (abr && abr < 999) { const a = audios.filter((f) => bps(f) / 1000 <= abr); if (a.length) audios = a; }
  const playable = audios.filter((f) => /mp4a|opus/.test(codecOf(f))); if (playable.length) audios = playable;   // no Dolby (AC-3, E-AC-3): many players cannot decode it
  const stereo = audios.filter((f) => !f.audioChannels || f.audioChannels <= 2); if (stereo.length) audios = stereo;
  const avoid = (perf.avoid || []).map(String); if (avoid.length) { const a = audios.filter((f) => !avoid.includes(String(f.itag))); if (a.length) audios = a; }   // formats the player could not play
  const audio = audios.slice().sort((a, b) => bps(b) - bps(a))[0] || null;
  if (quality === 'audio') return audio ? { audio } : null;
  let cap = quality === 'best' || quality === 'auto' ? 0 : num(quality);
  const lim = Math.min(perf.data ? num(c.dataSaverRes) || 480 : Infinity, perf.power ? num(c.powerRes) || 720 : Infinity);
  if (Number.isFinite(lim)) cap = cap ? Math.min(cap, lim) : lim;
  let vids = adaptive.filter((f) => /^video\//.test(f.mimeType || ''));
  if (cap) { const v = vids.filter((f) => shortSide(f) <= cap); if (v.length) vids = v; }
  if (num(c.fps)) { const v = vids.filter((f) => (f.fps || 30) <= num(c.fps)); if (v.length) vids = v; }
  const want = c.codec === 'auto' ? (cap && cap <= 1080 ? /avc1/ : null) : c.codec === 'avc1' ? /avc1/ : c.codec === 'vp9' ? /vp0?9/ : c.codec === 'av01' ? /av01/ : null;
  if (want) { const v = vids.filter((f) => want.test(codecOf(f))); if (v.length) vids = v; }
  const video = vids.slice().sort((a, b) => shortSide(b) - shortSide(a) || (b.fps || 0) - (a.fps || 0) || bps(b) - bps(a))[0] || null;
  if (video && audio) return { video, audio };
  let comb = combined.slice(); if (cap) { const v = comb.filter((f) => shortSide(f) <= cap); if (v.length) comb = v; }
  const one = comb.sort((a, b) => shortSide(b) - shortSide(a))[0];
  return one ? { video: one, audio: null } : null;
}
async function tvStreams(id, quality, perf) {
  const t0 = Date.now(), c = cfg2();
  const i = await authed();
  const [player, env] = await Promise.all([tvPlayer(), tvEnv()]);
  const oauth = i.session.oauth;
  if (oauth.shouldRefreshToken()) await oauth.refreshAccessToken();
  const cpn = crypto.randomBytes(12).toString('base64url').slice(0, 16), page = i.session.context?.user?.onBehalfOfUser;
  const body = {
    context: { client: { clientName: 'TVHTML5', clientVersion: '5.20260901', clientScreen: 'WATCH', userAgent: COBALT_OLD_UA, acceptLanguage: 'en', acceptRegion: 'US', utcOffsetMinutes: '0', visitorData: env.visitorData }, user: { enableSafetyMode: false, lockedSafetyMode: false } },
    playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS', lactMilliseconds: 60000, isInlinePlaybackNoAd: true, signatureTimestamp: player.signature_timestamp }, devicePlaybackCapabilities: { supportsVp9Encoding: true, supportXhr: false } },
    racyCheckOk: true, contentCheckOk: true, videoId: id, cpn,
  };
  const headers = { 'Content-Type': 'application/json', 'User-Agent': COBALT_OLD_UA, 'X-Goog-Visitor-Id': env.visitorData, 'X-Youtube-Client-Name': '7', 'X-Youtube-Client-Version': '5.20260901', Authorization: `Bearer ${oauth.oauth2_tokens.access_token}`, Origin: 'https://www.youtube.com', Referer: 'https://www.youtube.com/tv' };
  if (page) headers['X-Goog-PageId'] = page;
  const r = await nativeFetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', { method: 'POST', headers, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('The TV player request answered ' + r.status);
  const json = await r.json(), ps = json.playabilityStatus || {};
  if (ps.status !== 'OK') throw new Error(`${ps.status || '?'}${ps.reason ? ' (' + ps.reason + ')' : ''}`);
  const sd = json.streamingData;
  if (!sd || ![...(sd.adaptiveFormats || []), ...(sd.formats || [])].some((f) => f.url || f.signatureCipher || f.cipher)) throw new Error('no stream addresses (server-side streaming only)');
  const pick = pickTvFormats(sd, quality || c.quality || 'auto', c, perf || {});
  if (!pick) throw new Error('no usable stream');
  const cache = new Map();
  // the shell fetches these addresses with the same user agent the request was made with (the "yt_ua" mark is removed there)
  const solve = async (f) => { const u = new URL(await player.decipher(f.url, f.signatureCipher, f.cipher, cache)); u.searchParams.set('yt_ua', 'tv'); return u.toString(); };
  const v = { video: pick.video ? await solve(pick.video) : null, audio: pick.audio ? await solve(pick.audio) : null, via: 'signin' };
  console.log('[t] sign-in lookup ok in ' + (Date.now() - t0) + ' ms');
  tvState.last = { at: Date.now(), id, ok: true, ms: Date.now() - t0, video: pick.video ? `${pick.video.height || '?'}p ${codecOf(pick.video).split('.')[0]}` : null };
  dlog('info', `sign-in stream for ${id}: ${tvState.last.video || 'audio'} in ${tvState.last.ms} ms`);
  return v;
}
// Looking a stream up takes a while on a phone, so it is also done ahead of time (the first videos of a list, the next video): one at a time, and
// never while the video you asked for is being looked up. A lookup already running is shared instead of started twice.
const streamFlight = new Map();
let streamFg = 0;
const prefetchStreamQ = [];
let prefetchStreamBusy = false;
function lookupStream(key, run) {
  if (streamFlight.has(key)) return streamFlight.get(key);
  const p = run().finally(() => streamFlight.delete(key));
  streamFlight.set(key, p); return p;
}
async function pumpStreamPrefetch() {
  if (prefetchStreamBusy) return; prefetchStreamBusy = true;
  try {
    while (prefetchStreamQ.length) {
      if (streamFg > 0) { await new Promise((r) => setTimeout(r, 1500)); continue; }
      const [id, q, perf] = prefetchStreamQ.shift();
      const key = id + '|' + q; if (resolveCache2.has(key)) continue;
      const t0 = Date.now();
      try { await lookupStream(key, () => handlers['yt:stream-run'](id, q, false, false, { ...perf, quiet: true })); console.log('[t] prepared ' + id + ' in ' + (Date.now() - t0) + ' ms'); } catch {}
    }
  } finally { prefetchStreamBusy = false; }
}
handlers['yt:prefetch-stream'] = (id, q, perf) => {
  checkId(id); q = q || 'auto';
  if (resolveCache2.has(id + '|' + q) || streamFlight.has(id + '|' + q) || prefetchStreamQ.some((x) => x[0] === id)) return true;
  prefetchStreamQ.push([id, q, perf || {}]); while (prefetchStreamQ.length > 3) prefetchStreamQ.shift();
  pumpStreamPrefetch(); return true;
};

// ---------- YouTube Music (music mode): home, explore, search, albums, artists, playlists, up next, lyrics ----------
// Everything is turned into plain items: { kind: 'song' | 'album' | 'artist' | 'playlist', id, title, sub, thumb, ... } so the page does not care how YouTube Music shapes them.
const mText = (x) => (x == null ? '' : typeof x === 'string' ? x : typeof x.text === 'string' ? x.text : (x.toString && x.toString() !== '[object Object]' ? x.toString() : ''));
// The biggest picture offered (lists are not always smallest-first), asked for at a size that stays sharp on the big now-playing artwork.
const mBest = (arr) => { arr = Array.isArray(arr) ? arr.filter((t) => t && t.url) : []; if (!arr.length) return ''; return arr.reduce((a, b) => ((b.width || 0) >= (a.width || 0) ? b : a)).url; };
const mUp = (u) => fixUrl(u || '').replace(/=w\d+-h\d+[^&]*$/, '=w1080-h1080-l90-rj').replace(/=s\d+[^&]*$/, '=s1080');
const mThumb = (it) => mUp(mBest(it.thumbnail?.contents || it.thumbnail || it.thumbnails || []));
function mapMusicItem(it) {
  if (!it || typeof it !== 'object') return null;
  const t = it.item_type || '', ty = it.type || '';
  const col = (n) => mText(it.flex_columns?.[n]?.title);
  const artists = (it.artists || it.authors || []).map((a) => ({ name: a.name, id: a.channel_id || a.id || '' })).filter((a) => a.name);
  const author = it.author?.name || mText(it.author) || '';
  let id = it.id || it.video_id || it.endpoint?.payload?.videoId || it.endpoint?.payload?.browseId || '';
  let kind = '';
  if (t === 'song' || t === 'video' || ty === 'MusicResponsiveListItem' && /^[\w-]{11}$/.test(id) && it.endpoint?.metadata?.page_type == null && !/^(MPRE|UC|VL|PL|OLAK)/.test(id)) kind = 'song';
  if (t === 'album' || /^MPRE/.test(id)) kind = 'album';
  if (t === 'artist' || /^UC[\w-]{20,}$/.test(id)) kind = 'artist';
  if (t === 'playlist' || /^(VL|PL|OLAK|RD)/.test(id)) kind = 'playlist';
  if (!kind && /^[\w-]{11}$/.test(id)) kind = 'song';
  if (!kind || !id) return null;
  if (kind === 'playlist') id = id.replace(/^VL/, '');
  const title = mText(it.title) || mText(it.name) || col(0);
  const album = it.album ? { name: it.album.name, id: it.album.id || '' } : null;
  let sub = mText(it.subtitle);
  if (!sub && kind === 'song') sub = [artists.map((a) => a.name).join(', ') || author, album?.name].filter(Boolean).join(' • ');
  if (!sub && kind === 'song') sub = col(1).split(' • ').filter((x) => !/^(song|video|episode|n\/?a)$/i.test(x.trim()) && !/views?$|plays?$|^\d+:\d+$/.test(x)).join(' • ');   // (videos name their channel only in the second column)
  if (!sub && it.year) sub = String(it.year);
  if (kind === 'artist' && !title) return null;
  const dur = it.duration?.text || (typeof it.duration === 'string' ? it.duration : '') || (it.duration?.seconds ? String(Math.floor(it.duration.seconds / 60)) + ':' + String(it.duration.seconds % 60).padStart(2, '0') : '');
  return { kind, video: t === 'video', id, title: title || (kind === 'artist' ? col(0) : ''), sub, thumb: mThumb(it), artists, artist: artists[0]?.name || author || (sub || '').split(' • ')[0] || '', artistId: artists[0]?.id || it.author?.channel_id || '', album, duration: dur, explicit: Array.isArray(it.badges) && it.badges.some((b) => /explicit/i.test((b && (b.label || b.icon_type)) || '')) };
}
const mItems = (arr) => (arr || []).map(mapMusicItem).filter(Boolean);
const mSections = (secs) => (secs || []).map((sec) => ({ title: mText(sec.header?.title) || mText(sec.title) || '', sub: mText(sec.header?.strapline), items: mItems(sec.contents || sec.items || []) })).filter((x) => x.items.length);

handlers['mu:home'] = async (chip) => {
  const i = await innertube();
  let h = await i.music.getHomeFeed();
  const chips = (h.header?.chips || []).map((c) => mText(c.text)).filter(Boolean);
  if (chip) { try { h = await h.applyFilter(chip); } catch (e) { console.log('[t] music chip failed: ' + String(e && e.message || e).slice(0, 80)); } }
  return { chips, sections: mSections(h.sections) };
};
handlers['mu:explore'] = async () => {
  const x = await (await innertube()).music.getExplore();
  return { sections: mSections(x.sections) };
};
handlers['mu:search'] = async (q, filter) => {
  const i = await innertube();
  const r = await i.music.search(String(q), filter ? { type: filter } : {});
  const sections = [];
  for (const sec of r.contents || []) {
    const items = mItems(sec.contents || []);
    if (!items.length) continue;
    sections.push({ title: mText(sec.header?.title) || (sec.type === 'MusicCardShelf' ? 'Top result' : ''), items });
  }
  return { sections };
};
handlers['mu:album'] = async (id) => {
  const a = await (await innertube()).music.getAlbum(String(id));
  const hd = a.header || {};
  // (the current album header names the artist in its "strapline", with a link to the artist's page)
  const sl = hd.strapline_text_one, artistName = hd.author?.name || mText(sl) || '', artistId = hd.author?.channel_id || sl?.runs?.find?.((r) => r.endpoint?.payload?.browseId)?.endpoint?.payload?.browseId || '';
  const tracks = mItems(a.contents).map((t) => ({ ...t, thumb: t.thumb || mThumb(hd), artist: t.artist || artistName, artistId: t.artistId || artistId, album: { name: mText(hd.title), id } }));
    let playlistId = ''; try { const seen = new WeakSet(); playlistId = (/OLAK5uy_[\w-]{20,}/.exec(JSON.stringify(a, (k, v) => { if (v && typeof v === 'object') { if (seen.has(v)) return undefined; seen.add(v); } return v; })) || [])[0] || ''; } catch {}
  return { id, playlistId, title: mText(hd.title), sub: [mText(hd.subtitle)].filter(Boolean).join(''), artist: artistName, artistId, thumb: mThumb(hd), description: mText(hd.description), second: mText(hd.second_subtitle), tracks };
};
handlers['mu:artist'] = async (id) => {
  const a = await (await innertube()).music.getArtist(String(id));
  const hd = a.header || {};
  const sb = hd.subscription_button || {};
  const subsText = [mText(sb.subscriber_count_text), mText(sb.short_subscriber_count_text), mText(sb.subscriber_count)].find(Boolean) || '';
  // the channel to subscribe to (an artist page can be a "Topic" page; its button names the real channel)
  return { id, name: mText(hd.title), thumb: mThumb(hd), sub: mText(hd.subtitle) || '', subs: subsText, channelId: sb.channel_id || id, subscribed: !!sb.subscribed, description: mText(hd.description), sections: mSections(a.sections) };
};
handlers['mu:playlist'] = async (id) => {
  const i = await innertube();
  let pl = await i.music.getPlaylist(String(id));
  const hd = pl.header || {};
  let tracks = mItems(pl.contents);
  for (let n = 0; n < 8 && pl.has_continuation; n++) { try { pl = await pl.getContinuation(); tracks = tracks.concat(mItems(pl.contents)); } catch { break; } }
  return { id, title: mText(hd.title), sub: [mText(hd.author?.name) || mText(hd.subtitle), mText(hd.second_subtitle)].filter(Boolean).join(' • '), thumb: mThumb(hd), description: mText(hd.description), tracks };
};
// A song as the queue lists it.
const mPanelSong = (x) => {
  const id = x.video_id || x.id; if (!id) return null;
  const art = (x.artists || []).map((a) => ({ name: a.name, id: a.channel_id || '' })).filter((a) => a.name);
  const th = x.thumbnail?.contents || x.thumbnail || x.thumbnails || [];
  return { kind: 'song', id, title: mText(x.title), sub: art.map((a) => a.name).join(', ') || mText(x.artist), thumb: mUp(mBest(th)), artists: art, artist: art[0]?.name || '', artistId: art[0]?.id || '', album: null, duration: x.duration?.text || '' };
};
// What plays after a song: YouTube Music's own radio for it.
handlers['mu:upnext'] = async (videoId, playlistId) => {
  checkId(videoId);
  const q = await (await innertube()).music.getUpNext(videoId, playlistId || undefined);
  return { items: (q.contents || []).map(mPanelSong).filter(Boolean) };
};
// The buttons over "Up next" (Popular, Discover, Deep cuts, a mood…) and the queue each one gives.
handlers['mu:tuners'] = async (videoId) => {
  checkId(videoId);
  const r = await (await innertube()).actions.execute('/next', { videoId, playlistId: 'RDAMVM' + videoId, client: 'YTMUSIC' });
  const chips = r.data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.musicQueueRenderer?.subHeaderChipCloud?.chipCloudRenderer?.chips || [];
  return chips.map((c) => {
    const x = c.chipCloudChipRenderer || {}, n = x.navigationEndpoint || {}, w = n.queueUpdateCommand?.fetchContentsCommand?.watchEndpoint || n.watchEndpoint;
    return { title: (x.text?.runs || []).map((u) => u.text).join(''), playlistId: w?.playlistId || '', params: w?.params || '' };
  }).filter((c) => c.title && c.playlistId && c.title !== 'All');
};
handlers['mu:tune'] = async (videoId, playlistId, params) => {
  checkId(videoId);
  if (!/^[\w-]{2,120}$/.test(String(playlistId)) || !/^[\w%=-]{0,400}$/.test(String(params || ''))) throw new Error('Bad queue address.');
  const r = await (await innertube()).actions.execute('/next', { videoId, playlistId, params: params || undefined, client: 'YTMUSIC', parse: true });
  return { items: [...(r.contents_memo?.get('PlaylistPanelVideo') || [])].map(mPanelSong).filter(Boolean) };
};
// Words that follow the song come from YouTube Music's phone answer (the web one has only the plain words).
async function timedLyrics(i, videoId) {
  const n = await i.actions.execute('/next', { videoId, client: 'YTMUSIC' });
  const tabs = n.data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
  const page = tabs.map((x) => x.tabRenderer?.endpoint?.browseEndpoint?.browseId).find((id) => /^MPLY/.test(id || ''));
  if (!page) return null;
  const r = await nativeFetch('https://music.youtube.com/youtubei/v1/browse?prettyPrint=false', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://music.youtube.com' },
    body: JSON.stringify({ context: { client: { clientName: 'ANDROID_MUSIC', clientVersion: '7.21.50', hl: 'en' } }, browseId: page }) });
  const d = (await r.json()).contents?.elementRenderer?.newElement?.type?.componentType?.model?.timedLyricsModel?.lyricsData;
  const lines = (d?.timedLyricsData || []).map((x) => ({ t: +x.cueRange?.startTimeMilliseconds / 1000, text: String(x.lyricLine || '') })).filter((x) => isFinite(x.t));
  return lines.length ? { lines, text: lines.map((x) => x.text).join('\n'), source: d.sourceMessage || '' } : null;
}
handlers['mu:lyrics'] = async (videoId) => {
  checkId(videoId);
  const i = await innertube();
  try { const timed = await timedLyrics(i, videoId); if (timed) return timed; } catch {}
  try { const l = await i.music.getLyrics(videoId); return { text: mText(l?.description) || '', source: mText(l?.footer) || '' }; } catch { return { text: '', source: '' }; }
};

// Your real music library. The sign-in (TV client) can read it: "FEmusic_library_landing" lists Liked Music, playlists, albums and artists.
// The tiles' own contentId is unreliable here (Liked Music reports a video id), so the real address is taken from the tile's browse command.
handlers['mu:library'] = async () => {
  const i = await authed();
  const tiles = await tvPages(i, 'FEmusic_library_landing', 3);
  const out = { liked: null, playlists: [], albums: [], artists: [] }, seen = new Set();
  for (const t of tiles) {
    const bid = t.onSelectCommand?.browseEndpoint?.browseId || '';
    if (!bid || seen.has(bid)) continue; seen.add(bid);
    const title = rt(t.metadata?.tileMetadataRenderer?.title), lines = tileLines(t).flat(), thumb = tileThumb(t);
    if (bid === 'VLLM') out.liked = { kind: 'playlist', id: 'LM', auth: true, title: 'Liked music', sub: lines.find((x) => /songs?$/.test(x)) || lines.join(' • '), thumb };
    else if (/^VLOLAK/.test(bid)) out.albums.push({ kind: 'playlist', id: bid.slice(2), title, sub: lines.join(' • '), thumb });
    else if (/^VL/.test(bid)) out.playlists.push({ kind: 'playlist', id: bid.slice(2), auth: true, title, sub: lines.filter((x) => !/views?/.test(x)).join(' • ') || 'Playlist', thumb });
    else if (/^UC[\w-]{22}$/.test(bid)) out.artists.push({ kind: 'artist', id: bid, title, sub: lines.join(' • ') || 'Artist', thumb });
  }
  // The music library page leaves out playlists you made recently (and many made on YouTube); your own playlists come from the account's list.
  try {
    const mine = (await tvPages(i, 'FEplaylist_aggregation', 2)).map(tilePlaylist).filter(Boolean)
      .filter((p) => /^(Private|Public|Unlisted)\b/.test(p.meta) && !['LL', 'WL'].includes(p.id) && !seen.has('VL' + p.id))
      .map((p) => ({ kind: 'playlist', id: p.id, auth: true, own: true, title: p.title, sub: p.meta, thumb: p.thumb }));
    for (const p of out.playlists) p.own = p.own || false;
    const fresh = mine.filter((p) => /today|yesterday|hours? ago|minutes? ago/i.test(p.sub)), rest = mine.filter((p) => !fresh.includes(p));
    out.playlists = [...fresh, ...out.playlists, ...rest];
  } catch {}
  return out;
};
// The songs of one of your own lists (Liked Music, or a private or unlisted playlist) through the sign-in.
handlers['mu:private'] = async (id, cursor) => {
  id = String(id || ''); if (!/^[\w-]{2,64}$/.test(id)) throw new Error('Bad playlist id.');
  const i = await authed();
  const tiles = await tvPages(i, 'VL' + id, 6, cursor ? String(cursor) : null), vids = tileVideos(tiles);
  return { id, next: tiles.next || '', title: id === 'LM' ? 'Liked music' : '', sub: '', thumb: vids[0]?.thumb || '',
    tracks: vids.map((v) => ({ kind: 'song', id: v.id, title: v.title, sub: v.channel, artist: v.channel, artistId: v.channelId, thumb: v.thumb, duration: v.duration, artists: v.channel ? [{ name: v.channel, id: v.channelId }] : [], album: null })) };
};

// ---------- the app's own updates and Check and repair ----------
const REPO = 'Madmaxx636/youtube-android';
const cmpVer = (a, b) => { const x = String(a).replace(/^v/, '').split('.').map(Number), y = String(b).replace(/^v/, '').split('.').map(Number); for (let k = 0; k < 3; k++) { if ((x[k] || 0) !== (y[k] || 0)) return (x[k] || 0) - (y[k] || 0); } return 0; };
handlers['app:updateCheck'] = async (current) => {
  const r = await nativeFetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'youtube-android-updater' } });
  if (!r.ok) throw new Error('GitHub answered ' + r.status);
  const rel = await r.json(), v = String(rel.tag_name || '').replace(/^v/, '');
  if (!v || cmpVer(v, current) <= 0) return { status: 'none', version: v, current };
  const apk = (rel.assets || []).find((a) => /\.apk$/.test(a.name)), sums = (rel.assets || []).find((a) => a.name === 'SHA256SUMS');
  if (!apk || !sums) return { status: 'none', version: v, current, note: 'The newest release has no APK.' };
  const list = await (await nativeFetch(sums.browser_download_url, { headers: { 'User-Agent': 'youtube-android-updater' } })).text();
  const sha = (list.split('\n').map((l) => l.trim().split(/\s+/)).find((p) => p[1] === apk.name) || [])[0] || '';
  return { status: 'available', version: v, current, url: apk.browser_download_url, sha256: sha.toLowerCase(), size: apk.size, notes: String(rel.body || '').split(/\n\s*(?:SHA-256|The APK is signed)/)[0].trim().slice(0, 1500) };
};
handlers['app:diagnose'] = async (current) => {
  const out = [], add = (id, title, status, detail, fix) => out.push({ id, title, status, detail, fix: fix || null });
  const timed = async (fn) => { const t0 = Date.now(); try { return { ok: true, v: await fn(), ms: Date.now() - t0 }; } catch (e) { return { ok: false, err: String(e && e.message || e).slice(0, 120), ms: Date.now() - t0 }; } };
  const net = await timed(async () => (await nativeFetch('https://www.youtube.com/generate_204')).status);
  if (!net.ok) add('net', 'Internet connection', 'fail', 'YouTube could not be reached (' + net.err + '). Check Wi-Fi, mobile data or the VPN.');
  else add('net', 'Internet connection', 'ok', `YouTube answered in ${net.ms} ms.`);
  const signed = !!acc.read().active;
  const anon = await timed(async () => {
    const r = await nativeFetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20260623.01.00', hl: 'en', gl: 'US' } }, videoId: 'kJQP7kiw5Fk' }) });
    return (await r.json()).playabilityStatus?.status || '?';
  });
  if (!anon.ok) add('bot', 'YouTube without sign-in', 'warn', 'Could not ask YouTube: ' + anon.err);
  else if (anon.v === 'LOGIN_REQUIRED') add('bot', 'YouTube without sign-in', signed ? 'warn' : 'fail', signed ? 'YouTube asks this connection to prove it is not a bot (common with VPNs). Videos are looked up through your sign-in instead, which works.' : 'YouTube asks this connection to prove it is not a bot (common with VPNs). Sign in, or turn the VPN off, or some videos and captions will not load.', signed ? null : { id: 'signin', label: 'Sign in' });
  else add('bot', 'YouTube without sign-in', 'ok', 'YouTube answers this connection normally.');
  if (!signed) add('signin', 'Sign-in', 'warn', 'Not signed in. History, subscriptions, likes and your music library need a sign-in.', { id: 'signin', label: 'Sign in' });
  else {
    const w = await timed(async () => { const i = await authed(); await tvPages(i, 'FEhistory', 1); return (await whoami(i)).name; });
    if (w.ok) add('signin', 'Sign-in', 'ok', 'Signed in as ' + w.v + '.');
    else add('signin', 'Sign-in', 'fail', 'The saved sign-in did not work (' + w.err + '). Starting the session again usually fixes it; if not, sign out and in again.', { id: 'resetSession', label: 'Start again' });
  }
  const up = await timed(() => handlers['app:updateCheck'](current));
  if (!up.ok) add('app', 'App version', 'warn', `${current}. Could not check for a newer one (${up.err}).`);
  else if (up.v.status === 'available') add('app', 'App version', 'warn', `Version ${up.v.version} is out (you have ${current}).`, { id: 'appUpdate', label: 'Install' });
  else add('app', 'App version', 'ok', `${current}, the newest version.`);
  return out;
};
handlers['app:repair'] = async (what) => {
  if (what === 'resetSession') { resetSession(); if (acc.read().active) { try { await authed(); } catch (e) { return 'Started again, but the sign-in still fails: ' + (e.message || e); } } return 'The session was started again.'; }
  if (what === 'clearCaches') { for (const m of [infoCache, captionUrls, resolveCache2, relInfos, commentFeeds, commentThreads, chanCache, chanConts, ytdlpCache]) m.clear(); resetSession(); return 'Caches cleared.'; }
  throw new Error('Unknown repair.');
};

// ---------- changing your music library (through the sign-in) ----------
const checkPl = (id) => { if (!/^[\w-]{2,64}$/.test(String(id || ''))) throw new Error('Bad playlist id.'); return String(id); };
// Save an album or playlist to your library, or take it out (the same "like" YouTube Music uses for this).
handlers['mu:save'] = async (playlistId, on) => {
  const i = await authed();
  await i.actions.execute(on ? '/like/like' : '/like/removelike', { target: { playlistId: checkPl(playlistId) } });
  libIds = null; return true;
};
// What is in the library right now (ids of saved playlists and albums, and artists), so pages can show "Saved".
let libIds = null, libAt = 0;
handlers['mu:libraryIds'] = async () => {
  if (libIds && Date.now() - libAt < 5 * 60 * 1000) return libIds;
  const l = await handlers['mu:library']();
  libIds = { playlists: l.playlists.map((x) => x.id).concat(l.albums.map((x) => x.id)), artists: l.artists.map((x) => x.id) }; libAt = Date.now();
  return libIds;
};
// The TV client the sign-in uses cannot make or delete playlists ("Precondition check failed"); the embedded TV client, with the same sign-in, can.
const execAs = (i, path, body, client) => Object.getPrototypeOf(i.actions).execute.call(i.actions, path, { ...body, client });
handlers['me:createPlaylist'] = async (title, videoIds, privacy) => {
  title = String(title || '').trim().slice(0, 150); if (!title) throw new Error('The playlist needs a name.');
  const ids = (Array.isArray(videoIds) ? videoIds : []).filter((v) => /^[\w-]{11}$/.test(v)).slice(0, 200);
  const i = await authed();
  const r = await execAs(i, '/playlist/create', { title, privacyStatus: ['PUBLIC', 'UNLISTED', 'PRIVATE'].includes(privacy) ? privacy : 'PRIVATE', videoIds: ids, parse: false }, 'TV_EMBEDDED');
  const d = r.data || r; libIds = null;
  return { id: d.playlistId || (/"playlistId":"([\w-]+)"/.exec(JSON.stringify(d)) || [])[1] || '' };
};
// (the library's own remove looks the playlist up without the sign-in, which fails for private ones; YouTube can also remove by video id)
handlers['me:removeFromPlaylist'] = async (playlistId, videoId) => { const i = await authed(); await i.actions.execute('/browse/edit_playlist', { playlistId: checkPl(playlistId), actions: [{ action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', removedVideoId: checkId(videoId) }] }); return true; };
handlers['me:renamePlaylist'] = async (playlistId, title) => {
  title = String(title || '').trim().slice(0, 150); if (!title) throw new Error('The playlist needs a name.');
  await (await authed()).actions.execute('/browse/edit_playlist', { playlistId: checkPl(playlistId), actions: [{ action: 'ACTION_SET_PLAYLIST_NAME', playlistName: title }] });
  libIds = null; return true;
};
handlers['me:deletePlaylist'] = async (playlistId) => { const i = await authed(); await execAs(i, '/playlist/delete', { playlistId: checkPl(playlistId) }, 'TV_EMBEDDED'); libIds = null; return true; };

handlers['yt:stream-run'] = async (id, quality, forceProxy, safe, perf) => {
  checkId(id);
  const q = quality || cfg().quality || 'auto', key = id + '|' + q, hit = resolveCache2.get(key);
  const skip = new Set(perf?.skip || []);   // ways of finding this video that just failed to play it
  if (hit && Date.now() - hit.at < 20 * 60 * 1000 && !skip.size && !perf?.avoid?.length) return hit.v;
  let v = null, refused = null;
  const t0 = Date.now();
  // Signed in, the TV lookup answers in a fraction of a second (yt-dlp takes about 12 on a phone), so it goes first and yt-dlp is the fallback.
  if (acc.read().active && cfg().signinFallback !== false && !skip.has('signin')) { try { v = await tvStreams(id, q, perf); } catch (e) { tvState.last = { at: Date.now(), id, ok: false, err: String(e.message || e) }; console.log('[t] sign-in lookup failed: ' + String(e && e.message || e).slice(0, 200)); dlog('warn', 'sign-in lookup:', e); } }
  if (!v && engineReady() && !skip.has('ytdlp')) { try { v = await ytdlpStreams(id, q, perf); if (v) v = { ...v, via: v.via || 'ytdlp' }; console.log('[t] yt-dlp ' + (v ? 'ok' : 'none') + ' in ' + (Date.now() - t0) + ' ms');
    // The addresses are tried once before the player gets them: YouTube hands some out and then refuses them (or serves only the first part of the file).
    if (v && (refused = await checks.vet(v))) { dlog('warn', `stream: YouTube refused part of the addresses it gave for ${id} (HTTP ${refused.status} for ${refused.what}); asking another way`); ytdlpForget(id); v = null; } } catch (e) { console.log('[t] yt-dlp failed after ' + (Date.now() - t0) + ' ms: ' + (e && e.message || e)); dlog('warn', 'yt-dlp:', e); } } else if (!v) console.log('[t] yt-dlp engine not ready');
  // A look-ahead lookup (perf.quiet) leaves the other ways to the real request, which asks again, rather than spending a phone's time on them.
  if (!v && refused && perf?.quiet) throw Object.assign(new Error('YouTube refused the addresses; the other ways are tried when the video is opened.'), { quiet: true });
  let brief = false;
  if (!v) {
    // After a refusal (or when yt-dlp was set aside because it failed) the other lookup's addresses are tried as well, and the plain 360p stream is the last way.
    const trouble = (refused || skip.size) && engineReady();
    let p = null, pickErr = null;
    try { p = await pickStreams(id, q, undefined, perf?.avoid); } catch (e) { pickErr = e; if (!trouble) throw e; }
    const bad = p && trouble ? await checks.vet(p) : null;
    if (bad) dlog('warn', `stream: the other lookup's addresses for ${id} are refused too (HTTP ${bad.status} for ${bad.what})`);
    if (p && !bad) v = p;
    else {
      const plain = await checks.plainStream(id);
      if (plain) { v = plain; brief = true; }
      else if (p) v = p;   // nothing else works: the first part of the file plays, as it always did
      else throw refused ? new Error('YouTube refused the stream addresses for this video, and no other way of asking worked either. This often passes after a few minutes.') : pickErr;
    }
  }
  if (!v.info) v.info = { ...(v.video ? { video: lineInfo(v.video) } : {}), ...(v.audio ? { audio: lineInfo(v.audio) } : {}) };
  // a plain 360p stream is remembered for two minutes only: the refusal may be over by the time the video is opened again
  resolveCache2.set(key, { v, at: Date.now() - (brief ? 18 * 60 * 1000 : 0) }); capMap(resolveCache2, 20);
  return v;
};
handlers['yt:stream'] = async (id, quality, forceProxy, safe, perf) => {
  checkId(id);
  const key = id + '|' + (quality || cfg().quality || 'auto'), hit = resolveCache2.get(key);
  if (perf?.skip?.length || perf?.avoid?.length) { resolveCache2.delete(key); return handlers['yt:stream-run'](id, quality, forceProxy, safe, perf); }
  if (hit && Date.now() - hit.at < 20 * 60 * 1000) return hit.v;
  streamFg++;
  try { return await lookupStream(key, () => handlers['yt:stream-run'](id, quality, forceProxy, safe, perf)); }
  catch (e) { if (e && e.quiet) return handlers['yt:stream-run'](id, quality, forceProxy, safe, perf); throw e; }   // (it joined a look-ahead lookup that left the other ways undone)
  finally { streamFg--; }
};
if (/test/.test((window.AndroidBridge && AndroidBridge.version && AndroidBridge.version()) || '')) window.__tv = { tvPlayer, evalSandbox, tvEnv };   // test rig only
