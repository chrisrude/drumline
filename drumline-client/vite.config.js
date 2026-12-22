import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';

// Svelte compiler options, including the warning filter, live in svelte.config.js.
export default defineConfig({
    plugins: [sveltekit()],
    server: {
        // `npm run dev` in drumline-worker; the port is in its wrangler.toml
        proxy: { '/api': { target: 'http://localhost:8791', ws: true } }
    },
    test: {
        include: ['src/**/*.{test,spec}.{js,ts}']
    }
});
