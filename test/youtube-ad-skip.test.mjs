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
  'PLAYING',
  'isPlaying',
  'parsePosition',
  'nextPosition',
  'resumeTime',
  'POSITION_TOLERANCE_S',
  'AHEAD_S',
  'offTarget',
  'readRate',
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

test('the position is only sampled while the content actually plays', () => {
  assert.equal(api.isPlaying({ getPlayerState: () => 1 }), true);
  assert.equal(api.isPlaying({ getPlayerState: () => -1 }), false);
  assert.equal(api.isPlaying({ getPlayerState: () => 3 }), false);
  assert.equal(api.isPlaying({}), true);
});

test('a stored position survives a refresh only if it is well formed', () => {
  assert.deepEqual(api.parsePosition('{"videoId":"abc","time":312.4}'), { videoId: 'abc', time: 312.4 });
  assert.equal(api.parsePosition(null), null);
  assert.equal(api.parsePosition('not json'), null);
  assert.equal(api.parsePosition('{"videoId":"","time":3}'), null);
  assert.equal(api.parsePosition('{"videoId":"abc","time":null}'), null);
});

test('one backward reading is the ad cue, two are a real seek', () => {
  const saved = { videoId: 'abc', time: 300.4 };
  const cue = api.nextPosition(saved, 'abc', 295, 0);
  assert.equal(cue.position, saved);
  assert.equal(cue.backward, 1);
  assert.deepEqual(api.nextPosition(saved, 'abc', 295, 1), { position: { videoId: 'abc', time: 295 }, backward: 0 });
  assert.deepEqual(api.nextPosition(saved, 'abc', 300.9, 0), { position: { videoId: 'abc', time: 300.9 }, backward: 0 });
  assert.deepEqual(api.nextPosition(null, 'abc', 4, 0), { position: { videoId: 'abc', time: 4 }, backward: 0 });
});

test('the keyframe a reload opens on is off target, playing on from the target is not', () => {
  assert.equal(api.offTarget(300.7, 296), true);
  assert.equal(api.offTarget(300.7, 300), true);
  assert.equal(api.offTarget(300.7, 300.7), false);
  assert.equal(api.offTarget(300.7, 301.5), false);
  assert.equal(api.offTarget(300.7, 340), true);
});

test('at 2x, a second of playing on from the target is still on target', () => {
  // Four polls at 250ms of 2x playback: the clock is 2s+ past the target.
  assert.equal(api.offTarget(300.7, 303.2), true);
  assert.equal(api.offTarget(300.7, 303.2, 2), false);
  assert.equal(api.offTarget(300.7, 296, 2), true);
  assert.equal(api.offTarget(300.7, 340, 2), true);
  assert.equal(api.offTarget(300.7, 302.5, 0.5), false);
  assert.equal(api.readRate({ getPlaybackRate: () => 2 }), 2);
  assert.equal(api.readRate({}), 1);
  assert.equal(api.readRate(null), 1);
});

test('another video does not inherit the previous one\'s position', () => {
  const saved = { videoId: 'old', time: 1200 };
  assert.deepEqual(api.nextPosition(saved, 'new', 0.5, 0), { position: { videoId: 'new', time: 0.5 }, backward: 0 });
  assert.equal(api.resumeTime(saved, 'old', 3), 1200);
  assert.equal(api.resumeTime(saved, 'new', 3), 3);
  assert.equal(api.resumeTime(null, 'new', 3), 3);
});
