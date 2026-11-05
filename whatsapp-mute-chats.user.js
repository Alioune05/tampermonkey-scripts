// ==UserScript==
// @name         WhatsApp Mute Chats
// @namespace    https://github.com/Alioune05/tampermonkey-scripts
// @version      1.2.0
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

  if (document.getElementById('wamute-bar')) return;

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------
  const CHATS_KEY = 'chats';
  const DURATION_KEY = 'duration';

  // Chats are known by the name the list shows, compared after this, so stray
  // spaces or another Unicode composition of an accent don't lose a chat.
  function normalizeName(name) {
    return (name || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  }

  function withChat(chats, name) {
    const normalized = normalizeName(name);
    return !normalized || chats.includes(normalized) ? chats : [...chats, normalized];
  }

  function withoutChat(chats, name) {
    const normalized = normalizeName(name);
    return chats.filter(chat => chat !== normalized);
  }

  // The mute dialog lists bare durations, the newer submenu prefixes them.
  const DURATIONS = {
    '8h': { label: '8 heures', pattern: /^(pendant |for )?8 (heures|hours)$/i },
    week: { label: '1 semaine', pattern: /^(pendant |for )?1 (semaine|week)$/i },
    always: { label: 'Toujours', pattern: /^(toujours|always)$/i },
  };

  function savedDuration() {
    const duration = GM_getValue(DURATION_KEY, '8h');
    return DURATIONS[duration] ? duration : '8h';
  }

  // ---------------------------------------------------------------------------
  // Muting one chat, through its right-click menu
  // ---------------------------------------------------------------------------
  // WhatsApp has no API a userscript can reach, so its own menu is clicked.
  // Which of these two the menu offers is also what tells a muted chat apart.
  const MUTE_LABEL = /^(mettre en sourdine|couper les notifications|mute)\b/i;
  const UNMUTE_LABEL = /^(réactiver|ne plus mettre en sourdine|unmute)\b/i;
  // The dialog's button, matched whole so the menu entry above never counts.
  const CONFIRM_LABEL = /^(mettre en sourdine|couper|mute|ok)$/i;

  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

  async function waitFor(find, timeout) {
    for (const end = Date.now() + timeout; ;) {
      const found = find();
      if (found || Date.now() >= end) return found || null;
      await sleep(100);
    }
  }

  const isShown = (el) => !!el && el.getClientRects().length > 0;

  // Menus and dialogs are drawn outside the chat list and the open chat, so a
  // group called "Toujours" or a message saying "Mute" is never clicked.
  function findByText(pattern) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const el = node.parentElement;
      if (!pattern.test(node.nodeValue.trim()) || !isShown(el)) continue;
      if (el.closest('#pane-side, #main, #wamute-bar')) continue;
      return el;
    }
    return null;
  }

  function menuOption() {
    return findByText(MUTE_LABEL) || findByText(UNMUTE_LABEL);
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
  const CONFIRM_TIMEOUT = 1000;
  const STEP_MS = 400;

  // Dispatched on the name, the deepest element of the row, so it bubbles
  // through whichever ancestor holds the handler.
  async function openMenu(title, row) {
    hover(title);
    mouse(title, ['contextmenu'], 2);
    const option = await waitFor(menuOption, MENU_TIMEOUT);
    if (option) return option;
    // The chevron a row shows on hover opens the same menu.
    const icon = await waitFor(() => row.querySelector('[data-icon*="down"]'), 1000);
    if (!icon) return null;
    press(icon.closest('button, [role="button"]') || icon.parentElement);
    return waitFor(menuOption, MENU_TIMEOUT);
  }

  // The duration is a submenu opened by hovering "Mute notifications", or a
  // dialog in older versions, opened by clicking it.
  async function openDurations(item, duration) {
    const find = () => findByText(DURATIONS[duration].pattern);
    hover(item);
    let choice = await waitFor(find, SUBMENU_TIMEOUT);
    if (!choice) {
      press(item);
      choice = await waitFor(find, MENU_TIMEOUT);
    }
    if (!choice) {
      item.focus?.();
      pressKey(item, 'ArrowRight', 39);
      choice = await waitFor(find, SUBMENU_TIMEOUT);
    }
    return choice;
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

  // Resolves to 'done', or 'already' when the chat was in that state.
  async function setMuted(title, row, mute, duration) {
    const option = await openMenu(title, row);
    if (!option) throw new Error('menu introuvable');
    if (UNMUTE_LABEL.test(option.textContent.trim()) === mute) {
      closeMenu();
      await sleep(STEP_MS);
      return 'already';
    }
    if (mute) {
      const choice = await openDurations(itemOf(option), duration);
      if (!choice) {
        closeMenu();
        throw new Error('durée introuvable');
      }
      await choose(choice);
      // Only the dialog version asks for a confirmation, the submenu does not.
      const confirm = await waitFor(() => findByText(CONFIRM_LABEL), CONFIRM_TIMEOUT);
      if (confirm) await choose(confirm);
    } else {
      await choose(option);
    }
    await sleep(STEP_MS);
    return 'done';
  }

  // ---------------------------------------------------------------------------
  // Going through the chat list
  // ---------------------------------------------------------------------------
  // The first titled span of a row is its name, the next one the last message.
  function chatRows() {
    const rows = [];
    for (const title of document.querySelectorAll('#pane-side span[title]')) {
      const row = title.closest('[role="listitem"], [role="row"]');
      if (row && !rows.some(r => r.row === row)) rows.push({ row, title, name: normalizeName(title.getAttribute('title')) });
    }
    return rows;
  }

  // The header drops emoji into <img>, the list keeps them in the title, so the
  // list's selected row is read first for a name that matches it later.
  function openChatName() {
    const selected = document.querySelector('#pane-side [aria-selected="true"] span[title]');
    if (selected) return normalizeName(selected.getAttribute('title'));
    const header = document.querySelector('#main header span[title]') || document.querySelector('#main header span[dir="auto"]');
    return normalizeName(header?.getAttribute('title') || header?.textContent);
  }

  const SCROLL_MS = 300;

  // The list only renders the rows on screen, so it is scrolled from the top
  // and each named chat is handled as it shows up, then put back where it was.
  async function sweep(names, mute, duration) {
    const pane = document.querySelector('#pane-side');
    if (!pane) throw new Error('liste des discussions introuvable');
    const left = new Set(names);
    const result = { done: 0, already: 0, failed: [] };
    const start = pane.scrollTop;
    pane.scrollTop = 0;
    await sleep(SCROLL_MS);
    try {
      for (;;) {
        for (const { row, title, name } of chatRows()) {
          if (!left.delete(name)) continue;
          try {
            result[await setMuted(title, row, mute, duration)]++;
          } catch (err) {
            result.failed.push(`${name} (${err.message})`);
          }
        }
        const before = pane.scrollTop;
        if (!left.size || before + pane.clientHeight >= pane.scrollHeight - 2) break;
        pane.scrollTop = before + Math.round(pane.clientHeight * 0.7);
        await sleep(SCROLL_MS);
        if (pane.scrollTop === before) break;
      }
    } finally {
      pane.scrollTop = start;
    }
    return { ...result, missing: [...left] };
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
          if (node.closest('#pane-side, #main, #wamute-bar') || node.querySelector('#pane-side, #main, #wamute-bar')) continue;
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
  // UI
  // ---------------------------------------------------------------------------
  const Z = '2147483647';
  const FONT = 'font:600 12px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;';
  const BUTTON = `all:unset; box-sizing:border-box; padding:6px 10px; border-radius:6px; cursor:pointer;
    white-space:nowrap; ${FONT}`;

  const bar = document.createElement('div');
  bar.id = 'wamute-bar';
  bar.setAttribute('style', `all:unset; box-sizing:border-box; position:fixed; bottom:16px; left:76px; z-index:${Z};
    display:flex; flex-direction:column; gap:8px; padding:8px; border-radius:10px; background:#111b21;
    border:1px solid #2a3942; box-shadow:0 4px 16px rgba(0,0,0,0.6); color:#e9edef; max-width:420px; ${FONT}`);

  const list = document.createElement('div');
  list.setAttribute('style', 'all:unset; display:none; flex-direction:column; gap:4px; max-height:240px; overflow-y:auto;');

  const addButton = document.createElement('button');
  addButton.textContent = '+ Ajouter la discussion ouverte';
  addButton.setAttribute('style', `${BUTTON} background:#202c33; color:#e9edef;`);

  const controls = document.createElement('div');
  controls.setAttribute('style', 'all:unset; display:flex; align-items:center; gap:6px;');

  const muteButton = document.createElement('button');
  muteButton.setAttribute('style', `${BUTTON} background:#00a884; color:#111b21;`);

  const unmuteButton = document.createElement('button');
  unmuteButton.textContent = 'Réactiver';
  unmuteButton.setAttribute('style', `${BUTTON} background:#202c33; color:#e9edef;`);

  const durationSelect = document.createElement('select');
  durationSelect.title = 'Durée de la sourdine';
  durationSelect.setAttribute('style', `all:unset; padding:6px; border-radius:6px; background:#202c33; color:#e9edef;
    cursor:pointer; ${FONT}`);
  for (const [value, { label }] of Object.entries(DURATIONS)) durationSelect.add(new Option(label, value));

  const listToggle = document.createElement('button');
  listToggle.textContent = 'Liste';
  listToggle.setAttribute('style', `${BUTTON} background:#202c33; color:#e9edef;`);

  const status = document.createElement('div');
  status.setAttribute('style', 'all:unset; display:none; font-weight:400; white-space:normal;');

  controls.append(muteButton, unmuteButton, durationSelect, listToggle);
  bar.append(list, status, controls);

  let statusTimer = null;
  function report(text, isError) {
    status.textContent = text;
    status.style.color = isError ? '#ff6b6b' : '#8696a0';
    status.style.display = 'block';
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { status.style.display = 'none'; }, isError ? 15000 : 5000);
  }

  function renderList() {
    const chats = GM_getValue(CHATS_KEY, []);
    muteButton.textContent = `Couper (${chats.length})`;
    list.replaceChildren(...chats.map(name => {
      const entry = document.createElement('div');
      entry.setAttribute('style', 'all:unset; display:flex; align-items:center; justify-content:space-between; gap:8px;');
      const text = document.createElement('span');
      text.textContent = name;
      text.setAttribute('style', 'all:unset; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;');
      const remove = document.createElement('button');
      remove.textContent = '×';
      remove.title = 'Retirer de la liste';
      remove.setAttribute('style', `${BUTTON} padding:0 6px; color:#8696a0;`);
      remove.addEventListener('click', () => {
        GM_setValue(CHATS_KEY, withoutChat(GM_getValue(CHATS_KEY, []), name));
        renderList();
      });
      entry.append(text, remove);
      return entry;
    }), addButton);
  }

  addButton.addEventListener('click', () => {
    const name = openChatName();
    if (!name) return report('Ouvre d\'abord une discussion.', true);
    GM_setValue(CHATS_KEY, withChat(GM_getValue(CHATS_KEY, []), name));
    renderList();
    report(`« ${name} » ajoutée.`, false);
  });

  listToggle.addEventListener('click', () => {
    list.style.display = list.style.display === 'none' ? 'flex' : 'none';
  });

  durationSelect.addEventListener('change', () => GM_setValue(DURATION_KEY, durationSelect.value));

  let running = false;
  async function run(mute) {
    if (running) return;
    const chats = GM_getValue(CHATS_KEY, []);
    if (!chats.length) return report('Aucune discussion dans la liste.', true);
    running = true;
    for (const button of [muteButton, unmuteButton]) button.style.opacity = '0.5';
    report(mute ? 'Mise en sourdine…' : 'Réactivation…', false);
    try {
      const result = await invisibly(() => sweep(chats, mute, savedDuration()));
      report(summary(result, mute), result.failed.length > 0 || result.missing.length > 0);
    } catch (err) {
      report(err.message, true);
    } finally {
      running = false;
      for (const button of [muteButton, unmuteButton]) button.style.opacity = '';
    }
  }

  muteButton.addEventListener('click', () => run(true));
  unmuteButton.addEventListener('click', () => run(false));

  // WhatsApp redraws its whole app on login and on reconnection.
  function paint() {
    if (!document.body.contains(bar)) document.body.appendChild(bar);
  }

  durationSelect.value = savedDuration();
  renderList();
  paint();
  setInterval(paint, 1000);
})();
