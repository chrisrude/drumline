// not the port in drumline-worker/wrangler.toml, so that the tests don't meet a development server
const PORT = 8790;

/** @type {import('@playwright/test').PlaywrightTestConfig} */
const config = {
    webServer: {
        // the real server, with this client's build, and storage of its own that starts empty
        command: [
            'npm run build',
            'rm -rf test-results/worker-state',
            'cd ../drumline-worker',
            `npx wrangler dev --port ${PORT} --env-file test/e2e.vars --persist-to ../drumline-client/test-results/worker-state`
        ].join(' && '),
        port: PORT
    },
    testDir: 'tests',
    testMatch: /(.+\.)?(test|spec)\.[jt]s/
};

export default config;
