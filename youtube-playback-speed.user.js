// ==UserScript==
// @name         YouTube Playback Speed
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.1.0
// @description  Shift+. speeds up the video, Shift+? slows it down (overrides YouTube's ? help), ; steps to the next frame
// @match        *://www.youtube.com/*
// @match        *://youtube.com/*
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playback-speed.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playback-speed.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// @icon         https://www.youtube.com/favicon.ico
// ==/UserScript==

(function () {
  'use strict';

  if (window.__ytPlaybackSpeed) return;
  window.__ytPlaybackSpeed = true;

  const DEFAULT_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

  function moviePlayer() {
    return document.querySelector('#movie_player, #shorts-player, .html5-video-player');
  }

  function videoEl() {
    return moviePlayer()?.querySelector('video') || document.querySelector('video');
  }

  function isVideoPage() {
    return location.pathname === '/watch' || location.pathname.startsWith('/shorts/');
  }

  // Bound on characters rather than physical keys so both layouts reach both
  // directions. YouTube's native Shift+< is unreachable on French AZERTY (Mac
  // included): `<` sits unshifted there, and holding Shift on that key gives
  // `>`. Shift+? is the reachable slow-down, hence the help dialog to dismiss
  // below. Don't fold this back onto < / > alone.
  function speedDirection(e) {
    if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return null;
    if (e.key === '.' || e.key === '>') return 1;
    if (e.key === '?' || e.key === '<') return -1;
    return null;
  }

  // `.` is YouTube's next-frame key, but on French AZERTY it needs Shift, which
  // is the speed-up above. `;` sits unshifted on that same key, so it stands in
  // for `.`, next to the native `,` for the previous frame.
  function isNextFrameKey(e) {
    return e.key === ';' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
  }

  // Assumed frame length, only used when YouTube ignores the replayed key.
  const FALLBACK_FRAME = 1 / 30;

  // Replaying the key keeps YouTube's own frame step, which knows the real
  // frame rate.
  function nextFrame(target) {
    const video = videoEl();
    const before = video?.currentTime;
    const replay = new KeyboardEvent('keydown', {
      key: '.', code: 'Period', bubbles: true, cancelable: true, composed: true,
    });
    // keyCode is not part of KeyboardEventInit and would otherwise read 0.
    Object.defineProperty(replay, 'keyCode', { value: 190 });
    Object.defineProperty(replay, 'which', { value: 190 });
    target.dispatchEvent(replay);
    setTimeout(() => {
      if (!video || !video.paused || video.currentTime !== before) return;
      video.currentTime = Math.min(video.duration || Infinity, before + FALLBACK_FRAME);
    }, 50);
  }

  function dismissHotkeyHelp() {
    const dialog = document.querySelector('ytd-hotkey-dialog-renderer, yt-hotkey-dialog-renderer');
    if (!dialog) return;
    const close = dialog.querySelector('#dismiss, [aria-label="Close"], [aria-label="Fermer"]');
    if (close) close.click();
    else dialog.remove();
  }

  function isTypingTarget(el) {
    if (!el || el === document || el === document.body) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function rates() {
    const player = moviePlayer();
    const list = typeof player?.getAvailablePlaybackRates === 'function'
      && player.getAvailablePlaybackRates();
    return list && list.length ? list : DEFAULT_RATES;
  }

  function currentRate() {
    const player = moviePlayer();
    if (typeof player?.getPlaybackRate === 'function') return player.getPlaybackRate();
    return videoEl()?.playbackRate || 1;
  }

  function nearestIndex(list, value) {
    let best = 0;
    let dist = Infinity;
    for (let i = 0; i < list.length; i++) {
      const d = Math.abs(list[i] - value);
      if (d < dist) { dist = d; best = i; }
    }
    return best;
  }

  function setRate(next) {
    const player = moviePlayer();
    if (typeof player?.setPlaybackRate === 'function') player.setPlaybackRate(next);
    const video = videoEl();
    if (video) video.playbackRate = next;
    showBezel(next);
  }

  function step(direction) {
    const list = rates();
    const i = nearestIndex(list, currentRate());
    const next = list[Math.min(list.length - 1, Math.max(0, i + direction))];
    if (next !== currentRate()) setRate(next);
    else showBezel(next);
  }

  let bezelTimer = null;

  function showBezel(rate) {
    if (!document.body) return;
    let el = document.getElementById('yt-speed-bezel');
    if (!el) {
      el = document.createElement('div');
      el.id = 'yt-speed-bezel';
      el.setAttribute('style', `all:unset; box-sizing:border-box; position:fixed; top:50%; left:50%;
        transform:translate(-50%,-50%); z-index:2147483647; padding:10px 18px; border-radius:8px;
        background:rgba(0,0,0,0.75); color:#fff; font:600 20px/1 -apple-system,BlinkMacSystemFont,
        "Segoe UI",Roboto,sans-serif; pointer-events:none; opacity:0; transition:opacity .15s;`);
    }
    if (!el.isConnected) document.body.appendChild(el);
    el.textContent = `${rate}x`;
    el.style.opacity = '1';
    clearTimeout(bezelTimer);
    bezelTimer = setTimeout(() => { el.style.opacity = '0'; }, 700);
  }

  // Window capture runs before YouTube's document listeners. Also block
  // keypress/keyup: the ? help dialog is often bound to those, not keydown.
  const capture = { capture: true, passive: false };

  function onSpeedKey(e, apply) {
    const direction = speedDirection(e);
    if (direction == null) return;
    if (isTypingTarget(e.target) || !isVideoPage()) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (!apply) return;

    if (videoEl()) step(direction);
    if (direction < 0) {
      dismissHotkeyHelp();
      setTimeout(dismissHotkeyHelp, 0);
      setTimeout(dismissHotkeyHelp, 50);
    }
  }

  window.addEventListener('keydown', (e) => onSpeedKey(e, true), capture);
  window.addEventListener('keypress', (e) => onSpeedKey(e, false), capture);
  window.addEventListener('keyup', (e) => onSpeedKey(e, false), capture);

  window.addEventListener('keydown', (e) => {
    if (!isNextFrameKey(e) || isTypingTarget(e.target) || !isVideoPage()) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    nextFrame(e.target);
  }, capture);
})();
