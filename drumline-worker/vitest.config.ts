import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// the test's own values, whatever .dev.vars has
const vars = {
    SECRET_PUZZLE_ID_SALT: 'test salt',
    ADMIN_USER_UUIDS: '7c1dbb8e-4f8a-4a53-9b0e-0d3c5a1f2e10'
};

export default defineConfig({
    plugins: [
        cloudflareTest({
            wrangler: { configPath: './wrangler.toml' },
            miniflare: { bindings: vars }
        })
    ]
});
