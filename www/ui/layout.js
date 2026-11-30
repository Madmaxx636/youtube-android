// Which order the tabs and buttons are in. The choice is saved as { group: [ids in order] }; the elements take their place from CSS variables
// (--o-<group>-<position in the default order>), so changing the order moves them at once without rebuilding any page.
import { S, setting } from './state.js';

export const CHIPS = ['Music', 'Gaming', 'Live', 'News', 'Podcasts', 'Cooking', 'Technology', 'Sports', 'Movies', 'Comedy', 'Science', 'Travel', 'Fitness', 'Art', 'Cars'];
export const GROUPS = {
  tabs: { title: 'Bottom tabs', note: 'The tabs along the bottom of the screen', items: [['home', 'Home'], ['shorts', 'Shorts'], ['create', 'Create'], ['subs', 'Subscriptions'], ['you', 'You']] },
  top: { title: 'Top bar buttons', note: 'The buttons at the top of Home, Subscriptions and You', items: [['music', 'Music mode'], ['cast', 'Cast'], ['bell', 'Notifications'], ['search', 'Search']] },
  acts: { title: 'Video buttons', note: 'The row under a video', items: [['like', 'Like and dislike'], ['share', 'Share'], ['download', 'Download'], ['save', 'Save'], ['clip', 'Clip']] },
  chips: { title: 'Home categories', note: 'The category chips at the top of Home (All stays first)', items: CHIPS.map((c) => [c, c]) },
};
export const defaults = (g) => GROUPS[g].items.map((x) => x[0]);
export function orderOf(g) {
  const base = defaults(g), saved = ((setting('layout') || {})[g] || []).filter((id) => base.includes(id));
  return [...saved, ...base.filter((id) => !saved.includes(id))];
}
export function applyLayout() {
  const root = document.documentElement;
  for (const g of Object.keys(GROUPS)) { const base = defaults(g); orderOf(g).forEach((id, pos) => root.style.setProperty(`--o-${g}-${base.indexOf(id)}`, String(pos + 1))); }
}
/** Inline style that puts an element in its saved place. */
export const place = (g, id) => `order:var(--o-${g}-${defaults(g).indexOf(id)},0)`;
