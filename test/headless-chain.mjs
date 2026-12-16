#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * headless-chain.mjs — Studio with no display, the whole chain except the Rust shell (docs/AGENTS-SPEC.md § 9f).
 *
 *   official MCP SDK client -> tools/mcp/live-server.mjs (the reference the shell's Rust server is checked against)
 *   -> the real hub page (this checkout's studio/hub, window.__ccShellFlags.headless set by the test, as the shell does)
 *   -> real app pages (the lab build, headless Chromium, one window each) -> the apps' own tools.
 *
 * What is stood in for: the shell (window.cadcraftDesktop: control server start/stop, windows, files confined to the roots
 * like files.rs Grants) and Studio's window script (hub/window.js is loaded into each lab page, as the packer does).
 * What is NOT stood in for: the hub, the relay (createControlRelay in host.js), the app windows, Settings > Assistants' rule
 * (written by the hub, read by the app), the tools.
 *
 * NO click, key or pointer event anywhere: the test counts trusted input events on every page and requires zero, and
 * counts shell dialogs (open/save/folder) and requires zero.
 *
 *   node test/headless-chain.mjs [--app part|detail|cad|markup|readonly|gone|all] [--shots <dir>] [--verbose] [--json <file>] [--suite <packed suite>]
 *
 * Run as root (own test admin via the site's tools/mcp/test/admin.php up|down; the lab needs a staff sign-in). Needs the
 * official MCP SDK client (`(cd <site>/tools/mcp/test && npm install)`), playwright-core and a packed suite (index.html filled
 * as pack/suite.mjs does; the hub's own files come from this checkout). One scenario = one Studio = one browser context;
 * every scenario is timed and its browser memory sampled.
 */
import { execFileSync, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { hubOverlay, chromium, STUDIO } from './lib.mjs';

const SITE = process.env.CADCRAFT_SITE || '/var/www/CADCRAFT/getcadcraft.com';
const BASE = 'https://getcadcraft.com';
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const WHICH = arg('--app', 'all');
const SHOTS = arg('--shots', null);
const VERBOSE = args.includes('--verbose');
const JSON_OUT = arg('--json', null);
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const suiteRoot = path.join(STUDIO, 'out/studio-suite');
const SUITE_DIR = path.resolve(arg('--suite', path.join(suiteRoot, fs.readdirSync(suiteRoot).filter((d) => fs.existsSync(path.join(suiteRoot, d, 'index.html'))).sort().pop())));

const SDK = path.join(SITE, 'tools/mcp/test/node_modules/@modelcontextprotocol/sdk/dist/esm');
const { Client } = await import(pathToFileURL(path.join(SDK, 'client/index.js')).href);
const { StreamableHTTPClientTransport } = await import(pathToFileURL(path.join(SDK, 'client/streamableHttp.js')).href);
const { createLiveServer } = await import(pathToFileURL(path.join(SITE, 'tools/mcp/live-server.mjs')).href);

let pass = 0, fail = 0;
const failures = [];
const proven = {};       // app -> tools that answered as expected
const refused = {};      // app -> refusals that were the expected ones
const findings = [];     // things that failed inside an app (not this code): the lead reads them
const ok = (c, m, extra = '') => { if (c) { pass++; if (VERBOSE) console.log('  ok   ' + m); } else { fail++; failures.push(m); console.log('  FAIL ' + m + (extra !== '' ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 500) : '')); } return !!c; };
const section = (s) => console.log('\n' + s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const prove = (app, tool) => { (proven[app] = proven[app] || []).push(tool); };
const refuse = (app, what) => { (refused[app] = refused[app] || []).push(what); };

const admin = JSON.parse(execFileSync('sudo', ['-u', 'www-data', 'php', path.join(SITE, 'tools/mcp/test/admin.php'), 'up'], { encoding: 'utf8' }));
const browser = await chromium(['--host-resolver-rules=MAP getcadcraft.com 127.0.0.1']);

/** Resident memory of everything this test started: the browser and its processes (MB). */
function rssMb() {
  try {
    const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const kids = new Map();
    for (const [pid, ppid, rss] of rows) { if (!kids.has(ppid)) kids.set(ppid, []); kids.get(ppid).push([pid, rss]); }
    let total = 0;
    const stack = [process.pid];
    while (stack.length) { for (const [pid, rss] of kids.get(stack.pop()) || []) { total += rss; stack.push(pid); } }
    return Math.round(total / 1024);
  } catch { return 0; }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const overlay = hubOverlay(SUITE_DIR);
const FROM_SITE = { 'hub/host.js': 'public_html/assets/scripts/host.js', 'hub/ai-standards.js': 'public_html/assets/scripts/ai-standards.js', 'hub/packs.mjs': 'tools/mcp/packs.mjs' };
const studioFile = (rel) => {
  if (FROM_SITE[rel]) return { type: TYPES['.js'], body: fs.readFileSync(path.join(SITE, FROM_SITE[rel])) };   // the lab's host.js, as the packer copies it
  // 0.14 SZ.5: the packer puts the add-on kit beside the hub; a suite packed before that has none
  if (rel === 'hub/addons-studio.js') return { type: TYPES['.js'], body: fs.readFileSync(path.join(STUDIO, rel)) };
  if (rel === 'hub/addons-kit/addons.js') return { type: TYPES['.js'], body: fs.readFileSync(path.join(SITE, 'public_html/assets/scripts/addons.js')) };
  if (rel === 'hub/addons-kit/trust.js') return { type: TYPES['.js'], body: fs.readFileSync(path.join(SITE, 'public_html/assets/apps/cadcraft/dev/addons/trust.js')) };
  const o = overlay(rel);
  if (o) return o;
  const f = path.resolve(SUITE_DIR, rel);
  if (!f.startsWith(SUITE_DIR + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return null;
  return { type: TYPES[path.extname(f)] || 'application/octet-stream', body: fs.readFileSync(f) };
};

// ------------------------------------------------------------------ the page side of the stand-in (runs in every page)
function pageStandIn(cfg) {
  const call = (op, a) => window.__hl(op, a);
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  const u8 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  Object.defineProperty(window, '__ccShellFlags', { value: Object.freeze({ headless: Object.freeze(cfg.headless) }), enumerable: true });
  // proof of "no click": any input event a person (or a driver) would cause arrives trusted
  window.__hlInput = 0;
  for (const t of ['click', 'pointerdown', 'mousedown', 'keydown', 'touchstart']) addEventListener(t, (e) => { if (e.isTrusted) window.__hlInput++; }, true);
  const isHub = location.pathname.startsWith('/__studio/');
  const desk = {
    version: 1,
    info: async () => call('info', { hub: isHub }),
    // the dialogs a person would answer: counted, and cancelled
    openDialog: async () => { await call('dialog', 'open'); return null; },
    saveDialog: async () => { await call('dialog', 'save'); return null; },
    openFolderDialog: async () => { await call('dialog', 'folder'); return null; },
    readFile: async (p) => u8(await call('read', { path: p })),
    writeFile: async (p, bytes) => { await call('write', { path: p, b64: b64(bytes) }); },
    stat: async (p) => call('stat', { path: p }),
    listDir: async (p) => call('list', { path: p }),
    launchFiles: async () => call('launch', {}),
  };
  if (isHub) {
    let onReq = null, onChange = null;
    window.__hlOnRequest = (m, s, reply) => { if (onReq) onReq(m, s, reply); else reply(null); };
    window.__hlChanged = () => { if (onChange) onChange(); };
    desk.control = {
      onRequest: (cb) => { onReq = cb; },
      server: async () => call('ctl', { op: 'server' }),
      start: async () => call('ctl', { op: 'start' }),
      stop: async () => call('ctl', { op: 'stop' }),
      newToken: async () => call('ctl', { op: 'newToken' }),
      dropSession: async (sid) => call('ctl', { op: 'dropSession', sid }),
      notice: async (note, sessions) => call('ctl', { op: 'notice', note, sessions }),   // 0.14 MW.589: the shell's GET /mcp streams (control.rs, cargo test --lib control::)
    };
    desk.windows = {
      open: async (o) => call('win.open', { app: o.app, paths: o.paths || [], search: o.search || '' }),
      list: async () => call('win.list', {}),
      focus: async () => true,
      focusHub: async () => true,
      onChange: (cb) => { onChange = cb; },
    };
  }
  Object.defineProperty(window, 'cadcraftDesktop', { value: Object.freeze(desk), enumerable: true });
}

// ------------------------------------------------------------------ one Studio: a context, the hub, the shell's server and windows
async function startStudio(name, headless, { files = {} } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hl-root-')));
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hl-outside-')));
  for (const [rel, src] of Object.entries(files)) fs.copyFileSync(src, path.join(root, rel));
  const flags = { allow: headless.allow, apps: headless.apps, roots: headless.noRoot ? [] : [root], open: headless.open || [] };
  const S = { name, root, outside, flags, dialogs: [], native: [], requests: [], problems: [], t0: Date.now(), peak: 0, srv: null, pages: new Map(), seq: 0, hub: null, client: null, notices: [] };
  // the lab's staff sign-in: once per run (the site allows 10 sign-in tries in 10 minutes), the cookies reused by every Studio
  if (!STATE) {
    const first = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const login = await first.newPage();
    await login.goto(BASE + '/admin/login', { waitUntil: 'domcontentloaded' });
    await login.fill('input[name="email"]', admin.email);
    await login.fill('input[name="password"]', admin.password);
    await Promise.all([login.waitForNavigation(), login.evaluate(() => document.querySelector('form button[type="submit"]').form.requestSubmit())]);   // submitted by script: no pointer event anywhere
    if (/\/admin\/login/.test(login.url())) throw new Error('the lab sign-in failed (the site allows 10 tries in 10 minutes; tools/mcp/test/admin.php up|down is shared with other sessions)');
    STATE = await first.storageState();
    await first.close();
  }
  S.ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', acceptDownloads: true, storageState: STATE });
  S.ctx.on('response', (r) => { if (r.status() === 429) S.problems.push('429 ' + r.url().slice(0, 120)); });
  S.ctx.on('request', (r) => { const u = new URL(r.url()); if (u.hostname !== 'getcadcraft.com' && !/^(data|blob|about):/.test(u.protocol)) S.requests.push(u.href); });
  // Studio's files: the hub from this checkout
  await S.ctx.route((u) => u.hostname === 'getcadcraft.com' && u.pathname.startsWith('/__studio/'), async (route) => {
    const rel = decodeURIComponent(new URL(route.request().url()).pathname.slice('/__studio/'.length)) || 'index.html';
    const f = studioFile(rel === '' ? 'index.html' : rel);
    if (!f) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: f.type, headers: { 'cache-control': 'no-store' }, body: f.body });
  });
  // the apps' pages get Studio's window script (the packer adds the same tag to each app's index.html)
  await S.ctx.route((u) => u.hostname === 'getcadcraft.com' && /^\/lab\/[a-z]+(\/|$)/.test(u.pathname), async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const r = await route.fetch();
    let body = await r.text();
    const tag = '<script type="module" src="/__studio/hub/window.js"></script>';
    body = body.includes('</head>') ? body.replace('</head>', tag + '</head>') : tag + body;
    return route.fulfill({ response: r, body });
  });
  await S.ctx.addInitScript(pageStandIn, { headless: flags });

  const inRoots = (p) => flags.roots.some((r) => p === r || p.startsWith(r + path.sep));
  const real = (p, forWrite) => {
    const abs = path.resolve(String(p));
    let probe = abs;
    if (forWrite && !fs.existsSync(abs)) probe = path.dirname(abs);
    let r;
    try { r = fs.realpathSync(probe); } catch { throw new Error('not_found: ' + p); }
    if (!inRoots(r)) throw new Error('not_allowed: ' + p + ' is outside the folders this Studio was started with');
    return forWrite && probe !== abs ? path.join(r, path.basename(abs)) : r;
  };
  const forward = (message, session) => S.hub.evaluate(([m, s]) => new Promise((res) => window.__hlOnRequest(m, s, res)), [message, { id: session.id, client: session.client || null }]);
  const srvState = () => (S.srv ? { running: true, url: S.srv.url, token: S.srv.token, port: S.srv.port } : { running: false });
  const openWindow = async (app, paths = []) => {
    const id = app + '-w' + (++S.seq);
    const p = await S.ctx.newPage();
    S.pages.set(id, { id, app, page: p, paths, title: app });
    p.on('dialog', (d) => { S.native.push(app + ' ' + d.type() + ': ' + d.message().slice(0, 80)); d.dismiss().catch(() => {}); });   // alert / confirm / prompt: none expected
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource.*(404|ERR_)/.test(m.text())) S.problems.push(app + ': ' + m.text()); });
    p.on('pageerror', (e) => S.problems.push(app + ' pageerror: ' + e.message));
    p.goto(BASE + '/lab/' + app + '?space=paper', { waitUntil: 'domcontentloaded' }).catch((e) => S.problems.push(app + ' goto: ' + e.message));
    S.hub.evaluate(() => window.__hlChanged && window.__hlChanged()).catch(() => {});
    return { id };
  };
  S.openWindow = openWindow;
  await S.ctx.exposeBinding('__hl', async (src, op, a) => {
    if (op === 'info') return a && a.hub ? { version: '0.12.1', platform: 'linux', suite: true, store: false, windowId: 'main' } : { version: '0.12.1', platform: 'linux', suite: true, store: false, windowId: [...S.pages.values()].find((x) => x.page === src.page)?.id || 'w-' + Math.random().toString(36).slice(2, 8) };
    if (op === 'dialog') { S.dialogs.push(a); return null; }
    if (op === 'read') return fs.readFileSync(real(a.path)).toString('base64');
    if (op === 'write') { const f = real(a.path, true); const tmp = f + '.tmp-' + process.pid; fs.writeFileSync(tmp, Buffer.from(a.b64, 'base64')); fs.renameSync(tmp, f); return true; }
    if (op === 'stat') { try { const st = fs.statSync(real(a.path)); return { size: st.size, mtime: st.mtimeMs }; } catch { return null; } }
    if (op === 'list') return fs.readdirSync(real(a.path), { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() }));
    if (op === 'launch') { const e = [...S.pages.values()].find((x) => x.page === src.page); const got = e ? e.paths.splice(0) : []; return got; }
    if (op === 'win.open') return openWindow(a.app, a.paths);
    if (op === 'win.list') return [...S.pages.values()].map((x) => ({ id: x.id, app: x.app, title: x.title }));
    if (op === 'ctl') {
      if (a.op === 'server') return srvState();
      if (a.op === 'start') {
        if (!S.srv) { S.srv = createLiveServer({ port: 0, forward }); await S.srv.start(); S.startedAt = Date.now() - S.t0; }
        return srvState();
      }
      if (a.op === 'stop') { if (S.srv) { await S.srv.close(); S.srv = null; } return srvState(); }
      if (a.op === 'newToken') { if (S.srv) S.srv.newToken(); return srvState(); }
      if (a.op === 'notice') { S.notices.push({ note: a.note, sessions: a.sessions }); return a.sessions ? a.sessions.length : 0; }
      if (a.op === 'dropSession') { return S.srv ? S.srv.dropSession(a.sid) : false; }
    }
    throw new Error('unknown op ' + op);
  });
  S.hub = await S.ctx.newPage();
  S.hub.on('dialog', (d) => { S.native.push('hub ' + d.type() + ': ' + d.message().slice(0, 80)); d.dismiss().catch(() => {}); });
  S.hub.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource.*(404|ERR_)/.test(m.text())) S.problems.push('hub: ' + m.text()); });
  S.hub.on('pageerror', (e) => S.problems.push('hub pageerror: ' + e.message));
  S.sampler = setInterval(() => { S.peak = Math.max(S.peak, rssMb()); }, 1500);
  await S.hub.goto(BASE + '/__studio/index.html?space=paper', { waitUntil: 'domcontentloaded' });
  return S;
}

async function connect(S, name = 'headless-chain-test') {
  // no click: the server must be up by itself
  const t0 = Date.now();
  while (!S.srv && Date.now() - t0 < 30000) await sleep(100);
  if (!S.srv) throw new Error('the hub did not start the server by itself');
  S.client = new Client({ name, version: '1.0.0' });
  await S.client.connect(new StreamableHTTPClientTransport(new URL(S.srv.url), { requestInit: { headers: { Authorization: 'Bearer ' + S.srv.token } } }));
  return S.client;
}
const pub = (key, local) => (local.startsWith(key + '_') ? local : key + '_' + local);
const KEY = { cadcraft: 'cad', detailcraft: 'detail', partcraft: 'part', markupcraft: 'markup', modelcraft: 'model', bimcraft: 'bim' };
const text = (r) => (r && r.content ? r.content.map((c) => c.text || '').join(' ') : '');
const sc = (r) => (r && r.structuredContent) || (() => { try { return JSON.parse(text(r)); } catch { return {}; } })();
async function tool(S, app, local, a = {}) {
  const name = app ? pub(KEY[app], local) : local;
  const t0 = Date.now();
  let r;
  try { r = await S.client.callTool({ name, arguments: a }, undefined, { timeout: 120000 }); } catch (e) { r = { isError: true, content: [{ type: 'text', text: 'thrown: ' + e.message }] }; }
  r.ms = Date.now() - t0;
  if (VERBOSE) console.log('    ' + name + ' ' + (r.isError ? 'ERROR ' + text(r).slice(0, 160) : 'ok') + ' ' + r.ms + ' ms');
  return r;
}
const toolNames = async (S) => (await S.client.listTools()).tools.map((t) => t.name);

/** The common start of every scenario: nothing was clicked, the hub did its part. */
async function checkStart(S, onApps) {
  const st = await S.hub.evaluate(() => ({
    ready: document.documentElement.classList.contains('studio-ready'),
    headless: JSON.stringify(window.cadcraftStudioHub && window.cadcraftStudioHub.headless),
    rules: Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('cadcraft.assistants.')).map((k) => [k.slice(20), JSON.parse(localStorage.getItem(k))])),
    openDialogs: document.querySelectorAll('dialog[open]').length,
    newsCardHidden: document.querySelector('[data-news-card]') ? document.querySelector('[data-news-card]').hidden : true,
    input: window.__hlInput,
  }));
  ok(st.ready, S.name + ': the hub started (studio-ready) with no input');
  ok(JSON.parse(st.headless).apps.join() === S.flags.apps.join(), S.name + ': the hub read the shell\'s flags', st.headless);
  for (const slug of onApps) ok(st.rules[slug] && st.rules[slug].enabled === true && st.rules[slug].groups.join() === ['read', ...S.flags.allow.filter((x) => x !== 'read')].join() && st.rules[slug].folders.join() === S.flags.roots.join(), S.name + ': ' + slug + ' rule written: enabled, groups ' + S.flags.allow.join('+') + ', folders = roots', st.rules[slug]);
  const offApps = Object.keys(st.rules).filter((k) => !onApps.includes(k));
  ok(offApps.length >= 1 && offApps.every((k) => st.rules[k].enabled === false && st.rules[k].folders.length === 0), S.name + ': the other ' + offApps.length + ' apps are written off', offApps);
  ok(st.openDialogs === 0 && st.newsCardHidden, S.name + ': no dialog open, no what\'s-new card');
}

async function finish(S) {
  if (process.env.HL_DEBUG) for (const x of S.pages.values()) console.log('  [debug] ' + x.id + ' ' + x.page.url() + ' ' + (await x.page.evaluate(() => document.readyState + ' studio=' + !!window.cadcraftStudio + ' host=' + !!window.cadcraft + ' title=' + document.title).catch((e) => 'eval failed ' + e.message)));
  if (process.env.HL_DEBUG) console.log('  [debug] problems', S.problems);
  const inputs = [];
  for (const p of [S.hub, ...[...S.pages.values()].map((x) => x.page)]) inputs.push(await p.evaluate(() => window.__hlInput).catch(() => 0));
  ok(inputs.every((n) => n === 0), S.name + ': no click, key or pointer event reached the hub or any of ' + (inputs.length - 1) + ' app windows', inputs);
  const open = [];
  const what = [];
  for (const p of [S.hub, ...[...S.pages.values()].map((x) => x.page)]) {
    const found = await p.evaluate(() => [...document.querySelectorAll('dialog[open], [role="dialog"]:not([hidden])')].filter((n) => n.matches('dialog[open]') || (getComputedStyle(n).display !== 'none' && getComputedStyle(n).visibility !== 'hidden')).map((n) => n.tagName + '#' + n.id + '.' + String(n.className).slice(0, 40) + ' ' + getComputedStyle(n).display + ' ' + n.textContent.trim().replace(/\s+/g, ' ').slice(0, 80))).catch(() => []);
    open.push(found.length);
    what.push(...found);
  }
  ok(S.native.length === 0 && open.every((n) => n === 0), S.name + ': no alert, confirm or prompt, and no dialog left open in the hub or any app window', { native: S.native, open, what });
  ok(S.dialogs.length === 0, S.name + ': the shell was asked for no dialog (open/save/folder)', S.dialogs);
  ok(S.requests.length === 0, S.name + ': nothing asked any host but the site (no news, no update check)', S.requests.slice(0, 5));
  // the lab's Library token (/api/library/connect-auto) is limited to 30 a hour per account; the shared test account used it up in a busy hour: a 429 there is the site's limit, not the chain
  const real = S.problems.filter((x, i, all) => !/api\/library\/connect-auto/.test(x) && !/^429 .*api\/account\/library-session/.test(x) && !(/status of 429/.test(x) && all.some((y) => /^429 .*api\/library\/connect-auto/.test(y))));
  if (real.length < S.problems.length) console.log('  (ignored: the lab\'s Library token answered 429, the account\'s hourly limit)');
  ok(real.length === 0, S.name + ': no console errors', real.slice(0, 4));
  clearInterval(S.sampler);
  S.peak = Math.max(S.peak, rssMb());
  const secs = Math.round((Date.now() - S.t0) / 100) / 10;
  console.log('  [' + S.name + '] ' + secs + ' s, browser peak ' + S.peak + ' MB, server up after ' + (S.startedAt ?? '?') + ' ms');
  S.secs = secs;
  try { if (S.client) await S.client.close(); } catch { /* closed */ }
  try { if (S.srv) await S.srv.close(); } catch { /* closed */ }
  await S.ctx.close();
  fs.rmSync(S.root, { recursive: true, force: true });
  fs.rmSync(S.outside, { recursive: true, force: true });
  RESULTS.push({ scenario: S.name, secs, peakMb: S.peak });
}
const RESULTS = [];
let STATE = null;

// ------------------------------------------------------------------ scenarios
const ALL = ['read', 'edit', 'save', 'export'];

async function sPart() {
  const S = await startStudio('part', { allow: ALL, apps: ['partcraft'] });
  section('PartCraft: open, make a bracket, read it, export STEP in the root, refused outside');
  await checkStart(S, ['partcraft']);
  await connect(S);
  let names = await toolNames(S);
  ok(names.includes('studio_apps_open') && names.includes('studio_capabilities') && !names.some((n) => n.startsWith('part_')), 'before anything is open: only Studio\'s own tools, with studio_apps_open', names.slice(0, 12));
  let r = await tool(S, null, 'studio_apps_list');
  const list = sc(r).apps || [];
  ok(!r.isError && ['cadcraft', 'bimcraft', 'modelcraft', 'markupcraft', 'takeoffcraft', 'civilcraft', 'detailcraft', 'partcraft'].every((k) => list.some((a) => a.app === k)) && list.every((a) => a.open === false), 'studio_apps_list: the eight apps, none open yet', list.map((a) => a.app + ':' + a.open));
  prove('studio', 'studio_apps_list');
  r = await tool(S, null, 'studio_capabilities');
  ok(!r.isError && sc(r).headless === true, 'studio_capabilities says headless: true', sc(r).headless);
  prove('studio', 'studio_capabilities');
  r = await tool(S, null, 'studio_apps_open', { app: 'partcraft' });
  ok(!r.isError && sc(r).opened === true, 'studio_apps_open partcraft', text(r));
  prove('studio', 'studio_apps_open');
  names = await toolNames(S);
  ok(['part_describe', 'part_design_make', 'part_mass_properties', 'part_export', 'part_save'].every((n) => names.includes(n)), 'PartCraft tools listed (all four groups were allowed)', names.filter((n) => n.startsWith('part_')).length + ' part_ tools');
  r = await tool(S, 'partcraft', 'design_make', { generator: 'bracket', force: 200, arm: 100, material: 'aluminium' });
  if (ok(!r.isError && !!sc(r).estimate, 'part_design_make bracket (200 N at 100 mm, aluminium)', text(r))) prove('partcraft', 'part_design_make'); else findings.push('partcraft design_make: ' + text(r).slice(0, 300));
  r = await tool(S, 'partcraft', 'part_describe');
  const d = sc(r);
  if (ok(!r.isError && d && JSON.stringify(d).length > 50 && /volume/i.test(JSON.stringify(d)), 'part_describe: features and a built solid', text(r).slice(0, 200))) prove('partcraft', 'part_describe'); else findings.push('partcraft part_describe: ' + text(r).slice(0, 300));
  r = await tool(S, 'partcraft', 'mass_properties');
  if (ok(!r.isError && /volume/i.test(JSON.stringify(sc(r))), 'part_mass_properties: volume and mass', text(r).slice(0, 200))) prove('partcraft', 'part_mass_properties'); else findings.push('partcraft mass_properties: ' + text(r).slice(0, 300));
  const step = path.join(S.root, 'bracket.step');
  r = await tool(S, 'partcraft', 'part_export', { format: 'step', path: step });
  const head = fs.existsSync(step) ? fs.readFileSync(step).subarray(0, 13).toString() : '';
  if (ok(!r.isError && head === 'ISO-10303-21;', 'part_export STEP into the root: the file exists and starts with ISO-10303-21 (' + (fs.existsSync(step) ? fs.statSync(step).size + ' bytes' : 'no file') + ')', text(r).slice(0, 200))) prove('partcraft', 'part_export (step)'); else findings.push('partcraft part_export step: ' + text(r).slice(0, 300));
  const saved = path.join(S.root, 'bracket.partcraft.json');
  r = await tool(S, 'partcraft', 'part_save', { path: saved });
  if (ok(!r.isError && fs.existsSync(saved), 'part_save to a .partcraft.json in the root', text(r).slice(0, 200))) prove('partcraft', 'part_save'); else findings.push('partcraft part_save: ' + text(r).slice(0, 300));
  const bad = path.join(S.outside, 'escape.step');
  r = await tool(S, 'partcraft', 'part_export', { format: 'step', path: bad });
  ok(r.isError && !fs.existsSync(bad), 'part_export outside the root is refused and nothing is written', text(r).slice(0, 300));
  if (r.isError && !fs.existsSync(bad)) { refuse('partcraft', 'export outside the root: ' + text(r).slice(0, 120)); }
  r = await tool(S, 'partcraft', 'part_export', { format: 'step', path: path.join(S.root, '..', path.basename(S.outside), 'dots.step') });
  ok(r.isError && !fs.existsSync(path.join(S.outside, 'dots.step')), 'a ".." path out of the root is refused', text(r).slice(0, 200));
  fs.writeFileSync(path.join(S.root, 'theirs.step'), 'ISO-10303-21; a file the person put here');
  r = await tool(S, 'partcraft', 'part_export', { format: 'step', path: path.join(S.root, 'theirs.step') });
  ok(r.isError && /already exists|overwrite/i.test(text(r)) && fs.readFileSync(path.join(S.root, 'theirs.step'), 'utf8').includes('the person put here'), 'an existing file the assistant did not write is never replaced without overwrite: true', text(r).slice(0, 200));
  if (r.isError) refuse('partcraft', 'existing file kept: ' + text(r).slice(0, 100));
  if (SHOTS) await [...S.pages.values()][0].page.screenshot({ path: path.join(SHOTS, 'part.png') });
  await finish(S);
}

async function sDetail() {
  const S = await startStudio('detail', { allow: ALL, apps: ['detailcraft'] });
  section('DetailCraft: open, read, edit, export in the root');
  await checkStart(S, ['detailcraft']);
  await connect(S);
  let r = await tool(S, null, 'studio_apps_open', { app: 'detailcraft' });
  ok(!r.isError && sc(r).opened === true, 'studio_apps_open detailcraft', text(r));
  r = await tool(S, 'detailcraft', 'model_describe');
  if (ok(!r.isError && /member|grid|level/i.test(JSON.stringify(sc(r))), 'detail_model_describe', text(r).slice(0, 200))) prove('detailcraft', 'detail_model_describe'); else findings.push('detailcraft model_describe: ' + text(r).slice(0, 300));
  r = await tool(S, 'detailcraft', 'member_add', { type: 'beam', start: [0, 0, 3000], end: [6000, 0, 3000], profile: 'W16x26' });
  if (ok(!r.isError, 'detail_member_add a W16x26 beam (one undo step)', text(r).slice(0, 300))) prove('detailcraft', 'detail_member_add'); else findings.push('detailcraft member_add: ' + text(r).slice(0, 300));
  r = await tool(S, 'detailcraft', 'parts_list');
  if (ok(!r.isError && /W16x26/.test(JSON.stringify(sc(r))), 'detail_parts_list shows the new beam', text(r).slice(0, 200))) prove('detailcraft', 'detail_parts_list'); else findings.push('detailcraft parts_list: ' + text(r).slice(0, 300));
  const usd = path.join(S.root, 'frame.usda');
  r = await tool(S, 'detailcraft', 'usd_export', { format: 'usda', path: usd });
  if (ok(!r.isError && fs.existsSync(usd) && /^#usda/.test(fs.readFileSync(usd, 'utf8')), 'detail_usd_export to the root (a .usda, ' + (fs.existsSync(usd) ? fs.statSync(usd).size + ' bytes' : 'no file') + ')', text(r).slice(0, 300))) prove('detailcraft', 'detail_usd_export'); else findings.push('detailcraft usd_export: ' + text(r).slice(0, 300));
  r = await tool(S, 'detailcraft', 'usd_export', { format: 'usda', path: path.join(S.outside, 'x.usda') });
  ok(r.isError && !fs.existsSync(path.join(S.outside, 'x.usda')), 'detail_usd_export outside the root is refused', text(r).slice(0, 200));
  if (r.isError) refuse('detailcraft', 'export outside the root');
  r = await tool(S, 'detailcraft', 'model_save');
  ok(r.isError && /no file yet/.test(text(r)) && /path/.test(JSON.stringify(r)), 'detail_model_save with no path on an unsaved model is an error with a next hint, not ok with nothing written', text(r).slice(0, 300));
  if (r.isError) refuse('detailcraft', 'save with no file: ' + text(r).slice(0, 100));
  const dc = path.join(S.root, 'frame.detailcraft');
  r = await tool(S, 'detailcraft', 'model_save', { path: dc });
  if (ok(!r.isError && fs.existsSync(dc) && fs.statSync(dc).size > 100, 'detail_model_save to a .detailcraft in the root: the file exists (' + (fs.existsSync(dc) ? fs.statSync(dc).size + ' bytes' : 'no file') + ')', text(r).slice(0, 300))) prove('detailcraft', 'detail_model_save (path)'); else findings.push('detailcraft model_save path: ' + text(r).slice(0, 300));
  r = await tool(S, 'detailcraft', 'model_save');
  ok(!r.isError, 'a later detail_model_save goes to the same file', text(r).slice(0, 200));
  r = await tool(S, 'detailcraft', 'model_save', { path: path.join(S.outside, 'x.detailcraft') });
  ok(r.isError && !fs.existsSync(path.join(S.outside, 'x.detailcraft')), 'detail_model_save outside the root is refused', text(r).slice(0, 200));
  await finish(S);
}

async function sCad() {
  const S = await startStudio('cad', { allow: ALL, apps: ['cadcraft'] }, { files: { 'base-plan.dxf': path.join(SITE, 'fixtures/dwg/base-plan.dxf') } });
  section('CadCraft: open a drawing from the root, read, edit, save');
  await checkStart(S, ['cadcraft']);
  await connect(S);
  let r = await tool(S, null, 'studio_apps_open', { app: 'cadcraft' });
  ok(!r.isError && sc(r).opened === true, 'studio_apps_open cadcraft', text(r));
  r = await tool(S, 'cadcraft', 'drawing_open', { path: path.join(S.root, 'base-plan.dxf') });
  if (ok(!r.isError, 'cad_drawing_open base-plan.dxf from the root', text(r).slice(0, 300))) prove('cadcraft', 'cad_drawing_open'); else findings.push('cadcraft drawing_open: ' + text(r).slice(0, 300));
  r = await tool(S, 'cadcraft', 'drawing_describe');
  if (ok(!r.isError && /layer/i.test(JSON.stringify(sc(r))), 'cad_drawing_describe: layers and objects', text(r).slice(0, 200))) prove('cadcraft', 'cad_drawing_describe'); else findings.push('cadcraft drawing_describe: ' + text(r).slice(0, 300));
  r = await tool(S, 'cadcraft', 'objects_list', { limit: 5 });
  if (ok(!r.isError, 'cad_objects_list', text(r).slice(0, 200))) prove('cadcraft', 'cad_objects_list'); else findings.push('cadcraft objects_list: ' + text(r).slice(0, 300));
  r = await tool(S, 'cadcraft', 'command_run', { input: ['LINE', '0,0', '120,0', '120,60', ''] });
  if (ok(!r.isError, 'cad_command_run: a LINE (one undo step)', text(r).slice(0, 300))) prove('cadcraft', 'cad_command_run'); else findings.push('cadcraft command_run: ' + text(r).slice(0, 300));
  const out = path.join(S.root, 'plan-edited.dxf');
  r = await tool(S, 'cadcraft', 'drawing_save', { format: 'dxf2000', path: out });
  if (ok(!r.isError && fs.existsSync(out) && fs.statSync(out).size > 1000, 'cad_drawing_save a DXF into the root (' + (fs.existsSync(out) ? fs.statSync(out).size + ' bytes' : 'no file') + ')', text(r).slice(0, 300))) prove('cadcraft', 'cad_drawing_save'); else findings.push('cadcraft drawing_save: ' + text(r).slice(0, 300));
  r = await tool(S, 'cadcraft', 'drawing_save', { format: 'dxf2000', path: path.join(S.outside, 'x.dxf') });
  ok(r.isError && !fs.existsSync(path.join(S.outside, 'x.dxf')), 'cad_drawing_save outside the root is refused', text(r).slice(0, 200));
  if (r.isError) refuse('cadcraft', 'save outside the root');
  r = await tool(S, 'cadcraft', 'drawing_open', { path: path.join(S.outside, 'base-plan.dxf') });
  ok(r.isError, 'cad_drawing_open outside the root is refused', text(r).slice(0, 200));
  await finish(S);
}

async function sMarkup() {
  const S = await startStudio('markup', { allow: ALL, apps: ['markupcraft'] }, { files: { 'sheet.pdf': path.join(SITE, 'fixtures/pdf/kitchen-plan-sheet.pdf') } });
  section('MarkupCraft: open, read, edit');
  await checkStart(S, ['markupcraft']);
  await connect(S);
  let r = await tool(S, null, 'studio_apps_open', { app: 'markupcraft' });
  ok(!r.isError && sc(r).opened === true, 'studio_apps_open markupcraft', text(r));
  r = await tool(S, 'markupcraft', 'sheets_list');
  if (ok(!r.isError && Array.isArray(sc(r).sheets), 'markup_sheets_list (no PDF open yet: an empty list)', text(r).slice(0, 200))) prove('markupcraft', 'markup_sheets_list'); else findings.push('markupcraft sheets_list: ' + text(r).slice(0, 300));
  r = await tool(S, 'markupcraft', 'markup_add', { type: 'rect', rect: [0.1, 0.1, 0.3, 0.2], comment: 'check' });
  ok(r.isError && /No sheet is open/.test(text(r)), 'markup_add with no PDF open says so in words', text(r).slice(0, 200));
  r = await tool(S, 'markupcraft', 'pdf_open', { path: path.join(S.outside, 'sheet.pdf') });
  ok(r.isError && !/Unknown tool/.test(text(r)), 'markup_pdf_open outside the root is refused', text(r).slice(0, 200));
  r = await tool(S, 'markupcraft', 'pdf_open', { path: path.join(S.root, 'sheet.pdf') });
  if (ok(!r.isError && sc(r).sheets >= 1 && (sc(r).opened || []).length >= 1, 'markup_pdf_open sheet.pdf from the root: sheet count and names (' + JSON.stringify((sc(r).opened || []).map((x) => x.sheet)) + ')', text(r).slice(0, 300))) prove('markupcraft', 'markup_pdf_open'); else findings.push('markupcraft pdf_open: ' + text(r).slice(0, 300));
  r = await tool(S, 'markupcraft', 'markup_add', { type: 'rect', rect: [0.1, 0.1, 0.3, 0.2], comment: 'check this wall' });
  if (ok(!r.isError, 'markup_add a rect on the opened sheet (one undo step)', text(r).slice(0, 300))) prove('markupcraft', 'markup_add'); else findings.push('markupcraft markup_add: ' + text(r).slice(0, 300));
  r = await tool(S, 'markupcraft', 'markups_list');
  if (ok(!r.isError && (sc(r).total || 0) >= 1, 'markup_markups_list shows it', text(r).slice(0, 200))) prove('markupcraft', 'markup_markups_list'); else findings.push('markupcraft markups_list: ' + text(r).slice(0, 300));
  const csv = path.join(S.root, 'markups.csv');
  r = await tool(S, 'markupcraft', 'markups_export', { format: 'csv', path: csv });
  if (ok(!r.isError && fs.existsSync(csv), 'markup_markups_export csv into the root', text(r).slice(0, 200))) prove('markupcraft', 'markup_markups_export'); else findings.push('markupcraft markups_export: ' + text(r).slice(0, 300));
  await finish(S);
}

async function sReadOnly() {
  const S = await startStudio('readonly', { allow: ['read'], apps: ['partcraft'] });
  section('Started with --allow=read (PartCraft only): edits and other apps are refused');
  await checkStart(S, ['partcraft']);
  await connect(S);
  let r = await tool(S, null, 'studio_apps_open', { app: 'partcraft' });
  ok(!r.isError, 'studio_apps_open partcraft', text(r));
  const names = await toolNames(S);
  ok(names.includes('part_describe') && !names.includes('part_design_make') && !names.includes('part_export') && !names.includes('part_save'), 'read only: edit, save and export tools are not listed', names.filter((n) => n.startsWith('part_')));
  r = await tool(S, 'partcraft', 'part_describe');
  ok(!r.isError, 'part_describe works with read', text(r).slice(0, 100));
  if (!r.isError) prove('partcraft(read-only)', 'part_describe');
  r = await tool(S, 'partcraft', 'design_make', { generator: 'bracket', force: 200, arm: 100 });
  const msg = text(r);
  ok(r.isError && /Unknown tool: part_design_make/.test(msg) && /--allow=read/.test(msg) && !/Settings/.test(msg), 'part_design_make is refused (not offered), and the sentence says Studio was started with --allow=read, never "Settings"', msg.slice(0, 400));
  if (r.isError) refuse('partcraft(read-only)', 'edit refused: ' + msg.slice(0, 200));
  r = await tool(S, 'partcraft', 'part_export', { format: 'step', path: path.join(S.root, 'x.step') });
  ok(r.isError && !fs.existsSync(path.join(S.root, 'x.step')), 'part_export is refused without export', text(r).slice(0, 200));
  r = await tool(S, null, 'studio_apps_open', { app: 'detailcraft' });
  ok(r.isError && /--apps/.test(text(r)), 'studio_apps_open for an app that was not started says to use --apps', text(r).slice(0, 300));
  if (r.isError) refuse('studio', 'app not started: ' + text(r).slice(0, 150));
  r = await tool(S, null, 'studio_apps_list');
  const pc = (sc(r).apps || []).find((a) => a.app === 'partcraft'), dc = (sc(r).apps || []).find((a) => a.app === 'detailcraft');
  ok(pc && pc.assistants === true && pc.allowed.join() === 'read' && dc && dc.assistants === false, 'studio_apps_list: PartCraft takes assistants (read), DetailCraft does not', { pc, dc });
  r = await tool(S, 'detailcraft', 'model_describe');
  ok(r.isError && /--apps/.test(text(r)), 'a DetailCraft tool called anyway says the app was not started (--apps)', text(r).slice(0, 300));
  await finish(S);
}

const T0 = Date.now();
async function sGone() {
  const S = await startStudio('gone', { allow: ALL, apps: ['markupcraft', 'detailcraft'] });
  section('FX.898: a window gone without bye');
  await checkStart(S, ['markupcraft', 'detailcraft']);
  await connect(S);
  await tool(S, null, 'studio_apps_open', { app: 'markupcraft' });
  await tool(S, null, 'studio_apps_open', { app: 'detailcraft' });
  const list = async () => { const t0 = Date.now(); const r = await S.client.listTools(); return { ms: Date.now() - t0, m: r.tools.filter((t) => t.name.startsWith('markup_')).length, d: r.tools.filter((t) => t.name.startsWith('detail_')).length }; };
  const wins = async () => sc(await tool(S, null, 'studio_windows_list')).windows;
  let a = await list();
  ok(a.m > 0 && a.d > 0, 'both apps listed', a);
  const [id, x] = [...S.pages].find(([, v]) => v.app === 'markupcraft');
  // silent first: the window stays but its answers go nowhere
  await x.page.evaluate(() => { const o = BroadcastChannel.prototype.postMessage; BroadcastChannel.prototype.postMessage = function (m) { if (m && (m.type === 'control.response' || m.type === 'bye')) return; return o.call(this, m); }; });
  a = await list();
  ok(a.d > 0 && a.ms > 7000 && a.ms < 12000, 'a window that does not answer: tools/list still answers, after the short wait', a);
  // then gone without a word: the shell's list no longer has it
  S.pages.delete(id); await x.page.close();
  await S.hub.evaluate(() => window.__hlChanged());
  await sleep(800);
  const w = await wins();
  ok(!w.some((v) => v.app === 'markupcraft') && w.some((v) => v.app === 'detailcraft'), 'the hub forgot the closed window', w);
  a = await list();
  ok(a.d > 0 && a.ms < 2000, 'tools/list is quick again', a);
  await finish(S);
}

async function sChanges() {
  const S = await startStudio('changes', { allow: ALL, apps: ['partcraft', 'modelcraft', 'cadcraft', 'bimcraft'] });
  section('MW.589: change notices on the open stream, the filter, and changes_since');
  await checkStart(S, ['partcraft', 'modelcraft', 'cadcraft', 'bimcraft']);
  await connect(S);
  const sid = S.client.transport && S.client.transport.sessionId;
  ok(!!sid, 'the client has a session id (the stream belongs to it)', sid);
  let r = await tool(S, null, 'studio_apps_open', { app: 'partcraft' });
  r = await tool(S, null, 'studio_apps_open', { app: 'modelcraft' });
  const names = await toolNames(S);
  ok(names.includes('changes_watch') && names.includes('changes_since'), 'changes_watch and changes_since are listed', names.filter((n) => n.startsWith('changes')));
  const mine = () => S.notices.filter((n) => (n.sessions || []).includes(sid)).map((n) => n.note);
  const waitFor = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(100); } return null; };
  // a parameter in PartCraft
  r = await tool(S, 'partcraft', 'design_make', { generator: 'bracket', force: 200, arm: 100, material: 'aluminium' });
  const pn = await waitFor(() => mine().find((n) => n.params.app === 'partcraft' && n.params.kind === 'changed'));
  ok(!!pn && n_ok(pn) && pn.method === 'notifications/cadcraft/changed', 'PartCraft: a change notice (app, kind changed, seq, at) reached the stream', pn);
  // ModelCraft: add a box, then move it
  r = await tool(S, 'modelcraft', 'box_add', { size: [1000, 1000, 1000], name: 'Chain box' });
  const added = await waitFor(() => mine().find((n) => n.params.app === 'modelcraft' && n.params.kind === 'added'));
  ok(!!added, 'ModelCraft: box_add gives an added notice', added);
  const d = sc(await tool(S, 'modelcraft', 'model_describe'));
  const id = ((d.instances || d.groups || [])[0] || {}).id;
  r = await tool(S, 'modelcraft', 'instance_move', { id: id || 1, by: [500, 0, 0] });
  const moved = await waitFor(() => mine().find((n) => n.params.app === 'modelcraft' && n.params.kind === 'changed' && (n.params.ids || []).length));
  ok(!!moved && String(moved.params.ids[0]) === String(id || 1), 'ModelCraft: instance_move gives a changed notice with the moved id', moved);
  // a drag: many moves, one final
  const before = mine().length;
  await [...S.pages.values()].find((x) => x.app === 'modelcraft').page.evaluate(async () => { const u = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/host\.js(\?|$)/.test(n)); const c = (await import(u)).getHost({ app: 'modelcraft' }).control; for (let i = 0; i < 30; i++) { c.changed('drag', { ids: [1] }); await new Promise((r) => setTimeout(r, 20)); } c.changed('drag', { ids: [1], final: true }); });
  await waitFor(() => mine().some((n) => n.params.final === true));
  await sleep(500);
  const drags = mine().slice(before).filter((n) => n.params.kind === 'drag');
  const finals = drags.filter((n) => n.params.final === true);
  ok(finals.length === 1 && drags[drags.length - 1].params.final === true, 'a drag ends with exactly one final notice', drags.map((n) => n.params));
  const gaps = drags.slice(1, -1).map((n, k) => Date.parse(n.params.at) - Date.parse(drags[k].params.at));
  ok(drags.length >= 2 && drags.length < 31 && gaps.every((g) => g >= 240), 'drag notices are at least 250 ms apart: ' + drags.length + ' for 31 moves, smallest gap ' + Math.min(...gaps, 9999) + ' ms', gaps);
  const seqs = mine().map((n) => n.params.seq);
  ok(seqs.every((v, i) => i === 0 || v > seqs[i - 1]), 'seq only goes up', seqs);
  // changes_since after "reconnecting": the first seq we saw is the cut
  const cut = seqs[0];
  r = await tool(S, null, 'changes_since', { seq: cut });
  ok(!r.isError && sc(r).notices.length === seqs.length - 1 && sc(r).missed === false && sc(r).last === seqs[seqs.length - 1], 'changes_since gives what came after seq ' + cut + ' (' + (seqs.length - 1) + ' notices), missed false', { n: (sc(r).notices || []).length, last: sc(r).last });
  // the filter
  r = await tool(S, null, 'changes_watch', { kinds: ['saved'], apps: ['modelcraft'] });
  ok(!r.isError && sc(r).kinds[0] === 'saved', 'changes_watch sets kinds saved, apps modelcraft', text(r).slice(0, 200));
  const n0 = mine().length;
  await tool(S, 'modelcraft', 'instance_move', { id: id || 1, by: [100, 0, 0] });
  await sleep(1200);
  ok(mine().length === n0, 'with the filter a changed notice is not sent', mine().slice(n0));
  r = await tool(S, null, 'changes_since', { seq: seqs[seqs.length - 1] });
  ok(!r.isError && sc(r).notices.length === 0, 'changes_since follows the same filter', text(r).slice(0, 200));
  r = await tool(S, null, 'changes_watch', {});
  ok(sc(r).kinds === 'all', 'changes_watch with nothing: everything again', text(r).slice(0, 120));
  r = await tool(S, null, 'changes_since', { seq: 0 });
  ok(!r.isError && sc(r).notices.length >= seqs.length && sc(r).missed === false, 'changes_since 0 returns what is kept', { n: (sc(r).notices || []).length });
  r = await tool(S, null, 'changes_watch', { kinds: ['nonsense'] });
  ok(r.isError, 'a kind that does not exist is refused', text(r).slice(0, 160));
  // the person's own selection and drags (shell-mount-core.js watchChanges). The test clicks nothing: the app's selection is set in the page and the
  // gesture is untrusted pointer events on the page body, with the file really changed (by a tool) while the button is down.
  const pageOf = (app) => [...S.pages.values()].find((x) => x.app === app).page;
  const since = (n, app, kind) => mine().slice(n).filter((x) => x.params.app === app && x.params.kind === kind);
  const gesture = async (app, edit) => {
    const n = mine().length, p = pageOf(app);
    const ev = (type, x, buttons) => p.evaluate(([type, x, buttons]) => { document.body.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, button: type === 'pointermove' ? -1 : 0, buttons, clientX: x, clientY: 100 })); }, [type, x, buttons]);
    await ev('pointerdown', 100, 1); await ev('pointermove', 130, 1);
    const res = await edit();
    await ev('pointermove', 160, 1); await ev('pointerup', 160, 0);
    await waitFor(() => since(n, app, 'drag').some((x) => x.params.final === true)); await sleep(1800);
    const all = since(n, app, 'drag'), finals = all.filter((x) => x.params.final === true);
    ok(!res.isError && finals.length === 1 && all[all.length - 1] === finals[0], app + ': a drag that changes the file gives one final drag notice', { res: res.isError ? text(res).slice(0, 200) : 'ok', drags: all.map((x) => x.params) });
    return finals[0];
  };
  const idle = async (app) => {
    const n = mine().length, p = pageOf(app);
    for (const [type, x] of [['pointerdown', 100], ['pointermove', 160], ['pointerup', 160]]) await p.evaluate(([type, x]) => { document.body.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 8, button: 0, clientX: x, clientY: 100 })); }, [type, x]);
    await sleep(2500);
    ok(since(n, app, 'drag').length === 0, app + ': a drag that changes nothing (a pan) gives no drag notice', since(n, app, 'drag').map((x) => x.params));
  };
  const selects = async (app, doIt, want) => {
    const n = mine().length;
    await doIt(pageOf(app));
    await waitFor(() => since(n, app, 'selection').length); await sleep(700);
    const got = since(n, app, 'selection');
    ok(got.length === 1 && (got[0].params.ids || []).length === 1 && (want === undefined || String(got[0].params.ids[0]) === String(want)), app + ': selecting an object gives one selection notice with its id', { want, got: got.map((x) => x.params) });
  };
  // CadCraft
  await tool(S, null, 'studio_apps_open', { app: 'cadcraft' });
  r = await tool(S, 'cadcraft', 'command_run', { input: ['LINE', '0,0', '120,0', ''] });
  const line = (((sc(await tool(S, 'cadcraft', 'objects_list', { limit: 5 })) || {}).objects || [])[0] || {}).id;
  await sleep(1500);
  await selects('cadcraft', (p) => p.evaluate((id) => window.cadcraft.host.setSelection(new Set([id])), Number(line)), line);
  await idle('cadcraft');
  await gesture('cadcraft', () => tool(S, 'cadcraft', 'command_run', { input: ['LINE', '0,50', '100,50', ''] }));
  // BimCraft
  await tool(S, null, 'studio_apps_open', { app: 'bimcraft' });
  // a new building (BimCraft's edit tools need a model): the page's own New dialog, filled and confirmed by script (untrusted, so not a person's click)
  await waitFor(async () => false, 100);
  await pageOf('bimcraft').waitForSelector('[data-empty] [data-new]', { timeout: 90000 });
  await pageOf('bimcraft').evaluate(() => document.querySelector('[data-empty] [data-new]').click());
  await pageOf('bimcraft').waitForSelector('dialog.bc-new', { timeout: 30000 });
  await pageOf('bimcraft').evaluate(() => { document.querySelector('[data-new-name]').value = 'Chain'; document.querySelector('[data-new-ok]').click(); });
  await pageOf('bimcraft').waitForSelector('[data-plan-wrap]:not([hidden])', { timeout: 90000 });
  await sleep(2500);
  // BimCraft keeps "Allow assistants" in its own settings, which the headless start does not write: turned on here through the app's own control object
  await pageOf('bimcraft').evaluate(() => window.bimcraftControl.configure({ enabled: true, groups: ['read', 'edit', 'save', 'export'] }));
  await sleep(1500);
  const bimTools = (await toolNames(S)).filter((n) => n.startsWith('bim_'));
  if (VERBOSE || !bimTools.includes('bim_walls_add')) console.log('  bim tools listed: ' + bimTools.length + ' ' + bimTools.slice(0, 8).join(' ') + ' | windows ' + JSON.stringify((sc(await tool(S, null, 'studio_windows_list')) || {}).windows?.map((w) => [w.app, w.assistants, w.tools])));
  r = await tool(S, 'bimcraft', 'walls_add', { points: [[0, 0], [4000, 0]] });
  ok(!r.isError, 'BimCraft: walls_add', text(r).slice(0, 300));
  await sleep(1500);
  const wall = (((sc(await tool(S, 'bimcraft', 'walls_list')) || {}).walls || [])[0] || {});
  const guid = wall.guid || wall.id;
  await selects('bimcraft', async (p) => { await tool(S, 'bimcraft', 'selection_set', { guids: [guid] }); await p.evaluate(() => document.body.click()); }, guid);
  await idle('bimcraft');
  await gesture('bimcraft', () => tool(S, 'bimcraft', 'walls_add', { points: [[0, 3000], [4000, 3000]] }));
  // PartCraft (the bracket made above)
  await selects('partcraft', (p) => p.evaluate(() => { for (const n of document.querySelectorAll('.pc-node')) { n.click(); if (window.partcraft.sel?.kind === 'feature') return; } }));
  await idle('partcraft');
  const num = ((sc(await tool(S, 'partcraft', 'params_list')) || {}).numbers || []).find((x) => x.value > 0 && !x.equation) || {};
  await gesture('partcraft', () => tool(S, 'partcraft', 'param_set', { name: num.key, value: Math.round(num.value * 1.2 * 100) / 100 }));
  await finish(S);
}
const n_ok = (n) => !!n.params && Number.isInteger(n.params.seq) && typeof n.params.at === 'string' && typeof n.params.app === 'string';
const RUN = { changes: sChanges, gone: sGone, part: sPart, detail: sDetail, cad: sCad, markup: sMarkup, readonly: sReadOnly };
try {
  const todo = WHICH === 'all' ? Object.keys(RUN) : WHICH.split(',');
  for (const k of todo) {
    if (!RUN[k]) { console.error('unknown --app ' + k); process.exit(2); }
    try { await RUN[k](); } catch (e) { fail++; failures.push(k + ': ' + e.message); console.log('  FAIL scenario ' + k + ': ' + e.stack); if (/sign-in failed/.test(e.message)) break; }   // a failed sign-in is tried once only
  }
} finally {
  await browser.close().catch(() => {});
  try { execFileSync('sudo', ['-u', 'www-data', 'php', path.join(SITE, 'tools/mcp/test/admin.php'), 'down'], { stdio: 'ignore' }); } catch { /* best effort */ }
}
const total = Math.round((Date.now() - T0) / 100) / 10;
console.log('\nProven per app: ' + JSON.stringify(proven));
console.log('Refusals seen: ' + JSON.stringify(refused));
if (findings.length) console.log('Findings for the lead:\n - ' + findings.join('\n - '));
console.log('\n' + pass + ' passed, ' + fail + ' failed, ' + total + ' s');
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ pass, fail, total, results: RESULTS, proven, refused, findings, failures }, null, 2));
process.exit(fail ? 1 : 0);
