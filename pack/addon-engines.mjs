// SPDX-License-Identifier: Apache-2.0
/**
 * addon-engines.mjs — 0.14 Studio size (Lane F, Part 2): the suite always carries any engine a downloadable add-on names.
 *
 * `need` is devshell/addon-vendor.php's answer {libs: {<lib>: {versions: {<ver|current>: [add-on ids]}}}}: the vendor libraries (assets/vendor/<lib>/<version>/) named by the add-ons the
 * suite's apps could get from the Library. carryEngines copies each one the suite does not hold yet from the site's vendored copy into the shared folder (once, whatever the number of
 * apps), at the version the app builds pin when the add-on says `current`, and records which add-ons need it. A library that only add-ons name is carried all the same.
 * vendorPins reads the finished shared folder: {lib: version} for the page (<script id="cc-vendor-pins">) so the loader can point a package's `current` at the folder the suite has.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p, base) : [path.relative(base, p).split(path.sep).join('/')];
});
// the edition packer's own filter (devshell/edition.php $vendorSkip)
const skip = (r) => /(^|\/)node_modules(\/|$)/.test(r) || /\.map$/.test(r) || /(^|\/)\.[^/]+$/.test(r) || (/\.md$/i.test(r) && !/^LICEN[CS]E/i.test(path.basename(r)));
const siteCurrentOf = (PUB) => (lib) => { try { return path.basename(fs.readlinkSync(path.join(PUB, 'assets/vendor', lib, 'current'))); } catch { return null; } };

/** → { <lib>: { version, addons: [ids], origin: 'apps reference it' | 'only add-ons name it', bytes_added } }; throws a message when a library or its notices are missing. */
export function carryEngines(need, { DEST, PUB, versionsOf, shared = new Map(), log = () => {} }) {
  const out = {};
  const siteCurrent = siteCurrentOf(PUB);
  for (const [lib, info] of Object.entries(need.libs || {})) {
    for (const [want, ids] of Object.entries(info.versions)) {
      const have = versionsOf(lib);
      let ver = want;
      if (want === 'current') {
        ver = have.length === 1 ? have[0] : siteCurrent(lib);
        if (!ver) throw new Error(`add-on ${ids[0]} names ${lib}/current/ and the site has no such library`);
      }
      const from = path.join(PUB, 'assets/vendor', lib, ver), to = path.join(DEST, 'assets/vendor', lib, ver);
      const was = fs.existsSync(to);
      let added = 0;
      if (!was) {
        if (!fs.existsSync(from)) throw new Error(`add-on ${ids[0]} names ${lib}/${ver}, which is not in the site's assets/vendor/`);
        for (const r of walk(from)) {
          if (skip(r)) continue;
          fs.mkdirSync(path.dirname(path.join(to, r)), { recursive: true });
          fs.copyFileSync(path.join(from, r), path.join(to, r));
          added += fs.statSync(path.join(to, r)).size;
          shared.set(`assets/vendor/${lib}/${ver}/${r}`, crypto.createHash('sha256').update(fs.readFileSync(path.join(to, r))).digest('hex'));
        }
        if (!fs.existsSync(path.join(to, 'LICENSE')) || !fs.existsSync(path.join(to, 'SOURCE.txt'))) throw new Error(`${lib}/${ver} has no LICENSE or SOURCE.txt in the site's copy`);
      }
      const rec = out[lib] || (out[lib] = { version: ver, addons: [], origin: was ? 'apps reference it' : 'only add-ons name it', bytes_added: 0 });
      rec.addons = [...new Set([...rec.addons, ...ids])].sort();
      rec.bytes_added += added;
      log(`add-on engine ${lib}/${ver}: ${was ? 'already in the suite' : 'carried (' + (added / 1048576).toFixed(2) + ' MB)'}; named by ${ids.join(', ')}`);
    }
  }
  return out;
}

/** {lib: version} of the shared folder: a library with one version folder, or (several) the one the site's `current` names. */
export function vendorPins(DEST, PUB) {
  const siteCurrent = siteCurrentOf(PUB);
  const root = path.join(DEST, 'assets/vendor'), pins = {};
  if (!fs.existsSync(root)) return pins;
  for (const lib of fs.readdirSync(root)) {
    const vs = fs.readdirSync(path.join(root, lib)).filter((v) => fs.statSync(path.join(root, lib, v)).isDirectory());
    if (vs.length === 1) pins[lib] = vs[0];
    else if (vs.length > 1) { const c = siteCurrent(lib); if (c && vs.includes(c)) pins[lib] = c; }
  }
  return pins;
}
