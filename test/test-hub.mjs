#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// test-hub.mjs — Studio's DOM-free modules (H.5 routing + W2.13, H.11 channel, C.7/C.8 cloud client and save queue,
// the handoff record format) and the language file.   node test/test-hub.mjs [--verbose]
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO, SITE, SHELL, ok, section, done } from './lib.mjs';

const R = await import(path.join(STUDIO, 'hub/route.js'));
const C = await import(path.join(STUDIO, 'hub/channel.js'));
const Q = await import(path.join(STUDIO, 'hub/cloud.js'));

const U = await import(path.join(STUDIO, 'hub/updates.js'));

section('Routing by type (H.5, W2.13)');
const ALL = ['cadcraft', 'bimcraft', 'modelcraft', 'markupcraft', 'takeoffcraft', 'civilcraft', 'detailcraft', 'partcraft'];
ok(R.extOf('Level 1.DWG') === 'dwg' && R.extOf('C:\\Jobs\\a.b\\Plan.dxf') === 'dxf' && R.extOf('Job.takeoff.json') === 'takeoff.json' && R.extOf('x.json') === 'json' && R.extOf('README') === '' && R.extOf('.hidden') === '', 'extOf: case, folders with dots, two-part types, none');
const r1 = R.route('Plan.dwg', { apps: ALL });
ok(r1.app === 'cadcraft' && !r1.ask && r1.apps.includes('bimcraft'), '.dwg → CadCraft (others offered)');
ok(R.route('Plan.dxf', { apps: ALL }).app === 'cadcraft', '.dxf → CadCraft');
ok(R.route('Tower.ccsheets', { apps: ALL }).app === 'cadcraft', 'W2.13: .ccsheets → CadCraft');
ok(R.route('Model.ifc', { apps: ALL }).app === 'bimcraft', '.ifc → BimCraft');
ok(R.route('a.rvt', { apps: ALL }).app === 'bimcraft' && R.route('a.step', { apps: ALL }).app === 'partcraft' && R.route('s.landxml', { apps: ALL }).app === 'civilcraft' && R.route('h.obj', { apps: ALL }).app === 'modelcraft', '.rvt BimCraft, .step PartCraft, .landxml CivilCraft, .obj ModelCraft');
const pdf = R.route('Plans.pdf', { apps: ALL });
ok(pdf.ask && pdf.app === null && pdf.apps.join() === 'markupcraft,takeoffcraft', '.pdf asks: MarkupCraft or TakeoffCraft');
ok(R.route('Plans.pdf', { apps: ALL, always: { pdf: 'takeoffcraft' } }).app === 'takeoffcraft', '"always use" answers the question');
ok(R.route('Plans.pdf', { apps: ['cadcraft', 'markupcraft'] }).app === 'markupcraft', 'only one PDF app in the suite → no question');
ok(R.route('Plans.pdf', { apps: ['markupcraft'], always: { pdf: 'takeoffcraft' } }).app === 'markupcraft', 'an "always" app missing from the suite is ignored');
ok(R.route('a.dwg', { apps: ['bimcraft', 'markupcraft'] }).app === 'bimcraft', 'without CadCraft, .dwg → the next app that reads it');
ok(!R.route('notes.docx', { apps: ALL }).known && R.route('notes.docx', { apps: ALL }).app === null, 'an unknown type → known false');
const g = R.group(['a.dwg', 'b.pdf', 'c.dwg', 'd.zzz', 'e.ifc'], { apps: ALL });
ok(g.byApp.get('cadcraft').join() === '0,2' && g.ask.length === 1 && g.unknown.length === 1 && g.byApp.get('bimcraft').join() === '4', 'group(): batches per app, questions and unknowns apart');
ok(JSON.stringify(R.cleanAlways('{"pdf":"takeoffcraft","dwg":"evil","zzz":"cadcraft","ifc":"partcraft"}', ALL)) === '{"pdf":"takeoffcraft"}' && JSON.stringify(R.cleanAlways('not json')) === '{}', 'cleanAlways drops apps that cannot open the type, unknown types, junk');
ok(R.knownExtensions(['markupcraft']).includes('pdf') && R.knownExtensions(['markupcraft']).includes('jpeg') && !R.knownExtensions(['markupcraft']).includes('dwg'), 'knownExtensions for a suite');
// 0.12 (FX.624): the apps' own endings since DC.130, SolidCraft designs (ORS4.46) and SolidWorks files (ORS4.17) reach their app from the hub
ok(R.route('Kitchen.takeoffcraft', { apps: ALL }).app === 'takeoffcraft' && R.route('Road.civilcraft', { apps: ALL }).app === 'civilcraft'
  && R.route('Frame.detailcraft', { apps: ALL }).app === 'detailcraft', 'FX.624: .takeoffcraft, .civilcraft, .detailcraft → their app');
ok(R.extOf('IFC demo road.civilcraft.json') === 'civilcraft.json' && R.route('IFC demo road.civilcraft.json', { apps: ALL }).app === 'civilcraft'
  && R.route('Sample frame.detailcraft.json', { apps: ALL }).app === 'detailcraft' && R.route('Bracket.partcraft.json', { apps: ALL }).app === 'partcraft', 'FX.624: the older .<app>.json names still reach their app');
ok(['Gear.sc', 'Gear.solidcraft', 'Bracket.SLDPRT', 'Jig.sldasm'].every((n) => R.route(n, { apps: ALL }).app === 'partcraft'), 'FX.624: .sc, .solidcraft, .sldprt, .sldasm → PartCraft');
ok(R.route('notes.json', { apps: ALL }).known && R.route('notes.json', { apps: ALL }).ask, 'a plain .json several apps open is asked about');
{ const j = R.route('230-IMG_4567.jpeg', { apps: ALL }); ok(j.known && j.apps[0] === 'markupcraft' && j.ask, '.jpeg is known: MarkupCraft first, the hub asks'); }
{ const G = (await import(path.join(STUDIO, 'hub/routes.gen.js'))).GENERATED; const F = JSON.parse(fs.readFileSync(path.join(STUDIO, '../getcadcraft.com/public_html/core/data/formats.json'), 'utf8')).formats;
  const lost = []; for (const f of F) for (const e of f.ext) if (Object.values(f.apps || {}).some((v) => v.open) && !R.route('x' + e, { apps: ALL }).known) lost.push(e);
  ok(!lost.length && G.jpeg, 'every extension /formats lists as opened is routed' + (lost.length ? ': ' + lost.join(' ') : '')); }
ok(['stl', 'step', 'stp', 'craft', 'sc', 'solidcraft', 'sldprt', 'sldasm', '3mf'].every((e) => R.knownExtensions(['partcraft']).includes(e)), 'the Open dialog filter of a PartCraft-only suite names the new types');
{ const L = R.typeList(ALL); ok(L.length > 150 && L.every((r, i) => i === 0 || L[i - 1].ext <= r.ext) && L.find((r) => r.ext === 'jpeg').apps.length > 1, 'typeList: every type, sorted, apps per type');
  ok(R.cleanAlways({ jpeg: 'markupcraft', jpg: 'cadcraft', pdf: 'cadcraft' }, ALL).jpeg === 'markupcraft' && !R.cleanAlways({ pdf: 'cadcraft' }, ALL).pdf, '"always use" accepts any routed type, only for an app that opens it'); }
// Every-three-days format check (formats-feed.js)
{
  const FF = await import(path.join(STUDIO, 'hub/formats-feed.js'));
  const mem = (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; })();
  let calls = 0, t0 = 1e12; const applied = [];
  const fetchOk = async () => { calls++; return { ok: true, json: async () => ({ data: { version: '9.9', routes: { zzz: ['partcraft'], '../bad': ['cadcraft'], pdf: ['cadcraft'], qqq: ['nopeapp'] } } }) }; };
  const ff = FF.formatsFeed({ fetch: fetchOk, storage: mem, now: () => t0, apps: ALL, apply: (m) => applied.push(m) });
  let r = await ff.check(); ok(r.asked && r.ok && calls === 1 && applied[0].zzz && !applied[0]['../bad'] && !applied[0].qqq, 'format check: asks, keeps only well-formed extensions and this suite\'s apps');
  r = await ff.check(); ok(!r.asked && calls === 1, 'format check: not again within three days');
  t0 += FF.EVERY_MS + 1; r = await ff.check(); ok(r.asked && calls === 2, 'format check: asks again after three days');
  t0 += FF.EVERY_MS + 1; const bad = FF.formatsFeed({ fetch: async () => { throw new Error('offline'); }, storage: mem, now: () => t0, apps: ALL, apply: () => {} });
  r = await bad.check(); ok(r.asked && !r.ok && JSON.parse(mem.getItem('cadcraft.studio.formats')).routes.zzz, 'format check: offline keeps the last good list');
  R.setLearned({ zzz: ['partcraft'], pdf: ['cadcraft'], multi: ['cadcraft', 'bimcraft'] });
  ok(R.route('a.zzz', { apps: ALL }).app === 'partcraft' && R.route('a.multi', { apps: ALL }).ask && R.route('a.pdf', { apps: ALL }).apps.includes('markupcraft') && !R.route('a.pdf', { apps: ALL }).apps.includes('cadcraft'), 'a learned extension routes; a built-in one is never overridden');
  R.setLearned({});
}

// Every type the desktop installer associates is routed (the desktop shell's apps.json; CADCRAFT_SHELL, else skipped).
if (SHELL) {
  const deskApps = JSON.parse(fs.readFileSync(path.join(SHELL, 'apps.json'), 'utf8'));
  const unrouted = [];
  for (const [slug, d] of Object.entries(deskApps)) if (!slug.startsWith('_')) for (const e of [...d.files.own, ...d.files.polite, ...d.files.openWith]) if (!R.ROUTES[e] || !R.ROUTES[e].apps.includes(slug)) unrouted.push(slug + ':' + e);
  ok(!unrouted.length, 'every file type the desktop installers register reaches its app' + (unrouted.length ? ': ' + unrouted.join(', ') : ''));
} else console.log('  (CADCRAFT_SHELL not set: the desktop file-type check is skipped)');

section('The window channel (H.11)');
{
  // An in-memory BroadcastChannel shared by "windows".
  const subs = new Set();
  class FakeBC { constructor() { subs.add(this); } postMessage(m) { const c = structuredClone(m); for (const s of subs) if (s !== this) queueMicrotask(() => s.onmessage && s.onmessage({ data: c })); } close() { subs.delete(this); } }
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
  const s1 = mem();
  const id1 = C.windowId('cadcraft', { storage: s1 });
  ok(/^cadcraft-[a-z0-9]+$/.test(id1) && C.windowId('cadcraft', { storage: s1 }) === id1, 'window id: per app, kept across reloads of the tab');
  ok(C.windowId('cadcraft', { storage: s1, desktopId: 'app-cadcraft-2' }) === 'app-cadcraft-2', 'the desktop shell\'s window id wins');
  const hub = C.openChannel({ app: 'studio', id: 'main', title: 'Studio', BC: FakeBC });
  const got = [];
  hub.on('hello', (d, e) => got.push(['hello', e.from, e.app]));
  const cad = C.openChannel({ app: 'cadcraft', id: 'cadcraft-x1', title: 'Plan.dwg — CadCraft', BC: FakeBC });
  const mk = C.openChannel({ app: 'markupcraft', id: 'markupcraft-y2', BC: FakeBC });
  await new Promise((r) => setTimeout(r, 5));
  ok(got.length === 2 && got[0][1] === 'cadcraft-x1' && got[0][2] === 'cadcraft', 'a new window says hello with its id and app');
  const peers = await hub.peers(30);
  ok(peers.length === 2 && peers.find((p) => p.id === 'cadcraft-x1').title === 'Plan.dwg — CadCraft', 'peers(): every window answers with its title');
  const toCad = [], toMk = [];
  cad.on('window.focus', (d, e) => toCad.push(e.from));
  mk.on('window.focus', () => toMk.push(1));
  hub.post('window.focus', null, 'cadcraft-x1');
  await new Promise((r) => setTimeout(r, 5));
  ok(toCad.join() === 'main' && !toMk.length, 'a message to one window reaches only it');
  const all = [];
  cad.on('theme.changed', (d) => all.push(d.space)); mk.on('theme.changed', (d) => all.push(d.space));
  hub.post('theme.changed', { space: 'model' });
  await new Promise((r) => setTimeout(r, 5));
  ok(all.join() === 'model,model', 'a message to everyone reaches every window, not the sender');
  ok(C.cleanEnvelope({ v: 1, id: 'x', from: 'Bad Id!', type: 'a', at: 1 }) === null && C.cleanEnvelope({ v: 2, id: 'x', from: 'a', type: 'a' }) === null && C.cleanEnvelope({ v: 1, id: 'x', from: 'a', type: '<script>' }) === null, 'malformed envelopes are dropped');
  let threw = false; try { hub.post('Not A Type'); } catch { threw = true; }
  ok(threw, 'post() refuses a malformed type');
  const bye = [];
  hub.on('bye', (d, e) => bye.push(e.from));
  mk.close();
  await new Promise((r) => setTimeout(r, 5));
  ok(bye.join() === 'markupcraft-y2', 'close() says bye');
  const lone = C.openChannel({ app: 'x', id: 'x-1', BC: null, storage: null, win: null });
  ok(lone.kind === 'none' && (await lone.peers(5)).length === 0, 'no transport: a lone window, no errors');
  hub.close(); cad.close();
}

section('Cloud client and the save queue (C.7, C.8)');
{
  const enc = (o) => new TextEncoder().encode(JSON.stringify(o));
  const reply = (status, json, headers = {}) => ({ status, headers, body: json instanceof Uint8Array ? json : enc(json), json: () => JSON.parse(new TextDecoder().decode(json instanceof Uint8Array ? json : enc(json))) });
  const server = { saves: [], mode: 'ok', calls: [] };
  const request = async (o) => {
    server.calls.push(o.method + ' ' + o.path);
    if (server.mode === 'offline') throw Object.assign(new Error('net'), { code: 'error' });
    if (server.mode === 'revoked') return reply(401, { status: 'error', error: 'Signed out', code: 'token_revoked' });
    if (o.path === '/api/v1/sync/status') return reply(200, { status: 'success', data: { user: { id: 1, name: 'Ana', email: 'a@x.test', email_verified: true },
      workspaces: [{ uuid: '11111111-1111-4111-8111-111111111111', name: "Ana's workspace", kind: 'personal', role: 'owner', apps: [], cloud_open: false, storage: null },
        { uuid: '22222222-2222-4222-8222-222222222222', name: 'Studio Nord', kind: 'team', role: 'member', apps: ['cadcraft'], cloud_open: true, storage: { used_bytes: 5e11, quota_bytes: 1e12, used_label: '0.5 TB', quota_label: '1 TB' } }] } });
    if (o.path.startsWith('/api/v1/sync/drawings?')) return reply(200, { status: 'success', data: { drawings: [{ uuid: '33333333-3333-4333-8333-333333333333', name: 'Plan', app: 'cadcraft', version: { no: 2 } }], server_time: 't' } });
    if (o.path.startsWith('/api/v1/sync/open?')) {
      const bytes = new Uint8Array([1, 2, 3]);
      const sha = server.badSha ? '00' : await Q.sha256Hex(bytes);
      return { status: 200, headers: { 'x-cadcraft-version': '2', 'x-cadcraft-sha256': sha }, body: bytes, json: () => { throw new Error('binary'); } };
    }
    if (o.path.startsWith('/api/v1/sync/save?')) {
      const q = new URLSearchParams(o.path.split('?')[1]);
      server.saves.push(Object.fromEntries(q));
      if (server.mode === 'conflict') return reply(409, { status: 'error', error: 'newer', code: 'conflict', drawing: { uuid: 'd', project: '44444444-4444-4444-8444-444444444444' }, current: { no: 3 } });
      if (server.mode === 'throttled') return reply(429, { status: 'error', code: 'throttled' }, { 'retry-after': '60' });
      if (server.mode === 'quota') return reply(507, { status: 'error', code: 'over_quota', error: 'full' });
      return reply(201, { status: 'success', data: { version: { no: 3 } } });
    }
    return reply(404, { status: 'error', code: 'not_found' });
  };
  const client = Q.cloudClient({ request });
  const st = await client.status();
  const m = Q.cardModel(st);
  ok(m.user.name === 'Ana' && m.workspace.name === 'Studio Nord' && m.workspace.open && m.workspace.used === '0.5 TB' && m.workspace.fraction === 0.5, 'card: the first workspace with cloud open, storage used/quota from the server\'s words');
  ok(Q.cardModel(st, { workspace: '11111111-1111-4111-8111-111111111111' }).workspace.open === false && m.workspaces.length === 2, 'card: a chosen workspace; every workspace listed');
  ok(Q.cardModel(null) === null && Q.cardModel({}) === null, 'card: nothing without a user');
  {
    // SI.6: a team's page slug from /api/v1/me when sync/status has none; never an unsafe one; a personal workspace has none.
    const nord = st.workspaces.find((w) => w.name === 'Studio Nord');
    const bare = { ...st, workspaces: st.workspaces.map((w) => ({ ...w, slug: undefined })) };
    const me = { organizations: [{ uuid: nord.uuid, kind: nord.kind, slug: 'studio-nord' }] };
    ok(Q.cardModel(bare, { workspace: nord.uuid, me }).workspace.slug === 'studio-nord', 'card: the team slug from /api/v1/me (sync/status has none)');
    ok(Q.cardModel(bare, { workspace: nord.uuid }).workspace.slug === null, 'card: no /me → no slug (links fall back to /account)');
    ok(Q.cardModel(bare, { workspace: nord.uuid, me }).teams.some((x) => x.slug === 'studio-nord') && Q.cardModel(st).teams.every((x) => x.uuid), 'card: the account\'s teams listed with their slugs (0.12: the Teams button goes to the one team, the account page for several, a new team for none)');
    ok(Q.cardModel(bare, { workspace: nord.uuid, me: { organizations: [{ uuid: nord.uuid, slug: '../admin' }] } }).workspace.slug === null, 'card: a slug that isn\'t [a-z0-9-] is ignored');
  }
  ok((await client.drawings('22222222-2222-4222-8222-222222222222')).drawings[0].name === 'Plan', 'drawings of a workspace');
  let bad = null; try { await client.drawings('../me'); } catch (e) { bad = e.code; }
  ok(bad === 'invalid', 'a workspace id that is not a UUID never reaches the server');
  const o1 = await client.open('33333333-3333-4333-8333-333333333333');
  ok(o1.bytes.length === 3 && o1.version === 2, 'open: bytes + version');
  server.badSha = true;
  bad = null; try { await client.open('33333333-3333-4333-8333-333333333333'); } catch (e) { bad = e.code; }
  ok(bad === 'checksum', 'open: a SHA-256 that does not match is refused');
  server.badSha = false;
  server.mode = 'revoked';
  bad = null; try { await client.status(); } catch (e) { bad = e.code; }
  ok(bad === 'token_revoked' && Q.SIGN_IN_AGAIN.has(bad), '401 token_revoked → "sign in again"');
  server.mode = 'offline';
  bad = null; try { await client.status(); } catch (e) { bad = e.code; }
  ok(bad === 'offline', 'no connection → offline');

  let t = 1000;
  const events = [];
  const q = new Q.SyncQueue({ client, store: Q.queueStore(null), now: () => t, onChange: (s, ev) => ev && events.push(ev.type) });
  const a = await q.enqueue({ drawing: '33333333-3333-4333-8333-333333333333', app: 'cadcraft', name: 'Plan.dwg', base: 2, bytes: new Uint8Array([9, 9]) });
  ok(a.saveId && a.sha256 && (await q.summary()).waiting === 1, 'enqueue: a save_id and the bytes\' SHA-256, waiting');
  server.mode = 'offline';
  await q.flush();
  ok((await q.summary()).waiting === 1 && events.at(-1) === 'retry', 'offline: the save stays, a retry is planned');
  server.mode = 'ok';
  await q.flush();
  ok((await q.summary()).waiting === 1, 'before the retry time nothing is sent');
  t += 10000;
  const saveIdBefore = a.saveId;
  await q.flush();
  ok((await q.summary()).total === 0 && server.saves.at(-1).save_id === saveIdBefore && server.saves.at(-1).base === '2' && server.saves.at(-1).source === 'desktop-app', 'the connection returns: sent once, with the same save_id (the server answers "replayed" to a repeat), base and source');
  ok(server.saves.length === 1, 'the offline attempt never reached the server');
  server.mode = 'conflict';
  const c = await q.enqueue({ drawing: '33333333-3333-4333-8333-333333333333', app: 'cadcraft', name: 'Plan.dwg', base: 2, bytes: new Uint8Array([1]) });
  await q.flush();
  const cl = await q.list();
  ok(cl.length === 1 && cl[0].state === 'conflict' && cl[0].result.drawing.project && cl[0].bytes.length === 1, '409: kept as a conflict with the newer version\'s facts, bytes kept, nothing overwritten');
  await q.flush();
  ok(server.saves.length === 2, 'a conflict is never re-sent by itself');
  await q.remove(c.id);
  server.mode = 'revoked';
  await q.enqueue({ project: '44444444-4444-4444-8444-444444444444', app: 'cadcraft', name: 'New.dwg', bytes: new Uint8Array([2]) });
  await q.flush();
  ok(q.paused === 'signin' && (await q.summary()).waiting === 1 && events.includes('signin'), 'signed out on the website: the queue pauses, the save waits');
  server.mode = 'ok';
  await q.flush();
  ok((await q.summary()).waiting === 1, 'paused: nothing is sent until sign-in');
  q.resume();
  await q.flush();
  ok((await q.summary()).total === 0 && server.saves.at(-1).project && server.saves.at(-1).name === 'New.dwg' && server.saves.at(-1).base === '0', 'signed in again: a new drawing is created (project + app + name, base 0)');
  server.mode = 'quota';
  await q.enqueue({ drawing: '33333333-3333-4333-8333-333333333333', app: 'cadcraft', name: 'Big.dwg', base: 3, bytes: new Uint8Array([3]) });
  await q.flush();
  ok((await q.list())[0].state === 'failed' && (await q.list())[0].error === 'over_quota', '507: failed with the reason, kept (never lost)');
  let typeErr = false; try { await q.enqueue({ app: 'cadcraft', name: 'x', bytes: new Uint8Array() }); } catch { typeErr = true; }
  ok(typeErr, 'a save names a drawing, or a project + app + name');
}

section('SD.1: website pages open signed in as Studio\'s account (a one-time address from the site)');
{
  const asked = [];
  let answer = { status: 200, data: { url: 'https://getcadcraft.com/continue/' + 'a'.repeat(43), expires_in: 60 } };
  const request = async (o) => { asked.push({ method: o.method, path: o.path, body: o.body ? new TextDecoder().decode(o.body) : null, type: o.contentType });
    const a = answer; return { status: a.status, headers: {}, body: new Uint8Array(0), json: () => (a.status < 400 ? { status: 'success', data: a.data } : { status: 'error', code: a.code || 'not_found' }) }; };
  const c = Q.cloudClient({ request }, { site: 'https://getcadcraft.com' });
  ok((await c.webLink('/account')) === 'https://getcadcraft.com/continue/' + 'a'.repeat(43), 'an address on the site\'s /continue/<token> is used');
  ok(asked[0].method === 'POST' && asked[0].path === '/api/v1/me/web-link' && asked[0].body === '{"path":"/account"}' && asked[0].type === 'application/json', 'asked as POST /api/v1/me/web-link {"path":"/account"} (JSON, through Studio\'s own sign-in)');
  ok(['/account', '/account/add-app', '/account/license', '/teams/new', '/teams/ana-studio', '/teams/ana-studio/licenses'].every((p) => Q.WEB_LINK_PATHS.test(p)), 'the account card\'s six pages may be asked for');
  let refused = 0;
  for (const p of ['/admin', '/account/security', '/teams/x/members', '/teams/../admin', 'https://evil.test/account', '/account?x=1', '/account#x', '', '/teams/A']) { try { await c.webLink(p); } catch (e) { if (e.code === 'invalid') refused++; } }
  ok(refused === 9 && asked.length === 1, 'any other page is refused before anything is asked (admin, security, members, .., another site, query, fragment)');
  const bad = ['http://getcadcraft.com/continue/' + 'a'.repeat(43), 'https://evil.test/continue/' + 'a'.repeat(43), 'https://getcadcraft.com/login', 'https://getcadcraft.com/continue/short',
    'https://getcadcraft.com/continue/' + 'a'.repeat(43) + '?return=//evil.test', 'https://user:pw@getcadcraft.com/continue/' + 'a'.repeat(43), 'javascript:alert(1)', ''];
  ok(bad.every((u) => Q.webLinkUrl({ url: u }, 'https://getcadcraft.com') === null) && Q.webLinkUrl(null, 'https://getcadcraft.com') === null, 'an answer that is not https://getcadcraft.com/continue/<token> is not opened');
  answer = { status: 404, code: 'not_found' };
  let gone = null;
  try { await c.webLink('/account'); } catch (e) { gone = e.code; }
  ok(gone === 'not_found', 'a site without the endpoint answers 404: the hub opens the plain page (hub.js openSiteSignedIn)');
  const hubSrc = fs.readFileSync(path.join(STUDIO, 'hub/hub.js'), 'utf8');
  ok(/client\.webLink\(p\)\) \|\| url/.test(hubSrc) && /catch \{ \/\* offline, not offered/.test(hubSrc), 'hub.js falls back to the page itself on any failure');
  if (SHELL) {
    const rs = fs.readFileSync(path.join(SHELL, 'src-tauri/src/account.rs'), 'utf8');
    ok(/fn hub_only_path/.test(rs) && /"\/api\/v1\/me\/web-link"/.test(rs) && /hub_only_allowed\(&path, &method, suite\.on, window\.label\(\)\)/.test(rs) && /label == "main"/.test(rs), 'account.rs: /api/v1/me/web-link is let by for the hub window only');
  }
}

section('Handoff record (the hub writes what the apps read)');
if (!SITE) console.log('  (CADCRAFT_SITE not set: the comparison with the apps\' handoff.js is skipped)');
else {
  const hub = fs.readFileSync(path.join(STUDIO, 'hub/handoff.js'), 'utf8');
  const app = fs.readFileSync(path.join(SITE, 'public_html/assets/apps/bimcraft/dev/handoff.js'), 'utf8');
  const v = (s, re) => (s.match(re) || [])[1];
  ok(v(hub, /const DB = '([^']+)'/) === v(app, /const DB = '([^']+)'/) && v(hub, /const STORE = '([^']+)'/) === v(app, /const STORE = '([^']+)'/), 'same database and store as bimcraft/dev/handoff.js');
  ok(/s\.put\(\{ file, name: file\.name, from: String\(from \|\| ''\), at: Date\.now\(\) \}, id/.test(hub) && /s\.put\(\{ file, name: file\.name, from: String\(from \|\| ''\), at: Date\.now\(\)(, meta: cleanMeta\(meta\))? \}, id\.toLowerCase\(\)\)/.test(app), 'same record {file, name, from, at} under the lower-case id');
  ok(/MAX_AGE_MS = 10 \* 60 \* 1000/.test(hub) && /MAX_AGE_MS = 10 \* 60 \* 1000/.test(app), 'same expiry (10 minutes)');
}

section('News from getcadcraft.com (SI.5)');
{
  const N = await import(path.join(STUDIO, 'hub/news.js'));
  ok(N.newer('0.5', '0.4.1') && N.newer('0.4.1', '0.4') && !N.newer('0.4', '0.4.0') && !N.newer('0.4', '0.5') && !N.newer('0.5', 'dev') && !N.newer('junk', '0.1'), 'newer(): x.y[.z], a dev build is never compared');
  const items = N.cleanItems([
    { kind: 'news', title: 'CadCraft 0.5', summary: 'Live\u0000 sessions', app: null, published_at: '2026-10-20T10:00:00Z', url: 'https://getcadcraft.com/news/cadcraft-0-5' },
    { kind: 'tutorial', title: 'Share live', summary: 'x'.repeat(900), app: 'cadcraft', published_at: '2026-10-21T10:00:00Z', url: 'https://getcadcraft.com/tutorials/cadcraft/live' },
    { kind: 'news', title: 'Evil', published_at: '2026-10-22T00:00:00Z', url: 'javascript:alert(1)' },
    { kind: 'news', title: 'Elsewhere', published_at: '2026-10-22T00:00:00Z', url: 'https://evil.example/news' },
    { kind: 'news', title: '', published_at: '2026-10-22T00:00:00Z', url: 'https://getcadcraft.com/news/x' },
    { kind: 'news', title: 'No date', url: 'https://getcadcraft.com/news/y' }, null, 'junk',
    { kind: 'odd', title: 'Odd app', app: 'ninthcraft', published_at: '2026-10-01T00:00:00Z', url: 'https://getcadcraft.com/news/z' },
  ]);
  ok(items.map((i) => i.title).join('|') === 'Share live|CadCraft 0.5|Odd app', 'only site links with a title and a date, newest first');
  ok(items[0].kind === 'tutorial' && items[0].app === 'cadcraft' && items[0].summary.length === 400 && items[1].summary === 'Live sessions' && items[2].kind === 'news' && items[2].app === null, 'kinds, apps, summaries cleaned and capped');
  ok(N.cleanLatest({ downloads: { version: '0.4', url: 'https://getcadcraft.com/download', studio: { version: '0.4.1' } } }).version === '0.4.1' && N.cleanLatest({ downloads: { version: '0.5' } }).url === 'https://getcadcraft.com/download' && N.cleanLatest({}) === null && N.cleanLatest({ downloads: { version: '<b>' } }) === null, 'the newest release from the catalog (Studio\'s first)');
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
  let now = Date.parse('2026-10-22T12:00:00Z'), calls = [], down = false;
  const fetch = async (url, o) => {
    calls.push([url, o && o.credentials]);
    if (down) throw new TypeError('Failed to fetch');
    const body = url.includes('/news') ? { data: { items: [{ kind: 'news', title: 'CadCraft 0.5', summary: 's', published_at: '2026-10-20T10:00:00Z', url: 'https://getcadcraft.com/news/cadcraft-0-5' }] } } : { data: { downloads: { version: '0.5', url: 'https://getcadcraft.com/download' } } };
    return { ok: true, status: 200, json: async () => body };
  };
  const st = mem();
  const f = N.newsFeed({ fetch, storage: st, now: () => now });
  ok(f.cached().items.length === 0 && f.cached().at === 0, 'nothing kept before the first fetch');
  const a = await f.load();
  ok(a.items.length === 1 && a.latest.version === '0.5' && !a.offline && calls.length === 2, 'the first open asks the site: news + catalog');
  ok(calls.every(([u, cr]) => u.startsWith('https://getcadcraft.com/api/v1/') && cr === 'omit') && !calls.some(([u]) => /app=|since=|name|email/.test(u)), 'anonymous: no cookies, nothing about the person in the request');
  now += 3600000;
  await f.load();
  ok(calls.length === 2, 'within a day: from the kept copy, no request');
  now += N.DAY;
  down = true;
  const b = await f.load();
  ok(calls.length === 4 && b.offline && b.items.length === 1 && b.items[0].title === 'CadCraft 0.5', 'a day later offline: the kept copy, marked offline');
  ok(N.newsFeed({ fetch, storage: st, now: () => now }).cached().items[0].url === 'https://getcadcraft.com/news/cadcraft-0-5', 'kept across restarts');
  down = false;
  await f.load({ force: true });
  ok(calls.length === 6, 'force asks again');
  f.forget();
  ok(f.cached().items.length === 0, 'turning news off forgets the copy');
  // Dismissing What's new (owner, 2026-10-15): remembered by what was newest, back only when something is newer.
  {
    const ds = mem();
    let t0 = Date.parse('2026-10-22T12:00:00Z');
    const d = N.newsDismissal({ storage: ds, now: () => t0 });
    const seen = { items: [{ date: Date.parse('2026-10-20T10:00:00Z') }], latest: { version: '0.5' } };
    ok(!d.hidden(seen, 'b1') && d.get() === null, 'not dismissed: shown');
    d.dismiss(seen, 'b1');
    ok(d.hidden(seen, 'b1') && d.get().version === '0.5' && d.get().at === t0, 'dismissed: hidden, remembered with when and the newest release');
    ok(N.newsDismissal({ storage: ds }).hidden(seen, 'b1'), 'still hidden after a restart');
    ok(d.hidden({ items: [{ date: Date.parse('2026-10-21T10:00:00Z') }], latest: { version: '0.5' } }, 'b1'), 'a post published before the dismissal does not bring it back (even one not seen yet)');
    ok(!d.hidden({ items: [...seen.items, { date: t0 + 60000 }], latest: { version: '0.5' } }, 'b1'), 'a post published after it: back');
    ok(!d.hidden({ items: seen.items, latest: { version: '0.5.1' } }, 'b1') && d.hidden({ items: seen.items, latest: { version: '0.4' } }, 'b1'), 'a newer release: back (an older one is not newer)');
    ok(!d.hidden(seen, 'b2'), 'another build (new release notes): back');
    t0 = Date.parse('2026-10-22T12:00:00Z');
    const ahead = { items: [{ date: t0 + 3 * 86400000 }], latest: null };
    d.dismiss(ahead, 'b1');
    ok(d.hidden(ahead, 'b1') && !d.hidden({ items: [{ date: t0 + 4 * 86400000 }], latest: null }, 'b1'), 'a post dated ahead of this computer\'s clock: dismissing still holds; a later one brings it back');
    d.dismiss(seen, 'b1');
    ok(d.hidden({ items: [], latest: null }, 'b1'), 'news off or offline with nothing kept: stays away');
    ds.setItem('cadcraft.studio.news.dismissed', '{"at":"soon"}');
    ok(!d.hidden(seen, 'b1') && d.get() === null, 'a damaged mark counts as not dismissed');
    d.dismiss(seen, 'b1'); d.clear();
    ok(!d.hidden(seen, 'b1') && d.get() === null, 'clear(): shown again');
  }
  const hubSrc = fs.readFileSync(path.join(STUDIO, 'hub/hub.js'), 'utf8');
  ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(hubSrc), 'the hub never builds HTML from strings (news text goes in through el())');
}

section('The sync sign outside the page (0.11 SCF.9)');
{
  const sg = (sum, o) => Q.syncSign(sum, o);
  ok(sg({ waiting: 0 }, { signedIn: true }).state === 'synced' && sg({}, { signedIn: false }).state === 'off', 'all saved = synced; signed out with nothing waiting = off');
  ok(JSON.stringify(sg({ waiting: 2 }, { signedIn: true, online: true })) === '{"state":"saving","waiting":2,"problems":0}' && sg({ waiting: 2 }, { signedIn: true, online: false }).state === 'offline', 'saves on their way, or waiting offline');
  ok(sg({ waiting: 1, paused: 'signin' }, { signedIn: true }).state === 'signin' && sg({ waiting: 3 }, { signedIn: false }).state === 'signin', 'the sign-in ended with saves waiting: sign in');
  ok(sg({ waiting: 1, conflict: 1, failed: 1 }, { signedIn: true }).state === 'problem' && sg({ conflict: 1, failed: 1 }, { signedIn: true }).problems === 2, 'a conflict or a refused save wins, with how many');
  const hub = fs.readFileSync(path.join(STUDIO, 'hub/hub.js'), 'utf8');
  ok(/reportSync\(q\);/.test(hub) && /desk\.sync\.state\(sign\)/.test(hub), 'the account card reports it to the shell each time it is drawn (only when it changed)');
}

section('Language file');
{
  const en = JSON.parse(fs.readFileSync(path.join(STUDIO, 'hub/lang/en.json'), 'utf8'));
  // window.js (packed into every app page) looks its window.* words up with T().
  const src = ['hub.js', 'index.html', 'window.js', 'window-drag.js', 'connect-ai.js', 'hosted.js', 'machines-ui.js', 'standards-card.js', 'activity-card.js', 'ask-key-card.js'].map((f) => fs.readFileSync(path.join(STUDIO, 'hub', f), 'utf8')).join('\n');
  // Studio Live's words (hub/live/*.js, window.live.* and live.join.*) are checked by test-live.mjs.
  const liveKey = (k) => k.startsWith('window.live.') || k.startsWith('live.join.');
  const used = new Set([...src.matchAll(/\b(?:[tT]|word)\('([a-z0-9.]+)'[,)]/g), ...src.matchAll(/\? '([a-z0-9]+\.[a-z0-9.]+)' : '([a-z0-9.]+)'/g), ...src.matchAll(/data-t(?:-title|-label)?="([a-z0-9.]+)"/g)].flatMap((m) => m.slice(1).filter(Boolean)));
  for (const k of ['open', 'start', 'recent', 'windows', 'live', 'account', 'assistants', 'headless', 'offline', 'updates']) { used.add(`help.${k}.title`); used.add(`help.${k}.body`); }
  for (const k of U.KEYS) used.add(k);   // updates.js answers with these (the hub words them)
  for (const k of Object.keys(en)) if (/^(askkey\.provider|activity\.kind|activity\.export)\./.test(k)) used.add(k);   // words built from a name in ask-key-card.js / activity-card.js
  for (const k of Object.keys(en)) if (/^(hosted\.state|hosted\.level|window\.machines\.device)\./.test(k)) used.add(k);   // words built from a name in hosted.js / machines-ui.js
  for (const k of ['edition.browser', 'edition.desktop', 'noscript', 'studio.short', 'window.hub', 'window.hub.title']) used.add(k);
  const missing = [...used].filter((k) => !liveKey(k) && !(k in en));
  ok(!missing.length, 'every key the hub uses exists' + (missing.length ? ': ' + missing.join(', ') : ''));
  const unused = Object.keys(en).filter((k) => !k.startsWith('@') && !used.has(k) && !liveKey(k));
  ok(!unused.length, 'no unused keys' + (unused.length ? ': ' + unused.join(', ') : ''));
  const text = Object.entries(en).filter(([k]) => !k.startsWith('@')).map(([, v]) => (typeof v === 'string' ? v : Object.values(v).join(' '))).join('\n');
  ok(!/\bcrafts\b/i.test(text) && !/→/.test(text) && !/\bnine\b/i.test(text), 'copy rules: never "crafts", no arrows, never "nine"');
  ok(!/AutoCAD|Revit|SketchUp|Bluebeam|PlanSwift|Tekla|SolidWorks|Civil 3D/.test(text), 'no other companies\' product names');
  const name = en['studio.name'];
  const hardcoded = ['hub.js', 'route.js', 'channel.js', 'cloud.js', 'window.js', 'handoff.js'].filter((f) => fs.readFileSync(path.join(STUDIO, 'hub', f), 'utf8').split('\n').some((l) => l.includes("'" + name + "'") || l.includes('"' + name + '"')));
  ok(!hardcoded.length, 'the working name lives only in the language file (decision 13)' + (hardcoded.length ? ': ' + hardcoded.join(', ') : ''));
}

section('SPDX');
{
  const files = ['hub', 'hub/live', 'pack', 'test'].flatMap((d) => fs.readdirSync(path.join(STUDIO, d)).filter((f) => /\.(m?js|css|php|html)$/.test(f)).map((f) => path.join(d, f)));
  const missing = files.filter((f) => !/SPDX-License-Identifier: Apache-2\.0/.test(fs.readFileSync(path.join(STUDIO, f), 'utf8').slice(0, 400)));
  ok(!missing.length, `every source file carries the Apache-2.0 SPDX line (${files.length})` + (missing.length ? ': ' + missing.join(', ') : ''));
}

section('The update check says what happened (0.7 D7.54)');
ok(U.updateOutcome('current').key === 'updates.current' && U.updateOutcome('declined').key === 'updates.declined' && U.updateOutcome('busy').key === 'updates.busy', 'a plain-string answer from the shell has its own words (the hub used to read .message off it)');
ok(U.updateOutcome('off').key === 'updates.none' && U.updateOutcome(null).key === 'updates.done' && U.updateOutcome({ message: 'x' }).key === 'updates.done', 'off, nothing, or an unknown shape → "Done", never a crash');
const code = (c) => U.updateOutcome(null, Object.assign(new Error('x'), { code: c }));
ok(code('no_build').key === 'updates.err.no_build' && code('no_build').kind === 'info', 'a release with no file for this system says so (info, not an error)');
ok(['network', 'feed', 'signature', 'install'].every((c) => code(c).key === 'updates.err.' + c && code(c).kind === 'error'), 'network, feed, signature and install each have their own sentence');
ok(U.updateOutcome(null, new Error('boom')).key === 'updates.failed' && U.updateOutcome(null, 'weird').key === 'updates.failed', 'an unknown failure keeps the generic sentence');
// 0.14 FX.1022 / FX.1023: download progress words and a failed check's status and reason
ok(U.errorDetail(Object.assign(new Error('feed: HTTP 400 bad_edition'), { code: 'feed' })) === 'HTTP 400 bad_edition' && U.errorDetail(new Error('boom')) === '' && U.errorDetail(null) === '', 'a failure keeps the text after its code (HTTP 400 bad_edition)');
ok(U.updateOutcome(null, Object.assign(new Error('feed: HTTP 400 bad_edition'), { code: 'feed' })).detail === 'HTTP 400 bad_edition' && U.updateOutcome('current').detail === undefined, 'updateOutcome carries the detail of a failure only');
{
  const d = U.progressView({ phase: 'downloading', got: 412300000, total: 948000000, percent: 43 });
  ok(d.key === 'updates.progress' && d.vars.got === '412.3 MB' && d.vars.total === '948.0 MB' && d.vars.percent === '43' && d.percent === 43 && !d.installing, 'download progress: bytes of the total and a percent');
  const u = U.progressView({ phase: 'downloading', got: 5000000, total: 0, percent: 0 });
  ok(u.key === 'updates.progress.unknown' && u.percent === null && u.vars.got === '5.0 MB', 'no total: only the bytes, no bar value');
  const i = U.progressView({ phase: 'installing', got: 948000000, total: 948000000, percent: 100 });
  ok(i.key === 'updates.installing' && i.installing && i.percent === 100 && U.progressView(null) === null && U.progressView({ phase: 'x' }) === null, 'installing: the restart notice; nothing downloading: null');
}
{
  const base = { available: true, auto: true, autoAllowed: true, source: 'feed', edition: 'installer', version: '0.12.1', platform: 'windows', busy: false };
  const f = U.updatesView({ ...base, last: { at: 1, outcome: 'feed', latest: '', notes: '', detail: 'HTTP 400 bad_edition' } });
  ok(f.last.key === 'updates.err.feed' && f.last.detail === 'HTTP 400 bad_edition' && U.updatesView({ ...base, last: { at: 1, outcome: 'current' } }).last.detail === '', 'Settings shows the status and reason under a failed check, and nothing under a good one');
  ok(U.updatesView({ ...base, busy: true, progress: { phase: 'downloading', got: 1, total: 2, percent: 50 } }).progress.percent === 50, 'the view carries the progress');
}
{
  const en = JSON.parse(fs.readFileSync(path.join(STUDIO, 'hub/lang/en.json'), 'utf8'));
  const keys = ['updates.current', 'updates.declined', 'updates.busy', 'updates.none', 'updates.done', 'updates.failed', ...['no_build', 'network', 'feed', 'signature', 'install'].map((c) => 'updates.err.' + c)];
  const missing = keys.filter((k) => !en[k]);
  ok(!missing.length, 'every update outcome has its words in en.json' + (missing.length ? ': ' + missing.join(', ') : ''));
  const hub = fs.readFileSync(path.join(STUDIO, 'hub/hub.js'), 'utf8');
  ok(!/updateReady/.test(hub), 'the hub no longer forces the dismissed What\'s new card back whenever the build has a feed');
}

section('Settings › Updates (0.7 MSIX + one update endpoint)');
{
  const base = { available: true, auto: false, autoAllowed: true, source: 'feed', route: null, edition: 'installer', version: '0.7.0', platform: 'windows', busy: false, last: null };
  // SU.1061: what the computer needs, and the engine the window really runs on (read from the engine, not typed in)
  ok(U.updatesView(base).needs === 'updates.needs.windows' && U.updatesView({ ...base, platform: 'macos' }).needs === 'updates.needs.macos' && U.updatesView({ ...base, platform: 'linux' }).needs === 'updates.needs.linux', 'each desktop platform says what it needs');
  ok(JSON.stringify(U.engineLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36 Edg/155.0.0.0')) === '{"name":"Chromium","version":"155"}', 'WebView2 reads as Chromium 155');
  ok(U.engineLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Safari/605.1.15').version === '16.4' && U.engineLabel('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)').name === 'WebKit' && U.engineLabel('') === null, 'Safari, bare WebKit and nothing');
  let v = U.updatesView(base);
  ok(v.edition === 'updates.edition.installer' && v.platform === 'updates.platform.windows' && v.from === 'updates.from.site' && v.version === '0.7.0', 'version, edition, platform and the source are shown');
  ok(v.last === null && v.latest === null && !v.check.disabled && v.install === null && v.auto.shown, 'never checked: no latest yet, Check is on, no Install');
  v = U.updatesView({ ...base, last: { at: 1, outcome: 'current', latest: '', notes: '', asked: true } });
  ok(v.latest.same && v.latest.version === '0.7.0' && v.last.key === 'updates.last.current', 'a 204 answer = "You are on the latest version." with this version');
  v = U.updatesView({ ...base, last: { at: 1, outcome: 'declined', latest: '0.7.1', notes: 'Fixes', asked: true } });
  ok(!v.latest.same && v.latest.version === '0.7.1' && v.latest.notes === 'Fixes' && v.install.key === 'updates.install', 'a newer version found: its notes and an Install button');
  v = U.updatesView({ ...base, last: { at: 1, outcome: 'available', latest: '0.7.0', notes: '' } });
  ok(v.latest.same && v.install === null, 'the same version on offer counts as the latest');
  v = U.updatesView({ ...base, busy: true, last: { at: 1, outcome: 'declined', latest: '0.7.1' } });
  ok(v.check.disabled && v.check.why === 'updates.why.busy' && v.install === null, 'while a check runs: both buttons wait, with the reason');
  v = U.updatesView({ ...base, available: false, source: null, autoAllowed: false });
  ok(v.check.disabled && v.check.why === 'updates.why.none' && !v.auto.shown, 'no updater: Check is off with the reason');
  v = U.updatesView({ ...base, source: 'package', route: 'store', edition: 'msix-store', autoAllowed: false, last: { at: 1, outcome: 'available', latest: '0.7.1' } });
  ok(v.from === 'updates.from.store' && v.install.key === 'updates.install.store' && v.autoNote === 'updates.auto.windows' && !v.auto.shown, 'a Store install: updates come from the Microsoft Store, Install opens the Store update');
  v = U.updatesView({ ...base, source: 'package', route: 'appinstaller', edition: 'msix-web', autoAllowed: true });
  ok(v.from === 'updates.from.appinstaller' && v.autoNote === null, 'the website package: App Installer');
  v = U.updatesView({ ...base, source: 'package', route: 'sideloaded', edition: 'msix-web', autoAllowed: false, last: { at: 1, outcome: 'not_store' } });
  ok(v.from === 'updates.from.sideloaded' && v.last.key === 'updates.err.not_store' && v.autoNote === null, 'a package from a file says it has no update source');
  v = U.updatesView({ ...base, source: 'notify', edition: 'portable', last: { at: 1, outcome: 'declined', latest: '0.7.1' } });
  ok(v.install.key === 'updates.install.download' && v.from === 'updates.from.notify', 'the portable copy offers a Download, not an install');
  ok(U.updatesView(null) === null && code('not_store').key === 'updates.err.not_store', 'no status → nothing; not_store has its words');
  v = U.updatesView({ ...base, version: '0.7.1', last: { at: 1, outcome: 'installed', latest: '0.7.1' } });
  ok(v.latest.same && v.last.key === 'updates.last.installed' && v.auto.hint === 'updates.auto.daily', 'after an update: "updated to this version", the latest; the once-a-day line under the switch');
  v = U.updatesView({ ...base, source: 'package', route: 'appinstaller', edition: 'msix-web', autoAllowed: true, auto: true });
  ok(v.auto.shown && v.auto.on && v.autoNote === null, 'the website package: automatic checks are ours (the same endpoint behind App Installer)');
  const en = JSON.parse(fs.readFileSync(path.join(STUDIO, 'hub/lang/en.json'), 'utf8'));
  ok(en['updates.latest.same'] === 'You are on the latest version.', 'the owner\'s exact words for the latest version');
  const miss = U.KEYS.filter((k) => !en[k]);
  ok(!miss.length, 'every key updates.js answers is in en.json' + (miss.length ? ': ' + miss.join(', ') : ''));
  for (const loc of ['es-MX', 'id']) {
    const l = JSON.parse(fs.readFileSync(path.join(STUDIO, `hub/lang/${loc}.json`), 'utf8'));
    const m = [...U.KEYS, 'settings.updates', 'settings.updates.current', 'settings.updates.latest'].filter((k) => !l[k]);
    ok(!m.length, `${loc} has a draft for every update word` + (m.length ? ': ' + m.join(', ') : ''));
  }
  // 0.11 FX.138: inside a Flatpak the shell has no updater; Settings says Flatpak updates the copy
  v = U.updatesView({ ...base, available: false, source: null, autoAllowed: false, edition: 'flatpak', platform: 'linux', flatpak: true });
  ok(v.edition === 'updates.edition.flatpak' && v.from === 'updates.from.flatpak' && v.check.disabled && v.check.why === 'updates.why.flatpak' && !v.auto.shown, 'a Flatpak: edition Flatpak, updates come from Flatpak, Check is off and says why');
  v = U.updatesView({ ...base, available: false, source: null, autoAllowed: false, edition: 'deb', platform: 'linux' });
  ok(v.from === null && v.check.why === 'updates.why.none', 'a build with no updater that is not a Flatpak keeps "no updater"');
  const hubSrc = fs.readFileSync(path.join(STUDIO, 'hub/hub.js'), 'utf8');
  ok(/st && st\.flatpak\) \{ box\.replaceChildren\(el\('p', \{\}, t\('updates\.flatpak'\)\)\)/.test(hubSrc), 'the What\'s new card says the same for a Flatpak');
  // 0.10 PERF.18, page side: the hub marks its two stages at start and Settings shows the last start with Copy / Save
  ok(/desk\.startLog\.mark\('app module running'\)/.test(hubSrc) && /desk\.startLog\.mark\('first drawing paint'\)/.test(hubSrc) && /\nmarkStart\(\);\n/.test(hubSrc), 'the hub tells the shell "app module running" and "first drawing paint" (the two stages startlog.rs takes)');
  ok(/startSummary\(\)/.test(hubSrc) && /data-startlog-copy/.test(hubSrc) && /data-startlog-save/.test(hubSrc), 'Settings › Updates shows the last start, with Copy and Save the start-up log');
  ok(['settings.start', 'settings.start.total', 'settings.start.ok', 'settings.start.slow', 'settings.start.copy', 'settings.start.save'].every((k) => en[k]), 'the start-up words are in en.json');
  const html = fs.readFileSync(path.join(STUDIO, 'hub/index.html'), 'utf8');
  ok(/data-set-updates[\s\S]*data-upd/.test(html), 'Settings has its Updates section');
}

section('Connect your AI runs `claude mcp list` once, not on every window focus (#1985)');
{
  // the hub re-renders the card on every control.status; the CLI line ran each time (on Windows a console window each time)
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-connectai-'));
  fs.copyFileSync(path.join(STUDIO, 'hub/connect-ai.js'), path.join(dir, 'connect-ai.js'));
  fs.copyFileSync(path.join(STUDIO, '../getcadcraft.com/tools/mcp/clients.mjs'), path.join(dir, 'clients.mjs'));
  const { mountConnectAi } = await import(path.join(dir, 'connect-ai.js'));
  const runs = [];
  const desk = { connect: {
    env: async () => ({ platform: 'linux', os: 'linux', home: '/h', appdata: '/h/a', xdgConfig: '/h/.config' }),
    exists: async () => false, read: async () => '', write: async () => {}, rename: async () => {}, mkdirp: async () => {},
    which: async (c) => (c === 'claude' ? '/usr/bin/claude' : null),
    run: async (c, a) => { runs.push(a.join(' ')); await new Promise((r) => setTimeout(r, 20)); return { code: 0, out: a[1] === 'list' ? 'cadcraft: npx -y @getcadcraft/mcp connect - ✓ Connected' : '' }; },
  }, control: { server: async () => ({}) } };
  const node = () => ({ hidden: false, replaceChildren() {}, querySelector: () => node() });
  const buttons = [];
  const el = (tag, props = {}, ...kids) => { if (props && props.onclick) buttons.push(props); return { tag, props, kids }; };
  const ca = mountConnectAi({ box: node(), desk, relay: null, t: (k) => k, el, say: () => {} });
  await Promise.all([ca.render(), ca.render(), ca.render(), ca.render(), ca.render()]);
  await ca.render();
  ok(runs.filter((r) => r === 'mcp list').length === 1, 'six renders (five at once), one `claude mcp list`', runs);
  const dis = buttons.find((b) => b['data-connectai-disconnect'] === 'claude-code');
  ok(!!dis, 'Claude Code shows as connected (from the one list)');
  if (dis) { await dis.onclick(); await new Promise((r) => setTimeout(r, 100)); }
  ok(runs.includes('mcp remove cadcraft --scope user') && runs.filter((r) => r === 'mcp list').length === 2, 'Disconnect asks the list again at once', runs);
  fs.rmSync(dir, { recursive: true, force: true });
  const rs = fs.readFileSync(path.join(STUDIO, '../desktop-shell/src-tauri/src/connect.rs'), 'utf8');
  ok(/creation_flags\(CREATE_NO_WINDOW\)/.test(rs) && /pub async fn cc_connect_run/.test(rs) && /RUN_WAIT/.test(rs), 'connect.rs: no console window, off the main thread, bounded');
}

section('GH.20: OpenCode is a Connect your AI target');
{
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-connectai-oc-'));
  fs.copyFileSync(path.join(STUDIO, 'hub/connect-ai.js'), path.join(dir, 'connect-ai.js'));
  fs.copyFileSync(path.join(STUDIO, '../getcadcraft.com/tools/mcp/clients.mjs'), path.join(dir, 'clients.mjs'));
  const { mountConnectAi } = await import(path.join(dir, 'connect-ai.js'));
  const files = { '/h/.config/opencode': true, '/h/.config/opencode/opencode.jsonc': '{\n  // mine\n  "theme": "x",\n}\n' };
  const runs = [], said = [], writes = [];
  const desk = { connect: {
    env: async () => ({ platform: 'linux', os: 'linux', home: '/h', appdata: '/h/a', xdgConfig: '/h/.config' }),
    exists: async (p) => p in files, read: async (p) => files[p], write: async (p, t) => { writes.push(p); files[p] = t; }, rename: async (a, b) => { files[b] = files[a]; delete files[a]; }, mkdirp: async () => {},
    which: async (c) => (c === 'opencode' ? '/usr/bin/opencode' : null),
    run: async (c, a) => { runs.push(c + ' ' + a.join(' ')); return { code: 0, out: '' }; },
  }, control: { server: async () => ({}) } };
  const node = () => ({ hidden: false, replaceChildren() {}, querySelector: () => node() });
  const buttons = [], pres = [];
  const el = (tag, props = {}, ...kids) => { if (props && props.onclick) buttons.push(props); if (tag === 'pre') pres.push(kids.join('')); return { tag, props, kids }; };
  const ca = mountConnectAi({ box: node(), desk, relay: null, t: (k, v) => k + (v && v.why ? ' ' + v.why : ''), el, say: (m, kind) => said.push([m, kind]) });
  await ca.render();
  ok(runs.length === 0, 'OpenCode is detected without running anything (no slow command on a render)', runs);
  const conn = buttons.find((b) => b['data-connectai-connect'] === 'opencode');
  ok(!!conn, 'OpenCode shows with a Connect button');
  ok(pres.some((t) => t.includes('"mcp"') && t.includes('"type": "local"') && t.includes('@getcadcraft/mcp') && !t.includes('mcpServers') && /"command": \[/.test(t)), 'its copy-by-hand text is the OpenCode shape');
  if (conn) { await conn.onclick(); await new Promise((r) => setTimeout(r, 30)); }
  ok(said.some(([m, k]) => k === 'error' && /comments/.test(m)) && writes.length === 0, 'a settings file with comments is refused politely and nothing is written', said);
  fs.rmSync(dir, { recursive: true, force: true });
  const rs = fs.readFileSync(path.join(STUDIO, '../desktop-shell/src-tauri/src/connect.rs'), 'utf8');
  ok(/"opencode", "\{xdgConfig\}\/opencode"/.test(rs) && /"opencode", "opencode\.jsonc"/.test(rs) && /PROGRAMS: &\[&str\] = &\[[^\]]*"opencode"/.test(rs), 'connect.rs allows OpenCode\'s folder, both file names and the program');
}

section('FX.461: the card and the apps say the real state of the local connection');
{
  const hubSrc = fs.readFileSync(path.join(STUDIO, 'hub/hub.js'), 'utf8');
  const en = JSON.parse(fs.readFileSync(path.join(STUDIO, 'hub/lang/en.json'), 'utf8'));
  ok(/channel\.post\('control\.server', data/.test(hubSrc) && /function tellServer\(st, failed, to\)/.test(hubSrc), 'the hub tells the app windows whether the server runs (control.server)');
  ok(/channel\.on\('control\.status', \(data, env\) => setTimeout\(\(\) => syncAssist\(env && env\.from\)/.test(hubSrc), 'a window that reports is told at once (its own message, not only a change)');
  ok(/channel\.on\('settings\.open', \(d, e\) => \{/.test(hubSrc) && /channel\.post\('settings\.shown', \{ section: d\.section \}, e\.from\)/.test(hubSrc) && !/APPS\.includes\(e\.app\) && d && SECS/.test(hubSrc), 'FX.835: settings.open is answered with settings.shown to the window that asked, from any window of the suite (a pop-out too)');
  ok(/const failed = on\.length > 0 && !\(st\.running && st\.token\)/.test(hubSrc), 'a window asks for the server and it is not running: the card says the start failed, not "no window"');
  ok(/cadcraft\.assistants\.' \+ a\.slug/.test(hubSrc) && /t\('assist\.off\.saved', \{ apps:/.test(hubSrc), 'stopped with a saved switch on: the card names the apps ("starts again when you open …")');
  ok(['assist.off.saved', 'assist.off.failed'].every((k) => typeof en[k] === 'string') && /\{apps\}/.test(en['assist.off.saved']), 'the two new card lines are in en.json');
  ok(!/Claude|OpenAI|GPT|Anthropic|Copilot/i.test(en['assist.off.saved'] + en['assist.off.failed']), 'no vendor names in them');
  // the reading of the saved switch, run on its own against a stand-in localStorage
  const m = hubSrc.match(/function savedOn\(\) \{[\s\S]*?\n\}\n/);
  ok(!!m, 'savedOn() is there');
  if (m) {
    const store = { 'cadcraft.assistants.cadcraft': '{"enabled":true,"groups":["read"]}', 'cadcraft.assistants.bimcraft': '{"enabled":false}', 'cadcraft.assistants.partcraft': 'not json' };
    const fn = new Function('suite', 'localStorage', m[0] + '; return savedOn();');
    const got = fn({ apps: [{ slug: 'cadcraft' }, { slug: 'bimcraft' }, { slug: 'partcraft' }, { slug: 'civilcraft' }] }, { getItem: (k) => store[k] ?? null });
    ok(got.join() === 'cadcraft', 'only the apps whose own switch is saved on count; off, junk and missing do not', got);
  }
}

section('partcraft#3: a second --app=<slug> start brings up the open window, never a duplicate');
{
  const hubSrc = fs.readFileSync(path.join(STUDIO, 'hub/hub.js'), 'utf8');
  const m = hubSrc.match(/const launching = new Set\(\);[^\n]*\n(async function launchApp\(slug\) \{[\s\S]*?\n\})/);
  ok(!!m, 'launchApp is in the hub');
  ok(/w\.onLaunchApp\(\(slug\) => \{ launchApp\(slug\)/.test(hubSrc) && /forEach\(\(slug\) => launchApp\(slug\)/.test(hubSrc), 'both the start and a second start go through launchApp');
  if (m) {
    const run = async (wins) => {
      const calls = { open: [], focus: [] };
      const desk = { windows: { list: async () => wins, focus: async (id) => { calls.focus.push(id); } } };
      const fn = new Function('appBy', 'desk', 'openApp', 'launching', m[1] + '\nreturn launchApp;')(
        { partcraft: {}, detailcraft: {} }, desk, async (s) => { calls.open.push(s); return { id: 'new' }; }, new Set());
      return { fn, calls };
    };
    const a = await run([{ id: 'w1', app: 'partcraft' }, { id: 'main', app: 'studio' }]);
    await a.fn('partcraft');
    ok(a.calls.focus.join() === 'w1' && a.calls.open.length === 0, 'PartCraft already open: its window is focused, no second window', a.calls);
    const b = await run([{ id: 'w2', app: 'detailcraft' }]);
    await b.fn('partcraft');
    ok(b.calls.open.join() === 'partcraft' && b.calls.focus.length === 0, 'PartCraft not open: one window is opened', b.calls);
    const c = await run([]);
    await Promise.all([c.fn('partcraft'), c.fn('partcraft')]);
    ok(c.calls.open.length === 1, 'the same slug twice at once opens one window', c.calls);
    const d = await run([]);
    ok((await d.fn('nope')) === null && d.calls.open.length === 0, 'an unknown slug opens nothing');
  }
}

section('Studio with no display (headless.js; AGENTS-SPEC § 9f)');
{
  const Hl = await import(path.join(STUDIO, 'hub/headless.js'));
  const win = (h) => ({ __ccShellFlags: { headless: h } });
  ok(Hl.readFlags({}) === null && Hl.readFlags(win(null)) === null && Hl.readFlags(null) === null && Hl.readFlags(win(undefined)) === null, 'a normal start: no flags, nothing changes');
  const f = Hl.readFlags(win({ allow: ['edit', 'bogus', 'edit'], apps: ['partcraft', 'nope', 'cadcraft'], roots: ['/data', 'relative', '/a\u0000b', '/data'], open: ['partcraft', 'nope'] }), ['cadcraft', 'partcraft']);
  ok(f && f.allow.join() === 'read,edit' && f.apps.join() === 'partcraft,cadcraft' && f.roots.join() === '/data' && f.open.join() === 'partcraft', 'flags are checked again: read always on, unknown groups, apps, relative and control-character roots dropped, no repeats', f);
  ok(Object.isFrozen(f) && Object.isFrozen(f.allow) && Object.isFrozen(f.roots), 'the flags are frozen');
  ok(Hl.readFlags(win({ allow: ['read'], apps: ['partcraft'], roots: [], open: [] })).allow.join() === 'read', 'allow = read stays read');
  const on = Hl.ruleFor(f, 'partcraft'), off = Hl.ruleFor(f, 'detailcraft');
  ok(on.enabled === true && on.groups.join() === 'read,edit' && on.folders.join() === '/data', 'a listed app: enabled, the groups from allow, the roots as folders', on);
  ok(off.enabled === false && off.groups.join() === 'read' && off.folders.length === 0, 'an app not listed: off, no folders', off);
  const store = new Map();
  const st = { setItem: (k, v) => store.set(k, v), getItem: (k) => store.get(k) ?? null };
  const out = Hl.writeRules(st, f, ['cadcraft', 'partcraft', 'detailcraft']);
  ok(store.size === 3 && JSON.parse(store.get('cadcraft.assistants.partcraft')).enabled === true && JSON.parse(store.get('cadcraft.assistants.detailcraft')).enabled === false && out.cadcraft.enabled, 'writeRules: one cadcraft.assistants.<slug> entry per app, in the form host.js keeps');
  ok(Hl.writeRules({ setItem() { throw new Error('private mode'); } }, f, ['partcraft']).partcraft.enabled, 'private mode: a refused write does not stop the start');
  // host.js reads the same entry back (assistantPrefs): the written rule must be one it accepts
  if (SITE) {
    const H = await import(path.join(SITE, 'public_html/assets/scripts/host.js'));
    const host = { app: 'partcraft', win: { localStorage: st } };
    const p = H.assistantPrefs(host);
    ok(p.enabled === true && p.groups.join() === 'read,edit' && p.folders.join() === '/data', 'host.js assistantPrefs reads the hub\'s rule back unchanged', p);
    ok(H.headlessOf(win(null)) === null && H.headlessOf({}) === null && H.headlessOf(win({ allow: ['read'] })).allow[0] === 'read', 'host.js headlessOf: null on a normal page, the flags on a headless one');
  }
  let relay = { windows: () => [] };
  const late = setTimeout(() => { relay = { windows: () => [{ app: 'partcraft', enabled: true }] }; }, 30);
  ok((await Hl.untilTaking({ windows: () => relay.windows() }, 'partcraft', 1000, (n) => new Promise((r) => setTimeout(r, n)))) === true, 'untilTaking: returns once the window takes assistants');
  clearTimeout(late);
  ok((await Hl.untilTaking({ windows: () => [] }, 'partcraft', 60, (n) => new Promise((r) => setTimeout(r, n)))) === false, 'untilTaking: false when it never does');
  ok(JSON.parse(fs.readFileSync(path.join(STUDIO, 'hub/lang/en.json'), 'utf8'))['help.headless.title'] === 'Run Studio on a server with no display' && /cadcraft-studio --headless/.test(JSON.parse(fs.readFileSync(path.join(STUDIO, 'hub/lang/en.json'), 'utf8'))['help.headless.body']), 'the help topic is in the language file');
  ok(/'headless.js'/.test(fs.readFileSync(path.join(STUDIO, 'pack/suite.mjs'), 'utf8')), 'the packer copies headless.js with the hub');
}

done();
