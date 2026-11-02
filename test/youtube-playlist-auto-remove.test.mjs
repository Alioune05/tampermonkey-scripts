import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './userscript.mjs';

const FILE = 'youtube-playlist-auto-remove.user.js';

const remover = load(FILE, [
  'NEAR_END_SECONDS', 'NEAR_END_RATIO', 'nearEndWindow', 'track',
  'editablePlaylist', 'samePending', 'withPending', 'withoutPending',
  'REMOVE_LABEL', 'isRemoveLabel', 'linkVid',
]);

const sample = (vid, currentTime, duration = 600) => ({ vid, playlistId: 'PL1', duration, currentTime });

// Feeds the samples one after the other, the way the poll does.
function finishedAt(samples) {
  let armed = null;
  return samples.map(s => {
    const step = remover.track(armed, s);
    armed = step.armed;
    return step.finished;
  });
}

test('the outro is 15% of the video, never under five seconds', () => {
  assert.equal(remover.nearEndWindow(600), 90);
  assert.equal(remover.nearEndWindow(20), 5);
});

test('a video played into its outro is finished', () => {
  assert.deepEqual(finishedAt([sample('a', 10), sample('a', 400), sample('a', 520)]), [false, false, true]);
});

test('opening a video straight into its outro does not finish it', () => {
  assert.deepEqual(finishedAt([sample('a', 550), sample('a', 560)]), [false, false]);
});

test('the previous video ending under the next one\'s URL does not finish the next one', () => {
  // The URL already names b while the element still plays the end of a.
  assert.deepEqual(finishedAt([sample('a', 10), sample('b', 590, 600), sample('b', 0, 300), sample('b', 10, 300)]),
    [false, false, false, false]);
  // Nor does a clock from another length, an ad or the previous video, once b was seen.
  assert.deepEqual(finishedAt([sample('b', 10, 300), sample('b', 25, 30)]), [false, false]);
});

test('generated playlists and Liked videos are never edited', () => {
  for (const list of ['PLabc', 'WL']) assert.equal(remover.editablePlaylist(list), true, list);
  for (const list of [null, '', 'LL', 'RDabc', 'RDMMabc', 'ULabc', 'OLAK5uy_abc']) {
    assert.equal(remover.editablePlaylist(list), false, String(list));
  }
});

test('a video waits once per playlist, and leaves without touching the others', () => {
  const a = { playlistId: 'PL1', vid: 'a' };
  const b = { playlistId: 'PL2', vid: 'a' };
  const pending = remover.withPending(remover.withPending(remover.withPending([], a), a), b);
  assert.deepEqual(pending, [a, b]);
  assert.deepEqual(remover.withoutPending(pending, a), [b]);
});

test('only the remove option of the ⋮ menu is clicked', () => {
  for (const text of ['  Retirer de À regarder plus tard ', 'Supprimer de Ma playlist', 'Remove from Watch later']) {
    assert.equal(remover.isRemoveLabel(text), true, text);
  }
  for (const text of ['Ajouter à la file d\'attente', 'Enregistrer dans une playlist', 'Partager', '', null]) {
    assert.equal(remover.isRemoveLabel(text), false, String(text));
  }
});

test('a panel entry is known by the video its link opens', () => {
  assert.equal(remover.linkVid('/watch?v=dWFTCjnwo-4&list=PLJnARHVFvVuM&index=5'), 'dWFTCjnwo-4');
  assert.equal(remover.linkVid(undefined), null);
});
