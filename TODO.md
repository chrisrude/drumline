# TODO

Improvements noted during the September 2026 code review, roughly in priority order.
Items that were small and safe were fixed directly in that review; these are the rest.
Later additions are noted with their date.

## [ME] After the December 2026 toolchain branch lands

- [ ] [ME] Watch the Pages workflow run on `main`: the client has not built there since the
      September dependabot merge (#5), so this is the first deploy since then. Check that
      drumline.rudesoftware.net loads and a puzzle can be solved.
- [ ] [ME] Choose the server's new host. The Railway deploy is down (hosting changes there),
      and Railway is being dropped. Options under discussion (Dec 2026): Cloudflare Workers +
      Durable Objects (with or without Upstash Redis), self-hosted Node + Redis in Docker,
      or Cloudflare Containers + Upstash. Decide before the Node 24 item below; the choice
      may set the server's runtime. `railway.toml` and the root `package.json` exist only
      for Railway. Settled so far: no existing puzzles or solves need migrating, and the
      client could be served by the same Worker instead of Pages. Leaning toward Workers +
      Durable Objects without Redis; workerd (Apache-2.0) can self-host the same code later
      if only Durable Objects with SQLite storage are used (not KV/D1/Queues, which workerd
      marks experimental).
- [ ] [ME] Confirm GitHub's alert for CVE-2026-137197 (cross-spawn) closes, and dismiss or
      review what is left (SvelteKit 2 and ESLint 8 dev-only advisories, see Tooling).

## Correctness and security

- [ ] **Anyone can take ownership of a puzzle.** `savePuzzle` uses `hSet` for
      `author_uuid`, so re-posting the same clue text from a different user overwrites the
      author and lets that user delete it. Use `hSetNX` for the author field (or key puzzles
      by author) and decide what a second "create" of an existing puzzle should return.
- [ ] **Client sync breaks permanently on a `change_count` gap.** `_on_server_data` throws
      if `server_update_count + 1 !== action.change_count`. Instead, drop local state and
      re-join with `change_count: -1` to resync.
- [ ] **Validate action bounds on the server** before storing/echoing: `row`/`col` inside
      the grid, `index` inside the row/band count, segment indices inside the group. An
      out-of-range action from one client currently throws inside every other client's
      `apply()`.
- [ ] (Dec 2026) **The server echoes actions it did not store.** `add_solve_action` skips
      any action whose `change_count` is not -1, but `on_puzzle_action_message` echoes it to
      every client anyway, with the client's `change_count`. One client can make others
      apply unstored changes, or send a large `change_count` to hit the gap throw above and
      stop sync for everyone in the solve. Reject such actions instead of echoing them.
- [ ] (Dec 2026) **Live echoes carry `change_count: -1`.** The server stores the action
      (`rPush` returns the new length) but echoes the action as received, so clients only
      advance `_server_update_count` from backfill. Every reconnect re-sends the whole solve
      since the last join. Set `change_count` to the list index before echoing; check the
      ordering of concurrent `rPush` + send first.
- [ ] **WebSocket hardening**: set `maxPayload` on `WebSocketServer`, rate-limit messages
      per connection (there is a `todo` in `echo.ts`), and cap `input_text` size on
      `POST /puzzles`.
- [ ] **Private id in a GET URL**: `GET /puzzles/list/:user_uuid` puts the private uuid in
      request logs. Move it to a header or POST body (noted as `todo` in `puzzle-crud.ts`).
- [ ] `GameState.applyGridAction` and `getAnswerSegments` do not bounds-check the incoming
      coordinates on the client side either; a bad stored action in localStorage makes
      the page throw on load.
- [ ] Deleting a puzzle leaves `solve:<id>:actions` behind, and solves never expire
      (`drumline-server/cron/todo` mentions this). Add TTLs or a cleanup job.
- [ ] `list_puzzles` uses Redis `KEYS puzzle:*` plus one round trip per key. Keep a set
      of puzzle ids per author (and a global set for admins) or use `SCAN`.
- [ ] CORS allows `localhost:5173` and `localhost:4173` in production.

## Product / design gaps

- [ ] Solve id equals puzzle id, so there is exactly one shared solve per puzzle. The
      protocol already carries a separate `solve_id`; add a way to start a private solve.
- [ ] `is_solved` means "every non-center cell is filled", not "correct". Confetti fires
      on a full grid. Either rename it or add an answer key / checking mode.
- [ ] Touch support: answer selection by dragging is mouse-only (`answer_select.ts` has a
      `TODO: ipad dragging`), and the layout assumes a landscape viewport (`50vw`/`90vh`).
- [ ] `PuzzleView` shows "WHOOPS NO PUZZLE" when the route params are missing, and the
      clue lists show "Loading..." forever if the puzzle can't be found. Add real
      loading/error states and a way back to `/`.
- [ ] `PuzzleListInfo.your_puzzle` is always `false` for locally cached puzzles; the recent
      list is never pruned; per-solve localStorage entries are never cleaned up.
- [ ] Puzzle ids are ~52 emoji, which makes for very long URLs. Consider truncating the
      hash (collision risk is negligible at 128 bits) if URL length matters.
- [ ] Clue list: no way to mark clues done (`ClueList.svelte` has `class:clueDone={false}`
      and a TODO).
- [ ] (Dec 2026) The "mark as answer" / "unmark answer" buttons do not update when only the
      row/band mode changes (space or the "select row/band" buttons): their `disabled`
      expressions depend on `cursorLocation` and `gameState` but not on the mode. Seen as
      "unmark" staying disabled on a marked answer until the cursor moves. Same on the old
      Svelte 4 build.

## Code health

- [ ] Replace the reactivity hacks in `ClueGrid.svelte` (`(!gameState || gameState)`,
      `isDragging = false; isDragging = true`) with an explicit version counter or
      immutable state updates.
- [ ] Dead code: `drumline-lib/lib/solver.ts` (`Solver`, `CursorType`) is unused;
      `AsyncSolveStore` in `echo.ts` is unused and does not match `SolveRedisClient`;
      `SolveRedisClient.connect/disconnect` are unused; `solveHmac` in `crypto.ts` is unused;
      `ConnectionInfo` only exists to build two URLs.
- [ ] `puzzleHmac` is a salted hash, not an HMAC. Rename, or use `crypto.createHmac`.
- [ ] `NetworkedGameState` has a comment saying it "probably shouldn't exist" and should be
      folded into a `SolveClient`. Agreed: it mixes transport, persistence and game state.
- [ ] Client server URLs are hard-coded in `settings_store.ts`; move to `VITE_*` env vars.
- [x] `svelte.config.js` imports `svelte-preprocess`, which is only present transitively.
      Add it to `devDependencies`. `@sveltejs/adapter-auto` and `@types/cookie` are unused.
      (Dec 2026: replaced by `vitePreprocess`; unused packages removed.)
- [x] Root `.prettierrc` sets `pluginSearchDirs`, a Prettier 2 option; lib/server are on
      Prettier 3. Move the client to Prettier 3 + `prettier-plugin-svelte` 3 and share one
      config. (Dec 2026: all three on Prettier 3.10. The four `.prettierrc` files are still
      separate copies of the same settings.)
- [ ] The `.vscode/settings.json` cSpell list still contains `REDISUSER`/`REDISPASSWORD`,
      which are no longer read.

## Tests and CI

- [ ] Add a CI workflow that runs lib tests, `eslint`, `tsc`, and `svelte-check` on pull
      requests. Nothing runs them today.
- [ ] Unit tests are missing for the parts that matter most: `cell_attributes`
      (band/row traversal, corners, center handling), `AnswerSegments` overlap logic,
      `stringToAction`/`areActionsEqual` round-trips, `clue_parser` edge cases (blank lines,
      continuation lines, wrong row count), client `cursor.ts` and `word_grouping.ts`.
- [ ] Server: an integration test around `EchoServer` + `SolveRedisClient` using an
      in-memory store or `redis-memory-server`.
- [ ] The Playwright test only checks the landing page heading.
- [x] The Pages workflow runs the root `npm ci`, whose `postinstall` also installs the
      server. Install only `drumline-lib` there. (Dec 2026.)
- [ ] (Dec 2026) `drumline-client/tests/puzzle-37.input` and `puzzle-66.input` do not parse
      (no `ROWS` header: "No rowClues found"); only `puzzle-1.input` is a valid puzzle.
- [ ] (Dec 2026) The September dependabot PR (#5) grouped security fixes with major bumps
      (kit 1 -> 2, vite 4 -> 8) and broke the client install, and nothing caught it. With
      the CI item above, also consider a dependabot `ignore` for `version-update:semver-major`
      so majors come as their own PRs.

## Tooling

- [x] Node 18 reached end of life in April 2025. Move `.nvmrc`/`engines` to Node 22, drop
      the `<19` cap, and regenerate the three lockfiles with a current npm (note that npm 9+
      copies `file:` deps rather than symlinking them; consider making the repo an npm
      workspace so the lib is linked properly). (Dec 2026: done. npm 10 links `file:` deps
      again, since `install-links` defaults to false from npm 9.4, so no workspace needed.)
- [x] The lib `test:unit` script starts vitest in watch mode; use `vitest run` for CI.
      (Dec 2026; the server's too.)
- [ ] (Dec 2026) Node 22 leaves LTS support in April 2027. Plan the move to Node 24, after
      the hosting decision above.
- [ ] (Dec 2026) ESLint 8 is end of life, and its dependency chain (and typescript-eslint 6)
      is most of what `npm audit` still reports, dev-only. Move all three packages to
      ESLint 9+ flat config, typescript-eslint 8, eslint-plugin-svelte 3.
- [ ] (Dec 2026; decided to stay on Kit 2 for now) SvelteKit 2 has advisories fixed only in SvelteKit 3 (enhanced forms,
      remote functions, prerendered `cache-control`). None of those features are used by
      this static SPA, but scanners will keep flagging them. Kit 3 needs TypeScript 6,
      moves config into the Vite plugin and renames `$lib` to `#lib`
      (`npx sv migrate sveltekit-3`).
- [ ] (Dec 2026) The client runs on Svelte 5 in legacy (Svelte 4 syntax) mode. Migrating to
      runes would allow `svelte-spa-router` 5 (which drops the `params` store) and is the
      natural way to replace the `ClueGrid.svelte` reactivity hacks (see Code health).
- [ ] Add a root README with setup steps (currently only `CLAUDE.md` documents this).
