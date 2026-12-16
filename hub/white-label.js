/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — words come from the hub's language file through the t() the caller hands in. */
/**
 * white-label.js — White Label: a company's own name in Studio's header (FX.1150, owner 2026-12-13), for a company's own use.
 * The name belongs to the ACCOUNT and only a paid licensed one may have it; it is SET on the website account page Purchases (/account/purchases, the check box "Enable White Label"), never here. Studio only reads:
 * GET /api/v1/me/white-label through the shell's cloud.request answers {allowed, enabled, name} (nothing without a paid license in force). Signed out, a free account, a trial or a
 * lapsed license = the standard header; the saved name stays on the account.
 * The answer is also written to localStorage "cc-white-label" ({allowed: show it, name, at}), which every app window of this Studio reads (assets/scripts/app-white-label.js).
 * The header keeps the logo mark and the product: the company is the title, "CadCraft Studio" stays beside it, small. Settings › Studio has one read-only line.
 *   const co = createWhiteLabel({ desk, t, root: document, storage }); co.refresh(signedIn); co.paint();
 */
export const WL_MAX = 24;
export function cleanWl(v) {
  if (typeof v !== 'string') return '';
  v = v.replace(new RegExp('[\\u0000-\\u001f\\u007f\\u2028\\u2029\\u200b-\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ufeff]', 'g'), ' ').replace(/\s+/g, ' ').trim();
  const a = Array.from(v);
  return a.length > WL_MAX ? a.slice(0, WL_MAX).join('') : v;
}

export function createWhiteLabel({ desk, t, root = document, storage = globalThis.localStorage, site = 'https://getcadcraft.com' }) {
  const KEY = 'cc-white-label';
  let state = { allowed: false, name: '' }, baseTitle = null;
  const remember = () => { try { storage.setItem(KEY, JSON.stringify({ allowed: state.allowed, name: state.name, at: Date.now() })); } catch { /* private mode */ } };

  function paint() {
    const shown = state.allowed && state.name ? state.name : '';
    const h1 = root.querySelector('.studio-name');
    if (h1) {
      h1.replaceChildren();
      if (shown) {
        const a = root.createElement('span'); a.className = 'studio-name-co'; a.textContent = shown; a.title = shown;   // text, never markup
        const b = root.createElement('small'); b.className = 'studio-name-sub'; b.textContent = t('studio.name');
        h1.append(a, b);
        h1.setAttribute('data-wl', '');
      } else { h1.textContent = t('studio.name'); h1.removeAttribute('data-wl'); }
      if (baseTitle === null) baseTitle = root.title;
      root.title = shown ? shown + ' | ' + baseTitle : baseTitle;
    }
    const set = root.querySelector('[data-wl-set]');
    if (set) {
      set.hidden = !shown;
      const line = set.querySelector('[data-wl-line]');
      if (line && shown) {
        const [before, after] = t('settings.whitelabel.line', { name: '\u0000' }).split('\u0000');
        const n = root.createElement('b'); n.textContent = shown;
        const a = root.createElement('a'); a.href = site + '/account/purchases#white-label'; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = t('settings.whitelabel.link');
        line.replaceChildren(before || '', n, after || '', ' ', a);
      }
    }
  }

  async function refresh(signedIn) {
    if (!signedIn || !desk || !desk.cloud || typeof desk.cloud.request !== 'function') { state = { allowed: false, name: '' }; remember(); paint(); return state; }
    try {
      const r = await desk.cloud.request({ method: 'GET', path: '/api/v1/me/white-label', body: null });
      let j = null; try { j = r.json(); } catch { j = null; }
      const d = j && j.data;
      state = r.status === 200 && d && d.allowed === true && d.enabled === true && cleanWl(d.name) ? { allowed: true, name: cleanWl(d.name) } : { allowed: false, name: '' };
    } catch { /* offline: what was known stays */ }
    remember(); paint();
    return state;
  }
  return { refresh, paint, state: () => ({ ...state }) };
}
