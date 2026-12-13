// ==UserScript==
// @name         WhatsApp Mute Chats
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.8.0
// @description  Mutes, or unmutes, a chosen set of WhatsApp Web chats in one click
// @match        https://web.whatsapp.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/whatsapp-mute-chats.user.js
// @downloadURL  https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts/main/whatsapp-mute-chats.user.js
// @homepageURL  https://github.com/Alioune05/tampermonkey-scripts
// @supportURL   https://github.com/Alioune05/tampermonkey-scripts/issues
// @icon         https://web.whatsapp.com/favicon.ico
// ==/UserScript==

(function () {
  'use strict';

  if (document.getElementById('wamute-button')) return;

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------
  const CHATS_KEY = 'chats';
  const DURATION_KEY = 'duration';

  // The list rows are found by the name they show, compared after this, so
  // stray spaces or another Unicode composition of an accent don't lose a chat.
  function normalizeName(name) {
    return (name || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  }

  // A chat is saved with its WhatsApp id when known, which is what follows a
  // rename; version 1.3 and older saved bare names.
  function chatEntries(saved) {
    return (Array.isArray(saved) ? saved : [])
      .map(entry => (typeof entry === 'string' ? { id: null, name: entry } : entry))
      .filter(entry => entry && normalizeName(entry.name))
      .map(entry => ({ id: entry.id || null, name: normalizeName(entry.name) }));
  }

  function sameChat(a, b) {
    return a.id && b.id ? a.id === b.id : normalizeName(a.name) === normalizeName(b.name);
  }

  function withChat(chats, chat) {
    const entry = { id: chat.id || null, name: normalizeName(chat.name) };
    return !entry.name || chats.some(c => sameChat(c, entry)) ? chats : [...chats, entry];
  }

  function withoutChat(chats, chat) {
    return chats.filter(c => !sameChat(c, chat));
  }

  // The name is read again from the id before every run, so a renamed group
  // is still found in the list.
  function renamed(chats, directory) {
    const names = new Map(directory.filter(c => c.id).map(c => [c.id, c.name]));
    return chats.map(c => (c.id && names.get(c.id) && names.get(c.id) !== c.name ? { ...c, name: names.get(c.id) } : c));
  }

  // Accents and case are ignored, so "equipe" finds "Équipe".
  function matchesQuery(name, query) {
    const fold = (text) => normalizeName(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return fold(name).includes(fold(query));
  }

  function savedChats() {
    return chatEntries(GM_getValue(CHATS_KEY, []));
  }

  // The submenu lists the durations in this order, without icons, and the
  // selection's dialog gives each radio its number of hours.
  const DURATIONS = {
    '8h': { label: '8 heures', index: 0, hours: '8' },
    week: { label: '1 semaine', index: 1, hours: '168' },
    always: { label: 'Toujours', index: 2, hours: 'Infinity' },
  };

  function savedDuration() {
    const duration = GM_getValue(DURATION_KEY, '8h');
    return DURATIONS[duration] ? duration : '8h';
  }

  // ---------------------------------------------------------------------------
  // Muting one chat, through its right-click menu
  // ---------------------------------------------------------------------------
  // WhatsApp has no API a userscript can reach, so its own menu is clicked.
  // Its labels follow the user's language and its class names every release,
  // so things are found by the name its icons keep in their <title>, by test
  // id, role and position, never by what they read.
  const BELL = /^ic-notifications/;
  const STRUCK_BELL = 'ic-notifications-off';

  // A chat's menu shows the bell its entry leads to, the selection's menu the
  // bell of the chats ticked, so the struck-out bell mutes in the first and
  // unmutes in the second. Which one is offered tells a muted chat apart.
  function bellAction(icon, inSelection) {
    if (!BELL.test(icon || '')) return null;
    return (icon === STRUCK_BELL) !== inSelection ? 'mute' : 'unmute';
  }

  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

  async function waitFor(find, timeout) {
    for (const end = Date.now() + timeout; ;) {
      const found = find();
      if (found || Date.now() >= end) return found || null;
      await sleep(50);
    }
  }

  const isShown = (el) => !!el && el.getClientRects().length > 0;

  // Menus and dialogs are drawn outside the chat list and the open chat, so an
  // icon in a row or a message is never taken for theirs.
  const NOT_MENUS = '#pane-side, #main, #wamute-button, #wamute-menu';

  // The first icon is the one leading an entry, before any submenu arrow.
  const iconOf = (el) => el?.querySelector('svg > title')?.textContent.trim() || '';

  function withIcon(root, name) {
    return [...root.querySelectorAll('svg > title')]
      .filter(title => title.textContent.trim() === name)
      .map(title => title.closest('svg'));
  }

  const shownMenus = () => [...document.querySelectorAll('[role="menu"]')].filter(m => isShown(m) && !m.closest(NOT_MENUS));
  const entriesOf = (menu) => [...menu.querySelectorAll('[role="menuitem"]')];

  function menuEntry(matches) {
    for (const menu of shownMenus()) {
      const entry = entriesOf(menu).find(e => matches(iconOf(e)));
      if (entry) return entry;
    }
    return null;
  }

  const bellEntry = () => menuEntry(icon => BELL.test(icon));

  const POPUP = '[data-testid="confirm-popup"], [role="dialog"]';
  const MUTE_DIALOG = '[data-testid="mute-popup"]';

  // Cancel comes first among a dialog's buttons and the action last, in the
  // markup whichever way the language reads.
  function confirmButton() {
    for (const popup of document.querySelectorAll(POPUP)) {
      if (!isShown(popup) || popup.closest(NOT_MENUS)) continue;
      const buttons = [...popup.querySelectorAll('[role="group"] button, [role="group"] [role="button"]')].filter(isShown);
      if (buttons.length) return buttons[buttons.length - 1];
    }
    return null;
  }

  // The dialog's radio, or the submenu next to the entry that opened it.
  function durationOption(duration, entry = null) {
    const { index, hours } = DURATIONS[duration];
    const radio = [...document.querySelectorAll(`${MUTE_DIALOG} input[type="radio"]`)].find(r => r.value === hours);
    const label = radio && (radio.closest('label') || radio);
    if (isShown(label)) return label;
    const submenu = shownMenus().find(menu => !(entry && menu.contains(entry))
      && entriesOf(menu).length === Object.keys(DURATIONS).length && entriesOf(menu).every(e => !iconOf(e)));
    return submenu ? entriesOf(submenu)[index] : null;
  }

  function pressKey(el, key, keyCode) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, bubbles: true, cancelable: true }));
  }

  function closeMenu() {
    pressKey(document.activeElement || document.body, 'Escape', 27);
  }

  // The text sits in a span, while the handler may be on the menu item around
  // it, which a hover only reaches when dispatched on the item itself.
  function itemOf(el) {
    return el.closest('[role="menuitem"], [role="menuitemradio"], [role="radio"], [role="button"], button, li') || el;
  }

  // React reads hovers from bubbling over/move events, and some of WhatsApp's
  // menus act on the press rather than on the click, so a real mouse's whole
  // sequence is replayed. `view` is left out: the sandbox's window is a proxy
  // that the event constructors refuse.
  function mouse(el, types, button = 0) {
    const rect = el.getBoundingClientRect();
    const init = {
      bubbles: true, cancelable: true, composed: true, button,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
      pointerType: 'mouse', isPrimary: true,
    };
    for (const type of types) {
      const EventType = type.startsWith('pointer') ? PointerEvent : MouseEvent;
      el.dispatchEvent(new EventType(type, init));
    }
  }

  const hover = (el) => mouse(el, ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']);

  function press(el) {
    hover(el);
    mouse(el, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
  }

  const MENU_TIMEOUT = 2000;
  const SUBMENU_TIMEOUT = 800;
  const SETTLE_TIMEOUT = 1000;
  // A menu left open once the duration is taken (the main one, when only its
  // submenu closes) is closed after this rather than waited out.
  const LEFTOVER_TIMEOUT = 300;
  // A menu reopened in the middle of the previous one's closing is ignored.
  const SETTLE_MS = 100;

  // Dispatched on the name, the deepest element of the row, so it bubbles
  // through whichever ancestor holds the handler.
  async function openMenu(title, row) {
    hover(title);
    mouse(title, ['contextmenu'], 2);
    const entry = await waitFor(bellEntry, MENU_TIMEOUT);
    if (entry) return entry;
    // The chevron a row shows on hover opens the same menu.
    const chevron = await waitFor(() => withIcon(row, 'ic-expand-more')[0], 1000);
    if (!chevron) return null;
    press(buttonOf(chevron));
    return waitFor(bellEntry, MENU_TIMEOUT);
  }

  // The duration is a submenu of "Mute notifications", or a dialog in older
  // versions. A click opens either at once, where a hover may wait for the
  // pointer to rest. The way that worked is tried first for the next chat, so
  // a failed try is only waited out once.
  const SUBMENU_WAYS = {
    hover: (item) => hover(item),
    press: (item) => press(item),
    key: (item) => {
      item.focus?.();
      pressKey(item, 'ArrowRight', 39);
    },
  };
  let submenuWay = 'press';

  async function openDurations(item, duration) {
    const find = () => durationOption(duration, item);
    for (const way of [submenuWay, ...Object.keys(SUBMENU_WAYS).filter(w => w !== submenuWay)]) {
      SUBMENU_WAYS[way](item);
      const choice = await waitFor(find, SUBMENU_TIMEOUT);
      if (choice) {
        submenuWay = way;
        return choice;
      }
    }
    return null;
  }

  const menusClosed = () => !shownMenus().length && !confirmButton();

  async function settle() {
    await waitFor(menusClosed, SETTLE_TIMEOUT);
    await sleep(SETTLE_MS);
  }

  // An option still on screen after the press ignored it, and the keyboard,
  // which these menus also follow, is tried instead.
  async function choose(el) {
    const item = itemOf(el);
    press(item);
    if (await waitFor(() => !isShown(item), SUBMENU_TIMEOUT)) return;
    item.focus?.();
    pressKey(item, 'Enter', 13);
  }

  // The submenu's option goes away once taken, while the dialog's radio stays
  // next to the button that confirms it.
  async function takeDuration(choice) {
    const item = itemOf(choice);
    press(item);
    const next = await waitFor(() => confirmButton() || (!isShown(item) && 'taken'), SUBMENU_TIMEOUT);
    if (!next) {
      item.focus?.();
      pressKey(item, 'Enter', 13);
    } else if (next !== 'taken') {
      await choose(next);
    }
    if (!(await waitFor(menusClosed, LEFTOVER_TIMEOUT))) closeMenu();
  }

  // Shown with Verbose on in the devtools console, to tell which step is slow.
  function stopwatch() {
    const start = performance.now();
    const laps = [];
    return {
      lap: (step) => laps.push(`${step} ${Math.round(performance.now() - start)}ms`),
      log: (name) => console.debug('[whatsapp-mute-chats]', name, laps.join(', ')),
    };
  }

  // Resolves to 'done', or 'already' when the chat was in that state.
  async function setMuted(title, row, mute, duration) {
    const watch = stopwatch();
    try {
      const option = await openMenu(title, row);
      watch.lap('menu');
      if (!option) throw new Error('menu introuvable');
      if ((bellAction(iconOf(option), false) === 'mute') !== mute) {
        closeMenu();
        await settle();
        watch.lap('déjà');
        return 'already';
      }
      if (mute) {
        const choice = await openDurations(itemOf(option), duration);
        watch.lap(`durées (${submenuWay})`);
        if (!choice) {
          closeMenu();
          throw new Error('durée introuvable');
        }
        await takeDuration(choice);
        watch.lap('choisie');
      } else {
        await choose(option);
      }
      await settle();
      watch.lap('fermé');
      return 'done';
    } finally {
      watch.log(normalizeName(title.getAttribute('title') || textOf(title)));
    }
  }

  // ---------------------------------------------------------------------------
  // Going through the chat list
  // ---------------------------------------------------------------------------
  // Emoji are drawn as <img>, whose alt holds the character a title would.
  function textOf(el) {
    let text = '';
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node; (node = walker.nextNode());) {
      if (node.nodeType === Node.TEXT_NODE) text += node.nodeValue;
      else if (node.tagName === 'IMG') text += node.alt || '';
    }
    return text;
  }

  const ROW = '[role="listitem"], [role="row"]';

  // A row's first line is its name, the next one its last message, and not
  // every version puts the name in a title attribute.
  function chatRows() {
    const rows = [];
    for (const row of document.querySelectorAll('#pane-side [role="listitem"], #pane-side [role="row"]')) {
      if (row.parentElement?.closest(ROW)) continue;
      const title = row.querySelector('span[title]') || row.querySelector('span[dir="auto"]');
      const name = normalizeName(title?.getAttribute('title') || (title ? textOf(title) : ''));
      if (name) rows.push({ row, title, name });
    }
    return rows;
  }

  // ---------------------------------------------------------------------------
  // Every chat, from WhatsApp's own database
  // ---------------------------------------------------------------------------
  // The list only renders the rows on screen, while WhatsApp keeps all its
  // chats, with their ids, group subjects and contact names, in IndexedDB.
  const DB_NAME = 'model-storage';

  // An id is a string in some stores and a { user, server } object in others.
  function idOf(value) {
    if (typeof value === 'string') return value;
    if (value?._serialized) return value._serialized;
    return value?.user && value?.server ? `${value.user}@${value.server}` : null;
  }

  // A person's chat may be keyed by their phone number (@c.us) or by the newer
  // private id (@lid), each with a contact record of its own, and only one of
  // them may hold the name saved in the address book. Records name the other id
  // in `lid` or `phoneNumber`, so a name is shared across both, the saved one
  // winning over the name the person picked for themselves.
  function contactNames(contacts) {
    const best = new Map();
    const offer = (id, name, rank) => {
      const current = best.get(id);
      if (name && (!current || rank < current.rank)) best.set(id, { name, rank });
    };
    const records = contacts.map(c => ({
      ids: [c.id, c.lid, c.phoneNumber].map(idOf).filter(Boolean),
      names: [c.name, c.shortName, c.verifiedName, c.pushname],
    }));
    for (const { ids, names } of records) {
      for (const id of ids) names.forEach((name, rank) => offer(id, name, rank));
    }
    for (const { ids } of records) {
      for (const from of ids) {
        const found = best.get(from);
        if (found) for (const to of ids) offer(to, found.name, found.rank);
      }
    }
    return new Map([...best].map(([id, { name }]) => [id, name]));
  }

  // Channels and status updates live outside the chat list, so they can't be
  // found there to be muted. Sorted the way the list is, pinned chats first,
  // since that order is what tells apart two chats sharing a name.
  function chatDirectory(chats, groups, contacts) {
    const subjects = new Map(groups.map(g => [idOf(g.id), g.subject]));
    const people = contactNames(contacts);
    const seen = new Set();
    return chats
      .map(chat => ({ id: idOf(chat.id), chat }))
      .filter(({ id }) => id && !/@(broadcast|newsletter)$/.test(id) && !seen.has(id) && seen.add(id))
      .map(({ id, chat }) => ({
        id,
        name: normalizeName(subjects.get(id) || people.get(id) || chat.name || chat.formattedTitle),
        group: id.endsWith('@g.us'),
        archived: !!chat.archive,
        pinned: Number(chat.pin) || 0,
        t: Number(chat.t) || 0,
      }))
      .filter(entry => entry.name)
      .sort((a, b) => b.pinned - a.pinned || b.t - a.t);
  }

  // A row shows nothing but its name, so among the rows sharing one, the n-th
  // from the top is the n-th chat of that name in the list's order. A chat
  // saved without an id, or whose id is gone, stands for every row of its name.
  // Returns, per name, the positions to act on.
  function rowPlan(chats, directory) {
    const plan = new Map();
    for (const chat of chats) {
      const same = directory.filter(c => c.name === chat.name && !c.archived);
      const wanted = plan.get(chat.name) || new Set();
      const index = chat.id ? same.findIndex(c => c.id === chat.id) : -1;
      const listed = chats.filter(c => c.name === chat.name).length;
      if (index >= 0) wanted.add(index);
      else for (let i = 0; i < Math.max(listed, same.length); i++) wanted.add(i);
      plan.set(chat.name, wanted);
    }
    return plan;
  }

  function readStore(db, name) {
    return new Promise(resolve => {
      if (!db.objectStoreNames.contains(name)) return resolve([]);
      const request = db.transaction(name, 'readonly').objectStore(name).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => resolve([]);
    });
  }

  // Opening a database that does not exist would create it empty, at a
  // version WhatsApp would then never upgrade, so it is only opened when
  // listed, and an upgrade is aborted. It is closed as soon as WhatsApp asks.
  async function openModelStorage() {
    if (!indexedDB.databases) return null;
    if (!(await indexedDB.databases()).some(db => db.name === DB_NAME)) return null;
    return new Promise(resolve => {
      const request = indexedDB.open(DB_NAME);
      request.onupgradeneeded = () => request.transaction.abort();
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    });
  }

  // Null when the database can't be read, in which case only the rows on
  // screen are offered.
  async function allChats() {
    let db = null;
    try {
      db = await openModelStorage();
      if (!db) return null;
      const [chats, groups, contacts] = await Promise.all(['chat', 'group-metadata', 'contact'].map(name => readStore(db, name)));
      const directory = chatDirectory(chats, groups, contacts);
      return directory.length ? directory : null;
    } catch (_) {
      return null;
    } finally {
      db?.close();
    }
  }

  function visibleChats() {
    const seen = new Set();
    return chatRows()
      .filter(({ name }) => name && !seen.has(name) && seen.add(name))
      .map(({ name }) => ({ id: null, name, group: false, archived: false }));
  }

  // The screen covers whatever the database missed, under the name it shows.
  function withVisible(directory, visible) {
    const known = new Set(directory.map(chat => chat.name));
    return [...directory, ...visible.filter(chat => !known.has(chat.name))];
  }

  // Long enough for the virtual list to render the rows scrolled in, and the
  // steps overlap so a row half drawn at the edge is seen whole on the next.
  const SCROLL_MS = 200;
  const SCROLL_STEP = 0.8;

  // The list only renders the rows on screen, so it is scrolled from the top
  // and each planned row is handled as it shows up, then put back where it was.
  // Steps overlap and a virtual list keeps its rows in any DOM order, so a row
  // is known, and ranked, by its offset from the top of the whole list.
  // `act` resolves to 'done' or 'already', and throws when it fails.
  async function sweep(plan, act) {
    const pane = document.querySelector('#pane-side');
    if (!pane) throw new Error('liste des discussions introuvable');
    const result = { done: 0, already: 0, failed: [] };
    const passed = new Map();
    const slots = new Set();
    const pending = () => [...plan].some(([name, wanted]) => (passed.get(name) || 0) <= Math.max(...wanted));
    const start = pane.scrollTop;
    pane.scrollTop = 0;
    await sleep(SCROLL_MS);
    try {
      for (;;) {
        const top = pane.getBoundingClientRect().top - pane.scrollTop;
        const rows = chatRows()
          .filter(({ name }) => plan.has(name))
          .map(row => ({ ...row, offset: Math.round(row.row.getBoundingClientRect().top - top) }))
          .sort((a, b) => a.offset - b.offset);
        for (const { row, title, name, offset } of rows) {
          if (slots.has(offset)) continue;
          slots.add(offset);
          const position = passed.get(name) || 0;
          passed.set(name, position + 1);
          if (!plan.get(name).has(position)) continue;
          try {
            result[await act(title, row)]++;
          } catch (err) {
            result.failed.push(`${name} (${err.message})`);
          }
        }
        const before = pane.scrollTop;
        if (!pending() || before + pane.clientHeight >= pane.scrollHeight - 2) break;
        pane.scrollTop = before + Math.round(pane.clientHeight * SCROLL_STEP);
        await sleep(SCROLL_MS);
        if (pane.scrollTop === before) break;
      }
    } finally {
      pane.scrollTop = start;
    }
    const missing = [...plan].filter(([name, wanted]) => [...wanted].some(p => p >= (passed.get(name) || 0)))
      .map(([name]) => name);
    return { ...result, missing };
  }

  // ---------------------------------------------------------------------------
  // Muting them all at once, through WhatsApp's own multiple selection
  // ---------------------------------------------------------------------------
  // The header's ⋮ offers "Select chats", which puts a checkbox on every row
  // and a bar whose own ⋮ mutes every ticked chat behind a single dialog.
  const SELECTION_BAR = '[data-testid="multi-select-bar"]';
  const MORE_ICON = 'ic-more-vert';
  const MUTED_MARK = '[data-testid="mute-notifications-refreshed"]';

  const checkboxOf = (row) => row.querySelector('[role="checkbox"], input[type="checkbox"]');
  const isChecked = (box) => !!box && (box.getAttribute('aria-checked') === 'true' || box.checked === true);
  const selectionBar = () => [...document.querySelectorAll(SELECTION_BAR)].find(isShown) || null;
  const selecting = () => !!selectionBar();
  const buttonOf = (el) => el.closest('button, [role="button"]') || el;
  const isMutedRow = (row) => !!row.querySelector(MUTED_MARK) || withIcon(row, STRUCK_BELL).length > 0;

  async function enterSelection() {
    const slot = headerSlot();
    if (!slot?.menu) return false;
    press(buttonOf(slot.anchor));
    const option = await waitFor(() => menuEntry(icon => icon === 'ic-check-box'), MENU_TIMEOUT);
    if (!option) {
      closeMenu();
      return false;
    }
    await choose(option);
    if (await waitFor(selecting, MENU_TIMEOUT)) return true;
    // Entered but not recognized, it would get in the way of the fallback.
    closeMenu();
    return false;
  }

  // A tick on the box, or on the row when its box ignores the press.
  async function select(title, row) {
    if (isChecked(checkboxOf(row))) return 'done';
    for (const target of [checkboxOf(row), title].filter(Boolean)) {
      press(target);
      if (!checkboxOf(row)) {
        await sleep(SETTLE_MS);
        return 'done';
      }
      if (await waitFor(() => isChecked(checkboxOf(row)), 500)) return 'done';
    }
    throw new Error('case à cocher sans effet');
  }

  // A selection mixing muted and unmuted chats is only offered "Mute", hence
  // only the chats not yet in the wanted state are ticked.
  async function openSelectionOption(mute) {
    const bar = selectionBar();
    const icon = bar && withIcon(bar, MORE_ICON)[0];
    if (!icon) throw new Error('menu de la sélection introuvable');
    press(buttonOf(icon));
    const option = await waitFor(bellEntry, MENU_TIMEOUT);
    if (!option) {
      closeMenu();
      throw new Error('menu de la sélection vide');
    }
    if ((bellAction(iconOf(option), true) === 'mute') !== mute) {
      closeMenu();
      throw new Error(mute ? 'option de sourdine absente' : 'option de réactivation absente');
    }
    await choose(option);
  }

  async function unmuteSelection() {
    await openSelectionOption(false);
    const confirm = await waitFor(() => confirmButton() || (menusClosed() && 'closed'), SUBMENU_TIMEOUT);
    if (confirm && confirm !== 'closed') await choose(confirm);
    await settle();
  }

  async function muteSelection(duration) {
    await openSelectionOption(true);
    const choice = await waitFor(() => durationOption(duration), MENU_TIMEOUT);
    const confirm = choice && await waitFor(confirmButton, MENU_TIMEOUT);
    if (!confirm) {
      closeMenu();
      throw new Error('fenêtre de sourdine incomplète');
    }
    // The <label> itself, which passes the press on to its radio.
    press(choice);
    await sleep(SETTLE_MS);
    await choose(confirm);
    await settle();
  }

  async function leaveSelection() {
    if (!selecting()) return;
    closeMenu();
    if (await waitFor(() => !selecting(), 500)) return;
    const bar = selectionBar();
    const close = bar && withIcon(bar, 'ic-close')[0];
    if (close) press(buttonOf(close));
    await waitFor(() => !selecting(), 1000);
  }

  // Null when the selection can't be entered, so each chat is handled on its own.
  async function applyToAll(plan, mute, duration) {
    if (!(await enterSelection())) return null;
    try {
      const result = await sweep(plan, (title, row) => (isMutedRow(row) === mute ? 'already' : select(title, row)));
      if (result.done) await (mute ? muteSelection(duration) : unmuteSelection());
      return result;
    } finally {
      await leaveSelection();
    }
  }

  // Menus and dialogs are mounted when they open, so whatever WhatsApp adds
  // outside the chat list and the open chat meanwhile is made transparent
  // before it is painted, and given its opacity back once done. Events are
  // dispatched, not aimed with a pointer, so they still reach it.
  async function invisibly(task) {
    const hidden = new Map();
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE || hidden.has(node)) continue;
          if (node.closest(NOT_MENUS) || node.querySelector(NOT_MENUS)) continue;
          hidden.set(node, node.style.opacity);
          node.style.opacity = '0';
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      return await task();
    } finally {
      observer.disconnect();
      for (const [node, opacity] of hidden) node.style.opacity = opacity;
    }
  }

  function summary({ done, already, failed, missing }, mute) {
    const plural = (n) => (n > 1 ? 's' : '');
    const parts = [`${done} ${mute ? 'coupée' : 'réactivée'}${plural(done)}`];
    if (already) parts.push(`${already} déjà ${mute ? 'en sourdine' : `active${plural(already)}`}`);
    if (failed.length) parts.push(`échec : ${failed.join(', ')}`);
    if (missing.length) parts.push(`introuvable${plural(missing.length)} : ${missing.join(', ')}`);
    return parts.join(' · ');
  }

  // ---------------------------------------------------------------------------
  // UI: a mute icon next to the header's ⋮, opening a menu of its own
  // ---------------------------------------------------------------------------
  const Z = '2147483647';
  const FONT = 'font:400 14.5px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';
  const HOVER = 'rgba(255,255,255,0.08)';

  // Material's notifications_off.
  const BELL_OFF = 'M20 18.69L7.84 6.14 5.27 3.49 4 4.76l2.8 2.8v.01c-.52.99-.8 2.16-.8 3.42v5l-2 2v1h13.73l2 2'
    + 'L21 19.72l-1-1.03zM12 22c1.11 0 2-.89 2-2h-4c0 1.11.89 2 2 2zm6-7.32V11c0-3.08-1.64-5.64-4.5-6.32V4'
    + 'c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68c-.15.03-.29.08-.42.12-.1.03-.2.07-.3.11h-.01c-.01 0-.01 0-.02.01'
    + '-.23.09-.46.2-.68.31 0 0-.01 0-.01.01L18 14.68z';

  const BUTTON_STYLE = `all:unset; box-sizing:border-box; display:flex; align-items:center; justify-content:center;
    flex:none; width:40px; height:40px; border-radius:50%; cursor:pointer; color:inherit;`;
  // Only while the header can't be found, so the icon is never out of reach.
  const FLOATING_STYLE = `position:fixed; bottom:16px; left:76px; z-index:${Z}; background:#1d1f1f;
    color:#e9edef; box-shadow:0 4px 16px rgba(0,0,0,0.6);`;

  const button = document.createElement('div');
  button.id = 'wamute-button';
  button.setAttribute('role', 'button');
  button.title = 'Sourdine des discussions de travail';
  button.setAttribute('style', BUTTON_STYLE);
  const svgNS = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(svgNS, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('width', '24');
  icon.setAttribute('height', '24');
  icon.setAttribute('fill', 'currentColor');
  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', BELL_OFF);
  icon.append(path);
  button.append(icon);

  const menu = document.createElement('div');
  menu.id = 'wamute-menu';
  menu.setAttribute('style', `all:unset; box-sizing:border-box; position:fixed; z-index:${Z}; display:none;
    flex-direction:column; min-width:280px; max-width:360px; max-height:70vh; overflow-y:auto; padding:8px 0;
    border-radius:16px; background:#1d1f1f; border:1px solid rgba(255,255,255,0.1);
    box-shadow:0 8px 24px rgba(0,0,0,0.6); color:#e9edef; ${FONT}`);

  const status = document.createElement('div');
  status.setAttribute('style', 'all:unset; display:none; padding:8px 20px; font-size:13px; white-space:normal;');

  const ITEM_STYLE = `all:unset; box-sizing:border-box; display:flex; align-items:center; justify-content:space-between;
    gap:12px; padding:10px 20px; cursor:pointer; white-space:nowrap;`;

  function hoverable(el) {
    el.addEventListener('mouseenter', () => { el.style.background = HOVER; });
    el.addEventListener('mouseleave', () => { el.style.background = ''; });
    return el;
  }

  function menuItem(text, onClick, { checked = false, dimmed = false, detail = '' } = {}) {
    const item = hoverable(document.createElement('div'));
    item.setAttribute('role', 'button');
    item.setAttribute('style', ITEM_STYLE + (dimmed ? ' opacity:0.5;' : ''));
    const label = document.createElement('span');
    label.textContent = text;
    label.setAttribute('style', 'all:unset; overflow:hidden; text-overflow:ellipsis;');
    item.append(label);
    if (detail) {
      const note = document.createElement('span');
      note.textContent = detail;
      note.setAttribute('style', 'all:unset; margin-left:auto; font-size:12px; color:#8696a0;');
      item.append(note);
    }
    if (checked) {
      const mark = document.createElement('span');
      mark.textContent = '✓';
      mark.setAttribute('style', 'all:unset; color:#21c063;');
      item.append(mark);
    }
    item.addEventListener('click', onClick);
    return item;
  }

  function heading(text) {
    const el = document.createElement('div');
    el.textContent = text;
    el.setAttribute('style', 'all:unset; padding:8px 20px 4px; font-size:13px; color:#8696a0;');
    return el;
  }

  function separator() {
    const el = document.createElement('div');
    el.setAttribute('style', 'all:unset; display:block; height:1px; margin:6px 16px; background:rgba(255,255,255,0.1);');
    return el;
  }

  function chatEntry(chat) {
    const entry = menuItem(chat.name, () => {});
    entry.style.cursor = 'default';
    const remove = hoverable(document.createElement('span'));
    remove.textContent = '×';
    remove.title = 'Retirer de la liste';
    remove.setAttribute('style', 'all:unset; padding:0 6px; border-radius:50%; font-size:18px; color:#8696a0; cursor:pointer;');
    remove.addEventListener('click', () => {
      GM_setValue(CHATS_KEY, withoutChat(savedChats(), chat));
      render();
    });
    entry.append(remove);
    return entry;
  }

  // The menu has two views: the actions, and the picker that adds chats.
  let view = 'main';
  let running = false;
  let directory = null;
  let loading = false;

  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Rechercher une discussion';
  search.setAttribute('style', `all:unset; box-sizing:border-box; display:block; margin:4px 16px 8px; padding:8px 12px;
    border-radius:8px; background:#2e2f2f; color:#e9edef; ${FONT}`);
  search.addEventListener('input', renderResults);
  // WhatsApp's own shortcuts listen on the page and must not see the typing.
  for (const type of ['keydown', 'keypress', 'keyup']) search.addEventListener(type, (event) => event.stopPropagation());

  const results = document.createElement('div');
  results.setAttribute('style', 'all:unset; display:flex; flex-direction:column; max-height:50vh; overflow-y:auto;');

  // Rendering thousands of contacts would freeze the menu, and the search is
  // how one is reached past these.
  const PICKER_LIMIT = 200;

  function renderResults() {
    const query = normalizeName(search.value);
    const saved = savedChats();
    const chats = directory || [];
    const items = chats.filter(chat => !query || matchesQuery(chat.name, query)).slice(0, PICKER_LIMIT).map(chat =>
      menuItem(chat.name, () => toggle(chat), {
        checked: saved.some(s => sameChat(s, chat)),
        detail: chat.archived ? 'archivée' : chat.group ? 'groupe' : '',
      }));
    // A name typed by hand covers a chat the database or the screen missed.
    if (query && !chats.some(chat => chat.name.toLowerCase() === query.toLowerCase())) {
      items.push(menuItem(`Ajouter « ${query} »`, () => toggle({ id: null, name: query }),
        { checked: saved.some(s => sameChat(s, { id: null, name: query })) }));
    }
    if (!items.length) items.push(heading(loading ? 'Chargement…' : 'Aucune discussion trouvée'));
    results.replaceChildren(...items);
  }

  function toggle(chat) {
    const saved = savedChats();
    GM_setValue(CHATS_KEY, saved.some(s => sameChat(s, chat)) ? withoutChat(saved, chat) : withChat(saved, chat));
    renderResults();
  }

  async function openPicker() {
    view = 'picker';
    search.value = '';
    sources.textContent = '';
    loading = true;
    render();
    search.focus();
    const stored = await allChats() || [];
    const visible = visibleChats();
    directory = withVisible(stored, visible);
    // Tells which of the two sources came up empty when a chat is missing.
    sources.textContent = `${stored.length} lue${stored.length > 1 ? 's' : ''} dans WhatsApp · `
      + `${visible.length} à l'écran`;
    loading = false;
    if (view === 'picker') renderResults();
  }

  const sources = heading('');

  function render() {
    if (view === 'picker') {
      menu.replaceChildren(menuItem('← Retour', () => { view = 'main'; render(); }), search, results, sources, status);
      renderResults();
      return;
    }
    const chats = savedChats();
    const duration = savedDuration();
    const count = `${chats.length} discussion${chats.length > 1 ? 's' : ''}`;
    menu.replaceChildren(
      menuItem(`Couper ${count}`, () => run(true), { dimmed: running }),
      menuItem(`Réactiver ${count}`, () => run(false), { dimmed: running }),
      separator(),
      heading('Durée de la sourdine'),
      ...Object.entries(DURATIONS).map(([value, { label }]) => menuItem(label, () => {
        GM_setValue(DURATION_KEY, value);
        render();
      }, { checked: value === duration })),
      separator(),
      heading('Discussions'),
      ...chats.map(chatEntry),
      menuItem('+ Ajouter des discussions', openPicker),
      status,
    );
  }

  let statusTimer = null;
  function report(text, isError) {
    status.textContent = text;
    status.style.color = isError ? '#ff6b6b' : '#8696a0';
    status.style.display = 'block';
    button.title = text;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => {
      status.style.display = 'none';
      button.title = 'Sourdine des discussions de travail';
    }, isError ? 15000 : 5000);
  }

  async function run(mute) {
    if (running) return;
    let chats = savedChats();
    if (!chats.length) return report('Aucune discussion dans la liste.', true);
    running = true;
    render();
    report(mute ? 'Mise en sourdine…' : 'Réactivation…', false);
    try {
      const fresh = await allChats();
      if (fresh) {
        chats = renamed(chats, fresh);
        GM_setValue(CHATS_KEY, chats);
      }
      const plan = rowPlan(chats, fresh || []);
      const duration = savedDuration();
      let bulkError = '';
      const result = await invisibly(async () => {
        try {
          const all = await applyToAll(plan, mute, duration);
          if (all) return all;
        } catch (err) {
          bulkError = err.message;
          console.warn('[whatsapp-mute-chats] sélection multiple abandonnée :', err.message);
        }
        // Each chat's own menu acts on the selection while it is still on.
        if (selecting()) throw new Error(`sélection multiple bloquée${bulkError ? ` (${bulkError})` : ''}`);
        return sweep(plan, (title, row) => setMuted(title, row, mute, duration));
      });
      const note = bulkError ? ` · sélection multiple : ${bulkError}` : '';
      report(summary(result, mute) + note, result.failed.length > 0 || result.missing.length > 0);
    } catch (err) {
      report(err.message, true);
    } finally {
      running = false;
      if (menu.style.display !== 'none') render();
    }
  }

  function showMenu() {
    view = 'main';
    render();
    menu.style.display = 'flex';
    const rect = button.getBoundingClientRect();
    const below = rect.bottom + 6 + menu.offsetHeight <= innerHeight;
    menu.style.top = `${below ? rect.bottom + 6 : Math.max(8, rect.top - 6 - menu.offsetHeight)}px`;
    menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8))}px`;
  }

  function hideMenu() {
    menu.style.display = 'none';
  }

  hoverable(button);
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (menu.style.display === 'none') showMenu();
    else hideMenu();
  });

  // The sweep dispatches its own clicks and Escapes, which bubble up to the
  // document: only the user's own ones close the menu.
  document.addEventListener('mousedown', (event) => {
    if (event.isTrusted && !menu.contains(event.target) && !button.contains(event.target)) hideMenu();
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.isTrusted && event.key === 'Escape') hideMenu();
  }, true);

  // ---------------------------------------------------------------------------
  // Finding the header
  // ---------------------------------------------------------------------------
  // The chat header and the selection bar have a ⋮ of their own, hence the
  // new-chat button to tell the list's header apart.
  const NEW_CHAT = '[data-testid="new-chat-prefetch-wrapper"]';

  const inHeader = (el) => isShown(el) && !el.closest(NOT_MENUS) && !el.closest(SELECTION_BAR);

  function newChatButton() {
    return [...document.querySelectorAll(NEW_CHAT)].find(inHeader)
      || [...document.querySelectorAll('header')].flatMap(header => withIcon(header, 'ic-add')).find(inHeader);
  }

  function commonAncestor(a, b) {
    for (let el = a.parentElement; el; el = el.parentElement) if (el.contains(b)) return el;
    return null;
  }

  // Where the icon goes: right before the ⋮, among the header's buttons. The
  // anchor is that ⋮, or the new-chat button when no ⋮ was found.
  function headerSlot() {
    const newChat = newChatButton();
    const best = withIcon(document, MORE_ICON).filter(inHeader)
      .map(anchor => ({
        anchor,
        parent: newChat ? commonAncestor(anchor, newChat) : buttonOf(anchor).parentElement,
      }))
      .filter(slot => slot.parent)
      .reduce((found, slot) => (!found || found.parent.contains(slot.parent) ? slot : found), null);
    const slot = best || (newChat && { anchor: newChat, parent: buttonOf(newChat).parentElement });
    if (!slot?.parent) return null;
    let before = slot.anchor;
    while (before.parentElement !== slot.parent) before = before.parentElement;
    return { parent: slot.parent, before, anchor: slot.anchor, menu: !!best };
  }

  let floating = null;
  function setFloating(on) {
    if (floating === on) return;
    floating = on;
    button.setAttribute('style', BUTTON_STYLE + (on ? FLOATING_STYLE : ''));
  }

  // WhatsApp redraws its header on login, on reconnection and when a side
  // panel closes, so the icon is put back wherever it went missing.
  function mount() {
    const slot = headerSlot();
    if (slot) {
      if (button.parentElement !== slot.parent || button.nextElementSibling !== slot.before) {
        slot.parent.insertBefore(button, slot.before);
      }
      setFloating(false);
    } else if (!button.isConnected) {
      document.body.appendChild(button);
      setFloating(true);
    }
    if (!menu.isConnected) document.body.appendChild(menu);
  }

  mount();
  setInterval(mount, 1000);
})();
