/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — no words here. */
/**
 * formats-feed.js — Studio learns new file formats between releases (owner 2026-12-11: "a check every three days for any new supported formats").
 *   GET https://getcadcraft.com/api/v1/formats → { data: { version, routes: { ext: [app slugs] } } }: the list /formats shows.
 * Every three days (and at start when the last good answer is older) the hub asks; the answer is kept in localStorage and applied to route.js (setLearned),
 * so an extension the built-in table does not know still reaches the app that opens it. It sends nothing about the person or their files, never downloads
 * anything, and follows the same switch as the news (Settings › Studio › News). Offline or a bad answer: the last good one stays.
 * Everything from the network is untrusted: extensions are checked against a plain pattern and app slugs against the suite's own list.
 */
export const SITE = 'https://getcadcraft.com';
export const EVERY_MS = 3 * 24 * 3600 * 1000;
const KEY = 'cadcraft.studio.formats';
const EXT = /^[a-z0-9][a-z0-9_.-]{0,31}$/;

/** Keep only well-formed extensions and the apps this suite holds. */
export function cleanRoutes(raw, apps) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [ext, list] of Object.entries(raw)) {
    if (!EXT.test(ext) || !Array.isArray(list)) continue;
    const a = list.filter((s) => typeof s === 'string' && (!apps || apps.includes(s)));
    if (a.length) out[ext] = [...new Set(a)];
  }
  return out;
}

export function formatsFeed({ fetch = globalThis.fetch, storage = globalThis.localStorage, now = () => Date.now(), apps = null, apply = () => {}, site = SITE } = {}) {
  const read = () => { try { const j = JSON.parse(storage.getItem(KEY) || 'null'); return j && typeof j === 'object' ? j : null; } catch { return null; } };
  return {
    /** Apply what was kept (no network). */
    useCached() { const c = read(); if (c && c.routes) apply(cleanRoutes(c.routes, apps)); return c ? c.at || 0 : 0; },
    /** Ask when the last good answer is three days old (or `force`). Resolves { asked, ok, version }. */
    async check({ force = false } = {}) {
      const c = read();
      if (!force && c && c.at && now() - c.at < EVERY_MS) return { asked: false, ok: true, version: c.version || '' };
      try {
        const r = await fetch(site + '/api/v1/formats', { credentials: 'omit', cache: 'no-cache', headers: { Accept: 'application/json' } });
        if (!r.ok) throw new Error('http ' + r.status);
        const j = await r.json();
        const routes = cleanRoutes(j && j.data && j.data.routes, apps);
        if (!Object.keys(routes).length) throw new Error('empty');
        const version = typeof j.data.version === 'string' ? j.data.version.slice(0, 20) : '';
        try { storage.setItem(KEY, JSON.stringify({ at: now(), version, routes })); } catch { /* full or private */ }
        apply(routes);
        return { asked: true, ok: true, version };
      } catch { return { asked: true, ok: false, version: (c && c.version) || '' }; }
    },
    forget() { try { storage.removeItem(KEY); } catch { /* nothing kept */ } },
  };
}
