/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — no words of its own: the sentences an assistant reads come from host.js. */
/**
 * headless.js — Studio started with `--headless` (docs/AGENTS-SPEC.md § 9f). The shell hands the page what the command line said:
 *
 *   window.__ccShellFlags.headless = null                      (a normal start)
 *   window.__ccShellFlags.headless = { allow: ['read', …], apps: ['partcraft', …], roots: ['/abs/folder', …], open: ['partcraft', …] }
 *
 * Nobody is at the screen to open Settings › Assistants, so the hub writes each app's rule itself, in the form host.js keeps
 * (localStorage cadcraft.assistants.<slug>: { enabled, groups, folders, projects }) before any app window opens. An app that is
 * listed gets `enabled: true`, the groups from `allow` (read is always on, as Settings does when it turns assistants on) and the
 * folders from `roots`; an app that is not listed is written off.
 */
export const GROUPS = ['read', 'edit', 'save', 'export'];
export const RULE_KEY = 'cadcraft.assistants.';   // host.js ASSIST_KEY

/** What the shell handed over, checked again here (a page script or a test can set the flags too) → a frozen plain object, or null. */
export function readFlags(win = typeof window !== 'undefined' ? window : null, slugs = null) {
  const f = win && win.__ccShellFlags;
  const h = f && typeof f === 'object' ? f.headless : null;
  if (!h || typeof h !== 'object') return null;
  const list = (v, ok) => [...new Set((Array.isArray(v) ? v : []).filter((x) => typeof x === 'string' && ok(x)))];
  const known = (x) => !slugs || slugs.includes(x);
  const allow = list(h.allow, (x) => GROUPS.includes(x));
  return Object.freeze({
    allow: Object.freeze(allow.includes('read') ? allow : ['read', ...allow]),
    apps: Object.freeze(list(h.apps, known)),
    roots: Object.freeze(list(h.roots, (x) => x.startsWith('/') && x.length < 4096 && !/[\u0000-\u001f]/.test(x))),
    open: Object.freeze(list(h.open, known)),
  });
}

/** One app's rule. */
export function ruleFor(flags, slug) {
  const on = flags.apps.includes(slug);
  return on ? { enabled: true, groups: [...flags.allow], folders: [...flags.roots], projects: {} } : { enabled: false, groups: ['read'], folders: [], projects: {} };
}

/** Write every app's rule (the apps read it when their window starts). → { slug: rule } */
export function writeRules(storage, flags, slugs) {
  const out = {};
  for (const slug of slugs) {
    out[slug] = ruleFor(flags, slug);
    try { storage.setItem(RULE_KEY + slug, JSON.stringify(out[slug])); } catch { /* private mode: the window starts with its own default (off) */ }
  }
  return out;
}

/** Wait until the relay sees a window of `slug` that takes assistants. → true, or false after `ms`. */
export async function untilTaking(relay, slug, ms = 20000, sleep = (n) => new Promise((r) => setTimeout(r, n))) {
  const t0 = Date.now();
  for (;;) {
    if (relay.windows().some((w) => w.app === slug && w.enabled)) return true;
    if (Date.now() - t0 >= ms) return false;
    await sleep(100);
  }
}
