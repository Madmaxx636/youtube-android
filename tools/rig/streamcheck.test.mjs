// Tries www/streamcheck.js on its own.
//   node tools/rig/streamcheck.test.mjs                        the checks against made-up answers (no network)
//   LIVE_YTDLP=/usr/bin/yt-dlp LIVE_JS=/path/to/node-or-electron node tools/rig/streamcheck.test.mjs VIDEOID...
//     also resolves the videos with that yt-dlp and runs the real check on the real addresses, printing what it found
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { makeChecks, lineInfo } from '../../www/streamcheck.js';

const UA = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const addr = (o = {}) => `https://rr1---sn-x.googlevideo.com/videoplayback?expire=1&itag=${o.itag || 251}&c=${o.c || 'ANDROID_VR'}&mime=${o.mime || 'audio%2Fwebm'}&clen=${o.clen ?? 9730538}`;
// an address that serves only the first `wall` bytes (what an old yt-dlp's android_vr addresses do), then answers 403
const walled = (wall, seen) => async (url, init) => {
  const m = /[&?]range=(\d+)-(\d+)/.exec(url); seen && seen.push({ range: m && m[0], header: init.headers.Range, ua: init.headers['User-Agent'] });
  if (init.headers.Range) return { status: 416 };   // what YouTube does with both
  return { status: m && Number(m[2]) < wall ? 200 : 403 };
};
const mk = (fetch, extra = {}) => makeChecks({ fetch, ua: () => UA, ytdlp: async () => '', log: () => {}, ...extra });
let n = 0; const ok = (name) => console.log('ok  ', ++n, name);

// 1. the first bytes of a cut-short address pass, the last bytes do not: the check asks for the end of the file
{
  const seen = [], c = mk(walled(1048576, seen));
  assert.equal(await c.refusal(addr()), 403);
  assert.equal(seen[0].range, '&range=9730536-9730537'); assert.equal(seen[0].header, undefined, 'a Range header on top of the range in the address makes YouTube answer 416'); assert.equal(seen[0].ua, UA);
  ok('asks for the last two bytes, with the player\'s user agent, and sees the cut-off');
}
// 2. an address that serves everything is fine
{ const c = mk(async () => ({ status: 200 })); assert.equal(await c.refusal(addr()), 0); ok('a complete address passes'); }
// 3. no clen: falls back to the first two bytes
{ const seen = []; const c = mk(walled(10, seen)); assert.equal(await c.refusal('https://rr1.googlevideo.com/videoplayback?itag=18'), 0); assert.equal(seen[0].range, '&range=0-1'); ok('without a length it asks for the first two bytes'); }
// 4. rate limits, server trouble and a dead connection are not refusals
{
  for (const st of [429, 500, 503, 206]) assert.equal(await mk(async () => ({ status: st })).refusal(addr()), 0, 'status ' + st);
  assert.equal(await mk(async () => { throw new TypeError('network down'); }).refusal(addr()), 0);
  assert.equal(await mk(async () => ({ status: 404 })).refusal(addr()), 404);
  ok('429, 5xx and network errors are not refusals; 404 is');
}
// 5. vet: checks the picture and the sound, names the one that is refused
{
  const c = mk(async (url) => ({ status: /itag=140/.test(url) ? 403 : 200 }));
  const bad = await c.vet({ video: addr({ itag: 399, mime: 'video%2Fmp4', c: 'TVHTML5' }), audio: addr({ itag: 140, mime: 'audio%2Fmp4', c: 'TVHTML5' }) });
  assert.deepEqual(bad, { status: 403, what: '140 audio TVHTML5' });
  assert.equal(await c.vet({ video: addr({ itag: 399, mime: 'video%2Fmp4' }), audio: null }), null);
  assert.equal(await mk(async () => ({ status: 200 })).vet({ video: addr(), audio: addr() }), null);
  ok('vet names the refused address (format, kind, client) and passes good ones; audio-only works');
}
// 6. lineInfo
{ assert.deepEqual(lineInfo(addr({ itag: 251 })), { itag: '251', mime: 'audio/webm', client: 'ANDROID_VR' }); assert.deepEqual(lineInfo('nonsense'), {}); ok('lineInfo reads format, mime and client'); }
// 7. plainStream: tries the clients in turn, skips refused addresses, ends at the first good one
{
  const calls = [], asked = [];
  const ytdlp = async (a) => { const cl = /player_client=(\w+)/.exec(a.join(' '))[1]; calls.push(cl); asked.push(a.join(' ')); if (cl === 'tv_simply') throw new Error('ERROR: Requested format is not available'); return `https://r.googlevideo.com/videoplayback?itag=18&c=${cl}&clen=3433753\n`; };
  const c = mk(async (url) => ({ status: /c=android_vr/.test(url) ? 403 : 200 }), { ytdlp });
  const r = await c.plainStream('dQw4w9WgXcQ');
  assert.deepEqual(calls, ['tv_simply', 'android_vr', 'mweb']); assert.equal(r.via, 'plain:mweb'); assert.equal(r.limited, true); assert.equal(r.audio, null); assert.equal(r.info.video.itag, '18');
  assert.match(asked[0], /^--extractor-args youtube:player_client=tv_simply -g -f b --no-playlist https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ$/);
  ok('plain stream: skips a client with no format and a refused address, takes the next');
}
// 8. a bot check ends the search; nothing found gives null; the time budget is respected
{
  const calls = []; const bot = mk(async () => ({ status: 200 }), { ytdlp: async (a) => { calls.push(a); throw new Error('ERROR: [youtube] x: Sign in to confirm you\u2019re not a bot.'); } });
  assert.equal(await bot.plainStream('dQw4w9WgXcQ'), null); assert.equal(calls.length, 1);
  const none = mk(async () => ({ status: 403 }), { ytdlp: async () => 'https://r.googlevideo.com/videoplayback?itag=18&clen=100' });
  assert.equal(await none.plainStream('dQw4w9WgXcQ'), null);
  let k = 0; const slow = mk(async () => ({ status: 200 }), { ytdlp: async () => { k++; await new Promise((r) => setTimeout(r, 30)); return ''; } });
  assert.equal(await slow.plainStream('dQw4w9WgXcQ', 50), null); assert.ok(k >= 1 && k < 4, 'calls ' + k);
  ok('plain stream: a bot check ends it, all refused gives null, the time budget stops it');
}

// live: real yt-dlp, real addresses, the real check
if (process.env.LIVE_YTDLP) {
  const run = (args) => new Promise((res, rej) => execFile(process.env.LIVE_YTDLP, ['--ignore-config', '--no-warnings', '--no-update', ...(process.env.LIVE_JS ? ['--js-runtimes', 'node:' + process.env.LIVE_JS] : []), ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, maxBuffer: 1 << 26 }, (e, o, se) => (e ? rej(new Error(se || e.message)) : res(o))));
  const real = makeChecks({ fetch: (u, i) => fetch(u, i), ua: () => UA, ytdlp: run, log: (l, t) => console.log('   log', l, t) });
  const ver = (await run(['--version'])).trim();
  for (const id of process.argv.slice(2)) {
    const out = await run(['-g', '-f', "bv*[height<=1080]+ba[acodec~='^(mp4a|opus)'][audio_channels<=?2]", '--no-playlist', `https://www.youtube.com/watch?v=${id}`]).catch((e) => 'ERR ' + e.message.split('\n')[0].slice(0, 100));
    const lines = out.trim().split('\n').filter((l) => l.startsWith('http'));
    if (!lines.length) { console.log(`live yt-dlp ${ver} ${id}: no addresses (${out.trim().slice(0, 100)})`); continue; }
    const v = { video: lines[0], audio: lines[1] || null };
    console.log(`live yt-dlp ${ver} ${id}: ${lines.map((l) => { const i = lineInfo(l); return `${i.itag} ${i.client}`; }).join(' + ')} -> ${JSON.stringify(await real.vet(v))}`);
  }
}
console.log(`\n${n} checks passed`);
