#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * dupcheck.mjs — 0.14 Studio size (SZ.6): the same file content stored twice in a Studio suite.
 *
 *   node pack/dupcheck.mjs <suite folder> [--min <bytes>]      exit 1 when a file of MIN bytes (default 256 KB) or more has identical bytes under two paths
 *
 * pack/suite.mjs runs it on the finished folder and refuses to finish when it finds a duplicate that is not in ALLOW below. This is what keeps the
 * size from creeping back: a library an app names by a path of its own used to be copied into every app (Python's runtime eight times); a new such
 * copy, or a new engine copied by hand, now stops the pack. The allow-list is short and every entry says why a second copy cannot go.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const MIN_BYTES = 256 * 1024;

/** A group of identical files is allowed when EVERY path of it matches the entry's `files` pattern. */
export const ALLOW = [
  { files: /^assets\/vendor\/(?:kiri-moto\/[^/]+\/wasm\/manifold\.wasm|manifold-3d\/[^/]+\/manifold\.wasm)$/,
    why: 'kiri-moto\'s own bundle loads wasm/manifold.wasm from beside itself (third-party code, unchanged); manifold-3d is a separate library with its own LICENSE, loaded through the import map: the same bytes under two library names' },
  { files: /^assets\/vendor\/liberation-(?:sans|fonts)\/[^/]+\/LiberationSans-Regular\.ttf$/,
    why: 'two library folders (liberation-sans for the sheets and PDFs, liberation-fonts for PartCraft\'s text tool), each with its own LICENSE and address in the apps\' code' },
  { files: /^(?:apps\/modelcraft\/)?assets\/vendor\/(?:geotiff\/[^/]+\/geotiff\.esm\.min\.js|web-e57\/[^/]+\/e57_bg\.wasm)$/,
    why: '0.15.1: ModelCraft bundles the point cloud add-on, whose own way of naming these two libraries the packer does not know, so ModelCraft keeps its copies (about 0.6 MB); teaching vendor-share.mjs that form removes them' },
  { files: /^apps\/[^/]+\/assets\/apps\/[^/]+\/[^/]+\/(?:addons\/pointcloud\/app\/)?crs-db\.json$/,
    why: 'the coordinate-system table is app data each app reads from its own build folder (not a third-party library); a candidate for the shared shell later' },
  { files: /^(?:apps\/[^/]+\/assets\/apps\/[^/]+\/[^/]+|hub)\/host\.js$/,
    why: '0.16: host.js (the host adapter) grew past 256 KB; every app build carries a byte-identical copy by design (tools/shell/sync.mjs) and loads it from its own build folder; sharing it is a change to how every app names it' },
  { files: /^(?:apps\/partcraft\/)?assets\/vendor\/smlib\/1\.0\.2\/smlib\.wasm$/,
    why: '0.16: PartCraft\'s kernel host names smlib 1.0.2-heal (the lab build with the repair call), a version the packer does not share, so PartCraft keeps its own folder while the shared set holds 1.0.2 (the same wasm bytes, 4.5 MB); the next cut points PartCraft at one version' },
  { files: /^apps\/[^/]+\/assets\/apps\/[^/]+\/[^/]+\/addons\/[^/]+\/lang\/[^/]+\.json$/,
    why: 'a bundled add-on is copied whole into each app that bundles it, and loads its language files from its own folder; where every app\'s strings are the same the files match (0.14.2: the dome add-on, 10 languages in two or three apps; fr.json just over 256 KB). A candidate for one shared add-on folder later' },
];

const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
});

/** → { groups: [{ sha, size, files }] (all duplicate groups), bad: groups not allowed, allowed: [{ group, why }], wasted: bytes in `bad` } */
export function findDuplicates(root, { min = MIN_BYTES, allow = ALLOW } = {}) {
  const bySize = new Map();
  for (const r of walk(root)) {
    const size = fs.lstatSync(path.join(root, r)).size;
    if (size >= min) (bySize.get(size) || bySize.set(size, []).get(size)).push(r);
  }
  const groups = [];
  for (const [size, list] of bySize) {
    if (list.length < 2) continue;
    const byHash = new Map();
    for (const r of list) {
      const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, r))).digest('hex');
      (byHash.get(sha) || byHash.set(sha, []).get(sha)).push(r);
    }
    for (const [sha, files] of byHash) if (files.length > 1) groups.push({ sha, size, files: files.sort() });
  }
  groups.sort((a, b) => b.size * b.files.length - a.size * a.files.length);
  const bad = [], allowed = [];
  for (const g of groups) {
    const hit = allow.find((a) => g.files.every((f) => a.files.test(f)));
    if (hit) allowed.push({ group: g, why: hit.why }); else bad.push(g);
  }
  return { groups, bad, allowed, wasted: bad.reduce((n, g) => n + g.size * (g.files.length - 1), 0) };
}

export function formatDuplicates(res) {
  const mb = (n) => (n / 1048576).toFixed(2) + ' MB';
  return res.bad.map((g) => `${mb(g.size)} stored ${g.files.length} times: ${g.files.slice(0, 4).join(', ')}${g.files.length > 4 ? `, … (${g.files.length - 4} more)` : ''}`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const a = process.argv.slice(2);
  const i = a.indexOf('--min'), min = i >= 0 ? +a.splice(i, 2)[1] : MIN_BYTES;
  if (!a[0] || !fs.existsSync(a[0])) { console.error('usage: node pack/dupcheck.mjs <suite folder> [--min <bytes>]'); process.exit(2); }
  const res = findDuplicates(a[0], { min });
  for (const x of res.allowed) console.log(`allowed (${(x.group.size / 1048576).toFixed(2)} MB x${x.group.files.length}): ${x.group.files[0]} … : ${x.why}`);
  if (res.bad.length) { console.log(`DUPLICATES (${(res.wasted / 1048576).toFixed(1)} MB wasted):\n  ` + formatDuplicates(res).join('\n  ')); process.exit(1); }
  console.log(`no duplicate of ${(min / 1024) | 0} KB or more outside the allow-list`);
}
