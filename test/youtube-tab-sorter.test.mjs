import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { load, fakeStorage } from './userscript.mjs';

const FILE = 'youtube-tab-sorter.user.js';

const duration = load(FILE, [
  'parseClock',
  'formatDuration',
  'looksLikeAdDuration',
  'mergeDuration',
  'storedDuration',
  'isIncomplete',
  'sortedItems',
]);

test('parseClock reads both mm:ss and hh:mm:ss', () => {
  assert.equal(duration.parseClock('1:30'), 90);
  assert.equal(duration.parseClock('1:02:03'), 3723);
  assert.equal(duration.parseClock(' 10:00 '), 600);
  assert.equal(duration.parseClock('LIVE'), null);
  assert.equal(duration.parseClock(''), null);
  assert.equal(duration.parseClock(undefined), null);
});

test('formatDuration drops the hour part below an hour', () => {
  assert.equal(duration.formatDuration(59), '0:59');
  assert.equal(duration.formatDuration(90), '1:30');
  assert.equal(duration.formatDuration(3723), '1:02:03');
  assert.equal(duration.formatDuration(null), '?:??');
});

test('looksLikeAdDuration only fires on a short clip next to a long video', () => {
  assert.equal(duration.looksLikeAdDuration(15, 600), true);
  // Too long to be a pre-roll.
  assert.equal(duration.looksLikeAdDuration(90, 6000), false);
  // A genuinely short video is not an ad.
  assert.equal(duration.looksLikeAdDuration(20, 30), false);
  assert.equal(duration.looksLikeAdDuration(null, 600), false);
});

test('mergeDuration keeps a real duration over a leftover ad', () => {
  assert.equal(duration.mergeDuration(15, 600), 600, 'ad must not win');
  assert.equal(duration.mergeDuration(620, 600), 620, 'a corrected length wins');
  assert.equal(duration.mergeDuration(null, 600), 600, 'unknown must not erase');
  assert.equal(duration.mergeDuration(600, null), 600);
  assert.equal(duration.mergeDuration(null, null), null);
});

test('a short replaces a length saved from the previous long video', () => {
  assert.equal(duration.storedDuration(52, 213, true), 52, 'the shorts player has no pre-roll');
  assert.equal(duration.storedDuration(null, 52, true), 52, 'unknown must not erase');
  assert.equal(duration.storedDuration(15, 600, false), 600, 'a watch page still guards against ads');
});

function fakePage(pathname, players) {
  return load(FILE, ['moviePlayer', 'videoDetails', 'metaDuration', 'parseClock', 'isAdPlaying', 'playingVideoId', 'getDuration'], {
    document: { querySelector: sel => players[sel] ?? null },
    location: { pathname },
    window: {},
  });
}

function fakePlayer(seconds, { details, playingId } = {}) {
  const video = { duration: seconds };
  return {
    classList: { contains: () => false },
    querySelector: sel => (sel === 'video' ? video : null),
    getPlayerResponse: () => (details ? { videoDetails: details } : null),
    getVideoData: () => ({ video_id: playingId }),
  };
}

test('a short reads its own player, not the hidden watch player left from a long video', () => {
  const page = fakePage('/shorts/abc', { '#movie_player': fakePlayer(1200), '#shorts-player': fakePlayer(30) });
  assert.equal(page.getDuration('abc'), 30);
});

test('after an in-page navigation the metadata wins over the previous video still in the element', () => {
  const player = fakePlayer(1132, { details: { videoId: 'abc', lengthSeconds: '20' }, playingId: 'abc' });
  assert.equal(fakePage('/watch', { '#movie_player': player }).getDuration('abc'), 20);

  const stale = fakePlayer(1132, { playingId: 'previous' });
  assert.equal(fakePage('/watch', { '#movie_player': stale }).getDuration('abc'), null, 'wait for the player to switch');
});

test('a missing channel does not make an entry incomplete', () => {
  const complete = { vid: 'a', title: 'Titre', duration: 120, channel: '' };
  assert.equal(duration.isIncomplete(complete), false);
  assert.equal(duration.isIncomplete({ ...complete, duration: null }), true);
  // YouTube leaves document.title generic until the player is ready.
  assert.equal(duration.isIncomplete({ ...complete, title: 'YouTube' }), true);
  assert.equal(duration.isIncomplete({ ...complete, title: 'a' }), true, 'title fell back to the id');
  assert.equal(duration.isIncomplete(undefined), true);
});

test('ascending order groups shorts first, unknown durations last', () => {
  const store = {
    long: { vid: 'long', duration: 600 },
    short: { vid: 'short', duration: 300 },
    unknown: { vid: 'unknown', duration: null },
    reel: { vid: 'reel', duration: 45, isShort: true },
  };
  assert.deepEqual(
    duration.sortedItems(store, 'asc').map(v => v.vid),
    ['reel', 'short', 'long', 'unknown'],
  );
  assert.deepEqual(
    duration.sortedItems(store, 'desc').map(v => v.vid),
    ['long', 'short', 'reel', 'unknown'],
  );
});

// --- manual order ----------------------------------------------------------

const manual = load(FILE, ['sortedItems', 'manualItems', 'reorder']);

test('a dragged video lands before or after its target', () => {
  assert.deepEqual(manual.reorder(['a', 'b', 'c', 'd'], 'a', 'c', true), ['b', 'c', 'a', 'd']);
  assert.deepEqual(manual.reorder(['a', 'b', 'c', 'd'], 'd', 'b', false), ['a', 'd', 'b', 'c']);
  assert.deepEqual(manual.reorder(['a', 'b'], 'a', 'a', true), ['a', 'b'], 'dropped on itself');
  assert.deepEqual(manual.reorder(['a', 'b'], 'a', 'gone', true), ['a', 'b'], 'target left meanwhile');
});

test('the manual order is kept, and a video added since is slotted by its length', () => {
  const store = {
    long: { vid: 'long', duration: 600 },
    short: { vid: 'short', duration: 100 },
    mid: { vid: 'mid', duration: 300 },
    added: { vid: 'added', duration: 200 },
    unknown: { vid: 'unknown', duration: null },
  };
  // Dragged long to the top; "removed" left the list since.
  const order = manual.manualItems(store, ['long', 'removed', 'short', 'mid']).map(v => v.vid);
  assert.deepEqual(order, ['added', 'long', 'short', 'mid', 'unknown']);
  assert.deepEqual(
    manual.manualItems(store, []).map(v => v.vid),
    manual.sortedItems(store, 'asc').map(v => v.vid),
    'never dragged, it is the shortest-first order',
  );
});

test('a playlist holding a video twice keeps both entries in manual order', () => {
  const entries = [{ vid: 'a', setVideoId: 's1' }, { vid: 'b', setVideoId: 's2' }, { vid: 'a', setVideoId: 's3' }];
  assert.deepEqual(manual.manualItems(entries, ['b', 'a']).map(v => v.setVideoId), ['s2', 's1', 's3']);
});

// --- watch page scraping ---------------------------------------------------

const scrape = load(FILE, ['jsonUnescape', 'DETAILS_WINDOW', 'parseVideoData']);

function watchPage({ title, author, seconds = '3725', description = 'x'.repeat(6000) }) {
  return [
    // Decoys that a global match would hit first.
    '<script>ytcfg.set({"title":"YouTube","author":"Google LLC"});</script>',
    '<script>var ytInitialPlayerResponse = {"responseContext":{"title":"decoy"},',
    `"videoDetails":{"videoId":"abc123","title":"${title}","lengthSeconds":"${seconds}",`,
    `"shortDescription":"${description}","author":"${author}","isPrivate":false}};</script>`,
  ].join('\n');
}

test('parseVideoData reads the videoDetails block, not the first matching key', () => {
  const data = scrape.parseVideoData(watchPage({ title: 'Vrai titre', author: 'Vraie chaine' }));
  assert.deepEqual(data, { duration: 3725, title: 'Vrai titre', channel: 'Vraie chaine' });
});

test('escaped sequences survive the round trip', () => {
  const data = scrape.parseVideoData(watchPage({
    title: 'Caf\\u00e9 \\u0026 croissants \\ud83d\\ude00',
    author: 'Le Ch\\u00e2teau',
  }));
  assert.equal(data.title, 'Café & croissants 😀');
  assert.equal(data.channel, 'Le Château');
});

test('a key faked inside the description cannot win', () => {
  const data = scrape.parseVideoData(watchPage({
    title: 'Vrai titre',
    author: 'Vraie chaine',
    description: 'contient un faux \\"title\\":\\"nope\\" et \\"author\\":\\"nope\\"',
  }));
  assert.equal(data.title, 'Vrai titre');
  assert.equal(data.channel, 'Vraie chaine');
});

test('a chunk that stops before videoDetails yields nothing rather than garbage', () => {
  assert.deepEqual(
    scrape.parseVideoData('<script>ytcfg.set({"title":"YouTube"});</script>'),
    { duration: null, title: null, channel: null },
  );
});

test('jsonUnescape swallows a malformed capture', () => {
  assert.equal(scrape.jsonUnescape('\\u00'), null);
  assert.equal(scrape.jsonUnescape(null), null);
  assert.equal(scrape.jsonUnescape(''), null);
});

// --- retiring a video near its end ----------------------------------------

const nearEnd = load(FILE, [
  'looksLikeAdDuration',
  'NEAR_END_SECONDS',
  'NEAR_END_RATIO',
  'nearEndWindow',
  'clockDescribesVideo',
]);

test('the outro window is fifteen percent of the video, never under five seconds', () => {
  assert.equal(nearEnd.nearEndWindow(600), 90);
  assert.equal(nearEnd.nearEndWindow(3600), 540);
  assert.equal(nearEnd.nearEndWindow(20), 5, 'a short video keeps the floor');
  // Live streams and a still-loading <video> fall back to the floor.
  assert.equal(nearEnd.nearEndWindow(Infinity), 5);
  assert.equal(nearEnd.nearEndWindow(NaN), 5);
});

test('an ad clock cannot retire the video it interrupts', () => {
  assert.equal(nearEnd.clockDescribesVideo(600, 600), true);
  assert.equal(nearEnd.clockDescribesVideo(600, null), true, 'unknown length still counts');
  assert.equal(nearEnd.clockDescribesVideo(15, 600), false, 'pre-roll next to a long video');
  assert.equal(nearEnd.clockDescribesVideo(20, 30), true, 'a genuinely short video');
  // Still loading, or a live stream.
  assert.equal(nearEnd.clockDescribesVideo(NaN, 600), false);
  assert.equal(nearEnd.clockDescribesVideo(Infinity, 600), false);
  assert.equal(nearEnd.clockDescribesVideo(0, 600), false);
});

const FINISHED_KEY = 'finished';

function finished(stored = {}) {
  const storage = fakeStorage(stored);
  const clock = { now: 1_000_000 };
  const api = load(
    FILE,
    ['FINISHED_MAX', 'FINISHED_TTL', 'loadFinished', 'isFinished', 'markFinished', 'unmarkFinished'],
    { FINISHED_KEY, Date: { now: () => clock.now }, ...storage },
  );
  return { ...api, storage, clock };
}

test('a watched video is tracked again once its record expires', () => {
  const api = finished();
  api.markFinished('a');
  api.clock.now += api.FINISHED_TTL - 1;
  api.markFinished('b');
  assert.equal(api.isFinished('a'), true, 'still inside the window');
  api.clock.now += 1;
  assert.equal(api.isFinished('a'), false);
  assert.equal(api.isFinished('b'), true, 'each id keeps its own clock');
});

test('a watched video stays known so the list cannot take it back', () => {
  const api = finished();
  assert.equal(api.isFinished('a'), false);
  api.markFinished('a');
  assert.equal(api.isFinished('a'), true);
  assert.equal(api.isFinished('b'), false);
  assert.equal(api.isFinished(null), false);
});

test('a single watched video can be forgotten without touching the others', () => {
  const api = finished();
  api.markFinished('a');
  api.markFinished('b');
  api.unmarkFinished('a');
  assert.equal(api.isFinished('a'), false);
  assert.equal(api.isFinished('b'), true);
  api.unmarkFinished('missing');
  assert.deepEqual(Object.keys(api.loadFinished()), ['b']);
});

test('the watched record evicts the oldest ids instead of growing forever', () => {
  const api = finished();
  const overflow = api.FINISHED_MAX + 10;
  for (let i = 0; i < overflow; i++) api.markFinished(`v${i}`);
  const kept = Object.keys(api.loadFinished());
  assert.equal(kept.length, api.FINISHED_MAX);
  assert.equal(api.isFinished('v0'), false, 'the first watched is the first forgotten');
  assert.equal(api.isFinished(`v${overflow - 1}`), true);
});

test('a corrupt watched record is ignored instead of throwing', () => {
  assert.deepEqual(finished({ [FINISHED_KEY]: 'not json' }).loadFinished(), {});
  assert.deepEqual(finished({ [FINISHED_KEY]: '"nope"' }).loadFinished(), {});
});

// --- navigation cursor ----------------------------------------------------

const CURSOR_KEY = 'cursor';

function navigation(stored = {}) {
  const storage = fakeStorage(stored);
  const api = load(
    FILE,
    ['sortedItems', 'saveCursor', 'readCursor', 'locate', 'nextItem', 'prevItem'],
    { CURSOR_KEY, ...storage },
  );
  return { ...api, storage };
}

const store = {
  a: { vid: 'a', duration: 100 },
  b: { vid: 'b', duration: 200 },
  c: { vid: 'c', duration: 300 },
};

test('next and previous wrap around the list', () => {
  const nav = navigation();
  const items = nav.sortedItems(store, 'asc');
  assert.equal(nav.nextItem(items, 'a', 'asc').vid, 'b');
  assert.equal(nav.nextItem(items, 'c', 'asc').vid, 'a', 'wraps to the top');
  assert.equal(nav.prevItem(items, 'b', 'asc').vid, 'a');
  assert.equal(nav.prevItem(items, 'a', 'asc').vid, 'c', 'wraps to the bottom');
  assert.equal(nav.nextItem([], 'a', 'asc'), null);
});

test('a video removed from the list resumes from the slot it held', () => {
  const nav = navigation();
  nav.saveCursor(nav.sortedItems(store, 'asc'), 'b', 'asc');

  const remaining = nav.sortedItems({ a: store.a, c: store.c }, 'asc');
  // b's old slot now holds c, which is what should play next.
  assert.equal(nav.nextItem(remaining, 'b', 'asc').vid, 'c');
  assert.equal(nav.prevItem(remaining, 'b', 'asc').vid, 'a');
});

test('a cursor recorded in the other sort order is refused', () => {
  const nav = navigation();
  nav.saveCursor(nav.sortedItems(store, 'asc'), 'b', 'asc');
  assert.equal(nav.readCursor('b', 'asc'), 1);
  assert.equal(nav.readCursor('b', 'desc'), null, 'index means nothing after a flip');
  assert.equal(nav.readCursor('a', 'asc'), null, 'cursor belongs to one video');
});

test('an unknown video with no cursor starts at the end the caller asked for', () => {
  const nav = navigation();
  const items = nav.sortedItems(store, 'asc');
  assert.equal(nav.nextItem(items, 'zzz', 'asc').vid, 'a');
  assert.equal(nav.prevItem(items, 'zzz', 'asc').vid, 'c');
});

test('the header tells where the video stands, what comes next and how long the list lasts', () => {
  const { queueSummary, formatTotal } = load(
    FILE,
    ['readCursor', 'locate', 'nextItem', 'queueSummary', 'formatTotal'],
    { CURSOR_KEY, ...fakeStorage() },
  );
  const items = [{ vid: 'a', duration: 100 }, { vid: 'b', duration: null }, { vid: 'c', duration: 3700 }];
  assert.deepEqual(queueSummary(items, 'a', 'asc'), { position: 1, total: 3, next: items[1], seconds: 3800 });
  assert.equal(queueSummary(items, 'c', 'asc').next.vid, 'a', 'the last one is followed by the first');
  assert.deepEqual(queueSummary(items, null, 'asc'), { position: null, total: 3, next: items[0], seconds: 3800 },
    'off a video page, the list starts at the top');
  assert.equal(queueSummary([items[0]], 'a', 'asc').next, null, 'a video is never its own next one');
  assert.equal(queueSummary([items[1]], null, 'asc').seconds, null, 'no known length, no total');
  assert.equal(formatTotal(3800), '1h 03m');
  assert.equal(formatTotal(125), '2m 05s');
});

test('a corrupt cursor record is ignored instead of throwing', () => {
  const nav = navigation({ [CURSOR_KEY]: 'not json' });
  assert.equal(nav.readCursor('b', 'asc'), null);
});

test('the SAPISIDHASH is the timestamp and the SHA-1 of "ts sapisid origin"', async () => {
  const { sapisidHash } = load(FILE, ['sapisidHash']);
  const expected = createHash('sha1').update('1700000000 abc/DEF https://www.youtube.com').digest('hex');
  assert.equal(
    await sapisidHash('abc/DEF', 'https://www.youtube.com', 1700000000999),
    `1700000000_${expected}`,
  );
});

// Stands in for YouTube. Playlists live in memory and are served two entries
// per page, wrapped the way the real responses nest them. A batch holding a
// video listed in `refused` fails whole, the way a deleted video fails the real
// request.
function fakeYouTube({ refused = [], playlists = {}, stored = null, lengths = {}, addToTop = false } = {}) {
  let created = 0;
  let nextSetId = 0;
  const titles = {};
  const entry = vid => ({ vid, setVideoId: `s${nextSetId++}` });
  for (const id of Object.keys(playlists)) playlists[id] = playlists[id].map(entry);

  const items = (id, from) => {
    const page = playlists[id].slice(from, from + 2).map(e => ({
      playlistVideoRenderer: { videoId: e.vid, setVideoId: e.setVideoId, lengthSeconds: String(lengths[e.vid] ?? '') },
    }));
    if (from + 2 < playlists[id].length) {
      page.push({ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: `${id}:${from + 2}` } } } });
    }
    return page;
  };
  // A suggestion: same renderer, but not an entry of the playlist.
  const suggestion = { playlistVideoRenderer: { videoId: 'suggested' } };

  const apply = (list, action) => {
    if (action.action === 'ACTION_ADD_VIDEO') {
      return addToTop ? [entry(action.addedVideoId), ...list] : list.concat(entry(action.addedVideoId));
    }
    if (action.action === 'ACTION_REMOVE_VIDEO') return list.filter(e => e.setVideoId !== action.setVideoId);
    const moved = list.find(e => e.setVideoId === action.setVideoId);
    const rest = list.filter(e => e !== moved);
    const at = rest.findIndex(e => e.setVideoId === action.movedSetVideoIdPredecessor) + 1;
    return [...rest.slice(0, at), moved, ...rest.slice(at)];
  };

  const innertube = async (endpoint, body) => {
    if (endpoint === 'playlist/create') {
      const id = `PL${++created}`;
      playlists[id] = [];
      titles[id] = body.title;
      return { playlistId: id };
    }
    if (endpoint === 'browse' && body.browseId) {
      const id = body.browseId.slice(2);
      if (!playlists[id]) return { alerts: [{ alertRenderer: { type: 'ERROR' } }] };
      return { contents: { sectionListRenderer: { contents: [
        { playlistVideoListRenderer: { contents: items(id, 0) } },
        { shelf: { contents: [suggestion] } },
      ] } } };
    }
    if (endpoint === 'browse') {
      const [id, from] = body.continuation.split(':');
      return { onResponseReceivedActions: [{ appendContinuationItemsAction: { continuationItems: items(id, Number(from)) } }] };
    }
    const list = playlists[body.playlistId];
    if (!list) return { status: 'STATUS_FAILED' };
    if (body.actions.some(a => refused.includes(a.addedVideoId))) return { status: 'STATUS_FAILED' };
    playlists[body.playlistId] = body.actions.reduce(apply, list);
    return { status: 'STATUS_SUCCEEDED' };
  };

  const storage = fakeStorage(stored ? { yt_sorter_playlist: stored } : {});
  const exporter = load(FILE, [
    'PLAYLIST_KEY', 'EXPORTED_KEY', 'PLAYLIST_TITLE', 'PLAYLIST_BATCH', 'PLAYLIST_MAX_PAGES',
    'exportedPlaylists', 'rememberExportedPlaylist', 'sortedItems', 'editPlaylist', 'addToPlaylist', 'findKey', 'textOf', 'readPlaylistPage', 'playlistEntries',
    'createPlaylist', 'moveActions', 'sortPlaylist', 'exportPlaylist', 'removeFromPlaylist',
  ], { innertube, ...storage });
  const content = id => playlists[id].map(e => e.vid);
  // The panel's own entries, sorted by these durations.
  const store = durations => Object.fromEntries(
    Object.entries(durations).map(([vid, duration]) => [vid, { vid, title: vid, duration }]),
  );
  const run = (options) => exporter.exportPlaylist({ order: 'asc', ...options }, () => {});
  return { content, titles, storage, store, run, ...exporter };
}

test('a new playlist gets every video, sorted, across batches, under the name given', async () => {
  const yt = fakeYouTube();
  const durations = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`v${i}`, 120 - i]));
  const progress = [];
  const result = await yt.exportPlaylist(
    { mode: 'new', title: 'Ce soir', store: yt.store(durations), order: 'asc' },
    p => progress.push(p),
  );
  assert.deepEqual(result, { playlistId: 'PL1', added: 120, skipped: 0, recreated: false, sorted: true });
  assert.deepEqual(yt.content('PL1'), Object.keys(durations).reverse());
  assert.deepEqual(progress, ['Ajout 50/120', 'Ajout 100/120', 'Ajout 120/120']);
  assert.equal(yt.titles.PL1, 'Ce soir');
  assert.equal(yt.storage.values.yt_sorter_playlist, 'PL1', 'remembered for next time');
});

test('a new playlist without a name gets the default one', async () => {
  const yt = fakeYouTube();
  await yt.run({ mode: 'new', title: '', store: yt.store({ a: 1 }) });
  assert.equal(yt.titles.PL1, 'YouTube Tab Sorter');
});

test('a playlist that takes new videos at the top still ends up sorted', async () => {
  const yt = fakeYouTube({ addToTop: true });
  const result = await yt.run({ mode: 'new', store: yt.store({ a: 1, b: 2, c: 3 }) });
  assert.equal(result.sorted, true);
  assert.deepEqual(yt.content('PL1'), ['a', 'b', 'c']);
});

const STORE_NAMES = ['readEntries', 'parseEntries', 'loadStore', 'mutateStore'];
const STORE_CONSTANTS = { ENTRY_PREFIX: 'v:', REV_KEY: 'rev', LEGACY_STORE_KEY: 'legacy' };
const entries = vids => Object.fromEntries(vids.map(vid => [`v:${vid}`, JSON.stringify({ vid })]));

test('dropping exported videos keeps the ones added meanwhile, and announces the drop first', () => {
  const storage = fakeStorage(entries(['a', 'b', 'late']));
  const writes = [];
  const GM_setValue = (key, value) => { writes.push(key); storage.GM_setValue(key, value); };
  const { dropVideos, loadStore, readCleared } = load(
    FILE,
    [...STORE_NAMES, 'readCleared', 'dropVideos'],
    { ...STORE_CONSTANTS, CLEARED_KEY: 'yt_sorter_cleared', ...storage, GM_setValue },
  );
  dropVideos(['a', 'b']);
  assert.deepEqual(Object.keys(loadStore()), ['late']);
  assert.deepEqual(readCleared().vids, ['a', 'b']);
  assert.deepEqual(writes, ['yt_sorter_cleared', 'rev']);
});

test('a tab writing a stale copy of the list cannot erase or revive another tab\'s video', () => {
  const storage = fakeStorage(entries(['old', 'gone']));
  const tab = load(FILE, STORE_NAMES, { ...STORE_CONSTANTS, ...storage });
  tab.mutateStore((draft) => {
    // Another tab writes between this tab's read and its write.
    tab.mutateStore((other) => { other.mine = { vid: 'mine' }; delete other.gone; });
    draft.old.duration = 60;
    draft.yours = { vid: 'yours' };
  });
  const store = tab.loadStore();
  assert.deepEqual(Object.keys(store).sort(), ['mine', 'old', 'yours']);
  assert.equal(store.old.duration, 60);
});

test('only the entries a mutation changes are written', () => {
  const storage = fakeStorage(entries(['a', 'b']));
  const writes = [];
  const GM_setValue = (key, value) => { writes.push(key); storage.GM_setValue(key, value); };
  const tab = load(FILE, STORE_NAMES, { ...STORE_CONSTANTS, ...storage, GM_setValue });
  tab.mutateStore(() => {});
  assert.deepEqual(writes, [], 'nothing changed, nothing written, no other tab woken');
  tab.mutateStore((draft) => { draft.b.title = 'B'; });
  assert.deepEqual(writes, ['v:b', 'rev']);
});

test('a list saved in a single value is split into one value per video', () => {
  const storage = fakeStorage({
    legacy: JSON.stringify({ a: { vid: 'a', duration: 1 }, b: { vid: 'b', duration: 2 } }),
    ...entries(['b']),
  });
  const tab = load(FILE, [...STORE_NAMES, 'migrateLegacyStore'], { ...STORE_CONSTANTS, ...storage });
  tab.migrateLegacyStore();
  assert.deepEqual(tab.loadStore(), { a: { vid: 'a', duration: 1 }, b: { vid: 'b' } }, 'a newer entry wins');
  assert.equal('legacy' in storage.values, false);
  tab.migrateLegacyStore();
});

test('a video is removed from a playlist through its entry, wherever it sits', async () => {
  const yt = fakeYouTube({ playlists: { PL: ['a', 'b', 'c', 'd', 'e'] } });
  assert.equal(await yt.removeFromPlaylist('PL', 'e', await yt.playlistEntries('PL')), true);
  assert.deepEqual(yt.content('PL'), ['a', 'b', 'c', 'd']);
  assert.equal(await yt.removeFromPlaylist('PL', 'gone', await yt.playlistEntries('PL')), false);
});

test('the next video of a playlist skips the unplayable ones and ends with the playlist', () => {
  const { nextInPlaylist } = load(FILE, ['nextInPlaylist']);
  const entries = [
    { vid: 'a', playable: true },
    { vid: 'b', playable: false },
    { vid: 'c', playable: true },
  ];
  assert.equal(nextInPlaylist(entries, 'a').vid, 'c');
  assert.equal(nextInPlaylist(entries, 'c'), null);
  assert.equal(nextInPlaylist(entries, 'gone'), null);
});

test('a refused video only costs itself, not its batch', async () => {
  const yt = fakeYouTube({ refused: ['b'] });
  const result = await yt.run({ mode: 'new', store: yt.store({ a: 1, b: 2, c: 3 }) });
  assert.equal(result.skipped, 1);
  assert.deepEqual(yt.content('PL1'), ['a', 'c']);
});

test('the playlist is read across pages, without the suggestions', async () => {
  const yt = fakeYouTube({ playlists: { OLD: ['a', 'b', 'c', 'd', 'e'] }, lengths: { c: 42 } });
  const entries = await yt.playlistEntries('OLD');
  assert.deepEqual(entries.map(e => e.vid), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(entries[2].duration, 42);
  assert.equal(entries[0].duration, null);
  assert.equal(await yt.playlistEntries('GONE'), null);
});

test('merging adds the missing videos, then sorts the whole playlist by duration', async () => {
  // x and y are only in the playlist: their length comes from YouTube.
  const yt = fakeYouTube({ playlists: { OLD: ['x', 'a', 'y'] }, lengths: { x: 300, y: 50 } });
  const result = await yt.run({ mode: 'merge', playlistId: 'OLD', store: yt.store({ a: 100, b: 10, c: 400 }) });
  assert.deepEqual(result, { playlistId: 'OLD', added: 2, skipped: 0, recreated: false, sorted: true });
  assert.deepEqual(yt.content('OLD'), ['b', 'y', 'a', 'x', 'c']);
});

test('merging follows the panel order when it is longest first', async () => {
  const yt = fakeYouTube({ playlists: { OLD: ['x'] }, lengths: { x: 300 } });
  await yt.run({ mode: 'merge', playlistId: 'OLD', store: yt.store({ a: 100, c: 400 }), order: 'desc' });
  assert.deepEqual(yt.content('OLD'), ['c', 'x', 'a']);
});

test('a move chain reaches any order and skips one already in place', () => {
  const yt = fakeYouTube();
  assert.deepEqual(yt.moveActions(['a', 'b'], ['a', 'b']), []);
  assert.deepEqual(yt.moveActions(['a', 'b', 'c'], ['c', 'a', 'b']), [
    { action: 'ACTION_MOVE_VIDEO_AFTER', setVideoId: 'a', movedSetVideoIdPredecessor: 'c' },
    { action: 'ACTION_MOVE_VIDEO_AFTER', setVideoId: 'b', movedSetVideoIdPredecessor: 'a' },
  ]);
});

test('overwriting replaces the whole content of the same playlist', async () => {
  const yt = fakeYouTube({ playlists: { OLD: ['x', 'a', 'y'] } });
  const result = await yt.run({ mode: 'overwrite', playlistId: 'OLD', store: yt.store({ a: 2, b: 1 }) });
  assert.equal(result.playlistId, 'OLD');
  assert.deepEqual(yt.content('OLD'), ['b', 'a']);
});

test('a separate playlist leaves the old one alone and becomes the remembered one', async () => {
  const yt = fakeYouTube({ playlists: { OLD: ['x'] }, stored: 'OLD' });
  const result = await yt.run({ mode: 'new', store: yt.store({ a: 1 }) });
  assert.equal(result.playlistId, 'PL1');
  assert.deepEqual(yt.content('OLD'), ['x']);
  assert.equal(yt.storage.values.yt_sorter_playlist, 'PL1');
});

test('every playlist exported to stays recorded, the one used before this record included', async () => {
  const yt = fakeYouTube({ playlists: { OLD: ['x'] }, stored: 'OLD' });
  await yt.run({ mode: 'new', store: yt.store({ a: 1 }) });
  await yt.run({ mode: 'merge', playlistId: 'PL1', store: yt.store({ b: 2 }) });
  assert.deepEqual(yt.exportedPlaylists().sort(), ['OLD', 'PL1']);
});

test('a playlist id is read from a link or taken as is', () => {
  const { playlistIdFrom } = load(FILE, ['playlistIdFrom']);
  assert.equal(playlistIdFrom('https://www.youtube.com/playlist?list=PLabc_-1'), 'PLabc_-1');
  assert.equal(playlistIdFrom(' https://www.youtube.com/watch?v=x&list=WL&index=3 '), 'WL');
  assert.equal(playlistIdFrom('PLabc'), 'PLabc');
  assert.equal(playlistIdFrom('https://www.youtube.com/watch?v=x'), null);
  assert.equal(playlistIdFrom('pas un lien'), null);
  assert.equal(playlistIdFrom(''), null);
});

test('importing adds what the list lacks, without deleted videos or duplicates', () => {
  const { importEntries } = load(FILE, ['importEntries']);
  const draft = { a: { vid: 'a', title: 'Déjà là', duration: 10 } };
  const added = importEntries(draft, [
    { vid: 'a', title: 'Autre titre', duration: 99, playable: true },
    { vid: 'b', title: 'Nouvelle', channel: 'Chaîne', duration: 120, playable: true },
    { vid: 'b', title: 'Doublon', duration: 120, playable: true },
    { vid: 'c', title: '[Vidéo supprimée]', duration: null, playable: false },
    { vid: 'd', title: null, channel: null, duration: null, playable: true },
  ]);
  assert.deepEqual(added, ['b', 'd']);
  assert.equal(draft.a.title, 'Déjà là', 'an entry already listed is left alone');
  assert.deepEqual(draft.b, { vid: 'b', title: 'Nouvelle', channel: 'Chaîne', duration: 120, isShort: false });
  assert.deepEqual(draft.d, { vid: 'd', title: 'd', channel: '', duration: null, isShort: false });
  assert.equal(draft.c, undefined);
});

test('a playlist page gives each entry its title, channel and playability', async () => {
  const { readPlaylistPage } = load(FILE, ['findKey', 'textOf', 'readPlaylistPage']);
  const page = readPlaylistPage({ contents: [
    { playlistVideoRenderer: {
      videoId: 'a', setVideoId: 's1', lengthSeconds: '90',
      title: { runs: [{ text: 'Titre' }] }, shortBylineText: { runs: [{ text: 'Chaîne' }] },
    } },
    { playlistVideoRenderer: { videoId: 'b', setVideoId: 's2', isPlayable: false, title: { simpleText: '[Vidéo privée]' } } },
  ] });
  assert.deepEqual(page.entries, [
    { vid: 'a', setVideoId: 's1', duration: 90, title: 'Titre', channel: 'Chaîne', playable: true },
    { vid: 'b', setVideoId: 's2', duration: null, title: '[Vidéo privée]', channel: null, playable: false },
  ]);
});

test('only an exported playlist on a watch page counts as one', () => {
  const at = (href, values = {}) => load(
    FILE,
    ['PLAYLIST_KEY', 'EXPORTED_KEY', 'exportedPlaylists', 'inExportedPlaylist'],
    { location: new URL(href), ...fakeStorage({ yt_sorter_exported_playlists: '["PL1"]', ...values }) },
  ).inExportedPlaylist();
  assert.equal(at('https://www.youtube.com/watch?v=a&list=PL1&index=2'), true);
  assert.equal(at('https://www.youtube.com/watch?v=a&list=PL2'), false);
  assert.equal(at('https://www.youtube.com/watch?v=a'), false);
  assert.equal(at('https://www.youtube.com/playlist?list=PL1'), false);
  assert.equal(at('https://www.youtube.com/watch?v=a&list=LAST', { yt_sorter_playlist: 'LAST' }), true);
});

test('the queue counts as one from its TLPQ list, or from a playlist panel showing without a list', () => {
  const at = (href, panel = null) => load(FILE, ['watchSpot', 'inQueue'], {
    location: new URL(href),
    document: { querySelector: () => panel },
  }).inQueue();
  const shown = { hidden: false, getClientRects: () => [{}] };
  const hidden = { hidden: true, getClientRects: () => [] };
  assert.equal(at('https://www.youtube.com/watch?v=a&list=TLPQMTIxMjIwMjY&index=2'), true);
  assert.equal(at('https://www.youtube.com/watch?v=a', shown), true);
  assert.equal(at('https://www.youtube.com/watch?v=a', hidden), false);
  assert.equal(at('https://www.youtube.com/watch?v=a'), false);
  assert.equal(at('https://www.youtube.com/watch?v=a&list=PL1', shown), false);
  assert.equal(at('https://www.youtube.com/shorts/a', shown), false);
});

test('a playlist deleted on YouTube is recreated instead of failing', async () => {
  const yt = fakeYouTube();
  const result = await yt.run({ mode: 'merge', playlistId: 'GONE', store: yt.store({ a: 1, b: 2 }) });
  assert.deepEqual(result, { playlistId: 'PL1', added: 2, skipped: 0, recreated: true, sorted: true });
  assert.deepEqual(yt.content('PL1'), ['a', 'b']);
});

test('the account playlists are read from both shapes of the save dialog', () => {
  const { readPlaylistOptions } = load(FILE, ['findKey', 'textOf', 'readPlaylistOptions']);
  const res = { contents: [{ addToPlaylistRenderer: { playlists: [
    { playlistAddToOptionRenderer: { playlistId: 'WL', title: { simpleText: 'À regarder plus tard' } } },
    { playlistAddToOptionRenderer: { playlistId: 'PLa', title: { runs: [{ text: 'Mu' }, { text: 'sique' }] } } },
  ] } }, { listItemViewModel: {
    title: { content: 'Sport' },
    rendererContext: { commandContext: { onTap: { innertubeCommand: { playlistEditEndpoint: { playlistId: 'PLb' } } } } },
  } }] };
  assert.deepEqual([...readPlaylistOptions(res)], [
    ['WL', 'À regarder plus tard'],
    ['PLa', 'Musique'],
    ['PLb', 'Sport'],
  ]);
});

test('the page config is read back from the inline script that sets it', () => {
  const document = {
    scripts: [
      { textContent: 'var x = 1;' },
      { textContent: 'ytcfg.set({"INNERTUBE_CLIENT_VERSION":"2.20261030.01.00","SESSION_INDEX":0,"DELEGATED_SESSION_ID":"a\\"b"});' },
    ],
  };
  const { scrapedConfig } = load(FILE, ['scrapedConfig'], { document });
  assert.equal(scrapedConfig('INNERTUBE_CLIENT_VERSION'), '2.20261030.01.00');
  assert.equal(scrapedConfig('SESSION_INDEX'), 0);
  assert.equal(scrapedConfig('DELEGATED_SESSION_ID'), 'a"b');
  assert.equal(scrapedConfig('INNERTUBE_API_KEY'), undefined);
});

test('the page-side navigator asks the router for the watch page in the attribute', () => {
  const attrs = { 'data-yts-nav': '/watch?v=abc' };
  const listeners = {};
  const fired = [];
  const document = {
    documentElement: {
      getAttribute: name => attrs[name] ?? null,
      setAttribute: (name, value) => { attrs[name] = value; },
    },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    querySelector: () => ({ fire: (type, detail) => fired.push({ type, detail }) }),
  };
  const { pageNavigator } = load(FILE, ['pageNavigator'], { document, location: { origin: 'https://www.youtube.com' } });
  pageNavigator();
  assert.equal(attrs['data-yts-nav-ready'], '', 'tells the userscript it is there');
  listeners['yts-navigate']();
  assert.equal(fired.length, 1);
  assert.equal(fired[0].type, 'yt-navigate');
  assert.deepEqual(fired[0].detail.endpoint.watchEndpoint, { videoId: 'abc' });
  assert.equal(fired[0].detail.endpoint.commandMetadata.webCommandMetadata.url, '/watch?v=abc');

  attrs['data-yts-nav'] = '/watch?v=def&list=PL1';
  listeners['yts-navigate']();
  assert.deepEqual(fired[1].detail.endpoint.watchEndpoint, { videoId: 'def', playlistId: 'PL1' }, 'stays in the playlist');
});
