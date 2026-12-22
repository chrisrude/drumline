# Hosting transition plan

Status: plan, December 2026. Nothing here is built yet. The server's Railway deploy is
down, and Railway is being dropped. The site moves from `drumline.rudesoftware.net` to
**`drumline.rud3.net`** at the same time.

Settled (22 Dec 2026):

- `rud3.net`'s DNS is on Cloudflare, so the Worker takes `drumline.rud3.net` as a custom
  domain: `wrangler deploy` makes the DNS record and the certificate. The name has no
  record today, and the zone's CAA records allow Cloudflare's certificate authorities.
- The account has the Workers Paid plan (the zone is on the Free plan).
- `drumline.rudesoftware.net` and `drumline-server.rudesoftware.net` no longer resolve, so
  there is no old site to redirect or keep running during the move.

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
- **It costs nothing extra when idle.** With the WebSocket hibernation API, an idle solve
  isn't billed for duration and wakes in milliseconds. Normal use is far inside what the
  Paid plan includes (see "Cost and abuse").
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
  wrangler.toml             assets dir = ../drumline-client/build, DO bindings, migrations
```

- **`SolveRoom`** (`idFromName(solve_id)`) accepts WebSockets with `ctx.acceptWebSocket()`,
  so it can hibernate. The user id and cursor for each socket live in the socket's
  serialized attachment, so they survive hibernation. Actions go into a SQLite table keyed
  by `change_count`, assigned before the action is echoed. It counts from **0**, as the
  client expects (SQLite's autoincrement starts at 1). `joinPuzzle` backfills from that
  table.
- **A `SolveRoom` needs its puzzle's size**, to check action bounds, and a solve id alone
  doesn't give it. On first use the room asks `PuzzleStore` for the puzzle and stores the
  size; if there is no such puzzle it refuses the socket, so made-up ids can't create
  stored rooms.
- **`PuzzleStore`** has a single SQLite table:
  `puzzles(id, author_private_uuid, text, created)`. Listing by author is an indexed
  query, which replaces `KEYS puzzle:*`.
  Deleting a puzzle also tells its `SolveRoom` to `deleteAll()`.
- **The wire protocol stays the same** (`GameActions` as JSON strings), and `drumline-lib`
  gains only the action bounds check. The client changes in two ways:
  - Its URLs become relative, and the WebSocket URL names the solve:
    `/api/solves/<solve_id>/ws`. Today every client connects to one URL and names the solve
    in its first message (`joinPuzzle`), but the Worker has to pick the Durable Object
    before any message arrives. The room checks that `joinPuzzle` names the same solve.
  - It resyncs on a `change_count` gap instead of throwing (done). The move makes this
    necessary: once a room can be cleared, a browser with that solve saved rejoins with an
    old count, and the next action would have stopped its sync for good.
- **The server drops actions that fail `isActionInBounds`.** The client runs the same check
  before sending, because it waits for the echo of each action it sends: one dropped action
  would hold up its queue. Any other reason to drop a client's action (the rate limit, the
  cap on stored actions) must therefore close the socket, not ignore the message.
- **Secrets** (`SECRET_PUZZLE_ID_SALT`, `ADMIN_USER_UUIDS`) are set with
  `wrangler secret put`, and locally in `.dev.vars` (gitignored).
- **Routing:** `run_worker_first: ["/api/*"]`, and
  `not_found_handling: "single-page-application"` for the client (its routes are hash-based, so this rarely
  matters).
- **Config follows onp's and brontitall's Workers**: `wrangler.toml`, `custom_domain = true`,
  `workers_dev = false`, `preview_urls = false`. Cloudflare's newer `cf` CLI is what its docs
  suggest for new projects, but wrangler is what the account's other Workers use.
- **No request logs:** leave `[observability]` off. The client tells users that activity
  isn't logged, and Workers Logs would keep every URL, with its puzzle id.
- Use only Workers and Durable Objects with SQLite: no KV, D1 or Queues, which workerd
  marks experimental. That keeps the self-host path open.

### Clearing solves

Solves are kept until their puzzle is deleted, or an admin clears them by hand. The rooms
can't be listed from inside the Worker, but every room belongs to a puzzle, so `PuzzleStore`
is the list. An admin request (the uuid in the JSON body, checked against `ADMIN_USER_UUIDS`)
clears one solve, or every solve with no activity for a given number of days; the room
records when it was last used.

A browser may still have a cleared solve saved, with a higher count than the room now has.
The room should notice this at `joinPuzzle` and tell the client to start again, for example
with its own WebSocket close code; otherwise the browser shows the old letters until someone
makes a move.

### Cost and abuse

On the Paid plan, going over an allowance is billed, where the Free plan would have refused
requests until the next day. The allowances are shared with the account's other Workers. For
Durable Objects, each month includes 1 million requests (20 incoming WebSocket messages count
as one), 400,000 GB-s, 50 million SQLite rows written and 5 GB-month stored
([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), read
22 Dec 2026). Players won't come near that, but the API is public and has no logins, so the
limits below are part of the first version: caps on message size, puzzle text and cell text,
a rate limit per socket, a cap on the actions stored per solve, and a rate limit on creating
puzzles.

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

The fresh start is also the time to shorten the ~52-emoji puzzle ids (TODO.md, Product),
since there are no old URLs to keep. Proposed: the first 128 bits of the same hash, which is
13 emoji.

### What the new domain changes

- Browsers keep localStorage per origin, so everyone starts fresh on `drumline.rud3.net`: a
  new private uuid, no recent list. `ADMIN_USER_UUIDS` therefore needs Chris's *new* uuid,
  which exists only after the first visit to the deployed site.
- `UUID_NAMESPACE` in `drumline-lib/lib/user_id.ts` contains the old hostname. It is only a
  seed for the public ids, not an address, so leave it.

## Development environment (no Docker)

Everything runs from npm packages; there is no Redis and no container.

- **`npx wrangler dev`** in `drumline-worker` runs the Worker and its Durable Objects in a
  local workerd process, with SQLite state on disk in `.wrangler/state/` (gitignored;
  delete it to reset). It needs no Cloudflare account. wrangler requires Node ≥ 22.19,
  which `.node-version` already satisfies.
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

1. **Before the Worker** (done, Dec 2026), in the code that survives the move: a CI workflow,
   `isActionInBounds` in `drumline-lib`, the client's resync on a `change_count` gap, tests
   for the protocol, game state and client sync, and Node 24.
2. **Prototype** `drumline-worker` alongside `drumline-server`: Worker, both Durable
   Objects, client served from assets, the client's new URLs. Check it with `wrangler dev`
   and the two-browser checks used in December 2026.
3. **Tests**: vitest-pool-workers tests for `SolveRoom` (join, backfill, echo order,
   `change_count`, rejecting bad actions, the limits) and `PuzzleStore`; a Playwright e2e
   test against `wrangler dev`; both added to CI.
4. **Deploy**, by hand from Chris's machine (the agent VM has no Cloudflare credentials):
   `wrangler deploy`, then `wrangler secret put SECRET_PUZZLE_ID_SALT` with a new random
   value, before anyone creates a puzzle, since the salt decides every id. The Worker refuses
   to create puzzles while the salt is unset. Then visit the site and set `ADMIN_USER_UUIDS`.
   This becomes an `[ME]` item with exact commands once the Worker is ready.
5. **Remove**: `drumline-server/`, `railway.toml`, the root `package.json`/lockfile (they
   exist only for Railway), the GitHub Pages site with its workflow and `static/CNAME`, and
   the Railway notes in CLAUDE.md.

## Decided (Chris, 22 Dec 2026)

- **Deploy by hand**, as onp and brontitall do. CI only checks.
- **Puzzle ids are 13 emoji** (128 bits). This can't change after launch without breaking
  links.
- **No staging Worker**; `wrangler dev` runs the same code with local storage.
- **Solves don't expire, but an admin can clear them** (see "Clearing solves").
- Private solves (TODO.md, Product) are not in this move, but the solve id stays separate
  from the puzzle id in the new API, so that they can be added later.
