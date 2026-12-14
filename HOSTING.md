# Hosting transition plan

Status: plan, December 2026. Nothing here is built yet. The server's Railway deploy is
down, and Railway is being dropped.

## Decision

Run everything as **one Cloudflare Worker with Durable Objects**, and no Redis:

- The Worker serves the built client as static assets, the REST API under `/api/`, and
  WebSocket upgrades.
- One Durable Object per solve holds that solve's WebSockets, cursors and action log.
- One Durable Object holds the puzzles.

Why, for a rarely used site where security and low maintenance matter more than
throughput:

- **Nothing to patch on a server.** There is no OS, Node, Express, `ws` or Redis to keep up
  to date, and no Redis credentials. (The December 2026 toolchain pass found a critical
  advisory in the Express stack that had sat unpatched.)
- **It costs nothing when idle.** Durable Objects with SQLite storage are on the Workers
  Free plan. With the WebSocket hibernation API, an idle solve isn't billed and wakes in
  milliseconds.
- **One deploy, one origin.** Serving the client from the same Worker removes CORS, the
  GitHub Pages workflow and the server URL hard-coded in `settings_store.ts`.
- **An exit path.** [workerd](https://github.com/cloudflare/workerd), Cloudflare's runtime,
  is open source (Apache-2.0) and lists Durable Objects with SQLite storage as supported.
  The same code can run self-hosted later (see below).

The alternatives considered, and why not:

- **Workers + Upstash Redis.** A plain Worker can't send to other clients' sockets, so
  fan-out needs Durable Objects anyway. Once they are in, Redis adds nothing but a second
  vendor and a credential.
- **Self-hosted Node + Redis in Docker.** No code changes, but we'd own patching a
  long-running, internet-facing process, plus TLS, exposure and uptime.
- **Cloudflare Containers + Upstash.** Needs the paid plan, has 1–3 s cold starts after
  sleeping, still needs the Node image patched, and adds two vendors.

No existing puzzles or solves need to be migrated: the new store starts empty.

## Target design

```
drumline-worker/            new package, replaces drumline-server
  src/index.ts              Worker: routes /api/* and WebSocket upgrades; everything else
                            is served from the static assets (the client build)
  src/solve_room.ts         Durable Object, one per solve id
  src/puzzle_store.ts       Durable Object, a single instance
  wrangler.jsonc            assets dir = ../drumline-client/build, DO bindings, migrations
```

- **`SolveRoom`** (`idFromName(solve_id)`) accepts WebSockets with `ctx.acceptWebSocket()`,
  so it can hibernate. The user id and cursor for each socket live in the socket's
  serialized attachment, so they survive hibernation. Actions go into a SQLite table whose
  autoincrement id is the `change_count`, assigned before the action is echoed.
  `joinPuzzle` backfills from that table.
- **`PuzzleStore`** has a single SQLite table:
  `puzzles(id, author_private_uuid, text, created)`. Listing by author is an indexed
  query, which replaces `KEYS puzzle:*`.
  Deleting a puzzle also tells its `SolveRoom` to `deleteAll()`.
- **`drumline-lib` is used unchanged**, and the wire protocol (`GameActions` as JSON
  strings) stays the same. The client changes only its base URLs, to relative ones.
- **Secrets** (`SECRET_PUZZLE_ID_SALT`, `ADMIN_USER_UUIDS`) are set with
  `wrangler secret put`, and locally in `.dev.vars` (gitignored).
- **Routing:** `run_worker_first: ["/api/*"]`, and
  `not_found_handling: "single-page-application"` for the client (its routes are hash-based, so this rarely
  matters).
- Use only Workers and Durable Objects with SQLite: no KV, D1 or Queues, which workerd
  marks experimental. That keeps the self-host path open.

### TODO.md server items the rewrite should absorb

These are in code being replaced, so do them in the new code, not in `drumline-server`:

- puzzle ownership: the author is set once, on insert;
- validating action bounds;
- rejecting actions with a client-supplied `change_count` instead of echoing them unstored;
- live echoes carrying the real `change_count`;
- a cap on WebSocket message size, and a per-socket rate limit;
- the private uuid out of the list URL (`POST /api/puzzles/list` with a JSON body);
- cleanup of a deleted puzzle's solve;
- no `KEYS` scan;
- no localhost CORS origins, and no CORS at all, since everything is same-origin.

The fresh start is also the time to decide whether to shorten the ~52-emoji puzzle ids
(TODO.md, Product), since there are no old URLs to keep.

## Development environment (no Docker)

Everything runs from npm packages; there is no Redis and no container.

- **`npx wrangler dev`** in `drumline-worker` runs the Worker and its Durable Objects in a
  local workerd process, with SQLite state on disk in `.wrangler/state/` (gitignored;
  delete it to reset). It needs no Cloudflare account. wrangler requires Node ≥ 22.19,
  which `.nvmrc` already satisfies.
- **The client** keeps `npm run dev` (Vite with hot reload), with a Vite proxy that sends
  `/api` (including WebSocket upgrades) to wrangler's port 8787. Or build the client once
  and let `wrangler dev` serve it, just as production does.
- **Tests:** `@cloudflare/vitest-pool-workers` runs vitest inside workerd with real Durable
  Objects. That covers the "server integration test" item in TODO.md without
  `redis-memory-server`. It currently needs vitest 4, so the worker package pins vitest 4
  while the others are on 5. A Playwright two-browser test can then run against
  `wrangler dev` in CI, since it needs no services.

### Self-hosting later, also without Docker

The `workerd` npm package ships a prebuilt binary (Linux x64/arm64, macOS, Windows).
`npx workerd serve config.capnp` with Durable Object storage on local disk runs the same
code as a single process, for example under a systemd unit behind a Cloudflare Tunnel or a
TLS reverse proxy. You'd then own backups of the state directory. workerd's multi-node
clustering over an S3/R2 bucket is experimental and not needed at this scale. workerd's
README says it is "not a hardened sandbox"; that's fine for running our own code. Serving
the client's static files there still needs checking: a disk service in the workerd config,
or the reverse proxy.

## Steps

1. **Prototype** `drumline-worker` alongside `drumline-server`: Worker, both Durable
   Objects, client served from assets, relative URLs in the client. Check it with
   `wrangler dev` and the two-browser checks used in December 2026.
2. **Tests**: vitest-pool-workers tests for `SolveRoom` (join, backfill, echo order,
   `change_count`, rejecting bad actions) and `PuzzleStore`; a Playwright e2e test against
   `wrangler dev`; a CI workflow running them.
3. **[ME] Cloudflare setup**: a Workers account. Is `rudesoftware.net` DNS on Cloudflare?
   A Worker custom domain needs the zone there; otherwise use the `*.workers.dev`
   hostname or move the zone. Then `wrangler secret put` for the salt and admin ids.
4. **Deploy**: `wrangler deploy` by hand first; later, a GitHub Actions deploy on `main`
   with a scoped API token, if wanted.
5. **Cut over**: point `drumline.rudesoftware.net` at the Worker; retire
   `drumline-server.rudesoftware.net`, the GitHub Pages site and `static/CNAME`.
6. **Remove**: `drumline-server/`, `railway.toml`, the root `package.json`/lockfile (they
   exist only for Railway), the Pages workflow, and the Railway notes in CLAUDE.md.

## Open questions

- Is `rudesoftware.net` on Cloudflare DNS (step 3)?
- Deploy by hand, or from CI?
- The Workers Free plan has daily request limits, and WebSocket messages count toward
  them in some ratio. Confirm the current numbers on Cloudflare's pricing page before
  launch. Exceeding them makes requests fail until the daily reset rather than billing.
