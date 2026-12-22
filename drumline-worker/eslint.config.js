import { defineConfig } from 'eslint/config';
import prettier from 'eslint-config-prettier/flat';
import ts from 'typescript-eslint';

// Only typescript-eslint's recommended rules, not eslint:recommended (see CLAUDE.md).
export default defineConfig({ ignores: ['.wrangler/'] }, ts.configs.recommended, prettier, {
    rules: {
        '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }]
    }
});
