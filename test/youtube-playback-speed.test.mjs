import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './userscript.mjs';

const FILE = 'youtube-playback-speed.user.js';

// isTypingTarget compares against the document and its body, which is all it
// needs from the DOM.
const fakeDocument = { body: { tagName: 'BODY' } };

const api = load(
  FILE,
  ['speedDirection', 'isNextFrameKey', 'nearestIndex', 'isTypingTarget', 'DEFAULT_RATES'],
  { document: fakeDocument },
);

const key = (k, mods = {}) => ({ key: k, shiftKey: true, ...mods });

test('a French AZERTY keyboard reaches both directions', () => {
  // Shift+Comma is how a period is typed on AZERTY.
  assert.equal(api.speedDirection(key('.')), 1);
  // Shift+M gives '?', the only reachable slow-down on that layout: '<' sits
  // unshifted, so holding Shift on its key yields '>'.
  assert.equal(api.speedDirection(key('?')), -1);
});

test('a QWERTY keyboard reaches both directions', () => {
  assert.equal(api.speedDirection(key('>')), 1);
  assert.equal(api.speedDirection(key('<')), -1);
});

test('Shift is required and the other modifiers disqualify', () => {
  assert.equal(api.speedDirection({ key: '.', shiftKey: false }), null);
  assert.equal(api.speedDirection(key('.', { ctrlKey: true })), null);
  assert.equal(api.speedDirection(key('.', { metaKey: true })), null);
  assert.equal(api.speedDirection(key('.', { altKey: true })), null);
});

test('unrelated keys are left alone', () => {
  for (const k of ['a', 'k', 'Enter', ',', '/', 'ArrowRight']) {
    assert.equal(api.speedDirection(key(k)), null, `${k} should not change speed`);
  }
});

test('an unshifted ; steps to the next frame, and nothing else does', () => {
  assert.ok(api.isNextFrameKey({ key: ';' }));
  // Shift on that AZERTY key types '.', which is the speed-up.
  assert.ok(!api.isNextFrameKey({ key: '.', shiftKey: true }));
  assert.ok(!api.isNextFrameKey({ key: ';', shiftKey: true }));
  assert.ok(!api.isNextFrameKey({ key: ';', metaKey: true }));
  assert.ok(!api.isNextFrameKey({ key: ';', ctrlKey: true }));
  assert.ok(!api.isNextFrameKey({ key: ';', altKey: true }));
  // The replayed '.' must not loop back into the handler.
  assert.ok(!api.isNextFrameKey({ key: '.' }));
  assert.equal(api.speedDirection({ key: '.', shiftKey: false }), null);
});

test('nearestIndex snaps to the closest available rate', () => {
  const rates = api.DEFAULT_RATES;
  assert.deepEqual(rates, [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  assert.equal(rates[api.nearestIndex(rates, 1)], 1);
  assert.equal(rates[api.nearestIndex(rates, 1.3)], 1.25);
  // A rate set outside the list (extension, YouTube experiment) clamps.
  assert.equal(rates[api.nearestIndex(rates, 4)], 2);
  assert.equal(rates[api.nearestIndex(rates, 0.1)], 0.25);
});

// The last clause returns el.isContentEditable as-is, which a real DOM always
// answers with a boolean, so the contract worth asserting is truthiness.
test('typing targets are recognised so the keys stay usable in a text field', () => {
  assert.ok(api.isTypingTarget({ tagName: 'INPUT' }));
  assert.ok(api.isTypingTarget({ tagName: 'TEXTAREA' }));
  assert.ok(api.isTypingTarget({ tagName: 'SELECT' }));
  // YouTube's comment box.
  assert.ok(api.isTypingTarget({ tagName: 'DIV', isContentEditable: true }));
  assert.ok(!api.isTypingTarget({ tagName: 'DIV' }));
  assert.ok(!api.isTypingTarget(null));
  // A shortcut pressed with nothing focused lands on the body.
  assert.ok(!api.isTypingTarget(fakeDocument.body));
  assert.ok(!api.isTypingTarget(fakeDocument));
});
