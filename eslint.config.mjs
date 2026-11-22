import js from '@eslint/js';
import globals from 'globals';

// Userscripts are plain scripts wrapped in an IIFE, not modules, and they run
// against the APIs the script manager grants them.
const userscriptGlobals = {
  GM_getValue: 'readonly',
  GM_setValue: 'readonly',
  GM_deleteValue: 'readonly',
  GM_listValues: 'readonly',
  GM_addValueChangeListener: 'readonly',
  GM_xmlhttpRequest: 'readonly',
  GM_openInTab: 'readonly',
  GM_addElement: 'readonly',
  GM_info: 'readonly',
  unsafeWindow: 'readonly',
};

export default [
  {
    ignores: ['node_modules/'],
  },
  {
    files: ['*.user.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: { ...globals.browser, ...userscriptGlobals },
    },
    rules: {
      ...js.configs.recommended.rules,
      // `catch (_)` is the house style for a failure that is deliberately
      // swallowed, and the empty body is the point.
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { caughtErrorsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-var': 'error',
      'prefer-const': 'error',
      curly: ['error', 'multi-line'],
    },
  },
  {
    files: ['test/**/*.mjs', 'eslint.config.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: globals.nodeBuiltin,
    },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': ['error', { caughtErrorsIgnorePattern: '^_' }],
    },
  },
];
