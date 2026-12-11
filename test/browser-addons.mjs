#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * browser-addons.mjs — Studio downloads the account's add-ons (0.14 SZ.5, Lane D), in a headless browser, without a Studio build.
 *
 * What is real: the packed suite (a scratch suite packed with `pack/suite.mjs` WITHOUT bundled add-ons: --suite <dir>), the hub and the app pages as packed, the site's real
 * API and package files for a fixture account (@projectz.xyz, a device token minted by tools/addons-test/studio-fixture.php: it lives in THIS process, like the shell's Rust side keeps it; the
 * page never sees it). What is stood in for: the shell (window.cadcraftDesktop: info, account.status/onChange/open, cloud.request) and the network being cut.
 *
 *   node test/browser-addons.mjs --suite <packed suite dir> [--fx <fx.php>] [--shots <dir>] [--lat <ms per request>]
 *
 * Steps: 1 signed out (no modal, the sign-in line, no add-on call at all) · 2 sign in (the modal: size + count, the cycling item line, a bar by bytes, closes itself, "Your add-ons
 * are up to date"; the 0.13 copy's choices merged once) · 3 an app window starts the add-on from the store (no addons/electrical/ folder in the pack) · 4 restart with the network
 * cut (no modal, the add-on still works) · 5 a newer version on the site (the modal again, as an update) · 6 signed out again (the line comes back, the saved add-on stays).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { serve, ok, section, done } from './lib.mjs';

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const SUITE = path.resolve(arg('--suite', ''));
const FX = arg('--fx', '/var/www/CADCRAFT/getcadcraft.com/tools/addons-test/studio-fixture.php');
const SHOTS = arg('--shots', path.join(os.tmpdir(), 'cc-addons-shots'));
const LAT = Number(arg('--lat', '350'));
fs.mkdirSync(SHOTS, { recursive: true });
const fx = (op) => { const o = execFileSync('sudo', ['-u', 'www-data', 'php', FX, op], { encoding: 'utf8' }).trim().split('\n').pop(); try { return JSON.parse(o); } catch { return o; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { chromium } = await import('playwright-core');
const cacheDir = path.join(os.homedir(), '.cache/ms-playwright');
const cbuild = fs.readdirSync(cacheDir).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => parseInt(b.split('-')[1]) - parseInt(a.split('-')[1]))[0];
const exe = ['chrome-linux64/chrome', 'chrome-linux/chrome'].map((s) => path.join(cacheDir, cbuild, s)).find((p) => fs.existsSync(p));

// ------------------------------------------------------------------ the shell's side (this process): the token, the network
const S = { signedIn: false, offline: false, token: '', calls: [], pkgCalls: 0 };
const ALLOWED = (p) => /^\/api\/v1\/(account\/addons(\/merge)?|me|sync\/[a-z/_-]*)(\?|$)/.test(p) || /^\/addons\/package\/[a-z][a-z0-9.-]{1,63}\/[0-9][0-9A-Za-z.+-]{4,60}$/.test(p);
function site(method, p, body, ctype) {
  return new Promise((resolve, reject) => {
    const rq = https.request({ host: '127.0.0.1', port: 443, servername: 'getcadcraft.com', rejectUnauthorized: false, method, path: p,
      headers: { Host: 'getcadcraft.com', Authorization: 'Bearer ' + S.token, 'User-Agent': 'lane-d-stand-in-shell', ...(body ? { 'Content-Type': ctype || 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, ctype: res.headers['content-type'] || '', body: Buffer.concat(chunks) }));
    });
    rq.on('error', reject); if (body) rq.write(body); rq.end();
  });
}
async function shell(op, a) {
  if (op === 'info') return { version: '0.14.0', platform: 'linux', suite: true, store: false, windowId: a && a.hub ? 'main' : 'w1' };
  if (op === 'acct') return S.signedIn ? { state: 'signed_in', user: { name: 'Addon Studio', email: 'addstudio-member+cadcraft@projectz.xyz' } } : { state: 'signed_out' };
  if (op === 'cloud') {
    if (!ALLOWED(a.path)) throw new Error('not_allowed: only the sync API');
    if (!S.signedIn) throw new Error('signed_out: sign in to getcadcraft.com first');
    if (S.offline) throw new Error('network: offline');
    S.calls.push(a.method + ' ' + a.path.split('?')[0]);
    if (a.path.startsWith('/addons/package/')) { S.pkgCalls++; await sleep(LAT); }
    const r = await site(a.method, a.path, a.method === 'POST' ? Buffer.from(a.b64 || '', 'base64').toString() : null, a.ctype);
    return { status: r.status, ctype: r.ctype, b64: r.body.toString('base64') };
  }
  return null;
}

// ------------------------------------------------------------------ the page's side: the bridge as the app windows see it
function standIn(cfg) {
  const call = (op, a) => window.__hl(op, a);
  const u8 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  window.ccEdition = 'desktop';
  const isHub = cfg.hubPath === location.pathname;
  let acctCb = null;
  window.__hlAcct = () => { if (acctCb) acctCb({}); };
  const desk = {
    version: 1,
    info: async () => call('info', { hub: isHub }),
    openDialog: async () => null, saveDialog: async () => null, openFolderDialog: async () => null,
    readFile: async () => new Uint8Array(0), writeFile: async () => {}, stat: async () => null, listDir: async () => [], launchFiles: async () => [],
    account: Object.freeze({
      status: () => call('acct'), signIn: async () => ({}), cancel: async () => ({}), signOut: async () => ({}), open: async () => { window.__hlOpened = (window.__hlOpened || 0) + 1; },
      onChange: (cb) => { acctCb = typeof cb === 'function' ? cb : null; },
    }),
    cloud: Object.freeze({
      request: async (o = {}) => {
        const method = String(o.method || 'GET').toUpperCase();
        const body = typeof o.body === 'string' ? btoa(unescape(encodeURIComponent(o.body))) : '';
        const r = await call('cloud', { method, path: String(o.path || ''), b64: body, ctype: o.contentType });
        const out = u8(r.b64);
        return { status: r.status, headers: { 'content-type': r.ctype }, body: out, json: () => JSON.parse(new TextDecoder().decode(out)) };
      },
    }),
  };
  if (isHub) desk.windows = { open: async () => ({}), list: async () => [], focus: async () => true, focusHub: async () => true, close: async () => true, onChange: () => {} };
  Object.defineProperty(window, 'cadcraftDesktop', { value: Object.freeze(desk), enumerable: true });
  void b64;
}

// ------------------------------------------------------------------ run
const srv = await serve(SUITE, '/deep/tools/studio/');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-addons-profile-'));
const problems = [];
let ctx = null;
async function launch() {
  ctx = await chromium.launchPersistentContext(profile, { executablePath: exe, args: ['--no-sandbox'], viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
  await ctx.exposeBinding('__hl', async (src, op, a) => shell(op, a));
  await ctx.addInitScript(standIn, { hubPath: new URL(srv.url).pathname });
}
async function hub() {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push('hub pageerror: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push('hub console: ' + m.text()); });
  // record every text the modal shows (the cycling line, the size line, the state line) and whether it opened
  await p.addInitScript(() => {
    window.__seen = { now: [], state: [], size: [], opened: 0, pct: [] };
    const watch = () => {
      const d = document.querySelector('[data-addons]'); if (!d) return setTimeout(watch, 20);
      const rec = () => {
        const n = d.querySelector('[data-addons-now]').textContent, st = d.querySelector('[data-addons-state]').textContent, sz = d.querySelector('[data-addons-size]').textContent;
        const w = d.querySelector('[data-addons-bar]').getAttribute('aria-valuenow');
        const push = (a, v) => { if (v && a[a.length - 1] !== v) a.push(v); };
        push(window.__seen.now, n); push(window.__seen.state, st); push(window.__seen.size, sz); if (d.open) push(window.__seen.pct, w);
      };
      new MutationObserver(rec).observe(d, { subtree: true, childList: true, characterData: true, attributes: true });
      new MutationObserver(() => { if (d.open) window.__seen.opened++; }).observe(d, { attributes: true, attributeFilter: ['open'] });
    };
    document.addEventListener('DOMContentLoaded', watch);
  });
  await p.goto(srv.url + 'index.html', { waitUntil: 'domcontentloaded' });
  return p;
}
const modalOpen = (p) => p.evaluate(() => !!document.querySelector('[data-addons]')?.open);
const waitFor = async (fn, ms = 20000, step = 50) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return false; await sleep(step); } };

try {
  const setup = fx('setup'); S.token = setup.token;
  ok(setup.pin === true, 'fixture: hvac on the account, pinned to 0.9.0 (the version an older Studio had)');
  await launch();

  section('1  Signed out: no add-ons, no modal, a calm line');
  // a 0.13 copy's own choices sit in this webview's storage (the page origin): apparel (default off) switched on in CadCraft; electrical starts on by default
  let h = await hub();
  await h.evaluate(() => { localStorage.setItem('cc-addons:cadcraft', JSON.stringify({ off: {}, on: { apparel: true } })); });
  await h.reload({ waitUntil: 'domcontentloaded' });
  await sleep(1500);
  const line = h.locator('[data-addons-line]');
  ok(await line.isVisible(), 'the line "Sign in to get your add-ons." shows');
  ok(/Sign in to get your add-ons/.test(await line.innerText()), 'it says so: ' + (await line.innerText()).replace(/\s+/g, ' '));
  ok(!(await modalOpen(h)) && (await h.evaluate(() => window.__seen.opened)) === 0, 'no modal');
  ok(S.calls.length === 0, 'no call to the account list or a package while signed out (' + S.calls.length + ')');
  await h.screenshot({ path: path.join(SHOTS, '01-signed-out.png') });
  await line.locator('button').click();
  ok((await h.evaluate(() => window.__hlOpened || 0)) === 1, 'the line\'s Sign in button opens Studio\'s own sign-in (desk.account.open), no popup, no token asked');

  section('2  Sign in: the modal');
  S.signedIn = true;
  await h.evaluate(() => window.__hlAcct());
  const opened = await waitFor(() => modalOpen(h), 15000, 25);
  ok(opened, 'the modal opens by itself right after the sign-in');
  const first = await h.evaluate(() => ({ title: document.querySelector('[data-addons] h2').textContent, lede: document.querySelector('[data-addons-lede]').textContent, size: document.querySelector('[data-addons-size]').textContent }));
  ok(/downloading the latest add-ons and updates for your account/.test(first.lede), 'one sentence: ' + first.lede);
  ok(/^\d+ add-ons?, [\d.]+ (MB|KB)$/.test(first.size), 'the payload says how many and how big: "' + first.size + '"');
  await waitFor(async () => (await h.evaluate(() => window.__seen.now.filter((x) => /^Downloading /.test(x)).length)) >= 1, 15000, 25);
  await h.screenshot({ path: path.join(SHOTS, '02-modal-downloading.png') });
  const fin = await waitFor(() => h.evaluate(() => window.__seen.state.includes('Your add-ons are up to date')), 40000, 50);
  ok(fin, 'it ends with "Your add-ons are up to date"');
  await sleep(350);
  await h.screenshot({ path: path.join(SHOTS, '03-modal-done.png') });
  const seen = await h.evaluate(() => window.__seen);
  const names = seen.now.filter((x) => /^Downloading /.test(x));
  ok(names.length >= 2, 'one line cycles through the add-ons by name: ' + names.join(' | '));
  ok(seen.pct.every((v, i, a) => i === 0 || Number(v) >= Number(a[i - 1])) && Number(seen.pct[seen.pct.length - 1]) === 100, 'the bar moves by bytes and reaches 100: ' + seen.pct.join(','));
  ok(await waitFor(async () => !(await modalOpen(h)), 6000, 100), 'it closes by itself');
  ok(!(await line.isVisible()), 'the sign-in line is gone');
  const src = fx('sources');
  ok(src.apparel === 'migration' && src.electrical === 'migration' && /^you/.test(src.hvac), 'the 0.13 copy\'s choices were merged once, source migration (apparel: switched on there; electrical: starts on); hvac was already there: ' + JSON.stringify(src));
  const merges = S.calls.filter((c) => c === 'POST /api/v1/account/addons/merge').length;
  ok(merges === 1, 'the merge asked once (' + merges + ')');
  const store1 = await h.evaluate(async () => { const m = await import('./hub/addons-kit/addons.js'); return (await m.packageStore().list()).map((p) => p.id + '@' + p.manifest.version).sort(); });
  ok(store1.includes('hvac@0.9.0') && store1.some((x) => x.startsWith('apparel@')), 'the store holds hvac@0.9.0 and apparel: ' + store1.join(', '));
  // 0.14 Lane F: not hard-wired to a 3-app suite. print3d's signed package is BimCraft's copy (the other apps' copies are another version): it is downloaded exactly when BimCraft is in this
  // suite and no longer carries it; electrical is still CadCraft's own until a new version is signed (Lane G changed it).
  const bundledMap = JSON.parse(fs.readFileSync(path.join(SUITE, 'hub/addons-kit/bundled.json'), 'utf8'));
  const inSuite = fs.existsSync(path.join(SUITE, 'apps/bimcraft'));
  const wantP3 = inSuite && !(bundledMap.bimcraft || []).includes('print3d');
  ok(!store1.some((x) => /^electrical@/.test(x)) === (bundledMap.cadcraft || []).includes('electrical') && store1.some((x) => /^print3d@/.test(x)) === wantP3,
    'electrical is downloaded only if CadCraft no longer carries it, print3d only if BimCraft is in this suite and does not carry it (wantP3=' + wantP3 + '): ' + store1.join(', '));
  ok(await h.evaluate(() => window.ccStudioAddons.isOn('hvac') && !window.ccStudioAddons.isOn('offline-help')), 'ccStudioAddons.isOn(id) says which add-ons are on the list');

  section('3  An app window starts the add-on from the store (the pack carries no add-on folder)');
  const ai = fs.existsSync(path.join(SUITE, 'apps/cadcraft/assets/apps/cadcraft/dev/addons/hvac'));
  ok(!ai, 'the packed CadCraft has no addons/hvac/ folder');
  let a = await ctx.newPage();
  a.on('pageerror', (e) => problems.push('app pageerror: ' + e.message));
  a.on('console', (m) => { if (m.type() === 'error') problems.push('app console: ' + m.text().slice(0, 160)); });
  a.on('response', (r) => { if (r.status() >= 400) problems.push('app ' + r.status() + ' ' + r.url().slice(-90)); });
  await a.goto(srv.url + 'apps/cadcraft/index.html?space=paper', { waitUntil: 'domcontentloaded' });
  const started = await waitFor(() => a.evaluate(() => !!window.ccAddons && window.ccAddons.list().some((x) => x.id === 'hvac' && (x.state === 'active' || x.state === 'ready'))), 90000, 300);
  const rows = await a.evaluate(() => (window.ccAddons ? window.ccAddons.list() : []).filter((x) => /^(electrical|hvac|apparel)$/.test(x.id)).map((x) => x.id + ' ' + x.version + ' ' + x.state + ' ' + x.source));
  ok(started, 'hvac is active in CadCraft, loaded from the store (electrical from the app itself): ' + rows.join(' ; '));
  ok(!srv.seen.some((u) => /\/addons\/(hvac|apparel)\//.test(u)), 'the page never asked the pack for the folder of an add-on it got from the store');
  ok(!(await a.evaluate(() => Object.keys(localStorage).some((k) => /token/i.test(k) && /addon|account/.test(k) && !!localStorage.getItem(k)))), 'no token in the page\'s localStorage');
  ok(await a.evaluate(() => window.ccAddonsAccount && window.ccAddonsAccount.viaDesk && window.ccAddonsAccount.storeOnly && window.ccAddonsAccount.signedIn()), 'the window uses Studio\'s own sign-in (viaDesk) and only reads the store');
  await a.screenshot({ path: path.join(SHOTS, '04-app-with-addon.png') });
  await a.close();
  const pk = S.pkgCalls;

  section('4  Restart with the network cut');
  await h.close(); await ctx.close();
  S.offline = true; S.calls.length = 0;
  await launch();
  h = await hub();
  await sleep(2500);
  ok(!(await modalOpen(h)) && (await h.evaluate(() => window.__seen.opened)) === 0, 'offline: no modal');
  ok(!(await h.locator('[data-addons-line]').isVisible()), 'offline and signed in: no line either');
  a = await ctx.newPage();
  await a.goto(srv.url + 'apps/cadcraft/index.html?space=paper', { waitUntil: 'domcontentloaded' });
  ok(await waitFor(() => a.evaluate(() => !!window.ccAddons && window.ccAddons.list().some((x) => x.id === 'hvac' && (x.state === 'active' || x.state === 'ready'))), 90000, 300), 'the saved add-on still works with no network');
  ok(S.pkgCalls === pk, 'nothing was downloaded');
  await a.close();

  section('5  A newer version on the site: the modal again, as an update');
  await h.close();
  S.offline = false; fx('unpin'); S.calls.length = 0;
  h = await hub();
  ok(await waitFor(() => modalOpen(h), 15000, 25), 'back online, the next start shows the modal');
  const sz = await h.evaluate(() => document.querySelector('[data-addons-size]').textContent);
  ok(/^1 add-on, /.test(sz), 'the payload names just what is new or changed: "' + sz + '"');
  await h.screenshot({ path: path.join(SHOTS, '05-modal-update.png') });
  ok(await waitFor(() => h.evaluate(() => window.__seen.state.includes('Your add-ons are up to date')), 30000, 50), 'and ends the same way');
  const store2 = await h.evaluate(async () => { const m = await import('./hub/addons-kit/addons.js'); return (await m.packageStore().list()).map((p) => p.id + '@' + p.manifest.version).sort(); });
  ok(store2.some((x) => /^hvac@0\.9\.2/.test(x)) && !store2.includes('hvac@0.9.0'), 'the store now holds the newer hvac, the old one replaced: ' + store2.join(', '));

  section('6  A second check straight after: quiet');
  S.calls.length = 0;
  await h.evaluate(() => window.ccStudioAddons.run({ reason: 'timer' }));
  await sleep(500);
  ok(!S.calls.some((c) => c.includes('/addons/package/')), 'nothing to download, no modal');

  section('7  Signed out again');
  S.signedIn = false;
  await h.evaluate(() => window.__hlAcct());
  ok(await waitFor(() => h.locator('[data-addons-line]').isVisible(), 5000, 50), 'the line comes back');
  ok((await h.evaluate(async () => { const m = await import('./hub/addons-kit/addons.js'); return (await m.packageStore().list()).length; })) >= 2, 'what was saved stays');
} catch (e) {
  ok(false, 'the run stopped: ' + (e && e.stack || e));
} finally {
  try { await ctx.close(); } catch { /* closed */ }
  await srv.close();
  fx('teardown');
  fs.rmSync(profile, { recursive: true, force: true });
}
ok(problems.length === 0, 'no console or page errors' + (problems.length ? ': ' + problems.slice(0, 4).join(' | ') : ''));
done();
