#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// test-sharing.mjs — 0.14 SZ.6: the vendor-path rewrite (pack/vendor-share.mjs) and the duplicate check (pack/dupcheck.mjs). No site, no browser, writes only to the system temp folder.
//   node test/test-sharing.mjs [--suite <packed suite dir>]     (with --suite: the finished suite must have no duplicate outside the allow-list)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vs from '../pack/vendor-share.mjs';
import { findDuplicates, ALLOW, MIN_BYTES } from '../pack/dupcheck.mjs';
import { ok, section, done, SITE } from './lib.mjs';
import { carryEngines, vendorPins } from '../pack/addon-engines.mjs';   // 0.14 Studio size (Lane F)

const ctx = { versionsOf: (l) => ({ coolprop: ['6.6.0'], 'cpython-wasi': ['3.14.7'], 'liberation-fonts': ['2.1.5'], 'liberation-sans': ['2.1.5'], 'oidn-weights': ['2.3.0'], smlib: ['1.0.2'], h5wasm: ['0.10.3'], two: ['1', '2'] }[l] || []), bad: (l) => l === 'badlib' };
const D = '../../../../../../assets', ROOT = '../../../../../..';

section('R1: the FX.426 idiom (hops + NAME.slice)');
{
  const t = [`export const VENDOR_PATH = '/assets/vendor/coolprop/6.6.0/coolprop.js';`, `export const DEFAULT_URL = (() => { try { return new URL('../../../../' + VENDOR_PATH.slice('/assets/'.length), import.meta.url).href; } catch { return VENDOR_PATH; } })();`].join('\n');
  const p = vs.plan(new Map([['process/coolprop.js', t]]), ctx);
  ok(p.local.size === 0, 'coolprop is shareable');
  const r = p.rewrite('process/coolprop.js', t, D, ROOT);
  ok(r.text.includes(`new URL('${D}/' + VENDOR_PATH.slice('/assets/'.length), import.meta.url)`), 'the hops now end at the suite shared assets/');
  ok(r.text.includes(`VENDOR_PATH = '/assets/vendor/coolprop/6.6.0/coolprop.js'`), 'the absolute literal stays (the blob: fallback and the packers that read it)');
  ok(r.refs.length === 1 && r.refs[0].lib === 'coolprop' && r.refs[0].ver === '6.6.0', 'the moved reference is reported for the post-pack check');
}
section('R2: a table of paths + new URL(hops + p, base) (PartCraft cs-lib-io)');
{
  const t = [`export const VENDOR = {`, `  h5wasm: '/assets/vendor/h5wasm/0.10.3/hdf5_hl.js',`, `  cpythonWasm: '/assets/vendor/cpython-wasi/3.14.7/python.wasm',`, `};`,
    `export function vendorUrl(key) {`, `  const p = VENDOR[key];`, `  const u = new URL('../../../..' + p, base);`, `  return u; }`].join('\n');
  const p = vs.plan(new Map([['cs-lib-io.js', t]]), ctx);
  ok(p.local.size === 0, 'both libraries of the table are shareable');
  const r = p.rewrite('cs-lib-io.js', t, D, ROOT);
  ok(r.text.includes(`new URL('${ROOT}' + p, base)`), 'the hops end at the suite root (p keeps its /assets/vendor/ start)');
  ok(r.refs.map((x) => x.lib).sort().join() === 'cpython-wasi,h5wasm', 'both libraries are reported');
}
section('R3: a module-relative literal, "current" pinned to the one version in the suite');
{
  const t = `try { return new URL('../../../../vendor/oidn-weights/current/w.tza', import.meta.url).href; } catch { return ''; }`;
  const p = vs.plan(new Map([['render/pt-denoise.js', t]]), ctx);
  const r = p.rewrite('render/pt-denoise.js', t, D, ROOT);
  ok(p.local.size === 0 && r.text.includes(`'${D}/vendor/oidn-weights/2.3.0/w.tza'`), 'hops moved and current -> 2.3.0');
  const t2 = `const u = new URL('../../../vendor/two/current/x.bin', import.meta.url);`;
  ok(vs.plan(new Map([['a.js', t2]]), ctx).local.has('two'), 'a "current" address with two versions in the suite keeps the library per app');
}
section('R4: an absolute constant used by fetch');
{
  const t = `export const FONT_BASE = '/assets/vendor/liberation-fonts/2.1.5/';\nfetch(base + 'x.ttf');`;
  const p = vs.plan(new Map([['text-font.js', t]]), ctx);
  const r = p.rewrite('text-font.js', t, D, ROOT);
  ok(r.text.includes(`new URL('${D}/vendor/liberation-fonts/2.1.5/', import.meta.url).href`) && r.text.includes(`return '/assets/vendor/liberation-fonts/2.1.5/'`), 'wrapped: relative to the file, the absolute address as the blob: fallback');
}
section('what stays per app, and why');
{
  const bad = `const A = '/assets/vendor/badlib/1.0/x.js';\nnew URL('../../' + A.slice('/assets/'.length), import.meta.url);`;
  ok(vs.plan(new Map([['a.js', bad]]), ctx).local.get('badlib') === 'its bytes differ between the apps', 'bytes that differ between the apps');
  const tpl = 'const u = `${base}/vendor/coolprop/6.6.0/x.js`;';
  ok(/kind the packer does not know/.test(vs.plan(new Map([['a.js', tpl]]), ctx).local.get('coolprop') || ''), 'a template string is not a known kind: the library stays, with the file and line');
  const mix = [`const A = '/assets/vendor/coolprop/6.6.0/c.js';`, `const B = '/assets/vendor/badlib/1.0/b.js';`, `new URL('../../' + A.slice('/assets/'.length), import.meta.url);`, `new URL('../../' + B.slice('/assets/'.length), import.meta.url);`].join('\n');
  const p = vs.plan(new Map([['m.js', mix]]), ctx);
  ok(p.local.has('badlib') && p.local.has('coolprop'), 'a file whose hops move as a whole keeps all its libraries when one must stay');
  const cm = `// see /assets/vendor/coolprop/6.6.0/x.js\n * and ../../vendor/coolprop/current/y`;
  ok(vs.plan(new Map([['c.js', cm]]), ctx).local.size === 0, 'comments are not references');
  const node = `const f = path.join(d, base, 'assets/vendor/coolprop/current/coolprop.js'); if (existsSync(f)) return f;`;
  ok(vs.plan(new Map([['n.js', node]]), ctx).local.size === 0, 'the Node-only disk lookup is not a reference a browser reads');
}
section('the duplicate check');
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-dup-'));
  try {
    const put = (rel, buf) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); };
    const big = Buffer.alloc(MIN_BYTES + 10, 7), small = Buffer.alloc(MIN_BYTES - 10, 9), other = Buffer.alloc(MIN_BYTES + 10, 8);
    put('assets/vendor/x/1.0/a.wasm', big); put('assets/vendor/y/1.0/b.wasm', other); put('apps/a/assets/vendor/z/1.0/c.bin', small); put('apps/b/assets/vendor/z/1.0/c.bin', small);
    ok(findDuplicates(root).bad.length === 0, 'no duplicate: clean');
    put('apps/cadcraft/assets/vendor/x/1.0/a.wasm', big);
    let r = findDuplicates(root);
    ok(r.bad.length === 1 && r.bad[0].files.length === 2 && r.wasted === big.length, 'a deliberate copy of a 256 KB file is found (and the wasted bytes counted)');
    ok(findDuplicates(root, { allow: [{ files: /\/a\.wasm$/, why: 'test' }] }).bad.length === 0, 'an allow-list entry that names every path of the group lets it pass');
    ok(findDuplicates(root, { allow: [{ files: /^assets\//, why: 'test' }] }).bad.length === 1, 'an entry that names only one of the paths does not');
    ok(findDuplicates(root).groups.every((g) => g.size >= MIN_BYTES), 'files under 256 KB are not looked at (two copies of c.bin pass)');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  ok(ALLOW.length <= 5 && ALLOW.every((a) => a.why.length > 20), `the allow-list is short (${ALLOW.length} entries) and every entry says why`);
}

section('Lane F: the suite always carries an engine a downloadable add-on names (pack/addon-engines.mjs)');
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-engines-'));
  const PUB = path.join(root, 'site'), DEST = path.join(root, 'suite');
  const mk = (f, t = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
  try {
    for (const [lib, ver, big] of [['kiri-moto', '4.7.3', 3000], ['smlib', '1.0.2', 2000], ['cpython-wasi', '3.14.7', 5000]]) {
      for (const f of ['LICENSE', 'SOURCE.txt']) mk(path.join(PUB, 'assets/vendor', lib, ver, f));
      mk(path.join(PUB, 'assets/vendor', lib, ver, 'engine.wasm'), 'w'.repeat(big)); mk(path.join(PUB, 'assets/vendor', lib, ver, 'engine.wasm.map'), 'map'); mk(path.join(PUB, 'assets/vendor', lib, ver, 'notes.md'), 'md');
      fs.symlinkSync(ver, path.join(PUB, 'assets/vendor', lib, 'current'));
    }
    mk(path.join(PUB, 'assets/vendor/nolicense/1.0.0/a.js'));
    // the suite already holds cpython-wasi (an app still names it); nothing names kiri-moto or smlib any more but two add-ons offered to desktop do
    mk(path.join(DEST, 'assets/vendor/cpython-wasi/3.14.7/python.wasm'), 'p');
    const held = { cpython: ['3.14.7'] };
    const versionsOf = (l) => (l === 'cpython-wasi' ? ['3.14.7'] : []);
    const shared = new Map();
    const need = { libs: { 'kiri-moto': { versions: { current: ['slicer-kiri'] } }, smlib: { versions: { current: ['exact-solids'], '1.0.2': ['other'] } }, 'cpython-wasi': { versions: { current: ['python'] } } } };
    const out = carryEngines(need, { DEST, PUB, versionsOf, shared });
    ok(fs.existsSync(path.join(DEST, 'assets/vendor/kiri-moto/4.7.3/engine.wasm')) && fs.existsSync(path.join(DEST, 'assets/vendor/smlib/1.0.2/LICENSE')), 'a library only add-ons name is copied into the shared folder, with LICENSE and SOURCE.txt');
    ok(out['kiri-moto'].version === '4.7.3' && out['kiri-moto'].origin === 'only add-ons name it' && out['kiri-moto'].bytes_added === 3000 + 1 + 1, 'it says which version, why it is there and what it added: ' + JSON.stringify(out['kiri-moto']));
    ok(!fs.existsSync(path.join(DEST, 'assets/vendor/kiri-moto/4.7.3/engine.wasm.map')) && !fs.existsSync(path.join(DEST, 'assets/vendor/kiri-moto/4.7.3/notes.md')), 'maps and notes are left out, as the edition packer does');
    ok(out['cpython-wasi'].origin === 'apps reference it' && out['cpython-wasi'].bytes_added === 0 && fs.readFileSync(path.join(DEST, 'assets/vendor/cpython-wasi/3.14.7/python.wasm'), 'utf8') === 'p', 'a library the suite already holds is not copied again (current = the version the apps pin)');
    ok(out.smlib.addons.join() === 'exact-solids,other' && fs.readdirSync(path.join(DEST, 'assets/vendor/smlib')).join() === '1.0.2', 'two add-ons naming it (current and the literal version) = one folder, both listed');
    ok([...shared.keys()].some((k) => k === 'assets/vendor/kiri-moto/4.7.3/engine.wasm'), 'the carried files are known to the suite (notices, duplicate check)');
    void held;
    let err = ''; try { carryEngines({ libs: { nolicense: { versions: { '1.0.0': ['x'] } } } }, { DEST, PUB, versionsOf }); } catch (e) { err = e.message; }
    ok(/no LICENSE or SOURCE.txt/.test(err), 'a library with no notices stops the pack: ' + err);
    err = ''; try { carryEngines({ libs: { ghost: { versions: { current: ['x'] } } } }, { DEST, PUB, versionsOf }); } catch (e) { err = e.message; }
    ok(/no such library/.test(err), 'a library the site lacks stops the pack: ' + err);
    const pins = vendorPins(DEST, PUB);
    ok(pins['kiri-moto'] === '4.7.3' && pins['cpython-wasi'] === '3.14.7' && pins.smlib === '1.0.2', 'the page states each shared library\'s version: ' + JSON.stringify(pins));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
section('Lane F: a package\'s /assets/vendor/<lib>/current/ is pointed at the suite\'s version by the loader (assets/js/addons.js linkPackage)');
if (SITE) {
  const L = await import(path.join(SITE, 'public_html/assets/scripts/addons.js'));
  const code = "const P = '/assets/vendor/cpython-wasi/current/';\nconst Q = '/assets/vendor/unknown/current/x';\nexport const u = [P, Q, '/assets/vendor/smlib/1.0.2/a'];\n";
  const mkUrl = (b) => 'blob:' + b.size;
  let seen = '';
  const withBlob = async (pins) => { const keep = globalThis.Blob; globalThis.Blob = class extends keep { constructor(parts, o) { super(parts, o); if (o && /javascript/.test(o.type || '')) seen = parts.join(''); } }; try { await L.linkPackage({ 'main.js': code }, { createURL: mkUrl, pins }); } finally { globalThis.Blob = keep; } return seen; };
  const pinned = await withBlob({ 'cpython-wasi': '3.14.7' });
  ok(pinned.includes('/assets/vendor/cpython-wasi/3.14.7/') && !pinned.includes('cpython-wasi/current') && pinned.includes('/assets/vendor/unknown/current/x') && pinned.includes('smlib/1.0.2/a'), 'current becomes the pinned version; an unpinned library and a literal version stay');
  ok((await withBlob(null)).includes('/assets/vendor/cpython-wasi/current/'), 'no pins (the site, a browser app): the code is untouched');
  const doc = { getElementById: (id) => (id === 'cc-vendor-pins' ? { textContent: '{"a":"1.0.0"}' } : null) };
  ok(L.readVendorPins(doc).a === '1.0.0' && L.readVendorPins({ getElementById: () => null }) === null && L.readVendorPins({ getElementById: () => ({ textContent: 'nope' }) }) === null, 'readVendorPins reads the page\'s block, null without one or with junk');
} else console.log('  (CADCRAFT_SITE not set: the loader case is skipped)');
const si = process.argv.indexOf('--suite');
if (si > 0) {
  section('the packed suite: ' + process.argv[si + 1]);
  const r = findDuplicates(path.resolve(process.argv[si + 1]));
  ok(r.bad.length === 0, 'no file of 256 KB or more is stored twice outside the allow-list' + (r.bad.length ? ': ' + r.bad.map((g) => g.files[0]).join(', ') : ''));
  const dir = path.resolve(process.argv[si + 1]);
  const rel = JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8'));
  ok(rel.addon_libs && typeof rel.addon_libs === 'object', 'release.json records addon_libs: ' + JSON.stringify(rel.addon_libs));
  ok(Object.entries(rel.addon_libs || {}).every(([l, i]) => fs.existsSync(path.join(dir, 'assets/vendor', l, i.version, 'LICENSE')) && i.addons.length > 0), 'every library an add-on names is in the shared folder, with its LICENSE, and names the add-ons that need it');
  for (const slug of fs.readdirSync(path.join(dir, 'apps'))) {
    const m = fs.readFileSync(path.join(dir, 'apps', slug, 'index.html'), 'utf8').match(/id="cc-vendor-pins">([^<]*)</);
    ok(m && Object.keys(JSON.parse(m[1])).length > 5 && Object.entries(JSON.parse(m[1])).every(([l, v]) => fs.existsSync(path.join(dir, 'assets/vendor', l, v))), slug + ': the page states the pinned versions and every one is a folder of the suite');
  }
}
done();
