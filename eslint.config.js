import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

const NATIVE_DIALOG =
  'On the macOS desktop app the WebView answers confirm / alert / prompt at once without showing anything (#234). Ask with ask() from src/lib/ui/ask, or show the message in the app.';

export default tseslint.config(
  { ignores: ['dist', 'dev-dist', 'node_modules', 'public/ohif', '.cache', 'public/coi-serviceworker.min.js', '.claude', 'src-tauri/target', 'video'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.worker },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // #184: a spread call overflows the stack on a long array; use minOf / maxOf from src/lib/stats/extent.ts.
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='Math'][callee.property.name=/^(min|max)$/] > SpreadElement",
          message: 'Math.min / Math.max with a spread overflows the stack on a long array. Use minOf / maxOf from src/lib/stats/extent.',
        },
      ],
      // #234: the macOS desktop app's WebView answers these at once without showing anything.
      'no-restricted-globals': ['error', ...['confirm', 'alert', 'prompt'].map((name) => ({ name, message: NATIVE_DIALOG }))],
      'no-restricted-properties': [
        'error',
        ...['window', 'globalThis', 'self'].flatMap((object) =>
          ['confirm', 'alert', 'prompt'].map((property) => ({ object, property, message: NATIVE_DIALOG }))
        ),
      ],
    },
  }
);
