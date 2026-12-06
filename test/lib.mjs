// SPDX-License-Identifier: Apache-2.0
// lib.mjs — what Studio's tests share: a plain static server (the suite at a deep sub-folder, nothing else; requests
// outside it are recorded and refused) and the cached Playwright Chromium.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

export const STUDIO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// The site's checkout and the desktop shell's: not part of this repo, found only through these (unset = '').
export const SITE = process.env.CADCRAFT_SITE || '';
export const SHELL = process.env.CADCRAFT_SHELL || '';
/** Stop with a clear message when a test needs a folder the environment does not name. */
export function need(value, name, what) {
  if (value) return value;
  console.error(`${name} is not set: point it at ${what}`);
  process.exit(1);
}
export const SUITE = (build = 'dev') => path.join(STUDIO, 'out/studio-suite', 'v' + build);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.icc': 'application/octet-stream', '.txt': 'text/plain', '.md': 'text/plain' };

/**
 * 0.12 (studio-12): the hub as it is in this checkout, over a suite packed earlier (no repack: a pack writes 2 GB). Every hub file the
 * packer copies as it is (pack/suite.mjs HUB_FILES and hub/live/) comes from hub/, and index.html is the source template filled the way
 * the packer fills it, with the packed page's suite, language list and icon version and this checkout's English words. The apps, the
 * shared files and the other languages stay as they were packed. → (rel) => { type, body } | null, for serve(dir, prefix, { overlay }).
 */
export function hubOverlay(suiteDir) {
  const packed = fs.readFileSync(path.join(suiteDir, 'index.html'), 'utf8');
  const block = (id) => { const m = packed.match(new RegExp('<script type="application/json" id="' + id + '">([\\s\\S]*?)</script>')); if (!m) throw new Error('packed index.html has no #' + id); return m[1]; };
  const icons = (packed.match(/assets\/vendor\/bootstrap-icons\/([^/]+)\//) || [])[1];
  const en = JSON.parse(fs.readFileSync(path.join(STUDIO, 'hub/lang/en.json'), 'utf8'));
  const embed = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  const lang = JSON.parse(block('cc-lang')); lang.strings = { ...lang.strings, ...en };
  const langs = JSON.parse(block('studio-langs')); langs.en = { ...(langs.en || {}), ...en };
  const suite = JSON.parse(block('studio-suite'));
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const fill = { LOCALE: 'en', TITLE: en['studio.name'], ICONS: icons, VERSION: suite.build === 'dev' ? en['tile.dev'] : suite.build, VERSION_KEY: suite.build === 'dev' ? 'tile.dev' : '',
    EDITION_KEY: 'edition.browser', NOSCRIPT: en.noscript, LANG: embed(lang), LANGS: embed(langs), SUITE: embed(suite) };
  const page = fs.readFileSync(path.join(STUDIO, 'hub/index.html'), 'utf8')
    .replace(/\{\{([A-Z_]+)\}\}/g, (all, k) => { if (!(k in fill)) throw new Error('hub template: unknown {{' + k + '}}'); return /^(LANG|LANGS|SUITE)$/.test(k) ? fill[k] : esc(fill[k]); });
  const ours = new Set(fs.readFileSync(path.join(STUDIO, 'pack/suite.mjs'), 'utf8').match(/const HUB_FILES = \[([^\]]+)\]/)[1].match(/'([^']+)'/g).map((s) => 'hub/' + s.slice(1, -1)));
  for (const f of fs.readdirSync(path.join(STUDIO, 'hub/live'))) if (/\.(js|css)$/.test(f)) ours.add('hub/live/' + f);
  return (rel) => {
    if (rel === 'index.html') return { type: TYPES['.html'], body: page };
    if (ours.has(rel)) return { type: TYPES[path.extname(rel)] || 'application/octet-stream', body: fs.readFileSync(path.join(STUDIO, rel)) };
    return null;
  };
}

/** Serve `dir` at `prefix` (e.g. /deep/tools/studio/). → {url, close(), seen[], outside[], setDown(bool)}. `overlay` (rel → {type, body} | null) answers first. */
export function serve(dir, prefix = '/deep/tools/studio/', { overlay = null } = {}) {
  const seen = [], outside = [];
  let down = false;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    seen.push(u.pathname);
    if (down) { req.socket.destroy(); return; }
    if (!u.pathname.startsWith(prefix)) { outside.push(u.pathname); res.writeHead(404); res.end(); return; }
    let rel = decodeURIComponent(u.pathname.slice(prefix.length));
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const over = overlay ? overlay(rel) : null;
    if (over) { res.writeHead(200, { 'Content-Type': over.type, 'Cache-Control': 'no-store' }); res.end(over.body); return; }
    const file = path.resolve(dir, rel);
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${srv.address().port}${prefix}`, seen, outside,
    setDown(v) { down = !!v; }, close: () => new Promise((r) => srv.close(r)),
  })));
}

export async function chromium(extraArgs = []) {
  const { chromium: c } = await import('playwright-core');
  const cacheDir = path.join(os.homedir(), '.cache/ms-playwright');
  const cbuild = fs.readdirSync(cacheDir).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => parseInt(b.split('-')[1]) - parseInt(a.split('-')[1]))[0];
  const exe = ['chrome-linux64/chrome', 'chrome-linux/chrome'].map((s) => path.join(cacheDir, cbuild, s)).find((p) => fs.existsSync(p));
  return c.launch({ executablePath: exe, args: ['--no-sandbox', ...extraArgs] });
}

let pass = 0, fail = 0;
const VERBOSE = process.argv.includes('--verbose');
export const ok = (c, m) => { if (c) { pass++; if (VERBOSE) console.log('  ok  ' + m); } else { fail++; console.log('  FAIL ' + m); } return !!c; };
export const section = (s) => console.log('\n' + s);
export const done = () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); };
