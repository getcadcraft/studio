// SPDX-License-Identifier: Apache-2.0
/**
 * vendor-share.mjs — 0.14 Studio size (SZ.6): which third-party libraries of an app can be stored ONCE at the suite root, and the
 * rewrite that lets the app's own code find them there.
 *
 * Why this exists. An app's code finds some libraries (WebAssembly engines, workers, fonts) not through the page's import map but
 * by a path counted from its own file: `new URL('../../../../' + VENDOR_PATH.slice('/assets/'.length), import.meta.url)` (the FX.426
 * idiom), a module-relative literal, or an absolute constant. Those hops end at the APP's folder (apps/<slug>/assets/), so the suite
 * packer had to keep every such library inside each app: the same 7 MB Python runtime eight times. The kinds of reference are known
 * and few; this module recognizes them, and for a library that is the same bytes in every app it moves the hops so they end at the
 * suite's shared assets/ folder. One rule per KIND of reference, not one per library:
 *
 *   R1  new URL('<hops>' + NAME.slice('/assets/'.length) [+ f], import.meta.url)   NAME = '/assets/vendor/<lib>/<ver>/...'
 *   R2  new URL('<hops>' + p, base)           p = TABLE[key], TABLE = { k: '/assets/vendor/<lib>/<ver>/...' }   (PartCraft cs-lib-io.js)
 *   R3  '<hops>vendor/<lib>/(<ver>|current)/...'   a module-relative literal in a file that uses import.meta.url
 *   R4  NAME = '/assets/vendor/<lib>/<ver>/...'    an absolute constant used as a fetch address (nothing else resolves it)
 *   (n) 'assets/vendor/<lib>/current/x' in a file that walks the disk (existsSync): the Node lookup of tests and the CLI; a browser never reads it, nothing to move
 *
 * Anything else that names the library (a template string, a regex, a path built some other way, a library without a single
 * version in the suite, bytes that differ between apps) keeps that library per app, and says why (see `local`).
 * The absolute address stays as the fallback where a file runs from a blob: URL (new URL(.., import.meta.url) throws there): in Studio
 * the suite is the origin root, so `/assets/vendor/<lib>/<ver>/` is then the shared copy.
 */

const dynBefore = /\bimport(?:\.meta\.resolve)?\(\s*$/;
const isComment = (line) => /^\s*(\/\/|\*|\/\*)/.test(line);
const re = {
  mention: () => /vendor\/([a-z0-9._-]+)\/(current|\d[^/'"`]*)\//g,
  abs: () => /(['"])\/assets\/vendor\/([a-z0-9._-]+)\/(current|\d[^/'"`]*)\/([^'"`]*)\1/g,
  rel: () => /(['"])((?:\.\.\/)+)vendor\/([a-z0-9._-]+)\/(current|\d[^/'"`]*)\//g,
  r1: () => /(new URL\(\s*)'((?:\.\.\/)+)'(\s*\+\s*)([A-Za-z_$][\w$]*)(\.slice\('\/assets\/'\.length\))/g,
  r2: () => /(new URL\(\s*)'((?:\.\.\/)*\.\.)'(\s*\+\s*)([A-Za-z_$][\w$]*)(\s*,)/g,
  decl: () => /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/,
};

/** const NAME = '/assets/vendor/…' */
const absNames = (text) => new Set([...text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*['"]\/assets\/vendor\//g)].map((m) => m[1]));
/** const TABLE = { k: '/assets/vendor/…', … } → name → [start, end) of the braces */
function tables(text) {
  const out = new Map();
  for (const m of text.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\{/g)) {
    const start = m.index + m[0].length - 1;
    let depth = 0, end = -1;
    for (let i = start; i < text.length && i < start + 4000; i++) { if (text[i] === '{') depth++; else if (text[i] === '}' && --depth === 0) { end = i + 1; break; } }
    if (end > 0 && text.slice(start, end).includes("'/assets/vendor/")) out.set(m[1], [start, end]);
  }
  return out;
}
/** The code lines of a file with their offset: comments are not references. */
function codeLines(text) {
  const out = []; let at = 0, n = 0;
  for (const line of text.split('\n')) { n++; if (!isComment(line)) out.push({ line, n, at }); at += line.length + 1; }
  return out;
}

/**
 * Read one app JS file. → { libs: Set (every library its code lines name), hop: bool (R1/R2 present: the file's hops move as a whole),
 *   r1: Set(names), r2: Set(idents), unknown: [{lib, why}], uses: [{lib, ver, kind: 'hop'|'rel'|'abs'}] }.
 */
export function readFile(text) {
  const names = absNames(text), tabs = tables(text);
  const info = { libs: new Set(), hop: false, r1: new Set(), r2: new Set(), unknown: [], uses: [] };
  const usedTables = new Set();
  for (const m of text.matchAll(re.r1())) if (names.has(m[4])) { info.hop = true; info.r1.add(m[4]); }
  for (const m of text.matchAll(re.r2())) {
    for (const d of text.matchAll(new RegExp('(?:const|let|var)\\s+' + m[4] + '\\s*=\\s*([A-Za-z_$][\\w$]*)\\[', 'g'))) if (tabs.has(d[1])) { info.hop = true; info.r2.add(m[4]); usedTables.add(d[1]); }
  }
  const usesMeta = text.includes('import.meta.url');
  for (const { line, n, at } of codeLines(text)) {
    const mentioned = [...line.matchAll(re.mention())];
    if (!mentioned.length) continue;
    const handled = new Set();
    for (const m of line.matchAll(re.abs())) {
      const lib = m[2], ver = m[3], d = re.decl().exec(line);
      const inTable = [...usedTables].some((t) => { const [s, e] = tabs.get(t); const p = at + m.index; return p >= s && p < e; });
      if (inTable || (d && info.r1.has(d[1]))) { info.uses.push({ lib, ver, kind: 'hop' }); handled.add(lib); }
      else if (d && line.slice(d.index + d[0].length).startsWith(m[0])) { info.uses.push({ lib, ver, kind: 'abs' }); handled.add(lib); }
      // `import('/assets/vendor/…')` / `import.meta.resolve('/assets/vendor/…')`: rewritten below to the shared copy.
      else if (dynBefore.test(line.slice(0, m.index))) { info.uses.push({ lib, ver, kind: 'dyn' }); handled.add(lib); }
      // the fallback beside a module-relative address: `new URL('/assets/vendor/…' + f, globalThis.location.href)`. Left as written: Studio's root is the origin root.
      else if (usesMeta && line.slice(0, m.index).endsWith('new URL(') && line.slice(m.index + m[0].length).includes('location.href')) handled.add(lib);
    }
    if (text.includes('existsSync')) for (const m of line.matchAll(/(['"])assets\/vendor\/([a-z0-9._-]+)\/(?:current|\d[^/'"`]*)\//g)) handled.add(m[2]);   // (n)
    for (const m of line.matchAll(re.rel())) if (usesMeta) { info.uses.push({ lib: m[3], ver: m[4], kind: 'rel' }); handled.add(m[3]); }
    for (const m of mentioned) {
      info.libs.add(m[1]);
      if (!handled.has(m[1])) info.unknown.push({ lib: m[1], why: `a reference of a kind the packer does not know (line ${n})` });
    }
  }
  return info;
}

/**
 * The plan for one app. `files`: Map(path in the app build → text). `ctx.versionsOf(lib)` → the versions of that library in the suite's shared set
 * (the "current" address needs exactly one; a literal version needs to be there); `ctx.bad(lib)` → its bytes differ between apps.
 * → { local: Map(lib → why it stays in the app), rewrite(r, text, dirToAssets, dirToRoot) → { text, refs: [{lib, ver}] } }
 */
export function plan(files, ctx) {
  const infos = new Map();
  for (const [r, text] of files) { const i = readFile(text); if (i.libs.size) infos.set(r, i); }
  const local = new Map();
  const mark = (lib, why) => { if (!local.has(lib)) local.set(lib, why); };
  const verOk = (lib, ver) => { const v = ctx.versionsOf(lib); return ver === 'current' ? v.length === 1 : v.includes(ver); };
  for (const [r, i] of infos) {
    for (const u of i.unknown) mark(u.lib, `${r}: ${u.why}`);
    for (const u of i.uses) {
      if (ctx.bad(u.lib)) mark(u.lib, 'its bytes differ between the apps');
      else if (!verOk(u.lib, u.ver)) mark(u.lib, u.ver === 'current' ? 'no single version in the suite for the "current" address' : `version ${u.ver} is not in the suite's shared set`);
    }
  }
  // a file's hops move as a whole: a library of it that stays per app keeps the file's other libraries with it
  for (let again = true; again;) {
    again = false;
    for (const [r, i] of infos) {
      if (!i.hop) continue;
      const stay = [...i.libs].filter((l) => local.has(l));
      if (stay.length) for (const l of i.libs) if (!local.has(l)) { mark(l, `${r} names ${stay[0]} too, which stays per app`); again = true; }
    }
  }
  const pin = (lib, ver) => (ver === 'current' ? ctx.versionsOf(lib)[0] : ver);
  function rewrite(r, text, dirToAssets, dirToRoot) {
    const i = infos.get(r);
    if (!i) return { text, refs: [] };
    const refs = [], moveHops = i.hop && ![...i.libs].some((l) => local.has(l));
    if (moveHops) for (const u of i.uses) if (u.kind === 'hop') refs.push({ lib: u.lib, ver: pin(u.lib, u.ver) });
    const out = text.split('\n').map((line) => {
      if (isComment(line)) return line;
      let l = line;
      if (moveHops) {
        l = l.replace(re.r1(), (all, a, hops, plus, name, slice) => (i.r1.has(name) ? `${a}'${dirToAssets}/'${plus}${name}${slice}` : all))
          .replace(re.r2(), (all, a, hops, plus, name, comma) => (i.r2.has(name) ? `${a}'${dirToRoot}'${plus}${name}${comma}` : all));
      }
      l = l.replace(re.abs(), (all, q, lib, ver, rest, at) => {
        if (local.has(lib) || !dynBefore.test(l.slice(0, at)) || !i.uses.some((u) => u.kind === 'dyn' && u.lib === lib)) return all;
        const v = pin(lib, ver);
        refs.push({ lib, ver: v });
        return `new URL('${dirToAssets}/vendor/${lib}/${v}/${rest}', import.meta.url).href`;
      });
      const d = re.decl().exec(line);
      l = l.replace(re.rel(), (all, q, hops, lib, ver) => {
        if (local.has(lib) || !i.uses.some((u) => u.kind === 'rel' && u.lib === lib)) return all;
        refs.push({ lib, ver: pin(lib, ver) });
        return `${q}${dirToAssets}/vendor/${lib}/${pin(lib, ver)}/`;
      });
      return l.replace(re.abs(), (all, q, lib, ver, rest) => {
        if (local.has(lib) || !d || i.r1.has(d[1]) || !i.uses.some((u) => u.kind === 'abs' && u.lib === lib) || !line.slice(d.index + d[0].length).startsWith(all)) return all;
        const v = pin(lib, ver);
        refs.push({ lib, ver: v });
        return `(() => { try { return new URL('${dirToAssets}/vendor/${lib}/${v}/${rest}', import.meta.url).href; } catch { return '/assets/vendor/${lib}/${v}/${rest}'; } })()`;
      });
    });
    return { text: out.join('\n'), refs };
  }
  return { local, rewrite };
}
