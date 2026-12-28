#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * browser-team-standards.mjs — MW.986 in Chromium, with real accounts: the site's /api/v1/sync/standards on a private web server with the switch on
 * (bin/test-team-standards.php --serve makes a team owner, a member and an outsider, and removes them again). The desktop shell is stood in for by a
 * page script whose cloud.request goes to that server with the account's token, as the shell does. Each account is its own browser profile.
 *
 *   CADCRAFT_SITE=<site> node test/browser-team-standards.mjs [--suite <packed suite>] [--shots <dir>]
 * The hub comes from this checkout over the packed suite (lib.mjs hubOverlay); the standards cleaner comes from the site's lab copy.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { serve, hubOverlay, chromium, SUITE, ok, section, done } from './lib.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const DIR = path.resolve(arg('--suite', SUITE('dev')));
const SHOTS = arg('--shots', null);
const SITE = process.env.CADCRAFT_SITE;
if (!SITE) throw new Error('set CADCRAFT_SITE');
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const php = spawn('sudo', ['-u', 'www-data', 'php', path.join(SITE, 'bin/test-team-standards.php'), '--serve'], { stdio: ['pipe', 'pipe', 'inherit'] });
const fx = await new Promise((res, rej) => { let buf = ''; php.stdout.on('data', (d) => { buf += d; const line = buf.split('\n').find((l) => l.startsWith('{')); if (line) res(JSON.parse(line)); }); php.on('exit', () => rej(new Error('server did not start: ' + buf))); });
const API = `http://127.0.0.1:${fx.port}`;

const overlay = hubOverlay(DIR);
const srv = await serve(DIR, undefined, { overlay: (rel) => (rel === 'hub/ai-standards.js' ? { type: 'text/javascript', body: fs.readFileSync(path.join(SITE, 'public_html/assets/scripts/ai-standards.js')) } : overlay(rel)) });
const browser = await chromium();
const errors = [];
const down = { on: false };

async function person(key, name, email, own = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.exposeFunction('__proxy', async (o) => {
    if (down.on) throw new Error('offline');
    const r = await fetch(API + o.path, { method: o.method, headers: { Authorization: 'Bearer ' + fx[key], ...(o.contentType ? { 'Content-Type': o.contentType } : {}) }, body: o.body === null ? undefined : o.body });
    return { status: r.status, text: await r.text() };
  });
  await ctx.addInitScript(({ name: n, email: e, own: mine }) => {
    if (mine && !localStorage.getItem('cadcraft.firm-standards')) localStorage.setItem('cadcraft.firm-standards', mine);
    const user = { name: n, email: e };
    const request = async (o) => {
      const r = await window.__proxy({ method: o.method, path: o.path, contentType: o.contentType || null, body: o.body ? new TextDecoder().decode(o.body) : null });
      const body = new TextEncoder().encode(r.text);
      return { status: r.status, headers: {}, body, json: () => JSON.parse(r.text) };
    };
    Object.defineProperty(window, 'cadcraftDesktop', { enumerable: true, value: Object.freeze({
      version: 1,
      info: async () => ({ shell: 'test', platform: 'windows', suite: true, store: false, version: '0.15.0', windowId: 'main' }),
      account: Object.freeze({ status: async () => ({ state: 'signed_in', user }), open: async () => {}, signOut: async () => ({}), cancel: async () => {}, onChange: () => {} }),
      cloud: Object.freeze({ request }),
      control: Object.freeze({ server: async () => ({ running: false }), start: async () => ({}), stop: async () => {}, dropSession: async () => {}, notice: async () => 0,
        onRequest: (cb) => { window.__mcp = (message) => new Promise((res) => cb(message, { id: 'test', client: { name: 'test' } }, res)); return () => {}; } }),
    }) });
  }, { name, email, own });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(key + ': ' + e.message));
  await page.goto(srv.url);
  await page.waitForSelector('html.studio-ready');
  return page;
}
const openCard = async (p) => { await p.evaluate(() => { location.hash = '#/standards'; }); await p.waitForSelector('[data-standards]', { state: 'visible' }); await p.waitForTimeout(1500); };
const closeSettings = (p) => p.evaluate(() => document.querySelector('dialog[open]')?.close());
const text = (p, sel) => p.locator(sel).first().textContent({ timeout: 4000 }).catch(() => '');
const count = (p, sel) => p.locator(sel).count();
const assistant = (p) => p.evaluate(async () => {
  await window.__mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  const r = await window.__mcp({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'cadcraft://standards/firm' } });
  return r && r.result ? r.result.contents.map((c) => c.text).join('\n') : JSON.stringify(r);
});
const shot = async (p, n) => { if (SHOTS) { await p.locator('[data-standards]').screenshot({ path: path.join(SHOTS, n + '.png') }); } };

try {
  const example = (await import(path.join(SITE, 'public_html/assets/scripts/ai-standards.js'))).exampleStandards();
  section('the owner publishes');
  const owner = await person('owner', 'Tstd Owner', 'tstd+cadcraft-1@projectz.xyz');
  await openCard(owner);
  ok(await count(owner, '[data-team-none]') === 1, 'the team is there, nothing published yet');
  ok(await owner.locator('[data-team-publish]').isDisabled(), 'no own file yet: publish is off');
  await owner.click('[data-standards-example]'); await owner.click('[data-standards-review]'); await owner.click('[data-standards-keep]');
  await owner.click('[data-team-publish]');
  ok(/connect will read them/.test(await text(owner, '[data-team-confirm]')), 'publishing says what it does first');
  await owner.click('[data-team-yes]'); await owner.waitForSelector('[data-team-updated]');
  ok(/by Tstd Owner/.test(await text(owner, '[data-team-updated]')), 'updated <date> by <name>', await text(owner, '[data-team-updated]'));
  await shot(owner, '1-owner-published');

  section('the member reads it');
  const mine = JSON.stringify({ format: 'cadcraft-firm-standards', version: 1, firm: 'My own', conventions: [{ id: 'my-rule', text: 'My pens are blue.' }, { id: 'dim-text', text: 'MY CLASHING RULE' }] });
  const member = await person('member', 'Tstd Member', 'tstd+cadcraft-2@projectz.xyz', mine);
  await member.waitForFunction(() => localStorage.getItem('cadcraft.team-standards'), null, { timeout: 15000 });
  let a = await assistant(member);
  ok(/team tstd Studio/.test(a) && /TEXT-25/.test(a), 'at start, before the card is opened, the assistant reads the team file', a.slice(0, 200));
  ok(/My pens are blue/.test(a) && !/MY CLASHING RULE/.test(a), 'own additions kept; the team wins a clash');
  await openCard(member);
  ok(/by Tstd Owner/.test(await text(member, '[data-team-updated]')), 'the card shows who and when');
  await member.click('[data-team] details summary');
  ok(/TEXT-25/.test(await text(member, '[data-team-text]')), 'and the team rules in full');
  ok(await count(member, '[data-team-publish], [data-team-stop], [data-team-additions]') === 0, 'read only: a member has no publish, stop or setting');
  ok(/My own/.test(await text(member, '[data-standards-kept]')), 'the own file is still there');
  await shot(member, '2-member');
  await closeSettings(member);

  section('the owner edits');
  await owner.click('[data-standards-edit]');
  await owner.fill('[data-standards-text]', JSON.stringify({ ...example, revision: '2', conventions: [{ id: 'dim-text', text: 'Dimension text is 3.5 mm on every sheet.' }] }));
  await owner.click('[data-standards-review]'); await owner.click('[data-standards-keep]');
  ok(await count(owner, '[data-team-differs]') === 1, 'the card says the own rules differ from the published ones');
  await owner.uncheck('[data-team-additions]');
  await owner.click('[data-team-publish]'); await owner.click('[data-team-yes]'); await owner.waitForTimeout(2500);
  ok(await count(owner, '[data-team-differs]') === 0, 'published again');
  await openCard(member);   // opening the card reads the team file again
  await member.waitForTimeout(800);
  a = await assistant(member);
  ok(/3\.5 mm/.test(a) && !/TEXT-25/.test(a) && /revision 2/.test(a), 'the member sees the new version', a.slice(0, 300));
  ok(!/My pens are blue/.test(a) && /team's rules only/.test(await text(member, '[data-team-layer]')), 'with additions off, only the team rules, and the card says so');

  section('no connection');
  await closeSettings(member); down.on = true;
  await openCard(member);
  ok(/No connection/.test(await text(member, '[data-team-offline]')), 'the copy is labelled');
  ok(/3\.5 mm/.test(await assistant(member)), 'and still read');
  await shot(member, '3-member-offline');
  down.on = false; await closeSettings(member);

  section('an account in no team');
  const outsider = await person('outsider', 'Tstd Outsider', 'tstd+cadcraft-3@projectz.xyz');
  await openCard(outsider);
  ok(await count(outsider, '[data-standards-team]') === 0, 'no team choice at all');
  ok(!/team/i.test(await text(outsider, '[data-standards]')), 'the word team is nowhere on the card');
  await shot(outsider, '4-no-team');

  section('the owner stops sharing');
  await owner.click('[data-team-stop]'); await owner.click('[data-team-yes]'); await owner.waitForSelector('[data-team-none]');
  await openCard(member);
  a = await assistant(member);
  ok(/My pens are blue/.test(a) && !/3\.5 mm/.test(a), 'the member is back on their own file', a.slice(0, 200));
  ok(!errors.length, 'no page errors', errors.join(' | '));
} catch (e) {
  ok(false, 'the run finished', e.message);
} finally {
  await browser.close(); await srv.close();
  php.stdin.end('done\n');
  await new Promise((r) => { if (php.exitCode !== null) r(); else php.on('exit', r); });
}
done();
