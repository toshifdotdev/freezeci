import js from '@eslint/js';
import tseslint from 'typescript-eslint';
export default [
  {
    ignores: [
      '**/dist/**',
      'apps/local-api/host.mjs',
      'apps/local-ui/.next/**',
      'apps/local-ui/out/**',
      'apps/local-ui/next-env.d.ts',
      '.m18/**',
      '**/node_modules/**',
      '.m0/**',
      '.local/**',
      'coverage/**',
      'test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: { parserOptions: { projectService: { allowDefaultProject: ['*.ts'] } } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
];
