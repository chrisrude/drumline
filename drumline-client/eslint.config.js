import { defineConfig } from 'eslint/config';
import prettier from 'eslint-config-prettier/flat';
import svelte from 'eslint-plugin-svelte';
import ts from 'typescript-eslint';
import svelteConfig from './svelte.config.js';

// Only typescript-eslint's and eslint-plugin-svelte's recommended rules, not
// eslint:recommended (see CLAUDE.md).
export default defineConfig(
    { ignores: ['build/', '.svelte-kit/', 'package/', 'test-results/', 'playwright-report/'] },
    ts.configs.recommended,
    svelte.configs.recommended,
    prettier,
    svelte.configs.prettier,
    {
        files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
        languageOptions: {
            parserOptions: {
                parser: ts.parser,
                extraFileExtensions: ['.svelte'],
                svelteConfig
            }
        },
        rules: {
            // `$: cond && fn()` is the legacy-syntax way to run fn when cond's inputs change.
            '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true }],
            // Adding keys changes how Svelte updates a list; the grid loops are by index and
            // rely on in-place updates (see CLAUDE.md on ClueGrid.svelte).
            'svelte/require-each-key': 'off',
            // Links go through svelte-spa-router's `use:link` (hash routes), not SvelteKit's
            // router, so SvelteKit's resolve() does not apply.
            'svelte/no-navigation-without-resolve': 'off'
        }
    },
    {
        rules: {
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }]
        }
    }
);
