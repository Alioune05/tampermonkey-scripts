// ==UserScript==
// @name         YouTube No Hotkey Help
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.0.0
// @description  Keeps YouTube's keyboard shortcuts dialog from opening
// @match        *://www.youtube.com/*
// @match        *://youtube.com/*
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-no-hotkey-help.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-no-hotkey-help.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// @icon         https://www.youtube.com/favicon.ico
// ==/UserScript==

(function () {
  'use strict';

  if (window.__ytNoHotkeyHelp) return;
  window.__ytNoHotkeyHelp = true;

  // On French AZERTY the dialog opens on Shift+: and Shift+!, which are also
  // how `/` (focus search) and `8` (seek to 80%) are typed there. Filtering the
  // keystrokes would break those, so the dialog is closed as it opens instead.
  const HELP_DIALOG = 'ytd-hotkey-dialog-renderer, yt-hotkey-dialog-renderer';

  // Closing the paper dialog rather than hiding its content also drops the
  // backdrop and the focus trap that come with it.
  function suppressHelp(dialog) {
    const host = dialog.closest('tp-yt-paper-dialog');
    if (host && typeof host.close === 'function') {
      if (host.opened) host.close();
      return host;
    }
    dialog.style.display = 'none';
    return null;
  }

  const watchedHosts = new WeakSet();

  function watch(dialog) {
    const host = suppressHelp(dialog);
    if (!host || watchedHosts.has(host)) return;
    watchedHosts.add(host);
    new MutationObserver(() => {
      const current = host.querySelector(HELP_DIALOG);
      if (current) suppressHelp(current);
    }).observe(host, { attributes: true, attributeFilter: ['aria-hidden', 'style'] });
  }

  new MutationObserver(() => {
    const dialog = document.querySelector(HELP_DIALOG);
    if (dialog) watch(dialog);
  }).observe(document, { childList: true, subtree: true });
})();
