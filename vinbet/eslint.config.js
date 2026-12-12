import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** Flat config (doc 02 § 3). Le CI échoue sur tout avertissement (`--max-warnings=0`). */
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/build/**',
      '**/dist/**',
      '**/.svelte-kit/**',
      '**/.wrangler/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      'brand/**',
      'themes/**',
      'docs/**',
      'apps/web/static/**',
      'apps/web/src/lib/assets/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  ...svelte.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['*.js', '*.mjs'] },
        extraFileExtensions: ['.svelte'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Pas de `any`, pas de @ts-ignore sans justification (doc 02 § 3).
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-ignore': 'allow-with-description', minimumDescriptionLength: 10 },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-confusing-void-expression': [
        'error',
        { ignoreArrowShorthand: true, ignoreVoidOperator: true },
      ],
      // Journalisation uniquement via lib/logger.ts.
      'no-console': 'error',
      // Requêtes SQL paramétrées uniquement : `sql.unsafe` est interdit hors migrations (doc 02 § 4).
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name='unsafe']",
          message:
            'sql.unsafe est interdit : utilisez les gabarits sql`…` paramétrés (doc 02 § 4).',
        },
      ],
    },
  },
  {
    files: ['**/*.svelte', '**/*.svelte.ts'],
    languageOptions: { parserOptions: { parser: tseslint.parser } },
  },
  {
    // Code exécuté dans le navigateur (SPA).
    files: ['apps/web/src/**/*.{ts,svelte}'],
    languageOptions: { globals: globals.browser },
  },
  {
    // Scripts Node (JS pur, sans projet TS) : pas de règles typées ; console et globals Node autorisés.
    files: ['**/*.js', '**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
    rules: { 'no-console': 'off' },
  },
  {
    // Les tests peuvent manipuler des valeurs volontairement invalides.
    files: ['**/*.test.ts', 'apps/api/test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
    },
  },
  {
    // Seul endroit autorisé à écrire sur la console.
    files: ['apps/api/src/lib/logger.ts'],
    rules: { 'no-console': 'off' },
  },
);
