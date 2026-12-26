// Signing in (the code shown on screen is typed at google.com/device), the account list and the bug report.
import { h } from '../dom.js';
import { app } from '../app.js';
import { S, refreshAccount } from '../state.js';
import { sheet, menu, toast } from '../overlay.js';

export function signIn(msg) {
  let body = h('div.login', h('p', msg || 'Sign in to sync your subscriptions, history and playlists.'), h('p.hint2', 'You sign in on google.com/device with a code, so your password never goes through this app.'), h('button.pill.pri', { onclick: begin }, 'Continue'));
  let off = null;
  const s = sheet({ title: 'Sign in', body: h('div', body), onClose: () => { off?.(); off = null; window.api.authCancel(); } });
  const box = s.body;
  function show(...n) { box.replaceChildren(h('div.login', ...n)); }
  async function begin() {
    show(h('p', 'Getting a code…'));
    off?.();
    off = window.api.onAuth((m) => {
      if (m.state === 'pending') show(h('p', 'On any device, open'), h('b.url', m.url.replace('https://', '')), h('p', 'and enter this code:'), h('div.code', m.code),
        h('button.pill.pri', { onclick: () => { try { window.AndroidBridge.copy(m.code); window.AndroidBridge.openExternal(m.url); } catch {} } }, 'Copy code and open'), h('p.hint2', 'This page waits until you finish.'));
      else if (m.state === 'done') { s.close(); refreshAccount().then(() => toast('Signed in')); }
      else if (m.state === 'error') show(h('p', 'Sign-in failed: ' + m.error), h('button.pill.pri', { onclick: begin }, 'Try again'));
    });
    try { await window.api.authBegin(); } catch (e) { show(h('p', e.message)); }
  }
}
export function accountMenu() {
  const rows = S.accounts.map((a) => ({ icon: a.id === (S.account && S.account.id) ? 'check' : 'you', label: a.name, sub: a.id === (S.account && S.account.id) ? 'Signed in' : 'Switch to this account', onclick: async () => { await window.api.authSwitch(a.id); await refreshAccount(); toast('Switched to ' + a.name); } }));
  rows.push({ icon: 'plus', label: 'Add account', onclick: () => signIn() });
  if (S.account) rows.push({ icon: 'logout', label: 'Sign out', danger: true, onclick: async () => { await window.api.authRemove(S.account.id); await refreshAccount(); toast('Signed out'); } });
  menu(rows, { title: 'Accounts' });
}
export async function bugReport() { try { const t = await window.api.report(); window.api.share(t); } catch (e) { toast('Could not make the report: ' + e.message); } }
