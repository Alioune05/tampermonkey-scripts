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

// Stands in for YouTube: a batch holding a video listed in `refused` fails
// whole, the way a deleted video fails the real request.
function fakeInnertube(refused = []) {
  const added = [];
  const innertube = async (endpoint, body) => {
    if (endpoint === 'playlist/create') return { playlistId: 'PLx' };
    const vids = body.actions.map(a => a.addedVideoId);
    if (vids.some(vid => refused.includes(vid))) return { status: 'STATUS_FAILED' };
    added.push(...vids);
    return { status: 'STATUS_SUCCEEDED' };
  };
  const exporter = load(FILE, ['PLAYLIST_TITLE', 'PLAYLIST_BATCH', 'addToPlaylist', 'exportPlaylist'], { innertube });
  return { added, exportPlaylist: exporter.exportPlaylist };
}

test('the playlist gets every video, in order, across batches', async () => {
  const { added, exportPlaylist } = fakeInnertube();
  const vids = Array.from({ length: 120 }, (_, i) => `v${i}`);
  const progress = [];
  const result = await exportPlaylist(vids, done => progress.push(done));
  assert.deepEqual(result, { playlistId: 'PLx', skipped: 0 });
  assert.deepEqual(added, vids);
  assert.deepEqual(progress, [50, 100, 120]);
});

test('a refused video only costs itself, not its batch', async () => {
  const { added, exportPlaylist } = fakeInnertube(['b']);
  const result = await exportPlaylist(['a', 'b', 'c'], () => {});
  assert.equal(result.skipped, 1);
  assert.deepEqual(added, ['a', 'c']);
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
