import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import { packageBoundary } from './eslint/packageBoundary.js';

export default tseslint.config(
  { ignores: ['dist', 'coverage', 'test-results', 'playwright-report'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'package-boundary': packageBoundary,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Applies only to the files that will become the shared provider package (eslint/packageBoundary.js).
      'package-boundary/imports': 'error',
      'package-boundary/package-tests': 'error',
      'package-boundary/kid-imports': 'error',
    },
  },
  {
    // Playwright tests run in Node and drive a browser.
    files: ['e2e/**/*.ts', 'playwright.config.ts'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      'react-hooks/rules-of-hooks': 'off',
    },
  },
);
