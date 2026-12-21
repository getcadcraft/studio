#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * suite.mjs — the suite packer (docs/0.4-PART2.md H.2, H.8): CadCraft Studio = the hub + the eight apps in one folder,
 * served from one origin, built from the eight browser editions the site's own packer makes (devshell/pack.php
 * --edition browser, session `edition` D.1). Run as root on the site (it runs PHP as www-data). CADCRAFT_SITE names the
 * site's folder (required; the site is not part of this repo).
 *
 *   CADCRAFT_SITE=<site> node pack/suite.mjs [--build dev|x.y] [--apps a,b,…] [--editions <dir>] [--out <dir>] [--zip] [--allow-gate]
 *
 *   --build      the app builds to pack (default dev). Every app at the same build.
 *   --apps       a subset (default: the whole lineup, Catalog order)
 *   --editions   reuse editions packed already: <dir>/<slug>/browser-edition/v<build>/ (default: pack each one now)
 *   --out        where the suite goes (default out/ in this repo): <out>/studio-suite/v<build>/
 *   --zip        also <out>/cadcraft-studio-browser-v<build>.zip (reproducible: sorted, fixed dates) + <out>/SHA256SUMS
 *   --custom     a custom edition for one organisation (0.8 AL.18, pack/custom.mjs): <config.json> names the organisation, its add-ons, defaults and SSO;
 *                the suite goes to <out>/studio-suite-custom/<id>/v<build>/ with custom/ (custom.json, boot.js, MANIFEST.json + MANIFEST.sig) and the
 *                bundling statement + desktop plan beside it. Needs the signing key (CC_HOME/secrets/custom-build-signing.key; --sign-key <file>).
 *   --allow-gate keep an app whose edition fails the license/secrets gate (spikes only; the result must never ship)
 *
 * Layout of <out>/studio-suite/v<build>/ (H.2):
 *   index.html, hub/            the hub (hub/index.html filled in; hub/*.js, hub.css; host.js from the site)
 *   apps/<slug>/index.html      each app's page, rendered again so the apps beside it count (H.6 handoffs), its paths
 *                               moved to the shared folders, the Studio button + channel (hub/window.js) added
 *   apps/<slug>/assets/apps/…   each app's own build;  apps/<slug>/{LICENSE,NOTICE,THIRD_PARTY.md,…,release.json}
 *   apps/<slug>/assets/vendor/  only a library the packer cannot move to the shared folder (pack/vendor-share.mjs says why in release.json "local_why"); since 0.14 SZ.6 the engines
 *                               an app's code finds by a path (Python, CoolProp, RDKit, the slicer, SMLib, fonts, weights) are stored once below, and pack/dupcheck.mjs stops a pack that stores a file of 256 KB+ twice
 *   assets/css, assets/js       the shared shell, stored once (byte-identical in every edition, else kept per app)
 *   assets/vendor/<lib>/<ver>/  every library stored once by version (with LICENSE + SOURCE.txt)
 *   sw.js                       one "Save for offline" worker for the whole folder (a cache per app)
 *   release.json, LICENSE, NOTICE, THIRD_PARTY.md, TRADEMARKS.md, README.md, INSTALL.md, .htaccess, web.config, favicon.*
 * An app whose edition fails to pack (or fails the gate) is left out and listed in release.json "left_out" — never
 * shipped half-built. The finished folder goes through the same license/secrets gate (bin/test-licenses.mjs --tree).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as custom from './custom.mjs';
import * as vendorShare from './vendor-share.mjs';   // 0.14 Studio size (SZ.6)
import { findDuplicates, formatDuplicates } from './dupcheck.mjs';
import { carryEngines, vendorPins } from './addon-engines.mjs';   // 0.14 Studio size (Lane F)   // 0.14 Studio size (SZ.6)

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUDIO = path.dirname(HERE);
const SITE = process.env.CADCRAFT_SITE;
if (!SITE) { console.error('suite: CADCRAFT_SITE is not set: point it at the site\'s folder (its packer, Catalog and license gate)'); process.exit(1); }
const PUB = path.join(SITE, 'public_html');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv.splice(i, 2)[1] : d; };
const flag = (k) => { const i = argv.indexOf(k); return i >= 0 ? (argv.splice(i, 1), true) : false; };
const BUILD = opt('--build', 'dev');
// Unification 2026-12-08: the website's shared scripts moved. A dev build reads the tree. A release reads ITS OWN locked folder,
// assets/releases/<build>/scripts (bin/release-shared.php lock; the same rule as the site's devshell/edition.php edition_release_dir()).
// The held copy is 0.13's files: it answers only for 0.13 and older with no lock. Before 2026-12-10 every release read the held copy,
// so a suite of a later release would have carried 0.13's host.js, add-on kit and i18n beside the new apps.
const LAST_HELD_RELEASE = '0.13';
const SHARED_LOCK = path.join(PUB, 'assets/releases', BUILD);
const newerThan = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; } return false; };
const SHARED_LOCKED = BUILD !== 'dev' && fs.existsSync(path.join(SHARED_LOCK, 'manifest.json'));
const SHARED_JS = BUILD === 'dev' ? path.join(PUB, 'assets/scripts') : SHARED_LOCKED ? path.join(SHARED_LOCK, 'scripts') : path.join(PUB, 'assets/js_TMPUSE');
const ONLY = opt('--apps', null);
const EDITIONS = opt('--editions', null);
const OUT = path.resolve(opt('--out', path.join(STUDIO, 'out')));
const ZIP = flag('--zip');
const ALLOW_GATE = flag('--allow-gate');
// ---- 0.14 SZ.5 (Lane D, add-ons are downloaded, not carried): by default the packed apps carry NO add-on that the Library can hand back as a signed package of the same code
// (devshell/pack.php --unbundle-addons -> AddonUnbundle); Studio downloads them for the signed-in account (hub/addons-studio.js). --bundle-addons keeps every bundled add-on:
// the Apple App Store target (spec § 6: the reviewed binary carries all first-party code, switched on from the account list) and every custom/enterprise suite (--custom) use it.
const BUNDLE_FLAG = flag('--bundle-addons');
const CUSTOM = opt('--custom', null);
const BUNDLE_ADDONS = BUNDLE_FLAG || !!CUSTOM || process.env.CC_SUITE_BUNDLE_ADDONS === '1';   // 0.14 SZ.5 (see the block above)
const SIGN_KEY = opt('--sign-key', path.join(process.env.CC_HOME || '/var/www/CADCRAFT', 'secrets', 'custom-build-signing.key'));
if (!/^(dev|\d{1,3}\.\d{1,3}(\.\d{1,3})?)$/.test(BUILD)) die('--build takes dev or x.y');
if (BUILD !== 'dev' && !SHARED_LOCKED && newerThan(BUILD, LAST_HELD_RELEASE)) die(`release ${BUILD} has no locked shared files (${path.join(SHARED_LOCK, 'manifest.json')} is missing): lock them first, sudo -u www-data php bin/release-shared.php lock ${BUILD}. Nothing was packed from the held copies (those are ${LAST_HELD_RELEASE}'s files).`);

function die(m) { console.error('suite: ' + m); process.exit(1); }
// sudo drops the environment: CADCRAFT_SITE goes along explicitly (catalog.php and render-suite.php need it).
const asWww = process.getuid && process.getuid() === 0 ? (cmd, args, o = {}) => spawnSync('sudo', ['-u', 'www-data', 'env', `CADCRAFT_SITE=${SITE}`, cmd, ...args], { encoding: 'utf8', ...o })
  : (cmd, args, o = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...o });
const read = (f) => fs.readFileSync(f, 'utf8');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const exists = (f) => fs.existsSync(f);
const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
});
const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };
const SCRATCH = /(^|\/)[^/]*\.tmp(-[^/]*)?$|(^|\/)\.DS_Store$/;   // FX.1058: scratch files (*.tmp, *.tmp-unused, *.tmp-check ...) never ship
const copyDir = (from, to) => { for (const r of walk(from)) { if (SCRATCH.test(r)) continue; copy(path.join(from, r), path.join(to, r)); } };
const jsonEmbed = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/'/g, '\\u0027');

// ------------------------------------------------------------------ the lineup and the editions

const cat = asWww('php', [path.join(HERE, 'catalog.php')]);
if (cat.status !== 0) die('catalog.php failed: ' + cat.stderr);
const CATALOG = JSON.parse(cat.stdout);
// A custom edition's config is read and checked first: a bad config stops here, before any app is packed.
let CFG = null, CFG_DIR = null;
if (CUSTOM) {
  CFG_DIR = path.dirname(path.resolve(CUSTOM));
  const units = await import(pathToFileURL(path.join(SITE, 'lib/units/unit-table.js')).href);
  const chk = custom.checkConfig(JSON.parse(read(path.resolve(CUSTOM))), { slugs: CATALOG.apps.map((a) => a.slug), unitOk: (kind, id) => units.unit(id)?.kind === kind });
  if (!chk.cfg) die('custom config:\n  ' + chk.errors.join('\n  '));
  CFG = chk.cfg;
  if (!fs.existsSync(SIGN_KEY)) die(`no signing key at ${SIGN_KEY}: create it once with  node pack/custom.mjs --create-key  (never inside a repo)`);
}
const SLUGS = ONLY ? ONLY.split(',').map((s) => s.trim()).filter(Boolean) : (CFG?.apps || CATALOG.apps.map((a) => a.slug));
for (const s of SLUGS) if (!CATALOG.apps.some((a) => a.slug === s)) die('unknown app ' + s);

const WORK = process.env.CC_SUITE_WORK ? path.resolve(process.env.CC_SUITE_WORK) : path.join(STUDIO, 'work');   // 0.14 SZ.6: CC_SUITE_WORK = a private scratch folder, so two packs at once (several lanes) do not overwrite each other's page-*/sib-* files
fs.mkdirSync(WORK, { recursive: true });
try { spawnSync('chown', ['www-data:www-data', WORK]); } catch { /* not root */ }

const leftOut = [];
const eds = {};
for (const slug of SLUGS) {
  let dir;
  if (EDITIONS) {
    dir = path.join(path.resolve(EDITIONS), slug, 'browser-edition', 'v' + BUILD);
    if (!exists(path.join(dir, 'index.html'))) { leftOut.push({ slug, reason: 'no edition at ' + dir }); continue; }
    // pack.php leaves a gate-failed edition on disk for inspection: check each one again here.
    const g = spawnSync('node', [path.join(SITE, 'bin/test-licenses.mjs'), '--tree', dir], { encoding: 'utf8' });
    if (g.status !== 0 && !ALLOW_GATE) { leftOut.push({ slug, reason: 'license/secrets gate: ' + (g.stdout.match(/✗ .*/) || [lastLine(g.stdout)])[0] }); console.log(`-- ${slug}: left out (gate)`); continue; }
  } else {
    const out = path.join(WORK, 'editions', slug);
    const r = asWww('php', [path.join(SITE, 'devshell/pack.php'), slug, out, '--edition', 'browser', '--build', BUILD, '--force', ...(BUNDLE_ADDONS ? [] : ['--unbundle-addons'])]);
    dir = path.join(out, 'browser-edition', 'v' + BUILD);
    if (r.status === 2 && !ALLOW_GATE) { leftOut.push({ slug, reason: 'license/secrets gate: ' + lastLine(r.stdout + r.stderr) }); console.log(`-- ${slug}: left out (gate)`); continue; }
    if (r.status !== 0 && r.status !== 2) { leftOut.push({ slug, reason: 'pack failed: ' + lastLine(r.stderr || r.stdout) }); console.log(`-- ${slug}: left out (${lastLine(r.stderr || r.stdout)})`); continue; }
  }
  eds[slug] = dir;
  console.log(`== ${slug}: edition ${path.relative(STUDIO, dir) || dir}`);
}
function lastLine(s) { return String(s || '').trim().split('\n').filter(Boolean).pop() || ''; }
const INCLUDED = SLUGS.filter((s) => eds[s]);
if (!INCLUDED.length) die('no app could be packed: ' + JSON.stringify(leftOut));

// 0.14 Studio size (Lane H): Studio carries only each app's English help index; the rest of help comes from the site (HelpPayload) and is
// saved on the device. The editions' own packer already leaves it out; this keeps an edition packed by an older packer (--editions) honest
// too. Same rule as devshell/edition.php: no help.en.js = nothing left out.
for (const slug of INCLUDED) {
  const hd = path.join(eds[slug], 'assets/apps', slug, BUILD, 'help');
  const en = path.join(hd, 'help.en.js');
  if (!exists(en)) continue;
  const t = read(en);
  if (!t.includes('"remote":1') && t.includes('{"format":"cadcraft-help",')) fs.writeFileSync(en, t.replace('{"format":"cadcraft-help",', '{"format":"cadcraft-help","remote":1,'));
  const extra = fs.readdirSync(hd).filter((f) => f !== 'help.en.js' && /^help(\.[A-Za-z0-9-]+)*\.js$/.test(f));
  if (extra.length) die(`${slug}: the edition still carries ${extra.length} help files (${extra[0]} …): pack it again with the current devshell/edition.php`);
}

const manifestOf = (slug) => JSON.parse(read(path.join(eds[slug], 'assets/apps', slug, BUILD, 'manifest.json')));
const releaseOf = (slug) => JSON.parse(read(path.join(eds[slug], 'release.json')));

// ------------------------------------------------------------------ the suite folder

const DEST = CFG ? path.join(OUT, 'studio-suite-custom', CFG.id, 'v' + BUILD) : path.join(OUT, 'studio-suite', 'v' + BUILD);
fs.rmSync(DEST, { recursive: true, force: true });
fs.mkdirSync(DEST, { recursive: true });

// Shared shell + libraries: a path is shared when every edition that has it has the same bytes.
const shared = new Map();       // rel path (assets/css/x, assets/js/x, assets/vendor/lib/ver/...) → sha
const conflict = new Set();
const isSharable = (r) => /^assets\/(css|js)\/[^/]+$/.test(r) || /^assets\/js\/compute\/[^/]+$/.test(r) || /^assets\/vendor\/[a-z0-9._-]+\/[^/]+\//.test(r) || /^assets\/lang\/shell\/[^/]+\.json$/.test(r) || /^favicon[^/]*$/.test(r);
for (const slug of INCLUDED) {
  for (const r of walk(eds[slug])) {
    if (!isSharable(r)) continue;
    const h = sha256(fs.readFileSync(path.join(eds[slug], r)));
    if (shared.has(r) && shared.get(r) !== h) conflict.add(r);
    else shared.set(r, h);
  }
}
const libOf = (r) => (r.match(/^assets\/vendor\/([a-z0-9._-]+\/[^/]+)\//) || [])[1] || null;
const badLibs = new Set([...conflict].map(libOf).filter(Boolean));     // a library differing anywhere stays per app

// ---- 0.14 Studio size (SZ.6, owner 2026-12-06: shared engines stored once). A library an app's own code finds by a path counted from its own file (the FX.426 idiom
// new URL('../../../../' + VENDOR_PATH.slice('/assets/'.length), import.meta.url)) used to stay inside every app that names it: Python's runtime eight times, CoolProp, RDKit,
// the slicer, SMLib, the denoiser weights, fonts. pack/vendor-share.mjs knows the few kinds of such references (R1-R4 there); for a library that is the same bytes in every
// app it moves the hops so they end at the suite's shared assets/ folder, and only a library it cannot read stays per app (and says why: apps' release.json "local_why").
const versionsOf = (lib) => [...new Set([...shared.keys()].map((k) => (k.match(new RegExp('^assets/vendor/' + lib.replace(/[.]/g, '\\.') + '/([^/]+)/')) || [])[1]).filter(Boolean))];
const isBadLib = (lib) => [...badLibs].some((b) => b.split('/')[0] === lib);
/** The plan for one app: its build's .js files read once; { local: Map(lib → why), rewrite(...) }. */
function vendorPlan(slug) {
  const dir = path.join(eds[slug], 'assets/apps', slug, BUILD), files = new Map();
  for (const r of walk(dir)) if (/\.js$/.test(r)) files.set(r, read(path.join(dir, r)));
  return vendorShare.plan(files, { versionsOf, bad: isBadLib });
}
const vendorRefsToCheck = [];   // { slug, file, lib, ver }: every rewritten reference, checked against the finished folder below

// The hub's languages (also the app windows' Studio words, suitePage below).
const langs = {};
for (const f of fs.readdirSync(path.join(STUDIO, 'hub/lang')).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f))) {
  const j = JSON.parse(read(path.join(STUDIO, 'hub/lang', f)));
  langs[j['@locale']] = { name: j['@name'], strings: Object.fromEntries(Object.entries(j).filter(([k]) => !k.startsWith('@'))) };
}
// The lineup's descriptions (each app's role, tagline, short: catalog.<slug>.<field>) in every language the hub speaks,
// from the site's assets/lang/catalog/<locale>.json (Catalog reads the English there; session lang owns these files).
for (const [loc, l] of Object.entries(langs)) {
  const f = path.join(PUB, 'assets/lang/catalog', loc + '.json');
  if (!exists(f)) continue;
  for (const [k, v] of Object.entries(JSON.parse(read(f)))) if (k.startsWith('catalog.') && k.split('.')[1] !== 'supercadcraft') l.strings[k] = v;   // never SuperCad Studio's copy: a separate commercial product
}
const suiteApps = [];
const siblingsFor = (slug) => Object.fromEntries(INCLUDED.filter((s) => s !== slug).map((s) => [s, { accepts: manifestOf(s).accepts || [] }]));
const hubWords = JSON.parse(read(path.join(STUDIO, 'hub/lang/en.json')));
const fillWords = (s) => String(s).replace(/\{name\}/g, hubWords['studio.name']).replace(/\{short\}/g, hubWords['studio.short']);

for (const slug of INCLUDED) {
  const ed = eds[slug];
  const vplan = vendorPlan(slug);   // 0.14 Studio size (SZ.6): replaces the old "any library named by the app's own code stays per app"
  const local = new Set(vplan.local.keys());
  const keepLocal = (r) => { const l = libOf(r); return !!l && (local.has(l.split('/')[0]) || badLibs.has(l)); };
  const appDir = path.join(DEST, 'apps', slug);
  // Files: the build, its local libraries, its notices; shared files once at the root.
  for (const r of walk(ed)) {
    if (/^(index\.html|sw\.js|\.htaccess|web\.config|INSTALL\.md|README\.md|\.edition-notes\.json)$/.test(r)) continue;
    if (SCRATCH.test(r)) continue;   // FX.1058
    const from = path.join(ed, r);
    if (isSharable(r) && !conflict.has(r) && !keepLocal(r)) { if (!exists(path.join(DEST, r))) copy(from, path.join(DEST, r)); continue; }
    copy(from, path.join(appDir, r));
    // 0.14 Studio size (SZ.6): the app's own code finds a shared library by hops that end at the suite's shared assets/ folder (vendor-share.mjs)
    if (r.startsWith(`assets/apps/${slug}/${BUILD}/`) && r.endsWith('.js')) {
      const dst = path.join(appDir, r), dir = path.dirname(dst);
      const rel = (p) => path.relative(dir, p).split(path.sep).join('/');
      const done = vplan.rewrite(r.slice(`assets/apps/${slug}/${BUILD}/`.length), fs.readFileSync(dst, 'utf8'), rel(path.join(DEST, 'assets')), rel(DEST));
      if (done.refs.length) { fs.writeFileSync(dst, done.text); for (const x of done.refs) vendorRefsToCheck.push({ slug, file: r, ...x }); }
    }
    // shell-mount.js imports skill-packs.js by an absolute path (a page under a prefix cannot reach it): make it relative to the suite's shared copy.
    if (/shell-mount\.js$/.test(r)) {
      const dst = path.join(appDir, r), txt = fs.readFileSync(dst, 'utf8');
      // Two apps (ModelCraft, PartCraft) write it relative to their own edition ('../../../js/skill-packs.js'), which in the suite points at
      // apps/<slug>/assets/js/ where the shared file no longer is (a 404 found 2026-12-06): both forms go to the suite's one copy.
      const forms = ["import('/assets/js/skill-packs.js')", "import('../../../js/skill-packs.js')"].filter((f) => txt.includes(f));
      if (forms.length && !exists(path.join(appDir, 'assets/js/skill-packs.js'))) {
        const rel = path.relative(path.dirname(dst), path.join(DEST, 'assets/js/skill-packs.js')).split(path.sep).join('/');
        let out = txt; for (const f of forms) out = out.split(f).join(`import('${rel}')`);
        fs.writeFileSync(dst, out);
      }
    }
  }
  // The page: rendered again with its siblings (after checking a plain render still equals the edition's own page).
  const plain = path.join(WORK, `sib-${slug}-0.json`), sib = path.join(WORK, `sib-${slug}.json`);
  const o0 = path.join(WORK, `page-${slug}-0.html`), o1 = path.join(WORK, `page-${slug}.html`);
  fs.writeFileSync(plain, '{}');
  fs.writeFileSync(sib, JSON.stringify(siblingsFor(slug)));
  for (const f of [plain, sib]) try { fs.chownSync(f, 33, 33); } catch { /* not root */ }
  const r0 = asWww('php', [path.join(HERE, 'render-suite.php'), slug, BUILD, ed, plain, o0]);
  if (r0.status !== 0) die(`${slug}: render failed: ${r0.stderr}`);
  if (read(o0) !== read(path.join(ed, 'index.html'))) die(`${slug}: a plain re-render differs from the edition's index.html — the app's source changed since this edition was packed (run without --editions), or devshell/edition.php changed how it stages the page (update pack/render-suite.php)`);
  const r1 = asWww('php', [path.join(HERE, 'render-suite.php'), slug, BUILD, ed, sib, o1]);
  if (r1.status !== 0) die(`${slug}: suite render failed: ${r1.stderr}`);
  // The website is the master: a packaged page that lacks what the website's page carries (body classes, shell scripts, stylesheets and their
  // order, data blocks, Settings switches, layouts) stops the pack. 2026-12-07: desktop 0.13 shipped with old dialogs because nothing compared them.
  const par = asWww('php', [path.join(HERE, 'parity.php'), slug, BUILD, o1]);
  if (par.status !== 0) die(`${slug}: the packaged page differs from the website's:\n${par.stdout || ''}${par.stderr || ''}`);
  const page = suitePage(slug, read(o1), (r) => isSharable(r) && !conflict.has(r) && !keepLocal(r));
  fs.writeFileSync(path.join(appDir, 'index.html'), page.html);
  const rel = releaseOf(slug);
  const app = CATALOG.apps.find((a) => a.slug === slug);
  suiteApps.push({ ...app, release: String(rel.release), packed_at: rel.packed_at, notes: rel.notes || null,
    libs: rel.libs || {}, accepts_handoff: (manifestOf(slug).accepts || []).includes('handoff'), offline: page.offline, local_libs: [...local].sort(), local_why: Object.fromEntries(vplan.local) });
  console.log(`   ${slug}: page rewritten (${page.moved} shared paths, ${Object.keys(siblingsFor(slug)).length} siblings, local libs: ${[...local].join(', ') || 'none'})`);
  for (const [l, why] of vplan.local) console.log(`      stays in ${slug}: ${l}: ${why}`);   // 0.14 Studio size (SZ.6)
}

/** An app page inside the suite: shared paths moved up two folders, handoff URLs to the sibling folders, the edition
 *  flags updated, the offline list relative to the suite's folder, and the Studio window script added. */
function suitePage(slug, html, isShared) {
  let moved = 0;
  const up = (u) => {                                   // "./assets/vendor/three/0.186.1/x.js" → "../../assets/…" when shared
    const m = /^\.\/(.*)$/.exec(u);
    if (!m) return u;
    const r = m[1].split(/[?#]/)[0];
    const asFile = r.endsWith('/') ? r + '__dir__' : r;
    if (isShared(asFile) || (r.endsWith('/') && [...shared.keys()].some((k) => k.startsWith(r) && isShared(k)))) { moved++; return '../../' + m[1]; }
    return u;
  };
  // Attributes and import-map / JSON strings that start with ./ (the edition writes every URL that way).
  let out = html.replace(/((?:src|href|data-[a-z0-9-]+)=")(\.\/[^"]*)"/g, (all, a, u) => a + up(u) + '"');
  out = out.replace(/<script type="importmap">([\s\S]*?)<\/script>/, (all, j) => {
    const map = JSON.parse(j);
    for (const k of Object.keys(map.imports || {})) map.imports[k] = up(map.imports[k]);
    return '<script type="importmap">' + JSON.stringify(map) + '</script>';
  });
  // Handoffs between apps: render.php writes "/<slug>" (the edition area has no path); the sibling is ../<slug>/.
  out = out.replace(/(data-[a-z0-9-]+-url)="\/([a-z0-9-]+)"/g, (all, a, s) => (INCLUDED.includes(s) ? `${a}="../${s}/index.html"` : all));
  // Edition flags: handoff on (the apps sit side by side), and say it is the suite.
  out = out.replace(/(<script type="application\/json" id="cc-edition">)([\s\S]*?)(<\/script>)/, (all, a, j, b) => {
    const d = JSON.parse(j);
    d.handoff = true;
    d.suite = 'studio';
    return a + jsonEmbed(d) + b;
  });
  // Offline: one worker for the suite; URLs relative to the suite's folder.
  let offline = [];
  out = out.replace(/(<script type="application\/json" id="cc-offline">)([\s\S]*?)(<\/script>)/, (all, a, j, b) => {
    const d = JSON.parse(j);
    const toRoot = (u) => { const r = String(u).replace(/^\.\//, ''); return (isShared(r) ? '' : `apps/${slug}/`) + r; };
    d.urls = [...new Set((d.urls || []).map(toRoot))];
    d.page = `apps/${slug}/`;
    d.sw = '../../sw.js';
    d.scope = '../../';
    d.key = 'studio/' + slug;
    offline = d.urls;
    return a + jsonEmbed(d) + b;
  });
  // Every window.* word in every hub language (window.js picks the page's), {{…}} fills done here.
  const words = Object.fromEntries(Object.entries(langs).map(([loc, l]) => [loc, Object.fromEntries(Object.entries(l.strings)
    .filter(([k]) => k.startsWith('window.')).map(([k, v]) => [k, k.startsWith('window.live.') ? v : typeof v === 'string' ? fillWords(v) : Object.fromEntries(Object.entries(v).map(([f, x]) => [f, fillWords(x)]))]))]));
  // (window.live.* keep their {fills}: {name} there is a person, filled in the window.)
  out = out.replace('</head>', `  <script type="application/json" id="studio-window-lang">${jsonEmbed(words)}</script>\n  <script type="module" src="../../hub/window.js"></script>\n</head>`);
  return { html: out, moved, offline };
}

// ------------------------------------------------------------------ the hub

const HUB_FILES = ['hub.js', 'hub.css', 'route.js', 'routes.gen.js', 'formats-feed.js', 'channel.js', 'handoff.js', 'cloud.js', 'news.js', 'updates.js', 'avatar.js', 'window.js', 'connect-ai.js', 'drag.js', 'window-drag.js', 'machines.js', 'machines-ui.js', 'hosted.js', 'standards-card.js', 'activity-card.js', 'ask-key-card.js', 'ask-engine.js', 'undo-journal.js', 'headless.js', 'white-label.js'];
// Owner 2026-12-11: which app opens which file comes from the /formats list, read at build time (hub/routes.gen.js).
{ const g = spawnSync(process.execPath, [path.join(STUDIO, 'tools/gen-routes.mjs')], { encoding: 'utf8' }); if (g.status !== 0) { console.error(g.stdout + g.stderr); process.exit(1); } }
for (const f of HUB_FILES) copy(path.join(STUDIO, 'hub', f), path.join(DEST, 'hub', f));
// Studio Live's window and hub modules (0.5 LV.6 / LV.7 / LV.23).
for (const f of fs.readdirSync(path.join(STUDIO, 'hub/live')).filter((f) => /\.(js|css)$/.test(f))) copy(path.join(STUDIO, 'hub/live', f), path.join(DEST, 'hub/live', f));
copy(path.join(SHARED_JS, 'host.js'), path.join(DEST, 'hub/host.js'));
copy(path.join(PUB, '../tools/mcp/clients.mjs'), path.join(DEST, 'hub/clients.mjs'));
copy(path.join(PUB, '../tools/mcp/byok.mjs'), path.join(DEST, 'hub/byok.mjs'));   // AC.11: Studio's AI engine, beside the key card; ask-engine.js passes it down to every app window (owner 2026-11-20). No app build holds a copy
copy(path.join(SHARED_JS, 'ai-activity.js'), path.join(DEST, 'hub/ai-activity.js'));   // AC.13: the one log, beside its card
copy(path.join(SHARED_JS, 'ai-standards.js'), path.join(DEST, 'hub/ai-standards.js'));   // AC.14: the one cleaner, beside the card
copy(path.join(PUB, '../tools/mcp/packs.mjs'), path.join(DEST, 'hub/packs.mjs'));              // skill packs + starters + the firm's standards, mounted on the hub's dispatcher

// ---- 0.14 SZ.5 (Lane D): the hub downloads the account's add-ons (hub/addons-studio.js). It needs the package store the apps' loader reads (addons.js, no imports) and the build's own
// trust check (addons/trust.js: the public key the packages are signed with); the same bytes every app window already carries, kept once more beside the hub.
const ADDONS_HUB = ['hub/addons-studio.js', 'hub/addons-kit/addons.js', 'hub/addons-kit/trust.js', 'hub/addons-kit/bundled.json'];
copy(path.join(STUDIO, 'hub/addons-studio.js'), path.join(DEST, 'hub/addons-studio.js'));
copy(path.join(SHARED_JS, 'addons.js'), path.join(DEST, 'hub/addons-kit/addons.js'));
{
  const lead = INCLUDED.find((sl) => exists(path.join(DEST, 'apps', sl, 'assets/apps', sl, BUILD, 'addons/trust.js')));
  if (!lead) die('no packed app carries addons/trust.js: the hub cannot check an add-on package');
  copy(path.join(DEST, 'apps', lead, 'assets/apps', lead, BUILD, 'addons/trust.js'), path.join(DEST, 'hub/addons-kit/trust.js'));
}
// what each packed app still carries in its own addons/ folder (the hub does not download an add-on every app that runs it already has)
{
  const kept = {};
  for (const sl of INCLUDED) {
    const base = path.join(DEST, 'apps', sl, 'assets/apps', sl, BUILD, 'addons');
    let names = []; try { names = JSON.parse(read(path.join(base, 'index.json'))).addons || []; } catch { names = []; }
    kept[sl] = names.map((n) => { try { return JSON.parse(read(path.join(base, n, 'addon.json'))).id || n; } catch { return n; } });
  }
  fs.writeFileSync(path.join(DEST, 'hub/addons-kit/bundled.json'), JSON.stringify(kept));
}
// AC.3: the hosted connector's client runs in the hub page: the same file, with its three Node-only lines made browser-safe.
{
  let hc = fs.readFileSync(path.join(PUB, '../tools/mcp/hosted-client.mjs'), 'utf8');
  const swaps = [["import os from 'node:os';", "const os = { homedir: () => '' };"],
    ["Buffer.from(v, 'utf8').toString('base64')", "btoa(String.fromCharCode(...new TextEncoder().encode(v)))"],
    ["Buffer.byteLength(JSON.stringify(a))", "new TextEncoder().encode(JSON.stringify(a)).length"]];
  for (const [a, b] of swaps) { if (!hc.includes(a)) die('hosted-client.mjs changed: ' + a); hc = hc.replace(a, b); }
  fs.writeFileSync(path.join(DEST, 'hub/hosted-client.mjs'), hc);
}   // AC.2: the AI-app list Connect your AI uses (one source)
if (!exists(path.join(DEST, 'assets/js/i18n.js'))) copy(path.join(SHARED_JS, 'i18n.js'), path.join(DEST, 'assets/js/i18n.js'));
// The apps' shell-mount.js import this by an absolute path the edition packer does not follow (found 2026-10-28; the web editions have the same gap, listed for shell).
if (!exists(path.join(DEST, 'assets/js/skill-packs.js'))) copy(path.join(SHARED_JS, 'skill-packs.js'), path.join(DEST, 'assets/js/skill-packs.js'));
const icons = (shared.size && [...shared.keys()].map((k) => (k.match(/^assets\/vendor\/bootstrap-icons\/([^/]+)\//) || [])[1]).find(Boolean)) || null;
if (!icons) die('no Bootstrap Icons in the editions');
const hubFiles = ['index.html', 'favicon.svg', 'assets/css/tokens.css', 'assets/js/i18n.js', ...HUB_FILES.map((f) => 'hub/' + f), 'hub/host.js', 'hub/clients.mjs', 'hub/hosted-client.mjs', 'hub/ai-standards.js', 'hub/ai-activity.js', 'hub/packs.mjs', 'assets/js/skill-packs.js',
  ...fs.readdirSync(path.join(DEST, 'hub/live')).map((f) => 'hub/live/' + f),
  ...walk(path.join(DEST, 'assets/vendor/bootstrap-icons', icons)).filter((r) => /\.(css|woff2?)$/.test(r)).map((r) => `assets/vendor/bootstrap-icons/${icons}/${r}`),
  ...walk(path.join(DEST, 'assets/vendor')).filter((r) => /^(archivo|noto-sans-lao)\//.test(r) && r.endsWith('.woff2')).map((r) => 'assets/vendor/' + r)];   // noto-sans-lao: GH.21
hubFiles.push(...ADDONS_HUB);   // 0.14 SZ.5
const suiteJson = {
  format: 'cadcraft-suite', version: 1, name: hubWords['studio.name'], build: BUILD,
  apps: suiteApps.map(({ libs, local_libs, local_why, ...a }) => a),
  left_out: leftOut,
  langs: Object.entries(langs).map(([code, l]) => ({ code, name: l.name })),
  offline: { key: 'studio/hub', page: './', urls: hubFiles.filter((r) => r !== 'index.html') },
};
let hub = read(path.join(STUDIO, 'hub/index.html'));
const fill = {
  LOCALE: 'en', TITLE: hubWords['studio.name'], ICONS: icons, VERSION: BUILD === 'dev' ? hubWords['tile.dev'] : BUILD,
  VERSION_KEY: BUILD === 'dev' ? 'tile.dev' : '', EDITION_KEY: 'edition.browser', NOSCRIPT: hubWords.noscript,
  LANG: jsonEmbed({ locale: 'en', chain: ['en'], strings: langs.en.strings }),
  LANGS: jsonEmbed(Object.fromEntries(Object.entries(langs).map(([k, l]) => [k, l.strings]))),
  SUITE: jsonEmbed(suiteJson),
};
hub = hub.replace(/\{\{([A-Z_]+)\}\}/g, (all, k) => (k in fill ? (/^(LANG|LANGS|SUITE)$/.test(k) ? fill[k] : escapeHtml(fill[k])) : die('hub template: unknown {{' + k + '}}')));
fs.writeFileSync(path.join(DEST, 'index.html'), hub);
function escapeHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
copy(path.join(HERE, 'sw.js'), path.join(DEST, 'sw.js'));

// ---- 0.14 Studio size (Lane F, Part 2: owner 2026-12-06 "Studio always carries any engine a downloadable add-on names"). The edition packer copies a library when the app build still
// references it; once an add-on is downloaded instead of bundled, nothing in the pack may name its engine any more. Rule: the suite carries, ONCE in the shared folder, every vendor library
// named by any add-on that (a) one of these apps could get from the Library (a signed package of its newest stable version serves the app: dropped by AddonUnbundle or never bundled) and (b) is
// offered to the desktop edition. What an add-on names is recorded per package and variant by bin/addon-package.php (AddonVendor); devshell/addon-vendor.php lists it. A library no app
// references any more is carried all the same (the add-on is offered to desktop, so the engine must be there). A suite that bundles every add-on (--bundle-addons, custom suites) keeps
// the old rule: the editions' own copies. A downloaded add-on reaches the engine by its absolute /assets/vendor/<lib>/<version>/ address (the suite is the origin root); `current` in a
// package is pinned by the loader to the versions the page states (<script id="cc-vendor-pins">, written below; assets/js/addons.js linkPackage).
let addonLibs = {};   // lib → { version, addons: [ids], origin, bytes_added } (release.json "addon_libs")
if (!BUNDLE_ADDONS) {
  const rv = asWww('php', [path.join(SITE, 'devshell/addon-vendor.php'), '--apps', INCLUDED.join(','), '--edition', 'desktop']);
  if (rv.status !== 0) die('addon-vendor.php failed: ' + lastLine(rv.stderr || rv.stdout));
  try { addonLibs = carryEngines(JSON.parse(rv.stdout), { DEST, PUB, versionsOf, shared, log: (m) => console.log('   ' + m) }); } catch (e) { die(String(e.message || e)); }
  const tag = `<script type="application/json" id="cc-vendor-pins">${jsonEmbed(vendorPins(DEST, PUB))}</script>`;
  for (const slug of INCLUDED) {
    const f = path.join(DEST, 'apps', slug, 'index.html'), h = read(f);
    if (!h.includes('id="cc-vendor-pins"')) fs.writeFileSync(f, h.replace('</head>', tag + '\n</head>'));
  }
}

// ------------------------------------------------------------------ notices, docs, release.json

const first = eds[INCLUDED[0]];
for (const f of ['LICENSE', 'TRADEMARKS.md', '.htaccess', 'web.config']) if (exists(path.join(first, f))) copy(path.join(first, f), path.join(DEST, f));
const sharedLibs = [...new Set([...shared.keys()].map(libOf).filter(Boolean))].filter((l) => exists(path.join(DEST, 'assets/vendor', l))).sort();
fs.writeFileSync(path.join(DEST, 'NOTICE'), `CadCraft Studio and the CadCraft apps\nCopyright the CadCraft authors. Licensed under the Apache License, Version 2.0 (LICENSE).\n\n` +
  `CadCraft and the app names are trademarks of the CadCraft project; see TRADEMARKS.md.\nEach app's own notice: apps/<app>/NOTICE.\n`);
fs.writeFileSync(path.join(DEST, 'THIRD_PARTY.md'), ['# Third-party software in CadCraft Studio', '',
  'Studio itself (index.html, hub/, sw.js) is Apache-2.0 and uses no library of its own beyond the ones below.', '',
  '## Shared by the apps (stored once)', '',
  ...sharedLibs.map((l) => `- \`${l}\` — license: \`assets/vendor/${l}/LICENSE\`, source: \`assets/vendor/${l}/SOURCE.txt\``), '',
  '## Each app', '', ...INCLUDED.map((s) => `- ${CATALOG.apps.find((a) => a.slug === s).name}: \`apps/${s}/THIRD_PARTY.md\``), ''].join('\n'));
const tmpl = read(path.join(HERE, 'INSTALL.md'));
fs.writeFileSync(path.join(DEST, 'INSTALL.md'), tmpl.replace(/\{\{NAME\}\}/g, hubWords['studio.name']).replace(/\{\{BUILD\}\}/g, BUILD)
  .replace(/\{\{APPS\}\}/g, suiteApps.map((a) => `- ${a.name} (${a.release === 'dev' ? 'development build' : 'version ' + a.release}): \`apps/${a.slug}/\``).join('\n')));
fs.writeFileSync(path.join(DEST, 'README.md'), `# ${hubWords['studio.name']} — browser edition\n\nThe hub and ${INCLUDED.length === 8 ? 'all eight' : INCLUDED.length} CadCraft apps in one folder. ` +
  `Put the folder on any web server and open it; see INSTALL.md.\n` + (leftOut.length ? `\nNot in this build: ${leftOut.map((l) => l.slug).join(', ')} (see release.json).\n` : ''));
const files = walk(DEST).filter((r) => r !== 'release.json');
const bytes = files.reduce((n, r) => n + fs.statSync(path.join(DEST, r)).size, 0);
const release = {
  format: 'cadcraft-suite', version: 1, app: 'studio', name: hubWords['studio.name'], edition: 'browser', release: BUILD,
  packed_at: suiteApps.map((a) => a.packed_at).filter(Boolean).sort().pop() || null, license: 'Apache-2.0',   // the newest edition's: same editions → same zip
  apps: suiteApps.map((a) => ({ slug: a.slug, name: a.name, release: a.release, packed_at: a.packed_at, libs: a.libs, local_libs: a.local_libs, local_why: a.local_why })),
  ...(CFG ? { custom: { id: CFG.id, organisation: CFG.organisation } } : {}),
  left_out: leftOut, shared_libs: sharedLibs, addon_libs: addonLibs, files: files.length, bytes_before_this_file: bytes,
  sizes: { suite: bytes, apps_if_separate: INCLUDED.reduce((n, s) => n + walk(eds[s]).reduce((m, r) => m + fs.statSync(path.join(eds[s], r)).size, 0), 0) },
};
fs.writeFileSync(path.join(DEST, 'release.json'), JSON.stringify(release, null, 2) + '\n');
console.log(`== suite: ${path.relative(STUDIO, DEST)} — ${INCLUDED.length} apps, ${files.length + 1} files, ${(bytes / 1048576).toFixed(1)} MB ` +
  `(the editions separately: ${(release.sizes.apps_if_separate / 1048576).toFixed(1)} MB)` + (leftOut.length ? `; left out: ${leftOut.map((l) => l.slug).join(', ')}` : ''));

// ------------------------------------------------------------------ the custom edition (0.8 AL.18): the organisation's add-ons, defaults, label, signature

let CUSTOM_STATEMENT = null;
if (CFG) {
  const ids = path.join(WORK, `custom-addons-${CFG.id}.json`);
  fs.writeFileSync(ids, JSON.stringify({ seats: CFG.seats, addons: CFG.addons }));
  try { fs.chownSync(ids, 33, 33); } catch { /* not root */ }
  const ca = asWww('php', [path.join(HERE, 'custom-addons.php'), ids]);
  if (ca.status !== 0) die('custom-addons.php failed: ' + (ca.stderr || ca.stdout));
  const got = JSON.parse(ca.stdout);
  if (got.refused.length) die('add-ons that cannot go in this build:\n  ' + got.refused.map((r) => `${r.id}: ${r.why}`).join('\n  '));
  const firstParty = {};
  for (const slug of INCLUDED) {
    const idx = path.join(DEST, 'apps', slug, 'assets/apps', slug, BUILD, 'addons/index.json');
    firstParty[slug] = new Set(exists(idx) ? JSON.parse(read(idx)).addons : []);
  }
  const outside = got.items.filter((i) => !i.first_party);
  for (const i of got.items.filter((x) => x.first_party)) {
    if (!INCLUDED.some((s) => firstParty[s].has(i.id))) die(`add-on ${i.id} is first-party but is not bundled in any app of this ${BUILD} build`);
  }
  const logoName = CFG.branding.logo;
  let logoBytes = null;
  if (logoName) {
    logoBytes = fs.readFileSync(path.join(CFG_DIR, logoName));
    const why = custom.checkLogo(logoBytes, logoName);
    if (why) die(`branding.logo ${logoName}: ${why}`);
  }
  const plan = { apps: INCLUDED, build: BUILD, firstParty, logoBytes, logoName,
    addonsPlan: outside.map((i) => ({ id: i.id, version: i.version, first_party: false, apps: i.apps, files: Object.fromEntries(Object.entries(i.files).map(([k, v]) => [k, Buffer.from(v, 'base64')])) })) };
  const data = custom.applyCustom(DEST, CFG, plan);
  CUSTOM_STATEMENT = {
    format: 'cadcraft-custom-statement', id: CFG.id, organisation: CFG.organisation, build: BUILD, seats: CFG.seats,
    note: 'For the owner. Bundled outside items are paid by the organisation per seat (spec § 11.4, § 12.2); nothing is charged by the packer.',
    outside_items: outside.map((i) => ({ id: i.id, version: i.version, maker: i.maker, paid: i.paid, price: i.price_label, package_sha256: i.sha256 })),
    first_party_items: got.items.filter((x) => x.first_party).map((x) => x.id),
    // owner decision 2026-10-30: setup fee + yearly rebuild fee, amounts from the site's settings (null = the owner has not priced it yet)
    fees: got.fees || { setup_cents: null, rebuild_yearly_cents: null, currency: 'USD' },
    updates: CFG.updates,
  };
  console.log(`== custom: ${data.line}: ${data.addons.length} add-on(s) bundled, defaults ${JSON.stringify(data.defaults.space)}${data.sso ? ', SSO link for team ' + data.sso.team : ''}`);
}

// ------------------------------------------------------------------ checks: every local URL resolves; the gate

const problems = [];
// 0.14 Lane L (Studio size): the suite carries English for the apps and the shell; a person's language is fetched once and kept on the device
// (app-lang-boot.js). Any other language file left in the suite is a packer slip. Each app lists its languages in lang/locales.json (Lang::listed).
for (const r of walk(DEST)) {
  if (/(^|\/)(?:assets\/lang\/shell|assets\/apps\/[a-z0-9-]+\/[^/]+\/lang)\/(?!en\.json$|index\.json$|locales\.json$)[^/]+\.json$/.test(r)) problems.push(`${r}: a language file in the suite (editions carry English only)`);
}
for (const slug of INCLUDED) if (!exists(path.join(DEST, 'apps', slug, 'assets/apps', slug, BUILD, 'lang/locales.json'))) problems.push(`${slug}: lang/locales.json is missing (the language picker would list English only)`);
for (const page of ['index.html', ...INCLUDED.map((s) => `apps/${s}/index.html`)]) {
  const html = read(path.join(DEST, page));
  const urls = [...html.matchAll(/(?:src|href|data-[a-z0-9-]+)="(\.{1,2}\/[^"#?]*)/g)].map((m) => m[1]);
  const im = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html);
  if (im) urls.push(...Object.values(JSON.parse(im[1]).imports || {}));
  for (const u of urls) {
    if (/^\.\.\/[a-z0-9-]+\/index\.html$/.test(u)) { if (!exists(path.join(DEST, path.dirname(page), u))) problems.push(`${page}: ${u} (no such app)`); continue; }
    const f = path.join(DEST, path.dirname(page), u);
    if (!f.startsWith(DEST)) problems.push(`${page}: ${u} leaves the suite`);
    else if (!exists(f)) problems.push(`${page}: ${u} missing`);
  }
  // an import map's KEYS stay absolute on purpose (the apps' layout adapters import '/assets/js/app-workspace-input.js'); only keys are skipped
  if (/(?:src|href)="\/(?!\/)|"\/assets\//.test(html.replace(/"\/assets\/[^"]*"\s*:/g, '"":'))) problems.push(`${page}: an absolute URL`);
}
for (const r of walk(DEST)) if (/\.tmp(-[^/]*)?$/.test(r)) problems.push(`${r}: a scratch file (*.tmp-*) in the suite`);   // FX.1058 pack check
for (const a of suiteApps) for (const u of a.offline) if (!exists(path.join(DEST, u))) problems.push(`offline list of ${a.slug}: ${u} missing`);
// 0.14 Studio size (SZ.6): every reference the packer moved to the shared root points at a folder that is there; and no file of 256 KB or more is stored twice (pack/dupcheck.mjs, short allow-list).
for (const x of vendorRefsToCheck) if (!exists(path.join(DEST, 'assets/vendor', x.lib, x.ver))) problems.push(`${x.slug}: ${x.file} points at assets/vendor/${x.lib}/${x.ver}/ at the suite root, which is not there`);
{
  const dup = findDuplicates(DEST);
  for (const l of formatDuplicates(dup)) problems.push('stored more than once: ' + l);
  console.log(`== duplicates: ${dup.bad.length ? dup.bad.length + ' group(s), ' + (dup.wasted / 1048576).toFixed(1) + ' MB wasted' : 'none'}; ${dup.allowed.length} allowed (${dup.allowed.map((x) => x.group.files[0].split('/').slice(-1)[0]).join(', ')})`);
}
if (problems.length) die('broken suite:\n  ' + problems.slice(0, 20).join('\n  '));
if (CFG) {   // last change to the folder: sign it (everything after this only reads)
  const kid = custom.signTree(DEST, CFG.id, BUILD, fs.readFileSync(SIGN_KEY));
  const v = custom.verifyTree(DEST, fs.readFileSync(path.join(HERE, 'custom-build-signing.pub')));
  if (!v.ok) die(`the signature does not verify against pack/custom-build-signing.pub (key ${kid}): ${v.problems[0]}. The public file must be the half of ${SIGN_KEY}.`);
  CUSTOM_STATEMENT.signing_key_id = kid;
  const side = path.join(OUT, 'studio-suite-custom', CFG.id);
  fs.writeFileSync(path.join(side, `v${BUILD}-statement.json`), JSON.stringify(CUSTOM_STATEMENT, null, 2) + '\n');
  fs.writeFileSync(path.join(side, `v${BUILD}-desktop-plan.md`), custom.desktopPlan(CFG, BUILD));
  console.log(`== signed: key ${kid}; statement and desktop plan beside the folder`);
}
const gate = spawnSync('node', [path.join(SITE, 'bin/test-licenses.mjs'), '--tree', DEST], { encoding: 'utf8' });
if (gate.status !== 0 && !ALLOW_GATE) die('license/secrets gate failed:\n' + (gate.stdout + gate.stderr).trim().split('\n').slice(-15).join('\n'));
console.log('== gate: ' + (gate.status === 0 ? 'clean' : 'FAILED (allowed by --allow-gate: never ship this)'));

// ------------------------------------------------------------------ zip (H.8)

if (ZIP) {
  // A reproducible zip (one top folder, sorted, the pack date on every entry), written here: no zip tool needed.
  const top = CFG ? `cadcraft-studio-${CFG.id}-v${BUILD}` : `cadcraft-studio-v${BUILD}`;
  const zipFile = path.join(OUT, CFG ? `cadcraft-studio-${CFG.id}-browser-v${BUILD}.zip` : `cadcraft-studio-browser-v${BUILD}.zip`);
  const when = new Date((release.packed_at || '2026-01-01').slice(0, 10) + 'T00:00:00Z');
  const dosTime = 0;
  const dosDate = (((when.getUTCFullYear() - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate()) & 0xffff;
  const parts = [], central = [];
  const all = walk(DEST).sort();
  let offset = 0;
  for (const f of all) {
    const data = fs.readFileSync(path.join(DEST, f));
    const name = Buffer.from(`${top}/${f}`, 'utf8');
    const crc = zlib.crc32(data) >>> 0;
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const store = deflated.length >= data.length;
    const body = store ? data : deflated;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(store ? 0 : 8, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    parts.push(lh, name, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x0314, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(store ? 0 : 8, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE((0o100644 << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + body.length;
  }
  if (all.length > 0xffff || offset > 0xffffffff) die('too big for a plain zip (no Zip64 here)');
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(all.length, 8); end.writeUInt16LE(all.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  const buf = Buffer.concat([...parts, cd, end]);
  fs.writeFileSync(zipFile, buf);
  const t = spawnSync('unzip', ['-tq', zipFile], { encoding: 'utf8' });
  if (t.status !== 0) die('the zip does not test clean: ' + (t.stdout + t.stderr).trim());
  const z = spawnSync('node', [path.join(SITE, 'bin/test-licenses.mjs'), '--zip', zipFile], { encoding: 'utf8' });
  if (z.status !== 0 && !ALLOW_GATE) die('license/secrets gate failed on the zip:\n' + (z.stdout + z.stderr).trim().split('\n').slice(-10).join('\n'));
  const sums = fs.readdirSync(OUT).filter((f) => f.endsWith('.zip')).sort().map((f) => `${sha256(fs.readFileSync(path.join(OUT, f)))}  ${f}`);
  fs.writeFileSync(path.join(OUT, 'SHA256SUMS'), sums.join('\n') + '\n');
  console.log(`== zip: ${path.relative(STUDIO, zipFile)} (${(buf.length / 1048576).toFixed(1)} MB, ${all.length} files) sha256 ${sha256(buf)}`);
}
