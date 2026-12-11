/* SPDX-License-Identifier: Apache-2.0 */
/**
 * addons-studio.js — Studio downloads the add-ons on the signed-in account's list (0.14 SZ.5, Lane D; owner 2026-12-06: "after install or on successful login obtain
 * the add-on list and have a modal explain it is downloading the latest add-ons/updates; the payload says how big; the modal cycles through the items").
 *
 * Studio's packed apps carry no add-on folders (pack/suite.mjs). The hub is the one window that asks the site and downloads; every app window shares its origin, so
 * the packages it stores (IndexedDB "cadcraft-addons", engines "cadcraft-addon-engines") are the ones each app's loader starts from. App windows only read
 * (app-addons-account-mount.js, `storeOnly`); the hub tells them with a BroadcastChannel ('cc-studio-addons') each time it stored something.
 *
 *   const sa = createStudioAddons({ desk, t, ui, apps, version, storage, headless })
 *   sa.accountChanged(acct)   after every read of desk.account.status(): signed in → check (and download), signed out → the calm line, nothing else
 *   sa.run({ reason })        'start' | 'signin' | 'online' | 'timer' | 'retry' → { state: 'off'|'signed-out'|'offline'|'up-to-date'|'done'|'partial'|'cancelled' }
 *   sa.isOn(id)               "is add-on X on this account's list?" (no network; what the last answer said) — the one call another feature makes (Offline help)
 *
 * Signed in = the shell (Rust) holds the token and adds it; nothing here sees one (`desktopFetch`). Signed out: no add-ons, no modal. Offline: no modal, the saved
 * add-ons keep working, the check runs next time. Every download is the account client's own `ensure`: hash and signature checked, all-or-nothing per add-on closure.
 */
import { AddonsAccount, deliveryFor } from '../assets/js/app-addons-account.js';
import { packageStore } from './addons-kit/addons.js';
import * as trust from './addons-kit/trust.js';

export const CHANNEL = 'cc-studio-addons';
export const MIGRATED_KEY = 'cc-studio-addons:migrated:';   // + the account's email: the 0.13 copy's choices join the account once
const TIMER_MS = 3 * 60 * 60 * 1000;
const QUIET_MS = 60 * 1000;   // a second check this soon after one that finished is skipped, unless the person just signed in

/** "38 MB" / "1.2 MB" / "640 KB" (decimal, US English; the same sizes the Library shows). */
export function sizeText(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 100e6) return Math.round(n / 1e6) + ' MB';
  if (n >= 1e6) return (Math.round(n / 1e5) / 10) + ' MB';
  if (n >= 1e3) return Math.round(n / 1e3) + ' KB';
  return n + ' B';
}

/** What each app's own loader (the 0.13 copy's, kept in this webview's storage) had switched on: {slug: {on:[ids], off:[ids]}}. */
export function readPrefs(apps, storage) {
  const out = {};
  for (const slug of apps) {
    let v = {}; try { v = JSON.parse((storage && storage.getItem('cc-addons:' + slug)) || '{}') || {}; } catch { v = {}; }
    const keys = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? Object.keys(m) : []);
    out[slug] = { on: keys(v.on), off: keys(v.off) };
  }
  return out;
}

export function createStudioAddons({ desk, t, ui = {}, apps = [], version = '', storage = null, headless = false, edition = null, now = () => Date.now(), fetchImpl = null, fetchLocal = null } = {}) {
  const ed = edition || (typeof window !== 'undefined' && window.ccEdition) || 'desktop';
  const packages = packageStore();
  // In Studio the account client finds the shell's bridge itself (viaDesk): its fetch is cadcraftDesktop.cloud.request, its sign-in is desk.account. A test hands `fetchImpl`.
  // 0.14 Studio size (Lane F): `apps` = the apps of this suite; the site sends and counts only the per-app add-on variants these apps need, and `bundledFor` says which app still carries
  // an add-on in its own build (it needs no package). Each distinct package is stored once; each app window loads its own.
  let bundledMap = null;
  const bundledFor = (a, id) => !!(bundledMap && Array.isArray(bundledMap[a]) && bundledMap[a].includes(id));
  const acc = new AddonsAccount({ app: 'studio', edition: ed === 'web' ? 'desktop' : ed, base: 'https://getcadcraft.com', trust, packages, storage: storage || undefined,
    storeOnly: false, apps: apps.length ? apps : undefined, bundledFor, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  let channel = null; try { channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null; } catch { channel = null; }
  const say = (kind, data) => { try { if (!headless && typeof ui[kind] === 'function') ui[kind](data); } catch (e) { console.warn('addons ui', e); } };
  let running = null, lastDone = 0, timer = null, ctl = null, lastAcct = null;
  let waiting = 0;   // add-ons still to download after a cancel or a failure: the hub's line offers "Download now"

  /** The 0.13 copy's add-ons join the account once (first sign-in of a 0.14 desktop on this computer); the server decides what, see AccountAddons::mergeFromPrefs. */
  async function migrate(email) {
    const key = MIGRATED_KEY + String(email || '').toLowerCase();
    try { if (storage && storage.getItem(key)) return { skipped: true }; } catch { /* blocked */ }
    try {
      const r = await acc.fetch(acc.base + '/api/v1/account/addons/merge', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ migrate: { apps: readPrefs(apps, storage) } }) });
      if (!r.ok) { try { await r.text(); } catch { /* drained */ } return { ok: false, status: r.status }; }
      const j = await r.json().catch(() => ({}));
      try { if (storage) storage.setItem(key, String(now())); } catch { /* blocked */ }
      return { ok: true, added: (j.data && j.data.added) || [] };
    } catch { return { ok: false, offline: true }; }
  }

  /** What each packed app still carries itself (the packer writes hub/addons-kit/bundled.json: {slug: [add-on ids]}); {} when the file is not there. */
  async function bundled() {
    if (bundledMap) return bundledMap;
    try { const r = await (fetchLocal || fetch)('./hub/addons-kit/bundled.json', { cache: 'no-store' }); bundledMap = r.ok ? await r.json() : {}; } catch { bundledMap = {}; }
    return bundledMap;
  }

  /**
   * The items this device still has to fetch: an add-on on the list that one of this suite's apps runs from the package (`serves` names the apps the signed package is for;
   * one every such app already carries in its own build is not fetched twice), its needs with it (engines come only with an add-on that needs them), minus what the store
   * holds at this version, and minus an update that waits for a yes (a new major version or new permissions: Settings › Your add-ons asks).
   */
  async function todo() {
    const confirm = new Set(((await acc.checkUpdates().catch(() => ({ confirm: [] }))).confirm || []).map((x) => x.id));
    const own = await bundled();
    const out = [], seen = new Set();
    for (const it of acc.items) {
      if (!it || !it.package || !it.package.version || it.available === false || it.kind === 'engine' || it.kind === 'field') continue;
      const d = deliveryFor(it, acc.edition, []);
      if (!d.ok || d.how === 'bundled') continue;   // the Apple build carries first-party code in the binary and downloads content only
      if (confirm.has(it.id)) continue;
      const serves = (it.serves || []).filter((a) => !apps.length || apps.includes(a));
      if (it.serves && it.serves.length && (!serves.length || serves.every((a) => (own[a] || []).includes(it.id)))) continue;   // no app of this suite needs the package
      const c = acc.closure(it.id);
      for (const m of (c.ok ? c.order : [it])) {
        const x = m.same_as ? acc.carrier(m) : m;   // 0.14 SZ.6: a same-package id is fetched (and counted) once, as its carrier
        if (!x || seen.has(x.id) || !x.package || !x.package.version || x.available === false) continue;
        const miss = await acc.missing(x);   // 0.14 Lane F: the packages of x this suite still lacks (an add-on with app variants: one per distinct copy the suite's apps need), each once
        if (!miss.length) continue;
        seen.add(x.id); out.push({ ...x, bytes: miss.reduce((a, j) => a + j.bytes, 0), packages: miss.length });
      }
    }
    return out;
  }

  async function runOnce(reason) {
    if (!desk || !desk.cloud || !desk.account) return { state: 'off' };
    if (!(await acc.refreshDesk())) { waiting = 0; say('signedOut', {}); return { state: 'signed-out' }; }
    say('signedIn', {});
    let email = ''; try { email = ((await desk.account.status()).user || {}).email || ''; } catch { /* no name */ }
    if (reason === 'signin' || reason === 'start') await migrate(email);
    const s = await acc.sync({ have: true, v: version });
    if (!s.ok) { if (s.signedOut) { say('signedOut', {}); return { state: 'signed-out' }; } return { state: 'offline' }; }
    const list = await todo();
    if (!list.length) { waiting = 0; say('idle', { waiting: 0 }); lastDone = now(); try { await acc.gc(); } catch { /* later */ } return { state: 'up-to-date' }; }
    const items = list.filter((i) => i.kind !== 'engine');
    const bytes = list.reduce((a, i) => a + (Number(i.bytes != null ? i.bytes : i.size_bytes) || 0), 0);
    ctl = { cancelled: false };
    const sizeOf = (i) => Number(i.bytes != null ? i.bytes : i.size_bytes) || 0;
    const total = Math.max(1, bytes);
    let done = 0, failed = [];
    const fin = new Set();
    say('open', { count: items.length || list.length, bytes, text: sizeText(bytes), updates: list.filter((i) => i.change === 'update').length });
    for (const it of (items.length ? items : list)) {
      if (ctl.cancelled) break;
      if (fin.has(it.id)) continue;
      say('item', { name: it.name || it.id, id: it.id, done, total, index: fin.size, count: items.length });
      let r = null;
      try { r = await acc.ensure(it.id); } catch { r = { ok: false, reason: 'error' }; }
      if (r && r.ok) {
        // the add-on and every engine it needed that was on the list are now stored
        const c = acc.closure(it.id);
        for (const x of (c.ok ? c.order : [it])) if (!fin.has(x.id) && list.some((l) => l.id === x.id)) { fin.add(x.id); done += sizeOf(list.find((l) => l.id === x.id)); }
        try { channel && channel.postMessage({ type: 'stored', id: it.id }); } catch { /* none */ }
        say('progress', { done, total });
      } else failed.push({ id: it.id, name: it.name || it.id, reason: (r && r.reason) || 'failed' });
    }
    const cancelled = ctl.cancelled; ctl = null;
    waiting = Math.max(0, (items.length || list.length) - fin.size + 0);
    if (cancelled) { say('cancelled', { waiting }); return { state: 'cancelled', failed }; }
    if (failed.length) { say('failed', { failed, count: failed.length, waiting }); return { state: 'partial', failed }; }
    lastDone = now();
    waiting = 0;
    say('done', { count: items.length, bytes });
    try { await acc.gc(); } catch { /* later */ }
    return { state: 'done' };
  }

  function run({ reason = 'start' } = {}) {
    if (running) return running;
    if (reason !== 'signin' && reason !== 'retry' && now() - lastDone < QUIET_MS) return Promise.resolve({ state: 'up-to-date', skipped: true });
    running = runOnce(reason).catch((e) => { console.warn('add-ons check', e); return { state: 'offline' }; }).finally(() => { running = null; });
    return running;
  }

  function accountChanged(acct) {
    const signed = !!acct && acct.state === 'signed_in';
    const was = !!lastAcct && lastAcct.state === 'signed_in';
    lastAcct = acct || null;
    if (!signed) { waiting = 0; say('signedOut', {}); return; }
    if (!timer && typeof setInterval === 'function') timer = setInterval(() => { run({ reason: 'timer' }); }, TIMER_MS);
    if (typeof window !== 'undefined' && !accountChanged.online) { accountChanged.online = true; window.addEventListener('online', () => { run({ reason: 'online' }); }); }
    run({ reason: was ? 'start' : (lastDone ? 'signin' : 'signin') });
  }

  return {
    acc, run, accountChanged,
    cancel() { if (ctl) ctl.cancelled = true; },
    retry() { return run({ reason: 'retry' }); },
    waiting: () => waiting,
    isOn: (id) => acc.isOn(id),
    isRunning: () => !!running,
  };
}
