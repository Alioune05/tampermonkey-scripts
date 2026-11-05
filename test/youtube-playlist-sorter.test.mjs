import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './userscript.mjs';

const FILE = 'youtube-playlist-sorter.user.js';

const sorter = load(FILE, ['findKey', 'readPlaylistPage', 'sortedEntries', 'moveActions', 'sortPlan']);

// What YouTube does with a move: take the entry out, put it right after its
// predecessor.
function applyMoves(list, actions) {
  for (const { setVideoId, movedSetVideoIdPredecessor } of actions) {
    list = list.filter(id => id !== setVideoId);
    list.splice(list.indexOf(movedSetVideoIdPredecessor) + 1, 0, setVideoId);
  }
  return list;
}

test('shortest first by default order, unknown lengths last, ties kept in place', () => {
  const entries = [
    { setVideoId: 'a', duration: 300 },
    { setVideoId: 'gone', duration: null },
    { setVideoId: 'b', duration: 60 },
    { setVideoId: 'c', duration: 300 },
  ];
  assert.deepEqual(sorter.sortedEntries(entries, 'asc').map(e => e.setVideoId), ['b', 'a', 'c', 'gone']);
  assert.deepEqual(sorter.sortedEntries(entries, 'desc').map(e => e.setVideoId), ['a', 'c', 'b', 'gone']);
});

test('the moves turn any order into the target one', () => {
  for (let run = 0; run < 200; run++) {
    const ids = Array.from({ length: 1 + (run % 12) }, (_, i) => `s${i}`);
    const current = ids.slice().sort(() => Math.random() - 0.5);
    const target = ids.slice().sort(() => Math.random() - 0.5);
    assert.deepEqual(applyMoves(current, sorter.moveActions(current, target)), target);
  }
});

test('a sorted playlist needs no move, and one entry out of place needs one', () => {
  assert.deepEqual(sorter.moveActions(['a', 'b', 'c'], ['a', 'b', 'c']), []);
  assert.deepEqual(sorter.moveActions(['a', 'c', 'b', 'd'], ['a', 'b', 'c', 'd']), [
    { action: 'ACTION_MOVE_VIDEO_AFTER', setVideoId: 'b', movedSetVideoIdPredecessor: 'a' },
  ]);
});

test('one button sorts shortest first, then flips to longest first', () => {
  const entries = [
    { setVideoId: 'a', duration: 300 },
    { setVideoId: 'b', duration: 60 },
    { setVideoId: 'c', duration: 120 },
  ];
  const first = sorter.sortPlan(entries);
  assert.equal(first.order, 'asc');
  const ascending = applyMoves(entries.map(e => e.setVideoId), first.actions);
  assert.deepEqual(ascending, ['b', 'c', 'a']);

  const second = sorter.sortPlan(ascending.map(id => entries.find(e => e.setVideoId === id)));
  assert.equal(second.order, 'desc');
  assert.deepEqual(applyMoves(ascending, second.actions), ['a', 'c', 'b']);

  const same = [{ setVideoId: 'x', duration: 60 }, { setVideoId: 'y', duration: 60 }];
  assert.deepEqual(sorter.sortPlan(same).actions, []);
});

test('a playlist page yields its entries and the next page, not the suggestions', () => {
  const res = { contents: { sectionListRenderer: { contents: [
    { playlistVideoListRenderer: { contents: [
      { playlistVideoRenderer: { videoId: 'v1', setVideoId: 's1', lengthSeconds: '75' } },
      { playlistVideoRenderer: { videoId: 'v2', setVideoId: 's2' } },
      { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'next' } } } },
    ] } },
    { shelf: { contents: [{ playlistVideoRenderer: { videoId: 'suggested' } }] } },
  ] } } };
  const page = sorter.readPlaylistPage(res);
  assert.deepEqual(page.entries, [
    { vid: 'v1', setVideoId: 's1', duration: 75 },
    { vid: 'v2', setVideoId: 's2', duration: null },
  ]);
  assert.equal(page.token, 'next');
  assert.equal(page.error, false);
  assert.equal(sorter.readPlaylistPage({ alerts: [{ alertRenderer: { type: 'ERROR' } }] }).error, true);
});
