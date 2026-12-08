import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './userscript.mjs';

const FILE = 'whatsapp-mute-chats.user.js';

const muter = load(FILE, [
  'normalizeName', 'chatEntries', 'sameChat', 'withChat', 'withoutChat', 'renamed', 'matchesQuery',
  'DURATIONS', 'MUTE_LABEL', 'UNMUTE_LABEL', 'CONFIRM_LABEL', 'summary', 'idOf', 'contactNames',
  'chatDirectory', 'withVisible', 'rowPlan', 'SELECT_CHATS_LABEL', 'SELECTED_LABEL',
]);

test('a chat name is compared without stray spaces or another accent composition', () => {
  assert.equal(muter.normalizeName('  Équipe   Rando \n'), 'Équipe Rando');
  assert.equal(muter.normalizeName('E\u0301quipe'), 'Équipe');
  assert.equal(muter.normalizeName(undefined), '');
});

test('names saved by an older version are read as chats without an id', () => {
  assert.deepEqual(muter.chatEntries(['Projet A', { id: 'g1@g.us', name: ' Projet B ' }, '', null]),
    [{ id: null, name: 'Projet A' }, { id: 'g1@g.us', name: 'Projet B' }]);
  assert.deepEqual(muter.chatEntries(undefined), []);
});

test('a chat is listed once, by its id when known, and leaves without touching the others', () => {
  const a = { id: 'a@g.us', name: 'Projet A' };
  let chats = muter.withChat(muter.withChat([], a), { id: 'a@g.us', name: 'Projet A renommé' });
  chats = muter.withChat(muter.withChat(chats, { id: null, name: 'Projet B' }), { name: ' Projet B ' });
  assert.deepEqual(chats, [a, { id: null, name: 'Projet B' }]);
  assert.deepEqual(muter.withChat(chats, { name: '  ' }), chats);
  assert.deepEqual(muter.withoutChat(chats, a), [{ id: null, name: 'Projet B' }]);
  // Two groups may share a name: the id keeps them apart.
  assert.equal(muter.sameChat({ id: 'a@g.us', name: 'X' }, { id: 'b@g.us', name: 'X' }), false);
});

test('a renamed group is looked for under its new name', () => {
  const chats = [{ id: 'a@g.us', name: 'Ancien nom' }, { id: null, name: 'Sans id' }];
  assert.deepEqual(muter.renamed(chats, [{ id: 'a@g.us', name: 'Nouveau nom' }]),
    [{ id: 'a@g.us', name: 'Nouveau nom' }, { id: null, name: 'Sans id' }]);
});

test('the search ignores case and accents', () => {
  assert.equal(muter.matchesQuery('Équipe Rando', 'equipe'), true);
  assert.equal(muter.matchesQuery('Équipe Rando', 'RANDO'), true);
  assert.equal(muter.matchesQuery('Équipe Rando', 'produit'), false);
});

test('an id is read whether stored as a string or as user and server', () => {
  assert.equal(muter.idOf('1@g.us'), '1@g.us');
  assert.equal(muter.idOf({ user: '336', server: 'c.us' }), '336@c.us');
  assert.equal(muter.idOf({ _serialized: '1@g.us' }), '1@g.us');
  assert.equal(muter.idOf(undefined), null);
});

test('a chat keyed by its private id takes the name saved under the phone number', () => {
  const names = muter.contactNames([
    { id: '99@lid', phoneNumber: '336@c.us', pushname: 'Mimi' },
    { id: '336@c.us', name: 'Emma Martin' },
    { id: '88@lid', pushname: 'Alpha' },
  ]);
  assert.equal(names.get('99@lid'), 'Emma Martin');
  assert.equal(names.get('336@c.us'), 'Emma Martin');
  assert.equal(names.get('88@lid'), 'Alpha');
});

test('the chats on screen fill in what the database missed, without duplicates', () => {
  const stored = [{ id: '1@g.us', name: 'Équipe' }];
  const visible = [{ id: null, name: 'Équipe' }, { id: null, name: 'Alpha Durand' }];
  assert.deepEqual(muter.withVisible(stored, visible), [stored[0], visible[1]]);
});

test('the directory names groups by subject and people by contact name, most recent first', () => {
  const chats = [
    { id: '1@g.us', t: 10 }, { id: '336@c.us', t: 30, archive: true },
    { id: 'status@broadcast', t: 50 }, { id: '9@newsletter', t: 40 }, { id: '7@c.us', t: 5 },
  ];
  const groups = [{ id: '1@g.us', subject: 'Équipe  Rando' }];
  const contacts = [{ id: { user: '336', server: 'c.us' }, name: 'Agathe', pushname: 'Aga' }, { id: '7@c.us' }];
  assert.deepEqual(muter.chatDirectory(chats, groups, contacts), [
    { id: '336@c.us', name: 'Agathe', group: false, archived: true, pinned: 0, t: 30 },
    { id: '1@g.us', name: 'Équipe Rando', group: true, archived: false, pinned: 0, t: 10 },
  ]);
});

test('pinned chats come first, as in the list', () => {
  const chats = [{ id: '1@g.us', t: 30 }, { id: '2@g.us', t: 10, pin: 5 }];
  const groups = [{ id: '1@g.us', subject: 'Récent' }, { id: '2@g.us', subject: 'Épinglé' }];
  assert.deepEqual(muter.chatDirectory(chats, groups, []).map(c => c.name), ['Épinglé', 'Récent']);
});

test('two chats sharing a name are told apart by their rank in the list', () => {
  const directory = [
    { id: 'a@c.us', name: 'Emma', archived: false },
    { id: 'x@g.us', name: 'Autre', archived: false },
    { id: 'b@c.us', name: 'Emma', archived: false },
    { id: 'c@c.us', name: 'Emma', archived: true },
  ];
  const plan = (chats) => Object.fromEntries([...muter.rowPlan(chats, directory)].map(([n, s]) => [n, [...s].sort()]));
  assert.deepEqual(plan([{ id: 'b@c.us', name: 'Emma' }]), { Emma: [1] });
  assert.deepEqual(plan([{ id: 'a@c.us', name: 'Emma' }, { id: 'b@c.us', name: 'Emma' }]), { Emma: [0, 1] });
  // Without an id, or once the id is gone, every row of that name.
  assert.deepEqual(plan([{ id: null, name: 'Emma' }]), { Emma: [0, 1] });
  assert.deepEqual(plan([{ id: 'gone@c.us', name: 'Autre' }]), { Autre: [0] });
  assert.deepEqual(muter.rowPlan([{ id: null, name: 'Seul' }], []).get('Seul').size, 1);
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

test('the multiple selection is entered and its bar is found by their labels', () => {
  for (const text of ['Select chats', 'Sélectionner des discussions']) assert.equal(muter.SELECT_CHATS_LABEL.test(text), true, text);
  for (const text of ['5 selected', '1 sélectionnée', '12 sélectionnées', '2 chats selected', '3 discussions sélectionnées', 'Sélectionnées : 4']) {
    assert.equal(muter.SELECTED_LABEL.test(text), true, text);
  }
  assert.equal(muter.SELECTED_LABEL.test('Selected'), false);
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
