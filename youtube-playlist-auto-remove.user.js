// ==UserScript==
// @name         YouTube Playlist Auto Remove
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.0.0
// @description  Removes a video from the playlist you are watching once it is finished, when ticked for that playlist
// @match        *://www.youtube.com/*
// @match        *://youtube.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playlist-auto-remove.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playlist-auto-remove.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// @icon         https://www.youtube.com/favicon.ico
// ==/UserScript==

(function () {
  'use strict';

  if (document.getElementById('ytpar-bar')) return;

  // ---------------------------------------------------------------------------
  // YouTube's private API
  // ---------------------------------------------------------------------------
  // The public Data API needs an OAuth app, so this goes through the private API
  // the site itself calls, signed in the same way: the session cookies, plus a
  // SAPISIDHASH derived from one of them. Undocumented, so it can break.

  // The script can run in an isolated world where the page's `ytcfg` object is
  // out of reach, but the inline <script> that fills it is still in the DOM.
  function pageConfig(key) {
    try {
      const value = (unsafeWindow.ytcfg || window.ytcfg)?.get(key);
      if (value !== undefined) return value;
    } catch (_) {}
    return scrapedConfig(key);
  }

  function scrapedConfig(key) {
    const pattern = new RegExp(`"${key}":("(?:[^"\\\\]|\\\\.)*"|\\d+)`);
    for (const script of document.scripts) {
      const match = script.textContent.match(pattern);
      if (match) {
        try { return JSON.parse(match[1]); } catch (_) {}
      }
    }
    return undefined;
  }

  // The full context is a nested object a regex can't lift, but the client
  // name and version are all the endpoint insists on.
  function innertubeContext() {
    const context = pageConfig('INNERTUBE_CONTEXT');
    if (context) return context;
    const clientVersion = pageConfig('INNERTUBE_CLIENT_VERSION');
    return clientVersion ? { client: { clientName: 'WEB', clientVersion } } : null;
  }

  function readCookie(name) {
    const pair = document.cookie.split('; ').find(c => c.startsWith(`${name}=`));
    return pair ? decodeURIComponent(pair.slice(name.length + 1)) : null;
  }

  async function sapisidHash(sapisid, origin, now = Date.now()) {
    const ts = Math.floor(now / 1000);
    const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(`${ts} ${sapisid} ${origin}`));
    const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    return `${ts}_${hex}`;
  }

  async function innertube(endpoint, body) {
    const sapisid = readCookie('SAPISID') || readCookie('__Secure-3PAPISID');
    if (!sapisid) throw new Error('cookie de session introuvable, connecte-toi à YouTube.');
    const context = innertubeContext();
    if (!context) throw new Error('configuration de la page introuvable, recharge la page.');
    const origin = location.origin;
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `SAPISIDHASH ${await sapisidHash(sapisid, origin)}`,
      'X-Origin': origin,
      'X-Goog-AuthUser': String(pageConfig('SESSION_INDEX') ?? 0),
    };
    // Set when the session acts as a brand account.
    const pageId = pageConfig('DELEGATED_SESSION_ID');
    if (pageId) headers['X-Goog-PageId'] = pageId;
    const res = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ context, ...body }),
    });
    if (!res.ok) throw new Error(`YouTube a répondu ${res.status} sur ${endpoint}.`);
    return res.json();
  }

  // By video id, the way the watch page's own Save menu does it, because the
  // setVideoId of an entry lives in page data the isolated world can't read.
  function removeAction(vid) {
    return { action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', removedVideoId: vid };
  }

  async function removeFromPlaylist({ playlistId, vid }) {
    const res = await innertube('browse/edit_playlist', { playlistId, actions: [removeAction(vid)] });
    if (res?.status !== 'STATUS_SUCCEEDED') {
      throw new Error('YouTube a refusé de retirer la vidéo, la playlist n\'est peut-être pas à toi.');
    }
  }

  // ---------------------------------------------------------------------------
  // Settings and pending removals
  // ---------------------------------------------------------------------------
  // Ticked per playlist, so a playlist you only want to keep never loses a
  // video because another one was ticked.
  const ENABLED_KEY = 'enabledPlaylists';
  // A finished video is removed once you move on, so it is noted here first: a
  // tab closed during the outro leaves it for the next YouTube page to remove.
  const PENDING_KEY = 'pendingRemovals';

  // Mixes, uploads and album playlists are generated by YouTube and can't be
  // edited, and removing from Liked videos would unlike the video.
  function editablePlaylist(list) {
    return !!list && list !== 'LL' && !/^(RD|UL|OLAK5uy_)/.test(list);
  }

  function isEnabled(list) {
    return !!GM_getValue(ENABLED_KEY, {})[list];
  }

  function samePending(a, b) {
    return a.playlistId === b.playlistId && a.vid === b.vid;
  }

  function withPending(pending, entry) {
    return pending.some(p => samePending(p, entry)) ? pending : [...pending, entry];
  }

  function withoutPending(pending, entry) {
    return pending.filter(p => !samePending(p, entry));
  }

  function setEnabled(list, on) {
    const enabled = { ...GM_getValue(ENABLED_KEY, {}) };
    if (on) enabled[list] = true;
    else delete enabled[list];
    GM_setValue(ENABLED_KEY, enabled);
    if (!on) GM_setValue(PENDING_KEY, GM_getValue(PENDING_KEY, []).filter(p => p.playlistId !== list));
  }

  // ---------------------------------------------------------------------------
  // Noticing the end of a video
  // ---------------------------------------------------------------------------
  // The last stretch is the outro, so a video this close to its end counts as
  // finished: waiting for `ended` misses every video left during the credits.
  // The outro grows with the video, hence a share of its length, with a floor
  // so a short video is not removed halfway through its last sentence.
  const NEAR_END_SECONDS = 5;
  const NEAR_END_RATIO = 0.15;

  function nearEndWindow(duration) {
    return Math.max(NEAR_END_SECONDS, duration * NEAR_END_RATIO);
  }

  // A video is finished only once this same video, known by its id and its
  // length, was seen playing before its last stretch. The <video> element
  // survives an SPA navigation and ads borrow it, so a clock near its end can
  // describe the previous video or an ad while the URL already names the next
  // one, and that must never remove the next one.
  function track(armed, sample) {
    const duration = Math.round(sample.duration);
    if (sample.duration - sample.currentTime > nearEndWindow(sample.duration)) {
      return { armed: { vid: sample.vid, playlistId: sample.playlistId, duration }, finished: false };
    }
    const finished = !!armed && armed.vid === sample.vid && armed.playlistId === sample.playlistId
      && Math.abs(armed.duration - duration) <= 1;
    return { armed, finished };
  }

  function currentVid() {
    if (location.pathname !== '/watch') return null;
    return new URLSearchParams(location.search).get('v');
  }

  function watchedPlaylistId() {
    if (location.pathname !== '/watch') return null;
    const list = new URLSearchParams(location.search).get('list');
    return editablePlaylist(list) ? list : null;
  }

  function moviePlayer() {
    return document.querySelector('#movie_player');
  }

  function playerVideo() {
    return document.querySelector('#movie_player video');
  }

  function isAdPlaying() {
    const player = moviePlayer();
    return !!player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
  }

  // These player methods are out of reach from an isolated world, and every
  // check that uses them is skipped rather than failed when they are.
  function playingVideoId() {
    try { return moviePlayer()?.getVideoData?.()?.video_id || null; } catch (_) { return null; }
  }

  function playerState() {
    try {
      const player = moviePlayer();
      return typeof player?.getPlayerState === 'function' ? player.getPlayerState() : null;
    } catch (_) { return null; }
  }

  // ---------------------------------------------------------------------------
  // Removing
  // ---------------------------------------------------------------------------
  let flushChain = Promise.resolve();
  let flushQueued = false;

  // The entry leaves the pending list before the request, so two tabs never
  // remove the same video twice, and a refusal is reported once, not retried
  // forever on a playlist that isn't yours.
  async function drain(includeCurrent) {
    for (;;) {
      const vid = currentVid();
      const entry = GM_getValue(PENDING_KEY, []).find(p => includeCurrent || p.vid !== vid);
      if (!entry) return;
      GM_setValue(PENDING_KEY, withoutPending(GM_getValue(PENDING_KEY, []), entry));
      try {
        await removeFromPlaylist(entry);
        report('Vidéo retirée de la playlist', false);
      } catch (err) {
        report(err.message, true);
      }
    }
  }

  function flush(includeCurrent) {
    if (flushQueued) return;
    flushQueued = true;
    flushChain = flushChain.then(() => {
      flushQueued = false;
      return drain(includeCurrent);
    });
  }

  let armed = null;
  let lastVid = currentVid();

  function tick() {
    paint();
    const vid = currentVid();
    // Moving on is what removes the video just finished, wherever you go next.
    if (vid !== lastVid) {
      lastVid = vid;
      armed = null;
      flush(false);
    }

    const list = watchedPlaylistId();
    if (!vid || !list || !isEnabled(list)) { armed = null; return; }
    if (isAdPlaying()) return;
    const playingId = playingVideoId();
    if (playingId && playingId !== vid) return;

    const video = playerVideo();
    // Infinity on a live stream and NaN while loading: nothing to finish.
    if (!video || !isFinite(video.duration) || video.duration <= 0) return;
    const step = track(armed, { vid, playlistId: list, duration: video.duration, currentTime: video.currentTime });
    armed = step.armed;
    const entry = { playlistId: list, vid };
    if (step.finished) GM_setValue(PENDING_KEY, withPending(GM_getValue(PENDING_KEY, []), entry));

    // Past its very end there is nothing left to rewind to, so it goes right
    // away, which also covers the last video of the playlist.
    const pending = GM_getValue(PENDING_KEY, []).some(p => samePending(p, entry));
    if (pending && (video.ended || playerState() === 0)) flush(true);
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------
  const Z = '2147483647';

  const bar = document.createElement('div');
  bar.id = 'ytpar-bar';
  bar.setAttribute('style', `all:unset; box-sizing:border-box; position:fixed; bottom:24px; right:24px; z-index:${Z};
    display:none; align-items:center; gap:10px; padding:8px 12px; border-radius:10px; background:#0f0f0f;
    border:1px solid #333; box-shadow:0 4px 16px rgba(0,0,0,0.6); color:#fff;
    font:600 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;`);
  bar.title = 'Une vidéo terminée (il en reste moins de 15 %, au moins 5 s) est retirée de cette playlist '
    + 'quand tu passes à la suivante.';

  const label = document.createElement('label');
  label.setAttribute('style', 'all:unset; display:flex; align-items:center; gap:6px; cursor:pointer; white-space:nowrap;');

  const box = document.createElement('input');
  box.type = 'checkbox';
  box.setAttribute('style', 'margin:0; width:14px; height:14px; cursor:pointer; accent-color:#ff0000;');

  label.append(box, document.createTextNode('Retirer les vidéos terminées'));

  const status = document.createElement('span');
  status.setAttribute('style', 'all:unset; display:none; font-weight:400; white-space:nowrap;');

  bar.append(label, status);

  let statusTimer = null;
  function report(text, isError) {
    status.textContent = text;
    status.style.color = isError ? '#ff6b6b' : '#aaa';
    status.style.display = 'inline';
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { status.style.display = 'none'; }, isError ? 15000 : 4000);
  }

  box.addEventListener('change', () => {
    const list = watchedPlaylistId();
    if (!list) return;
    setEnabled(list, box.checked);
    armed = null;
  });

  // YouTube navigates without reloading, so the bar follows the URL, and is put
  // back whenever YouTube wipes the part of the DOM it lives in. The box is read
  // again every time since another tab can tick it.
  function paint() {
    if (!document.body.contains(bar)) document.body.appendChild(bar);
    const list = watchedPlaylistId();
    bar.style.display = list ? 'flex' : 'none';
    if (list) box.checked = isEnabled(list);
  }

  // `timeupdate` would need re-attaching to every new <video> element, and the
  // outro window is at least five seconds, so a half-second poll is plenty.
  const POLL = 500;

  paint();
  flush(false);
  setInterval(tick, POLL);
})();
