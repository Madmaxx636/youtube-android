// Android Auto. The car asks the page for the lists to show and says what to play. The player is music mode's own,
// so the phone and the car always agree about what is playing.
import { ls } from './dom.js';
import { S } from './state.js';

// m: { enter, playList(songs, index, from), now(), queue(), index(), jump(n), downloads(), play() }
export function initCar(m) {
  const bridge = window.AndroidBridge;
  if (!bridge || !bridge.carResult) return null;
  const api = () => window.api;
  const lists = new Map(); let count = 0, home = [];
  const isSong = (x) => !!x && x.kind === 'song' && /^[\w-]{11}$/.test(x.id);
  const recent = () => ls.get('mrecent', []).filter(isSong);

  // a list of songs is remembered under a number, so choosing one plays it with the rest of its list after it
  const keep = (songs, from) => { const key = String(++count); lists.set(key, { songs, from }); if (lists.size > 40) lists.delete(lists.keys().next().value); return key; };
  const song = (t, key, i) => ({ id: `t:${key}:${i}`, title: t.title, sub: t.artist || t.sub || '', art: t.thumb || '' });
  const folder = (id, title, sub, art) => ({ id, title, sub: sub || '', art: art || '', folder: true });
  const entry = (it) => (!it ? null : it.kind === 'album' ? folder('al:' + it.id, it.title, it.sub, it.thumb) : it.kind === 'artist' ? folder('ar:' + it.id, it.title, it.sub, it.thumb)
    : it.kind === 'playlist' ? folder(`pl:${it.id}:${it.auth ? 'a' : 'p'}`, it.title, it.sub, it.thumb) : null);
  // songs and folders mixed, in the order given
  const rows = (items, from) => {
    const songs = items.filter(isSong), key = keep(songs, from);
    return items.map((it) => (isSong(it) ? song(it, key, songs.indexOf(it)) : entry(it))).filter(Boolean);
  };
  const collection = (tracks, from) => {
    const songs = (tracks || []).filter(isSong), key = keep(songs, from), out = songs.map((t, i) => song(t, key, i));
    return songs.length < 2 ? out : [{ id: 'all:' + key, title: 'Play all', sub: songs.length + ' songs' }, { id: 'shuf:' + key, title: 'Shuffle', sub: '' }, ...out];
  };

  async function children(id) {
    if (id === 'root') return [folder('home', 'Home'), folder('recent', 'Recent'), folder('library', 'Library'), folder('downloads', 'Downloads')];
    if (id === 'recent') return rows(recent(), 'Recently played');
    if (id === 'downloads') return collection(m.downloads(), 'Downloads');
    if (id === 'home') {
      home = (await api().muHome('')).sections.filter((s) => s.items.some((x) => ['song', 'album', 'playlist'].includes(x.kind)));
      return home.map((s, i) => folder('sec:' + i, s.title || 'For you', '', s.items[0] && s.items[0].thumb));
    }
    if (id.startsWith('sec:')) { const s = home[+id.slice(4)]; return s ? rows(s.items, s.title) : []; }
    if (id === 'library') {
      if (!S.signedIn) return [{ id: 'signin', title: 'Sign in on your phone', sub: 'Then your library shows here' }];
      const l = await api().muLibrary();
      const liked = l.liked || { kind: 'playlist', id: 'LM', auth: true, title: 'Liked music', sub: 'Auto playlist' };
      return [liked, ...l.playlists, ...l.albums, ...l.artists].map(entry).filter(Boolean);
    }
    if (id.startsWith('pl:')) {
      const [, pid, kind] = id.split(':');
      const r = kind === 'a' ? await api().muPrivate(pid) : await api().muPlaylist(pid);
      return collection(r.tracks, r.title);
    }
    if (id.startsWith('al:')) { const r = await api().muAlbum(id.slice(3)); return collection(r.tracks, r.title); }
    if (id.startsWith('ar:')) { const r = await api().muArtist(id.slice(3)); return rows(r.sections.flatMap((s) => s.items).slice(0, 60), r.name); }
    return [];
  }

  function resume() {
    m.enter();
    if (m.now()) return m.play();
    const r = recent(); if (r.length) return m.playList(r, 0, 'Recently played');
    const d = m.downloads(); if (d.length) m.playList(d, 0, 'Downloads');
  }

  const car = {
    browse(request, id) {
      children(String(id)).then((l) => l.slice(0, 200), (e) => { console.log('[t] car list failed: ' + (e && e.message || e)); return []; })
        .then((l) => bridge.carResult(request, JSON.stringify(l)));
    },
    play(id) {
      const [kind, key, i] = String(id).split(':'), l = lists.get(key);
      if (kind === 'signin' || kind === 'open') return;
      if (!l) return resume();   // a list from before the page was reloaded
      m.enter();
      if (kind === 'shuf') m.playList(l.songs.slice().sort(() => Math.random() - 0.5), 0, l.from);
      else m.playList(l.songs, kind === 'all' ? 0 : +i, l.from);
    },
    // "Play ... " spoken to the car
    async search(q) {
      if (!String(q || '').trim()) return resume();
      try {
        const first = (await api().muSearch(q, 'song')).sections.flatMap((s) => s.items).find(isSong);
        if (!first) return;
        m.enter(); m.playList([first], 0, first.title + ' Radio');   // the player carries on with songs like it
      } catch (e) { console.log('[t] car search failed: ' + (e && e.message || e)); }
    },
    jump(n) { m.jump(+n); },
    resume,
    // the songs around the one playing, for the car's "up next"
    queue() {
      const q = m.queue(), i = m.index(); if (!bridge.carQueue || i < 0) return;
      const from = Math.max(0, i - 5);
      bridge.carQueue(JSON.stringify(q.slice(from, from + 50).map((t, k) => ({ n: from + k, title: t.title, sub: t.artist || t.sub || '' }))), i);
    },
  };
  window.__car = car;
  bridge.carReady();
  return car;
}
