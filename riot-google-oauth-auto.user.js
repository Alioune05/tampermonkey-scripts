// ==UserScript==
// @name         Riot Games Google OAuth Auto
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.1.0
// @description  Automatically click through the Riot Games Google OAuth page and close on success
// @icon         https://www.google.com/favicon.ico
// @match        *://accounts.google.com/v3/signin/accountchooser*
// @match        *://accounts.google.com/AccountChooser*
// @match        *://accounts.google.com/signin/oauth/consent*
// @match        *://authenticate.riotgames.com/*
// @grant        window.close
// @grant        GM_setValue
// @grant        GM_getValue
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/riot-google-oauth-auto.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/riot-google-oauth-auto.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// ==/UserScript==

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Is this page part of a Riot login?
  // ---------------------------------------------------------------------------
  // This script picks an account and confirms a consent screen on the user's
  // behalf, so the answer has to come from where the flow will send the token,
  // not from the presence of the word "riotgames" somewhere in the URL: any page
  // carrying an attacker controlled ?continue= would pass that test.
  const RIOT_HOSTS = ['riotgames.com'];
  const FLOW_PARAMS = ['redirect_uri', 'app_domain', 'continue', 'next', 'followup'];

  // Values come as full URLs (redirect_uri, continue) or as bare hosts
  // (app_domain). Anything that resolves to a path rather than a host fails,
  // which is what we want: riotgames.com.evil.com and evil.com/riotgames are
  // both rejected.
  function isRiotHost(value) {
    if (!value) return false;
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
    try {
      const { hostname } = new URL(candidate);
      return RIOT_HOSTS.some(host => hostname === host || hostname.endsWith(`.${host}`));
    } catch (_) { return false; }
  }

  // Google nests the real request inside ?continue= while walking the sign-in
  // steps, so one level of recursion is needed when a parameter points back at
  // Google itself.
  function isRiotFlowUrl(href, depth = 0) {
    let params;
    try { params = new URL(href).searchParams; } catch (_) { return false; }
    for (const key of FLOW_PARAMS) {
      const value = params.get(key);
      if (!value) continue;
      if (isRiotHost(value)) return true;
      if (depth < 1 && /^https?:\/\//i.test(value) && isRiotFlowUrl(value, depth + 1)) return true;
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
  // sessionStorage is per tab and per origin, which is what the later sign-in
  // steps need: once Google has walked through a password or a 2FA prompt the
  // URL no longer mentions the Riot request, so the only honest way to tell the
  // consent screen apart from an unrelated one is to have seen the Riot request
  // in this very tab.
  //
  // GM storage is shared across origins, which is what the success page needs:
  // authenticate.riotgames.com cannot read anything Google wrote.
  const TAB_KEY = 'riot_google_flow_tab';
  const FLOW_KEY = 'riot_google_flow_started';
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
  // Success page: authenticate.riotgames.com shows "Connexion au client Riot"
  // once the OAuth handshake completes. Close as soon as the panel renders.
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
      observer.observe(document.body, { childList: true, subtree: true });

      const interval = setInterval(() => {
        if (settle()) { observer.disconnect(); clearInterval(interval); }
      }, 300);
      setTimeout(() => { observer.disconnect(); clearInterval(interval); }, 15_000);
    }
    return;
  }

  // ---------------------------------------------------------------------------
  // Guard: act on a verified Riot request, or on a later step of one this tab
  // already went through.
  // ---------------------------------------------------------------------------
  if (isRiotFlow()) markFlow();
  else if (!tabInFlow()) { standDown('no verified Riot request in this tab'); return; }

  // ---------------------------------------------------------------------------
  // Account chooser: click the first visible account row.
  // ---------------------------------------------------------------------------
  function tryClickAccount() {
    const btn = document.querySelector('[data-button-type="multipleChoiceIdentifier"]');
    if (btn && btn.offsetParent !== null) {
      btn.click();
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Consent page (first authorisation only): click the primary action button.
  // ---------------------------------------------------------------------------
  function tryClickConsent() {
    const candidates = [
      document.querySelector('[data-primary-action-button]'),
      document.querySelector('button[type="submit"]'),
      ...[...document.querySelectorAll('button')].filter(b => {
        const t = b.textContent.trim().toLowerCase();
        return (t.includes('continue') || t.includes('continuer') ||
                t.includes('allow') || t.includes('autoriser')) &&
               b.offsetParent !== null;
      }),
    ].filter(Boolean);

    for (const el of candidates) {
      if (el.offsetParent !== null) {
        el.click();
        return true;
      }
    }
    return false;
  }

  function tryClick() {
    return tryClickAccount() || tryClickConsent();
  }

  if (!tryClick()) {
    const observer = new MutationObserver(() => {
      if (tryClick()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), 10_000);
  }

})();
