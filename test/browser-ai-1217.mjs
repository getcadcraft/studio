#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * browser-ai-1217.mjs — FX.1342, the hub in Chromium with the desktop shell stood in for: an account without cloud saving (sync/status
 * 403 sync_closed) reads as signed in; Connect your AI says that no open app takes assistants, and stops saying it when one does.
 *   node test/browser-ai-1217.mjs --suite out/studio-suite/v0.15 [--shots <dir>]     (this checkout's hub over that suite)
 */
import fs from 'node:fs';
import path from 'node:path';
import { serve, hubOverlay, chromium, SUITE, ok, section, done } from './lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const DIR = path.resolve(arg('--suite', SUITE('dev')));
const SHOTS = arg('--shots', null);
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const stub = () => {
  const user = { name: 'Ana Example', email: 'ana@example.test' };
  const json = (status, data, code) => ({ status, headers: {}, body: new Uint8Array(0), json: () => ({ status: status < 400 ? 'success' : 'error', data, ...(code ? { code } : {}) }) });
  let running = false;
  Object.defineProperty(window, 'cadcraftDesktop', { enumerable: true, value: Object.freeze({
    version: 1,
    info: async () => ({ shell: 'test', platform: 'darwin', suite: true, store: false, version: '0.15.0', windowId: 'main' }),
    account: Object.freeze({ status: async () => ({ state: 'signed_in', user }), open: async () => {}, signOut: async () => ({}), cancel: async () => {}, onChange: () => {} }),
    cloud: Object.freeze({ request: async (o) => {
      if (o.path === '/api/v1/sync/status') return json(403, null, 'sync_closed');
      if (o.path === '/api/v1/me') return json(200, { user: { id: 7, ...user, email_verified: true, avatar: null }, organizations: [] });
      return json(404, null);
    } }),
    control: Object.freeze({ onRequest: () => {}, server: async () => (running ? { running, url: 'http://127.0.0.1:47615/mcp', token: 'test-token' } : { running }),
      start: async () => { running = true; }, stop: async () => { running = false; }, reply: async () => {}, dropSession: async () => true, newToken: async () => {}, notice: async () => {} }),
    connect: Object.freeze({
      env: async () => ({ platform: 'darwin', home: '/Users/ana', connectFile: { path: '/Users/ana/Library/Application Support/CadCraft Studio/connect.json', exists: false } }),
      exists: async (p) => /\.claude/.test(p), read: async () => '{"mcpServers":{}}', write: async () => {}, rename: async () => {}, mkdirp: async () => {},
      which: async (c) => (c === 'claude' ? '/opt/homebrew/bin/claude' : null), run: async () => ({ code: 0, out: 'cadcraft: npx -y @getcadcraft/mcp connect - Connected' }),
    }),
  }) });
};

const srv = await serve(DIR, undefined, { overlay: hubOverlay(DIR) });
const browser = await chromium();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await ctx.addInitScript(`(${stub})();`);
await ctx.route((u) => u.origin !== new URL(srv.url).origin, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{"items":[]}}' }));
const errors = [];
const hub = await ctx.newPage();
hub.on('pageerror', (e) => errors.push(e.message));
const shot = async (n) => { if (SHOTS) await hub.screenshot({ path: path.join(SHOTS, n + '.png') }); };
try {
  await hub.goto(srv.url);
  await hub.waitForSelector('html.studio-ready');
  section('Signed in, cloud saving closed for the account');
  await hub.evaluate(() => { location.hash = '#/account'; });
  await hub.waitForTimeout(1200);
  const card = await hub.locator('[data-account-body]').innerText();
  ok(/Ana Example/.test(card) && /ana@example\.test/.test(card), 'the card names the person', card);
  ok(!(await hub.locator('[data-account-body] [data-sign-in]').count()), 'no Sign in button');
  ok(/Cloud|cloud/.test(card) && !/Community/.test(card), 'it says cloud saving is not open and claims no license', card);
  await shot('hub-account-closed');

  section('Connect your AI with no app window');
  await hub.evaluate(() => { location.hash = '#/settings'; });
  await hub.click('[data-set-sec="ai"]', { timeout: 5000 }).catch(async () => { await hub.click('[data-open-settings]'); await hub.click('[data-set-sec="ai"]'); });
  await hub.waitForSelector('[data-connectai-off="off"]', { timeout: 8000 });
  const note = await hub.locator('[data-connectai-off]').innerText();
  ok(/cannot reach Studio yet/.test(note) && /Assistants/.test(note), 'the card says it plainly, with the steps', note);
  await shot('hub-connect-off');

  section('An app window takes assistants, then closes');
  const say = (type, data) => hub.evaluate(([type, data]) => { const bc = new BroadcastChannel('cadcraft-studio'); bc.postMessage({ v: 1, id: 'm' + Math.random().toString(36).slice(2), from: 'app-cadcraft-1', app: 'cadcraft', to: null, type, data, at: Date.now() }); bc.close(); }, [type, data]);
  await say('control.status', { app: 'cadcraft', title: 'CadCraft', enabled: true, groups: ['read'], tools: 1 });
  await hub.waitForFunction(() => !document.querySelector('[data-connectai-off]'), null, { timeout: 8000 }).catch(() => {});
  ok(!(await hub.locator('[data-connectai-off]').count()), 'the note goes away');
  await say('bye', null);
  await hub.waitForSelector('[data-connectai-off]', { timeout: 8000 }).catch(() => {});
  ok(!!(await hub.locator('[data-connectai-off]').count()), 'it comes back when the last window closes');
  ok(!errors.length, 'no page errors', errors.join(' | '));
} finally { await browser.close(); srv.close(); }
done();
