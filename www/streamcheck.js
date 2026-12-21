// Checks on the stream addresses YouTube hands out, and the plain 360p stream used when they are no good.
// Apart from backend.js so it can be tried on its own with real addresses (tools/rig/streamcheck.test.mjs).

// What an address says about itself, for the log and for the player: format number, mime type, YouTube client. Nothing that identifies the address.
export const lineInfo = (u) => { try { const p = new URL(u).searchParams; return { itag: p.get('itag') || '', mime: p.get('mime') || '', client: p.get('c') || '' }; } catch { return {}; } };
const describe = (u) => { const i = lineInfo(u); return `${i.itag || '?'} ${(i.mime || '').split('/')[0]} ${i.client || ''}`.trim(); };

const BOT_RE = /confirm you.?re not a bot|sign in to confirm|Please sign in/i;
// The plain combined stream (360p, with sound) from the clients that still hand one out; the first whose address is not refused wins.
const PLAIN_CLIENTS = ['tv_simply', 'android_vr', 'mweb', 'web_safari'];

// fetch(url, { headers }) answers with something that has a status; ua() is the user agent the player will use; ytdlp(args) resolves with
// yt-dlp's output; log(level, text) is the app log.
export function makeChecks({ fetch, ua, ytdlp, log = () => {} }) {
  // YouTube sometimes hands out stream addresses and then refuses them (HTTP 403): for one video and not the next, and the refusals come and go
  // with how YouTube sees this connection. Asked for two bytes, an address says at once whether it will work, so it is tried before the player
  // gets it. The two bytes are the LAST two of the file: an address an old yt-dlp gets from the android_vr client serves the first megabyte of
  // the sound (a few of the picture) and then refuses everything, so its first bytes always look fine. Network trouble, a slow answer and
  // rate limits (429) are not refusals. Returns the HTTP status of a refusal, or 0.
  async function refusal(url) {
    let range = '0-1';
    try { const n = Number(new URL(url).searchParams.get('clen')); if (n > 4) range = `${n - 2}-${n - 1}`; } catch {}
    let timer;
    try {
      const r = await Promise.race([
        fetch(`${url}&range=${range}`, { headers: { 'User-Agent': ua() } }),   // (the range goes in the address ONLY: with a Range header as well, YouTube applies it to the two bytes that were asked for and answers 416)
        new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer')), 8000); }),
      ]);
      try { r.body && r.body.cancel && r.body.cancel(); } catch {}
      return r.status >= 400 && r.status < 500 && r.status !== 429 ? r.status : 0;
    } catch { return 0; } finally { clearTimeout(timer); }
  }
  // null when every address of a lookup ({ video, audio }) is fine; otherwise the first refusal: its status and which address it was.
  async function vet(v) {
    const us = [v.video, v.audio].filter(Boolean), all = await Promise.all(us.map(refusal)), i = all.findIndex(Boolean);
    return i < 0 ? null : { status: all[i], what: describe(us[i]) };
  }
  // A phone takes about ten seconds for each yt-dlp lookup, so the search stops once it has used up `budget` ms; a bot check ends it at once.
  async function plainStream(id, budget = 40000) {
    const tried = [], t0 = Date.now();
    for (const cl of PLAIN_CLIENTS) {
      if (Date.now() - t0 > budget) { tried.push(cl + ': out of time'); break; }
      try {
        const out = await ytdlp(['--extractor-args', `youtube:player_client=${cl}`, '-g', '-f', 'b', '--no-playlist', `https://www.youtube.com/watch?v=${id}`]);
        const u = String(out).trim().split('\n').filter(Boolean)[0];
        if (!u) { tried.push(cl + ': no stream'); continue; }
        const why = await refusal(u);
        if (!why) { log('info', `stream: a plain 360p stream from the ${cl} client`); return { video: u, audio: null, limited: true, via: 'plain:' + cl, info: { video: lineInfo(u) } }; }
        tried.push(`${cl}: refused (HTTP ${why})`);
      } catch (e) {
        const bot = BOT_RE.test(String(e && e.message || e)); tried.push(cl + ': ' + (bot ? 'bot check' : 'no format'));
        if (bot) break;
      }
    }
    log('warn', 'stream: no plain stream either (' + tried.join('; ') + ')');
    return null;
  }
  return { refusal, vet, plainStream };
}
