#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * browser-settings.mjs — SD.2 in Chromium: Studio's own settings live in Settings › Studio, with a list on the left (General, Your account,
 * AI in Studio, Machines, Firm standards); the hub's side panel no longer holds those cards; the bar's Sign in / picture opens the account
 * section; the 0.10 addresses #/ai, #/machines, #/standards, #/account open the dialog there; a section this computer cannot use is not
 * listed (the browser edition). Also GH.25 / FX.496 on the page side: the "Connect your AI" card asks `claude mcp list` once, however many
 * times the windows report (control.status), not on every report. The shell is stood in for by a page script (the real one is Rust).
 *
 *   node test/browser-settings.mjs [--suite <packed suite>] [--hub-src] [--shots <dir>]
 * --hub-src: this checkout's hub over that suite (lib.mjs hubOverlay), no repack.
 */
import fs from 'node:fs';
import path from 'node:path';
import { serve, hubOverlay, chromium, SUITE, ok, section, done } from './lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const DIR = path.resolve(arg('--suite', SUITE('dev')));
const SHOTS = arg('--shots', null);
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const stub = () => {
  window.__runs = [];
  const st = { state: 'signed_out' };
  let listener = null;
  window.__signIn = () => { st.state = 'signed_in'; if (listener) listener({ state: 'signed_in' }); };
  const user = { name: 'Ana Example', email: 'ana@example.test' };
  const json = (status, data) => ({ status, headers: {}, body: new Uint8Array(0), json: () => ({ status: status < 400 ? 'success' : 'error', data }) });
  const ws = '11111111-2222-4333-8444-555555555555';
  Object.defineProperty(window, 'cadcraftDesktop', { enumerable: true, value: Object.freeze({
    version: 1,
    info: async () => ({ shell: 'test', platform: 'windows', suite: true, store: false, version: '0.12.0', windowId: 'main' }),
    account: Object.freeze({
      status: async () => (st.state === 'signed_in' ? { state: 'signed_in', user } : { state: st.state }),
      open: async () => {}, signOut: async () => { st.state = 'signed_out'; return { message: 'Signed out.' }; }, cancel: async () => {},
      onChange: (cb) => { listener = cb; },
    }),
    cloud: Object.freeze({ request: async (o) => {
      if (o.path === '/api/v1/sync/status') return json(200, { user: { ...user, email_verified: true }, workspaces: [{ uuid: ws, name: 'Ana Example’s workspace', kind: 'personal', role: 'owner', apps: [], cloud_open: true, storage: null }] });
      if (o.path.startsWith('/api/v1/sync/drawings')) return json(200, { drawings: [], server_time: new Date().toISOString() });
      if (o.path === '/api/v1/me') return json(200, { user: { id: 7, ...user, email_verified: true, avatar: null }, organizations: [] });
      return json(404, null);
    } }),
    machines: Object.freeze({ request: async () => ({ status: 200, headers: {}, body: new Uint8Array(0) }), keySet: async () => null, keyHas: async () => false, keyForget: async () => null }),
    connect: Object.freeze({
      env: async () => ({ os: 'win32', home: 'C:\\Users\\ana', appdata: 'C:\\Users\\ana\\AppData\\Roaming', xdgConfig: 'C:\\Users\\ana\\.config' }),
      exists: async () => false, read: async () => '', write: async () => null, rename: async () => null, mkdirp: async () => null,
      which: async (c) => (c === 'claude' ? 'C:\\Users\\ana\\.local\\bin\\claude.exe' : null),
      // the slow `claude mcp list` of GH.25 (5.4 s there; 400 ms here)
      run: async (c, a) => { window.__runs.push(c + ' ' + a.join(' ')); await new Promise((r) => setTimeout(r, 400)); return { code: 0, out: 'No MCP servers configured.' }; },
    }),
    control: Object.freeze({ server: async () => ({ running: true, token: true }), onRequest: () => () => {} }),
  }) });
};

const srv = await serve(DIR, undefined, { overlay: process.argv.includes('--hub-src') ? hubOverlay(DIR) : null });
const browser = await chromium();
const errors = [];
const watch = (p) => { p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); }); };
const ready = async (p) => { await p.waitForSelector('html.studio-ready'); await p.waitForTimeout(300); };
const shown = (p, sel) => p.$eval(sel, (n) => !!n && !n.closest('[hidden]') && n.getClientRects().length > 0).catch(() => false);
const navNames = (p) => p.$$eval('[data-set-sec]', (bs) => bs.filter((b) => !b.hidden).map((b) => b.dataset.setSec).join(','));
const current = (p) => p.$eval('[data-set-sec][aria-current="true"]', (b) => b.dataset.setSec).catch(() => null);

try {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await ctx.addInitScript(`(${stub})();`);
  await ctx.route((u) => u.origin !== new URL(srv.url).origin, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{"items":[]}}' }));
  const hub = await ctx.newPage();
  watch(hub);
  await hub.goto(srv.url);
  await ready(hub);

  section('SD.2: the side panel no longer holds the account, AI, machines and standards cards');
  ok(!(await hub.$('.studio-col-side [data-account]')) && !(await hub.$('.studio-col-side [data-feature]')) && !(await hub.$('[data-page]')), 'no account card, no feature cards and no feature pages beside the hub');
  ok(await hub.$eval('[data-account]', (n) => !!n.closest('[data-settings] [data-set-secpane="account"]')), 'the account card sits in Settings › Studio › Your account');
  ok(await hub.$eval('[data-connectai]', (n) => !!n.closest('[data-set-secpane="ai"]')) && await hub.$eval('[data-machines]', (n) => !!n.closest('[data-set-secpane="machines"]'))
    && await hub.$eval('[data-standards]', (n) => !!n.closest('[data-set-secpane="standards"]')), 'Connect your AI, Machines and Firm standards sit in their own sections');

  section('SD.2: Sign in in the bar opens Settings › Studio › Your account');
  ok(await shown(hub, '[data-bar-signin]'), 'signed out: the bar has a Sign in button');
  await hub.click('[data-bar-signin]');
  ok(await hub.$eval('[data-settings]', (d) => d.open), 'it opens Settings');
  ok((await hub.$eval('[data-set-tab][aria-selected="true"]', (b) => b.dataset.setTab)) === 'studio' && (await current(hub)) === 'account', 'on the Studio tab, Your account');
  ok(await shown(hub, '[data-sign-in]'), 'with the account card\'s own Sign in button');
  if (SHOTS) await hub.screenshot({ path: path.join(SHOTS, 'settings-account-signedout.png') });

  section('SD.2: the section list');
  ok((await navNames(hub)) === 'general,account,ai,machines,standards', 'the list: General, Your account, AI in Studio, Machines, Firm standards');
  ok((await hub.$$eval('[data-set-sec]', (bs) => bs.filter((b) => !b.hidden).map((b) => b.textContent.trim()).join('|'))) === 'General|Your account|AI in Studio|Machines|Firm standards', 'labelled in words');
  await hub.click('[data-set-sec="machines"]');
  ok((await current(hub)) === 'machines' && await shown(hub, '[data-machines]') && !(await shown(hub, '[data-account]')), 'Machines shows the machines settings, one section at a time');
  await hub.click('[data-set-sec="ai"]');
  ok(await shown(hub, '[data-connectai]') && await shown(hub, '[data-activity]'), 'AI in Studio: Connect your AI and what the assistants did');
  if (SHOTS) await hub.screenshot({ path: path.join(SHOTS, 'settings-ai.png') });
  await hub.focus('[data-set-sec="ai"]');
  await hub.keyboard.press('ArrowDown');
  ok((await current(hub)) === 'machines' && (await hub.evaluate(() => document.activeElement.dataset.setSec)) === 'machines', 'arrow keys move along the list');
  await hub.click('[data-set-sec="standards"]');
  ok(await shown(hub, '[data-standards] textarea, [data-standards] [data-standards-body] *'), 'Firm standards shows its editor');
  if (SHOTS) await hub.screenshot({ path: path.join(SHOTS, 'settings-standards.png') });
  await hub.click('[data-set-sec="general"]');
  ok(await shown(hub, '[data-set-news]') && await shown(hub, '[data-set-updates]'), 'General keeps what the Studio tab had (build news, Live links, file types, updates, legal)');
  const dlgBox = await hub.$eval('[data-settings]', (d) => { const r = d.getBoundingClientRect(); return { w: r.width, sw: d.scrollWidth, cw: d.clientWidth }; });
  ok(dlgBox.sw <= dlgBox.cw + 1, 'nothing wider than the dialog at 1366 px');
  await hub.click('[data-set-tab="global"]');
  ok(await shown(hub, 'input[name="space"]') && await shown(hub, '[data-set-gnav]') && !(await shown(hub, '[data-set-nav]')), 'the Global tab has its own list, Theme first, as the apps\' Settings do');
  ok((await hub.$$eval('[data-set-gsec]', (bs) => bs.map((b) => b.dataset.setGsec).join(','))) === 'theme,size,layout,lang,input', 'the list: Theme, Interface size, Layout, Language, Menus and keys');
  await hub.click('[data-set-gsec="size"]');
  ok(await shown(hub, '[data-set-ui]') && !(await shown(hub, 'input[name="space"]')), 'one section at a time');
  await hub.click('[data-set-gsec="theme"]');
  ok(/CadCraft Studio .+ – Desktop/.test(await hub.$eval('[data-set-version]', (n) => n.textContent)), 'the version sits beside the tabs');
  await hub.evaluate(() => { localStorage.setItem('cc-space', 'model'); });
  await hub.click('[data-set-done]');
  await hub.click('[data-open-settings]');
  ok(await hub.isChecked('input[name="space"][value="model"]'), 'a theme changed elsewhere is the one marked when Settings opens');
  if (SHOTS) await hub.screenshot({ path: path.join(SHOTS, 'settings-global-dark.png') });
  await hub.click('[data-set-reset]');
  await hub.click('[data-confirm-go]');
  ok(await hub.isChecked('input[name="space"][value="system"]') && !(await hub.evaluate(() => localStorage.getItem('cc-space'))), 'Reset Studio settings puts the theme back');
  if (SHOTS) await hub.screenshot({ path: path.join(SHOTS, 'settings-global.png') });
  await hub.click('[data-set-tab="studio"]');
  await hub.click('[data-set-sec="machines"]');
  await hub.click('[data-settings] [data-close]');
  await hub.click('[data-open-settings]');
  ok((await current(hub)) === 'machines', 'the gear opens it again on the last section used');
  await hub.click('[data-settings] [data-close]');

  section('SD.2: the 0.10 addresses open the section');
  await hub.evaluate(() => { location.hash = '#/standards'; });
  await hub.waitForTimeout(200);
  ok(await hub.$eval('[data-settings]', (d) => d.open) && (await current(hub)) === 'standards', '#/standards opens Settings on Firm standards');
  ok(await hub.evaluate(() => location.hash === ''), 'and the address goes back to the hub\'s own');
  await hub.click('[data-settings] [data-close]');

  section('SD.2: just signed in, the account section says who (SI.4)');
  await hub.evaluate(() => window.__signIn());
  await hub.waitForSelector('[data-signed-notice]', { timeout: 5000 }).catch(() => {});
  ok(await hub.$eval('[data-settings]', (d) => d.open) && (await current(hub)) === 'account' && await shown(hub, '[data-signed-notice]'), 'a new sign-in opens Your account with "Signed in as …" (the notice is not hidden in a closed dialog)');
  ok(!(await shown(hub, '[data-bar-signin]')), 'the bar\'s Sign in goes once signed in');
  await hub.click('[data-settings] [data-close]');
  await hub.waitForSelector('[data-bar-avatar]:not([hidden])', { timeout: 5000 }).catch(() => {});
  await hub.click('[data-bar-avatar]').catch(() => {});
  ok(await hub.$eval('[data-settings]', (d) => d.open) && (await current(hub)) === 'account', 'the bar\'s picture opens Your account');
  await hub.click('[data-settings] [data-close]');

  section('GH.25 / FX.496: `claude mcp list` once, however often the windows report');
  const before = (await hub.evaluate(() => window.__runs)).filter((r) => r === 'claude mcp list').length;
  await hub.evaluate(async () => {
    const bc = new BroadcastChannel('cadcraft-studio');
    for (let i = 0; i < 12; i++) { bc.postMessage({ v: 1, id: 'gh25-' + i, from: 'detailcraft-1', app: 'detailcraft', to: null, type: 'control.status', data: { on: true }, at: Date.now() }); await new Promise((r) => setTimeout(r, 150)); }
    await new Promise((r) => setTimeout(r, 1200));
    bc.close();
  });
  const runs = (await hub.evaluate(() => window.__runs)).filter((r) => r === 'claude mcp list').length;
  ok(before <= 1 && runs === before, `12 reports in 3 s: ${runs} run(s) of claude mcp list in all (${before} at the first look), not one per report`);

  section('SD.2: narrow window');
  await hub.setViewportSize({ width: 600, height: 800 });
  await hub.click('[data-open-settings]');
  await hub.click('[data-set-tab="studio"]');
  const narrow = await hub.$eval('[data-settings]', (d) => ({ sw: d.scrollWidth, cw: d.clientWidth, row: getComputedStyle(d.querySelector('[data-set-nav]')).flexDirection }));
  ok(narrow.row === 'row' && narrow.sw <= narrow.cw + 1, 'at 600 px the list wraps above the section and nothing runs off the side');
  if (SHOTS) await hub.screenshot({ path: path.join(SHOTS, 'settings-narrow.png') });
  await ctx.close();

  section('SD.2: the browser edition (no shell)');
  const ctx2 = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await ctx2.route((u) => u.origin !== new URL(srv.url).origin, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{"items":[]}}' }));
  const web = await ctx2.newPage();
  watch(web);
  await web.goto(srv.url);
  await ready(web);
  ok((await navNames(web)) === 'general,ai,standards', 'no account and no machines section where there is no shell');
  ok(!(await shown(web, '[data-bar-signin]')), 'no Sign in in the bar');
  await web.evaluate(() => { location.hash = '#/machines'; });
  await web.waitForTimeout(200);
  ok((await current(web)) === 'general', '#/machines falls back to General there');
  await ctx2.close();

  section('Clean');
  ok(!errors.length, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''));
} finally {
  await browser.close();
  await srv.close();
}
done();
