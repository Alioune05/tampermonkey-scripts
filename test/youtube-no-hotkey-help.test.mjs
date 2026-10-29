import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './userscript.mjs';

const { suppressHelp } = load('youtube-no-hotkey-help.user.js', ['suppressHelp']);

function paperDialog(opened) {
  return {
    opened,
    closed: 0,
    close() { this.opened = false; this.closed++; },
  };
}

const rendererIn = host => ({ style: {}, closest: () => host });

test('an open help dialog is closed through its paper dialog', () => {
  const host = paperDialog(true);
  const renderer = rendererIn(host);
  assert.equal(suppressHelp(renderer), host);
  assert.equal(host.opened, false);
  assert.equal(host.closed, 1);
  assert.equal(renderer.style.display, undefined);
});

test('a dialog that is already closed is left alone', () => {
  const host = paperDialog(false);
  suppressHelp(rendererIn(host));
  assert.equal(host.closed, 0);
});

test('without a paper dialog around it, the renderer is hidden', () => {
  const renderer = rendererIn(null);
  assert.equal(suppressHelp(renderer), null);
  assert.equal(renderer.style.display, 'none');
});
