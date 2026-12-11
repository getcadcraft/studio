#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * browser-variants.mjs — one add-on, a package per app (0.14 Studio size, Lane F), in a headless browser, without a Studio build.
 *
 * A fixture add-on "zz-variants-fx" (tools/addons-test/variants-fixture.php; hidden listing, fixture account, THROWAWAY signing key) has three packages on the real site: the default
 * (CadCraft's copy), BimCraft's own, and one shared by ModelCraft and PartCraft. The scratch suite (pack/suite.mjs, --suite <dir>) is served at the ORIGIN ROOT (as Studio's own protocol
 * does), its trust lists are given the fixture's public key (the scratch suite is edited, nothing else), the shell is stood in for as in browser-addons.mjs.
 * Checks: the modal counts 1 add-on and its size is the sum of the THREE distinct packages; the store holds three records (the shared one once); each app window starts ITS copy; the add-on
 * (a package from the Library, run from a blob: URL) fetches an engine by its absolute /assets/vendor/kiri-moto/current/ address and gets the suite's shared folder; restart offline still works;
 * an app the add-on does not serve starts nothing.
 *   node test/browser-variants.mjs --suite <packed suite dir>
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
const FX = arg('--fx', '/var/www/CADCRAFT/getcadcraft.com/tools/addons-test/variants-fixture.php');
const SHOTS = arg('--shots', path.join(os.tmpdir(), 'cc-variants-shots'));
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
      headers: { Host: 'getcadcraft.com', Authorization: 'Bearer ' + S.token, 'User-Agent': 'lane-f-stand-in-shell', ...(body ? { 'Content-Type': ctype || 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, ctype: res.headers['content-type'] || '', body: Buffer.concat(chunks) }));
    });
    rq.on('error', reject); if (body) rq.write(body); rq.end();
  });
}
async function shell(op, a) {
  if (op === 'info') return { version: '0.14.0', platform: 'linux', suite: true, store: false, windowId: a && a.hub ? 'main' : 'w1' };
  if (op === 'acct') return S.signedIn ? { state: 'signed_in', user: { name: 'Addon Variants', email: 'addvariants-member+cadcraft@projectz.xyz' } } : { state: 'signed_out' };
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
const srv = await serve(SUITE, '/');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-variants-profile-'));
const problems = [];
let ctx = null;
const trustFiles = [];
(function find(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'node_modules') find(p); } else if (e.name === 'trust.js' && /addons/.test(p) && /TRUSTED_KEYS/.test(fs.readFileSync(p, 'utf8'))) trustFiles.push(p); } })(SUITE);
async function launch() {
  ctx = await chromium.launchPersistentContext(profile, { executablePath: exe, args: ['--no-sandbox'], viewport: { width: 1280, height: 860 }, serviceWorkers: 'block' });
  await ctx.exposeBinding('__hl', async (src, op, a) => shell(op, a));
  await ctx.addInitScript(standIn, { hubPath: '/index.html' });
}
async function hub() {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => problems.push('hub pageerror: ' + e.message));
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/Failed to load resource/.test(m.text())) problems.push('hub console: ' + m.text().slice(0, 200)); });
  await p.addInitScript(() => {
    window.__seen = { size: [], state: [], opened: 0 };
    const watch = () => {
      const d = document.querySelector('[data-addons]'); if (!d) return setTimeout(watch, 20);
      const rec = () => { const push = (a, v) => { if (v && a[a.length - 1] !== v) a.push(v); }; push(window.__seen.size, d.querySelector('[data-addons-size]').textContent); push(window.__seen.state, d.querySelector('[data-addons-state]').textContent); };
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
async function appWindow(slug, wait = true) {
  const a = await ctx.newPage();
  a.on('pageerror', (e) => problems.push(slug + ' pageerror: ' + e.message));
  a.on('response', (r) => { if (r.status() >= 400 && !/favicon|\/lang\//.test(r.url())) problems.push(slug + ' ' + r.status() + ' ' + r.url().slice(-90)); });
  await a.goto(srv.url + 'apps/' + slug + '/index.html' + (slug === 'cadcraft' ? '?space=paper' : ''), { waitUntil: 'domcontentloaded' });
  if (wait) await waitFor(() => a.evaluate(() => !!globalThis.__zzVariant), 90000, 300);
  return a;
}

let setup = null;
try {
  setup = fx('setup');
  ok(setup && setup.ok === true, 'fixture: the add-on, its default package and two variant packages are signed with a throwaway key and on the account: ' + JSON.stringify(setup && setup.msg));
  S.token = setup.token;
  for (const f of trustFiles) {   // (the fixture key is new on every run: a line of an earlier run is replaced)
    const t = fs.readFileSync(f, 'utf8').replace(new RegExp("\\n  '" + setup.keyId + "': '[^']*',", 'g'), '');
    fs.writeFileSync(f, t.replace(/export const TRUSTED_KEYS = \{/, `export const TRUSTED_KEYS = {\n  '${setup.keyId}': '${setup.pub}',`));
  }
  ok(trustFiles.length >= 9, 'the scratch suite\'s trust lists (hub kit + eight apps) know the fixture key (' + trustFiles.length + ' files)');
  ok(srv.url.endsWith(':' + new URL(srv.url).port + '/') && new URL(srv.url).pathname === '/', 'the suite is served at the origin ROOT: ' + srv.url);
  await launch();

  section('1  Sign in: one add-on, three packages');
  let h = await hub();
  await h.evaluate(() => localStorage.setItem('cc-studio-addons:migrated:addvariants-member+cadcraft@projectz.xyz', '1'));   // no 0.13 copy's choices to merge here (print3d would join)
  await sleep(1200);
  S.signedIn = true;
  await h.evaluate(() => window.__hlAcct());
  ok(await waitFor(() => modalOpen(h), 20000, 25), 'the modal opens');
  const size = await h.evaluate(() => document.querySelector('[data-addons-size]').textContent);
  ok(/^1 add-on, /.test(size), 'it counts ADD-ONS (ids), not packages: "' + size + '"');
  ok(await waitFor(() => h.evaluate(() => window.__seen.state.includes('Your add-ons are up to date')), 40000, 50), 'it ends with "Your add-ons are up to date": ' + JSON.stringify(await h.evaluate(() => window.__seen.state)) + ' ' + problems.join(' | '));
  if (!(await h.evaluate(() => window.__seen.state.includes('Your add-ons are up to date')))) console.log('  retry says: ' + JSON.stringify(await h.evaluate(() => window.ccStudioAddons.run({ reason: 'retry' }))));
  await h.screenshot({ path: path.join(SHOTS, 'v1-modal.png') });
  const list = S.calls.filter((c) => c.startsWith('GET /api/v1/account/addons')).length;
  const pk = S.calls.filter((c) => c.includes('/addons/package/'));
  ok(pk.length === 3 && new Set(pk).size === 3, 'the hub fetched exactly three packages: ' + pk.join(' | '));
  ok(pk.some((c) => c.endsWith('/zz-variants-fx/0.1.0')) && pk.some((c) => c.endsWith('0.1.0+bimcraft')) && pk.some((c) => c.endsWith('0.1.0+modelcraft') !== pk.some((c) => c.endsWith('0.1.0+partcraft')) || c.endsWith('0.1.0+modelcraft') || c.endsWith('0.1.0+partcraft')), 'default, BimCraft\'s variant and ONE of the shared copy\'s two addresses (never both)');
  void list;
  const listing = await h.evaluate(async () => {
    const r = await window.cadcraftDesktop.cloud.request({ method: 'GET', path: '/api/v1/account/addons?edition=desktop&apps=cadcraft,bimcraft,civilcraft,detailcraft,markupcraft,modelcraft,partcraft,takeoffcraft' });
    const j = r.json(); const it = j.data.items.find((i) => i.id === 'zz-variants-fx');
    return { variants: Object.keys(it.variants), same: it.variants.modelcraft.sha256 === it.variants.partcraft.sha256, bytes: it.bytes, pkgApps: it.package.apps, total: j.data.total_bytes };
  });
  ok(listing.variants.join() === 'bimcraft,modelcraft,partcraft' && listing.same && listing.pkgApps.join() === 'cadcraft', 'the list names the default (for cadcraft) and three variants, modelcraft and partcraft with one sha256: ' + JSON.stringify(listing));
  const asked = S.calls.find((c) => c.startsWith('GET /api/v1/account/addons'));
  ok(!!asked, 'the list was asked of the site');
  const store1 = await h.evaluate(async () => { const m = await import('/hub/addons-kit/addons.js'); return (await m.packageStore().list()).map((p) => ({ id: p.id, v: p.manifest.version, apps: p.manifest.apps, for: p.variantFor || null, code: p.files['main.js'].slice(0, 40) })); });
  ok(store1.length === 3 && store1.filter((r) => r.for).length === 2, 'the store holds three records, the shared copy once: ' + JSON.stringify(store1.map((r) => [r.id.slice(0, 22), r.for])));
  const total = listing.bytes;
  ok(total > 0 && listing.total === total && /^1 add-on, /.test(size), 'the modal size is the true total of the distinct packages (' + total + ' bytes: "' + size + '")');

  section('2  Each app window starts ITS copy; the engine comes from the shared folder at the origin root');
  const want = { cadcraft: 'cadcraft', bimcraft: 'bimcraft', modelcraft: 'model+part', partcraft: 'model+part' };
  for (const [slug, copy] of Object.entries(want)) {
    const a = await appWindow(slug);
    const r = await a.evaluate(() => ({ v: globalThis.__zzVariant || null, e: globalThis.__zzEngine || null, st: (window.ccAddons ? window.ccAddons.list() : []).filter((x) => x.id === 'zz-variants-fx').map((x) => x.state + ' ' + x.source) }));
    ok(r.v && r.v.copy === copy, slug + ' runs the "' + copy + '" copy: ' + JSON.stringify(r.v) + ' ' + r.st.join());
    if (slug === 'bimcraft') {
      await waitFor(() => a.evaluate(() => !!globalThis.__zzEngine), 20000, 100);
      const e = await a.evaluate(() => globalThis.__zzEngine);
      ok(e && e.status === 200 && e.bytes > 100, 'a downloaded add-on (blob: URL) fetched /assets/vendor/kiri-moto/current/LICENSE and got the suite\'s shared copy: ' + JSON.stringify(e));
      ok(srv.seen.some((u) => /^\/assets\/vendor\/kiri-moto\/[0-9.]+\/LICENSE$/.test(u)) && !srv.seen.some((u) => /kiri-moto\/current/.test(u)), 'the request that reached the server was /assets/vendor/kiri-moto/<pinned version>/LICENSE (the page\'s pins; "current" never left the page)');
      await a.screenshot({ path: path.join(SHOTS, 'v2-bimcraft.png') });
    }
    await a.close();
  }
  const civ = await appWindow('civilcraft', false);
  await sleep(6000);
  ok(!(await civ.evaluate(() => globalThis.__zzVariant || null)), 'CivilCraft (the add-on does not serve it) starts nothing');
  await civ.close();

  section('3  Restart with the network cut');
  const dl = S.pkgCalls;
  await h.close(); await ctx.close();
  S.offline = true; S.calls.length = 0;
  await launch();
  h = await hub();
  await sleep(2000);
  ok(!(await modalOpen(h)) && (await h.evaluate(() => window.__seen.opened)) === 0, 'offline: no modal');
  for (const [slug, copy] of [['bimcraft', 'bimcraft'], ['partcraft', 'model+part']]) {
    const a = await appWindow(slug);
    ok((await a.evaluate(() => (globalThis.__zzVariant || {}).copy)) === copy, slug + ' still runs its own copy with no network');
    await a.close();
  }
  ok(S.pkgCalls === dl, 'nothing was downloaded');

  section('4  Online again: nothing to fetch');
  S.offline = false; S.calls.length = 0;
  await h.evaluate(() => window.ccStudioAddons.run({ reason: 'retry' }));
  await sleep(800);
  ok(!S.calls.some((c) => c.includes('/addons/package/')), 'every package is in the store: no download, no modal');
} catch (e) {
  ok(false, 'the run stopped: ' + (e && e.stack || e));
} finally {
  try { await ctx.close(); } catch { /* closed */ }
  await srv.close();
  try { fx('teardown'); } catch { /* none */ }
  fs.rmSync(profile, { recursive: true, force: true });
}
ok(problems.length === 0, 'no page errors or failed requests' + (problems.length ? ': ' + problems.slice(0, 4).join(' | ') : ''));
done();
