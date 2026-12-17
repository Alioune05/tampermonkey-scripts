// ==UserScript==
// @name         gdrive-secrets-sync OAuth Auto
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.1.1
// @description  Click through the gdrive-secrets-sync unverified-app warning and close the localhost tab
// @icon         https://www.google.com/favicon.ico
// @match        *://accounts.google.com/o/oauth2/*
// @match        *://accounts.google.com/signin/oauth/*
// @match        *://accounts.google.com/v3/signin/*
// @match        *://accounts.google.com/signin/v2/*
// @match        *://accounts.google.com/AccountChooser*
// @match        *://accounts.google.com/accountchooser*
// @match        http://127.0.0.1/*
// @grant        window.close
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/gdrive-secrets-sync-oauth-auto.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/gdrive-secrets-sync-oauth-auto.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// ==/UserScript==

(function () {
  'use strict';

  // The CLI (internal/drive/oauth.go) puts this exact value in `state` and
  // sends the browser back to http://127.0.0.1:<random-port>/?state=...&code=...
  // Matching the state, rather than "any localhost OAuth", is what keeps this
  // from clicking through gcloud or another tool's consent screen.
  const STATE = 'gdrive-secrets-sync';
  const FLOW_PARAMS = ['continue', 'next', 'followup'];
  const TAB_KEY = 'gdrive_secrets_sync_flow_tab';
  // The warning step often drops the original query. Long enough to finish
  // the consent click, short enough that a later unrelated Google page in
  // this tab is not treated as the tail of the flow.
  const FLOW_TTL = 10 * 60 * 1000;
  const CLICKED = 'data-gdrive-secrets-sync';

  const standDown = (why) => console.debug('[gdrive-secrets-sync] standing down:', why, location.href);

  function normalize(text) {
    return String(text || '').replace(/\u200b|\u200c|\u200d|\ufeff/g, '').replace(/\s+/g, ' ').trim();
  }

  // Labels are Google's, in the languages this account actually sees. "Revenir
  // en lieu sûr" / "Back to safety" aborts the grant: it must never be clicked.
  // The unsafe link is the second step, after "Paramètres avancés" expands it,
  // and Google sometimes leaves "(non sécurisé)" outside the anchor itself.
  function classify(text, contextText) {
    const label = normalize(text);
    const context = normalize(contextText || '');
    if (/^(revenir en lieu sûr|back to safety)$/i.test(label)) return 'safety';
    if (/^(paramètres avancés|advanced)$/i.test(label)) return 'advanced';
    const unsafe = /\((?:non s[eé]curis[eé]e?|unsafe)\)/i;
    if (unsafe.test(label)) return 'unsafe';
    // `\b` does not treat "à" as a word character, so the boundary is a space.
    if (/^(?:acc[eé]der [àa]|go to)(?:\s|$)/i.test(label) && unsafe.test(context)) return 'unsafe';
    if (/^(continuer|continue|autoriser|allow)$/i.test(label)) return 'consent';
    return null;
  }

  // Advanced expands the unsafe link and also collapses it, so once that link
  // is on screen it has to win. Consent is the testing-mode screen, which
  // offers Continuer next to Revenir en lieu sûr and has no Advanced link.
  function pickClick(items) {
    const visible = items.filter(item => item.visible && item.kind && item.kind !== 'safety');
    return visible.find(item => item.kind === 'unsafe')
      || visible.find(item => item.kind === 'advanced')
      || visible.find(item => item.kind === 'consent')
      || null;
  }

  function isOurFlowUrl(href, depth = 0) {
    let url;
    try { url = new URL(href); } catch (_) { return false; }
    if (url.searchParams.get('state') === STATE) return true;
    if (depth >= 3) return false;
    for (const key of FLOW_PARAMS) {
      const value = url.searchParams.get(key);
      if (!value) continue;
      if (isOurFlowUrl(value, depth + 1)) return true;
      // Account chooser URLs sometimes percent-encode the nested request twice.
      try {
        const decoded = decodeURIComponent(value);
        if (decoded !== value && isOurFlowUrl(decoded, depth + 1)) return true;
      } catch (_) {}
    }
    return false;
  }

  // The account chooser URL drops `state`, but the same request is still in the
  // page (WIZ_global_data, IJ_values, the noscript refresh), in plain or escaped form.
  // shortcut: regex over page source, a Google markup change breaks it silently, upgrade to the parsed WIZ data if that happens.
  const STATE_IN_PAGE = /state(?:[^a-z0-9]|u003d|x3d|quot)+gdrive-secrets-sync(?![\w-])/i;

  function isOurFlow() {
    return isOurFlowUrl(location.href) || STATE_IN_PAGE.test(document.documentElement.innerHTML);
  }

  function isFresh(at) {
    return Date.now() - Number(at || 0) < FLOW_TTL;
  }

  function markFlow() {
    try { sessionStorage.setItem(TAB_KEY, String(Date.now())); } catch (_) {}
  }

  function tabInFlow() {
    try { return isFresh(sessionStorage.getItem(TAB_KEY)); } catch (_) { return false; }
  }

  // The CLI writes this English sentence itself; a failed grant says
  // "Authorization failed" and stays open so the error can be read.
  if (location.hostname === '127.0.0.1') {
    let state = null;
    try { state = new URL(location.href).searchParams.get('state'); } catch (_) {}
    if (state !== STATE) { standDown('localhost page is not our callback'); return; }

    const done = () => /authorization complete/i.test(document.body ? document.body.textContent : '');
    const finish = () => {
      if (!done()) return false;
      window.close();
      return true;
    };
    if (!finish()) {
      const observer = new MutationObserver(() => {
        if (finish()) observer.disconnect();
      });
      observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
      setTimeout(() => observer.disconnect(), 15_000);
    }
    return;
  }

  if (isOurFlow()) markFlow();
  else if (!tabInFlow()) { standDown('no gdrive-secrets-sync state in this tab'); return; }

  // The chooser is only passed when it lists exactly one account. With several,
  // the grant could land on the wrong Google account, so the user picks.
  function soleAccountRow(rows) {
    const accounts = rows.filter(row => /@/.test(row.email || ''));
    return accounts.length === 1 ? accounts[0].el : null;
  }

  function isVisible(el) {
    if (el.closest('[aria-hidden="true"]')) return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return el.getClientRects().length > 0;
  }

  function labelCandidates(el) {
    const texts = [];
    const span = el.querySelector('span');
    if (span) texts.push(span.textContent || '');
    texts.push(el.textContent || '');
    return texts;
  }

  function findTarget() {
    const nodes = [...document.querySelectorAll('a, button, [role="link"], [role="button"]')];
    const labeled = [];
    for (const el of nodes) {
      if (el.getAttribute(CLICKED) === '1') continue;
      if (!isVisible(el)) continue;
      const parent = el.parentElement;
      const context = parent && (parent.textContent || '').length <= 400 ? parent.textContent : '';
      const kind = labelCandidates(el).map(text => classify(text, context)).find(Boolean);
      if (!kind) continue;
      labeled.push({ el, kind, visible: true });
    }
    const pruned = labeled.filter(item => !labeled.some(other => other !== item && item.el.contains(other.el)));
    const choice = pickClick(pruned);
    if (choice) return choice.el;
    const rows = [...document.querySelectorAll('[data-identifier]')]
      .filter(el => el.getAttribute(CLICKED) !== '1' && isVisible(el))
      .map(el => ({ el, email: el.getAttribute('data-identifier') }));
    return soleAccountRow(rows);
  }

  function tick() {
    const target = findTarget();
    if (!target) return false;
    target.setAttribute(CLICKED, '1');
    target.click();
    return true;
  }

  // Two clicks happen on the warning page (Advanced, then the unsafe link)
  // before it navigates, so the observer has to stay up after the first one.
  const observer = new MutationObserver(() => { tick(); });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  const interval = setInterval(tick, 300);
  setTimeout(() => { observer.disconnect(); clearInterval(interval); }, 20_000);
  tick();
})();
