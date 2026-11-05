// ==UserScript==
// @name         YouTube Playlist Sorter
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.2.0
// @description  Sorts one of your YouTube playlists by video duration, from its page
// @match        *://www.youtube.com/*
// @match        *://youtube.com/*
// @grant        unsafeWindow
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playlist-sorter.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-playlist-sorter.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// @icon         https://www.youtube.com/favicon.ico
// ==/UserScript==

(function () {
  'use strict';

  if (document.documentElement.hasAttribute('data-ytps')) return;
  document.documentElement.setAttribute('data-ytps', '');

  // ---------------------------------------------------------------------------
  // YouTube's private API
  // ---------------------------------------------------------------------------
  // The public Data API needs an OAuth app, so this goes through the private API
  // the site itself calls, signed in the same way: the session cookies, plus a
  // SAPISIDHASH derived from one of them. Undocumented, so it can break.
  const BATCH = 50;
  // 5000 videos, YouTube's own cap, at 100 per page.
  const MAX_PAGES = 50;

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

  function findKey(node, key) {
    if (!node || typeof node !== 'object') return undefined;
    if (node[key] !== undefined) return node[key];
    for (const value of Object.values(node)) {
      const found = findKey(value, key);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  // The layout of these responses keeps moving, so the list is found by shape:
  // an array of playlistVideoRenderer, ended by the continuation to the next
  // page. Suggestions on the same page carry no setVideoId, which is what
  // tells them apart from the playlist's own entries.
  function readPlaylistPage(node, page = { entries: [], token: null, error: false }) {
    if (!node || typeof node !== 'object') return page;
    if (node.alertRenderer?.type === 'ERROR') page.error = true;
    if (Array.isArray(node) && node.some(item => item?.playlistVideoRenderer)) {
      for (const item of node) {
        const video = item?.playlistVideoRenderer;
        if (video?.videoId && video.setVideoId) {
          page.entries.push({
            vid: video.videoId,
            setVideoId: video.setVideoId,
            duration: parseInt(video.lengthSeconds, 10) || null,
          });
        }
        if (item?.continuationItemRenderer) {
          page.token = findKey(item.continuationItemRenderer, 'continuationCommand')?.token || page.token;
        }
      }
    }
    for (const value of Object.values(node)) readPlaylistPage(value, page);
    return page;
  }

  async function playlistEntries(playlistId) {
    const entries = [];
    let res = await innertube('browse', { browseId: `VL${playlistId}` });
    for (let pages = 0; pages < MAX_PAGES; pages++) {
      const page = readPlaylistPage(res);
      if (page.error) throw new Error('YouTube ne trouve pas cette playlist.');
      entries.push(...page.entries);
      if (!page.token) break;
      res = await innertube('browse', { continuation: page.token });
    }
    return entries;
  }

  // ---------------------------------------------------------------------------
  // Sorting
  // ---------------------------------------------------------------------------
  // Deleted and private videos have no length: they go to the end either way.
  // Equal lengths keep their current order.
  function sortedEntries(entries, order) {
    return entries.slice().sort((a, b) => {
      if (a.duration == null && b.duration == null) return 0;
      if (a.duration == null) return 1;
      if (b.duration == null) return -1;
      return order === 'asc' ? a.duration - b.duration : b.duration - a.duration;
    });
  }

  // Moving each entry right after the one that should precede it leaves the
  // first one where it is and chains all the others behind it: the target
  // order, without a move to the top, which the API has no clear form for.
  // A move that would leave an entry where it already is gets dropped, so a
  // playlist that is nearly sorted costs a few requests, not one per video.
  function moveActions(current, target) {
    const list = current.slice();
    const actions = [];
    for (let i = 1; i < target.length; i++) {
      const at = list.indexOf(target[i]);
      if (list[at - 1] === target[i - 1]) continue;
      list.splice(at, 1);
      list.splice(list.indexOf(target[i - 1]) + 1, 0, target[i]);
      actions.push({ action: 'ACTION_MOVE_VIDEO_AFTER', setVideoId: target[i], movedSetVideoIdPredecessor: target[i - 1] });
    }
    return actions;
  }

  // Shortest first, unless the playlist already is: then longest first, so the
  // one button flips the order back and forth.
  function sortPlan(entries) {
    const current = entries.map(e => e.setVideoId);
    const planFor = (order) => ({ order, actions: moveActions(current, sortedEntries(entries, order).map(e => e.setVideoId)) });
    const asc = planFor('asc');
    return asc.actions.length ? asc : planFor('desc');
  }

  async function reorder(playlistId, actions, onProgress) {
    for (let i = 0; i < actions.length; i += BATCH) {
      onProgress(`Tri ${i}/${actions.length}`);
      const res = await innertube('browse/edit_playlist', { playlistId, actions: actions.slice(i, i + BATCH) });
      if (res?.status !== 'STATUS_SUCCEEDED') throw new Error('YouTube a refusé de réordonner la playlist.');
    }
  }

  // ---------------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------------
  function currentPlaylistId() {
    if (location.pathname !== '/playlist') return null;
    return new URLSearchParams(location.search).get('list');
  }

  const Z = '2147483647';
  // Shaped like the header's own round buttons. The header is drawn over the
  // playlist's blurred thumbnail, light text on a dark backdrop in both themes.
  const BTN_BG = 'rgba(255,255,255,0.1)';
  const BTN_HOVER = 'rgba(255,255,255,0.2)';
  const btnStyle = `all:unset; box-sizing:border-box; display:inline-flex; align-items:center; gap:6px; height:36px;
    padding:0 16px; border-radius:18px; cursor:pointer; white-space:nowrap; background:${BTN_BG}; color:#fff;
    font:500 14px/36px Roboto,Arial,sans-serif;`;

  const bar = document.createElement('div');
  bar.id = 'ytps-bar';
  const INLINE_BAR = 'all:unset; box-sizing:border-box; display:flex; flex-wrap:wrap; gap:8px; margin:12px 0 0;';
  // Only when the header can't be found, so the sort is never out of reach.
  const FLOATING_BAR = `all:unset; box-sizing:border-box; position:fixed; bottom:24px; right:24px; z-index:${Z};
    display:flex; gap:8px; padding:8px; border-radius:12px; background:#212121; box-shadow:0 4px 16px rgba(0,0,0,0.6);`;

  function makeButton(text, title) {
    const btn = document.createElement('button');
    btn.setAttribute('style', btnStyle);
    btn.textContent = text;
    btn.title = title;
    btn.addEventListener('mouseover', () => { btn.style.background = BTN_HOVER; });
    btn.addEventListener('mouseout', () => { btn.style.background = BTN_BG; });
    return btn;
  }

  const SORT_LABEL = 'Trier par durée';
  const btnSort = makeButton(SORT_LABEL,
    'Du plus court au plus long, ou du plus long au plus court si elle l\'est déjà. Réordonne la playlist sur ton compte.');

  let sorting = false;
  btnSort.addEventListener('click', async () => {
    const playlistId = currentPlaylistId();
    if (sorting || !playlistId) return;

    sorting = true;
    try {
      btnSort.textContent = 'Lecture…';
      const entries = await playlistEntries(playlistId);
      // Someone else's playlist reads fine but has no setVideoId to move.
      if (entries.length === 0) throw new Error('aucune vidéo modifiable, la playlist n\'est peut-être pas à toi.');
      const { order, actions } = sortPlan(entries);
      if (actions.length === 0) { alert('La playlist est déjà triée.'); return; }
      const question = order === 'asc'
        ? 'Trier cette playlist du plus court au plus long ?'
        : 'Elle est déjà triée du plus court au plus long : la trier du plus long au plus court ?';
      if (!confirm(`${question} L'ordre actuel sera perdu.`)) return;
      await reorder(playlistId, actions, (progress) => { btnSort.textContent = progress; });
      // The page keeps showing the old order until it is loaded again.
      location.reload();
    } catch (err) {
      alert(`La playlist n'a pas pu être triée : ${err.message}`);
    } finally {
      sorting = false;
      btnSort.textContent = SORT_LABEL;
    }
  });

  bar.append(btnSort);

  // Right under the header's Play all, save, edit and share buttons. The
  // header was rebuilt as a view model, and the older renderer is still
  // served at times. Pages left behind stay in the DOM, hidden, with their
  // own header, hence only the one on screen counts.
  const HEADER_SPOTS = [
    'yt-page-header-view-model yt-flexible-actions-view-model',
    'ytd-playlist-header-renderer .metadata-action-bar',
  ];
  // The header is drawn a moment after the navigation: the floating bar only
  // stands in once it has had the time to show up.
  const HEADER_GRACE_MS = 3000;

  const isShown = (el) => !!el && el.getClientRects().length > 0;

  function headerSpot() {
    for (const selector of HEADER_SPOTS) {
      const spot = [...document.querySelectorAll(selector)].find(isShown);
      if (spot) return spot;
    }
    return null;
  }

  let lastUrl = location.href;
  let urlSince = Date.now();

  // YouTube navigates without reloading, so the bar follows the URL, and is put
  // back whenever YouTube redraws the part of the DOM it lives in.
  function update() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      urlSince = Date.now();
    }
    if (!currentPlaylistId()) { bar.remove(); return; }
    const spot = headerSpot();
    if (spot) {
      if (bar.previousElementSibling !== spot) spot.after(bar);
      setBarStyle(INLINE_BAR);
    } else if (Date.now() - urlSince >= HEADER_GRACE_MS) {
      if (bar.parentElement !== document.body) document.body.appendChild(bar);
      setBarStyle(FLOATING_BAR);
    } else {
      bar.remove();
    }
  }

  function setBarStyle(style) {
    if (bar.getAttribute('style') !== style) bar.setAttribute('style', style);
  }

  update();
  document.addEventListener('yt-navigate-finish', update);
  window.addEventListener('popstate', update);
  setInterval(update, 500);
})();
