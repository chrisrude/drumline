# CLAUDE.md

Notes for working in this repo. Keep this file current when the facts below change.

## What this is

drumline is a browser app for solving "marching band" variety crosswords (rows plus
concentric bands, no down clues) together with other people in real time.

It is three separate npm packages in one repo. It is **not** an npm workspace.

| Package           | What                                                       | Deployed to                                       |
| ----------------- | ---------------------------------------------------------- | ------------------------------------------------- |
| `drumline-lib`    | Shared TypeScript: puzzle parsing, grid geometry, game state, actions | Consumed by the other two via `file:../drumline-lib` |
| `drumline-server` | Express REST + `ws` WebSocket relay, Redis storage         | Railway (`railway.toml`, root `package.json`)     |
| `drumline-client` | SvelteKit 2 / Svelte 5 static SPA (legacy, non-runes syntax) | GitHub Pages at drumline.rudesoftware.net (`.github/workflows/pages.yml`, `static/CNAME`) |

The root `package.json` exists only for Railway: `postinstall` installs lib and server,
`build` builds both, `start` runs `drumline-server/dist/index.mjs`.
Railway is down and being dropped: the server is moving to a Cloudflare Worker with Durable
Objects, which will also serve the client, at drumline.rud3.net. See `HOSTING.md` for the
plan and its dev setup.

## Toolchain and gotchas

- **`./worktree-init` sets up a checkout**, and the VM's menu runs it in a new worktree. It
  runs `setup-env.sh`, which installs the exact Node in `.node-version` (with its npm) in
  `.venv` and each package's `node_modules`, then builds the lib and installs the test
  browser. After pulling a changed lockfile or `.node-version`, run `./setup-env.sh` again.
- Put that Node first in `PATH` for every command: `source .venv/bin/activate` (in the agent's
  Bash tool, in each call). The machine's own Node may be another version. CI uses
  `.node-version` too. `engines` is `node >=24`, `npm >=11`.
- npm **symlinks** `file:` dependencies, so `node_modules/@chrisrude/drumline-lib` in the
  server and client is a link to `../drumline-lib`.
- `@chrisrude/drumline-lib` is not published to npm. Both consumers depend on
  `file:../drumline-lib` and import from `dist/`, so **build the lib first** after any lib change:
  `cd drumline-lib && npm run build`.
- Import only from the package root `@chrisrude/drumline-lib`. Deep imports like
  `@chrisrude/drumline-lib/lib/...` break the client build. If something is needed, export it
  from `drumline-lib/index.ts`.
- Prettier: 4 spaces, single quotes, no trailing commas, width 100. All three packages are
  on Prettier 3.10; the client adds `prettier-plugin-svelte` 3. Run `npm run format` in the
  package you touched.
- ESLint 10 with flat config (`eslint.config.js` in each package), typescript-eslint 8 and,
  in the client, eslint-plugin-svelte 3. The configs use only typescript-eslint's (and
  eslint-plugin-svelte's) recommended rules, not `eslint:recommended`, so rules like
  `no-case-declarations` are off. Fall-through `switch` cases are used on purpose. The client
  config turns off `svelte/require-each-key` and `svelte/no-navigation-without-resolve` and
  allows `$: cond && fn()`; its comments say why.

## Verify a change

Run in this order, after `source .venv/bin/activate`. All of it is green as of December 2026 (Node 24.24, npm 11.21).

```sh
cd drumline-lib    && npm run lint && npx tsc --noEmit && npm test && npm run build
cd drumline-server && npm run lint && npx tsc --noEmit && npm run build
cd drumline-client && npm run lint && npm run check && npm run test:unit && npm run build && npx playwright test
```

- Automated tests: vitest in `drumline-lib/lib/*.test.js` and in
  `drumline-client/src/lib/network/networked_game_state.test.ts` (sync, with a fake WebSocket),
  and Playwright in `drumline-client/tests/` with the server mocked (its config runs
  `npm run build && npm run preview` itself). The server has none. `drumline-client/tests/*.input` are sample puzzle texts, not used by
  automated tests; only `puzzle-1.input` parses.
- The client's Svelte components use Svelte 4 syntax (`export let`, `$:`, `on:click`),
  compiled by Svelte 5 in legacy mode. `svelte-spa-router` is held at 4.x: 5.x needs runes.
- CI (`.github/workflows/ci.yml`) runs all of the above on pull requests and on `main`, on
  GitHub only: agent branches don't reach it before landing. The Pages workflow only builds the client (installing just lib
  and client) on pushes to `main` that touch `drumline-lib/**` or `drumline-client/**`.
- The server needs a Redis at `REDIS_URL` (default `redis://localhost:6379`) to start.
  `npm run dev` in the server runs rollup watch plus `node --watch`.
- Client dev: `npm run dev` (Vite on 5173). In dev it talks to `localhost:8080`; in prod
  to `drumline-server.rudesoftware.net` (`src/lib/stores/settings_store.ts`, hard-coded).

## Domain model

- **Puzzle text format** (parsed by `drumline-lib/lib/clue_parser.ts`): a `ROWS` header, then
  lines like `1 a clue text` / `b next clue`, with unlabeled lines appended to the previous
  clue; then a `BANDS` header with `A a clue` / `b clue`. Row count must equal
  `2 * bands + 1`, which is also the grid size. `Puzzle` keeps `original_text`, `row_clues`,
  `band_clues`, `size`.
- **Puzzle id** is SHA-512 of `original_text + SECRET_PUZZLE_ID_SALT`, rendered as roughly
  52 emoji (`drumline-server/src/emoji-encode`). Same text gives the same id. Ids appear in
  URLs and Redis keys `puzzle:<id>`. Changing the salt changes every id.
- **Solve id**: the client uses the puzzle id as the solve id (route `/puzzles/:size/:id`),
  so everyone opening a puzzle shares one solve.
- **User identity**: a v4 UUID generated in the browser and kept in localStorage
  (`drumline-uuid`) is the *private* id. It is sent in REST bodies, in the list URL, and in
  every WebSocket action. The server converts it to a v5 *public* UUID (`UserId` in lib)
  before echoing actions to other clients. Never log private ids; the client UI promises
  users that activity is not logged.
- **Grid geometry** (`drumline-lib/lib/cell_attributes.ts`, memoized by size): bands are
  numbered from the outside in and traversed clockwise from the top-left corner. Rows skip
  the center cell (`row_offset` is -1 there). `GridAttributes.num_bands` counts the center
  cell as a band; `GameState.band_answer_segments` does not.
- **Sync model**: `GameActions` (`set`, `clear`, `cursor`, `removeCursor`, `markSegment`,
  `clearSegment`, `joinPuzzle`, `leavePuzzle`) travel as JSON strings over the WebSocket.
  The server appends every non-cursor action to the Redis list `solve:<id>:actions` and
  assigns `change_count` as the list index when reading back. New actions from a client
  carry `change_count: -1`. On `joinPuzzle` with a known count the server backfills from
  `count + 1`, then sends the other clients' last cursor positions. Cursor actions are held
  in memory only.
- **Client state** (`drumline-client/src/lib/network/networked_game_state.ts`): keeps the
  server-confirmed `GameState` plus a `_pending_actions` list, re-applies pending actions on
  top of each server update, and matches echoes against pending actions with
  `areActionsEqual` (where `change_count` -1 matches anything). It checks `isActionInBounds`
  before sending, because an action that the server drops is never echoed and would stay
  first in `_pending_actions` for good. It persists
  `{game_state_json, pending_actions, server_update_count}` to localStorage under
  `drumline-game-state-<id>`. A `change_count` gap drops the local copy and rejoins from the
  start on a new connection (`_resync`).
- **Server env**: `PORT`, `REDIS_URL`, `CORS_ALLOW_URL`, `SECRET_PUZZLE_ID_SALT`,
  `ADMIN_USER_UUIDS` (comma/space separated private ids that may list all puzzles).
  Defaults live in `drumline-server/src/secrets.ts`.

## Code conventions

- Files use `export { ... }` / `export type { ... }` at the top, then definitions below.
- `snake_case` for functions and fields in lib and server; Svelte components mix camelCase.
- Action constructors in `lib/game_actions.ts` return `user_id: ''` and `change_count: -1`;
  `NetworkedGameState` fills in the user id before sending.
- `ClueGrid.svelte` contains expressions like `(!gameState || gameState)` and
  `isDragging = false; isDragging = true`. They exist only to force Svelte re-renders after
  in-place mutation of `GameState`. Do not "simplify" them away without replacing the
  reactivity they provide.
- `svelte.config.js` silences the `export_let_unused` Svelte warning on purpose
  (`compilerOptions.warningFilter`). Keep Svelte options there: options passed to
  `sveltekit()` in `vite.config.js` make it ignore `svelte.config.js`.
