/* SPDX-License-Identifier: Apache-2.0 */
/**
 * hub.js — CadCraft Studio's home screen (docs/0.4-PART2.md track H; working name "Studio", decision 13: the name lives in
 * the language file's `studio.name` and `studio.short`, nowhere else). Plain JS, no build step.
 *
 * What it shows: the eight apps as tiles (layer colours, version, Open), recent files from
 * every app (H.4) and — signed in on the desktop — cloud drawings beside them (C.7), "Open a file…" + a drop zone that
 * route each file to the right app (H.5), the open windows (H.3), the account card (C.7) with the save queue (C.8),
 * what's new and updates (H.7), settings (theme, language, "always use") and help.
 *
 * Data: #studio-suite (suite.json, written by pack/suite.mjs from the Catalog and each app's release.json) and the
 * language catalog in #cc-lang (i18n.js). Every word goes through t(); file contents and names reach the DOM only as
 * text (el()).
 *
 * Opening an app (H.3): desktop (the shell's suite mode) → cadcraftDesktop.windows.open({app, paths, search}), one window
 * per document; browser → a new tab. Handing it a file (H.5/H.6): desktop paths go with the window; browser files go
 * through the same IndexedDB handoff the apps use between themselves (handoff.js), for apps whose build accepts it.
 */
import { t, has, init, locale } from '../assets/js/i18n.js';
import { setLearned, typeList, route, cleanAlways, knownExtensions, extOf } from './route.js';
import { openChannel, windowId } from './channel.js';
import { Journal } from './undo-journal.js';   // 0.9 EG.77: one Undo across the windows
import { putHandoff, newHandoffId } from './handoff.js';
import { cloudClient, cardModel, SyncQueue, SIGN_IN_AGAIN, CloudError, syncSign } from './cloud.js';
import { createHost, recentStore, createControlRelay } from './host.js';
import { wireJoin } from './live/hub-join.js';
import { LIFETIMES, LINK_LIFETIME_KEY, linkLifetime, setLinkLifetime } from './live/view.js';
import { newsFeed, newsDismissal, newer } from './news.js';
import { formatsFeed } from './formats-feed.js';
import { engineLabel, updateOutcome, updatesView, progressView } from './updates.js';
import { avatarStore } from './avatar.js';
import { mountConnectAi } from './connect-ai.js';
import { mountHosted } from './hosted.js';
import { machinesSettings } from './machines-ui.js';
import { mountStandards, effectiveStandards } from './standards-card.js';
import { mountAskKey, serveAsk } from './ask-key-card.js';   // AC.11: your own model
import { standardsText } from './ai-standards.js';
import { mountPacks } from './packs.mjs';
import { createActivityLog } from './ai-activity.js';
import { mountActivity } from './activity-card.js';
import { PACKS } from '../assets/js/skill-packs.js';
import { readFlags, writeRules, untilTaking } from './headless.js';   // no display: the shell's --headless flags (AGENTS-SPEC § 9f)
import { createWhiteLabel } from './white-label.js';   // FX.1150: White Label, a paid licensed account's own name in the header
import { createStudioAddons, sizeText } from './addons-studio.js';   // 0.14 SZ.5: Studio downloads the add-ons on the account's list

const doc = document;
const suite = JSON.parse(doc.getElementById('studio-suite').textContent);
const desk = window.cadcraftDesktop && Number(window.cadcraftDesktop.version) >= 1 ? window.cadcraftDesktop : null;
// Studio on a tablet (TB.4): one window, apps as views; set from the shell's info() at start.
let tablet = false;
const APPS = suite.apps.map((a) => a.slug);
// `cadcraft-studio --headless`: the shell hands over { allow, apps, roots, open } (null on a normal start). Nobody is at the screen: the hub writes each app's
// Settings › Assistants rule itself, keeps the server on, opens the apps asked for and shows nothing that waits for a person.
const headless = readFlags(window, suite.apps.map((a) => a.slug));
const appBy = Object.fromEntries(suite.apps.map((a) => [a.slug, a]));
// 0.14 SZ.5: the account's add-ons (hub/addons-studio.js). The modal and the calm "sign in" line are the hub's own markup (index.html data-addons*).
let studioAddons = null;
const LS = { news: 'cadcraft.studio.news.on', always: 'cadcraft.studio.always', lang: 'cadcraft.studio.lang', filter: 'cadcraft.studio.filter', ws: 'cadcraft.studio.workspace', tab: 'cadcraft.studio.tab' };
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* private mode */ } },
};

// A language other than the page's, chosen in Settings (or Automatic: the browser's languages) and packed in #studio-langs.
// The choice is also written as the cc_lang cookie, the one the apps read (assets/js/app-lang-boot.js), same format as i18n.js setLocale.
const matchLang = (want, have) => {
  const norm = (x) => String(x || '').trim().replace('_', '-').split('-').map((p, i) => (i === 0 ? p.toLowerCase() : p.length === 2 ? p.toUpperCase() : p.length === 4 ? p[0].toUpperCase() + p.slice(1).toLowerCase() : p)).join('-');
  const w = norm(want), base = w.split('-')[0];
  if (!/^[a-z]{2,3}(-|$)/.test(w)) return null;
  return have.find((h) => h === w) || have.find((h) => h === base) || have.find((h) => h.split('-')[0] === base) || null;
};
const chosenLang = () => ls.get(LS.lang) || '';
const setLangChoice = (v) => {
  ls.set(LS.lang, v || null);
  try { doc.cookie = 'cc_lang=' + (v ? encodeURIComponent(v) : '') + '; path=/; SameSite=Lax; max-age=' + (v ? 31536000 : 0); } catch { /* no cookies */ }
};
(() => {
  try {
    const all = JSON.parse(doc.getElementById('studio-langs')?.textContent || '{}');
    const have = Object.keys(all);
    let want = chosenLang();
    if (!want) {
      const nav = (typeof navigator !== 'undefined' && (navigator.languages?.length ? navigator.languages : [navigator.language])) || [];
      for (const n of nav) { const m = matchLang(n, have); if (m) { want = m; break; } }
    } else want = matchLang(want, have) || '';
    if (!want || want === locale()) return;
    if (all[want]) { init({ locale: want, chain: [want, 'en'], strings: { ...(all.en || {}), ...all[want] } }); doc.documentElement.lang = want; }
  } catch { /* keep the page's */ }
})();

// ------------------------------------------------------------------ helpers

function el(tag, attrs = {}, ...kids) {
  const n = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c);
  return n;
}
const icon = (name) => el('i', { class: 'bi bi-' + name, 'aria-hidden': 'true' });
const $ = (sel) => doc.querySelector(sel);

function whenText(ms) {
  if (!ms) return '';
  const diff = Math.round((ms - Date.now()) / 1000), abs = Math.abs(diff);
  try {
    const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
    if (abs < 45) return rtf.format(0, 'second');
    if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
    if (abs < 7 * 86400) return rtf.format(Math.round(diff / 86400), 'day');
    return new Date(ms).toLocaleDateString(locale(), { dateStyle: 'medium' });
  } catch { return new Date(ms).toLocaleString(); }
}

let statusTimer = null;
function say(msg, kind = 'info') {
  const s = $('[data-studio-status]');
  if (!s) return;
  s.textContent = msg;
  s.dataset.kind = kind;
  s.hidden = !msg;
  clearTimeout(statusTimer);
  if (msg && kind !== 'error') statusTimer = setTimeout(() => { s.hidden = true; }, 9000);
}

const always = () => cleanAlways(ls.get(LS.always), APPS);
const appName = (slug) => (appBy[slug] ? appBy[slug].name : slug);
const appUrl = (slug) => 'apps/' + slug + '/index.html';
/** An app's role / tagline / short in the hub's language (catalog.<slug>.<field>, packed from the site), else the English. */
const word = (slug, f, en) => (has('catalog.' + slug + '.' + f) ? t('catalog.' + slug + '.' + f) : en);

// ------------------------------------------------------------------ the channel (H.11) and windows (H.3)

const channel = openChannel({ app: 'studio', id: windowId('studio', { desktopId: 'main' }), title: t('studio.name') });
window.name = 'cadcraft-studio';   // app windows find the hub's tab by this name (window.js)
const openWindows = new Map();     // id → {id, app, title}

const shellWindows = new Set();    // FX.898: ids the shell has listed; one that leaves the list is closed

async function refreshWindows() {
  let list = [], fromShell = false;
  if (desk && desk.windows && typeof desk.windows.list === 'function') {
    try { list = (await desk.windows.list()).filter((w) => w.app && w.app !== 'studio' && w.id !== 'main'); fromShell = true; } catch { list = []; }
  } else {
    list = (await channel.peers()).filter((w) => APPS.includes(w.app));
  }
  openWindows.clear();
  for (const w of list) openWindows.set(w.id, w);
  renderWindows();
  if (fromShell) {
    const now = new Set(list.map((w) => w.id));
    for (const id of shellWindows) if (!now.has(id)) windowGone(id);
    for (const id of now) shellWindows.add(id);
  }
}

/** FX.898: a window's page says `bye` on the channel when it closes, but a web view that crashes or is torn down without running pagehide cannot.
 *  The assistants' relay would keep that window and ask it for its tools. The shell knows which windows are gone, so it is the one believed. */
function windowGone(id) {
  shellWindows.delete(id);
  if (openWindows.delete(id)) renderWindows();
  if (relay && relay.drop(id)) syncAssist();
}
channel.on('hello', (d, e) => { if (APPS.includes(e.app)) { openWindows.set(e.from, { id: e.from, app: e.app, title: (d && d.title) || '' }); renderWindows(); } });
channel.on('bye', (d, e) => { if (openWindows.delete(e.from)) renderWindows(); });

// ---- EG.77 (0.9 mounts-09): "Undo last step" across the windows. Each app window tells the channel `edit.done` after every step (window.js forwards the
// app's own `cc-undo-report`); the journal keeps the newest step per window. The button names the newest one, asks first, then asks THAT window to probe
// and run its own next undo (undo.probe / undo.run, answered with undo.reply). A window whose stack moved on is skipped, never forced.
const journal = new Journal();
const asks = new Map();   // rid → { win, resolve, timer }
let askSeq = 0;
channel.on('undo.reply', (d, e) => {
  const p = d && typeof d.rid === 'string' ? asks.get(d.rid) : null;
  if (!p || p.win !== e.from) return;
  clearTimeout(p.timer); asks.delete(d.rid); p.resolve(d.reply === undefined ? null : d.reply);
});
const askWindow = (win, type, data) => new Promise((resolve) => {
  const rid = 'u' + (++askSeq) + '-' + Math.random().toString(36).slice(2, 8);
  const timer = setTimeout(() => { asks.delete(rid); resolve(null); }, 2000);   // a closed or silent window: no answer
  asks.set(rid, { win, resolve, timer });
  channel.post(type, { ...(data || {}), rid }, win);
});
channel.on('edit.done', (d, e) => { if (APPS.includes(e.app)) { journal.record(e.from, e.app, d, Date.now()); renderUndo(); } });
channel.on('bye', (d, e) => { journal.forget(e.from); renderUndo(); });
function renderUndo() {
  const box = $('[data-undo-across]');
  if (!box) return;
  const next = journal.next();
  box.hidden = !next;
  if (!next) return;
  box.querySelector('[data-undo-run]').textContent = t('undo.across');
  box.querySelector('[data-undo-what]').textContent = t('undo.across.what', { label: next.label || t('undo.across.step'), app: appName(next.app) });
}
async function undoAcross() {
  const next = journal.next();
  if (!next) { say(t('undo.across.nothing')); renderUndo(); return; }
  const label = next.label || t('undo.across.step'), app = appName(next.app);
  if (!(await confirmBox(t('undo.across.confirm.title', { label, app }), t('undo.across.confirm.body'), t('undo.across.confirm.go')))) return;
  const r = await journal.undo(askWindow);
  say(r.ok ? t('undo.across.done', { label: r.label || label, app: appName(r.app) }) : t('undo.across.moved'), r.ok ? 'info' : 'error');
  renderUndo();
}
doc.addEventListener('click', (ev) => { if (ev.target && ev.target.closest && ev.target.closest('[data-undo-run]')) undoAcross(); });

/** Open an app window. paths (desktop) and search ("?handoff=…") go with it. Browser: call inside the click. */
async function openApp(slug, { paths = [], search = '' } = {}) {
  if (!appBy[slug]) return null;
  if (desk && desk.windows && typeof desk.windows.open === 'function') {
    // Tablet: Android's Back only hides a view, its work kept. Tapping the app again goes back to that view (its unsaved
    // drawing) rather than starting a second, empty one.
    if (tablet && !paths.length && !search && typeof desk.windows.list === 'function') {
      const open = (await desk.windows.list().catch(() => [])).filter((w) => w.app === slug);
      if (open.length) { await desk.windows.focus(open[open.length - 1].id); return { id: open[open.length - 1].id }; }
    }
    const w = await desk.windows.open({ app: slug, paths, search });
    setTimeout(refreshWindows, 400);
    return w;
  }
  if (desk) {
    // A shell without suite windows yet: the hub's own window becomes the app (the app bar's Studio button comes back).
    location.href = appUrl(slug) + search;
    return { id: 'main' };
  }
  const w = window.open(appUrl(slug) + search, '_blank');
  return w ? { id: null, window: w } : null;
}

/** The browser allows one new tab per click: anything more waits here as a button the person clicks. */
function pending(label, run) {
  const ul = $('[data-pending]');
  const li = el('li', {}, el('button', { type: 'button', class: 'studio-btn studio-btn-sm', onclick: async () => { li.remove(); ul.hidden = !ul.children.length; await run(); } }, label));
  ul.append(li);
  ul.hidden = false;
}

/** Hand a browser File (or Blob with a name) to an app. Inside the click: the tab opens first. */
async function handTo(slug, file) {
  const a = appBy[slug];
  if (!a.accepts_handoff) {
    if (!(await openApp(slug))) { pending(t('open.pending', { app: a.name, file: file.name }), () => handTo(slug, file)); return; }
    say(t('open.manual', { app: a.name, file: file.name }), 'info');
    return;
  }
  const id = newHandoffId();
  const w = await openApp(slug, { search: '?handoff=' + id });
  if (!w) { pending(t('open.pending', { app: a.name, file: file.name }), () => handTo(slug, file)); return; }
  try { await putHandoff(id, file, 'studio'); say(t('open.sent', { app: a.name, file: file.name })); }
  catch { if (w.window) w.window.close(); say(t('open.storage'), 'error'); }
}

// ------------------------------------------------------------------ choosing an app (H.5)

/** Ask which app opens `name` (PDF: review or takeoff). → slug or null. Remembers "always use". */
function askApp(name, r) {
  const dlg = $('[data-ask]');
  const list = dlg.querySelector('[data-ask-apps]');
  const remember = dlg.querySelector('[data-ask-always]');
  // r.noRemember: a question that isn't about a file type (which app a live session is in); `name` is then the question.
  dlg.querySelector('[data-ask-title]').textContent = r.noRemember ? name : t('ask.title', { file: name });
  dlg.querySelector('[data-ask-always-label]').textContent = r.noRemember ? '' : t('ask.always', { ext: '.' + r.ext });
  remember.closest('label').hidden = !!r.noRemember;
  remember.checked = false;
  list.replaceChildren(...r.apps.map((slug) => el('button', { type: 'button', class: 'studio-ask-app layer-' + appBy[slug].layer, value: slug },
    el('span', { class: 'studio-swatch', 'aria-hidden': 'true' }), el('strong', {}, appBy[slug].name), el('span', { class: 'studio-ask-role' }, word(slug, 'role', appBy[slug].role)))));
  return new Promise((resolve) => {
    const done = (v) => { dlg.close(); list.replaceChildren(); resolve(v); };
    list.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
      if (remember.checked && !r.noRemember) { const a = always(); a[r.ext] = b.value; ls.set(LS.always, JSON.stringify(a)); renderSettingsTypes(); }
      done(b.value);
    }, { once: true }));
    dlg.addEventListener('cancel', () => done(null), { once: true });
    dlg.querySelector('[data-ask-cancel]').onclick = () => done(null);
    dlg.showModal();
  });
}

/** Route one picked/dropped file. `item` = {name, path?, file?}. In the browser this must start inside the gesture. */
// FX.27: on the desktop a dropped file can arrive twice (the shell's native drop gives its path, the page's own drop event gives the File).
// The same name within 1.5 s is one drop.
const routedAt = new Map();
async function routeOne(item) {
  const now = Date.now();
  if (desk && item.name && now - (routedAt.get(item.name) || 0) < 1500) return;
  if (item.name) routedAt.set(item.name, now);
  const r = route(item.name, { apps: APPS, always: always() });
  if (!r.known || !r.apps.length) { say(t('open.unknown', { file: item.name, ext: r.ext ? '.' + r.ext : '' }), 'error'); return; }
  let slug = r.app;
  if (r.ask) {
    // The choice is a click of its own, so the new tab that follows it is allowed.
    slug = await askApp(item.name, r);
    if (!slug) return;
  }
  if (item.path && desk) { await openApp(slug, { paths: [item.path] }); say(t('open.sent', { app: appName(slug), file: item.name })); return; }
  if (item.file) {
    createHost({ app: slug, recentStore: recents, window: null, document: null }).recent.add({ name: item.name, size: item.file.size, lastModified: item.file.lastModified, path: null, handle: item.handle || null }, 'open').then(renderRecent);
    await handTo(slug, item.file);
  }
}

async function routeMany(items) {
  for (const it of items) await routeOne(it);   // one window per document (H.3)
}

// The open dialog: every type the suite's apps open.
async function pickAndOpen() {
  const exts = knownExtensions(APPS).filter((e) => !e.includes('.'));
  if (desk) {
    const paths = await desk.openDialog({ multiple: true, title: t('open.dialog'), filters: [{ name: t('open.filter'), extensions: exts }] });
    if (paths && paths.length) await routeMany(paths.map((p) => ({ name: String(p).split(/[\\/]/).pop(), path: p })));
    return;
  }
  if (typeof window.showOpenFilePicker === 'function') {
    try {
      const hs = await window.showOpenFilePicker({ multiple: true, id: 'studio-open', excludeAcceptAllOption: false,
        types: [{ description: t('open.filter'), accept: { 'application/octet-stream': exts.map((e) => '.' + e) } }] });
      const items = [];
      for (const h of hs) { const f = await h.getFile(); items.push({ name: f.name, file: f, handle: h }); }
      await routeMany(items);
    } catch (e) { if (e && e.name !== 'AbortError') say(t('open.failed'), 'error'); }
    return;
  }
  const inp = el('input', { type: 'file', multiple: true, accept: exts.map((e) => '.' + e).join(','), hidden: true });
  inp.addEventListener('change', () => { routeMany([...inp.files].map((f) => ({ name: f.name, file: f }))); inp.remove(); });
  doc.body.append(inp);
  inp.click();
}

function wireDrop() {
  const zone = $('[data-drop]');
  let depth = 0;
  doc.addEventListener('dragenter', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { depth++; doc.body.classList.add('is-dropping'); } });
  doc.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) doc.body.classList.remove('is-dropping'); });
  doc.addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
  doc.addEventListener('drop', async (e) => {
    depth = 0;
    doc.body.classList.remove('is-dropping');
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    e.preventDefault();
    const dt = e.dataTransfer;
    const items = [...dt.items].filter((i) => i.kind === 'file').map((i) => ({ file: i.getAsFile(), handle: typeof i.getAsFileSystemHandle === 'function' ? i.getAsFileSystemHandle().catch(() => null) : null }));
    const out = [];
    for (const it of items) { if (!it.file) continue; const h = it.handle ? await it.handle : null; out.push({ name: it.file.name, file: it.file, handle: h && h.kind === 'file' ? h : null }); }
    routeMany(out);
  });
  if (zone) zone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickAndOpen(); } });
}

// Files the suite was started with, or double-clicked while it runs (desktop: the shell hands them to the hub).
function wireLaunch() {
  if (!desk) return;
  const take = (paths) => routeMany((paths || []).map((p) => ({ name: String(p).split(/[\\/]/).pop(), path: p })));
  if (typeof desk.onOpenFiles === 'function') desk.onOpenFiles(take);
  if (typeof desk.launchFiles === 'function') desk.launchFiles().then(take).catch(() => {});
  // A per-app shortcut ("CadCraft", "BimCraft", … from the Studio installer, `--app=<slug>`): open that app (SD.6).
  const w = desk.windows;
  if (w && typeof w.launchApps === 'function') {
    w.onLaunchApp((slug) => { launchApp(slug).catch(() => {}); });
    w.launchApps().then((slugs) => (slugs || []).forEach((slug) => launchApp(slug).catch(() => {}))).catch(() => {});
  }
}

// partcraft#3: a shortcut for an app that already has a window brings that window up instead of opening a second one. A second
// window of the same app answered the assistant link too, so calls such as part_script_run could go to the wrong one and hang.
const launching = new Set();   // slugs whose window is being opened now (two quick starts, or the same slug at start and again)
async function launchApp(slug) {
  if (!appBy[slug] || launching.has(slug)) return null;
  launching.add(slug);
  try {
    const ws = desk && desk.windows;
    if (ws && typeof ws.list === 'function' && typeof ws.focus === 'function') {
      const open = (await ws.list().catch(() => [])).filter((x) => x.app === slug && x.id !== 'main');
      if (open.length) { await ws.focus(open[open.length - 1].id); return { id: open[open.length - 1].id }; }
    }
    return await openApp(slug);
  } finally { launching.delete(slug); }
}

// ------------------------------------------------------------------ tiles (H.1)

function renderTiles() {
  const ul = $('[data-tiles]');
  ul.replaceChildren(...suite.apps.map((a) => el('li', { class: 'studio-tile layer-' + a.layer, 'data-app': a.slug },
    el('div', { class: 'studio-tile-head' },
      el('span', { class: 'studio-swatch', 'aria-hidden': 'true' }),
      el('h3', { class: 'studio-tile-name' }, a.name),
      el('span', { class: 'studio-tile-ver', title: t('tile.version.title') }, a.release === 'dev' ? t('tile.dev') : t('tile.version', { v: a.release }))),
    el('p', { class: 'studio-tile-role' }, word(a.slug, 'role', a.role)),
    el('p', { class: 'studio-tile-short' }, word(a.slug, 'short', a.short)),
    el('div', { class: 'studio-tile-foot' },
      el('button', { type: 'button', class: 'studio-btn studio-btn-plot', 'data-open-app': a.slug, onclick: () => openApp(a.slug) }, t('tile.open'), el('span', { class: 'visually-hidden' }, ' ' + a.name)),
      el('span', { class: 'studio-tile-count', 'data-tile-count': a.slug, hidden: true }))),
  ));
}

function renderWindows() {
  const box = $('[data-windows]');
  const list = [...openWindows.values()];
  box.hidden = !list.length;
  for (const a of suite.apps) {
    const n = list.filter((w) => w.app === a.slug).length;
    const c = doc.querySelector(`[data-tile-count="${a.slug}"]`);
    if (c) { c.hidden = !n; c.textContent = t('tile.windows', { n }); }
  }
  // Tablets: the apps are views in Studio's one window, so this list is the switcher, with Close (TB.4).
  const closable = tablet && desk && desk.windows && typeof desk.windows.close === 'function';
  box.querySelector('ul').replaceChildren(...list.map((w) => el('li', { class: 'studio-win layer-' + (appBy[w.app]?.layer || 'blue') },
    el('span', { class: 'studio-swatch', 'aria-hidden': 'true' }),
    el('span', { class: 'studio-win-title' }, w.title || appName(w.app)),
    el('button', { type: 'button', class: 'studio-btn studio-btn-sm', onclick: () => focusWindow(w) }, t('windows.show')),
    closable ? el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', 'data-close-window': w.id, onclick: () => closeView(w) }, t('windows.close')) : null)));
}

/** Tablets: close an app's view; an app with unsaved work is closed only after asking. */
async function closeView(w) {
  let done = await desk.windows.close(w.id).catch(() => false);
  if (!done) {
    const sure = await confirmBox(t('windows.unsaved.title', { app: appName(w.app) }), t('windows.unsaved.body'), t('windows.unsaved.go'));
    if (sure) done = await desk.windows.close(w.id, { force: true }).catch(() => false);
  }
  if (done) refreshWindows();
}

/** A yes/no question in the hub's own dialog. → true when the person chose `go`. */
function confirmBox(title, body, go) {
  const dlg = $('[data-confirm]');
  dlg.querySelector('[data-confirm-title]').textContent = title;
  dlg.querySelector('[data-confirm-body]').textContent = body;
  const goBtn = dlg.querySelector('[data-confirm-go]');
  goBtn.textContent = go;
  return new Promise((resolve) => {
    const done = (v) => { dlg.close(); resolve(v); };
    goBtn.onclick = () => done(true);
    dlg.querySelector('[data-confirm-cancel]').onclick = () => done(false);
    dlg.addEventListener('cancel', () => done(false), { once: true });
    dlg.showModal();
  });
}

async function focusWindow(w) {
  if (desk && desk.windows && typeof desk.windows.focus === 'function') { await desk.windows.focus(w.id); return; }
  channel.post('window.focus', null, w.id);
}

// ------------------------------------------------------------------ assistants (X.5): Studio's local MCP server

/** The shell runs the server (127.0.0.1, token, AGENTS-SPEC §6.2); the hub relays each message to the app windows
 *  (host.js createControlRelay) and keeps the server on only while a window takes assistants. Desktop only. */
let relay = null;
let standardsCard = null;   // Settings › Studio › Firm standards; reads the team's file at start and when it opens (MW.986)
const assistSessions = new Set();     // sessions the relay has seen this run (for "Disconnect all")
let assistShow = false;
let assistQueue = Promise.resolve();
const activityLog = createActivityLog();   // AC.13: one list for every window
const GROUP_WORD = { read: () => t('assist.group.read'), edit: () => t('assist.group.edit'), save: () => t('assist.group.save'), export: () => t('assist.group.export') };

function wireAssistants() {
  if (!desk || !desk.control || typeof desk.control.onRequest !== 'function') return;
  if (headless) writeRules(localStorage, headless, APPS);   // before any app window starts: it reads its rule when it opens
  relay = createControlRelay({ channel, activityLog, packs: PACKS, headless,
    notify: (note, sessions) => { try { Promise.resolve(desk.control.notice(note, sessions)).catch(() => {}); } catch { /* a shell before 0.14 has no change stream */ } },   // 0.14 MW.589: change notices to the open GET /mcp streams
    // headless: the assistant opens the apps itself (studio_apps_open); a normal run has no such tool (the person clicks the tile)
    openApp: headless ? openAppForAssistant : null,
    onDisconnect: (sid) => { assistSessions.delete(sid); desk.control.dropSession(sid).catch(() => {}); },
    // skill packs, prompt starters and the firm's standards (AC.14): read from the kept file on every call, so an edit applies at once
    mount: (d, o) => mountPacks(d, { packs: PACKS, enabled: o.enabled, standards: { get: () => effectiveStandards(), text: standardsText }, more: o.more }) });   // AC.21: o.more = cadcraft://capabilities
  desk.control.onRequest((message, session, reply, progress) => {
    if (session && session.id) assistSessions.add(session.id);
    const s = session || {};
    if (typeof progress === 'function') s.progress = progress;   // AC.24: the call's progress notes go back to Studio's server (a shell before 0.13 has none)
    relay.handle(message, s).then(reply, () => reply(message && message.id !== undefined
      ? { jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Studio could not pass this on.' } } : null));
  });
  // the copy button beside an app's assistant light: the settings go only to a window that takes assistants, and only when it asks
  channel.on('control.settings.ask', async (data, env) => {
    if (!data || typeof data.rid !== 'string' || data.rid.length > 64 || !env) return;
    let st = {};
    if (relay.windows().some((w) => w.window === env.from && w.enabled)) { try { st = await desk.control.server(); } catch { st = {}; } }
    channel.post('control.settings', { rid: data.rid, text: st.running && st.token ? clientSettings(st) : '' }, env.from);
  });
  const later = () => setTimeout(syncAssist, 0);   // after the relay has read the same message
  channel.on('control.status', (data, env) => setTimeout(() => syncAssist(env && env.from), 0));   // FX.461: the window that spoke is told the server's real state
  channel.on('bye', later);
  syncAssist();
}

/** The block an assistant's settings take to reach the running server. */
function clientSettings(st) {
  return JSON.stringify({ mcpServers: { cadcraft: { type: 'http', url: st.url, headers: { Authorization: 'Bearer ' + st.token } } } }, null, 2);
}

/** Start the server while some window takes assistants, stop it when none does; then redraw the card. */
function syncAssist(to) {
  assistQueue = assistQueue.then(async () => {
    const want = headless ? headless.apps.length > 0 : relay.windows().some((w) => w.enabled);   // headless: on from the start, with no window open
    let st = {};
    try { st = await desk.control.server(); } catch { st = {}; }
    try {
      if (want && !st.running) await desk.control.start();
      else if (!want && st.running) { await desk.control.stop(); assistSessions.clear(); }
    } catch { /* the card says what is running */ }
    await renderAssist(to);
  });
  return assistQueue;
}

/** headless: studio_apps_open. An app that was not started (--apps) is refused in words; an open window is brought forward, not doubled;
 *  the call returns when the window takes assistants, so the next tool call finds it. */
async function openAppForAssistant(slug) {
  if (!appBy[slug]) throw new Error('There is no app called ' + slug + '.');
  if (!headless.apps.includes(slug)) throw new Error(appName(slug) + ' is not on in this Studio. It was started with --apps=' + headless.apps.join(',') + '; start it again with --apps including ' + slug + ' (or --apps=all).');
  await launchApp(slug);
  if (!(await untilTaking(relay, slug))) throw new Error(appName(slug) + ' opened but did not answer within 20 seconds.');
  return { id: slug };
}

/** Apps whose own Settings › Assistants switch is saved on (FX.461). The hub and the app windows share one origin, so the saved switch
 *  (assistants.js: localStorage cadcraft.assistants.<app>) can be read here without any window being open. */
function savedOn() {
  const out = [];
  for (const a of suite.apps) {
    try { const v = JSON.parse(localStorage.getItem('cadcraft.assistants.' + a.slug) || 'null'); if (v && v.enabled) out.push(a.slug); } catch { /* none saved */ }
  }
  return out;
}

/** Tell the app windows what the server really does (FX.461): `to` = the window that just spoke, plus everyone when it changed. Their Settings
 *  › Assistants panel reads this instead of guessing from the saved switch. */
let assistTold = '';
function tellServer(st, failed, to) {
  const data = { running: !!(st.running && st.token), failed: !!failed };
  try {
    const key = JSON.stringify(data);
    if (key !== assistTold) { assistTold = key; channel.post('control.server', data); }
    else if (to) channel.post('control.server', data, to);
  } catch { /* closed */ }
}

async function renderAssist(to) {
  const card = $('[data-assist]');
  const body = card.querySelector('[data-assist-body]');
  card.hidden = false;
  let st = {};
  try { st = await desk.control.server(); } catch { st = {}; }
  const on = relay.windows().filter((w) => w.enabled);
  const failed = on.length > 0 && !(st.running && st.token);   // a window asks for it and it is not there: the start did not work
  tellServer(st, failed, to);
  if (!st.running || !st.token) {
    const saved = savedOn().map(appName);
    body.replaceChildren(
      el('p', { 'data-assist-state': failed ? 'failed' : saved.length ? 'waiting' : 'off' },
        failed ? t('assist.off.failed') : saved.length ? t('assist.off.saved', { apps: saved.join(', ') }) : t('assist.off')),
      el('p', { class: 'studio-hint' }, t('assist.how')));
    return;
  }
  const mask = (s) => (assistShow ? s : s.split(st.token).join('•'.repeat(16)));
  const json = clientSettings(st);
  const copy = (text, label) => el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', onclick: async () => {
    try { await navigator.clipboard.writeText(text); say(t('assist.copied', { what: label })); } catch { say(t('assist.copyfailed'), 'error'); }
  } }, icon('clipboard'), ' ', t('assist.copy'));
  const block = (title, text, attr) => el('div', { class: 'studio-assist-block' },
    el('div', { class: 'studio-assist-head' }, el('strong', {}, title), copy(text, title)),
    el('pre', { class: 'studio-assist-pre', [attr]: true }, mask(text)));
  body.replaceChildren(
    el('p', {}, t('assist.on', { n: on.length })),
    el('ul', { class: 'studio-assist-wins' }, ...on.map((w) => el('li', { class: 'layer-' + (appBy[w.app]?.layer || 'blue') },
      el('span', { class: 'studio-swatch', 'aria-hidden': 'true' }), ' ', el('span', {}, w.title || appName(w.app)), ' ',
      el('span', { class: 'studio-muted' }, '· ', w.groups.map((g) => GROUP_WORD[g]?.() || g).join(', '))))),
    el('dl', { class: 'studio-assist-dl' },
      el('dt', {}, t('assist.url')), el('dd', {}, el('code', { 'data-assist-url': true }, st.url)),
      el('dt', {}, t('assist.token')), el('dd', {}, el('code', { 'data-assist-token': true }, assistShow ? st.token : '•'.repeat(16)), ' ',
        el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', 'data-assist-show': true, 'aria-pressed': String(assistShow),
          onclick: () => { assistShow = !assistShow; renderAssist(); } }, assistShow ? t('assist.hide') : t('assist.show')), ' ',
        copy(st.token, t('assist.token')))),
    block(t('assist.others'), json, 'data-assist-json'),
    el('p', { class: 'studio-hint' }, t('assist.local')),
    el('p', { class: 'studio-hint' }, t('assist.newtoken.hint')),
    el('div', { class: 'studio-btnrow' },
      el('button', { type: 'button', class: 'studio-btn studio-btn-line', 'data-assist-new-token': true, onclick: async () => {
        try { await desk.control.newToken(); assistSessions.clear(); say(t('assist.newtoken.done')); } catch { say(t('assist.failed'), 'error'); }
        renderAssist();
      } }, t('assist.newtoken')),
      el('button', { type: 'button', class: 'studio-btn studio-btn-line', 'data-assist-disconnect': true, onclick: async () => {
        await Promise.all([...assistSessions].map((sid) => desk.control.dropSession(sid).catch(() => false)));
        assistSessions.clear();
        say(t('assist.disconnected'));
      } }, t('assist.disconnect'))));
}

// ------------------------------------------------------------------ recent files (H.4) + cloud drawings (C.7)

const recents = recentStore();
let cloudList = null;      // [{…}] when signed in and listed
let filter = ls.get(LS.filter) || 'all';

async function renderRecent() {
  const box = $('[data-recent]');
  const rows = (await recents.all().catch(() => []))
    .filter((e) => APPS.includes(e.app))
    .sort((a, b) => Math.max(b.openedAt || 0, b.savedAt || 0) - Math.max(a.openedAt || 0, a.savedAt || 0));
  const apps = [...new Set(rows.map((r) => r.app))];
  if (filter !== 'all' && !apps.includes(filter)) filter = 'all';
  const chips = $('[data-recent-filter]');
  chips.hidden = apps.length < 2;
  chips.replaceChildren(...['all', ...apps].map((s) => el('button', { type: 'button', class: 'studio-chip' + (s === 'all' ? '' : ' layer-' + appBy[s].layer), 'aria-pressed': String(filter === s),
    onclick: () => { filter = s; ls.set(LS.filter, s); renderRecent(); } }, s === 'all' ? t('recent.all') : appBy[s].name)));
  const shown = rows.filter((r) => filter === 'all' || r.app === filter).slice(0, 40);
  const ul = box.querySelector('[data-recent-list]');
  $('[data-recent-empty]').hidden = !!rows.length;
  ul.replaceChildren(...shown.map((e) => {
    const can = !!((e.path && desk) || (e.handle && typeof e.handle.getFile === 'function'));
    const msg = el('span', { class: 'studio-row-msg', role: 'status' });
    const where = e.path ? e.path.slice(0, Math.max(0, e.path.length - e.name.length)).replace(/[\\/]$/, '') : '';
    const when = Math.max(e.openedAt || 0, e.savedAt || 0);
    return el('li', { class: 'studio-row layer-' + appBy[e.app].layer, 'data-recent-row': e.id },
      el('button', { type: 'button', class: 'studio-row-open', disabled: !can, title: can ? (e.path || e.name) : t('recent.noreopen'),
        onclick: () => reopen(e, msg) },
        el('span', { class: 'studio-swatch', 'aria-hidden': 'true' }),
        el('span', { class: 'studio-row-name' }, e.name),
        el('span', { class: 'studio-row-app' }, appBy[e.app].name),
        el('span', { class: 'studio-row-when' }, t(e.savedAt && e.savedAt >= (e.openedAt || 0) ? 'recent.saved' : 'recent.opened', { when: whenText(when) })),
        where ? el('span', { class: 'studio-row-where' }, where) : null),
      el('button', { type: 'button', class: 'studio-x', 'aria-label': t('recent.remove', { file: e.name }), title: t('recent.remove', { file: e.name }),
        onclick: async () => { await recents.del(e.id); renderRecent(); } }, icon('x')),
      msg);
  }));
  renderCloudList();
}

async function reopen(e, msg) {
  if (e.path && desk) {
    const st = desk.stat ? await desk.stat(e.path).catch(() => null) : {};
    if (st === null) { msg.textContent = t('recent.gone'); await recents.del(e.id); setTimeout(renderRecent, 1500); return; }
    await openApp(e.app, { paths: [e.path] });
    return;
  }
  if (e.handle) {
    try {
      if (typeof e.handle.queryPermission === 'function') {
        let p = await e.handle.queryPermission({ mode: 'read' });
        if (p === 'prompt') p = await e.handle.requestPermission({ mode: 'read' });
        if (p !== 'granted') { msg.textContent = t('recent.denied'); return; }
      }
      const f = await e.handle.getFile();
      await handTo(e.app, f);
      await recents.put({ ...e, openedAt: Date.now() });
      renderRecent();
    } catch (err) {
      msg.textContent = err && err.name === 'NotFoundError' ? t('recent.gone') : t('recent.denied');
    }
  }
}

function renderCloudList() {
  const sec = $('[data-cloud-files]');
  if (!sec) return;
  sec.hidden = !cloudList;
  if (!cloudList) return;
  const ul = sec.querySelector('ul');
  $('[data-cloud-empty]').hidden = !!cloudList.length;
  const shown = cloudList.filter((d) => APPS.includes(d.app) && (filter === 'all' || d.app === filter)).slice(0, 40);
  ul.replaceChildren(...shown.map((d) => {
    const msg = el('span', { class: 'studio-row-msg', role: 'status' });
    return el('li', { class: 'studio-row layer-' + appBy[d.app].layer },
      el('button', { type: 'button', class: 'studio-row-open', disabled: !d.version, onclick: () => openCloud(d, msg) },
        el('span', { class: 'studio-swatch', 'aria-hidden': 'true' }),
        el('span', { class: 'studio-row-name' }, d.name),
        el('span', { class: 'studio-row-app' }, appBy[d.app].name),
        el('span', { class: 'studio-row-when' }, d.version ? t('cloud.saved', { when: whenText(Date.parse(d.version.saved_at)), n: d.version.no }) : t('cloud.empty.drawing')),
        d.project_name ? el('span', { class: 'studio-row-where' }, d.project_name) : null),
      msg);
  }));
}

async function openCloud(d, msg) {
  msg.textContent = t('cloud.opening');
  try {
    const got = await client.open(d.uuid);
    const ext = { cadcraft: '.dwg', markupcraft: '.pdf', takeoffcraft: '.pdf' }[d.app] || '';
    const name = extOf(d.name) ? d.name : d.name + ext;
    const file = new File([got.bytes], name);
    const id = newHandoffId();
    await putHandoff(id, file, 'studio-cloud');
    // The app also learns which cloud drawing (and version) this is, for its History panel (0.7 D7.31).
    const search = '?handoff=' + id + '&cloud=' + encodeURIComponent(d.uuid) + (got.version ? '&cv=' + got.version : '');
    if (!(await openApp(d.app, { search }))) { pending(t('open.pending', { app: appName(d.app), file: name }), () => openApp(d.app, { search })); }
    msg.textContent = '';
  } catch (e) {
    msg.textContent = cloudMessage(e);
  }
}

// ------------------------------------------------------------------ account card (C.7) + save queue (C.8)

let client = null;
let queue = null;
let acct = { state: 'signed_out' };
let acctRead = false;          // the first read after Studio opens is not "just signed in" (SI.4)
let justSignedIn = false;
let lastAcctRead = 0;
let acctGen = 0;               // refreshAccount calls overlap (sign-out, the shell's change event, focus); the newest one decides
// The shell keeps ONE account listener (bridge.js: account.onChange replaces the previous one), so the hub subscribes once
// and hands the event to each of its parts (the account card, the Join card). Parts never call desk.account.onChange.
const accountListeners = new Set();
if (desk && desk.account && typeof desk.account.onChange === 'function') {
  desk.account.onChange((ev) => { for (const fn of accountListeners) { try { fn(ev); } catch (e) { console.warn('account listener', e); } } });
}
const onAccountChange = (fn) => { accountListeners.add(fn); return () => accountListeners.delete(fn); };
let avatars = null, avatarNow = { big: null, small: null }, avatarUrl = null;
const SITE_URL = 'https://getcadcraft.com';
let model = null;
let lastError = null;

function cloudMessage(e) {
  const code = e && e.code ? e.code : 'error';
  if (SIGN_IN_AGAIN.has(code)) return t('cloud.err.signin');
  if (code === 'sync_closed') return t('cloud.err.closed');
  if (code === 'offline') return t('cloud.err.offline');
  if (code === 'throttled') return t('cloud.err.throttled');
  if (code === 'checksum') return t('cloud.err.checksum');
  return t('cloud.err.other', { code });
}

// ------------------------------------------------------------------ the account's add-ons: the modal and the line (0.14 SZ.5)

/** The hub's side of hub/addons-studio.js: one dialog (a sentence, "12 add-ons, 38 MB", a bar by bytes, the add-on being downloaded named one after another like
 *  "Starting up…" names what is loading) and one calm line on the home screen. Words in lang/en.json `addons.*`. */
function addonsUi() {
  const dlg = $('[data-addons]');
  const line = $('[data-addons-line]');
  if (!dlg || !line) return {};
  const q = (s) => dlg.querySelector(s);
  const bar = q('[data-addons-bar]'), fill = bar.querySelector('span');
  let closeTimer = 0;
  const set = (pct) => { fill.style.width = pct + '%'; bar.setAttribute('aria-valuenow', String(Math.round(pct))); };
  const open = () => { clearTimeout(closeTimer); if (!dlg.open) dlg.showModal(); };
  const close = () => { clearTimeout(closeTimer); if (dlg.open) dlg.close(); };
  const buttons = (cancel, retry, done) => { q('[data-addons-cancel]').hidden = !cancel; q('[data-addons-retry]').hidden = !retry; q('[data-addons-close]').hidden = !done; };
  q('[data-addons-cancel]').onclick = () => studioAddons && studioAddons.cancel();
  q('[data-addons-retry]').onclick = () => { if (studioAddons) studioAddons.retry(); };
  q('[data-addons-close]').onclick = close;
  line.querySelector('[data-addons-line-btn]').onclick = () => { if (line.dataset.mode === 'signin') desk.account.open(); else if (studioAddons) studioAddons.retry(); };
  const lineFor = (mode) => {
    line.dataset.mode = mode || '';
    line.hidden = !mode;
    if (!mode) return;
    line.querySelector('[data-addons-line-text]').textContent = t(mode === 'signin' ? 'addons.signin.line' : 'addons.waiting.line');
    line.querySelector('[data-addons-line-btn]').textContent = t(mode === 'signin' ? 'account.signin' : 'addons.waiting.go');
  };
  return {
    signedOut() { close(); lineFor('signin'); },
    signedIn() { if (line.dataset.mode === 'signin') lineFor(''); },
    idle() { lineFor(''); },
    open(d) {
      lineFor('');
      q('[data-addons-lede]').textContent = t('addons.lede');
      q('[data-addons-size]').textContent = t(d.count === 1 ? 'addons.size.one' : 'addons.size.many', { count: d.count, size: d.text });
      q('[data-addons-now]').textContent = t('addons.start');
      q('[data-addons-state]').textContent = '';
      set(0); buttons(true, false, false); open();
    },
    item(d) { q('[data-addons-now]').textContent = t('addons.now', { name: d.name }); set(100 * d.done / d.total); },
    progress(d) { set(100 * d.done / d.total); },
    done() {
      set(100); q('[data-addons-now]').textContent = ''; q('[data-addons-state]').textContent = t('addons.done'); buttons(false, false, true);
      closeTimer = setTimeout(close, 1800);   // closes by itself
    },
    cancelled(d) { q('[data-addons-now]').textContent = ''; q('[data-addons-state]').textContent = t('addons.cancelled'); buttons(false, false, true); closeTimer = setTimeout(close, 2600); lineFor(d.waiting ? 'waiting' : ''); },
    failed(d) {
      q('[data-addons-now]').textContent = ''; q('[data-addons-state]').textContent = t('addons.failed', { count: d.count });
      buttons(false, true, true); lineFor(d.waiting ? 'waiting' : '');
    },
  };
}

const company = createWhiteLabel({ desk, t });
company.paint();
async function refreshAccount() {
  if (!desk || !desk.account) return;
  const gen = ++acctGen;
  let next;
  try { next = await desk.account.status(); } catch { next = { state: 'signed_out' }; }
  if (gen !== acctGen) return;   // a newer read started meanwhile: it has the newer state and renders
  const was = acct.state;
  acct = next;
  if (acctRead && was !== 'signed_in' && acct.state === 'signed_in') { justSignedIn = true; openSettings('studio', 'account'); }   // SI.4: say who, right away (SD.2: the card is in Settings › Studio)
  if (acct.state !== 'signed_in') justSignedIn = false;
  acctRead = true;
  lastAcctRead = Date.now();
  if (standardsCard) standardsCard.account(acct);   // MW.986: the team's standards follow the sign-in (not awaited: the card draws itself)
  company.refresh(acct.state === 'signed_in');   // FX.1150: White Label follows the paid licensed account (answered by the site, never kept here)
  if (acct.state === 'signed_in') {
    try {
      // FX.1342 (s-3021): an account without cloud saving is refused here (403 sync_closed). It is still signed in: the card is made from
      // /api/v1/me and says cloud saving is closed, instead of asking to sign in again.
      let closed = null, status = null;
      try { status = await client.status(); } catch (e) { if (!e || e.code !== 'sync_closed') throw e; closed = e; }
      // /api/v1/me: the picture (SI.7: whether there is one and when it changed; the bytes come once per change) and the
      // team slugs for the website links (SI.6). Without it the card still shows, links fall back to /account.
      let me = null;
      try { me = await client.me(); } catch { /* offline or refused: the kept picture */ }
      model = cardModel(closed ? { user: (me && me.user) || acct.user, workspaces: [] } : status, { workspace: ls.get(LS.ws), me });
      try { avatarNow = me && me.user ? await avatars.refresh(me.user.avatar || null) : avatars.cached(); } catch { avatarNow = avatars.cached(); }
      if (avatarUrl) { URL.revokeObjectURL(avatarUrl); avatarUrl = null; }   // made again from the current bytes
      lastError = closed;
      if (!closed) queue.resume();
      if (model && model.workspace && model.workspace.open) {
        const r = await client.drawings(model.workspace.uuid);
        cloudList = r.drawings;
      } else cloudList = [];
      queue.flush();
    } catch (e) {
      lastError = e;
      if (e instanceof CloudError && SIGN_IN_AGAIN.has(e.code)) { model = null; cloudList = null; }
      // FX.1342: whatever else failed (no network, the site busy), the shell is signed in: never show the signed-out card for that
      else if (!model && acct.user) model = cardModel({ user: acct.user, workspaces: [] });
    }
  } else { model = null; cloudList = null; if (avatars) avatars.forget(); avatarNow = { big: null, small: null }; if (avatarUrl) { URL.revokeObjectURL(avatarUrl); avatarUrl = null; } }
  if (gen !== acctGen) return;
  await renderAccount();
  renderCloudList();
  if (studioAddons) studioAddons.accountChanged(acct);   // 0.14 SZ.5: signed in = check the add-on list (modal only when something is new); signed out = the calm line
}

/** 0.11 SCF.9: the same state on Studio's taskbar button / dock icon (only when it changed; the shell takes the hub's report). */
let lastSign = '';
function reportSync(q) {
  if (!desk || !desk.sync || typeof desk.sync.state !== 'function') return;
  const sign = syncSign(q, { signedIn: acct.state === 'signed_in', online: typeof navigator === 'undefined' || navigator.onLine !== false });
  const key = JSON.stringify(sign);
  if (key === lastSign) return;
  lastSign = key;
  desk.sync.state(sign).catch(() => {});
}

async function renderAccount() {
  const card = $('[data-account]');
  if (!desk || !desk.account) { card.hidden = true; return; }
  const body = card.querySelector('[data-account-body]');
  const q = queue ? await queue.summary() : { waiting: 0, conflict: 0, failed: 0, paused: null };
  reportSync(q);
  const kids = [];
  if (acct.state === 'waiting') {
    kids.push(el('p', {}, t('account.waiting')), acct.code ? el('p', { class: 'studio-code' }, acct.code) : null,
      el('div', { class: 'studio-btnrow' },
        el('button', { type: 'button', class: 'studio-btn', onclick: () => desk.account.open() }, t('account.show')),
        el('button', { type: 'button', class: 'studio-btn studio-btn-line', onclick: async () => { await desk.account.cancel(); refreshAccount(); } }, t('account.cancel'))));
  } else if (acct.state !== 'signed_in' || !model) {
    const why = acct.reason === 'revoked' || (lastError && SIGN_IN_AGAIN.has(lastError.code)) ? t('account.revoked') : null;
    kids.push(why ? el('p', { class: 'studio-warn', role: 'alert' }, why) : null,
      el('p', {}, t('account.pitch')),
      q.waiting ? el('p', {}, t('sync.waiting.signedout', { n: q.waiting })) : null,
      el('div', { class: 'studio-btnrow' }, el('button', { type: 'button', class: 'studio-btn studio-btn-plot', 'data-sign-in': true, onclick: () => desk.account.open() }, t('account.signin'))));
  } else {
    const w = model.workspace;
    if (justSignedIn) {
      // SI.4: right after the browser approved, say whose account this Studio is now on.
      kids.push(el('div', { class: 'studio-signed-notice', role: 'status', 'data-signed-notice': true },
        el('p', {}, t('account.justsigned', { name: model.user.name || model.user.email, email: model.user.email })),
        el('div', { class: 'studio-btnrow' },
          el('button', { type: 'button', class: 'studio-btn studio-btn-sm', 'data-thats-me': true, onclick: () => { justSignedIn = false; renderAccount(); } }, t('account.thatsme')),
          el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', 'data-not-me': true, onclick: () => signOutNow() }, t('account.notyou')))));
    }
    kids.push(el('div', { class: 'studio-who' }, avatarEl(model.user, 'lg'),
      el('div', {}, el('strong', { 'data-who-name': true }, model.user.name || model.user.email), model.user.name ? el('div', { class: 'studio-muted' }, model.user.email) : null)));
    // FX.1342: with no workspace read, no license or storage is claimed
    kids.push(el('dl', { class: 'studio-dl' },
      ...(!w ? [] : [
      el('dt', {}, t('account.workspace')), el('dd', {}, model.workspaces.length > 1
        ? el('select', { class: 'select-cc studio-select', 'aria-label': t('account.workspace'), onchange: (ev) => { ls.set(LS.ws, ev.target.value); refreshAccount(); } },
          ...model.workspaces.map((x) => el('option', { value: x.uuid, selected: w && x.uuid === w.uuid }, x.name)))
        : (w ? w.name : '—')),
      el('dt', {}, t('account.license')), el('dd', {}, w && w.apps.length ? w.apps.map(appName).join(', ') : t('account.community')),
      el('dt', {}, t('account.storage')), el('dd', {}, w && w.quota ? t('account.storage.used', { used: w.used, quota: w.quota }) : t('account.storage.none'),
        w && w.fraction !== null ? el('span', { class: 'studio-meter', role: 'img', 'aria-label': t('account.storage.used', { used: w.used, quota: w.quota }) }, el('span', { style: 'width:' + Math.round(w.fraction * 100) + '%' })) : null),
      ]),
      el('dt', {}, t('account.sync')), el('dd', { 'data-sync-state': true }, syncText(q, w))));
    if (q.conflict || q.failed) kids.push(queueList());
    // SI.6: the account, teams and billing live on the website; Studio links there (system browser) and never shows them.
    const team = w && w.kind === 'team' && w.slug ? w.slug : null;
    // SD.1: a click asks the site for a one-time signed-in address for that page (cloud.js webLink); without one, the plain page as before
    const site = (label, p, attr) => el('a', { href: SITE_URL + p, target: '_blank', rel: 'noopener noreferrer', class: 'studio-btn studio-btn-sm studio-btn-line', [attr]: true,
      onclick: (e) => { if (!client || e.button || e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); openSiteSignedIn(p); } }, label);
    // 0.12: Teams goes where the person's teams are: the team itself when they are in one, the account page's list (/teams is only a redirect to it) when
    // they are in several, and "Create a team" when they are in none. Before, a personal workspace sent Teams to the same page as Manage account.
    const teams = model.teams || [];
    const only = teams.length === 1 && teams[0].slug ? teams[0].slug : null;
    const teamsLink = teams.length === 0 ? site(t('account.teams.create'), '/teams/new', 'data-site-teams')
      : site(t('account.teams'), only ? '/teams/' + encodeURIComponent(only) : '/account', 'data-site-teams');
    kids.push(el('div', { class: 'studio-btnrow studio-sitelinks' },
      site(t('account.manage'), '/account', 'data-site-account'),
      teamsLink,
      site(t('account.billing'), team ? '/teams/' + encodeURIComponent(team) + '/licenses' : '/account/add-app', 'data-site-billing')),
      el('p', { class: 'studio-hint studio-sitehint' }, t('account.links.hint', { email: model.user.email })));
    kids.push(el('div', { class: 'studio-btnrow' },
      el('button', { type: 'button', class: 'studio-btn studio-btn-line', onclick: () => refreshAccount() }, t('account.refresh')),
      el('button', { type: 'button', class: 'studio-btn studio-btn-line', 'data-sign-out': true, onclick: () => signOutNow() }, t('account.signout'))));
  }
  body.replaceChildren(...kids.filter(Boolean));
  card.hidden = false;   // shown with its content, never as an empty card while the queue is read
  renderBarAvatar();
}

/** SD.1: open a website page signed in as Studio's account when the site gives a one-time address, else the page itself. */
let siteOpening = false;
async function openSiteSignedIn(p) {
  if (siteOpening) return;
  siteOpening = true;
  let url = SITE_URL + p;
  try { url = (await client.webLink(p)) || url; } catch { /* offline, not offered by the site, refused: the plain page */ }
  finally { siteOpening = false; }
  // the same road as a clicked link (the shell sends a new window for another site to the system browser)
  const a = el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', hidden: true });
  doc.body.append(a);
  a.click();
  a.remove();
}

async function signOutNow() {
  const r = await desk.account.signOut().catch(() => null);
  if (r && r.message) say(r.message);
  justSignedIn = false;
  refreshAccount();
}

/** The person's picture (checked as an image in avatar.js), else their initials in a circle — like the site's .avatar-cc. */
function avatarEl(user, size = 'sm') {
  const name = (user && (user.name || user.email)) || '';
  if (avatarNow.big) {
    if (!avatarUrl) avatarUrl = URL.createObjectURL(new Blob([avatarNow.big], { type: 'image/webp' }));
    return el('img', { class: 'studio-avatar is-' + size, src: avatarUrl, alt: '', 'data-avatar': 'picture' });
  }
  const parts = name.split(/[\s@.]+/).filter(Boolean);
  const ini = ((parts[0] || '?')[0] + (parts.length > 1 && user && user.name ? parts[parts.length - 1][0] : '')).toUpperCase();
  return el('span', { class: 'studio-avatar is-' + size, 'aria-hidden': 'true', 'data-avatar': 'initials' }, ini);
}
function renderBarAvatar() {
  const slot = $('[data-bar-avatar]');
  if (!slot) return;
  // Who: the account as the shell keeps it (works offline too), the server's copy when there is one.
  const u = model ? model.user : (acct.user && acct.user.email ? { name: String(acct.user.name || ''), email: String(acct.user.email) } : null);
  const on = !!(desk && desk.account && acct.state === 'signed_in' && u);
  slot.hidden = !on;
  slot.replaceChildren(...(on ? [avatarEl(u, 'sm')] : []));
  if (on) { slot.title = t('account.as') + ' ' + (u.name ? u.name + ' (' + u.email + ')' : u.email); slot.setAttribute('aria-label', slot.title); }
  // SD.2: the account card is in Settings › Studio; the bar's picture opens it, and a "Sign in" button stands there while signed out
  const signin = $('[data-bar-signin]');
  if (signin) signin.hidden = on || !(desk && desk.account) || acct.state === 'waiting';
}

function syncText(q, w) {
  if (lastError && lastError.code === 'sync_closed') return t('cloud.err.closed');
  if (w && !w.open) return t('sync.closed.workspace');
  if (!w && lastError && lastError.code !== 'offline') return t('account.unread');
  if (!navigator.onLine || (lastError && lastError.code === 'offline')) return q.waiting ? t('sync.offline.waiting', { n: q.waiting }) : t('sync.offline');
  if (q.conflict) return t('sync.conflicts', { n: q.conflict });
  if (q.failed) return t('sync.failed', { n: q.failed });
  if (q.waiting) return t('sync.waiting', { n: q.waiting });
  return t('sync.ok');
}

function queueList() {
  const ul = el('ul', { class: 'studio-queue' });
  queue.list().then((items) => {
    ul.replaceChildren(...items.filter((i) => i.state !== 'waiting').map((i) => el('li', {},
      el('span', {}, i.state === 'conflict' ? t('sync.item.conflict', { file: i.name }) : t('sync.item.failed', { file: i.name, code: i.error || '' })),
      el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', onclick: async () => {
        // Keep it as a copy: a new drawing in the same project, never over the newer version.
        if (i.state === 'conflict' && i.result && i.result.drawing && i.result.drawing.project) {
          await queue.enqueue({ project: i.result.drawing.project, app: i.app, name: t('sync.copyname', { file: i.name }), bytes: i.bytes });
          await queue.remove(i.id);
          queue.flush();
        } else {
          downloadCopy(i);
        }
        renderAccount();
      } }, i.state === 'conflict' ? t('sync.keepcopy') : t('sync.download')),
      el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', onclick: async () => { downloadCopy(i); await queue.remove(i.id); renderAccount(); } }, t('sync.discard')))));
  });
  return ul;
}

/** Local work is never lost: anything leaving the queue is offered as a file first. */
function downloadCopy(i) {
  if (desk && typeof desk.saveDialog === 'function') {
    desk.saveDialog({ defaultPath: i.name, title: t('sync.download') }).then((p) => p && desk.writeFile(p, i.bytes)).catch(() => {});
    return;
  }
  const a = el('a', { href: URL.createObjectURL(new Blob([i.bytes])), download: i.name, hidden: true });
  doc.body.append(a); a.click(); a.remove();
}

/** App windows save to the cloud through the hub (C.8): {drawing | project, app, name, base, bytes, note}. */
function wireCloudChannel() {
  channel.on('cloud.save', async (d, env) => {
    if (!queue || !d || !(d.bytes instanceof Uint8Array)) { channel.post('cloud.refused', { reason: 'unavailable' }, env.from); return; }
    try {
      const item = await queue.enqueue({ drawing: d.drawing || null, project: d.project || null, app: env.app, name: d.name, base: d.base, bytes: d.bytes, note: d.note });
      channel.post('cloud.queued', { id: item.id, saveId: item.saveId }, env.from);
      queue.flush();
    } catch (e) { channel.post('cloud.refused', { reason: 'invalid' }, env.from); }
  });
}

function startCloud() {
  if (!desk || !desk.account || !desk.cloud) return;
  client = cloudClient(desk.cloud, { site: SITE_URL });
  avatars = avatarStore({ request: desk.cloud.request });
  avatarNow = avatars.cached();
  // SI.6: back from the website (a new seat, a new team): Studio reads the account again when its window comes forward.
  window.addEventListener('focus', () => { if (acct.state === 'signed_in' && Date.now() - lastAcctRead > 20000) refreshAccount(); });
  queue = new SyncQueue({ client, onChange: (sum, ev) => {
    if (ev && ev.type === 'signin') { lastError = new CloudError(ev.code); refreshAccount(); return; }
    if (ev && ev.type === 'saved' && ev.item) channel.post('cloud.saved', { name: ev.item.name, result: ev.result && ev.result.data });
    if (ev && ev.type === 'conflict' && ev.item) channel.post('cloud.conflict', { name: ev.item.name });
    renderAccount();
  } });
  onAccountChange(() => refreshAccount());
  window.addEventListener('online', () => { lastError = null; queue.flush().then(renderAccount); });
  window.addEventListener('offline', () => renderAccount());
  setInterval(() => { if (acct.state === 'signed_in') queue.flush(); }, 60000);
  wireCloudChannel();
  studioAddons = createStudioAddons({ desk, t, ui: addonsUi(), apps: APPS, version: (suite.version || ''), storage: (() => { try { return localStorage; } catch { return null; } })(), headless: !!headless });
  window.ccStudioAddons = { isOn: (id) => studioAddons.isOn(id), run: (o) => studioAddons.run(o) };   // the one call another feature makes: is add-on X on this account's list
  refreshAccount();
}

// ------------------------------------------------------------------ what's new + updates (H.7)

// News from getcadcraft.com (0.5 SI.5): posts and tutorials first, then the release notes packed into this build. On by
// default; Settings › "Get news from getcadcraft.com" turns it off (nothing is asked of the site then).
const feed = newsFeed();
const newsOn = () => ls.get(LS.news) !== '0';
// Formats learned between releases (formats-feed.js): the kept list is applied at start, the site is asked every three days, and only while news is on.
const formats = formatsFeed({ apps: APPS, apply: setLearned });
formats.useCached();
const checkFormats = () => { if (newsOn() && !headless) formats.check(); };
checkFormats();
setInterval(checkFormats, 6 * 3600 * 1000);
let studioVersion = null;
// Dismissing the card (owner, 2026-10-15): × in its heading; it stays away until something is newer than what it showed —
// a post published after the dismissal, a newer release, another build (new release notes) — or an update is ready to
// install. Settings › News › "Show What's new again" brings it back. news.js newsDismissal() keeps the mark.
// A build having an update feed is not "an update is ready" (0.7 D7.54: it brought the dismissed card back at every start,
// even with updates off): a newer release is already what `dismissal.hidden` looks at, so nothing forces the card.
const dismissal = newsDismissal();
const newsBuild = () => String(suite.build || '') + ':' + suite.apps.map((a) => a.slug + '@' + a.release).join(',');
let newsNow = { items: [], latest: null };
function applyNewsCard() {
  const card = $('[data-news-card]');
  if (!card) return;
  if (headless) { card.hidden = true; return; }   // headless: no what's-new card, nothing to dismiss
  const away = dismissal.hidden(newsOn() ? newsNow : { items: [], latest: null }, newsBuild());
  card.hidden = away;
  const back = $('[data-news-show]');
  if (back) back.hidden = !dismissal.get();
}
function wireNewsDismiss() {
  $('[data-news-dismiss]').addEventListener('click', () => {
    dismissal.dismiss(newsOn() ? newsNow : { items: [], latest: null }, newsBuild());
    applyNewsCard();
    say(t('news.dismissed'));
    $('[data-open-settings]').focus();   // the button is gone; Settings is where it comes back
  });
  $('[data-news-show]').addEventListener('click', () => { dismissal.clear(); applyNewsCard(); say(t('settings.news.shown')); });
}
async function renderSiteNews({ force = false } = {}) {
  const box = $('[data-site-news]');
  if (!box) return;
  if (headless) { box.hidden = true; return; }   // headless: nothing is asked of the site
  if (!newsOn()) { box.hidden = true; box.replaceChildren(); newsNow = { items: [], latest: null }; applyNewsCard(); return; }
  if (studioVersion === null) {
    studioVersion = suite.build || '';
    if (desk) { try { studioVersion = String((await desk.info()).version || studioVersion); } catch { /* keep the build */ } }
  }
  const show = (n) => {
    const kids = [];
    if (n.latest && newer(n.latest.version, studioVersion)) {
      kids.push(el('p', { class: 'studio-newer', 'data-newer': n.latest.version }, icon('arrow-up-circle'), ' ', t('news.newer', { v: n.latest.version }), ' ',
        el('a', { href: n.latest.url, target: '_blank', rel: 'noopener noreferrer' }, t('news.newer.link'))));
    }
    if (n.items.length) {
      kids.push(el('ul', { class: 'studio-newslist studio-sitenews', 'data-site-news-list': true }, ...n.items.map((i) => el('li', { class: 'studio-news' + (i.app && appBy[i.app] ? ' layer-' + appBy[i.app].layer : '') },
        el('a', { href: i.url, target: '_blank', rel: 'noopener noreferrer', class: 'studio-news-title' }, i.title), ' ',
        i.kind === 'tutorial' ? el('span', { class: 'studio-news-tag' }, t('news.tutorial')) : null, ' ',
        el('span', { class: 'studio-muted' }, new Date(i.date).toLocaleDateString(locale(), { dateStyle: 'medium' })),
        i.summary ? el('p', {}, i.summary) : null))));
    }
    // Owner 2026-12-06: no answer (nothing from the site, nothing kept) = no "Latest news" part at all: no "getting…" or "no news yet" line.
    if (n.offline && n.at && kids.length) kids.push(el('p', { class: 'studio-hint' }, t('news.offline', { when: whenText(n.at) })));
    if (kids.length) kids.push(el('h3', { class: 'studio-h3' }, t('news.notes')));
    box.replaceChildren(...kids);
    box.hidden = !kids.length;
    newsNow = n;
    applyNewsCard();
  };
  show(feed.cached());
  show(await feed.load({ force }));
}

async function renderNews() {
  renderSiteNews();
  const ul = $('[data-news]');
  ul.replaceChildren(...suite.apps.map((a) => el('li', { class: 'studio-news layer-' + a.layer },
    el('span', { class: 'studio-swatch', 'aria-hidden': 'true' }),
    el('strong', {}, a.name), ' ', el('span', { class: 'studio-muted' }, a.release === 'dev' ? t('tile.dev') : t('tile.version', { v: a.release })),
    el('p', {}, a.notes ? a.notes : t('news.none')))));
  const box = $('[data-updates]');
  if (!desk) { box.replaceChildren(el('p', {}, t('updates.browser'))); return; }
  if (headless) { box.replaceChildren(el('p', {}, t('updates.headless'))); return; }   // headless: no update check, no update prompt
  let info = {};
  try { info = await desk.info(); } catch { info = {}; }
  let st = null;
  try { st = desk.updates ? await desk.updates.status() : null; } catch { st = null; }
  // 0.7: a package (MSIX) has a check too (the Store / App Installer behind it), so the status decides before the store flag.
  if (!st || !st.available) {
    if (st && st.flatpak) { box.replaceChildren(el('p', {}, t('updates.flatpak'))); return; }   // 0.11 FX.138
    if (info.store === true || /^(android|ios|ipados)$/.test(String(info.platform || ''))) { box.replaceChildren(el('p', {}, t('updates.store'))); return; }
    if (info.portable === true) { box.replaceChildren(el('p', {}, t('updates.portable'))); return; }
    box.replaceChildren(el('p', {}, t('updates.none')));
    return;
  }
  const v = updatesView(st);
  const auto = el('input', { type: 'checkbox', id: 'studio-auto-update', checked: !!st.auto, onchange: (e) => desk.updates.setAuto(e.target.checked).then(renderUpdatesSettings).catch(() => {}) });
  box.replaceChildren(...[el('p', {}, t('updates.one')),
    v.from ? el('p', { class: 'studio-hint' }, t('settings.updates.from') + ': ' + t(v.from)) : null,
    el('div', { class: 'studio-btnrow' }, el('button', { type: 'button', class: 'studio-btn', onclick: () => runUpdateCheck() }, t('updates.check'))),
    v.auto.shown ? el('label', { class: 'studio-check', for: 'studio-auto-update' }, auto, ' ', t('updates.auto')) : null].filter(Boolean));
}

/** The person's own check (What's new card, Settings › Updates): the shell asks before anything installs. */
async function runUpdateCheck() {
  say(t('updates.checking'));
  const p = desk.updates.check();
  setTimeout(renderUpdatesSettings, 300);   // shows "checking" (busy) while it runs
  // 0.14 FX.1022: while a feed update downloads, the shell keeps the bytes in cc_updates_status; show them (a bar in Settings, a line at the status), then the
  // "installing, Studio closes and opens again" notice before the restart.
  let polling = true, lastSaid = '';
  const poll = async () => {
    while (polling) {
      await new Promise((ok) => setTimeout(ok, 700));
      if (!polling) break;
      let st = null;
      try { st = await desk.updates.status(); } catch { st = null; }
      const pv = progressView(st && st.progress);
      if (pv) { const line = t(pv.key, pv.vars); if (line !== lastSaid) { lastSaid = line; say(line); } renderUpdatesSettings(); }
    }
  };
  poll();
  let r = null, err = null;
  try { r = await p; } catch (e) { err = e || new Error('failed'); }
  polling = false;
  const o = updateOutcome(r, err);
  say(o.detail ? t('updates.err.detail', { text: t(o.key), detail: o.detail }) : t(o.key), o.kind === 'error' ? 'error' : undefined);   // 0.14 FX.1023: the status and reason
  renderUpdatesSettings();
}

/** Settings › Updates (owner 2026-10-24): version and edition, where updates come from, the last check, the latest version
 *  for this edition with its notes and Install, automatic checks. Everything from cc_updates_status (updates.js updatesView). */
async function renderUpdatesSettings() {
  const box = $('[data-upd]');
  if (!box) return;
  let st = null;
  try { st = desk && desk.updates ? await desk.updates.status() : null; } catch { st = null; }
  const v = updatesView(st);
  if (!v) { box.replaceChildren(el('p', { class: 'studio-hint' }, t(desk ? 'updates.none' : 'updates.browser'))); return; }
  const row = (label, ...val) => [el('dt', {}, label), el('dd', {}, ...val)];
  const start = await startSummary();
  const engine = engineLabel(typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const when = (ms) => el('time', { datetime: new Date(ms).toISOString(), title: new Date(ms).toLocaleString(locale()) }, new Date(ms).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }));
  const facts = el('dl', { class: 'studio-facts' },
    row(t('settings.updates.current'), el('strong', {}, v.version), ' · ', t(v.edition), v.platform ? ' · ' + t(v.platform) : ''),
    v.from ? row(t('settings.updates.from'), t(v.from)) : null,
    v.needs ? row(t('settings.updates.needs'), t(v.needs)) : null,
    engine ? row(t('settings.updates.engine'), engine.name + ' ' + engine.version) : null,
    row(t('settings.updates.about'), t('settings.updates.about.text')),
    start ? row(t('settings.start'), start.words, ' ', el('span', { class: 'studio-muted' }, start.okText)) : null,
    row(t('settings.updates.last'), v.last ? [when(v.last.at), ' · ', t(v.last.key), ...(v.last.detail ? [' ', el('span', { class: 'studio-muted', 'data-upd-detail': true }, '(' + v.last.detail + ')')] : [])] : t('updates.never')),
    row(t('settings.updates.latest'), !v.latest ? t('updates.latest.unknown')
      : v.latest.same ? [el('strong', {}, t('updates.latest.same')), ' ', t('settings.updates.same.detail', { v: v.latest.version }), ...(v.last ? [' · ', when(v.last.at)] : [])]
        : [el('strong', {}, v.latest.version)]));
  const notes = v.latest && !v.latest.same && v.latest.notes ? el('div', { class: 'studio-notes' }, el('p', { class: 'studio-hint' }, t('settings.updates.notes')), el('p', {}, v.latest.notes)) : null;
  const check = el('button', { type: 'button', class: 'studio-btn studio-btn-line studio-btn-sm', 'data-upd-check': true, disabled: v.check.disabled, title: v.check.why ? t(v.check.why) : null, onclick: () => runUpdateCheck() }, t('updates.check'));
  const install = v.install ? el('button', { type: 'button', class: 'studio-btn studio-btn-plot studio-btn-sm', 'data-upd-install': true, onclick: () => runUpdateCheck() }, t(v.install.key)) : null;
  const auto = v.auto.shown ? el('label', { class: 'studio-check' }, el('input', { type: 'checkbox', 'data-upd-auto': true, checked: v.auto.on, onchange: (e) => desk.updates.setAuto(e.target.checked).then(renderUpdatesSettings).catch(() => {}) }), ' ', t('updates.auto')) : null;
  const autoHint = v.auto.shown ? el('p', { class: 'studio-hint' }, t(v.auto.hint)) : null;
  // replaceChildren() would print a null as "null": only the parts this copy has.
  const logBtns = start ? el('div', { class: 'studio-btnrow' },
    el('button', { type: 'button', class: 'studio-btn studio-btn-line studio-btn-sm', 'data-startlog-copy': true, onclick: () => startLogOut('copy') }, t('settings.start.copy')),
    typeof desk.saveDialog === 'function' ? el('button', { type: 'button', class: 'studio-btn studio-btn-line studio-btn-sm', 'data-startlog-save': true, onclick: () => startLogOut('save') }, t('settings.start.save')) : null) : null;
  // 0.14 FX.1022: the download's bar (bytes of the total, or only the bytes when the size is not known) and the restart notice
  const pv = v.progress;
  const bar = pv ? el('div', { class: 'studio-upd-progress', 'data-upd-progress': true, role: 'status' },
    el('p', { class: 'studio-hint' }, t(pv.key, pv.vars)),
    pv.percent === null ? el('progress', { class: 'studio-progress' }) : el('progress', { class: 'studio-progress', max: 100, value: pv.percent })) : null;
  box.replaceChildren(...[facts, logBtns, bar, notes, el('div', { class: 'studio-btnrow' }, check, install),
    v.check.why ? el('p', { class: 'studio-hint', 'data-upd-why': true }, t(v.check.why)) : null,
    auto, autoHint, v.autoNote ? el('p', { class: 'studio-hint' }, t(v.autoNote)) : null].filter(Boolean));
}

// ------------------------------------------------------------------ start-up time (0.10 PERF.18, page side 0.11)

/** This start, as the shell timed it (desktop-shell startlog.rs `summary`): the words for Settings › Updates, or null (the
 *  browser edition, an older shell, or nothing reached yet). `ok` = the start came in under the budget (window under 1 s,
 *  ready under 3 s); null while a stage is still missing. */
async function startSummary() {
  if (!desk || !desk.startLog || typeof desk.startLog.summary !== 'function') return null;
  let s = null;
  try { s = await desk.startLog.summary(); } catch { s = null; }
  if (!s || typeof s.totalMs !== 'number') return null;
  const sec = (ms) => (ms / 1000).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const words = typeof s.windowBuiltMs === 'number' ? t('settings.start.total', { total: sec(s.totalMs), window: sec(s.windowBuiltMs) }) : t('settings.start.total.only', { total: sec(s.totalMs) });
  const ok = s.windowWithinBudget === null || s.usableWithinBudget === null ? null : !!(s.windowWithinBudget && s.usableWithinBudget);
  const okText = ok === null ? t('settings.start.partial') : ok ? t('settings.start.ok') : t('settings.start.slow');
  return { words, ok, okText, summary: s };
}

/** "Copy the start-up log" / "Save the start-up log": the shell's text of this start (no file names, paths or account data). */
async function startLogOut(how) {
  let text = '';
  try { text = await desk.startLog.text(); } catch { text = ''; }
  if (!text) { say(t('settings.start.empty'), 'error'); return; }
  if (how === 'copy') {
    try { await navigator.clipboard.writeText(text); say(t('settings.start.copied')); } catch { say(t('settings.start.failed'), 'error'); }
    return;
  }
  try {
    const p = await desk.saveDialog({ defaultPath: 'startup.log', title: t('settings.start.save'), filters: [{ name: 'Log', extensions: ['log', 'txt'] }] });
    if (p) { await desk.writeFile(p, new TextEncoder().encode(text)); say(t('settings.start.saved')); }
  } catch { say(t('settings.start.failed'), 'error'); }
}

/** The hub is Studio's first page: it tells the shell when its module runs and when it first painted, so the start-up log and the
 *  total above name the whole start (startlog.rs accepts these two stages once, from the main window). */
function markStart() {
  if (!desk || !desk.startLog || typeof desk.startLog.mark !== 'function') return;
  desk.startLog.mark('app module running').catch(() => {});
  const paint = () => desk.startLog.mark('first drawing paint').catch(() => {});
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(paint)); else setTimeout(paint, 0);
}

// ------------------------------------------------------------------ offline (browser edition, H.8/H.10)

/** "Save for offline" for the whole suite: one worker (sw.js at the suite's root), a saved copy per key — the hub and
 *  each app — so the apps' own "Save for offline" buttons and this one share the same copies. */
function wireOffline() {
  const card = $('[data-offline]');
  if (desk || !('serviceWorker' in navigator) || !window.caches) { card.hidden = true; return; }
  card.hidden = false;
  const state = card.querySelector('[data-offline-state]');
  const bar = card.querySelector('[data-offline-progress]');
  const saveBtn = card.querySelector('[data-offline-save]');
  const rmBtn = card.querySelector('[data-offline-remove]');
  const jobs = [suite.offline, ...suite.apps.map((a) => ({ key: 'studio/' + a.slug, page: 'apps/' + a.slug + '/', urls: a.offline, name: a.name }))];
  let reg = null;
  const ask = (msg) => new Promise((resolve) => {
    const ch = new MessageChannel();
    const done = [];
    ch.port1.onmessage = (e) => { const m = e.data || {}; if (m.type === 'progress') { bar.hidden = false; bar.max = m.total; bar.value = m.done; return; } done.push(m); resolve(m); };
    reg.active.postMessage(msg, [ch.port2]);
  });
  const status = async () => {
    const st = await Promise.all(jobs.map((j) => ask({ type: 'status', key: j.key })));
    const n = st.filter((x) => x.saved).length;
    rmBtn.hidden = !n;
    state.textContent = n === jobs.length ? t('offline.ready', { when: whenText(Date.parse(st.map((x) => x.when).filter(Boolean).sort()[0])) })
      : n ? t('offline.some', { n: n - (st[0].saved ? 1 : 0), total: jobs.length - 1 }) : t('offline.body');
  };
  // The button waits for the worker: a click before it is ready used to do nothing at all. A worker saved on an earlier visit
  // is used at once: register() checks sw.js on the network first, which can take long (or fail offline) though it is active.
  saveBtn.disabled = true;
  const mine = new URL('./sw.js', location.href).href;
  const use = (r) => { if (reg || !r || !r.active || r.active.scriptURL !== mine) return; reg = r; saveBtn.disabled = false; return status(); };
  navigator.serviceWorker.getRegistration('./').then(use).catch(() => {});
  navigator.serviceWorker.register('./sw.js', { scope: './' }).then(() => navigator.serviceWorker.ready).then(use)
    .catch(() => { if (reg) return; state.textContent = t('offline.unavailable'); saveBtn.disabled = true; });
  saveBtn.addEventListener('click', async () => {
    if (!reg) return;
    saveBtn.disabled = true;
    try {
      for (const j of jobs) {
        state.textContent = t('offline.saving', { what: j.name || t('studio.name') });
        const r = await ask({ type: 'save', key: j.key, page: j.page, urls: j.urls });
        if (r.type !== 'saved') { state.textContent = t('offline.failed', { what: j.name || t('studio.name') }); saveBtn.disabled = false; bar.hidden = true; return; }
      }
      bar.hidden = true;
      await status();
    } finally { saveBtn.disabled = false; }
  });
  rmBtn.addEventListener('click', async () => {
    for (const j of jobs) await ask({ type: 'remove', key: j.key });
    await status();
  });
}

// ------------------------------------------------------------------ settings + help

function setSpace(v) {
  try { if (v === 'system') localStorage.removeItem('cc-space'); else localStorage.setItem('cc-space', v); } catch { /* private */ }
  doc.cookie = v === 'system' ? 'cc_space=; Max-Age=0; Path=/; SameSite=Lax' : 'cc_space=' + v + '; Max-Age=31536000; Path=/; SameSite=Lax';
  const s = v === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'model' : 'paper') : v;
  doc.documentElement.setAttribute('data-space', s);
  channel.post('theme.changed', { space: v });
}

// Settings › Opening files: every file type the suite opens, searchable, with the app each one opens in. A type that several apps open has a chooser
// ("Ask each time" or an app); a type one app opens shows that app. A choice is saved at once and is the same "always use" the ask dialog saves.
let typesFilter = '', typesAll = false;
function renderSettingsTypes() {
  const box = $('[data-set-types]');
  if (!box) return;
  const a = always();
  const all = typeList(APPS);
  const q = typesFilter.trim().toLowerCase().replace(/^\./, '');
  const rows = all.filter((r) => (typesAll || r.apps.length > 1 || a[r.ext]) && (!q || r.ext.includes(q) || r.apps.some((s) => appName(s).toLowerCase().includes(q))));
  const set = Object.keys(a).length;
  const head = el('div', { class: 'studio-types-tools' },
    el('input', { type: 'search', class: 'field-cc studio-types-q', value: typesFilter, placeholder: t('settings.types.search'), 'aria-label': t('settings.types.search'), 'data-types-q': true,
      oninput: (e) => { typesFilter = e.target.value; renderSettingsTypes(); const i = $('[data-types-q]'); if (i) { i.focus(); i.setSelectionRange(typesFilter.length, typesFilter.length); } } }),
    el('label', { class: 'studio-types-all' }, el('input', { type: 'checkbox', checked: typesAll, onchange: (e) => { typesAll = e.target.checked; renderSettingsTypes(); } }), el('span', {}, t('settings.types.all'))));
  const list = rows.length
    ? el('ul', { class: 'studio-types-list', role: 'list' }, ...rows.map((r) => el('li', { class: 'studio-types-row' },
        el('span', { class: 'studio-types-ext' }, '.' + r.ext),
        r.apps.length > 1
          ? el('select', { class: 'select-cc studio-select', 'data-always': r.ext, 'aria-label': t('settings.types.when', { ext: '.' + r.ext }),
              onchange: (e) => { const m = always(); if (e.target.value) m[r.ext] = e.target.value; else delete m[r.ext]; ls.set(LS.always, JSON.stringify(m)); renderSettingsTypes(); } },
              el('option', { value: '' }, t('settings.types.ask')),
              ...r.apps.map((s) => el('option', { value: s, selected: a[r.ext] === s }, appName(s))))
          : el('span', { class: 'studio-types-one' }, appName(r.apps[0])))))
    : el('p', { class: 'studio-hint' }, t('settings.types.none'));
  box.replaceChildren(head, list, el('p', { class: 'studio-hint', role: 'status' }, t('settings.types.count', { n: rows.length, set })));
  const f = $('[data-set-forget]');
  if (f) f.disabled = !set;
}

// SD.2: set by wireSettings. openSettings(tab, section) opens Settings on that tab and Studio section; settingsSections({ name: bool })
// hides the sections this computer cannot use.
let openSettings = () => {};
let settingsSections = () => {};

function wireSettings() {
  const dlg = $('[data-settings]');
  // The theme may have been changed in an app window since the hub started: mark what is saved now.
  const markTheme = () => { const cur = ls.get('cc-space') || 'system'; dlg.querySelectorAll('input[name="space"]').forEach((r) => { r.checked = r.value === cur; }); };
  markTheme();
  dlg.querySelectorAll('input[name="space"]').forEach((r) => r.addEventListener('change', () => setSpace(r.value)));
  const lang = dlg.querySelector('[data-set-lang]');
  const langs = suite.langs || [{ code: 'en', name: 'English' }];
  const pick = chosenLang();
  lang.replaceChildren(el('option', { value: '', selected: !pick }, t('settings.lang.auto')),
    ...langs.map((l) => el('option', { value: l.code, selected: l.code === pick }, l.name)));
  lang.disabled = langs.length < 2;
  lang.addEventListener('change', () => { setLangChoice(lang.value); location.reload(); });
  renderSettingsTypes();
  const news = dlg.querySelector('[data-set-news]');
  news.checked = newsOn();
  news.addEventListener('change', () => { ls.set(LS.news, news.checked ? null : '0'); if (!news.checked) { feed.forget(); formats.forget(); } else checkFormats(); renderSiteNews({ force: news.checked }); });
  dlg.querySelector('[data-set-forget]').addEventListener('click', () => { ls.set(LS.always, null); renderSettingsTypes(); say(t('settings.types.forgot')); });
  wireLinkLifetime(dlg);
  wireInputFamily(dlg);
  wireLayoutReset(dlg);
  wireUiSize(dlg);
  renderUpdatesSettings();
  // 0.12: two tabs, Global and Studio (the same as every app's Settings); it opens on the one last used in this window.
  const tabs = [...dlg.querySelectorAll('[data-set-tab]')];
  const pickTab = (name, focus) => {
    tabs.forEach((b) => { const on = b.dataset.setTab === name; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    dlg.querySelectorAll('[data-set-pane]').forEach((pn) => { pn.hidden = pn.dataset.setPane !== name; });
    try { sessionStorage.setItem('cc-hub-settings-tab', name); } catch { /* none */ }
  };
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => pickTab(b.dataset.setTab));
    b.addEventListener('keydown', (e) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); pickTab(tabs[(i + d + tabs.length) % tabs.length].dataset.setTab, true); } });
  });
  const lastTab = () => { try { return sessionStorage.getItem('cc-hub-settings-tab') === 'studio' ? 'studio' : 'global'; } catch { return 'global'; } };
  pickTab(lastTab());
  // SD.2: the Studio tab's sections (General, Your account, AI in Studio, Machines, Firm standards), picked from the list on its left.
  const secBtns = [...dlg.querySelectorAll('[data-set-sec]')];
  const secPanes = [...dlg.querySelectorAll('[data-set-secpane]')];
  const usable = (name) => { const b = secBtns.find((x) => x.dataset.setSec === name); return !!b && !b.hidden; };
  const pickSec = (name, focus) => {
    const want = usable(name) ? name : 'general';
    secBtns.forEach((b) => { const on = b.dataset.setSec === want; if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); if (on && focus) b.focus(); });
    secPanes.forEach((pn) => { pn.hidden = pn.dataset.setSecpane !== want; });
    try { sessionStorage.setItem('cc-hub-settings-sec', want); } catch { /* none */ }
    if (want === 'standards') queueMicrotask(() => { if (dlg.open && standardsCard) standardsCard.opened(); });
    return want;
  };
  secBtns.forEach((b, i) => {
    b.addEventListener('click', () => pickSec(b.dataset.setSec));
    b.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      const shown = secBtns.filter((x) => !x.hidden);
      const at = shown.indexOf(b);
      pickSec(shown[(at + d + shown.length) % shown.length].dataset.setSec, true);
    });
  });
  const lastSec = () => { try { return sessionStorage.getItem('cc-hub-settings-sec') || 'general'; } catch { return 'general'; } };
  // A section whose feature this computer lacks is not offered (the browser edition has no account; machines need the shell's machines door)
  settingsSections = (show) => { for (const [name, on] of Object.entries(show)) { const b = secBtns.find((x) => x.dataset.setSec === name); if (b) b.hidden = !on; } pickSec(lastSec()); };
  // The Global tab's list, grouped as in every app's Settings.
  const gBtns = [...dlg.querySelectorAll('[data-set-gsec]')];
  const pickGlobal = (name, focus) => {
    const want = gBtns.some((b) => b.dataset.setGsec === name) ? name : 'theme';
    gBtns.forEach((b) => { const on = b.dataset.setGsec === want; if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); if (on && focus) b.focus(); });
    dlg.querySelectorAll('[data-set-gpane]').forEach((pn) => { pn.hidden = pn.dataset.setGpane !== want; });
    try { sessionStorage.setItem('cc-hub-settings-gsec', want); } catch { /* none */ }
  };
  gBtns.forEach((b, i) => {
    b.addEventListener('click', () => pickGlobal(b.dataset.setGsec));
    b.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
      if (d) { e.preventDefault(); pickGlobal(gBtns[(i + d + gBtns.length) % gBtns.length].dataset.setGsec, true); }
    });
  });
  pickGlobal((() => { try { return sessionStorage.getItem('cc-hub-settings-gsec'); } catch { return null; } })());
  wireSettingsFoot(dlg, markTheme);
  openSettings = (tab = null, sec = null) => {
    markTheme();
    renderUpdatesSettings();
    pickTab(tab || lastTab());
    if (sec) pickSec(sec); else pickSec(lastSec());
    if (!dlg.open) dlg.showModal();
  };
  pickSec(lastSec());
  $('[data-open-settings]').addEventListener('click', () => openSettings());
  doc.querySelectorAll('[data-open-account]').forEach((b) => b.addEventListener('click', () => openSettings('studio', 'account')));
  dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
  doc.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); if (dlg.open) dlg.close(); else openSettings(); } });
  // Another window changed the theme (the apps share cc-space on this origin).
  window.addEventListener('storage', (e) => { if (e.key === 'cc-space') { const v = e.newValue || 'system'; doc.documentElement.setAttribute('data-space', v === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'model' : 'paper') : v); markTheme(); } });
}

// The row under Settings, as in every app (Reset on the left, Done on the right), and the version beside the tabs.
function wireSettingsFoot(dlg, markTheme) {
  dlg.querySelector('[data-set-done]').addEventListener('click', () => dlg.close());
  dlg.querySelector('[data-set-reset]').addEventListener('click', async () => {
    if (!(await confirmBox(t('settings.reset'), t('settings.reset.confirm'), t('settings.reset')))) return;
    setSpace('system');
    markTheme();
    const size = dlg.querySelector('[data-set-ui]');
    size.value = '1';
    size.dispatchEvent(new Event('change'));
    ls.set(INPUT_FAMILY_KEY, null);
    dlg.querySelector('[data-set-input]').value = '';
    const news = dlg.querySelector('[data-set-news]');
    if (!news.checked) { news.checked = true; news.dispatchEvent(new Event('change')); }
    ls.set(LS.always, null);
    renderSettingsTypes();
    say(t('settings.reset.done'));
  });
  const out = dlg.querySelector('[data-set-version]');
  const show = (version, where) => { out.textContent = t('studio.name') + ' ' + version + ' – ' + where; };
  const built = suite.build === 'dev' ? t('tile.dev') : String(suite.build || '');
  show(built, t('settings.version.browser'));
  if (desk) Promise.resolve(desk.info()).then((i) => show(String((i && i.version) || built), i && (i.platform === 'android' || i.platform === 'ios') ? t('settings.version.mobile') : t('settings.version.desktop'))).catch(() => {});
}

// How long a new invite link works (DEC-7, owner 2026-10-25: a default here, changed per link in the app's Link options;
// default 1 hour). localStorage LINK_LIFETIME_KEY, read by every app window on this origin (live/view.js).
function wireLinkLifetime(dlg) {
  const sel = dlg.querySelector('[data-set-link-life]');
  if (!sel) return;
  const fill = () => sel.replaceChildren(...LIFETIMES.map((x) => el('option', { value: x.key, selected: x.key === linkLifetime(localStorage) }, t(x.word))));
  fill();
  sel.addEventListener('change', () => { setLinkLifetime(localStorage, sel.value); say(t('settings.live.saved')); });
  window.addEventListener('storage', (e) => { if (e.key === LINK_LIFETIME_KEY) fill(); });
}

// Menus, keys and mouse in every app (0.5 IP.4; the apps' side is the shell's assets/js/app-input.js): one style family for
// every app, kept in localStorage 'cc-input-family' {family, at} — the hub and every app window share this origin, and an app
// follows a choice made after its own last pick, taking its own member of the family. '' = each app keeps its own style.
const INPUT_FAMILY_KEY = 'cc-input-family';
const INPUT_FAMILIES = ['own', 'menus', 'ribbon', 'classic'];
const INPUT_NAMES = { '': () => t('settings.input.each'), own: () => t('settings.input.own'), menus: () => t('settings.input.menus'), ribbon: () => t('settings.input.ribbon'), classic: () => t('settings.input.classic') };
function readInputFamily() {
  try { const v = JSON.parse(localStorage.getItem(INPUT_FAMILY_KEY) || 'null'); return v && INPUT_FAMILIES.includes(v.family) && Number.isFinite(v.at) ? v.family : ''; } catch { return ''; }
}
function wireInputFamily(dlg) {
  const sel = dlg.querySelector('[data-set-input]');
  if (!sel) return;
  const fill = () => sel.replaceChildren(...['', ...INPUT_FAMILIES].map((f) => el('option', { value: f, selected: f === readInputFamily() }, INPUT_NAMES[f]())));
  fill();
  sel.addEventListener('change', () => {
    if (sel.value) ls.set(INPUT_FAMILY_KEY, JSON.stringify({ family: sel.value, at: Date.now() }));
    else ls.set(INPUT_FAMILY_KEY, null);
    say(t(sel.value ? 'settings.input.on' : 'settings.input.off', { style: INPUT_NAMES[sel.value]() }));
  });
  window.addEventListener('storage', (e) => { if (e.key === INPUT_FAMILY_KEY) fill(); });   // an app chose "Use this style in every app"
}

// Reset the layout in every app (0.6 DF.8; the apps' side is the shell's assets/js/app-settings.js "Reset the layout"):
// localStorage 'cc-layout-reset' {at}. App windows open now follow at once (the storage event); an app opened later resets
// once when it starts. Builds before 0.6 don't read it.
const LAYOUT_RESET_KEY = 'cc-layout-reset';
function wireLayoutReset(dlg) {
  const b = dlg.querySelector('[data-set-layout-reset]');
  if (!b) return;
  b.addEventListener('click', async () => {
    if (!(await confirmBox(t('settings.layout.reset'), t('settings.layout.confirm'), t('settings.layout.go')))) return;
    ls.set(LAYOUT_RESET_KEY, JSON.stringify({ at: Date.now() }));
    say(t('settings.layout.done'));
  });
}

// Interface size of the hub itself (0.6 DF.28): 80–140 %, localStorage 'cadcraft.studio.ui' (index.html applies it before the first
// paint). Each app has its own (Settings › General › Interface size in the app).
const UI_KEY = 'cadcraft.studio.ui';
const UI_SIZES = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4];
function applyUiSize(v) {
  const root = doc.documentElement;
  root.style.setProperty('--studio-ui', String(v));
  root.classList.toggle('studio-ui-sized', v !== 1);
}
function wireUiSize(dlg) {
  const sel = dlg.querySelector('[data-set-ui]');
  if (!sel) return;
  const cur = Number(ls.get(UI_KEY)) || 1;
  sel.replaceChildren(...UI_SIZES.map((v) => el('option', { value: String(v), selected: v === cur }, t(v === 1 ? 'settings.ui.normal' : 'settings.ui.pct', { pct: Math.round(v * 100) }))));
  sel.addEventListener('change', () => {
    const v = Number(sel.value);
    if (!UI_SIZES.includes(v)) return;
    ls.set(UI_KEY, v === 1 ? null : String(v));
    applyUiSize(v);
  });
}

function wireHelp() {
  const dlg = $('[data-help]');
  $('[data-open-help]').addEventListener('click', () => dlg.showModal());
  dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
  doc.addEventListener('keydown', (e) => { if (e.key === 'F1') { e.preventDefault(); dlg.open ? dlg.close() : dlg.showModal(); } });
  const topics = ['start', 'open', 'recent', 'windows', 'live', 'account', 'assistants', 'headless', 'offline', 'updates'];
  dlg.querySelector('[data-help-body]').replaceChildren(...topics.filter((k) => (k !== 'account' && k !== 'headless') || desk).map((k) => el('section', { class: 'studio-help-topic' },
    el('h3', {}, t('help.' + k + '.title')), ...t('help.' + k + '.body').split('\n\n').map((para) => el('p', {}, para)))));   // a topic may have several paragraphs (a blank line between)
}

// Words that are in the page as data-t attributes (static markup in index.html).
function fillStatic() {
  doc.querySelectorAll('[data-t]').forEach((n) => { const k = n.getAttribute('data-t'); if (k) n.textContent = t(k); });
  doc.querySelectorAll('[data-t-title]').forEach((n) => { n.title = t(n.getAttribute('data-t-title')); });
  doc.querySelectorAll('[data-t-label]').forEach((n) => { n.setAttribute('aria-label', t(n.getAttribute('data-t-label'))); });
  doc.title = t('studio.name');
}

// ------------------------------------------------------------------ start

fillStatic();
if (desk) { const tag = doc.querySelector('[data-t="edition.browser"]'); if (tag) tag.textContent = t('edition.desktop'); }
if (desk && typeof desk.info === 'function') {
  desk.info().then((i) => {
    if (!i || !i.mobile) return;
    tablet = true;
    doc.documentElement.classList.add('is-tablet');
    const tag = doc.querySelector('[data-t="edition.browser"]');
    // "Phone" on a phone (0.7 IPH.1; it said "Tablet" there): the screen's short side under 600 px, the shell's own phone rule.
    const word = () => { if (tag) tag.textContent = t(Math.min(window.innerWidth, window.innerHeight) < 600 ? 'edition.phone' : 'edition.tablet'); };
    word();
    addEventListener('resize', word);
    const wt = doc.getElementById('studio-win-h');
    if (wt) wt.textContent = t('windows.title.tablet');
    renderWindows();
  }).catch(() => {});
}
renderTiles();
wireNewsDismiss();
applyNewsCard();
renderNews();
wireDrop();
wireSettings();
wireHelp();
wireOffline();
wireAssistants();
// 0.10 UI: collapsible cards remember open/closed (per card, this computer only)
for (const d of document.querySelectorAll('details[data-collapse]')) {
  const k = 'cadcraft.studio.collapse.' + d.dataset.collapse;
  try { if (localStorage.getItem(k) === '0') d.open = false; } catch { /* storage blocked: stays open */ }
  d.addEventListener('toggle', () => { try { localStorage.setItem(k, d.open ? '1' : '0'); } catch { /* ignore */ } });
}
{ const ac = mountActivity({ box: $('[data-activity]'), log: activityLog, t, el }); ac.render(); }   // AC.13: what the assistants did
if (desk && desk.ask) { const box = $('[data-askkey]'); box.hidden = false; mountAskKey({ box: $('[data-askkey-body]'), desk, t, el, say }).render(); serveAsk({ channel, desk }); }   // AC.11: the key in the credential store, the Ask box on it
standardsCard = mountStandards({ box: $('[data-standards]'), t, el, say, request: desk && desk.account && desk.cloud ? desk.cloud.request : null });   // AC.14: the firm's house rules, for every AI
standardsCard.render();
if (headless && desk && desk.account) desk.account.status().then((a) => standardsCard.account(a)).catch(() => {});   // no display still reads the team file (MW.986)
if (desk && desk.connect) { const ca = mountConnectAi({ box: $('[data-connectai]'), desk, relay, t, el, say, saved: () => savedOn().map(appName) }); ca.render(); channel.on('control.status', () => setTimeout(() => assistQueue.then(ca.render), 0));
  channel.on('bye', () => setTimeout(() => assistQueue.then(ca.render), 0));   // FX.1342: the last app window closed: say so
  // AC.3: the hosted connector, through the shell's proxy (the device token never reaches this page)
  const hbox = $('[data-hosted]');
  if (desk.cloud && hbox) { hbox.hidden = false; const hc = mountHosted({ box: hbox, desk, relay, t, el, say }); hc.render(); }
}
// EG.40: machines (printers, CNC, laser) on the local network — settings; the apps' "Send to a machine…" is window.cadcraftStudio.machines.send
if (desk && desk.machines && $('[data-machines]')) { $('[data-machines]').hidden = false; $('[data-machines-body]').replaceChildren(machinesSettings({ doc, T: (k) => t(k), desk, canSetKey: true, say })); }
doc.querySelectorAll('[data-open-file]').forEach((b) => b.addEventListener('click', () => pickAndOpen()));
$('[data-drop]').addEventListener('click', (e) => { if (!e.target.closest('button')) pickAndOpen(); });
doc.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); pickAndOpen(); } });
renderRecent();
window.addEventListener('focus', () => renderRecent());
doc.addEventListener('visibilitychange', () => { if (!doc.hidden) { renderRecent(); refreshWindows(); } });
setInterval(() => renderSiteNews(), 3600000);   // the feed itself asks the site at most once a day
refreshWindows();
if (desk && desk.windows && typeof desk.windows.onChange === 'function') desk.windows.onChange((ev) => { if (ev && ev.type === 'closed' && ev.id) windowGone(String(ev.id)); refreshWindows(); });
wireLaunch();
if (!headless) startCloud();   // headless: no account, no sign-in prompt
const join = wireJoin({ doc, win: window, desk, onAccountChange, t, say, openApp, askApp, appBy, apps: APPS });
if (!desk || !desk.account) $('[data-account]').hidden = true;
// SD.2: the account, AI, machines and firm standards live in Settings › Studio. A section this computer cannot use is not listed
// (no account in the browser edition, machines only with the shell's door). The 0.10 page addresses #/ai, #/machines, #/standards
// and #/account open Settings on that section, then the address goes back to the hub's own.
{
  settingsSections({ account: !!(desk && desk.account), machines: !!(desk && desk.machines), ai: true, standards: true });
  const SECS = ['account', 'ai', 'machines', 'standards'];
  const show = () => {
    const name = (location.hash.match(/^#\/(\w+)$/) || [])[1] || '';
    if (!SECS.includes(name)) return;
    openSettings('studio', name);
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* file: or a sandbox: the address stays */ }
  };
  window.addEventListener('hashchange', show);
  show();
  // SD.2: an app window's Settings > Studio tab asks for a section here (app-settings.js posts 'settings.open' {section}); the app brings this window forward
  // FX.835 (m-1898): the window that asked is told the section is open ('settings.shown' {section}, to that window), so its Settings can say the exact steps
  // when nothing answers instead of guessing. Any window of this origin that joined the channel may ask (a pop-up or an add-on window carries its own app word, or none).
  channel.on('settings.open', (d, e) => {
    if (!e || !d || !SECS.includes(d.section)) return;
    openSettings('studio', d.section);
    try { channel.post('settings.shown', { section: d.section }, e.from); } catch { /* the asking window closed */ }
  });
}
doc.documentElement.classList.add('studio-ready');
markStart();
if (headless) for (const slug of headless.open) launchApp(slug).catch(() => {});   // --open: these apps' windows at the start

// For tests and add-ons: what the hub decided, never the person's files.
window.cadcraftStudioHub = Object.freeze({ suite, headless, route: (name) => route(name, { apps: APPS, always: always() }), channel, openApp, refreshWindows, undoAcross, journal, renderRecent, refreshAccount, queue: () => queue, join: (text) => join && join.go(text) });
