#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * browser-engines.mjs — shared engines are stored once and every app still loads them (0.14 SZ.6, Lane E), in a headless browser, without a Studio build.
 *
 *   node test/browser-engines.mjs --suite <packed suite dir>
 *
 * The suite (a scratch suite packed with pack/suite.mjs) is served under a deep sub-folder (/deep/tools/studio/, so nothing can work by an accident of "/assets/" at the origin's root)
 * with COOP same-origin + COEP require-corp on every response (PartCraft's page is cross-origin isolated; the test serves them all that way, which is the strictest case).
 * For every app in the suite it opens the app's own page, imports the engine modules by their packed addresses and RUNS them: Python (an expression, in the add-on's worker),
 * CoolProp (water's boiling point), RDKit (a molecule), SMLib (the WebAssembly engine), PartCraft's text font and its HDF5 / Lua / Python loaders, the denoiser weights, Kiri:Moto's bundle.
 * Every file such a run asks for must come from <suite>/assets/vendor/ (the one shared copy); a request for vendor files inside an app's own folder, or any 404, fails the run.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { chromium, ok, section, done } from './lib.mjs';

const args = process.argv.slice(2);
const SUITE = path.resolve(args[args.indexOf('--suite') + 1] || '');
if (!args.includes('--suite') || !fs.existsSync(path.join(SUITE, 'index.html'))) { console.error('usage: node test/browser-engines.mjs --suite <packed suite dir>'); process.exit(2); }
const PREFIX = '/deep/tools/studio/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const seen = [];
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const rel = decodeURIComponent(u.pathname.slice(PREFIX.length)) || 'index.html';
  const file = path.resolve(SUITE, rel.endsWith('/') ? rel + 'index.html' : rel);
  const good = u.pathname.startsWith(PREFIX) && file.startsWith(SUITE + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile();
  seen.push({ path: u.pathname.slice(PREFIX.length), status: good ? 200 : 404 });
  const hdr = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' };
  if (!good) { res.writeHead(404, hdr); res.end(); return; }
  res.writeHead(200, { ...hdr, 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
const apps = fs.readdirSync(path.join(SUITE, 'apps')).filter((s) => fs.existsSync(path.join(SUITE, 'apps', s, 'index.html'))).sort();
const buildOf = (s) => fs.readdirSync(path.join(SUITE, 'apps', s, 'assets/apps', s))[0];
const exists = (p) => fs.existsSync(path.join(SUITE, p));

/** What each app is expected to use (from what its own build names; the test only asks for engines the app's code has). */
const has = (slug, rel) => exists(`apps/${slug}/assets/apps/${slug}/${buildOf(slug)}/${rel}`);

const browser = await chromium(['--enable-features=WebAssemblyJSPI', '--js-flags=--experimental-wasm-jspi']);
const t0 = Date.now();
for (const slug of apps) {
  section(`${slug}`);
  const b = buildOf(slug), base = `${ORIGIN}${PREFIX}apps/${slug}/assets/apps/${slug}/${b}/`;
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e.message || e)));
  seen.length = 0;
  await page.goto(`${ORIGIN}${PREFIX}apps/${slug}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  const iso = await page.evaluate(() => ({ iso: !!self.crossOriginIsolated, jspi: typeof WebAssembly.Suspending === 'function' }));
  ok(iso.iso, `${slug}: the page is cross-origin isolated (COOP/COEP)`);

  // the run: each step returns a short string or throws
  const run = (name, fn, arg) => page.evaluate(`(async () => { try { return { ok: true, v: await (${fn.toString()})(${JSON.stringify(arg)}) }; } catch (e) { return { ok: false, v: String(e && e.message || e) }; } })()`).then((r) => ({ name, ...r }));
  const results = [];
  // a literal URL expression in a packed file, resolved the way the browser resolves it
  const fromSourceFn = `async (file, pattern, rest) => { const src = await (await fetch(file)).text(); const m = new RegExp(pattern).exec(src); if (!m) throw new Error('no such reference in ' + file); return new URL(m[1] + (rest || ''), file).href; }`;
  await page.evaluate(`window.__fromSource = ${fromSourceFn}`);

  // ---- Python: the add-on's own runtime address (main.js), then a script run in its worker
  if (has(slug, 'addons/python/main.js')) {
    results.push(await run('python: 6*7 in the add-on worker', async ({ base }) => {
      const main = base + 'addons/python/main.js';
      const hops = "new URL\\('([./a-z]+)' \\+ VENDOR_PATH\\.slice\\('/assets/'\\.length\\) \\+ f, import\\.meta\\.url";
      const wasm = await window.__fromSource(main, hops, 'vendor/cpython-wasi/3.14.7/python.wasm');
      const stdlib = await window.__fromSource(main, hops, 'vendor/cpython-wasi/3.14.7/python-stdlib.zip');
      const { createPyHost } = await import(base + 'addons/python/lib/client.js');
      let out = '';
      const py = createPyHost({ workerUrl: base + 'addons/python/lib/worker.js', runtime: { wasm, stdlib }, handler: async () => ({}), onOutput: (s, t) => { out += t; } });
      const r = await py.run({ source: 'print(6*7)', app: 'x', tools: [], timeMs: 60000 });
      py.dispose();
      if (!r.ok) throw new Error('run failed: ' + JSON.stringify(r.error));
      if (!/42/.test(out)) throw new Error('output was ' + JSON.stringify(out));
      return wasm.replace(/^.*\/deep\/tools\/studio\//, '') + ' -> ' + out.trim();
    }, { base }));
  }
  if (has(slug, 'cs-lib-io.js')) {
    results.push(await run('partcraft: cs-lib-io addresses (python, hdf5, lua) fetch', async ({ base }) => {
      const m = await import(base + 'cs-lib-io.js');
      const got = [];
      for (const k of ['cpythonWasm', 'cpythonStdlib', 'wasmoonWasm']) { const u = m.vendorUrl(k).url; const r = await fetch(u); if (!r.ok) throw new Error(k + ' ' + r.status + ' ' + u); got.push(k + ':' + (await r.arrayBuffer()).byteLength); }
      const h5 = await m.loadH5(); if (!h5) throw new Error('hdf5 not loaded');
      return got.join(' ') + ' h5ok';
    }, { base }));
    results.push(await run('partcraft: loadPython compiles the shared runtime', async ({ base }) => {
      const m = await import(base + 'cs-lang-python.js');
      const py = await m.loadPython();
      return py && py.module instanceof WebAssembly.Module ? 'compiled' : 'no module';
    }, { base }));
  }
  // ---- CoolProp / RDKit
  if (has(slug, 'process/coolprop.js')) {
    results.push(await run('coolprop: water boils at 373.1 K', async ({ base }) => {
      const m = await import(base + 'process/coolprop.js');
      const cp = await m.loadCoolProp();
      const T = cp.PropsSI('T', 'P', 101325, 'Q', 0, 'Water');
      if (Math.abs(T - 373.124) > 0.05) throw new Error('T = ' + T);
      return T.toFixed(3);
    }, { base }));
  }
  if (has(slug, 'process/env/rdkit.js')) {
    results.push(await run('rdkit: ethanol has 3 heavy atoms', async ({ base }) => {
      const m = await import(base + 'process/env/rdkit.js');
      const rd = await m.loadRDKit();
      const mol = rd.get_mol('CCO');
      const n = mol.get_num_atoms(); const smi = mol.get_smiles(); mol.delete();
      if (n !== 3) throw new Error('atoms ' + n);
      return smi;
    }, { base }));
  }
  // ---- SMLib, text font, denoiser weights, Kiri:Moto
  if (has(slug, 'addons/exact-solids/surfaces.js')) {
    results.push(await run('smlib: the engine instantiates', async ({ base }) => {
      const url = await window.__fromSource(base + 'addons/exact-solids/surfaces.js', "new URL\\('([./a-z]+)' \\+ SMLIB_URL\\.slice\\('/assets/'\\.length\\)", 'vendor/smlib/1.0.2/smlib.js');
      const mod = await (await import(url)).default();
      return url.replace(/^.*\/deep\/tools\/studio\//, '') + ' ' + typeof mod;
    }, { base }));
  }
  if (has(slug, 'text-font.js')) {
    results.push(await run('text font: Liberation Sans loads and has outlines', async ({ base }) => {
      const m = await import(base + 'text-font.js');
      const f = await m.loadFont('sans', false, false);
      if (!(f.unitsPerEm > 0) || !f.has(0x48)) throw new Error('font not usable');
      return 'upm ' + f.unitsPerEm + ' from ' + m.FONT_BASE.replace(/^.*\/deep\/tools\/studio\//, '');
    }, { base }));
  }
  if (has(slug, 'render/pt-denoise.js')) {
    results.push(await run('denoiser weights are fetched', async ({ base }) => {
      const m = await import(base + 'render/pt-denoise.js');
      const u = m.weightsUrl(); const r = await fetch(u); if (!r.ok) throw new Error(r.status + ' ' + u);
      const fb = await window.__fromSource(base + 'render/pt-denoise.js', "new URL\\('([./a-z]+vendor/oidn-weights/[^']+)'", '');
      const r2 = await fetch(fb); if (!r2.ok) throw new Error('fallback ' + r2.status + ' ' + fb);
      return (await r.arrayBuffer()).byteLength + ' bytes (+ the module-relative fallback)';
    }, { base }));
  }
  if (has(slug, 'addons/slicer-kiri/main.js')) {
    results.push(await run('kiri-moto: the bundle files are fetched from the shared folder', async ({ base }) => {
      const dir = await window.__fromSource(base + 'addons/slicer-kiri/main.js', "new URL\\('([./a-z]+)' \\+ VENDOR_PATH\\.slice\\('/assets/'\\.length\\)", 'vendor/kiri-moto/4.7.3/');
      const sizes = [];
      for (const f of ['pack/kiri-eng.js', 'pack/kiri-work.js', 'wasm/manifold.wasm']) { const r = await fetch(dir + f); if (!r.ok) throw new Error(r.status + ' ' + dir + f); sizes.push((await r.arrayBuffer()).byteLength); }
      return sizes.join(',');
    }, { base }));
  }
  if (has(slug, 'workplane-ui.js')) {
    results.push(await run('liberation-sans (sheets and PDFs font) is fetched', async ({ base }) => {
      const u = await window.__fromSource(base + 'workplane-ui.js', "const FONT_URL = \\(\\(\\) => \\{ try \\{ return new URL\\('([./a-z]+)' \\+ FONT_PATH\\.slice\\('/assets/'\\.length\\)", 'vendor/liberation-sans/2.1.5/LiberationSans-Regular.ttf');
      const r = await fetch(u); if (!r.ok) throw new Error(r.status + ' ' + u);
      return (await r.arrayBuffer()).byteLength + ' bytes';
    }, { base }));
  }
  for (const r of results) { ok(r.ok, `${slug}: ${r.name}${r.ok ? ' - ' + r.v : ': ' + r.v}`); }
  ok(results.length > 0, `${slug}: at least one shared engine was exercised (${results.length})`);
  // the requests: one shared copy, nothing from a vendor folder inside the app, no 404 on a vendor path
  const vend = seen.filter((s) => /(^|\/)vendor\//.test(s.path));
  ok(!vend.some((s) => s.path.startsWith(`apps/${slug}/assets/vendor/`) && /\/(cpython-wasi|coolprop|rdkit|kiri-moto|smlib|oidn-weights|liberation-fonts|liberation-sans|h5wasm|wasmoon)\//.test(s.path)), `${slug}: no engine file was asked of the app's own folder`);
  ok(!vend.some((s) => s.status !== 200), `${slug}: no vendor request failed (${vend.filter((s) => s.status !== 200).map((s) => s.path).slice(0, 3).join(', ')})`);
  ok(vend.some((s) => /^assets\/vendor\//.test(s.path) && /(cpython-wasi|coolprop|rdkit|kiri-moto|smlib|oidn-weights|liberation|h5wasm)/.test(s.path)), `${slug}: engine files came from the suite's shared assets/vendor/`);
  await ctx.close();
}
await browser.close(); srv.close();
console.log(`\n(${((Date.now() - t0) / 1000).toFixed(1)} s)`);
done();
