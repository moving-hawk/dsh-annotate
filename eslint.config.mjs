/**
 * ESLint flat config for dsh-annotate.
 *
 * The browser bundle is not authored as one file: `scripts/build.mjs`
 * concatenates the `src/*.js` fragments into a single module factory. That
 * shapes the layers below:
 *
 * - Layer A lints each fragment as a classic script. Top-level declarations are
 *   globals shared with the other fragments, so cross-file `no-undef` is off and
 *   `no-unused-vars` only inspects function-local variables/arguments.
 * - Layer B lints the generated `lib/client.js`, where the whole concatenation
 *   is one real scope again. This is the layer that can prove no identifier is
 *   undefined, no `var` is declared twice, and no function/`const` is assigned.
 * - Layers C and D cover the Node ESM tooling and the test suite.
 */
import js from '@eslint/js';
import globals from 'globals';

/** Rules shared by every layer. `smart` keeps deliberate `x == null` checks. */
const SHARED_RULES = {
  eqeqeq: ['error', 'smart'],
};

const UNUSED_VARS = (extra = {}) => [
  'error',
  {
    argsIgnorePattern: '^_',
    varsIgnorePattern: '^_',
    caughtErrors: 'none',
    ...extra,
  },
];

export default [
  {
    ignores: ['node_modules/**', '.screenshots/**', '.backup/**', 'test/fixtures/**'],
  },
  // Layer A: the browser fragments, one shared global script scope at build
  // time. Cross-file undef/redeclare is Layer B's job.
  {
    files: ['src/**/*.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...SHARED_RULES,
      'no-undef': 'off',
      'no-redeclare': 'error',
      'no-shadow': 'error',
      'no-unreachable': 'error',
      'no-dupe-keys': 'error',
      'no-unexpected-multiline': 'error',
      // Top-level declarations are globals consumed by sibling fragments; only
      // function-local leftovers are meaningful here.
      'no-unused-vars': UNUSED_VARS({ vars: 'local' }),
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  // Layer B: the generated bundle. This is the real "all fragments together"
  // check: undefined names, duplicate declarations, unreachable code and
  // accidental assignment to functions/consts must not survive the build.
  {
    files: ['lib/client.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.browser },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...SHARED_RULES,
      'no-undef': 'error',
      'no-redeclare': 'error',
      'no-unreachable': 'error',
      'no-unexpected-multiline': 'error',
      'no-dupe-keys': 'error',
      'no-const-assign': 'error',
      'no-func-assign': 'error',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': UNUSED_VARS(),
    },
  },
  // Layer C: Node ESM — plugin entry, build/install tooling and this config.
  {
    files: ['index.mjs', 'scripts/**/*.mjs', 'eslint.config.mjs'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...SHARED_RULES,
      'prefer-const': 'error',
      'no-shadow': 'error',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': UNUSED_VARS(),
    },
  },
  // Layer D: the Node test suite mounts a minimal browser DOM around the
  // bundle, so both global sets are legitimate.
  {
    files: ['test/**/*.mjs'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...SHARED_RULES,
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': UNUSED_VARS(),
    },
  },
];
