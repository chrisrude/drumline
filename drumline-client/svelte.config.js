import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
    appDir: 'app',
    kit: {
        adapter: adapter({
            // pages: 'build',
            // assets: 'build',
            fallback: '/index.html'
            // precompress: false,
            // strict: true
        })
    },
    compilerOptions: {
        // silenced on purpose (see CLAUDE.md): this was `unused-export-let` before Svelte 5
        warningFilter: (warning) => warning.code !== 'export_let_unused'
    },
    preprocess: vitePreprocess()
};

export default config;
