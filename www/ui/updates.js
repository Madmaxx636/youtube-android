// The app's own updater: looks for a newer release on GitHub, and with your OK downloads it, checks its SHA-256 and opens Android's installer.
import { setting } from './state.js';
import { toast, confirmDialog } from './overlay.js';
import { ls } from './dom.js';

const api = () => window.api;
let busy = false;
const fmtMB = (b) => (b ? ' (' + (b / 1048576).toFixed(0) + ' MB)' : '');

export async function checkForUpdate(manual) {
  if (busy) { if (manual) toast('An update is already downloading'); return; }
  let u;
  try { u = await api().updateCheck(); } catch (e) { if (manual) toast('Could not check for updates: ' + e.message); return; }
  ls.set('updChecked', Date.now());
  if (u.status !== 'available') { if (manual) toast(`You have the newest version (${u.current})`); return; }
  if (!manual && ls.get('updSkip', '') === u.version) return;   // asked about this one already and told "Later"
  const notes = u.notes ? '\n\nWhat changed:\n' + u.notes.replace(/[#*`]/g, '').replace(/^(\s*)- /gm, '$1• ').slice(0, 700) + (u.notes.length > 700 ? '…' : '') : '';
  const yes = await confirmDialog(`Update to ${u.version}?`, `You have ${u.current}. The download${fmtMB(u.size)} is checked against the checksum published with the release, and Android asks you before installing.${notes}`, 'Install', 'Later');
  if (!yes) { ls.set('updSkip', u.version); return; }
  if (!u.sha256) { toast('This release has no checksum, so it was not installed'); return; }
  if (!api().updateCanInstall()) { toast('Allow this app to install updates, then come back and tap Install again', 6000); api().updateAllow(); return; }
  busy = true; toast('Downloading the update…');
  api().updateStart(u.url, u.sha256);
}

export function init() {
  api().onUpdate((st) => {
    if (!st || !st.state) return;
    if (st.state === 'downloading') { if (st.pct % 20 === 0) toast(`Downloading the update… ${st.pct}%`); }
    else if (st.state === 'installing') toast('Opening the installer…');
    else if (st.state === 'confirm') { busy = false; toast('Confirm the update in the window Android shows', 5000); }
    else if (st.state === 'permission') { busy = false; toast('Allow this app to install updates, then tap Install again', 6000); }
    else if (st.state === 'done') { busy = false; toast('Updated'); }
    else if (st.state === 'cancelled') { busy = false; toast('Update cancelled'); }
    else if (st.state === 'error') { busy = false; toast('Update failed: ' + (st.detail || 'unknown error'), 7000); }
  });
  // On start: look for an update at most every 12 hours (Settings, Help and updates can turn this off).
  if (setting('autoUpdate') !== false && Date.now() - ls.get('updChecked', 0) > 12 * 3600 * 1000) setTimeout(() => checkForUpdate(false), 8000);
}
