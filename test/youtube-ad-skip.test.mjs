import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './userscript.mjs';

const FILE = 'youtube-ad-skip.user.js';

const api = load(FILE, [
  'QUALITY_LEVELS',
  'usableQuality',
  'readQuality',
  'qualityToKeep',
  'loadVars',
  'applyQuality',
  'isShortsPath',
  'isMusicHost',
  'isMobileHost',
  'waitsForAdVideo',
  'adVideoReady',
]);

test('only real quality levels are kept', () => {
  assert.equal(api.usableQuality('hd1080'), 'hd1080');
  // `large` is 480p. It is a legitimate choice, and also the fallback a reload
  // uses when no quality is sent, so it must not be filtered out.
  assert.equal(api.usableQuality('large'), 'large');
  assert.equal(api.usableQuality('auto'), null);
  assert.equal(api.usableQuality('unknown'), null);
  assert.equal(api.usableQuality('default'), null);
  assert.equal(api.usableQuality(undefined), null);
});

test('a quality reading comes from the player, or not at all', () => {
  assert.equal(api.readQuality(null), null);
  assert.equal(api.readQuality({}), null);
  assert.equal(api.readQuality({ getPlaybackQuality: () => 'hd720' }), 'hd720');
  assert.equal(api.readQuality({ getPlaybackQuality: () => 'auto' }), null);
});

test('an unusable reading does not wipe the quality sampled before the ad', () => {
  assert.equal(api.qualityToKeep('hd1080', null), 'hd1080');
  assert.equal(api.qualityToKeep(null, 'hd1080'), 'hd1080');
  assert.equal(api.qualityToKeep('hd720', 'hd1080'), 'hd720');
  assert.equal(api.qualityToKeep(null, null), null);
});

test('the reload receives the quality, which is what avoids the 480p fallback', () => {
  assert.deepEqual(api.loadVars('abc', 12, 'hd1080'), { videoId: 'abc', start: 12, vq: 'hd1080' });
  assert.deepEqual(api.loadVars('abc', 0, null), { videoId: 'abc', start: 0 });
  assert.deepEqual(api.loadVars('abc', 3, 'auto'), { videoId: 'abc', start: 3 });
});

test('applyQuality pins the range and reports whether it stuck', () => {
  const calls = [];
  const sticking = {
    setPlaybackQualityRange(min, max) { calls.push([min, max]); },
    getPlaybackQuality() { return 'hd1080'; },
  };
  assert.equal(api.applyQuality(sticking, 'hd1080'), true);
  assert.deepEqual(calls, [['hd1080', 'hd1080']]);

  const ignored = {
    setPlaybackQualityRange() {},
    getPlaybackQuality() { return 'large'; },
  };
  assert.equal(api.applyQuality(ignored, 'hd1080'), false);

  const legacy = {
    q: null,
    setPlaybackQuality(quality) { this.q = quality; },
    getPlaybackQuality() { return this.q; },
  };
  assert.equal(api.applyQuality(legacy, 'hd720'), true);
  assert.equal(legacy.q, 'hd720');
  assert.equal(api.applyQuality({}, 'hd1080'), false);
  assert.equal(api.applyQuality(sticking, 'auto'), false);
});

test('shorts are left alone, and music and mobile are told apart from desktop', () => {
  assert.equal(api.isShortsPath('/shorts/abc'), true);
  assert.equal(api.isShortsPath('/watch'), false);
  assert.equal(api.isMusicHost('music.youtube.com'), true);
  assert.equal(api.isMusicHost('www.youtube.com'), false);
  assert.equal(api.isMobileHost('m.youtube.com'), true);
  assert.equal(api.isMobileHost('www.youtube.com'), false);
});

test('a normal video ad waits until its media is playing; a pie or a survey does not', () => {
  assert.equal(api.waitsForAdVideo(null, null), true);
  assert.equal(api.waitsForAdVideo({}, null), false);
  assert.equal(api.waitsForAdVideo(null, {}), false);
  assert.equal(api.adVideoReady(null), false);
  assert.equal(api.adVideoReady({ src: '', paused: false, duration: 15 }), false);
  assert.equal(api.adVideoReady({ src: 'blob:ad', paused: true, duration: 15 }), false);
  assert.equal(api.adVideoReady({ src: 'blob:ad', paused: false, duration: NaN }), false);
  assert.equal(api.adVideoReady({ src: 'blob:ad', paused: false, duration: 15 }), true);
});
