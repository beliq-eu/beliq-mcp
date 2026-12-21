import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import security from 'eslint-plugin-security'

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  security.configs.recommended,
  {
    // eslint-plugin-security. Its recommended set only warns; here every rule is an error,
    // so a finding fails `npm run lint`. A finding that is safe gets an inline
    // `eslint-disable-next-line` with its reason, never a baseline file.
    rules: {
      ...Object.fromEntries(
        Object.keys(security.rules).map((rule) => [`security/${rule}`, 'error']),
      ),
      // It flags every `object[key]` whose key is not a literal. TypeScript already checks
      // those keys against the object's type, so almost every finding would be noise.
      'security/detect-object-injection': 'off',
      // It flags every file read or write whose path is not a literal. In the rest of `src/`
      // every path is fixed or comes from the configuration of the person running the server,
      // except the key file of `src/admin/secrets.ts`, named by a key id from the API that must
      // match a UUID first. Tests, scripts and examples set their own paths or take them from
      // the person or workflow that runs them. So it is off there; the block below turns it on
      // for `src/tools/`, where a tool call names the path.
      'security/detect-non-literal-fs-filename': 'off',
    },
  },
  {
    // A tool call names the path that these tools read or write, so each file access in
    // `src/tools/` gives its reason inline.
    files: ['src/tools/**'],
    rules: { 'security/detect-non-literal-fs-filename': 'error' },
  },
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: globals.node,
      parserOptions: {
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
    },
  },
  {
    // The hard caps on size and complexity, each an error. Split a function or a file that goes
    // over one. Do not raise a value here, put an `eslint-disable` or an inline `/* eslint */`
    // config on one of these rules, or run ESLint's `--suppress-all` or `--suppress-rule`,
    // which would start an eslint-suppressions.json. Function length counts code lines only,
    // and file length counts every line.
    rules: {
      complexity: ['error', 25],
      'max-lines-per-function': [
        'error',
        { max: 150, skipBlankLines: true, skipComments: true },
      ],
      'max-depth': ['error', 4],
      'max-params': ['error', 6],
      'max-lines': ['error', 1000],
    },
  },
  {
    // A `describe` or `it` callback is a function, so in a test file the length cap would
    // measure a whole suite. Every other cap holds there, file length included.
    files: ['test/**', '**/*.test.{ts,mts,cts,js,mjs,cjs}'],
    rules: { 'max-lines-per-function': 'off' },
  },
)
