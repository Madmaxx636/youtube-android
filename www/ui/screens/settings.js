// Settings, laid out like the official app's: a list of sections that open as pages.
import { h, ic } from '../dom.js';
import { app } from '../app.js';
import { S, setting, setSetting, localHistory, searches } from '../state.js';
import { page, push, pop } from '../nav.js';
import { pick, toast, confirmDialog } from '../overlay.js';
import { GROUPS, orderOf, defaults, applyLayout } from '../layout.js';
import { checkForUpdate } from '../updates.js';
import { blocked, backupText, parseBackup } from '../../extras.js';
import { dialog } from '../overlay.js';
import { DEFAULTS } from '../state.js';

const sw = (key, invert) => { const on = () => (invert ? !setting(key) : !!setting(key)); const el = h('span.sw' + (on() ? '.on' : ''), h('i')); el.toggle = async () => { await setSetting(key, invert ? on() : !on()); el.classList.toggle('on', on()); }; return el; };
function row({ icon, title, sub, onclick, toggle, trailing }) {
  const t = toggle ? sw(toggle.key, toggle.invert) : null;
  const r = h('button.srow2', { onclick: () => (t ? t.toggle() : onclick && onclick(r)) }, icon ? ic(icon) : h('span.ic-gap'), h('span.lbl', h('b', title), sub && h('small', sub)), t, trailing);
  return r;
}
const section = (name) => h('h3.sec', name);
function sub(title, build) {
  const p = page({ cls: 'settings', hdr: h('div.bar', h('button.ib', { onclick: () => pop(), 'aria-label': 'Back' }, ic('back')), h('h1.pt', title)) });
  build(p.body, p); push(p); return p;
}
const QUALITY = { '1080': 'Auto', auto: 'Higher picture quality', '480': 'Data saver' };
export function openSettings() {
  sub('Settings', (b) => {
    b.append(
      row({ icon: 'you', title: S.account ? S.account.name : 'Sign in', sub: S.account ? 'Switch account or sign out' : 'Sync your history, playlists and subscriptions', onclick: () => (S.account ? app.accountMenu() : app.signIn()) }),
      row({ icon: 'settings', title: 'General', sub: 'Appearance, start page', onclick: general }),
      row({ icon: 'tune', title: 'Customize layout', sub: 'Order of the tabs and buttons', onclick: customize }),
      row({ icon: 'play', title: 'Autoplay', sub: 'Play the next video automatically', toggle: { key: 'autoplayMode', invert: false }, onclick: null }),
      row({ icon: 'tune', title: 'Video quality preferences', sub: 'Resolution, codec, frame rate', onclick: quality }),
      row({ icon: 'cc', title: 'Captions', sub: 'Show captions by default', onclick: captions }),
      row({ icon: 'storage', title: 'Data saving', sub: 'Lower quality to use less data', onclick: dataSaving }),
      row({ icon: 'history', title: 'History & privacy', sub: 'Watch history, search history', onclick: privacy }),
      row({ icon: 'sparkle', title: 'SponsorBlock', sub: 'Skip sponsors and other segments', onclick: sponsor }),
      row({ icon: 'tune', title: 'Check and repair', sub: 'Find and fix problems with the connection, sign-in, video engine and updates', onclick: repair }),
      row({ icon: 'eye', title: 'Content and extras', sub: 'DeArrow, dislike counts, blocked channels, per-channel memory, backup', onclick: content }),
      row({ icon: 'info', title: 'About', sub: 'Version, updates, video engine, bug report', onclick: about }));
    // Autoplay is stored as a mode; the switch flips between "endless" and "off"
    const ap = b.querySelector('.srow2:nth-child(3) .sw'); if (ap) { ap.classList.toggle('on', setting('autoplayMode') !== 'off'); ap.parentNode.onclick = async () => { const m = setting('autoplayMode') === 'off' ? 'endless' : 'off'; await setSetting('autoplayMode', m); ap.classList.toggle('on', m !== 'off'); }; }
  });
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
function general() {
  sub('General', (b) => {
    const theme = row({ icon: 'dark', title: 'Appearance', sub: { auto: 'Device theme', dark: 'Dark theme', light: 'Light theme' }[setting('theme')], onclick: async () => { const v = await pick({ title: 'Appearance', value: setting('theme'), options: [['auto', 'Device theme'], ['dark', 'Dark theme'], ['light', 'Light theme']] }); if (v) { await setSetting('theme', v); theme.querySelector('small').textContent = { auto: 'Device theme', dark: 'Dark theme', light: 'Light theme' }[v]; } } });
    b.append(theme, row({ icon: 'shorts', title: 'Hide Shorts', sub: 'Remove Shorts shelves from your feeds', toggle: { key: 'hideShorts' } }),
      row({ icon: 'play', title: 'End screen suggestions', sub: 'Show "Up next" with a countdown when a video ends', toggle: { key: 'endScreen' } }),
      row({ icon: 'lock', title: 'Look videos up with my sign-in', sub: 'Much faster to start. If it fails, the video engine on the phone takes over', toggle: { key: 'signinFallback' } }),
      row({ icon: 'download', title: 'Prepare the next video', sub: 'Look up the next video, and the first videos of the home page and search results, ahead of time (opens almost at once; uses a little battery)', toggle: { key: 'prefetchNext' } }));
  });
}
function quality() {
  sub('Video quality preferences', (b) => {
    const cur = () => (setting('dataSaver') ? '480' : String(setting('quality')) === 'auto' ? 'auto' : String(setting('quality')) === '1080' ? '1080' : 'adv');
    const opts = [['1080', 'Auto', 'Plays up to 1080p'], ['auto', 'Higher picture quality', 'Plays the highest resolution, which uses more data'], ['480', 'Data saver', 'Lower picture quality, uses less data'], ['adv', 'Advanced', 'Choose a resolution']];
    const draw = () => { b.querySelectorAll('.opt').forEach((n) => n.remove()); const c = cur(); opts.forEach(([v, t, s]) => b.insertBefore(h('button.srow2.opt' + (c === v ? '.sel' : ''), { onclick: async () => { if (v === 'adv') { const r = await pick({ title: 'Resolution', value: String(setting('quality')), options: [['auto', 'Highest'], ['2160', '2160p'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']] }); if (r) { await setSetting('dataSaver', false); await setSetting('quality', r); } } else if (v === '480') { await setSetting('dataSaver', true); } else { await setSetting('dataSaver', false); await setSetting('quality', v); } draw(); } }, h('span.rd'), h('span.lbl', h('b', t), h('small', s))), b.firstChild)); [...b.querySelectorAll('.opt')].reverse().forEach((n) => b.appendChild(n)); };
    b.append(section('Video quality')); draw();
    b.append(section('Advanced'),
      row({ icon: 'tune', title: 'Video codec', sub: { auto: 'Automatic (H.264 up to 1080p)', avc1: 'H.264', vp9: 'VP9', av01: 'AV1' }[setting('codec')], onclick: async (r) => { const v = await pick({ title: 'Video codec', value: setting('codec'), options: [['auto', 'Automatic'], ['avc1', 'H.264'], ['vp9', 'VP9'], ['av01', 'AV1']] }); if (v) { await setSetting('codec', v); r.querySelector('small').textContent = v; } } }),
      row({ icon: 'speed', title: 'Frame rate limit', sub: { 0: 'No limit', 30: '30 fps', 60: '60 fps' }[setting('fps')] || 'No limit', onclick: async (r) => { const v = await pick({ title: 'Frame rate limit', value: String(setting('fps')), options: [['0', 'No limit'], ['30', '30 fps'], ['60', '60 fps']] }); if (v != null) { await setSetting('fps', v); r.querySelector('small').textContent = { 0: 'No limit', 30: '30 fps', 60: '60 fps' }[v]; } } }),
      row({ icon: 'playlist', title: 'Audio language', sub: setting('audioLang') === 'original' ? 'Original' : setting('audioLang'), onclick: async (r) => { const v = await pick({ title: 'Audio language', value: setting('audioLang'), options: [['original', 'Original'], ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['hi', 'Hindi'], ['ja', 'Japanese']] }); if (v) { await setSetting('audioLang', v); r.querySelector('small').textContent = v; } } }));
  });
}
function captions() {
  sub('Captions', (b) => b.append(row({ icon: 'cc', title: 'Always show captions', toggle: { key: 'subDefaultOn' } }), row({ icon: 'cc', title: 'Include automatic captions', toggle: { key: 'subAllowAuto' } }),
    row({ icon: 'translate', title: 'Caption language', sub: setting('subLang'), onclick: async (r) => { const v = await pick({ title: 'Caption language', value: setting('subLang'), options: [['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['pt', 'Portuguese'], ['hi', 'Hindi'], ['ja', 'Japanese']] }); if (v) { await setSetting('subLang', v); r.querySelector('small').textContent = v; } } })));
}
function dataSaving() {
  sub('Data saving', (b) => b.append(row({ icon: 'storage', title: 'Data saver', sub: 'Plays at ' + setting('dataSaverRes') + 'p or lower', toggle: { key: 'dataSaver' } }), row({ icon: 'phone', title: 'Battery saver', sub: 'Plays at ' + setting('powerRes') + 'p or lower', toggle: { key: 'powerSaver' } })));
}
function content() {
  sub('Content and extras', (b) => {
    b.append(
      row({ icon: 'eye', title: 'DeArrow', sub: 'Show crowd-written titles and thumbnails instead of clickbait. Pages already open change next time', toggle: { key: 'dearrow' } }),
      row({ icon: 'dislike', title: 'Show dislike counts', sub: 'Estimates from Return YouTube Dislike (the video id is sent to it)', toggle: { key: 'showDislikes' } }),
      row({ icon: 'speed', title: 'Remember speed and captions per channel', toggle: { key: 'rememberPerChannel' } }),
      row({ icon: 'block', title: 'Blocked channels', sub: 'Channels hidden from Home, Search and suggestions', onclick: blockedList }),
      section('Backup'),
      row({ icon: 'share', title: 'Back up settings', sub: 'Shares your settings and blocked channels as text. Your sign-in is never included', onclick: () => { try { window.AndroidBridge.share(backupText(S.settings)); } catch (e) { toast('Could not share: ' + e.message); } } }),
      row({ icon: 'download', title: 'Restore from a backup', sub: 'Paste the text you saved', onclick: restore }));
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
function privacy() {
  sub('History & privacy', (b) => b.append(row({ icon: 'history', title: 'Pause watch history', sub: 'Videos you watch will not be added to your history', toggle: { key: 'pauseHistory' } }),
    row({ icon: 'history', title: 'Send watch history to YouTube', sub: 'When signed in, add what you watch to your YouTube history', toggle: { key: 'syncHistory' } }),
    row({ icon: 'search', title: 'Pause search history', sub: 'Searches will not be saved', toggle: { key: 'searchHistory', invert: true } }),
    row({ icon: 'trash', title: 'Clear watch history on this device', onclick: async () => { if (await confirmDialog('Clear watch history?', 'This removes the history kept on this device.', 'Clear')) { localHistory.clear(); toast('History cleared'); } } }),
    row({ icon: 'trash', title: 'Clear search history', onclick: async () => { if (await confirmDialog('Clear search history?', '', 'Clear')) { searches.clear(); toast('Search history cleared'); } } })));
}
function sponsor() {
  const CATS = [['sponsor', 'Sponsor'], ['selfpromo', 'Unpaid or self promotion'], ['interaction', 'Interaction reminder'], ['intro', 'Intro'], ['outro', 'Endcards and credits'], ['preview', 'Preview or recap'], ['music_offtopic', 'Non-music section'], ['filler', 'Filler']];
  sub('SponsorBlock', (b) => b.append(row({ icon: 'sparkle', title: 'Skip segments', sub: 'Skips parts that the SponsorBlock community has marked', toggle: { key: 'sponsorblock' } }), section('Skip these'), ...CATS.map(([k, l]) => row({ title: l, toggle: { key: 'sbc_' + k } }))));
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
function about() {
  sub('About', (b) => {
    const ver = (window.AndroidBridge && AndroidBridge.version && AndroidBridge.version()) || '';
    const eng = h('small', 'Checking…'); b.append(row({ icon: 'info', title: 'App version', sub: ver }),
      row({ icon: 'download', title: 'Check for updates', sub: 'Looks for a newer version of this app', onclick: () => checkForUpdate(true) }),
      row({ icon: 'settings', title: 'Check for updates automatically', sub: 'Asks before downloading anything', toggle: { key: 'autoUpdate' } }), h('button.srow2', h('span', { style: 'width:24px;flex:none' }), h('span.lbl', h('b', 'Video engine'), eng)),
      row({ icon: 'download', title: 'Update the video engine', sub: 'Looks for a newer yt-dlp', onclick: async () => { toast('Updating…'); try { toast(String(await window.api.engineUpdate()).slice(0, 80) || 'Done'); eng.textContent = window.api.engineStatus(); } catch (e) { toast(e.message); } } }),
      row({ icon: 'share', title: 'Share a bug report', sub: 'Opens the share sheet before anything is sent', onclick: () => app.bugReport() }));
    try { eng.textContent = window.api.engineStatus(); } catch { eng.textContent = 'not available'; }
  });
}
