// ==UserScript==
// @name         YouTube Tab Sorter
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.14.0
// @description  Track and sort your YouTube videos by duration via a floating panel
// @match        *://www.youtube.com/*
// @match        *://youtube.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addValueChangeListener
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @grant        GM_addElement
// @grant        unsafeWindow
// @connect      www.youtube.com
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-tab-sorter.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/youtube-tab-sorter.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// @icon         https://www.youtube.com/favicon.ico
// ==/UserScript==

(function () {
  'use strict';

  // Guard against double-injection on SPA navigation
  if (document.getElementById('yts-btn')) return;

  // Most of what follows is heuristics over a DOM we don't control, and every
  // heuristic fails silently by design. Flip this to see why.
  const DEBUG = false;
  const log = (...args) => { if (DEBUG) console.debug('[yts]', ...args); };

  // ---------------------------------------------------------------------------
  // Duration extraction
  // ---------------------------------------------------------------------------
  function moviePlayer() {
    return document.querySelector('#movie_player, #shorts-player, .html5-video-player');
  }

  // Player metadata for the requested video, or null if the page still holds
  // the previous video's data (SPA navigation updates it asynchronously).
  // getPlayerResponse() tracks the current video; ytInitialPlayerResponse
  // often still describes the previous one after an in-page navigation.
  function videoDetails(vid) {
    try {
      const player = moviePlayer();
      const response = (typeof player?.getPlayerResponse === 'function' && player.getPlayerResponse())
        || window.ytInitialPlayerResponse;
      const details = response?.videoDetails;
      if (!details) return null;
      if (vid && details.videoId && details.videoId !== vid) return null;
      return details;
    } catch (_) { return null; }
  }

  function parseClock(text) {
    if (!text) return null;
    const parts = text.trim().split(':').map(Number);
    if (parts.some(n => Number.isNaN(n))) return null;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return null;
  }

  // A leftover pre-roll is typically 6–60s and much shorter than the video.
  function looksLikeAdDuration(playerSec, metaSec) {
    if (playerSec == null || metaSec == null) return false;
    return playerSec <= 60 && playerSec < metaSec * 0.5;
  }

  // While an ad plays, the <video> element and the progress bar describe the
  // ad, not the video. They can still hold that duration for a moment after
  // the ad ends, so metadata wins whenever it is available.
  function getDuration(vid) {
    const metaSec = parseInt(videoDetails(vid)?.lengthSeconds, 10);
    const trustedMeta = Number.isFinite(metaSec) && metaSec > 0 ? metaSec : null;

    if (isAdPlaying()) return trustedMeta;

    const video = document.querySelector('video');
    const playerSec = (video && video.duration && isFinite(video.duration))
      ? Math.round(video.duration) : null;
    if (playerSec && !looksLikeAdDuration(playerSec, trustedMeta)) return playerSec;

    const barSec = parseClock(document.querySelector('.ytp-time-duration')?.textContent);
    if (barSec && !looksLikeAdDuration(barSec, trustedMeta)) return barSec;

    return trustedMeta;
  }

  // Don't replace a real duration with a leftover ad duration.
  function mergeDuration(incoming, existing) {
    if (incoming == null) return existing ?? null;
    if (existing == null) return incoming;
    if (looksLikeAdDuration(incoming, existing)) return existing;
    return incoming;
  }

  function formatDuration(s) {
    if (s == null) return '?:??';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    return `${m}:${String(sec).padStart(2, '0')}`;
  }

  function isVideoPage() {
    return location.pathname === '/watch' || location.pathname.startsWith('/shorts/');
  }

  function currentVid() {
    try {
      const url = new URL(location.href);
      if (url.pathname.startsWith('/shorts/')) return url.pathname.split('/shorts/')[1].split('/')[0] || null;
      return url.searchParams.get('v');
    } catch (_) { return null; }
  }

  // ---------------------------------------------------------------------------
  // Storage
  // ---------------------------------------------------------------------------
  const STORE_KEY    = 'yt_sorter_v1';
  const ORDER_KEY    = 'yt_sorter_order';
  const AUTOPLAY_KEY = 'yt_sorter_autoplay';
  const PANEL_KEY    = 'yt_sorter_panel_open';
  const CURSOR_KEY   = 'yt_sorter_cursor';
  const SYNC_KEY     = 'yt_sorter_sync';
  const FINISHED_KEY = 'yt_sorter_finished';
  const PLAYLIST_KEY = 'yt_sorter_playlist';
  const EXPORTED_KEY = 'yt_sorter_exported_playlists';

  function loadStore() {
    try { return JSON.parse(GM_getValue(STORE_KEY, '{}')); } catch (_) { return {}; }
  }

  function saveStore(data) {
    GM_setValue(STORE_KEY, JSON.stringify(data));
  }

  // The store is one shared JSON blob, so a snapshot taken before some other
  // work (sorting, picking the next video) is already stale by the time it is
  // written back: another tab may have added or removed an entry meanwhile.
  // Mutations go through here so the read always sits right against the write.
  // Returns whatever the mutator returns, or the updated store when it returns
  // nothing, so a caller that needs to read the result back doesn't parse twice.
  function mutateStore(fn) {
    const store = loadStore();
    const result = fn(store);
    saveStore(store);
    return result === undefined ? store : result;
  }

  // The video this tab put in the list, as long as it is still the one on
  // screen. Kept so a write from another tab that dropped it can be undone
  // (reassertOwnVideo), and cleared as soon as the removal was asked for.
  let registeredVid = null;

  function forgetVideo(vid) {
    if (vid === registeredVid) registeredVid = null;
    mutateStore(draft => { delete draft[vid]; });
  }

  function currentOrder() {
    return GM_getValue(ORDER_KEY, 'asc');
  }

  // Videos watched to the end are remembered apart from the list, because
  // removing one is not enough: registerCurrentVideo keeps running while the
  // page stays open (and again on every navigation back to it), so without this
  // the entry would reappear seconds after being dropped.
  //
  // Each id expires FINISHED_TTL after it was watched, so opening the video
  // again later tracks it again. Oldest are evicted first past FINISHED_MAX.
  // Clicking the blue dot forgets one (restoreWatched), and emptying the list
  // forgets them all.
  const FINISHED_MAX = 500;
  const FINISHED_TTL = 10 * 60 * 1000;

  function loadFinished() {
    let data;
    try { data = JSON.parse(GM_getValue(FINISHED_KEY, '{}')); } catch (_) { return {}; }
    if (!data || typeof data !== 'object') return {};
    const now = Date.now();
    const live = {};
    for (const [vid, at] of Object.entries(data)) {
      if (typeof at === 'number' && now - at < FINISHED_TTL) live[vid] = at;
    }
    return live;
  }

  function isFinished(vid) {
    return !!vid && Object.prototype.hasOwnProperty.call(loadFinished(), vid);
  }

  function markFinished(vid) {
    const data = loadFinished();
    data[vid] = Date.now();
    const vids = Object.keys(data);
    if (vids.length > FINISHED_MAX) {
      vids.sort((a, b) => data[a] - data[b])
        .slice(0, vids.length - FINISHED_MAX)
        .forEach(old => { delete data[old]; });
    }
    GM_setValue(FINISHED_KEY, JSON.stringify(data));
  }

  function unmarkFinished(vid) {
    const data = loadFinished();
    if (!Object.prototype.hasOwnProperty.call(data, vid)) return;
    delete data[vid];
    GM_setValue(FINISHED_KEY, JSON.stringify(data));
  }

  // The channel is best-effort: YouTube does not always expose it (Shorts, some
  // layouts). Requiring it would re-fetch a video that is otherwise complete,
  // then flag it as failed forever once the scrape misses the author too.
  function isIncomplete(v) {
    return !v || v.duration == null || !v.title || v.title === v.vid || v.title === 'YouTube';
  }

  function sortedItems(store, order) {
    return Object.values(store).sort((a, b) => {
      if (order === 'asc') {
        // Shorts first, then regular videos, each group sorted by duration asc
        const aIsShort = !!a.isShort;
        const bIsShort = !!b.isShort;
        if (aIsShort !== bIsShort) return aIsShort ? -1 : 1;
      }
      if (a.duration == null && b.duration == null) return 0;
      if (a.duration == null) return 1;
      if (b.duration == null) return -1;
      return order === 'asc' ? a.duration - b.duration : b.duration - a.duration;
    });
  }

  // ---------------------------------------------------------------------------
  // Navigation: find where we are in the sorted list
  // ---------------------------------------------------------------------------

  // Remember the slot the current video occupies so we can resume from there
  // even after it disappears from the list. The slot only means something for
  // the sort order it was recorded in, so that order is part of the record.
  function saveCursor(items, vid, order) {
    const index = items.findIndex(v => v.vid === vid);
    if (index !== -1) GM_setValue(CURSOR_KEY, JSON.stringify({ vid, index, order }));
  }

  function readCursor(vid, order) {
    try {
      const cursor = JSON.parse(GM_getValue(CURSOR_KEY, 'null'));
      if (!cursor || cursor.vid !== vid || cursor.order !== order) return null;
      return cursor.index;
    } catch (_) { return null; }
  }

  // Returns the slot of the current video, plus whether it is still listed.
  // A video absent from the list (already removed, or not registered yet)
  // falls back to its last known slot: without it, navigation would restart
  // at the top of the list.
  function locate(items, vid, order) {
    const index = items.findIndex(v => v.vid === vid);
    if (index !== -1) return { index, present: true };
    const saved = readCursor(vid, order);
    if (saved == null) return { index: -1, present: false };
    return { index: Math.min(saved, items.length), present: false };
  }

  function nextItem(items, vid, order) {
    if (items.length === 0) return null;
    const { index, present } = locate(items, vid, order);
    if (index === -1) return items[0];
    // When the video is gone from the list, its old slot already holds the
    // one that came after it.
    return items[present ? index + 1 : index] ?? items[0];
  }

  function prevItem(items, vid, order) {
    if (items.length === 0) return null;
    const { index } = locate(items, vid, order);
    if (index === -1) return items[items.length - 1];
    return items[index - 1] ?? items[items.length - 1];
  }

  // Hand-rolling the unescaping loses every sequence not spelled out, and
  // titles are full of them (\u00e9, \u003c, emoji surrogate pairs). Let the
  // JSON parser do it: the captured run is a valid JSON string body.
  function jsonUnescape(raw) {
    if (raw == null) return null;
    try { return JSON.parse(`"${raw}"`) || null; } catch (_) { return null; }
  }

  // videoDetails.author sits after shortDescription, which can be thousands of
  // characters, so the window has to be generous.
  const DETAILS_WINDOW = 32 * 1024;

  // Parse duration + title + channel out of a (possibly partial) watch page.
  // Anchored on "videoDetails" because the HTML holds plenty of earlier "title"
  // and "author" keys (ytcfg, request context) that would win a global match.
  // Escaped content cannot produce a false positive: inside a JSON string the
  // key would read \"title\":\", which does not match the pattern.
  function parseVideoData(html) {
    const at = html.indexOf('"videoDetails":{');
    if (at === -1) return { duration: null, title: null, channel: null };
    const details = html.slice(at, at + DETAILS_WINDOW);
    const seconds = details.match(/"lengthSeconds":"(\d+)"/)?.[1];
    return {
      duration: seconds ? parseInt(seconds, 10) : null,
      title: jsonUnescape(details.match(/"title":"((?:[^"\\]|\\.)*)"/)?.[1]),
      channel: jsonUnescape(details.match(/"author":"((?:[^"\\]|\\.)*)"/)?.[1]),
    };
  }

  // Simultaneous refresh requests. These are cookie-bearing requests for full
  // watch pages, so the ceiling is not the transport (YouTube is HTTP/2) but how
  // much parallel scraping the account can do before YouTube starts answering
  // with 429s and interstitials.
  const REFRESH_CONCURRENCY = 6;

  // Re-scanning the buffer on every chunk is O(n²) over a download, so only
  // retry the match once this much new text has arrived.
  const SCAN_STEP = 128 * 1024;

  // Transient failures (network, timeout, 429, 5xx) are retried with backoff.
  // A 200 without lengthSeconds means the video is gone or private, so it is
  // not retried.
  const REFRESH_RETRIES = 5;
  const RETRY_BASE_DELAY = 600;
  const RETRY_MAX_DELAY = 5000;

  const failedData = (retryable) => ({ duration: null, title: null, channel: null, retryable });
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // Fetch duration + title for a video ID by scraping the YouTube page.
  // The player response sits near the top of the HTML, so the request is
  // aborted as soon as the three fields are found instead of downloading
  // the whole (multi-MB) page.
  function fetchVideoData(vid) {
    return new Promise((resolve) => {
      let settled = false;
      let handle = null;
      let scanned = 0;
      const finish = (data, abort) => {
        if (settled) return;
        settled = true;
        if (abort) { try { handle?.abort?.(); } catch (_) {} }
        resolve(data);
      };
      handle = GM_xmlhttpRequest({
        method: 'GET',
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(vid)}`,
        timeout: 20000,
        onreadystatechange: (res) => {
          if (settled || res.readyState !== 3) return;
          const text = res.responseText;
          if (!text || text.length - scanned < SCAN_STEP) return;
          scanned = text.length;
          const data = parseVideoData(text);
          if (data.duration != null && data.title && data.channel) {
            finish({ ...data, retryable: false }, true);
          }
        },
        onload: (res) => {
          const data = parseVideoData(res.responseText || '');
          if (data.duration == null) log('fetch gave no duration', vid, 'status', res.status);
          finish({ ...data, retryable: data.duration == null && res.status !== 200 });
        },
        onerror:   () => { log('fetch error', vid);   finish(failedData(true)); },
        ontimeout: () => { log('fetch timeout', vid); finish(failedData(true)); },
      });
    });
  }

  async function fetchVideoDataRetrying(vid) {
    for (let attempt = 0; ; attempt++) {
      const data = await fetchVideoData(vid);
      if (!data.retryable || attempt >= REFRESH_RETRIES) return data;
      const delay = Math.min(RETRY_BASE_DELAY * (2 ** attempt), RETRY_MAX_DELAY);
      await sleep(delay + Math.random() * 300);
    }
  }

  // ---------------------------------------------------------------------------
  // Sync: resumable, progressive duration refresh
  // ---------------------------------------------------------------------------
  // A page load tears the script down, so the queue lives in shared storage and
  // every result is written to the store as soon as it arrives. Whichever page
  // comes next picks the queue back up where it stopped, and other tabs see the
  // durations appear live instead of waiting for the whole run.
  //
  // Shape of the shared record:
  //   { pending: [vid], total: n, failed: n, owner: tabId|null, beat: ms }
  // `pending` empty means the run is over; `owner` + `beat` are the lock that
  // keeps two tabs from fetching the same queue.
  const SYNC_COMMIT_DELAY = 400;
  const SYNC_HEARTBEAT = 2000;
  // Jittered so two tabs don't grab the same abandoned queue on the same tick.
  const SYNC_STALE = 6000 + Math.floor(Math.random() * 2000);

  const TAB_ID = Math.random().toString(36).slice(2);

  let syncState = null;  // this tab's copy of the queue, while it owns it
  let syncRunning = false;
  let claimingSync = false;
  let syncResults = {};  // fetched data not written to the store yet
  let commitTimer = null;

  function loadSync() {
    try {
      const state = JSON.parse(GM_getValue(SYNC_KEY, 'null'));
      return state && Array.isArray(state.pending) ? state : null;
    } catch (_) { return null; }
  }

  function writeSync() {
    GM_setValue(SYNC_KEY, JSON.stringify(syncState));
  }

  // Another tab may have queued videos on top of ours; adopt them so its click
  // isn't silently dropped by our next write.
  function adoptQueuedVideos() {
    const stored = loadSync();
    if (!stored) return;
    const known = new Set(syncState.pending.concat(Object.keys(syncResults)));
    const added = stored.pending.filter(vid => !known.has(vid));
    if (added.length === 0) return;
    syncState.pending = syncState.pending.concat(added);
    syncState.total += added.length;
  }

  // Merge into a freshly read store instead of a snapshot: videos added or
  // deleted while the fetch runs (possibly from another tab) would otherwise
  // be resurrected or wiped.
  function commitSync() {
    clearTimeout(commitTimer);
    commitTimer = null;

    const results = syncResults;
    syncResults = {};
    const store = mutateStore(draft => {
      for (const [vid, data] of Object.entries(results)) {
        if (!draft[vid]) continue;
        if (data.duration) draft[vid].duration = data.duration;
        if (data.title)    draft[vid].title    = data.title;
        if (data.channel)  draft[vid].channel  = data.channel;
        if (isIncomplete(draft[vid])) draft[vid].sync = 'failed';
        else delete draft[vid].sync;
      }
    });

    adoptQueuedVideos();
    const settled = new Set(Object.keys(results));
    syncState.pending = syncState.pending.filter(vid => !settled.has(vid) && store[vid]);
    writeSync();

    requestRender();
    updateTotal();
  }

  function scheduleCommit() {
    if (!commitTimer) commitTimer = setTimeout(commitSync, SYNC_COMMIT_DELAY);
  }

  async function runSync() {
    if (syncRunning || !syncState || syncState.pending.length === 0) return;
    syncRunning = true;
    syncState.owner = TAB_ID;
    syncState.beat = Date.now();
    writeSync();

    const beat = setInterval(() => {
      syncState.beat = Date.now();
      writeSync();
    }, SYNC_HEARTBEAT);

    // The queue can grow mid-run, so lanes read it live rather than iterating
    // a fixed list, and the outer loop restarts them if anything was added.
    const inFlight = new Set();
    const take = () => syncState.pending.find(vid => !inFlight.has(vid) && !(vid in syncResults));

    do {
      await Promise.all(Array.from({ length: REFRESH_CONCURRENCY }, async () => {
        for (;;) {
          const vid = take();
          if (!vid) {
            if (inFlight.size === 0) return;
            await sleep(100);
            continue;
          }
          inFlight.add(vid);
          const data = await fetchVideoDataRetrying(vid);
          inFlight.delete(vid);
          syncResults[vid] = data;
          if (data.duration == null) syncState.failed++;
          scheduleCommit();
        }
      }));
      commitSync();
    } while (syncState.pending.length > 0);

    clearInterval(beat);
    syncState.owner = null;
    syncRunning = false;
    writeSync();
  }

  // Queue `vids`, merging with a run already in progress, and start fetching
  // unless another tab is on it.
  function startSync(vids) {
    const stored = loadSync();
    if (syncRunning) {
      adoptQueuedVideos();
    } else if (stored && stored.pending.length > 0) {
      syncState = stored;
    } else {
      syncState = { pending: [], total: 0, failed: 0, owner: null, beat: 0 };
    }

    const known = new Set(syncState.pending.concat(Object.keys(syncResults)));
    const added = vids.filter(vid => !known.has(vid));
    syncState.pending = syncState.pending.concat(added);
    syncState.total += added.length;
    writeSync();

    resumeSync();
  }

  // Videos added without duration/title/channel are tagged `pending` and
  // fetched automatically. Failed ones stay tagged `failed`, so a 404 does not
  // get retried on every page load.
  let autoSyncTimer = null;

  // Decide first, write only if there is something to tag: this runs after every
  // navigation, and an unconditional write would wake every other tab's change
  // listener for nothing.
  function queueIncompleteVideos() {
    const store = loadStore();
    const vids = Object.keys(store)
      .filter(vid => isIncomplete(store[vid]) && store[vid].sync !== 'failed');
    if (vids.length === 0) return;

    mutateStore(draft => {
      for (const vid of vids) if (draft[vid]) draft[vid].sync = 'pending';
    });
    startSync(vids);
  }

  function scheduleAutoSync() {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(queueIncompleteVideos, 1000);
  }

  // Take over a queue whose owner went away: page reloaded, or tab closed.
  //
  // GM storage has no compare-and-swap, so claiming is done in two steps: write
  // our id, wait, then check it survived. Two tabs that find the same abandoned
  // queue on the same tick both write, but only the last writer still reads its
  // own id back, so the other one backs off instead of fetching the whole queue
  // a second time.
  const CLAIM_CONFIRM_DELAY = 150;

  async function resumeSync() {
    if (syncRunning || claimingSync) return;
    const stored = loadSync();
    if (!stored || stored.pending.length === 0) return;
    if (stored.owner && stored.owner !== TAB_ID && Date.now() - (stored.beat || 0) < SYNC_STALE) return;

    claimingSync = true;
    try {
      syncState = stored;
      syncState.owner = TAB_ID;
      syncState.beat = Date.now();
      writeSync();
      await sleep(CLAIM_CONFIRM_DELAY + Math.random() * 150);
      if (loadSync()?.owner !== TAB_ID) { log('lost the sync claim'); return; }
    } finally {
      claimingSync = false;
    }
    runSync();
  }

  // Hand the queue over immediately on navigation instead of waiting for the
  // lock to go stale, and keep the results already fetched.
  window.addEventListener('pagehide', () => {
    // Last chance for this tab to put its own video back. Tabs opened in a batch
    // and closed just as fast can be overwritten seconds before they go away,
    // with nothing left afterwards to notice it.
    reassertOwnVideo();
    if (!syncRunning) return;
    syncState.owner = null;
    syncState.beat = 0;
    commitSync();
  });

  function isAdPlaying() {
    const player = moviePlayer();
    return player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
  }

  // A pre-roll ad must not delay registration, so the video is stored right
  // away from metadata and re-read once the ad is over, in case the player
  // had not exposed its metadata yet.
  //
  // The wait is always torn down, by the observer, by the timeout, or by the
  // next navigation: an ad whose end is never observed (the user leaves during
  // the pre-roll) used to leave the flag stuck and no later video on that page
  // was ever re-registered after its ad.
  const AD_WAIT_TIMEOUT = 5 * 60 * 1000;

  let waitingForAd = false;
  let adObserver = null;
  let adWaitTimer = null;

  function stopAdWait() {
    adObserver?.disconnect();
    adObserver = null;
    clearTimeout(adWaitTimer);
    adWaitTimer = null;
    waitingForAd = false;
  }

  function waitForAdToEnd(callback) {
    const player = moviePlayer();
    stopAdWait();
    if (!player || !isAdPlaying()) { callback(); return; }
    waitingForAd = true;
    const done = () => { stopAdWait(); callback(); };
    adObserver = new MutationObserver(() => { if (!isAdPlaying()) done(); });
    adObserver.observe(player, { attributes: true, attributeFilter: ['class'] });
    adWaitTimer = setTimeout(() => { log('ad wait timed out'); done(); }, AD_WAIT_TIMEOUT);
  }

  function registerAfterAd() {
    if (waitingForAd || !isAdPlaying()) return;
    // A post-roll leaves the player already finished, so the video is done as
    // soon as the ad is: check it here rather than waiting for the next tick.
    waitForAdToEnd(() => { registerCurrentVideo(0); checkPlaybackFinished(); });
  }

  // Each fresh call supersedes the retry chain of the previous one, so several
  // navigation signals for the same page don't stack up retry loops.
  let registerRun = 0;

  function registerCurrentVideo(attempt = 0, run = ++registerRun) {
    if (run !== registerRun) return;
    if (!isVideoPage()) return;
    const vid = currentVid();
    if (!vid) return;
    if (isLeftOut(vid) || inExportedPlaylist()) { updateDot(); return; }

    registerAfterAd();

    const details = videoDetails(vid);
    const duration = getDuration(vid);
    const title = details?.title
      || document.title.replace(/ - YouTube$/, '').trim()
      || vid;
    const channel = details?.author
      || document.querySelector('#channel-name a, #owner-name a, .ytd-channel-name a')?.textContent?.trim()
      || '';

    const titleIsGeneric = !title || title === vid || title === 'YouTube';

    const store = mutateStore(draft => {
      // Preserve isShort=true if already set — YouTube redirects /shorts/id to /watch?v=id
      const isShort = location.pathname.startsWith('/shorts/') || !!draft[vid]?.isShort;
      // The player may not expose the duration yet: keep the known one rather
      // than nulling it, which would send the video to the end of the list.
      // Also keep a previously stored real duration over a leftover ad.
      const knownDuration = mergeDuration(duration, draft[vid]?.duration);
      // Don't overwrite a good title with a generic one
      const prevSync = draft[vid]?.sync;
      if (!titleIsGeneric || !draft[vid]?.title || draft[vid].title === vid) {
        draft[vid] = { vid, title, channel, duration: knownDuration, isShort };
        if (prevSync) draft[vid].sync = prevSync;
      } else {
        draft[vid].duration = knownDuration;
        draft[vid].isShort = isShort;
        if (channel) draft[vid].channel = channel;
      }

      if (isIncomplete(draft[vid])) {
        if (draft[vid].sync !== 'failed') {
          const already = draft[vid].sync === 'pending';
          draft[vid].sync = 'pending';
          if (!already) scheduleAutoSync();
        }
      } else if (draft[vid].sync) {
        delete draft[vid].sync;
      }
    });

    registeredVid = vid;
    const order = currentOrder();
    saveCursor(sortedItems(store, order), vid, order);
    updateDot();
    // The panel is not rebuilt anywhere else on this path, and most
    // registrations land on a retry, seconds after the navigation render: without
    // this the video is in the list but not on screen until something else
    // happens to redraw it.
    requestRender();
    updateTotal();

    if ((duration == null || titleIsGeneric || isAdPlaying()) && attempt < 15) {
      setTimeout(() => registerCurrentVideo(attempt + 1, run), 1000);
    }
  }

  // GM storage has no compare-and-swap, and a write carries the writer's whole
  // snapshot of the list. Two tabs registering their own video at the same
  // moment (a handful of videos opened in background tabs at once) both read the
  // blob before the other writes, so the second write erases the first one's
  // entry. The tab that lost has nothing left to trigger a retry, which is why
  // that video only appeared after reloading its tab. Put it back instead.
  function reassertOwnVideo() {
    if (!registeredVid || registeredVid !== currentVid()) return;
    // Runs on every write from another tab, so the extra storage read only
    // happens once the entry is actually gone.
    if (loadStore()[registeredVid] || isLeftOut(registeredVid)) return;
    log('re-registering', registeredVid, 'after another tab overwrote it');
    registerCurrentVideo();
  }

  // A brief add/remove race (stale store write, leftover `ended`) must not
  // strobe the indicator. Green and gray apply immediately; red waits a beat.
  const DOT_RED_DELAY = 400;
  const DOT_WATCHED = '#3ea6ff';
  let dotRedTimer = null;

  function paintDot(color, title) {
    const dot = document.getElementById('yts-dot');
    if (!dot) return;
    dot.style.background = color;
    dot.style.cursor = color === DOT_WATCHED ? 'pointer' : '';
    dot.title = title;
  }

  function updateDot() {
    const vid = isVideoPage() ? currentVid() : null;
    if (!vid) {
      clearTimeout(dotRedTimer);
      dotRedTimer = null;
      paintDot('#555', 'Pas sur une vidéo');
      return;
    }
    if (loadStore()[vid]) {
      clearTimeout(dotRedTimer);
      dotRedTimer = null;
      paintDot('#4caf50', 'Vidéo suivie ✓');
      return;
    }
    // Red means "should be in the list and is not", so a video left out on
    // purpose gets its own colour rather than looking like a failure.
    if (isLeftOut(vid)) {
      clearTimeout(dotRedTimer);
      dotRedTimer = null;
      paintDot(DOT_WATCHED, 'Déjà regardée, cliquer pour la remettre dans la liste');
      return;
    }
    if (inExportedPlaylist()) {
      clearTimeout(dotRedTimer);
      dotRedTimer = null;
      paintDot('#ab47bc', 'Playlist exportée, ses vidéos ne sont pas ajoutées à la liste');
      return;
    }
    if (dotRedTimer) return;
    dotRedTimer = setTimeout(() => {
      dotRedTimer = null;
      const still = isVideoPage() ? currentVid() : null;
      if (still === vid && !loadStore()[vid]) {
        paintDot('#f44336', 'Pas dans la liste');
      }
    }, DOT_RED_DELAY);
  }

  // ---------------------------------------------------------------------------
  // Panel visibility
  // ---------------------------------------------------------------------------
  // Mirrored in memory: the Escape handler runs on every keystroke on YouTube,
  // including every character typed in the search box, and reading GM storage
  // there costs a synchronous round-trip for nothing.
  let panelOpen = false;

  function applyPanelVisibility() {
    const panel = document.getElementById('yts-panel');
    const btn = document.getElementById('yts-btn');
    if (panel) panel.style.display = panelOpen ? 'block' : 'none';
    if (btn) btn.style.display = panelOpen ? 'none' : 'flex';
  }

  function setPanelOpen(open) {
    panelOpen = open;
    GM_setValue(PANEL_KEY, open);
    applyPanelVisibility();
  }

  // Re-rendering rebuilds the whole list, and the triggers come in bursts: a
  // sync commits every 400ms, and every tab gets the change event. Coalesce to
  // one rebuild per frame, and skip it entirely while the panel is hidden.
  let renderQueued = false;

  function requestRender() {
    if (!panelOpen || renderQueued || !renderListFn) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderListFn();
    });
  }

  function updateTotal() {
    if (!panelOpen) return;
    const el = document.getElementById('yts-total');
    if (!el) return;
    const items = Object.values(loadStore());
    const known = items.filter(v => v.duration != null);
    if (known.length === 0) { el.textContent = ''; return; }
    const total = known.reduce((sum, v) => sum + v.duration, 0);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const fmt = h > 0
      ? `${h}h ${String(m).padStart(2, '0')}m`
      : `${m}m ${String(s).padStart(2, '0')}s`;
    el.textContent = `· ${fmt} (${items.length} vidéos)`;
  }

  // ---------------------------------------------------------------------------
  // Export to a YouTube playlist
  // ---------------------------------------------------------------------------
  // The public Data API needs an OAuth app, so this goes through the private API
  // the site itself calls, signed in the same way: the session cookies, plus a
  // SAPISIDHASH derived from one of them. Undocumented, so it can break.
  const PLAYLIST_TITLE = 'YouTube Tab Sorter';
  const PLAYLIST_BATCH = 50;

  // Watching a playlist the list was sent to must not feed its videos back into
  // the list, nor let autoplay pull the tab out of the playlist. The last
  // playlist used predates this record, hence the fallback on PLAYLIST_KEY.
  function exportedPlaylists() {
    let ids;
    try { ids = JSON.parse(GM_getValue(EXPORTED_KEY, '[]')); } catch (_) { ids = []; }
    if (!Array.isArray(ids)) ids = [];
    const last = GM_getValue(PLAYLIST_KEY, null);
    return last && !ids.includes(last) ? ids.concat(last) : ids;
  }

  function rememberExportedPlaylist(playlistId) {
    const ids = exportedPlaylists();
    if (!ids.includes(playlistId)) ids.push(playlistId);
    GM_setValue(EXPORTED_KEY, JSON.stringify(ids));
  }

  function inExportedPlaylist() {
    if (location.pathname !== '/watch') return false;
    const list = new URLSearchParams(location.search).get('list');
    return !!list && exportedPlaylists().includes(list);
  }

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

  // 5000 videos, YouTube's own cap, at 100 per page.
  const PLAYLIST_MAX_PAGES = 50;

  async function editPlaylist(playlistId, actions) {
    try {
      const res = await innertube('browse/edit_playlist', { playlistId, actions });
      return res?.status === 'STATUS_SUCCEEDED';
    } catch (_) { return false; }
  }

  function addToPlaylist(playlistId, vids) {
    return editPlaylist(playlistId, vids.map(addedVideoId => ({ action: 'ACTION_ADD_VIDEO', addedVideoId })));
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

  function textOf(text) {
    if (typeof text === 'string') return text;
    return text?.simpleText ?? text?.content ?? text?.runs?.map(r => r.text).join('') ?? '';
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
            title: textOf(video.title) || null,
            channel: textOf(video.shortBylineText) || null,
            playable: video.isPlayable !== false,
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

  // Null when the playlist can't be read, deleted on YouTube most of the time.
  async function playlistEntries(playlistId) {
    const entries = [];
    try {
      let res = await innertube('browse', { browseId: `VL${playlistId}` });
      for (let pages = 0; pages < PLAYLIST_MAX_PAGES; pages++) {
        const page = readPlaylistPage(res);
        if (page.error) return null;
        entries.push(...page.entries);
        if (!page.token) break;
        res = await innertube('browse', { continuation: page.token });
      }
    } catch (_) { return null; }
    return entries;
  }

  // A pasted link (watch or playlist page) or a bare id.
  function playlistIdFrom(text) {
    const value = (text || '').trim();
    try {
      const list = new URL(value).searchParams.get('list');
      if (list) return list;
    } catch (_) {}
    return /^[\w-]{2,}$/.test(value) ? value : null;
  }

  // Adds the entries the list lacks and returns their ids. Deleted and private
  // videos are left out. A missing title or length is filled in by the sync
  // afterwards; Shorts can't be told apart, so they sort as videos.
  function importEntries(draft, entries) {
    const added = [];
    for (const e of entries) {
      if (!e.playable || draft[e.vid]) continue;
      draft[e.vid] = { vid: e.vid, title: e.title || e.vid, channel: e.channel || '', duration: e.duration, isShort: false };
      added.push(e.vid);
    }
    return added;
  }

  // The "Save to playlist" dialog, which lists the playlists of the account that
  // can be added to. Read in both the old renderer and the view model that is
  // replacing it.
  function readPlaylistOptions(node, found = new Map()) {
    if (!node || typeof node !== 'object') return found;
    const option = node.playlistAddToOptionRenderer;
    if (option?.playlistId) found.set(option.playlistId, textOf(option.title));
    const item = node.listItemViewModel;
    const editId = item && findKey(item, 'playlistEditEndpoint')?.playlistId;
    if (editId) found.set(editId, textOf(item.title));
    for (const value of Object.values(node)) readPlaylistOptions(value, found);
    return found;
  }

  // The dialog is asked about one video, any of them: only the list matters.
  async function userPlaylists(sampleVid) {
    const res = await innertube('playlist/get_add_to_playlist', { videoIds: [sampleVid] });
    return Array.from(readPlaylistOptions(res), ([id, title]) => ({ id, title: title || id }));
  }

  async function createPlaylist(title) {
    const created = await innertube('playlist/create', { title: title || PLAYLIST_TITLE, privacyStatus: 'PRIVATE' });
    if (!created?.playlistId) throw new Error('YouTube n\'a pas renvoyé de playlist.');
    return created.playlistId;
  }

  // Moving every entry right after the one that should precede it leaves the
  // first one where it is and chains all the others behind it, which is the
  // target order without ever needing a move to the top.
  function moveActions(current, target) {
    if (current.length === target.length && current.every((setVideoId, i) => setVideoId === target[i])) return [];
    return target.slice(1).map((setVideoId, i) => ({
      action: 'ACTION_MOVE_VIDEO_AFTER',
      setVideoId,
      movedSetVideoIdPredecessor: target[i],
    }));
  }

  // Entries that are not in the list are sorted on the length YouTube reports
  // for them. They can't be told apart from Shorts, so they sort as videos.
  async function sortPlaylist(playlistId, store, order, onProgress) {
    const entries = await playlistEntries(playlistId);
    if (!entries) return false;
    const items = entries.map(e => ({
      ...store[e.vid],
      duration: store[e.vid]?.duration ?? e.duration,
      setVideoId: e.setVideoId,
    }));
    const actions = moveActions(entries.map(e => e.setVideoId), sortedItems(items, order).map(v => v.setVideoId));
    for (let i = 0; i < actions.length; i += PLAYLIST_BATCH) {
      onProgress(`Tri ${i}/${actions.length}`);
      if (!(await editPlaylist(playlistId, actions.slice(i, i + PLAYLIST_BATCH)))) return false;
    }
    return true;
  }

  // `mode` is 'new' (create a playlist named `title`), 'merge' (add what
  // `playlistId` lacks, then sort the whole of it) or 'overwrite' (replace its
  // content). The last two create a new playlist when that one is gone. The
  // playlist written to is remembered, to be offered first next time.
  //
  // One deleted or private video fails its whole batch, so a failed batch is
  // replayed one video at a time to keep the others.
  async function exportPlaylist({ mode, playlistId, title, store, order }, onProgress) {
    const vids = sortedItems(store, order).map(v => v.vid);
    let existing = [];
    let recreated = false;
    if (mode !== 'new') {
      existing = await playlistEntries(playlistId);
      if (!existing) { existing = []; recreated = true; }
    }
    if (mode === 'new' || recreated) playlistId = await createPlaylist(title);
    rememberExportedPlaylist(playlistId);
    GM_setValue(PLAYLIST_KEY, playlistId);

    let toAdd = vids;
    if (mode === 'overwrite') {
      const setIds = existing.map(e => e.setVideoId);
      for (let i = 0; i < setIds.length; i += PLAYLIST_BATCH) {
        const actions = setIds.slice(i, i + PLAYLIST_BATCH).map(setVideoId => ({ action: 'ACTION_REMOVE_VIDEO', setVideoId }));
        if (!(await editPlaylist(playlistId, actions))) throw new Error('impossible de vider la playlist.');
      }
    } else {
      const present = new Set(existing.map(e => e.vid));
      toAdd = vids.filter(vid => !present.has(vid));
    }

    let skipped = 0;
    for (let i = 0; i < toAdd.length; i += PLAYLIST_BATCH) {
      const batch = toAdd.slice(i, i + PLAYLIST_BATCH);
      if (!(await addToPlaylist(playlistId, batch))) {
        for (const vid of batch) {
          if (!(await addToPlaylist(playlistId, [vid]))) skipped++;
        }
      }
      onProgress(`Ajout ${Math.min(i + PLAYLIST_BATCH, toAdd.length)}/${toAdd.length}`);
    }

    const sorted = mode === 'merge' && existing.length > 0
      ? await sortPlaylist(playlistId, store, order, onProgress)
      : true;
    return { playlistId, added: toAdd.length - skipped, skipped, recreated, sorted };
  }

  // ---------------------------------------------------------------------------
  // Inline styles — immune to YouTube's CSS overrides
  // ---------------------------------------------------------------------------
  const Z = '2147483647';

  const S = {
    btn: `all:unset; box-sizing:border-box; position:fixed; top:70px; right:16px; z-index:${Z};
          display:flex; align-items:center; gap:5px; padding:6px 12px; border-radius:6px;
          background:#ff0000; color:#fff; font:600 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
          cursor:pointer; box-shadow:0 2px 8px rgba(0,0,0,0.4); white-space:nowrap;`,

    panel: `all:unset; box-sizing:border-box; position:fixed; top:120px; right:20px; z-index:${Z};
            width:380px; background:#0f0f0f; color:#f1f1f1; border:1px solid #333; border-radius:10px;
            font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
            box-shadow:0 8px 28px rgba(0,0,0,0.7); overflow:hidden; display:none;`,

    header: `display:flex; align-items:center; justify-content:space-between;
             padding:12px 14px; border-bottom:1px solid #272727;`,

    title: `font-size:14px; font-weight:600; color:#f1f1f1; margin:0;`,

    closeBtn: `all:unset; cursor:pointer; color:#888; font-size:18px; line-height:1; padding:2px;`,

    list: `max-height:340px; overflow-y:auto; border-top:1px solid #272727;`,

    item: `display:flex; align-items:center; gap:10px; padding:8px 14px;
           border-bottom:1px solid #1a1a1a; text-decoration:none; color:#f1f1f1;`,

    itemCurrent: `display:flex; align-items:center; gap:10px; padding:8px 14px;
                  border-bottom:1px solid #1a1a1a; text-decoration:none; color:#f1f1f1; background:#1e1e1e;`,

    thumb: `width:48px; height:27px; border-radius:3px; object-fit:cover; flex-shrink:0; background:#272727;`,

    info: `flex:1; min-width:0; overflow:hidden;`,

    itemTitle: `font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:#f1f1f1;`,

    duration: `font-size:11px; color:#aaa; margin-top:2px;`,

    durationUnknown: `font-size:11px; color:#555; margin-top:2px; font-style:italic;`,

    empty: `padding:16px; text-align:center; color:#555; font-size:12px; line-height:1.5;`,
  };

  // ---------------------------------------------------------------------------
  // Inject keyframe animation (textContent = safe, no Trusted Types issue)
  // ---------------------------------------------------------------------------
  const styleTag = document.createElement('style');
  styleTag.textContent = '@keyframes yts-spin { to { transform: rotate(360deg); } }';
  document.head.appendChild(styleTag);

  // ---------------------------------------------------------------------------
  // Build UI
  // ---------------------------------------------------------------------------
  function buildUI() {
    // ── Toggle button ─────────────────────────────────────────────────────────
    const btn = document.createElement('button');
    btn.id = 'yts-btn';
    btn.setAttribute('style', S.btn);

    const btnIcon = document.createElement('img');
    btnIcon.src = 'https://www.youtube.com/favicon.ico';
    btnIcon.setAttribute('style', 'width:14px; height:14px; flex-shrink:0; vertical-align:middle;');
    btnIcon.alt = '';

    const btnLabel = document.createElement('span');
    btnLabel.textContent = 'Trier';

    const btnDot = document.createElement('span');
    btnDot.id = 'yts-dot';
    btnDot.setAttribute('style', `display:inline-block; width:7px; height:7px; border-radius:50%;
      background:#555; margin-left:4px; vertical-align:middle; flex-shrink:0;`);
    btnDot.title = 'Vérification...';

    btn.appendChild(btnIcon);
    btn.appendChild(btnLabel);
    btn.appendChild(btnDot);

    // ── Panel ─────────────────────────────────────────────────────────────────
    const panel = document.createElement('div');
    panel.id = 'yts-panel';
    panel.setAttribute('style', S.panel);

    // Header
    const header = document.createElement('div');
    header.setAttribute('style', S.header);

    const headerLeft = document.createElement('div');
    headerLeft.setAttribute('style', 'display:flex;align-items:center;gap:8px;');

    const headerTitle = document.createElement('span');
    headerTitle.setAttribute('style', S.title);
    headerTitle.textContent = 'YouTube Tab Sorter';

    const headerTotal = document.createElement('span');
    headerTotal.id = 'yts-total';
    headerTotal.setAttribute('style', 'font-size:11px; color:#888; white-space:nowrap;');

    headerLeft.appendChild(headerTitle);
    headerLeft.appendChild(headerTotal);
    header.appendChild(headerLeft);

    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('style', S.closeBtn);
    closeBtn.textContent = '✕';
    header.appendChild(closeBtn);

    // Controls — icon bar
    const controls = document.createElement('div');
    controls.setAttribute('style', 'display:flex; align-items:center; gap:4px; padding:8px 14px;');

    const iconBtnStyle = (active) => `all:unset; box-sizing:border-box; width:34px; height:34px;
      display:flex; align-items:center; justify-content:center; border-radius:6px; cursor:pointer;
      font-size:16px; transition:background 0.15s;
      background:${active ? '#ff0000' : '#1e1e1e'}; color:${active ? '#fff' : '#aaa'};`;

    function makeSvgIcon(pathD) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', '16');
      svg.setAttribute('height', '16');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'currentColor');
      svg.style.pointerEvents = 'none';
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', pathD);
      svg.appendChild(path);
      return svg;
    }

    // ASC  = rising bars + arrow down (short to long)
    const ICON_ASC  = 'M4 6h8v2H4zm0 4h12v2H4zm0 4h16v2H4zm11 4l4-4h-3v-3h-2v3h-3z';
    // DESC = falling bars + arrow up (long to short)
    const ICON_DESC = 'M4 6h16v2H4zm0 4h12v2H4zm0 4h8v2H4zm11-6l-4 4h3v3h2v-3h3z';

    const btnSort = document.createElement('button');
    btnSort.setAttribute('style', iconBtnStyle(true));
    btnSort.title = 'Plus courtes en premier';
    btnSort.appendChild(makeSvgIcon(ICON_ASC));

    // Prev (Shift+P): go to the previous video without removing the current one
    const btnPrev = document.createElement('button');
    btnPrev.setAttribute('style', iconBtnStyle(false));
    btnPrev.title = 'Précédente (Shift+P)';
    btnPrev.appendChild(makeSvgIcon('M15.41 7.41L14 6l-6 6 6 6 1.41-1.41L10.83 12z'));

    // Skip+Remove (Shift+N): go to next and remove current from list
    const btnSkipRemove = document.createElement('button');
    btnSkipRemove.setAttribute('style', iconBtnStyle(false));
    btnSkipRemove.title = 'Suivante et retirer (Shift+N)';
    btnSkipRemove.appendChild(makeSvgIcon('M4 18l8.5-6L4 6v12zm9 0l8.5-6L13 6v12z'));

    // Skip Keep (Ctrl+N): go to next without removing current from list
    const btnSkipKeep = document.createElement('button');
    btnSkipKeep.setAttribute('style', iconBtnStyle(false));
    btnSkipKeep.title = 'Suivante, garder dans la liste (Ctrl+N)';
    btnSkipKeep.appendChild(makeSvgIcon('M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z'));

    const PLAYLIST_BTN_TITLE = 'Envoyer la liste dans une playlist YouTube';
    const btnPlaylist = document.createElement('button');
    btnPlaylist.setAttribute('style', iconBtnStyle(false));
    btnPlaylist.title = PLAYLIST_BTN_TITLE;
    btnPlaylist.appendChild(makeSvgIcon('M4 6H2v14c0 1.1.9 2 2 2h14v-2H4V6zm16-4H8c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-1 9h-4v4h-2v-4H9V9h4V5h2v4h4v2z'));

    const IMPORT_BTN_TITLE = 'Importer les vidéos d\'une playlist YouTube';
    const btnImport = document.createElement('button');
    btnImport.setAttribute('style', iconBtnStyle(false));
    btnImport.title = IMPORT_BTN_TITLE;
    btnImport.appendChild(makeSvgIcon('M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z'));

    const btnClear = document.createElement('button');
    btnClear.setAttribute('style', iconBtnStyle(false));
    btnClear.title = 'Vider la liste';
    btnClear.appendChild(makeSvgIcon('M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z'));

    const btnAutoplay = document.createElement('button');
    // Skip-next icon
    btnAutoplay.appendChild(makeSvgIcon('M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z'));

    // Read live rather than cached in a local: the setting is shared, and a
    // stale copy made the icon claim the opposite of what autoplay would do.
    function paintAutoplay() {
      const on = GM_getValue(AUTOPLAY_KEY, true);
      btnAutoplay.setAttribute('style', iconBtnStyle(on));
      btnAutoplay.title = on ? 'Autoplay activé' : 'Autoplay désactivé';
    }
    paintAutoplay();

    // The list on the left, playback on the right.
    controls.appendChild(btnSort);
    controls.appendChild(btnImport);
    controls.appendChild(btnPlaylist);
    controls.appendChild(btnClear);

    const spacer = document.createElement('div');
    spacer.setAttribute('style', 'flex:1;');
    controls.appendChild(spacer);

    controls.appendChild(btnAutoplay);
    controls.appendChild(btnPrev);
    controls.appendChild(btnSkipRemove);
    controls.appendChild(btnSkipKeep);

    // Opened by the playlist button: pick one of the account's playlists to
    // merge into or overwrite, or name a new one.
    const playlistDialog = document.createElement('div');
    playlistDialog.setAttribute('style', 'display:none; flex-direction:column; gap:6px; padding:0 14px 10px; font-size:12px; color:#aaa;');

    const fieldStyle = `box-sizing:border-box; flex:1; min-width:0; padding:6px 8px; border-radius:6px;
      background:#1a1a1a; color:#f1f1f1; border:1px solid #333; font-size:12px; outline:none;`;
    const choiceBtnStyle = `all:unset; box-sizing:border-box; padding:6px 10px; border-radius:6px; cursor:pointer;
      background:#1e1e1e; color:#f1f1f1; font-size:12px; white-space:nowrap;`;

    function makeRow(...children) {
      const row = document.createElement('div');
      row.setAttribute('style', 'display:flex; align-items:center; gap:6px;');
      row.append(...children);
      return row;
    }

    function makeChoice(label, title, onClick) {
      const choice = document.createElement('button');
      choice.setAttribute('style', choiceBtnStyle);
      choice.textContent = label;
      choice.title = title;
      choice.addEventListener('mouseover', () => { choice.style.background = '#333'; });
      choice.addEventListener('mouseout',  () => { choice.style.background = '#1e1e1e'; });
      choice.addEventListener('click', onClick);
      return choice;
    }

    const playlistSelect = document.createElement('select');
    playlistSelect.setAttribute('style', fieldStyle);
    const closeDialog = () => { playlistDialog.style.display = 'none'; };

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.placeholder = PLAYLIST_TITLE;
    nameInput.setAttribute('style', fieldStyle);
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') runExport('new'); });

    const newRow = makeRow(nameInput, makeChoice('Créer', 'Créer la playlist avec la liste', () => runExport('new')));
    const existingRow = makeRow(
      makeChoice('Fusionner', 'Ajouter les vidéos qui n\'y sont pas encore, puis trier toute la playlist par durée', () => runExport('merge')),
      makeChoice('Écraser', 'Remplacer tout son contenu par la liste', () => runExport('overwrite')),
    );
    const dialogStatus = document.createElement('div');
    dialogStatus.setAttribute('style', 'font-size:11px; color:#888;');

    playlistDialog.append(
      makeRow(playlistSelect, makeChoice('✕', 'Annuler', closeDialog)),
      newRow,
      existingRow,
      dialogStatus,
    );

    function refreshDialogMode() {
      const isNew = playlistSelect.value === '';
      newRow.style.display = isNew ? 'flex' : 'none';
      existingRow.style.display = isNew ? 'none' : 'flex';
    }
    playlistSelect.addEventListener('change', refreshDialogMode);

    function addOption(value, label, select = playlistSelect) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      select.appendChild(option);
    }

    // Reopening while the previous load is still in flight must not list the
    // playlists twice.
    let dialogRun = 0;

    async function openPlaylistDialog() {
      const run = ++dialogRun;
      closeImportDialog();
      playlistDialog.style.display = 'flex';
      playlistSelect.replaceChildren();
      addOption('', '+ Nouvelle playlist');
      nameInput.value = PLAYLIST_TITLE;
      dialogStatus.textContent = 'Chargement de tes playlists…';
      refreshDialogMode();
      try {
        const playlists = await userPlaylists(Object.keys(loadStore())[0]);
        if (run !== dialogRun) return;
        for (const p of playlists) addOption(p.id, p.title);
        const last = GM_getValue(PLAYLIST_KEY, null);
        if (playlists.some(p => p.id === last)) playlistSelect.value = last;
        dialogStatus.textContent = playlists.length === 0 ? 'Aucune playlist trouvée sur le compte.' : '';
      } catch (err) {
        if (run !== dialogRun) return;
        dialogStatus.textContent = `Playlists indisponibles : ${err.message}`;
      }
      refreshDialogMode();
    }

    // Opened by the import button: the playlist of the current page if there is
    // one, the account's playlists, or a pasted link.
    const importDialog = document.createElement('div');
    importDialog.setAttribute('style', playlistDialog.getAttribute('style'));

    const importSelect = document.createElement('select');
    importSelect.setAttribute('style', fieldStyle);
    const closeImportDialog = () => { importDialog.style.display = 'none'; };

    const linkInput = document.createElement('input');
    linkInput.type = 'text';
    linkInput.placeholder = 'Lien ou ID de la playlist';
    linkInput.setAttribute('style', fieldStyle);
    linkInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') runImport(); });

    const importStatus = document.createElement('div');
    importStatus.setAttribute('style', 'font-size:11px; color:#888;');

    importDialog.append(
      makeRow(importSelect, makeChoice('✕', 'Annuler', closeImportDialog)),
      makeRow(linkInput, makeChoice('Importer', 'Ajouter à la liste les vidéos qui n\'y sont pas encore', () => runImport())),
      importStatus,
    );

    const refreshImportMode = () => { linkInput.style.display = importSelect.value === '' ? '' : 'none'; };
    importSelect.addEventListener('change', refreshImportMode);

    let importRun = 0;

    async function openImportDialog() {
      const run = ++importRun;
      closeDialog();
      importDialog.style.display = 'flex';
      importSelect.replaceChildren();
      const pageList = new URLSearchParams(location.search).get('list');
      if (pageList) addOption(pageList, 'Playlist de cette page', importSelect);
      addOption('', 'Coller un lien…', importSelect);
      importSelect.value = pageList || '';
      linkInput.value = '';
      importStatus.textContent = '';
      refreshImportMode();
      // The account's playlists are only listed for a given video.
      const sampleVid = Object.keys(loadStore())[0] || currentVid();
      if (!sampleVid) return;
      importStatus.textContent = 'Chargement de tes playlists…';
      try {
        const playlists = await userPlaylists(sampleVid);
        if (run !== importRun) return;
        for (const p of playlists) if (p.id !== pageList) addOption(p.id, p.title, importSelect);
        importStatus.textContent = '';
      } catch (err) {
        if (run !== importRun) return;
        importStatus.textContent = `Playlists indisponibles : ${err.message}`;
      }
    }

    let importing = false;

    async function runImport() {
      if (importing) return;
      const playlistId = importSelect.value || playlistIdFrom(linkInput.value);
      if (!playlistId) { importStatus.textContent = 'Lien de playlist invalide.'; return; }
      importing = true;
      importStatus.textContent = 'Import en cours…';
      try {
        const entries = await playlistEntries(playlistId);
        if (!entries) { importStatus.textContent = 'Playlist introuvable ou privée.'; return; }
        const added = mutateStore(draft => importEntries(draft, entries));
        queueIncompleteVideos();
        renderList();
        const skipped = entries.length - added.length;
        importStatus.textContent = `${added.length} vidéo(s) ajoutée(s)`
          + (skipped > 0 ? `, ${skipped} déjà dans la liste ou indisponible(s).` : '.');
      } finally {
        importing = false;
      }
    }

    // Search bar
    const searchRow = document.createElement('div');
    searchRow.setAttribute('style', 'padding:0 14px 10px;');
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.placeholder = '🔍 Rechercher une vidéo...';
    searchInput.setAttribute('style', `all:unset; box-sizing:border-box; width:100%; padding:7px 10px;
      border-radius:6px; background:#1a1a1a; color:#f1f1f1; font-size:12px;
      border:1px solid #333; outline:none;`);
    searchRow.appendChild(searchInput);

    // List
    const listEl = document.createElement('div');
    listEl.setAttribute('style', S.list);

    // Assemble
    panel.appendChild(header);
    panel.appendChild(controls);
    panel.appendChild(playlistDialog);
    panel.appendChild(importDialog);
    panel.appendChild(searchRow);
    panel.appendChild(listEl);

    document.body.appendChild(btn);
    document.body.appendChild(panel);

    // ── State & events ────────────────────────────────────────────────────────
    let order = currentOrder();
    let searchQuery = '';

    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value.toLowerCase().trim();
      renderList();
    });

    function updateSortButtons() {
      btnSort.replaceChildren(makeSvgIcon(order === 'asc' ? ICON_ASC : ICON_DESC));
      btnSort.title = order === 'asc' ? 'Plus courtes en premier' : 'Plus longues en premier';
    }

    function renderList(scrollToCurrent = false) {
      if (!panelOpen) return;
      const store = loadStore();
      const vid = currentVid();
      const syncing = new Set(loadSync()?.pending || []);
      const items = sortedItems(store, order).filter(v =>
        !searchQuery ||
        v.title.toLowerCase().includes(searchQuery) ||
        (v.channel || '').toLowerCase().includes(searchQuery)
      );

      // Rebuilding the list resets the scroll, which throws the reader back to
      // the top every time a sync commits. Only an explicit jump moves it.
      const keptScroll = listEl.scrollTop;
      listEl.textContent = '';
      updateTotal();
      let currentItemEl = null;

      if (items.length === 0) {
        const empty = document.createElement('div');
        empty.setAttribute('style', S.empty);
        empty.textContent = 'Aucune vidéo suivie. Lance une vidéo YouTube pour l\'ajouter.';
        listEl.appendChild(empty);
        return;
      }

      for (const v of items) {
        const isCurrent = v.vid === vid;
        const a = document.createElement('a');
        a.href = `https://www.youtube.com/watch?v=${encodeURIComponent(v.vid)}`;
        a.setAttribute('style', isCurrent ? S.itemCurrent : S.item);
        a.addEventListener('mouseover', () => { a.style.background = '#1e1e1e'; });
        a.addEventListener('mouseout',  () => { a.style.background = isCurrent ? '#1e1e1e' : ''; });

        const img = document.createElement('img');
        img.src = `https://i.ytimg.com/vi/${encodeURIComponent(v.vid)}/default.jpg`;
        img.setAttribute('style', S.thumb);
        img.alt = '';
        // A long list would otherwise fire one request per row on open.
        img.loading = 'lazy';

        const info = document.createElement('div');
        info.setAttribute('style', S.info);

        const titleEl = document.createElement('div');
        titleEl.setAttribute('style', S.itemTitle);
        titleEl.textContent = v.title;

        const durEl = document.createElement('div');
        durEl.setAttribute('style', v.duration == null ? S.durationUnknown : S.duration);
        if (syncing.has(v.vid) || v.sync === 'pending') {
          durEl.textContent = `${formatDuration(v.duration)} · sync`;
        } else if (v.sync === 'failed') {
          durEl.textContent = `${formatDuration(v.duration)} · échec`;
        } else {
          durEl.textContent = formatDuration(v.duration);
        }

        const delBtn = document.createElement('button');
        delBtn.setAttribute('style', `all:unset; box-sizing:border-box; flex-shrink:0; padding:4px 7px;
          border-radius:4px; color:#555; font-size:14px; cursor:pointer; line-height:1;`);
        delBtn.textContent = '✕';
        delBtn.title = 'Retirer de la liste';
        delBtn.addEventListener('mouseover', () => { delBtn.style.color = '#f1f1f1'; delBtn.style.background = '#333'; });
        delBtn.addEventListener('mouseout',  () => { delBtn.style.color = '#555';   delBtn.style.background = ''; });
        delBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          forgetVideo(v.vid);
          renderList();
        });

        info.appendChild(titleEl);
        if (v.channel) {
          const channelEl = document.createElement('div');
          channelEl.setAttribute('style', 'font-size:10px; color:#666; margin-top:1px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;');
          channelEl.textContent = v.channel;
          info.appendChild(channelEl);
        }
        info.appendChild(durEl);
        a.appendChild(img);
        a.appendChild(info);
        a.appendChild(delBtn);
        listEl.appendChild(a);
        if (isCurrent) currentItemEl = a;
      }

      if (scrollToCurrent && currentItemEl) {
        requestAnimationFrame(() => {
          listEl.scrollTop = currentItemEl.offsetTop - listEl.offsetTop;
        });
      } else {
        listEl.scrollTop = keptScroll;
      }
    }

    btnDot.addEventListener('click', (e) => {
      const vid = isVideoPage() ? currentVid() : null;
      if (!isLeftOut(vid)) return;
      e.stopPropagation();
      restoreWatched(vid);
    });

    btn.addEventListener('click', () => {
      setPanelOpen(true);
      renderList(true);
    });

    closeBtn.addEventListener('click', () => {
      setPanelOpen(false);
    });

    btnSort.addEventListener('click', () => {
      order = order === 'asc' ? 'desc' : 'asc';
      GM_setValue(ORDER_KEY, order);
      updateSortButtons();
      renderList();
    });

    // A hand-curated list is not something to drop on a stray click.
    btnClear.addEventListener('click', () => {
      const count = Object.keys(loadStore()).length;
      const finished = Object.keys(loadFinished()).length;
      if (count === 0 && finished === 0) return;
      const message = count > 0
        ? `Retirer les ${count} vidéos de la liste ?`
        : `Oublier les ${finished} vidéos déjà regardées ?`;
      if (!confirm(message)) return;
      registeredVid = null;
      retiredVid = null;
      saveStore({});
      // Emptying the list is also the reset for the watched videos: without it
      // they could never be tracked again.
      GM_setValue(FINISHED_KEY, '{}');
      renderList();
    });

    btnPrev.addEventListener('click', () => {
      const vid = currentVid();
      if (!vid) return;
      const order = currentOrder();
      const prev = prevItem(sortedItems(loadStore(), order), vid, order);
      if (prev && prev.vid !== vid) goToVideo(prev.vid);
    });

    btnSkipRemove.addEventListener('click', () => {
      const vid = currentVid();
      if (!vid) return;
      const order = currentOrder();
      const next = nextItem(sortedItems(loadStore(), order), vid, order);
      forgetVideo(vid);
      if (next && next.vid !== vid) goToVideo(next.vid);
    });

    btnSkipKeep.addEventListener('click', () => {
      const vid = currentVid();
      if (!vid) return;
      const order = currentOrder();
      const next = nextItem(sortedItems(loadStore(), order), vid, order);
      if (next && next.vid !== vid) goToVideo(next.vid);
    });

    // Takes the whole list in panel order, whatever the search box hides.
    let exporting = false;

    btnPlaylist.addEventListener('click', () => {
      if (exporting || Object.keys(loadStore()).length === 0) return;
      if (playlistDialog.style.display === 'none') openPlaylistDialog();
      else closeDialog();
    });

    btnImport.addEventListener('click', () => {
      if (importDialog.style.display === 'none') openImportDialog();
      else closeImportDialog();
    });

    async function runExport(mode) {
      if (exporting) return;
      const store = loadStore();
      const count = Object.keys(store).length;
      if (count === 0) return;
      const target = playlistSelect.selectedOptions[0]?.textContent || '';
      if (mode === 'overwrite' && !confirm(`Remplacer tout le contenu de « ${target} » par les ${count} vidéos de la liste ?`)) return;
      closeDialog();

      exporting = true;
      const svg = btnPlaylist.querySelector('svg');
      if (svg) svg.style.animation = 'yts-spin 0.8s linear infinite';
      try {
        const { playlistId, added, skipped, recreated, sorted } = await exportPlaylist({
          mode,
          playlistId: playlistSelect.value,
          title: nameInput.value.trim(),
          store,
          order,
        }, (progress) => { btnPlaylist.title = progress; });
        // window.open would be popup-blocked this long after the click.
        GM_openInTab(`https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`, { active: true });
        const notes = [];
        if (recreated) notes.push(`« ${target} » est introuvable, une nouvelle playlist a été créée.`);
        if (mode === 'merge' && !recreated && added === 0 && skipped === 0) notes.push('Aucune vidéo à ajouter.');
        if (skipped > 0) notes.push(`${skipped} vidéo(s) n'ont pas pu être ajoutées (supprimées ou privées ?).`);
        if (!sorted) notes.push('Les vidéos ont été ajoutées, mais la playlist n\'a pas pu être triée.');
        if (notes.length > 0) alert(notes.join('\n'));
      } catch (err) {
        alert(`La playlist n'a pas pu être mise à jour : ${err.message}`);
      } finally {
        exporting = false;
        if (svg) svg.style.animation = '';
        btnPlaylist.title = PLAYLIST_BTN_TITLE;
      }
    }

    btnAutoplay.addEventListener('click', () => {
      GM_setValue(AUTOPLAY_KEY, !GM_getValue(AUTOPLAY_KEY, true));
      paintAutoplay();
    });

    GM_addValueChangeListener(AUTOPLAY_KEY, paintAutoplay);

    // Escape key closes the panel.
    // In fullscreen the browser exits fullscreen first — re-enter it so only the panel closes.
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && panelOpen) {
        setPanelOpen(false);
        if (document.fullscreenElement) {
          document.addEventListener('fullscreenchange', function reenter() {
            document.removeEventListener('fullscreenchange', reenter);
            if (!document.fullscreenElement) {
              document.querySelector('.ytp-fullscreen-button')?.click();
            }
          });
        }
      }
    }, true);

    renderListFn = renderList;

    // Restore panel state from the previous navigation
    panelOpen = GM_getValue(PANEL_KEY, false);
    applyPanelVisibility();
    renderList(true);
  }

  // ---------------------------------------------------------------------------
  // Mirror what the tab running the sync writes, entry by entry
  // ---------------------------------------------------------------------------
  GM_addValueChangeListener(STORE_KEY, (key, oldValue, newValue, remote) => {
    if (!remote) return;
    reassertOwnVideo();
    requestRender();
    updateTotal();
    updateDot();
  });

  // ---------------------------------------------------------------------------
  // Navigation
  // ---------------------------------------------------------------------------
  // Assigning location.href reloads the whole page, which kills an in-flight
  // sync and drops fullscreen, and no page may go back to fullscreen without a
  // click. So YouTube's own router is asked first, the way its autoplay moves
  // on, which keeps the player (and fullscreen) in place.
  //
  // The router listens for a `yt-navigate` event whose detail it reads, and a
  // detail built in the userscript's isolated world reaches the page as null:
  // that is why the event once sent from here was ignored. So the event is
  // fired by a small script running in the page itself, handed the URL through
  // a DOM attribute, the one thing both worlds see.
  //
  // When that doesn't move the page, a real link is clicked inside ytd-app, and
  // when the router doesn't pick that up either, the browser navigates for
  // real, so a navigation can't end up doing nothing.
  const SPA_NAV_TIMEOUT = 900;
  const NAV_ATTR = 'data-yts-nav';
  const NAV_READY_ATTR = 'data-yts-nav-ready';

  function pageNavigator() {
    document.addEventListener('yts-navigate', () => {
      const url = document.documentElement.getAttribute('data-yts-nav');
      const app = document.querySelector('ytd-app');
      const videoId = url && new URL(url, location.origin).searchParams.get('v');
      if (!app || !videoId) return;
      const detail = {
        endpoint: {
          commandMetadata: { webCommandMetadata: { url, webPageType: 'WEB_PAGE_TYPE_WATCH', rootVe: 3832 } },
          watchEndpoint: { videoId },
        },
      };
      if (typeof app.fire === 'function') app.fire('yt-navigate', detail);
      else app.dispatchEvent(new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail }));
    });
    document.documentElement.setAttribute('data-yts-nav-ready', '');
  }

  // A page CSP that blocks the tag only leaves the fallbacks.
  try { GM_addElement('script', { textContent: `(${pageNavigator})();` }); } catch (_) {}

  function clickThrough(app, url, from) {
    const link = document.createElement('a');
    link.href = url;
    link.style.display = 'none';
    app.appendChild(link);
    link.click();
    link.remove();
    // A URL that moved elsewhere means the user navigated meanwhile: leave it.
    setTimeout(() => { if (location.href === from) location.href = url; }, SPA_NAV_TIMEOUT);
  }

  function goToVideo(vid) {
    const url = `/watch?v=${encodeURIComponent(vid)}`;
    const app = document.querySelector('ytd-app');
    if (!app) { location.href = url; return; }
    const from = location.href;
    const root = document.documentElement;
    if (!root.hasAttribute(NAV_READY_ATTR)) { clickThrough(app, url, from); return; }
    root.setAttribute(NAV_ATTR, url);
    document.dispatchEvent(new Event('yts-navigate'));
    setTimeout(() => {
      if (location.href === from) { log('router ignored yt-navigate, clicking through'); clickThrough(app, url, from); }
    }, SPA_NAV_TIMEOUT);
  }

  // ---------------------------------------------------------------------------
  // Autoplay next: when video ends, remove it and navigate to the next one
  // ---------------------------------------------------------------------------
  // The element is tracked instead of a boolean: YouTube can swap the <video>
  // on navigation, and hover previews on the home page use their own element
  // whose 'ended' must not trigger navigation.
  let listenedVideo = null;
  let endHandledVid = null;
  let retiredVid = null;
  let lastPageVid = null;

  function playerVideo() {
    return document.querySelector('#movie_player video, #shorts-player video');
  }

  // Drop the video from the list and remember it as watched, keeping its slot so
  // next/prev still resume from there once the entry is gone.
  function retireVideo(vid) {
    retiredVid = vid;
    markFinished(vid);
    const store = loadStore();
    if (!store[vid]) return;
    const order = currentOrder();
    saveCursor(sortedItems(store, order), vid, order);
    forgetVideo(vid);
    updateDot();
    requestRender();
    updateTotal();
  }

  // The watched record expires, but the page that retired a video must not take
  // it back while it is still open on it.
  function isLeftOut(vid) {
    return isFinished(vid) || (!!vid && vid === retiredVid);
  }

  // Watching it to the end again has to retire it again, but a player still
  // sitting on the end would retire it, and move on, the moment it is back.
  function restoreWatched(vid) {
    unmarkFinished(vid);
    const video = playerVideo();
    const atEnd = !!video && video.duration - video.currentTime <= nearEndWindow(video.duration);
    endHandledVid = atEnd ? vid : null;
    retiredVid = null;
    registerCurrentVideo();
  }

  function playingVideoId() {
    try { return moviePlayer()?.getVideoData?.()?.video_id || null; } catch (_) { return null; }
  }

  // The last stretch is the outro, so a video this close to its end counts as
  // watched. Waiting for `ended` misses the ones left during the credits, and
  // misses them for good once autoplay hands the tab to YouTube's end screen.
  // The outro grows with the video, hence a share of its length, with a floor
  // so a short video is not retired halfway through its last sentence.
  const NEAR_END_SECONDS = 5;
  const NEAR_END_RATIO = 0.15;

  // Infinity on a live stream must not make the whole stream "near the end".
  function nearEndWindow(mediaDuration) {
    if (!isFinite(mediaDuration)) return NEAR_END_SECONDS;
    return Math.max(NEAR_END_SECONDS, mediaDuration * NEAR_END_RATIO);
  }

  // The <video> clock only describes the video outside of an ad: during one, and
  // for a moment after it, it describes the ad, whose own last seconds would
  // otherwise retire a video that has not even started.
  function clockDescribesVideo(mediaDuration, known) {
    if (!isFinite(mediaDuration) || mediaDuration <= 0) return false;
    return !(known && looksLikeAdDuration(Math.round(mediaDuration), known));
  }

  // Moving on this much before `ended` is what skips the post-roll ad, which
  // YouTube starts once the video is over.
  const SKIP_LEAD_SECONDS = 0.5;

  // The id of the video `video` is playing to its end, or null when the clock
  // may describe something else (an ad, the previous video, a hover preview).
  function endingVideoId(video) {
    if (!isVideoPage() || isAdPlaying() || inExportedPlaylist()) return null;
    const vid = currentVid();
    if (!vid || video !== playerVideo()) return null;
    // The element survives an SPA navigation, so it can still be finishing the
    // previous video while the URL already names the next one.
    const playingId = playingVideoId();
    if (playingId && playingId !== vid) return null;
    const known = loadStore()[vid]?.duration ?? null;
    return clockDescribesVideo(video.duration, known) ? vid : null;
  }

  // `timeupdate` only comes every quarter second or so (half a second of video
  // at 2x), too coarse to land under a second from the end, so the jump is timed
  // from the clock instead. Re-armed on every tick, which follows seeks and
  // speed changes.
  let skipTimer = null;

  function cancelSkip() {
    clearTimeout(skipTimer);
    skipTimer = null;
  }

  function scheduleSkip(video, vid) {
    cancelSkip();
    const remaining = video.duration - video.currentTime - SKIP_LEAD_SECONDS;
    const skip = () => {
      skipTimer = null;
      if (!video.paused && endingVideoId(video) === vid) finishVideo(vid);
    };
    // A background tab clamps timers to a second or more, so a tick already
    // inside the lead cannot wait for one.
    if (remaining <= 0) { skip(); return; }
    skipTimer = setTimeout(skip, remaining / (video.playbackRate || 1) * 1000);
  }

  function onVideoTimeUpdate(e) {
    const video = listenedVideo;
    if (!video || (e?.target && e.target !== video)) return;
    // This fires about four times a second, so nothing above is read before the
    // clock says we are near the end (NaN while loading fails the test).
    if (!(video.duration - video.currentTime <= nearEndWindow(video.duration))) { cancelSkip(); return; }

    const vid = endingVideoId(video);
    if (!vid) return;
    if (retiredVid !== vid) {
      retiredVid = vid;
      retireVideo(vid);
    }
    // Shorts have no post-roll, and loop instead of ending.
    if (location.pathname === '/watch' && GM_getValue(AUTOPLAY_KEY, true)) scheduleSkip(video, vid);
  }

  // Ads, source swaps, and a still-loading <video> all fire `ended`. None of
  // those mean the tracked video finished, and handling them removes it from
  // the list (red) until registerCurrentVideo puts it back (green).
  // Every rejection is named: when autoplay refuses to advance, this is the only
  // way to find out which of these guards said no.
  function isRealVideoEnd(video) {
    const reject = (why) => { log('ended ignored:', why); return false; };

    if (!video || video !== playerVideo()) return reject('not the player element');
    if (isAdPlaying()) return reject('ad playing');

    const vid = currentVid();
    const player = moviePlayer();
    try {
      const playingId = playingVideoId();
      if (playingId && vid && playingId !== vid) return reject(`player holds ${playingId}, page is ${vid}`);
      // 0 = ENDED. Any other state means this HTML5 event is leftover.
      const state = typeof player?.getPlayerState === 'function' ? player.getPlayerState() : 0;
      if (state !== 0) return reject(`player state ${state}`);
    } catch (_) {}

    const known = vid ? loadStore()[vid]?.duration : null;
    const mediaSec = (isFinite(video.duration) && video.duration > 0)
      ? Math.round(video.duration) : null;
    if (known && mediaSec && looksLikeAdDuration(mediaSec, known)) {
      return reject(`media length ${mediaSec}s looks like an ad next to ${known}s`);
    }
    if (known && video.currentTime < known * 0.9) {
      return reject(`stopped at ${Math.round(video.currentTime)}s of ${known}s`);
    }
    if (!known) {
      if (!mediaSec) return reject('no duration anywhere');
      if (!video.currentTime || video.currentTime < 1) return reject('barely started');
      if (video.currentTime < video.duration - 1.5) return reject('not near the end');
    }
    return true;
  }

  // Retire the video, then move on unless autoplay is off. Shared by every way
  // of noticing the end, so whichever one fires first wins and the others are
  // no-ops for that video.
  function finishVideo(vid) {
    if (!vid || endHandledVid === vid || inExportedPlaylist()) return;
    endHandledVid = vid;

    const order = currentOrder();
    const next = nextItem(sortedItems(loadStore(), order), vid, order);

    retireVideo(vid);

    if (!GM_getValue(AUTOPLAY_KEY, true)) return;
    if (next && next.vid !== vid) goToVideo(next.vid);
  }

  function onVideoEnded(e) {
    if (e?.target && e.target !== listenedVideo) return;
    if (!isVideoPage()) return;
    if (!isRealVideoEnd(listenedVideo)) return;
    finishVideo(currentVid());
  }

  // `ended` cannot be the only signal. Seeking to the last frame, with the arrow
  // keys or by dragging the bar, leaves the player finished without firing it,
  // and a post-roll ad swallows it: the event that does fire belongs to the ad,
  // and nothing fires again once the ad is over. The player's own state survives
  // both, so it is polled as well.
  function playerState() {
    try {
      const player = moviePlayer();
      return typeof player?.getPlayerState === 'function' ? player.getPlayerState() : null;
    } catch (_) { return null; }
  }

  // A seek to the end sometimes leaves the player paused on the last frame
  // rather than ended, and then nothing would ever move the list on.
  const PAUSED_AT_END = 0.5;

  function checkPlaybackFinished() {
    if (isAdPlaying() || !isVideoPage()) return;

    const vid = currentVid();
    if (!vid || endHandledVid === vid) return;
    // The player is reused across navigations, so it can still be reporting the
    // end of the video we just left.
    const playingId = playingVideoId();
    if (playingId && playingId !== vid) return;

    const video = playerVideo();
    // Infinity on a live stream and NaN while loading both fail every
    // comparison below, which is what should happen.
    const remaining = video ? video.duration - video.currentTime : NaN;
    const nearEnd = remaining <= nearEndWindow(video?.duration);

    // 0 = ENDED. Left over from the previous video it would skip this one before
    // it starts, so something has to vouch for the end: the clock, or the
    // retirement that happened in the last seconds. The latter is what stands in
    // for a clock that describes the ad rather than the video, after a post-roll.
    if (playerState() === 0) {
      if (!nearEnd && !isFinished(vid)) return;
      log('player reports ENDED without an `ended` event, moving on from', vid);
    } else if (video?.paused && remaining <= PAUSED_AT_END
               && clockDescribesVideo(video.duration, loadStore()[vid]?.duration ?? null)) {
      log('player paused on the last frame, moving on from', vid);
    } else {
      return;
    }

    finishVideo(vid);
  }

  // The moment the media element knows its length is the moment the entry can
  // hold a real duration instead of '?:??'.
  function onPlayerReady(e) {
    if (e?.target && e.target !== listenedVideo) return;
    registerCurrentVideo();
  }

  const PLAYER_EVENTS = {
    ended: onVideoEnded,
    timeupdate: onVideoTimeUpdate,
    loadedmetadata: onPlayerReady,
    durationchange: onPlayerReady,
  };

  function attachPlayerListeners() {
    if (!isVideoPage()) return;
    const video = playerVideo();
    if (!video || video === listenedVideo) return;
    for (const [type, handler] of Object.entries(PLAYER_EVENTS)) {
      listenedVideo?.removeEventListener(type, handler);
      video.addEventListener(type, handler);
    }
    listenedVideo = video;
  }

  // ---------------------------------------------------------------------------
  // Init + SPA navigation
  // ---------------------------------------------------------------------------
  let uiBtn = null, uiPanel = null, renderListFn = null;

  function attachUI() {
    if (uiBtn && !document.body.contains(uiBtn)) document.body.appendChild(uiBtn);
    if (uiPanel && !document.body.contains(uiPanel)) document.body.appendChild(uiPanel);
    applyPanelVisibility();
  }

  buildUI();
  uiBtn   = document.getElementById('yts-btn');
  uiPanel = document.getElementById('yts-panel');

  function onPage() {
    const vid = currentVid();
    if (vid !== lastPageVid) {
      endHandledVid = null;
      retiredVid = null;
      lastPageVid = vid;
      cancelSkip();
      // The previous page's ad may never be seen ending now that we left it.
      stopAdWait();
    }
    attachUI();
    registerCurrentVideo();
    attachPlayerListeners();
    resumeSync();
    scheduleAutoSync();
    // Slight delay to let registerCurrentVideo save first
    setTimeout(() => {
      updateDot();
      // Re-render and scroll to current video if panel is open
      if (panelOpen) renderListFn && renderListFn(true);
    }, 500);
  }

  onPage();

  // yt-navigate-finish covers YouTube's own SPA navigation, but it is missed
  // when the script loads while a navigation is already in flight, and it does
  // not always fire on back/forward. Polling the URL catches the rest.
  document.addEventListener('yt-navigate-finish', onPage);
  window.addEventListener('popstate', onPage);

  // yt-navigate-finish also fires while location.href still names the previous
  // video, so that call registers the wrong one and the new video waits for the
  // poll below. Hence the short tick: it is the floor on how long a video can
  // stay out of the list, and comparing two strings costs nothing.
  const URL_POLL = 250;
  const HOUSEKEEPING_EVERY = 4;
  let ticks = 0;

  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      onPage();
      return;
    }
    checkPlaybackFinished();
    if (++ticks % HOUSEKEEPING_EVERY) return;
    // The button stays on every YouTube page, so put it back whenever YouTube
    // wipes the part of the DOM it lives in.
    if (uiBtn && !document.body.contains(uiBtn)) attachUI();
    attachPlayerListeners();
    // Not only on the change event: a background tab has its timers throttled
    // and can miss one, and with a dozen tabs opened at once the tab that was
    // overwritten is exactly the one nothing else is going to wake up.
    reassertOwnVideo();
    // Also covers the tab that owned the queue being closed mid-sync.
    resumeSync();
  }, URL_POLL);

  // The watch page's data can land well after the navigation event, and the
  // player exposes the title and the duration later still. Registering again on
  // each of those replaces a guessed entry ('YouTube', '?:??') with the real one
  // as soon as it exists, instead of on the next one-second retry.
  document.addEventListener('yt-page-data-updated', () => registerCurrentVideo());
  document.addEventListener('yt-player-updated', () => registerCurrentVideo());

  // ---------------------------------------------------------------------------
  // Shortcuts: Shift+N (next+remove), Ctrl+N (next keep), Shift+P (previous)
  // ---------------------------------------------------------------------------
  // YouTube's own Shift+N/P jumps to the recommended/playlist next video, which
  // can land far from the next item in this list. Capture the keys first.
  // Key-repeat would also skip many items while the key is held.
  function isTypingTarget(el) {
    if (!el || el === document || el === document.body) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  function skipFromShortcut(removeCurrent, direction) {
    const vid = currentVid();
    if (!vid) return;
    const order = currentOrder();
    const items = sortedItems(loadStore(), order);
    const target = direction === 'prev' ? prevItem(items, vid, order) : nextItem(items, vid, order);
    if (removeCurrent) forgetVideo(vid);
    if (target && target.vid !== vid) goToVideo(target.vid);
  }

  window.addEventListener('keydown', (e) => {
    if (e.repeat || isTypingTarget(e.target)) return;

    const shiftN = e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.code === 'KeyN';
    const ctrlN  = e.ctrlKey && !e.shiftKey && !e.metaKey && !e.altKey && e.code === 'KeyN';
    const shiftP = e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.code === 'KeyP';
    if (!shiftN && !ctrlN && !shiftP) return;
    // Inside an exported playlist, YouTube's own Shift+N/P follow the playlist.
    if (inExportedPlaylist()) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (shiftP) skipFromShortcut(false, 'prev');
    else skipFromShortcut(shiftN, 'next');
  }, true);

})();
