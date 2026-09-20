// ==UserScript==
// @name         Riot Games Facebook OAuth Auto
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.1.2
// @description  Automatically click through the Riot Games Facebook OAuth page and close on success
// @icon         https://www.facebook.com/favicon.ico
// @match        *://www.facebook.com/dialog/oauth*
// @match        *://www.facebook.com/*/dialog/oauth*
// @match        *://m.facebook.com/dialog/oauth*
// @match        *://m.facebook.com/*/dialog/oauth*
// @match        *://web.facebook.com/dialog/oauth*
// @match        *://web.facebook.com/*/dialog/oauth*
// @match        *://www.facebook.com/privacy/consent*
// @match        *://m.facebook.com/privacy/consent*
// @match        *://web.facebook.com/privacy/consent*
// @match        *://www.facebook.com/login*
// @match        *://m.facebook.com/login*
// @match        *://web.facebook.com/login*
// @match        *://authenticate.riotgames.com/*
// @grant        window.close
// @grant        GM_setValue
// @grant        GM_getValue
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/riot-fb-oauth-auto.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/riot-fb-oauth-auto.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// ==/UserScript==

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Is this page part of a Riot login?
  // ---------------------------------------------------------------------------
  // This script clicks a consent button on the user's behalf, so the answer has
  // to come from where the flow will send the token, not from the presence of
  // the word "riotgames" somewhere in the URL: any page carrying an attacker
  // controlled ?next= would pass that test.
  const RIOT_HOSTS = ['riotgames.com'];
  const FLOW_PARAMS = ['redirect_uri', 'app_domain', 'continue', 'next', 'followup'];

  // Values come as full URLs (redirect_uri) or as bare hosts (app_domain).
  // Anything that resolves to a path rather than a host fails, which is what we
  // want: riotgames.com.evil.com and evil.com/riotgames are both rejected.
  function isRiotHost(value) {
    if (!value) return false;
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
    try {
      const { hostname } = new URL(candidate);
      return RIOT_HOSTS.some(host => hostname === host || hostname.endsWith(`.${host}`));
    } catch (_) { return false; }
  }

  // Facebook hides the request in more than one wrapper: ?next= on /login, a
  // path-relative /dialog/oauth, and on the GDP interstitial a PHP-style
  // params[redirect_uri] whose value is a JSON literal, quotes and escaped
  // slashes included ("https:\/\/authenticate.riotgames.com\/..."). Two levels
  // of recursion cover the chain GDP -> login -> dialog without ever treating
  // an arbitrary query value as a signal.
  function isRiotFlowUrl(href, depth = 0) {
    let url;
    try { url = new URL(href, location.href); } catch (_) { return false; }
    const values = [];
    for (const [key, raw] of url.searchParams) {
      if (!raw) continue;
      const name = (key.match(/\[([^\]]+)\]$/) || [null, key])[1];
      let value = raw;
      if (raw[0] === '"' || raw[0] === '{' || raw[0] === '[') {
        try { value = JSON.parse(raw); } catch (_) {}
      }
      if (typeof value === 'string') {
        if (FLOW_PARAMS.includes(name)) values.push(value);
      } else if (value && typeof value === 'object') {
        JSON.stringify(value, (k, v) => {
          if (typeof v === 'string' && FLOW_PARAMS.includes(k)) values.push(v);
          return v;
        });
      }
    }
    for (const value of values) {
      if (isRiotHost(value)) return true;
      if (depth < 2 && (/^https?:\/\//i.test(value) || value.startsWith('/')) &&
          isRiotFlowUrl(value, depth + 1)) return true;
    }
    return false;
  }

  function isRiotFlow() {
    return isRiotFlowUrl(location.href);
  }

  // ---------------------------------------------------------------------------
  // Remembering that a flow is under way
  // ---------------------------------------------------------------------------
  // Two storages, because the two guards below need different scopes.
  //
  // sessionStorage is per tab and per origin, which is what the privacy consent
  // interstitial needs: its URL carries no trace of the OAuth request, so the
  // only honest way to tell it apart from an unrelated visit is to have seen the
  // Riot dialog in this very tab.
  //
  // GM storage is shared across origins, which is what the success page needs:
  // authenticate.riotgames.com cannot read anything Facebook wrote.
  const TAB_KEY = 'riot_fb_flow_tab';
  const FLOW_KEY = 'riot_fb_flow_started';
  // Long enough for a password and a 2FA prompt, short enough that a later,
  // unrelated visit is not mistaken for the tail of the flow.
  const FLOW_TTL = 10 * 60 * 1000;

  // Standing down is the failure mode worth reporting: should Riot ever move its
  // callback off riotgames.com, this line is how you find out, and RIOT_HOSTS is
  // where you fix it. Kept at debug level so an ordinary visit stays quiet.
  const standDown = (why) => console.debug('[riot-oauth] standing down:', why, location.href);

  const isFresh = (at) => Date.now() - Number(at || 0) < FLOW_TTL;

  function markFlow() {
    const now = Date.now();
    try { sessionStorage.setItem(TAB_KEY, String(now)); } catch (_) {}
    GM_setValue(FLOW_KEY, now);
  }

  function tabInFlow() {
    try { return isFresh(sessionStorage.getItem(TAB_KEY)); } catch (_) { return false; }
  }

  function flowRecentlyStarted() {
    return isFresh(GM_getValue(FLOW_KEY, 0));
  }

  // ---------------------------------------------------------------------------
  // Success page: authenticate.riotgames.com shows a "Connexion au client Riot"
  // panel once the OAuth handshake is complete. Close the tab as soon as that
  // panel is in the DOM (the page is React-rendered so we need an observer).
  // ---------------------------------------------------------------------------
  // Closing on the mere presence of a panel closes an error panel just as
  // happily, and closes a tab opened to read that page on purpose. So only a
  // flow this script actually drove gets closed, and only without a visible
  // error. A login completed by hand leaves the tab alone.
  if (location.hostname === 'authenticate.riotgames.com') {
    if (!flowRecentlyStarted()) { standDown('this tab was not opened by a flow we drove'); return; }

    const hasVisibleError = () => [...document.querySelectorAll(
      '[role="alert"], [data-testid*="error"], [class*="error"]',
    )].some(el => el.offsetParent !== null && el.textContent.trim());

    // Returns true once there is nothing left to wait for, closing or not.
    const settle = () => {
      if (!document.querySelector('[data-testid="panel-title"]')) return false;
      if (hasVisibleError()) { standDown('the panel shows an error'); return true; }
      GM_setValue(FLOW_KEY, 0);
      window.close();
      return true;
    };

    if (!settle()) {
      const observer = new MutationObserver(() => {
        if (settle()) observer.disconnect();
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });

      const interval = setInterval(() => {
        if (settle()) { observer.disconnect(); clearInterval(interval); }
      }, 300);
      setTimeout(() => { observer.disconnect(); clearInterval(interval); }, 15_000);
    }
    return;
  }

  // ---------------------------------------------------------------------------
  // Guard: act on a verified Riot request, or on a page Facebook interposed in
  // one this tab already went through.
  // ---------------------------------------------------------------------------
  if (isRiotFlow()) markFlow();
  else if (!tabInFlow()) { standDown('no verified Riot request in this tab'); return; }

  // ---------------------------------------------------------------------------
  // GDPR/privacy consent page (facebook.com/privacy/consent*):
  // Facebook shows this before the OAuth dialog. Click the continue/accept
  // button to proceed. Matched by exact text (localized).
  // ---------------------------------------------------------------------------
  const CONSENT_EXACT = new Set([
    'continuer',       // fr
    'continue',        // en
    'confirmer',       // fr
    'confirm',         // en
    'accepter',        // fr
    'accept',          // en
    'weiter',          // de
    'continuar',       // es/pt
    'continua',        // it
  ]);

  // offsetParent is null for display:none and for position:fixed, and Facebook
  // sticks the Continue control in a fixed footer on the GDP modal.
  function isShown(el) {
    if (!el || el.getAttribute('aria-disabled') === 'true' || el.disabled) return false;
    if (typeof el.checkVisibility === 'function') return el.checkVisibility();
    return el.getClientRects().length > 0;
  }

  function findConsentButton() {
    const path = location.pathname;
    if (!path.startsWith('/privacy/consent') && !path.includes('/dialog/oauth')) return null;
    for (const el of document.querySelectorAll('[role="button"], button')) {
      const text = el.textContent.trim().toLowerCase();
      if (CONSENT_EXACT.has(text) && isShown(el)) return el;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // OAuth dialog / consent page: "Continue as <Name>" button.
  //
  // Facebook renders this with a stable aria-label. Use it first, then fall
  // back to text-content scanning. The French stem stops at "qu" so both
  // "en tant que Jean" and "en tant qu'Alioune" match.
  // ---------------------------------------------------------------------------
  const CONTINUE_PREFIXES = [
    'continuer en tant qu',  // fr (que / qu')
    'continue as',           // en
    'weiter als',            // de
    'continuar como',        // es / pt
    'continua come',         // it
  ];

  function findContinueButton() {
    for (const el of document.querySelectorAll('[role="button"],[role="link"],button')) {
      const label = (el.getAttribute('aria-label') || '').trim().toLowerCase();
      const text = el.textContent.trim().toLowerCase();
      // aria-label may embed the phrase; textContent of a wrapper includes the
      // whole dialog, so only a prefix match is trusted there.
      if ((CONTINUE_PREFIXES.some(p => label.startsWith(p) || label.includes(p)) ||
           CONTINUE_PREFIXES.some(p => text.startsWith(p))) && isShown(el)) return el;
    }
    // The GDP modal wraps the label in nothing but role="none" divs, so there
    // may be no button to walk up to. Clicking the label works anyway: the
    // event bubbles to whichever ancestor React bound the handler on.
    for (const span of document.querySelectorAll('span')) {
      const text = span.textContent.trim().toLowerCase();
      if (!CONTINUE_PREFIXES.some(p => text.startsWith(p))) continue;
      const target = span.closest('[role="button"],[role="link"],button,a') || span;
      if (isShown(target)) return target;
    }
    return null;
  }

  function tryClick() {
    const btn = findConsentButton() || findContinueButton();
    if (btn && isShown(btn)) {
      btn.click();
      return true;
    }
    return false;
  }

  // document-start runs before <body> exists, so observe the root and give up
  // loudly: a silent 10s timeout is how this going quiet went unnoticed.
  const observer = new MutationObserver(() => {
    if (tryClick()) { observer.disconnect(); clearInterval(interval); }
  });
  const interval = setInterval(() => {
    if (tryClick()) { observer.disconnect(); clearInterval(interval); }
  }, 200);
  observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ['aria-disabled'],
  });

  setTimeout(() => {
    observer.disconnect();
    clearInterval(interval);
    standDown('no continue button found');
  }, 10_000);

})();
