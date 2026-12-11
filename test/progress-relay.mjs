// SPDX-License-Identifier: Apache-2.0
// progress-relay.mjs (0.13 AC.24, studio-13): a long call's progress from an app window to Studio's server, through the hub.
// The app window's tool calls ctx.progress(); host.js sends each note to the hub that asked (control.progress); the hub's relay
// hands it to session.progress (in Studio: bridge.js → cc_control_progress → control.rs streams it to the assistant) and keeps
// waiting while notes come. Real host.js and the real window channel, no Studio needed:
//   node test/progress-relay.mjs            (CADCRAFT_SITE = the site's folder, default /var/www/CADCRAFT/getcadcraft.com)
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = process.env.CADCRAFT_SITE || '/var/www/CADCRAFT/getcadcraft.com';
const { openChannel } = await import(pathToFileURL(path.join(HERE, '../hub/channel.js')).href);
const H = await import(pathToFileURL(path.join(SITE, 'public_html/assets/scripts/host.js')).href);
let pass = 0, fail = 0;
const ok = (c, m, x) => { if (c) { pass++; console.log('  ✓ ' + m); } else { fail++; console.log('  ✗ ' + m, x === undefined ? '' : JSON.stringify(x).slice(0, 400)); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ch = openChannel({ app: 'cadcraft', id: 'cadcraft-1', storage: null });
const host = H.createHost({ app: 'cadcraft', window: null, document: null, indexedDB: null, desktop: null });
// a check that takes about 0.6 s and says how far it is after each of its three steps; and one that takes as long and says nothing
host.control.tool({ name: 'slow_check', group: 'read', title: 'Slow check', description: 'Three steps.', run: async (a, ctx) => {
  for (let i = 1; i <= 3; i++) { await sleep(200); ctx.progress(i, 3, 'Rule ' + i + ' of 3'); }
  return { checked: 3 };
} });
host.control.tool({ name: 'quiet_check', group: 'read', title: 'Quiet check', description: 'Silent.', run: async () => { await sleep(600); return { checked: 1 }; } });
host.control.configure({ enabled: true, groups: ['read'], title: 'CadCraft', channel: ch, document: () => 'a.dwg' });
const hubCh = openChannel({ app: 'studio', id: 'studio-hub', storage: null });
// the hub gives up on a window after 400 ms of silence (Studio: 120 s): only the notes keep the slow call alive
const relay = H.createControlRelay({ channel: hubCh, timeout: 400 });
await sleep(250);

console.log('AC.24: progress from an app window through the hub');
ok(H.progressTokenOf({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x', _meta: { progressToken: 'a' } } }) === 'a'
  && H.progressTokenOf({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x', _meta: { progressToken: 7 } } }) === 7
  && H.progressTokenOf({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'x' } }) === undefined
  && H.progressTokenOf({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'x', _meta: { progressToken: 'a' } } }) === undefined
  && H.progressTokenOf({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { progressToken: 'a' } } }) === undefined, 'progressTokenOf: only a tools/call request with a string or number token');

{
  const notes = [];
  const session = { id: 'sess-1', progress: (n) => notes.push({ n, at: Date.now() }) };
  const t0 = Date.now();
  const a = await relay.handle({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'cad_slow_check', arguments: {}, _meta: { progressToken: 'tok-A' } } }, session);
  ok(a && a.result && !a.result.isError, 'the slow call is answered although it ran longer than the hub\'s wait: each note restarted it', a);
  ok(notes.length === 3, 'three notes reached session.progress (Studio\'s server)', notes.map((x) => x.n));
  ok(notes.every((x, i) => x.n.method === 'notifications/progress' && x.n.params.progressToken === 'tok-A' && x.n.params.progress === i + 1 && x.n.params.total === 3 && x.n.params.message === 'Rule ' + (i + 1) + ' of 3'), 'each is a notifications/progress with the call\'s token, how far, the total and the message', notes.map((x) => x.n));
  ok(notes.length === 3 && notes[0].at - t0 < 450 && notes[2].at - notes[0].at >= 300, 'they arrive while the call runs, not with the answer', notes.map((x) => x.at - t0));
}
{
  const notes = [];
  const a = await relay.handle({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'cad_slow_check', arguments: {} } }, { id: 'sess-2', progress: (n) => notes.push(n) });
  ok(notes.length === 0, 'a call without a progress token sends no notes', notes);
  ok(a && a.error && a.error.code === -32003, 'and with no notes the hub\'s usual wait applies (this test\'s 400 ms)', a);
}
{
  const a = await relay.handle({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'cad_quiet_check', arguments: {}, _meta: { progressToken: 'tok-C' } } }, { id: 'sess-3', progress: () => {} });
  ok(a && a.error && a.error.code === -32003, 'a token alone does not keep a silent call alive', a);
}
{
  // a session without progress (an older shell, or the reference server): the notes are dropped, the answer comes as before
  const relay2 = H.createControlRelay({ channel: hubCh, timeout: 5000 });
  await sleep(100);
  const a = await relay2.handle({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'cad_slow_check', arguments: {}, _meta: { progressToken: 'tok-D' } } }, { id: 'sess-4' });
  ok(a && a.result && !a.result.isError, 'a session with no progress function still gets its answer', a);
  relay2.close();
}
{
  // a note for a request another window answers is not taken: the relay checks the sender
  const notes = [];
  const intruder = openChannel({ app: 'modelcraft', id: 'modelcraft-9', storage: null });
  const p = relay.handle({ jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'cad_slow_check', arguments: {}, _meta: { progressToken: 'tok-E' } } }, { id: 'sess-5', progress: (n) => notes.push(n) });
  await sleep(50);
  // the intruder cannot know the rid, so it guesses; it is ignored either way
  intruder.post('control.progress', { rid: 'guess', note: { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 'tok-E', progress: 99 } } });
  await p;
  ok(notes.length === 3 && !notes.some((n) => n.params.progress === 99), 'a note from another window is ignored', notes);
  intruder.close();
}
relay.close();
ch.close();
hubCh.close();

// ---- the npm bridge (cadcraft-mcp connect) reading a streamed answer the way control.rs writes it (chunked text/event-stream,
// one event per note, then the answer): each note reaches the AI app before the answer; a JSON answer is read as before.
{
  console.log('AC.24: the bridge passes streamed progress on');
  const http = await import('node:http');
  const { PassThrough } = await import('node:stream');
  const { runBridge } = await import(pathToFileURL(path.join(SITE, 'tools/mcp/bridge.mjs')).href);
  const seenAccept = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const m = JSON.parse(body);
      seenAccept.push(String(req.headers.accept || ''));
      if (m.method === 'initialize') { res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'abc' }); return res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'stand-in', version: '1' } } })); }
      if (m.id === undefined) { res.writeHead(202); return res.end(); }
      const tok = m.params && m.params._meta && m.params._meta.progressToken;
      const answer = { jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'done' }] } };
      if (tok === undefined) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(answer)); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      for (let i = 1; i <= 3; i++) { await sleep(150); res.write('event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: tok, progress: i, total: 3 } }) + '\n\n'); }
      res.end('event: message\ndata: ' + JSON.stringify(answer) + '\n\n');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + srv.address().port + '/mcp';
  const input = new PassThrough(), output = new PassThrough();
  const out = [];
  let buf = '';
  output.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { try { out.push({ m: JSON.parse(buf.slice(0, i)), at: Date.now() }); } catch { /* */ } buf = buf.slice(i + 1); } });
  const done = runBridge({ input, output, read: () => ({ url, token: 't' }), watchMs: 0, retryMs: [] });
  const send = (m) => input.write(JSON.stringify(m) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'assistant', version: '1' } } });
  await sleep(200);
  const t0 = Date.now();
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'cad_slow_check', arguments: {}, _meta: { progressToken: 'p-9' } } });
  for (let i = 0; i < 100 && !out.some((x) => x.m.id === 2); i++) await sleep(20);
  const notes = out.filter((x) => x.m.method === 'notifications/progress');
  const ans = out.find((x) => x.m.id === 2);
  ok(notes.length === 3 && notes.every((x, i) => x.m.params.progressToken === 'p-9' && x.m.params.progress === i + 1), 'the AI app gets the three notes', notes.map((x) => x.m));
  ok(ans && ans.m.result && ans.m.result.content[0].text === 'done', 'then the answer', ans && ans.m);
  ok(notes.length === 3 && ans && notes[0].at - t0 < ans.at - t0 - 200, 'the first note arrives while the call still runs', notes.map((x) => x.at - t0).concat(ans ? [ans.at - t0] : []));
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'cad_slow_check', arguments: {} } });
  for (let i = 0; i < 50 && !out.some((x) => x.m.id === 3); i++) await sleep(20);
  ok(out.some((x) => x.m.id === 3 && x.m.result) && out.filter((x) => x.m.method === 'notifications/progress').length === 3, 'a JSON answer is read as before, no notes');
  ok(seenAccept.every((a) => /text\/event-stream/.test(a)), 'the bridge says it can read a stream (Accept)', seenAccept);
  input.end();
  await done;
  srv.close();
}
console.log(`\nprogress-relay: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
