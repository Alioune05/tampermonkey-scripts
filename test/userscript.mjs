// A userscript is one IIFE with no exports: there is nothing to import, and
// adding a build step to get one would mean the file installed in Tampermonkey
// is no longer the file under test. So lift the helpers out of the source text
// instead, and evaluate them with whatever the script manager would have
// provided injected as parameters.
//
// This only works for declarations sitting at the IIFE's own indentation (two
// spaces), which is where all the pure helpers live. It breaks loudly, not
// silently, if a name is renamed or moved.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const INDENT = '  ';

function readScript(file) {
  return readFileSync(join(repoRoot, file), 'utf8');
}

// Brace counting is not an option: these helpers contain string literals with
// unbalanced braces ('"videoDetails":{'). The closing brace at the declaration's
// own indentation is unambiguous in this style.
function extract(src, file, name) {
  for (const prefix of [`function ${name}(`, `async function ${name}(`, `const ${name} =`]) {
    const start = src.indexOf(`\n${INDENT}${prefix}`);
    if (start === -1) continue;
    const from = start + 1;
    if (prefix.startsWith('const')) {
      const end = src.indexOf(';\n', from);
      if (end === -1) throw new Error(`${file}: no end for const ${name}`);
      return src.slice(from, end + 1);
    }
    const end = src.indexOf(`\n${INDENT}}`, from);
    if (end === -1) throw new Error(`${file}: no closing brace for ${name}()`);
    return src.slice(from, end + 1 + INDENT.length + 1);
  }
  throw new Error(`${file}: no declaration found for ${name}`);
}

/**
 * Evaluate the named top-level declarations of a userscript in isolation.
 *
 * @param {string} file     userscript filename, relative to the repo root
 * @param {string[]} names  declarations to lift out, in any order
 * @param {object} injected values to expose to them (GM_* stubs, constants)
 * @returns {object} the lifted declarations, keyed by name
 */
export function load(file, names, injected = {}) {
  const src = readScript(file);
  const body = [
    "'use strict';",
    ...names.map(name => extract(src, file, name)),
    `return { ${names.join(', ')} };`,
  ].join('\n\n');

  const params = Object.keys(injected);
  return new Function(...params, body)(...params.map(key => injected[key]));
}

/** In-memory stand-in for the GM_*Value storage API. */
export function fakeStorage(initial = {}) {
  const values = { ...initial };
  return {
    values,
    GM_getValue: (key, fallback) => (key in values ? values[key] : fallback),
    GM_setValue: (key, value) => { values[key] = value; },
    GM_deleteValue: (key) => { delete values[key]; },
    GM_listValues: () => Object.keys(values),
  };
}
