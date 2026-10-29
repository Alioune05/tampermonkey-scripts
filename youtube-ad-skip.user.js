// ==UserScript==
// @name         YouTube Ad Skip
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.0.4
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
  // Close enough to the sampled second. A keyframe rewind is several seconds.
  const POSITION_TOLERANCE_S = 0.5;
  // Playback moves on between polls, so a little ahead is still on target.
  const AHEAD_S = 2;
  // A second of playing on target before the playhead is left alone.
  const STABLE_POLLS = 4;
  // A reload after several ads in a row can take a while to start playing.
  const POSITION_ATTEMPTS = 60;
  // Per tab, so a refresh still knows where the video was.
  const POSITION_KEY = 'yt-ad-skip:position';
  const PLAYING = 1;

  // Tokens getPlaybackQuality() actually returns. `large` is 480p: it is a
  // real choice, and also what the player falls back to when a reload omits
  // the quality. `auto` and `unknown` are not levels.
  const QUALITY_LEVELS = new Set([
    'highres', 'hd2880', 'hd2160', 'hd1440', 'hd1080', 'hd720',
    'large', 'medium', 'small', 'tiny',
  ]);

  let savedQuality = null;
  // { videoId, time }: the last second seen while the content was playing.
  let savedPosition = null;
  // How many polls in a row the clock has jumped backward. One is the ad cue.
  let backwardPolls = 0;
  let restoreTimer = null;
  let positionTimer = null;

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

  function readTime(player) {
    if (!player || typeof player.getCurrentTime !== 'function') return null;
    const time = player.getCurrentTime();
    return Number.isFinite(time) ? time : null;
  }

  function readVideoId(player) {
    if (!player || typeof player.getVideoData !== 'function') return null;
    try {
      const data = player.getVideoData();
      return (data && data.video_id) || null;
    } catch (_) {
      return null;
    }
  }

  // Before a pre-roll the player reports a start it has not played yet.
  function isPlaying(player) {
    return !player || typeof player.getPlayerState !== 'function' || player.getPlayerState() === PLAYING;
  }

  function parsePosition(raw) {
    try {
      const p = JSON.parse(raw);
      return p && typeof p.videoId === 'string' && p.videoId && Number.isFinite(p.time) ? p : null;
    } catch (_) {
      return null;
    }
  }

  // YouTube pulls the clock back to the ad cue just before `.ad-showing`
  // exists. One backward reading is that cue. A real seek is still behind
  // on the next poll, and then it is kept. Another video starts afresh.
  function nextPosition(saved, videoId, time, backward) {
    const fresh = { position: { videoId, time }, backward: 0 };
    if (!saved || saved.videoId !== videoId || time >= saved.time - 1) return fresh;
    if (backward + 1 >= 2) return fresh;
    return { position: saved, backward: backward + 1 };
  }

  // Where the content resumes after an ad. A position from another video
  // (SPA navigation) is not this one's.
  function resumeTime(saved, videoId, fallback) {
    return saved && saved.videoId === videoId ? saved.time : fallback;
  }

  function loadPosition() {
    try {
      return parsePosition(sessionStorage.getItem(POSITION_KEY));
    } catch (_) {
      return null;
    }
  }

  function rememberTime(videoId, time) {
    const next = nextPosition(savedPosition, videoId, time, backwardPolls);
    backwardPolls = next.backward;
    if (next.position === savedPosition) return;
    savedPosition = next.position;
    try {
      sessionStorage.setItem(POSITION_KEY, JSON.stringify(savedPosition));
    } catch (_) {
      // Storage refused: the in-memory position still covers this page.
    }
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

  function readRate(player) {
    if (!player || typeof player.getPlaybackRate !== 'function') return 1;
    const rate = player.getPlaybackRate();
    return Number.isFinite(rate) && rate > 0 ? rate : 1;
  }

  // Played on from the target, or still short of it / somewhere else. The
  // stable polls cover a wall-clock second, so at 2x the clock moves 2s: the
  // window ahead has to grow with the rate or every check seeks back.
  function offTarget(time, now, rate = 1) {
    return now < time - POSITION_TOLERANCE_S || now > time + AHEAD_S * Math.max(1, rate);
  }

  // `start` opens on the keyframe before it, a few seconds early. While the
  // reload is loading the clock still shows `start`, and the jump back to the
  // keyframe can come more than a second later. Only a playing content stream
  // with no ad on screen has a position that will stay.
  function restorePosition(videoId, time) {
    if (!Number.isFinite(time) || time < 0.5) return;
    if (positionTimer != null) clearInterval(positionTimer);
    let tries = 0;
    let stable = 0;
    const attempt = () => {
      tries += 1;
      const movie = document.querySelector('#movie_player');
      const now = readTime(movie);
      const playing = now != null && readVideoId(movie) === videoId && isPlaying(movie)
        && document.querySelector('.ad-showing') == null;
      if (!playing) {
        stable = 0;
      } else if (offTarget(time, now, readRate(movie))) {
        stable = 0;
        if (typeof movie.seekTo === 'function') movie.seekTo(time, true);
      } else {
        stable += 1;
      }
      if (stable >= STABLE_POLLS || tries >= POSITION_ATTEMPTS) {
        clearInterval(positionTimer);
        positionTimer = null;
      }
    };
    positionTimer = setInterval(attempt, RESTORE_EVERY_MS);
    attempt();
  }

  function reloadContent(playerEl, player, quality) {
    const videoId = readVideoId(player);
    // Last second while content was playing, kept across a refresh for a
    // pre-roll. The clock during the ad is the break point, already behind
    // the frame that was on screen.
    const time = resumeTime(savedPosition, videoId, readTime(player));
    if (!videoId || time == null) return;

    const movie = document.querySelector('#movie_player');
    // The reload drops the caption track. Toggling a second later turns it
    // back on, and the method has to keep the player as `this`.
    if (movie && typeof movie.isSubtitlesOn === 'function' && movie.isSubtitlesOn()
        && typeof movie.toggleSubtitlesOn === 'function') {
      setTimeout(() => movie.toggleSubtitlesOn(), 1000);
    }

    // Integer seconds: the player parameter drops the fraction, and playback
    // still opens on the keyframe before that. restorePosition corrects it.
    const vars = loadVars(videoId, Math.floor(time), quality);
    if (typeof playerEl.loadVideoWithPlayerVars === 'function') playerEl.loadVideoWithPlayerVars(vars);
    else if (typeof playerEl.loadVideoByPlayerVars === 'function') playerEl.loadVideoByPlayerVars(vars);
    else return;

    restoreQuality(quality);
    restorePosition(videoId, time);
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
      // Skip samples while the playhead is being put back: that reading is
      // still the keyframe, and it would overwrite the real position.
      if (positionTimer == null && isPlaying(player)) {
        const videoId = readVideoId(player);
        const time = readTime(player);
        if (videoId && time != null) rememberTime(videoId, time);
      }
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

  savedPosition = loadPosition();
  hideStaticAds();
  removeReelAds();
  setInterval(removeReelAds, 1000);
  setInterval(skipAd, 500);
  skipAd();
})();
