import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './userscript.mjs';

const FILE = 'whatsapp-mute-chats.user.js';

const muter = load(FILE, [
  'normalizeName', 'withChat', 'withoutChat', 'DURATIONS',
  'MUTE_LABEL', 'UNMUTE_LABEL', 'CONFIRM_LABEL', 'summary',
]);

test('a chat name is compared without stray spaces or another accent composition', () => {
  assert.equal(muter.normalizeName('  Équipe   Rando \n'), 'Équipe Rando');
  assert.equal(muter.normalizeName('E\u0301quipe'), 'Équipe');
  assert.equal(muter.normalizeName(undefined), '');
});

test('a chat is listed once, and leaves without touching the others', () => {
  const chats = muter.withChat(muter.withChat(muter.withChat([], 'Projet A'), ' Projet A '), 'Projet B');
  assert.deepEqual(chats, ['Projet A', 'Projet B']);
  assert.deepEqual(muter.withChat(chats, '  '), chats);
  assert.deepEqual(muter.withoutChat(chats, 'Projet A'), ['Projet B']);
});

test('the menu tells a muted chat from an unmuted one', () => {
  for (const text of ['Mettre en sourdine les notifications', 'Mute notifications']) {
    assert.equal(muter.MUTE_LABEL.test(text), true, text);
    assert.equal(muter.UNMUTE_LABEL.test(text), false, text);
  }
  for (const text of ['Réactiver les notifications', 'Unmute notifications']) {
    assert.equal(muter.UNMUTE_LABEL.test(text), true, text);
    assert.equal(muter.MUTE_LABEL.test(text), false, text);
  }
});

test('the confirm button is matched whole, never the menu entry', () => {
  for (const text of ['Mettre en sourdine', 'Mute', 'OK']) assert.equal(muter.CONFIRM_LABEL.test(text), true, text);
  assert.equal(muter.CONFIRM_LABEL.test('Mettre en sourdine les notifications'), false);
});

test('each duration is found in the dialog and in the submenu', () => {
  const { DURATIONS } = muter;
  for (const text of ['8 heures', 'Pendant 8 heures', 'For 8 hours']) assert.equal(DURATIONS['8h'].pattern.test(text), true, text);
  for (const text of ['1 semaine', 'For 1 week']) assert.equal(DURATIONS.week.pattern.test(text), true, text);
  for (const text of ['Toujours', 'Always']) assert.equal(DURATIONS.always.pattern.test(text), true, text);
  assert.equal(DURATIONS['8h'].pattern.test('18 heures'), false);
});

test('the summary counts what was done and names what was not', () => {
  assert.equal(muter.summary({ done: 2, already: 1, failed: [], missing: [] }, true), '2 coupées · 1 déjà en sourdine');
  assert.equal(muter.summary({ done: 1, already: 2, failed: ['A'], missing: ['B', 'C'] }, false),
    '1 réactivée · 2 déjà actives · échec : A · introuvables : B, C');
});
