// ==UserScript==
// @name         YouTube Ad Skip
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.0.0
// @description  Skip in-player YouTube ads by reloading the video, without dropping quality to 480p
// @match        *://www.youtube.com/*
// @match        *://youtube.com/*
// @match        *://m.youtube.com/*
// @match        *://music.youtube.com/*
// @exclude      *://studio.youtube.com/*
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-ad-skip.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-ad-skip.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// @icon         https://www.youtube.com/favicon.ico
// ==/UserScript==

// Reload-to-skip, rather than clicking "Skip": adapted from tientq64's
// Auto Skip YouTube Ads (MIT).
(function () {
  'use strict';

  if (window.__ytAdSkip) return;
  window.__ytAdSkip = true;

  // Banners YouTube inserts outside the player. They show up after this script
  // runs, so a stylesheet is the only way to keep covering them.
  const AD_SELECTORS = [
    '#player-ads',
    '#panels > ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    '#masthead-ad',
    '.yt-mealbar-promo-renderer',
    '.ytp-featured-product',
    'ytd-merch-shelf-renderer',
    'ytmusic-mealbar-promo-renderer',
    'ytmusic-statement-banner-renderer',
  ];

  const RESTORE_ATTEMPTS = 20;
  const RESTORE_EVERY_MS = 250;

  // Tokens getPlaybackQuality() actually returns. `large` is 480p: it is a
  // real choice, and also what the player falls back to when a reload omits
  // the quality. `auto` and `unknown` are not levels.
  const QUALITY_LEVELS = new Set([
    'highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080', 'hd720',
    'large', 'medium', 'small', 'tiny',
  ]);

  let savedQuality = null;
  let restoreTimer = null;

  function usableQuality(quality) {
    return typeof quality === 'string' && QUALITY_LEVELS.has(quality) ? quality : null;
  }

  function readQuality(player) {
    if (!player || typeof player.getPlaybackQuality !== 'function') return null;
    return usableQuality(player.getPlaybackQuality());
  }

  // A missing or non-level reading must not wipe a quality sampled earlier.
  function qualityToKeep(reading, saved) {
    return reading || saved || null;
  }

  function loadVars(videoId, start, quality) {
    const vars = { videoId, start };
    const q = usableQuality(quality);
    // Without `vq`, loadVideoByPlayerVars reopens the video at `large` (480p).
    if (q) vars.vq = q;
    return vars;
  }

  function applyQuality(player, quality) {
    const q = usableQuality(quality);
    if (!player || !q) return false;
    if (typeof player.setPlaybackQualityRange === 'function') {
      // `vq` is only a hint. Pinning the range is what stops adaptive playback
      // from settling back on 480p. The same call turns Auto off: the level
      // that was actually playing is now the selected one.
      player.setPlaybackQualityRange(q, q);
    } else if (typeof player.setPlaybackQuality === 'function') {
      player.setPlaybackQuality(q);
    } else {
      return false;
    }
    return typeof player.getPlaybackQuality === 'function' && player.getPlaybackQuality() === q;
  }

  function isShortsPath(pathname) {
    return pathname.startsWith('/shorts/');
  }

  function isMusicHost(hostname) {
    return hostname === 'music.youtube.com';
  }

  function isMobileHost(hostname) {
    return hostname === 'm.youtube.com';
  }

  // A pie countdown or a survey has no media to wait on.
  function waitsForAdVideo(pieCountdown, survey) {
    return pieCountdown == null && survey == null;
  }

  function adVideoReady(video) {
    return !!(video && video.src && !video.paused && !Number.isNaN(video.duration));
  }

  function hideStaticAds() {
    if (document.getElementById('yt-ad-skip-style')) return;
    const style = document.createElement('style');
    style.id = 'yt-ad-skip-style';
    style.textContent = `${AD_SELECTORS.join(',')}{display:none!important}`;
    (document.head || document.documentElement).appendChild(style);
  }

  // The first reel on the page is often not the ad, so every reel has to be
  // checked. Removing only the first match left the sponsored ones in place.
  function removeReelAds() {
    if (isMusicHost(location.hostname)) return;
    for (const reel of document.querySelectorAll('ytd-reel-video-renderer')) {
      if (reel.querySelector('.ytd-ad-slot-renderer')) reel.remove();
    }
  }

  function playerElements() {
    const movie = document.querySelector('#movie_player');
    if (isMobileHost(location.hostname) || isMusicHost(location.hostname)) {
      return { playerEl: movie, player: movie };
    }
    const playerEl = document.querySelector('#ytd-player');
    let player = null;
    if (playerEl && typeof playerEl.getPlayer === 'function') {
      try {
        player = playerEl.getPlayer();
      } catch (_) {
        player = null;
      }
    }
    return { playerEl, player };
  }

  function restoreQuality(quality) {
    if (!usableQuality(quality)) return;
    if (restoreTimer != null) clearInterval(restoreTimer);
    let tries = 0;
    restoreTimer = setInterval(() => {
      tries += 1;
      // The reload replaces the player API object. #movie_player is the node
      // that is still there afterwards, and the one that owns the quality.
      const stuck = applyQuality(document.querySelector('#movie_player'), quality);
      if (stuck || tries >= RESTORE_ATTEMPTS) {
        clearInterval(restoreTimer);
        restoreTimer = null;
      }
    }, RESTORE_EVERY_MS);
  }

  function reloadContent(playerEl, player, quality) {
    if (typeof player.getVideoData !== 'function' || typeof player.getCurrentTime !== 'function') return;
    const data = player.getVideoData();
    const videoId = data && data.video_id;
    const start = Math.floor(player.getCurrentTime());
    if (!videoId || !Number.isFinite(start)) return;

    const movie = document.querySelector('#movie_player');
    // The reload drops the caption track. Toggling a second later turns it
    // back on, and the method has to keep the player as `this`.
    if (movie && typeof movie.isSubtitlesOn === 'function' && movie.isSubtitlesOn()
        && typeof movie.toggleSubtitlesOn === 'function') {
      setTimeout(() => movie.toggleSubtitlesOn(), 1000);
    }

    const vars = loadVars(videoId, start, quality);
    if (typeof playerEl.loadVideoWithPlayerVars === 'function') playerEl.loadVideoWithPlayerVars(vars);
    else if (typeof playerEl.loadVideoByPlayerVars === 'function') playerEl.loadVideoByPlayerVars(vars);
    else return;

    restoreQuality(quality);
  }

  function skipAd() {
    if (isShortsPath(location.pathname)) return;

    const adShowing = document.querySelector('.ad-showing');
    const pie = document.querySelector('.ytp-ad-timed-pie-countdown-container');
    const survey = document.querySelector('.ytp-ad-survey-questions');
    const { playerEl, player } = playerElements();

    if (adShowing == null && pie == null && survey == null) {
      // Sampled only while the content plays. During an ad the same call
      // reports the ad stream, which is often already 480p.
      savedQuality = qualityToKeep(readQuality(player), savedQuality);
      return;
    }

    if (!playerEl || !player) return;

    if (waitsForAdVideo(pie, survey)) {
      const adVideo = document.querySelector(
        '#ytd-player video.html5-main-video, #song-video video.html5-main-video',
      );
      // Same element the ad is playing through. The reload below replaces
      // that playback, which is what clears the mute.
      if (adVideo) adVideo.muted = true;
      if (!adVideoReady(adVideo)) return;
      if (isMusicHost(location.hostname)) {
        adVideo.currentTime = adVideo.duration;
        return;
      }
    }

    reloadContent(playerEl, player, savedQuality);
  }

  hideStaticAds();
  removeReelAds();
  setInterval(removeReelAds, 1000);
  setInterval(skipAd, 500);
  skipAd();
})();
