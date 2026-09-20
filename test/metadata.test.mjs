// The metadata block is what the script manager reads, and a mistake in it fails
// silently: a wrong branch in @updateURL means auto-update stops working and
// nothing ever says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'https://raw.githubusercontent.com/Alioune05/tampermonkey-scripts';
const BRANCH = 'main';

const scripts = readdirSync(repoRoot).filter(name => name.endsWith('.user.js')).sort();

function metadata(file) {
  const src = readFileSync(join(repoRoot, file), 'utf8');
  const block = src.match(/\/\/ ==UserScript==\r?\n([\s\S]*?)\/\/ ==\/UserScript==/);
  assert.ok(block, `${file}: no metadata block`);
  const keys = {};
  for (const line of block[1].split('\n')) {
    const match = line.match(/^\/\/ @(\S+)\s+(.*?)\s*$/);
    if (!match) continue;
    const [, key, value] = match;
    (keys[key] ??= []).push(value);
  }
  return keys;
}

test('every userscript is discovered', () => {
  assert.ok(scripts.length >= 4, `found only ${scripts.join(', ')}`);
});

for (const file of scripts) {
  test(`${file} declares the keys a script manager needs`, () => {
    const keys = metadata(file);
    for (const required of ['name', 'namespace', 'version', 'description', 'match', 'run-at']) {
      assert.ok(keys[required], `missing @${required}`);
    }
    assert.match(keys.version[0], /^\d+\.\d+\.\d+$/, 'version must be x.y.z');
  });

  test(`${file} auto-updates from the branch it lives on`, () => {
    const keys = metadata(file);
    for (const key of ['updateURL', 'downloadURL']) {
      assert.ok(keys[key], `missing @${key}`);
      assert.equal(
        keys[key][0],
        `${REPO}/${BRANCH}/${file}`,
        `@${key} must point at ${BRANCH} and at its own filename`,
      );
    }
  });

  test(`${file} declares every GM API it calls`, () => {
    const keys = metadata(file);
    const src = readFileSync(join(repoRoot, file), 'utf8');
    const granted = new Set(keys.grant ?? []);
    const used = new Set(src.match(/\bGM_[A-Za-z]+/g) ?? []);
    for (const api of used) {
      assert.ok(granted.has(api), `${api} is used but not granted`);
    }
  });
}

test('a remote request is matched by a @connect entry', () => {
  for (const file of scripts) {
    const keys = metadata(file);
    const src = readFileSync(join(repoRoot, file), 'utf8');
    if (!src.includes('GM_xmlhttpRequest')) continue;
    assert.ok(keys.connect?.length, `${file}: GM_xmlhttpRequest without @connect`);
  }
});
