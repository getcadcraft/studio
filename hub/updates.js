/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — data only; hub.js words it through the keys below. */
/**
 * updates.js — what the shell's update check answered, and what Settings › Updates shows, as language keys (0.7 D7.54; 0.7
 * MSIX + one update endpoint). DOM-free.
 *
 * The shell (desktop-shell src-tauri/src/updates.rs) answers a check with a plain string when it went through —
 * 'current' | 'declined' | 'busy' | 'off' | 'download' (the portable copy opened the download page) | 'installing' (Windows
 * is installing a package update) — and rejects with an error whose `code` says what went wrong (bridge.js reads it from the
 * "code: text" the shell sends): 'no_build', 'network', 'feed', 'signature', 'install', 'not_store' (a package installed from a
 * file: nothing can update it).
 *
 * `cc_updates_status` → {available, auto, autoAllowed, source (feed | notify | package), route (store | appinstaller |
 * sideloaded, packages only), edition, version, platform, busy, last {at, outcome, latest, notes, asked}, flatpak}.
 * 0.11 FX.138: inside a Flatpak the shell has no updater (`flatpak` true, edition 'flatpak'): Flatpak updates the copy, and
 * Settings says so instead of "this build has no updater".
 *
 *   updateOutcome(result, error) → { key, kind: 'info' | 'error' }
 *   updatesView(status)          → what Settings › Updates shows (keys + values; hub.js renders it)
 *   KEYS                         → every key it can answer (the language test counts them as used)
 */
const OK = { current: 'updates.current', declined: 'updates.declined', busy: 'updates.busy', off: 'updates.none', download: 'updates.download', installing: 'updates.installing' };
const BAD = new Set(['no_build', 'network', 'feed', 'signature', 'install', 'not_store']);
const EDITION = {
  installer: 'updates.edition.installer', portable: 'updates.edition.portable', 'msix-web': 'updates.edition.msix-web',
  'msix-store': 'updates.edition.msix-store', deb: 'updates.edition.deb', appimage: 'updates.edition.appimage', dmg: 'updates.edition.dmg',
  flatpak: 'updates.edition.flatpak',
};
const PLATFORM = { windows: 'updates.platform.windows', linux: 'updates.platform.linux', macos: 'updates.platform.macos' };
/** SU.1061: what this system needs, from `studio/tools/browser-floor.mjs` (the suite's syntax asks for Safari 16.4 = macOS 13.3 /
 *  WebKitGTK 2.40; Windows: the carried WebView2 runtime's own requirement). Re-measure each release; the build's macOS and
 *  iOS minimums must agree (desktop-shell build.mjs, tauri.ios.conf.json). */
const NEEDS = { windows: 'updates.needs.windows', macos: 'updates.needs.macos', linux: 'updates.needs.linux' };
/** The web engine this window runs on, read from the engine itself: { name, version } or null. */
export function engineLabel(ua) {
  const s = String(ua || '');
  let m = /\bChrome\/(\d+)/.exec(s);
  if (m) return { name: 'Chromium', version: m[1] };
  m = /\bVersion\/(\d+(?:\.\d+)?).*Safari\//.exec(s);
  if (m) return { name: 'Safari WebKit', version: m[1] };
  m = /\bFirefox\/(\d+)/.exec(s);
  if (m) return { name: 'Firefox', version: m[1] };
  m = /AppleWebKit\/([\d.]+)/.exec(s);
  return m ? { name: 'WebKit', version: m[1] } : null;
}
/** Where this copy's updates come from. */
const FROM = { feed: 'updates.from.site', notify: 'updates.from.notify', store: 'updates.from.store', appinstaller: 'updates.from.appinstaller', sideloaded: 'updates.from.sideloaded' };
/** The last check's result, as Settings words it. */
const LAST = { current: 'updates.last.current', available: 'updates.last.available', declined: 'updates.last.declined', download: 'updates.last.download', installing: 'updates.last.installing', installed: 'updates.last.installed' };

export const KEYS = ['updates.none', 'updates.done', 'updates.failed', ...Object.values(OK), ...[...BAD].map((c) => 'updates.err.' + c),
  ...Object.values(EDITION), ...Object.values(PLATFORM), ...Object.values(NEEDS), ...Object.values(FROM), ...Object.values(LAST),
  'updates.edition.unknown', 'updates.never', 'updates.latest.same', 'updates.latest.unknown', 'updates.install', 'updates.install.download',
  'updates.install.store', 'updates.why.busy', 'updates.why.none', 'updates.auto.windows', 'updates.auto.daily',
  'updates.from.flatpak', 'updates.why.flatpak', 'updates.flatpak', 'updates.progress', 'updates.progress.unknown', 'updates.err.detail'];

/** 0.14 FX.1023: what the shell said after the code in "code: text" (for a feed answer: "HTTP 400 bad_edition"), cut short; '' when there is none. */
export function errorDetail(error) {
  const msg = error && typeof error.message === 'string' ? error.message : '';
  const m = /^[a-z_]+: ([\s\S]+)$/.exec(msg);
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 200) : '';
}

/** 0.14 FX.1022: the shell's download progress { phase, got, total, percent } as the words for it: { key, vars, percent | null, installing }.
 *  null = nothing is downloading. A phase 'installing' is the old 'updates.installing' notice (Studio closes and opens again). */
export function progressView(p, fmt = bytesText) {
  if (!p || (p.phase !== 'downloading' && p.phase !== 'installing')) return null;
  if (p.phase === 'installing') return { key: 'updates.installing', vars: {}, percent: p.total > 0 ? 100 : null, installing: true };
  if (p.total > 0) return { key: 'updates.progress', vars: { got: fmt(p.got), total: fmt(p.total), percent: String(Math.min(100, Math.max(0, p.percent | 0))) }, percent: Math.min(100, Math.max(0, p.percent | 0)), installing: false };
  return { key: 'updates.progress.unknown', vars: { got: fmt(p.got) }, percent: null, installing: false };
}
/** "412.3 MB" (decimal, as the download page says sizes). */
export function bytesText(n) {
  const U = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = Number(n) || 0, i = 0;
  const raw = v;
  while (v >= 1000 && i < U.length - 1) { v /= 1000; i++; }
  return i === 0 ? raw + ' B' : v.toFixed(1) + ' ' + U[i];
}

export function updateOutcome(result, error) {
  if (error) {
    const code = error && typeof error.code === 'string' ? error.code : '';
    const detail = errorDetail(error);
    if (BAD.has(code)) return { key: 'updates.err.' + code, kind: code === 'no_build' ? 'info' : 'error', detail };
    return { key: 'updates.failed', kind: 'error', detail };
  }
  return { key: (typeof result === 'string' && OK[result]) || 'updates.done', kind: 'info' };
}

/** The words for a last check's outcome (a success word, or the failure code's words). */
export function lastKey(outcome) {
  if (LAST[outcome]) return LAST[outcome];
  if (BAD.has(outcome)) return 'updates.err.' + outcome;
  return 'updates.failed';
}

/**
 * Settings › Updates from cc_updates_status (null = no status: the browser edition or an old shell).
 * → { edition: key, version, platform: key, from: key | null, last: {at, key} | null, latest: {same, version, notes} | null,
 *     check: {disabled, why: key | null}, install: {key} | null, auto: {shown, on} , autoNote: key | null }
 */
export function updatesView(st) {
  if (!st) return null;
  const from = st.flatpak ? 'updates.from.flatpak' : st.source === 'package' ? FROM[st.route] || FROM.sideloaded : FROM[st.source] || null;
  const last = st.last && st.last.at ? st.last : null;
  const v = String(st.version || '');
  let latest = null;
  if (last) {
    const lv = String(last.latest || '');
    // The latest version for this edition is the one installed: the endpoint said 204 (outcome current) or named this version.
    if (last.outcome === 'current' || last.outcome === 'installed' || (lv && lv === v)) latest = { same: true, version: v, notes: '' };
    else if (lv) latest = { same: false, version: lv, notes: String(last.notes || '') };
  }
  const offer = latest && !latest.same && ['available', 'declined', 'install', 'network'].includes(last.outcome);
  const installKey = st.source === 'notify' ? 'updates.install.download' : st.route === 'store' ? 'updates.install.store' : 'updates.install';
  return {
    edition: EDITION[st.edition] || 'updates.edition.unknown',
    version: v,
    platform: PLATFORM[st.platform] || null,
    needs: NEEDS[st.platform] || null,
    from,
    last: last ? { at: last.at, key: lastKey(last.outcome), detail: BAD.has(last.outcome) && typeof last.detail === 'string' ? last.detail.slice(0, 200) : '' } : null,
    progress: progressView(st.progress),
    latest,
    check: { disabled: !st.available || !!st.busy, why: !st.available ? (st.flatpak ? 'updates.why.flatpak' : 'updates.why.none') : st.busy ? 'updates.why.busy' : null },
    install: offer && st.available && !st.busy ? { key: installKey } : null,
    auto: { shown: !!st.autoAllowed, on: !!st.auto, hint: 'updates.auto.daily' },
    autoNote: st.available && !st.autoAllowed && st.source === 'package' && st.route === 'store' ? 'updates.auto.windows' : null,
  };
}
