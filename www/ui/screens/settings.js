// Settings: a search box over a short list of pages, each holding one kind of thing. Every option is described once in PAGES,
// and both the pages and the search are drawn from that. `k` are extra words the search finds an option by.
import { h, ic } from '../dom.js';
import { app } from '../app.js';
import { S, setting, setSetting, localHistory, searches, DEFAULTS } from '../state.js';
import { page, push, pop } from '../nav.js';
import { pick, toast, confirmDialog, dialog } from '../overlay.js';
import { GROUPS, orderOf, applyLayout } from '../layout.js';
import { setBoost } from '../engine.js';
import { checkForUpdate } from '../updates.js';
import { blocked, backupText, parseBackup } from '../../extras.js';

const LANGS = [['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['it', 'Italian'], ['ru', 'Russian'], ['ja', 'Japanese'], ['ko', 'Korean'], ['hi', 'Hindi'], ['id', 'Indonesian'], ['ar', 'Arabic'], ['tr', 'Turkish'], ['zh', 'Chinese']];
const SB_CATS = [['sponsor', 'Sponsor'], ['selfpromo', 'Unpaid or self promotion'], ['interaction', 'Interaction reminder'], ['intro', 'Intro'], ['outro', 'Endcards and credits'], ['preview', 'Preview or recap'], ['music_offtopic', 'Non-music section'], ['filler', 'Filler']];
const version = () => (window.AndroidBridge && AndroidBridge.version && AndroidBridge.version()) || '';
const engine = () => { try { const s = window.api.engineStatus(); return /^ready/.test(s) ? 'yt-dlp ' + s.replace(/^ready\s*/, '') : s || 'not available'; } catch { return 'not available'; } };

// the kinds of option
const sw = (icon, key, title, sub, k, more) => ({ type: 'switch', icon, key, title, sub, k, ...more });
const choice = (icon, key, title, options, k, more) => ({ type: 'choice', icon, key, title, options, k, ...more });
const act = (icon, title, sub, run, k) => ({ type: 'action', icon, title, sub, run, k });
const head = (title) => ({ type: 'head', title });

const PAGES = [
  { section: 'App', icon: 'dark', title: 'Appearance', about: 'Dark theme, order of tabs and buttons', items: [
    choice('dark', 'theme', 'Theme', [['auto', 'Same as the phone'], ['dark', 'Dark'], ['light', 'Light']], 'dark mode light mode night appearance colour color'),
    act('tune', 'Order of tabs and buttons', 'The bottom tabs, top buttons, video buttons and Home categories', () => customize(), 'customize layout reorder arrange bottom bar chips move'),
  ] },
  { section: 'App', icon: 'home', title: 'Home and feeds', about: 'Shorts, blocked channels', items: [
    sw('shorts', 'hideShorts', 'Hide Shorts', 'Takes Shorts out of your feeds'),
    act('block', 'Blocked channels', 'Channels hidden from Home, Search and suggestions', () => blockedList(), "unblock don't recommend"),
  ] },
  { section: 'Watching', icon: 'play', title: 'Playback', about: 'Autoplay, resume, speed, picture-in-picture', items: [
    sw('play', 'autoplayMode', 'Autoplay the next video', null, 'autoplay up next continue', { get: () => setting('autoplayMode') !== 'off', set: (on) => setSetting('autoplayMode', on ? 'endless' : 'off') }),
    sw('timer', 'endScreen', 'Countdown before the next video', 'Shows "Up next" for 5 seconds, so you can cancel', 'end screen suggestions autoplay'),
    sw('history', 'resume', 'Resume videos where I stopped', null, 'continue position remember'),
    sw('speed', 'rememberSpeed', 'Remember the playback speed', null, 'default speed'),
    sw('you', 'rememberPerChannel', 'Remember speed and captions for each channel', null, 'per channel subtitles'),
    sw('phone', 'pip', 'Picture-in-picture', 'Keeps the video in a small window when you leave the app', 'mini player popup floating background'),
    sw('download', 'prefetchNext', 'Get videos ready before I open them', 'Looks up the next video, and the first ones on Home and in search, ahead of time. Uses a little battery', 'prefetch preload faster prepare start'),
  ] },
  { section: 'Watching', icon: 'tune', title: 'Quality and data', about: 'Resolution, data saver, battery saver', items: [
    { type: 'custom', title: 'Video quality', k: 'resolution quality 1080p 720p 4k hd higher picture data saver mobile data metered bandwidth slow', build: qualityOptions },
    sw('phone', 'powerSaver', 'Battery saver', () => `Plays at ${setting('powerRes')}p or lower`, 'power saving'),
    head('Advanced'),
    choice('tune', 'codec', 'Video codec', [['auto', 'Automatic'], ['avc1', 'H.264'], ['vp9', 'VP9'], ['av01', 'AV1']], 'h264 format'),
    choice('speed', 'fps', 'Frame rate limit', [['0', 'No limit'], ['30', '30 fps'], ['60', '60 fps']], 'fps'),
  ] },
  { section: 'Watching', icon: 'volume', title: 'Audio', about: 'Language, volume boost', items: [
    choice('translate', 'audioLang', 'Audio language', [['original', 'Original (never dubbed)'], ...LANGS], 'dub dubbed track'),
    choice('volume', 'volumeBoost', 'Volume boost', [['0', 'Off'], ['3', '+3 dB'], ['6', '+6 dB'], ['9', '+9 dB'], ['12', '+12 dB']], 'louder quiet sound', { set: (v) => setBoost(+v) }),
  ] },
  { section: 'Watching', icon: 'cc', title: 'Captions', about: 'Language, when to show them', items: [
    sw('cc', 'subDefaultOn', 'Turn captions on automatically', null, 'subtitles cc show'),
    choice('translate', 'subLang', 'Caption language', LANGS, 'subtitles cc'),
    sw('cc', 'subAllowAuto', 'Include auto-generated captions', null, 'subtitles automatic'),
  ] },
  { section: 'Watching', icon: 'sparkle', title: 'SponsorBlock and extras', about: 'Skip sponsors, DeArrow, dislike counts', items: [
    sw('sparkle', 'sponsorblock', 'Skip marked segments', 'Skips parts of videos that viewers have marked, using SponsorBlock', 'sponsorblock ads sponsors'),
    head('Which segments'),
    ...SB_CATS.map(([k, title]) => sw(null, 'sbc_' + k, title, null, 'sponsorblock skip')),
    head('Community extras'),
    sw('eye', 'dearrow', 'DeArrow titles and thumbnails', 'Titles and pictures written by viewers, in place of clickbait. Pages already open change next time', 'clickbait'),
    sw('dislike', 'showDislikes', 'Show dislike counts', 'Estimates from Return YouTube Dislike (the video id is sent to it)', 'dislikes'),
  ] },
  { section: 'More', icon: 'history', title: 'Privacy and data', about: 'History, backup, reset', items: [
    head('History'),
    sw('history', 'pauseHistory', 'Pause watch history', 'Videos you watch are not recorded', 'incognito private'),
    sw('history', 'syncHistory', 'Add what I watch to my YouTube history', 'When you are signed in', 'sync account send'),
    sw('search', 'searchHistory', 'Pause search history', 'Searches are not saved', 'incognito private', { get: () => !setting('searchHistory'), set: (on) => setSetting('searchHistory', !on) }),
    act('trash', 'Clear watch history', 'The history kept on this phone', async () => { if (await confirmDialog('Clear watch history?', 'This removes the history kept on this device.', 'Clear')) { localHistory.clear(); toast('History cleared'); } }, 'delete erase'),
    act('trash', 'Clear search history', null, async () => { if (await confirmDialog('Clear search history?', '', 'Clear')) { searches.clear(); toast('Search history cleared'); } }, 'delete erase'),
    head('Backup and reset'),
    act('share', 'Back up settings', 'Shares your settings and blocked channels as text. Your sign-in is never included', () => { try { window.AndroidBridge.share(backupText(S.settings)); } catch (e) { toast('Could not share: ' + e.message); } }, 'export transfer'),
    act('download', 'Restore from a backup', 'Paste the text you saved', () => restore(), 'import'),
    act('repeat', 'Reset all settings', 'Your account, history and subscriptions are kept', () => resetAll(), 'default factory'),
  ] },
  { section: 'More', icon: 'help', title: 'Help and updates', about: 'Fix a problem, report a bug, update the app', items: [
    act('help', 'Check and repair', 'Tests the connection, sign-in, video engine and updates, and fixes what it can', () => repair(), 'not playing broken error fix problem troubleshoot'),
    act('repeat', 'Update the video engine', () => 'Try this when videos stop playing. Now: ' + engine(), () => updateEngine(), 'yt-dlp not playing version'),
    sw('lock', 'signinFallback', 'Look videos up through my sign-in', "Much faster to start. If it fails, the phone's video engine takes over", 'login bot check'),
    act('share', 'Share a bug report', 'Opens the share sheet. Nothing is sent until you choose where', () => app.bugReport(), 'problem log feedback'),
    head('Updates'),
    act('download', 'Check for updates', () => 'You have version ' + version(), () => checkForUpdate(true), 'new version about upgrade'),
    sw('bell', 'autoUpdate', 'Check for updates automatically', 'Asks before downloading anything', 'new version'),
  ] },
];

// ---------- drawing ----------
// Rows showing something that another control changed read it again.
const sync = () => { for (const el of document.querySelectorAll('.p-settings [data-sync]')) el.sync(); };
const synced = (el, fn) => { el.dataset.sync = '1'; el.sync = fn; return el; };
function row({ icon, title, sub, onclick, trailing }) {
  return h('button.srow2', { onclick }, icon ? ic(icon) : h('span.gap'), h('span.lbl', h('b', title), sub && h('small', sub)), trailing);
}
const section = (name) => h('h3.sec', name);
function sub(title, build) {
  const p = page({ cls: 'settings', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('h1.pt', title)) });
  build(p.body, p); push(p); return p;
}
function draw(it) {
  if (it.type === 'head') return section(it.title);
  if (it.type === 'custom') return it.build();
  const text = () => (typeof it.sub === 'function' ? it.sub() : it.sub);
  if (it.type === 'action') {
    const r = row({ icon: it.icon, title: it.title, sub: text(), onclick: it.run });
    return typeof it.sub === 'function' ? synced(r, () => { r.querySelector('small').textContent = text(); }) : r;
  }
  if (it.type === 'choice') {
    const value = () => String(setting(it.key)), label = () => (it.options.find(([v]) => v === value()) || [0, value()])[1];
    const r = row({ icon: it.icon, title: it.title, sub: label(), onclick: async () => {
      const v = await pick({ title: it.title, value: value(), options: it.options }); if (v == null) return;
      await (it.set ? it.set(v) : setSetting(it.key, v)); sync();
    } });
    return synced(r, () => { r.querySelector('small').textContent = label(); });
  }
  const isOn = () => (it.get ? it.get() : !!setting(it.key));
  const knob = h('span.sw', h('i'));
  const r = row({ icon: it.icon, title: it.title, sub: text(), trailing: knob, onclick: async () => { const on = !isOn(); await (it.set ? it.set(on) : setSetting(it.key, on)); sync(); } });
  r.setAttribute('role', 'switch');
  const paint = () => { knob.classList.toggle('on', isOn()); r.setAttribute('aria-checked', String(isOn())); };
  paint(); return synced(r, paint);
}
function qualityOptions() {
  const cur = () => (setting('dataSaver') ? '480' : ['auto', '1080'].includes(String(setting('quality'))) ? String(setting('quality')) : 'adv');
  const OPTS = [['1080', 'Auto', 'Plays up to 1080p'], ['auto', 'Higher picture quality', 'Plays the highest resolution, which uses more data'], ['480', 'Data saver', `${setting('dataSaverRes')}p or lower, to use less mobile data`], ['adv', 'Choose a resolution', null]];
  const choose = async (v) => {
    if (v === 'adv') {
      const r = await pick({ title: 'Resolution', value: String(setting('quality')), options: [['auto', 'Highest'], ['2160', '2160p'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']] });
      if (!r) return; await setSetting('dataSaver', false); await setSetting('quality', r);
    } else if (v === '480') await setSetting('dataSaver', true);
    else { await setSetting('dataSaver', false); await setSetting('quality', v); }
    sync();
  };
  const box = h('div.qopts');
  const paint = () => box.replaceChildren(...OPTS.map(([v, title, text]) => h('button.srow2.opt' + (cur() === v ? '.sel' : ''), { onclick: () => choose(v) }, h('span.rd'),
    h('span.lbl', h('b', title), h('small', v === 'adv' ? (cur() === 'adv' ? 'Now ' + setting('quality') + 'p' : 'Pick one yourself') : text)))));
  paint(); return synced(box, paint);
}

// Every option that matches what was typed, the likeliest first. Where names match, options that only mention the words are left out.
function results(q) {
  const words = q.split(/\s+/).map((w) => new RegExp('(?:^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  const has = (...text) => { const all = text.filter(Boolean).join(' '); return words.every((w) => w.test(all)); };
  const found = [];
  for (const pg of PAGES) {
    const items = []; let best = 0, under = '';
    for (const it of pg.items) {
      if (it.type === 'head') { under = it.title; continue; }
      // worth most when the words are in its name, then in what else it is known by, then in the heading it is under
      const named = (has(it.title) ? 3 : 0) + (has(it.k) ? 2 : 0) + (has(pg.title, under) ? 2 : 0);
      const score = named || (has(pg.title, under, it.title, typeof it.sub === 'function' ? it.sub() : it.sub, it.k, ...(it.options || []).map((o) => o[1])) ? 1 : 0);
      if (score) { items.push({ it, score }); best = Math.max(best, score); }
    }
    if (items.length) found.push({ pg, items, best });
  }
  if (!found.length) return [h('p.s-none', `No setting matches “${q}”. Try another word.`)];
  const least = found.some((x) => x.best > 1) ? 2 : 1;
  return found.filter((x) => x.best >= least).sort((a, b) => b.best - a.best)
    .flatMap(({ pg, items }) => [h('h3.sec', h('button.crumb', { onclick: () => openPage(pg) }, pg.title, ic('right'))), ...items.filter((x) => x.score >= least).map((x) => draw(x.it))]);
}
function openPage(pg) { sub(pg.title, (b) => b.append(...pg.items.map(draw))); }
function home() {
  const out = [row({ icon: 'you', title: S.account ? S.account.name : 'Sign in', sub: S.account ? 'Switch account or sign out' : 'Sync your history, playlists and subscriptions', onclick: () => (S.account ? app.accountMenu() : app.signIn()) })];
  let at = '';
  for (const pg of PAGES) {
    if (pg.section !== at) { at = pg.section; out.push(section(at)); }
    out.push(row({ icon: pg.icon, title: pg.title, sub: pg.about, onclick: () => openPage(pg) }));
  }
  return out;
}
export function openSettings() {
  sub('Settings', (b, p) => {
    const find = h('input.sfind', { type: 'search', placeholder: 'Search settings', 'aria-label': 'Search settings', autocapitalize: 'off', spellcheck: 'false' });
    const list = h('div');
    const show = () => { const q = find.value.trim().toLowerCase(); list.replaceChildren(...(q ? results(q) : home())); sync(); };
    find.oninput = show;
    find.onkeydown = (e) => { if (e.key === 'Enter') find.blur(); };   // puts the keyboard away so the results can be seen
    p.onShow = show; b.append(find, list); show();
  });
}

// ---------- actions and the screens of their own ----------
async function updateEngine() {
  toast('Updating…');
  try { toast(String(await window.api.engineUpdate()).slice(0, 80) || 'Done'); } catch (e) { toast(e.message); }
  sync();
}
async function resetAll() {
  if (!(await confirmDialog('Reset all settings?', 'Your account, history and subscriptions are kept.', 'Reset'))) return;
  for (const [k, v] of Object.entries(DEFAULTS)) await setSetting(k, v);
  applyLayout(); sync(); toast('Settings are back to their defaults');
}
function customize() {
  sub('Customize layout', (b) => {
    for (const g of Object.keys(GROUPS)) {
      const box = h('div.reorder');
      const draw = () => {
        const names = Object.fromEntries(GROUPS[g].items), order = orderOf(g);
        box.replaceChildren(...order.map((id, i) => h('div.srow2.ro', h('span.lbl', h('b', names[id])),
          h('button.ib.mv', { 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(i, -1) }, '▲'), h('button.ib.mv', { 'aria-label': 'Move down', disabled: i === order.length - 1, onclick: () => move(i, 1) }, '▼'))));
      };
      const move = async (i, d) => {
        const o = orderOf(g); [o[i], o[i + d]] = [o[i + d], o[i]];
        setSetting('layout', { ...(setting('layout') || {}), [g]: o }); applyLayout(); draw();
      };
      draw();
      b.append(section(GROUPS[g].title), h('p.rnote', GROUPS[g].note), box);
    }
    b.append(row({ icon: 'tune', title: 'Reset to the usual order', onclick: async () => { await setSetting('layout', {}); applyLayout(); toast('Order reset'); pop(); customize(); } }));
  });
}
function blockedList() {
  sub('Blocked channels', (b) => {
    const box = h('div');
    const draw = () => { const l = blocked.list(); box.replaceChildren(...(l.length ? l.map((c) => row({ icon: 'block', title: c.name || c.id, sub: 'Tap to unblock', onclick: () => { blocked.remove(c); toast('Unblocked'); draw(); } })) : [h('p.rnote.top', "None. Use \"Don't recommend\" in a video's menu.")])); };
    draw(); b.append(box);
  });
}
async function restore() {
  const text = await dialog({ title: 'Restore from a backup', input: { placeholder: 'Paste the backup text' }, actions: [{ label: 'Cancel', value: false }, { label: 'Restore', value: true }] });
  if (typeof text !== 'string' || !text.trim()) return;
  try { const r = parseBackup(text, DEFAULTS); for (const [k, v] of Object.entries(r.settings)) await setSetting(k, v); r.restore(); applyLayout(); toast('Restored'); }
  catch (e) { toast(e.message); }
}
function repair() {
  sub('Check and repair', (b) => {
    const list = h('div.rp-list'), foot = h('div.rp-foot');
    b.append(h('p.rnote.top', 'Tests the connection, whether YouTube asks this connection to prove it is not a bot, the sign-in, the video engine, the app version and the settings, and offers a fix for each problem.'), list, foot);
    const icon = { ok: '✓', warn: '!', fail: '✕' };
    let results = [];
    const fix = async (f, btn) => {
      if (btn) { btn.disabled = true; btn.textContent = 'Working…'; }
      try {
        if (f.id === 'signin') return app.signIn('Sign in so YouTube lets this connection look up videos.');
        if (f.id === 'appUpdate') { await checkForUpdate(true); return; }
        if (f.id === 'engine') toast(String(await window.api.engineUpdate()).slice(0, 90) || 'Done', 5000);
        else if (f.id === 'resetSettings') { for (const k of f.keys) await setSetting(k, DEFAULTS[k]); toast('Those settings are back to their defaults'); }
        else if (f.id === 'clearCaches') { window.api.clearCaches(); toast(await window.api.repair('clearCaches')); }
        else toast(await window.api.repair(f.id));
      } catch (e) { toast('Could not fix it: ' + e.message, 6000); }
      run();
    };
    async function run() {
      list.replaceChildren(h('div.rp-row', h('span.rp-ic.wait', '…'), h('div.rp-tx', h('b', 'Checking…'), h('span', 'This takes a few seconds'))));
      try { results = await window.api.diagnose(); } catch (e) { results = [{ id: 'x', title: 'Check', status: 'fail', detail: 'The check itself failed: ' + e.message }]; }
      const st = (() => { try { return window.api.engineStatus(); } catch { return ''; } })();
      results.push(/^ready/.test(st) ? { id: 'engine', title: 'Video engine (yt-dlp)', status: 'ok', detail: 'yt-dlp ' + st.replace(/^ready\s*/, '') + '. It updates itself every day.', fix: { id: 'engine', label: 'Update now' } } : { id: 'engine', title: 'Video engine (yt-dlp)', status: /^starting/.test(st) ? 'warn' : 'fail', detail: st ? 'The video engine is ' + st + '.' : 'The video engine is not available.', fix: { id: 'engine', label: 'Update now' } });
      const bad = Object.keys(DEFAULTS).filter((k) => { const v = setting(k), d = DEFAULTS[k]; return v !== undefined && d !== null && typeof d !== typeof v; });
      results.push(bad.length ? { id: 'settings', title: 'Settings', status: 'warn', detail: `${bad.length} setting${bad.length === 1 ? ' has a value' : 's have values'} of the wrong kind (${bad.slice(0, 4).join(', ')}).`, fix: { id: 'resetSettings', label: 'Reset them', keys: bad } } : { id: 'settings', title: 'Settings', status: 'ok', detail: 'All settings have valid values.' });
      list.replaceChildren(...results.map((r) => h('div.rp-row.' + r.status, h('span.rp-ic', icon[r.status] || '?'), h('div.rp-tx', h('b', r.title), h('span', r.detail)),
        r.fix && r.status !== 'ok' ? h('button.pill', { onclick: (e) => fix(r.fix, e.currentTarget) }, r.fix.label) : null)));
    }
    foot.append(h('button.pill', { onclick: run }, 'Check again'), h('button.pill', { onclick: () => fix({ id: 'clearCaches' }) }, 'Clear caches'),
      h('button.pill', { onclick: () => { window.api.share ? window.api.share(results.map((r) => `[${r.status.toUpperCase()}] ${r.title}: ${r.detail}`).join('\n')) : null; } }, 'Share the report'));
    run();
  });
}
