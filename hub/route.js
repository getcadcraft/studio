/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — no words here; the hub words every result through its language file. */
/**
 * route.js — which app opens a file (docs/0.4-PART2.md H.5, W2.13). DOM-free; the hub (hub.js) and the tests use it.
 *
 *   route('Level 1.dwg', { apps: ['cadcraft', …], always: { pdf: 'markupcraft' } })
 *     → { ext: 'dwg', known: true, apps: ['cadcraft', 'bimcraft', …], app: 'cadcraft', ask: false }
 *   route('Plans.pdf', { apps }) → { ext: 'pdf', apps: ['markupcraft', 'takeoffcraft'], app: null, ask: true }
 *
 * `apps` = the apps this suite holds (an app left out of a build is never offered). `always` = the person's "always use"
 * choices, by extension. `app` is who opens it now; `ask` = the hub asks first (PDF: review or takeoff) unless an
 * "always use" choice answers. The other apps in `apps` are offered as "Open in …".
 */

import { GENERATED } from './routes.gen.js';

/** Extension → apps that open it, the first being the default. ask: the hub asks (no sensible default). */
const HAND = {
  dwg: { apps: ['cadcraft', 'bimcraft', 'modelcraft', 'civilcraft'] },
  dxf: { apps: ['cadcraft', 'bimcraft', 'modelcraft', 'civilcraft'] },
  ccsheets: { apps: ['cadcraft'] },                                           // W2.13: CadCraft sheet sets
  pln: { apps: ['bimcraft', 'cadcraft'] }, pla: { apps: ['bimcraft', 'cadcraft'] },   // Archicad (track N)
  tpl: { apps: ['bimcraft', 'cadcraft'] }, bpn: { apps: ['bimcraft', 'cadcraft'] },
  ifc: { apps: ['bimcraft', 'detailcraft'] }, ifczip: { apps: ['bimcraft'] },
  rvt: { apps: ['bimcraft'] }, rfa: { apps: ['bimcraft'] }, rte: { apps: ['bimcraft'] }, rft: { apps: ['bimcraft'] },
  bcf: { apps: ['bimcraft'] }, bcfzip: { apps: ['bimcraft'] },
  modelcraft: { apps: ['modelcraft'] }, dae: { apps: ['modelcraft'] }, obj: { apps: ['modelcraft'] },
  glb: { apps: ['modelcraft'] }, gltf: { apps: ['modelcraft'] }, stl: { apps: ['modelcraft', 'partcraft'] },
  pdf: { apps: ['markupcraft', 'takeoffcraft'], ask: true },
  'takeoff.json': { apps: ['takeoffcraft'] },
  landxml: { apps: ['civilcraft'] }, xml: { apps: ['civilcraft'] }, geojson: { apps: ['civilcraft'] },
  kml: { apps: ['civilcraft'] }, kmz: { apps: ['civilcraft'] }, shp: { apps: ['civilcraft'] }, gpkg: { apps: ['civilcraft'] },
  las: { apps: ['civilcraft'] }, laz: { apps: ['civilcraft'] }, tif: { apps: ['civilcraft'] }, tiff: { apps: ['civilcraft'] },
  nc1: { apps: ['detailcraft'] }, nc: { apps: ['detailcraft'] },
  step: { apps: ['partcraft'] }, stp: { apps: ['partcraft'] }, craft: { apps: ['partcraft'] },
  // 0.12: the files the apps save and open since DC.130 (their own endings, the older .json names kept), ORS4.46 (SolidCraft
  // designs) and ORS4.17 (SolidWorks parts and assemblies). The hub's Open and drop only; which types the installers register is DC.130.D.
  takeoffcraft: { apps: ['takeoffcraft'] },
  civilcraft: { apps: ['civilcraft'] }, 'civilcraft.json': { apps: ['civilcraft'] },
  detailcraft: { apps: ['detailcraft'] }, 'detailcraft.json': { apps: ['detailcraft'] },
  'partcraft.json': { apps: ['partcraft'] }, sc: { apps: ['partcraft'] }, solidcraft: { apps: ['partcraft'] },
  sldprt: { apps: ['partcraft'] }, sldasm: { apps: ['partcraft'] },
};

// Everything else /formats lists as opened by an app (routes.gen.js, built from the same list by tools/gen-routes.mjs before every build).
// The hand-set entries above win (their default app and order); a type several apps open is asked about, like PDF.
const merged = { ...HAND };
for (const [ext, apps] of Object.entries(GENERATED)) if (!Object.prototype.hasOwnProperty.call(merged, ext) && apps.length) merged[ext] = apps.length > 1 ? { apps: [...apps], ask: true } : { apps: [...apps] };
export const ROUTES = Object.freeze(merged);

/** "Plan.DWG" → "dwg"; "Job.takeoff.json" → "takeoff.json" (a known two-part type wins); no dot → "". */
export function extOf(name) {
  const n = String(name || '').trim().toLowerCase().split(/[\\/]/).pop() || '';
  const parts = n.split('.');
  if (parts.length < 2 || (parts.length === 2 && parts[0] === '')) return '';
  if (parts.length >= 3) {
    const two = parts.slice(-2).join('.');
    if (table(two)) return two;
  }
  return parts[parts.length - 1];
}

// Formats learned since the build (formats-feed.js, every three days): only extensions the built-in table does not know. Never overrides it.
let learned = {};
export function setLearned(map) {
  learned = {};
  for (const [ext, apps] of Object.entries(map || {})) if (!Object.prototype.hasOwnProperty.call(ROUTES, ext) && Array.isArray(apps) && apps.length) learned[ext] = apps.length > 1 ? { apps: [...apps], ask: true } : { apps: [...apps] };
}
const table = (ext) => (Object.prototype.hasOwnProperty.call(ROUTES, ext) ? ROUTES[ext] : Object.prototype.hasOwnProperty.call(learned, ext) ? learned[ext] : null);

/** Every extension the suite's apps open (for the open dialog's filter and the drop zone). */
export function knownExtensions(apps = null) {
  const all = { ...learned, ...ROUTES };
  return Object.keys(all).filter((e) => !apps || all[e].apps.some((a) => apps.includes(a)));
}

/** Every extension as { ext, apps } (the apps this suite holds, default first), sorted by extension; for Settings › Opening files. Two-part types (x.json) included. */
export function typeList(apps = null) {
  const all = { ...learned, ...ROUTES };
  return Object.keys(all).sort().map((ext) => ({ ext, apps: all[ext].apps.filter((a) => !apps || apps.includes(a)) })).filter((r) => r.apps.length);
}

/** Who opens `name`. */
export function route(name, { apps = null, always = {} } = {}) {
  const ext = extOf(name);
  const r = table(ext);
  if (!r) return { ext, known: false, apps: [], app: null, ask: false };
  const list = r.apps.filter((a) => !apps || apps.includes(a));
  if (!list.length) return { ext, known: true, apps: [], app: null, ask: false };
  const pick = always && typeof always[ext] === 'string' && list.includes(always[ext]) ? always[ext] : null;
  if (pick) return { ext, known: true, apps: [pick, ...list.filter((a) => a !== pick)], app: pick, ask: false };
  const ask = !!r.ask && list.length > 1;
  return { ext, known: true, apps: list, app: ask ? null : list[0], ask };
}

/** Split several files into one batch per app (files that need a question are returned apart). */
export function group(names, opts = {}) {
  const byApp = new Map();
  const ask = [];
  const unknown = [];
  names.forEach((n, i) => {
    const r = route(n, opts);
    if (r.ask) ask.push({ i, name: n, route: r });
    else if (!r.app) unknown.push({ i, name: n, route: r });
    else { if (!byApp.has(r.app)) byApp.set(r.app, []); byApp.get(r.app).push(i); }
  });
  return { byApp, ask, unknown };
}

/** Validate a stored "always use" map (localStorage is the person's own, but still a string). */
export function cleanAlways(raw, apps = null) {
  let o = raw;
  if (typeof raw === 'string') { try { o = JSON.parse(raw); } catch { o = null; } }
  const out = {};
  if (!o || typeof o !== 'object') return out;
  for (const [ext, app] of Object.entries(o)) {
    const r = table(ext);
    if (!r || typeof app !== 'string') continue;
    if (!r.apps.includes(app) || (apps && !apps.includes(app))) continue;
    out[ext] = app;
  }
  return out;
}
