/* SPDX-License-Identifier: Apache-2.0 */
/**
 * standards-card.js — Studio › Firm standards (0.8 AC.14, studio_PART_3; docs/AI-TRUST-SPEC.md § 5). The firm writes its house rules (or
 * imports a file), Studio shows the cleaned text WHOLE with what was cut, and keeps the file only after the person presses "Keep these rules".
 * Every AI the person connects then reads them (the hub gives them as the resource cadcraft://standards/firm and in front of every starter).
 *
 *   standardsStore(storage) → { get(), set(json), remove() }    the kept file (cleaned) in localStorage `cadcraft.firm-standards`
 *   mountStandards({ box, t, el, say, storage, doc, request }) → { render(), store, account(acct), opened() }
 *   teamStore(storage) → { get(), set(cache), clear() }          MW.986: the last read of the person's teams' files (`cadcraft.team-standards`)
 *   teamSync({ request, storage }) → { refresh(email), publish(workspace, own, additions, base), stop(workspace), clear() }
 *   effectiveStandards(storage)                                   what the assistants read: the team file with the person's own under it
 *
 * Team standards (MW.986): a team owner or admin publishes their file to the team's cloud storage (/api/v1/sync/standards, through the shell,
 * which holds the sign-in). Members get it read only; the person's own file stays on their computer and is never overwritten. Studio reads the
 * team file at start and when this card opens. With no connection the last copy is kept and said to be a copy; signed out or no longer in the
 * team, the copy goes. Someone in no team sees nothing here.
 *
 * The cleaning and the limits are ai-standards.js (one source). A file from someone else is the risk, so nothing is kept unseen, it is cut at
 * 48 KB, and the firm / revision / date stay on it. The file never widens a permission: apps check that at call time.
 */
import * as standards from './ai-standards.js';
import { cleanStandards, standardsText, exampleStandards, LIMITS } from './ai-standards.js';
// A hub packed over an older copy of the cleaner (a release built from held shared scripts) has no merge: the team file then stands alone.
const mergeStandards = standards.mergeStandards || ((team, own) => team || own);

const KEY = 'cadcraft.firm-standards';
const TEAM_KEY = 'cadcraft.team-standards';
const API = '/api/v1/sync/standards';

export function standardsStore(storage = globalThis.localStorage) {
  return {
    get() {
      try { const raw = storage.getItem(KEY); if (!raw) return null; return cleanStandards(raw).standards; } catch { return null; }
    },
    set(standards) { try { storage.setItem(KEY, JSON.stringify(standards)); return true; } catch { return false; } },
    remove() { try { storage.removeItem(KEY); } catch { /* none */ } },
  };
}

export function teamStore(storage = globalThis.localStorage) {
  return {
    get() { try { const c = JSON.parse(storage.getItem(TEAM_KEY) || 'null'); return c && Array.isArray(c.teams) ? c : null; } catch { return null; } },
    set(cache) { try { storage.setItem(TEAM_KEY, JSON.stringify(cache)); return true; } catch { return false; } },
    clear() { try { storage.removeItem(TEAM_KEY); } catch { /* none */ } },
  };
}

/** A team's published file, cleaned like any file from somebody else, and whether members may add their own rules. */
export function teamFile(team) {
  const f = team && team.file;
  if (!f || typeof f.body !== 'string') return null;
  const standards = cleanStandards(f.body).standards;
  if (!standards) return null;
  let additions = true;
  try { additions = (JSON.parse(f.body).team || {}).additions !== false; } catch { /* cleaned above: keep the default */ }
  return { standards, additions, source: { name: team.name, by: f.updated_by, updated: f.updated_at } };
}

/** The team whose file applies: the first (by name, as the site lists them) that has published one. */
export const appliedTeam = (cache) => (cache && cache.teams.find((x) => teamFile(x))) || null;

export function effectiveStandards(storage = globalThis.localStorage) {
  const own = standardsStore(storage).get();
  const team = appliedTeam(teamStore(storage).get());
  if (!team) return own;
  const f = teamFile(team);
  return mergeStandards(f.standards, own, { additions: f.additions, source: f.source });
}

export function teamSync({ request, storage = globalThis.localStorage }) {
  const cache = teamStore(storage);
  let gen = 0;
  async function call(method, path, body) {
    const res = await request(body ? { method, path, body, contentType: 'application/octet-stream' } : { method, path });
    let json = null;
    try { json = res.json(); } catch { /* not JSON */ }
    return { status: res.status, code: (json && json.code) || null, data: (json && json.data) || null };
  }
  return {
    clear() { gen++; cache.clear(); },
    /** Read the person's teams. Keeps the last copy when the site cannot be reached; drops it when the site says the access is gone. */
    async refresh(email) {
      const mine = ++gen;
      let kept = cache.get();
      if (kept && email && kept.email !== email) { cache.clear(); kept = null; }
      let r = null;
      try { r = await call('GET', API); } catch { r = null; }
      if (mine !== gen) return;
      if (r && r.status === 200 && r.data && Array.isArray(r.data.teams)) {
        const teams = r.data.teams.map((x) => {
          const old = kept && kept.teams.find((o) => o.workspace === x.workspace);
          return x.problem === 'storage' && !x.file && old && old.file ? { ...x, file: old.file } : x;
        });
        if (teams.length) cache.set({ email: email || '', teams, at: Date.now(), offline: false }); else cache.clear();
      } else if (r && [401, 403, 404].includes(r.status)) cache.clear();
      else if (kept) cache.set({ ...kept, offline: true });
    },
    async publish(workspace, own, additions, base) {
      const bytes = new TextEncoder().encode(JSON.stringify({ ...own, team: { additions: !!additions } }));
      return call('POST', API + '?workspace=' + encodeURIComponent(workspace) + '&base=' + encodeURIComponent(base || ''), bytes);
    },
    async stop(workspace) { return call('POST', API + '?action=remove&workspace=' + encodeURIComponent(workspace)); },   // the shell's door has GET and POST only
  };
}

export function mountStandards({ box, t, el, say, storage = globalThis.localStorage, doc = document, request = null }) {
  const store = standardsStore(storage);
  const sync = request ? teamSync({ request, storage }) : null;
  const teams = teamStore(storage);
  let email = '', signedIn = false;
  let confirming = null;   // {workspace, act: 'publish'|'stop'} waiting for the second press
  const choice = {};       // workspace → the "members may add their own" box
  let draft = '', review = null;
  const body = () => box.querySelector('[data-standards-body]');

  function check(text) {
    const r = cleanStandards(text);
    review = { text, standards: r.standards, problems: r.problems };
    return review;
  }
  function render() {
    const b = body(); if (!b) return;
    const kept = store.get();
    const rows = [el('p', {}, t('standards.lead'))];
    const team = teamRows(kept);
    if (team) rows.push(team, el('h3', { class: 'studio-h', 'data-own-head': true }, t('standards.team.own')));
    if (kept) {
      rows.push(el('div', { 'data-standards-kept': true },
        el('strong', {}, t('standards.kept', { firm: kept.firm || '?', revision: kept.revision || '-', updated: kept.updated || '-' })),
        el('details', {}, el('summary', {}, t('standards.show')), el('pre', { class: 'studio-assist-pre', 'data-standards-kept-text': true }, standardsText(kept))),
        el('div', { class: 'studio-btnrow' },
          el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', 'data-standards-edit': true, onclick: () => { draft = JSON.stringify(kept, null, 2); review = null; render(); } }, t('standards.edit')),
          el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', 'data-standards-export': true, onclick: () => download(kept) }, t('standards.export')),
          el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', 'data-standards-remove': true, onclick: () => { store.remove(); review = null; say(t('standards.removed')); render(); } }, t('standards.remove')))));
    } else rows.push(el('p', { class: 'studio-hint', 'data-standards-none': true }, t('standards.none')));
    const ta = el('textarea', { class: 'form-control', rows: '8', 'data-standards-text': true, 'aria-label': t('standards.text'), spellcheck: 'false' });
    ta.value = draft;
    ta.addEventListener('input', () => { draft = ta.value; });
    const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true, 'data-standards-file': true });
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0]; file.value = '';
      if (!f) return;
      if (f.size > LIMITS.bytes) { check('x'.repeat(LIMITS.bytes + 1)); render(); return; }
      draft = await f.text(); review = null; check(draft); render();
    });
    rows.push(el('div', {}, ta, file));
    rows.push(el('div', { class: 'studio-btnrow' },
      el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', 'data-standards-example': true, onclick: () => { draft = JSON.stringify(exampleStandards(), null, 2); review = null; render(); } }, t('standards.example')),
      el('button', { type: 'button', class: 'studio-btn studio-btn-sm studio-btn-line', 'data-standards-import': true, onclick: () => file.click() }, t('standards.import')),
      el('button', { type: 'button', class: 'studio-btn studio-btn-sm', 'data-standards-review': true, onclick: () => { check(draft); render(); } }, t('standards.review'))));
    if (review) {
      const r = review;
      rows.push(el('div', { class: 'studio-connectai-confirm', 'data-standards-review-box': true },
        r.problems.length ? el('ul', { 'data-standards-problems': true }, ...r.problems.map((p) => el('li', {}, p))) : null,
        r.standards ? [el('p', {}, t('standards.will', { firm: r.standards.firm || '?', revision: r.standards.revision || '-', updated: r.standards.updated || '-' })),
          el('pre', { class: 'studio-assist-pre', 'data-standards-preview': true }, standardsText(r.standards)),
          el('div', { class: 'studio-btnrow' },
            el('button', { type: 'button', class: 'studio-btn', 'data-standards-keep': true, onclick: () => { if (store.set(r.standards)) { say(t('standards.saved')); draft = ''; review = null; } else say(t('standards.failed'), 'error'); render(); } }, t('standards.keep')),
            el('button', { type: 'button', class: 'studio-btn studio-btn-line', onclick: () => { review = null; render(); } }, t('standards.no')))] : null));
    }
    b.replaceChildren(...rows);
  }
  const day = (iso) => String(iso || '').slice(0, 10) || '-';
  const btn = (key, attr, onclick, extra = {}, line = true) => el('button', { type: 'button', class: 'studio-btn studio-btn-sm' + (line ? ' studio-btn-line' : ''), [attr]: true, onclick, ...extra }, key);

  /** The team part: nothing at all for a person in no team (or in the browser edition, which has no account). */
  function teamRows(own) {
    const c = teams.get();
    if (!c || !c.teams.length) return null;
    const applied = appliedTeam(c);
    const parts = [el('h3', { class: 'studio-h' }, t('standards.team.title'))];
    if (c.offline) parts.push(el('p', { class: 'studio-hint', 'data-team-offline': true }, t('standards.team.offline', { date: new Date(c.at).toISOString().slice(0, 10) })));
    parts.push(el('details', { 'data-team-help': true }, el('summary', {}, t('standards.team.help')), el('p', {}, t('standards.team.help.publish')), el('p', {}, t('standards.team.help.read')), el('p', {}, t('standards.team.help.offline'))));
    for (const team of c.teams) {
      const f = teamFile(team);
      const rows = [el('strong', {}, team.name)];
      if (f) {
        rows.push(el('p', { 'data-team-updated': true }, t('standards.team.updated', { date: day(team.file.updated_at), name: team.file.updated_by || '?' }), team.can_publish ? '' : ' ' + t('standards.team.readonly')));
        if (applied && applied.workspace === team.workspace) rows.push(el('p', { class: 'studio-hint', 'data-team-layer': true }, t(f.additions ? 'standards.team.layered' : 'standards.team.only')));
        else rows.push(el('p', { class: 'studio-hint' }, t('standards.team.notapplied', { team: applied.name })));
        rows.push(el('details', {}, el('summary', {}, t('standards.show')), el('pre', { class: 'studio-assist-pre', 'data-team-text': true }, standardsText(mergeStandards(f.standards, null, { source: f.source })))));
      } else rows.push(el('p', { class: 'studio-hint', 'data-team-none': true }, t(team.problem ? 'standards.team.problem' : 'standards.team.none')));
      if (team.can_publish && sync && signedIn && !c.offline) rows.push(...publisherRows(team, f, own));
      parts.push(el('div', { 'data-team': team.workspace }, ...rows));
    }
    return el('div', { 'data-standards-team': true }, ...parts);
  }

  function publisherRows(team, f, own) {
    const ws = team.workspace;
    if (choice[ws] === undefined) choice[ws] = f ? f.additions : true;
    const check = el('input', { type: 'checkbox', 'data-team-additions': true });
    check.checked = choice[ws];
    check.addEventListener('change', () => { choice[ws] = check.checked; });
    const rows = [];
    if (f && own && JSON.stringify(own) !== JSON.stringify(f.standards)) rows.push(el('p', { class: 'studio-hint', 'data-team-differs': true }, t('standards.team.differs')));
    if (!own) rows.push(el('p', { class: 'studio-hint' }, t('standards.team.needown')));
    rows.push(el('label', { class: 'studio-check' }, check, ' ', el('span', {}, t('standards.team.additions'))));
    if (confirming && confirming.workspace === ws) {
      const stop = confirming.act === 'stop';
      rows.push(el('div', { class: 'studio-connectai-confirm', 'data-team-confirm': true },
        el('p', {}, t(stop ? 'standards.team.stop.sure' : 'standards.team.publish.sure', { team: team.name })),
        el('div', { class: 'studio-btnrow' },
          btn(t(stop ? 'standards.team.stop' : 'standards.team.publish', { team: team.name }), 'data-team-yes', () => change(team, stop, own), {}, false),
          btn(t('standards.no'), 'data-team-no', () => { confirming = null; render(); }))));
    } else {
      rows.push(el('div', { class: 'studio-btnrow' },
        btn(t('standards.team.publish', { team: team.name }), 'data-team-publish', () => { confirming = { workspace: ws, act: 'publish' }; render(); }, own ? {} : { disabled: true }),
        f ? btn(t('standards.team.copy'), 'data-team-copy', () => { draft = JSON.stringify(f.standards, null, 2); review = null; render(); }) : null,
        f ? btn(t('standards.team.stop', { team: team.name }), 'data-team-stop', () => { confirming = { workspace: ws, act: 'stop' }; render(); }) : null));
    }
    return rows;
  }

  async function change(team, stop, own) {
    confirming = null;
    let r = null;
    try { r = stop ? await sync.stop(team.workspace) : await sync.publish(team.workspace, own, choice[team.workspace], team.file ? team.file.sha256 : ''); } catch { r = null; }
    const ok = !!r && r.status === 200;
    if (ok) say(t(stop ? 'standards.team.stopped' : 'standards.team.published', { team: team.name }));
    else say(t(r && r.code === 'conflict' ? 'standards.team.conflict' : 'standards.failed'), 'error');
    delete choice[team.workspace];
    await refresh();
  }

  async function refresh() {
    if (sync && signedIn) await sync.refresh(email);
    render();
  }
  /** The hub read the account: signed in reads the team file, signed out drops the copy. Other states (waiting, unknown) keep it. */
  async function account(acct) {
    if (!sync) return;
    signedIn = acct.state === 'signed_in';
    email = (acct.user && acct.user.email) || '';
    if (acct.state === 'signed_out') { sync.clear(); confirming = null; }
    await refresh();
  }

  function download(s) {
    try {
      const a = doc.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' }));
      a.download = 'firm-standards.json';
      doc.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch { say(t('standards.failed'), 'error'); }
  }
  return { render, store, account, opened: refresh };
}
