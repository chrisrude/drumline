# Hosting transition plan

Status, December 2026: `drumline-worker` is built and tested, and not deployed yet (TODO.md
has the steps). The server's Railway deploy is down, and Railway is being dropped. The site moves from `drumline.rudesoftware.net` to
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

## Design

```
drumline-worker/            new package, replaces drumline-server
  src/limits.ts             every limit on what a client can store or send
  src/index.ts              Worker: routes /api/* and WebSocket upgrades; everything else
                            is served from the static assets (the client build)
  src/solve_room.ts         Durable Object, one per solve id
  src/puzzle_store.ts       Durable Object, a single instance
  wrangler.toml             assets dir = ../drumline-client/build, Durable Object bindings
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
  `puzzles(id, author_private_uuid, text, size, created)`. Listing by author is an indexed
  query, which replaces `KEYS puzzle:*`.
  Deleting a puzzle also tells its `SolveRoom` to `deleteAll()`.
- **The wire protocol is almost the same** (`GameActions` as JSON strings):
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
- **Each stored action has an `action_id`** from the client, a random uuid. After a lost
  connection the client sends its unconfirmed actions again, and the room ignores those it
  already has; otherwise an old letter would overwrite a newer one.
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
So `joinPuzzle` carries the `action_id` of the client's last action as well as its number. If
the room has another action there, or none, it closes the socket with code 4001
(`WS_CLOSE_RESYNC`), and the client drops its copy and joins again from the start. Sockets
that are open when a solve is cleared are closed the same way.

To clear solves, with an admin's private uuid (localStorage's `drumline-uuid`):

```sh
url=https://drumline.rud3.net/api/admin/clear-solves
curl $url -d '{"private_uuid": "<uuid>", "idle_days": 365}'      # all those idle for a year
curl $url -d '{"private_uuid": "<uuid>", "solve_id": "<emoji>"}' # one: the end of its url
```

### Cost and abuse

On the Paid plan, going over an allowance is billed, where the Free plan would have refused
requests until the next day. The allowances are shared with the account's other Workers. For
Durable Objects, each month includes 1 million requests (20 incoming WebSocket messages count
as one), 400,000 GB-s, 50 million SQLite rows written and 5 GB-month stored
([pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), read
22 Dec 2026). Players won't come near that, but the API is public and has no logins, so the
server limits everything (`src/limits.ts`): message size, puzzle text and cell text, messages
per socket, sockets and stored actions per solve, and new puzzles per hour, which is one limit
for everyone together, so that no addresses have to be kept.

### TODO.md server items which the Worker takes care of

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
since there are no old URLs to keep: they are the first 128 bits of the same hash, which is
13 emoji.

### What the new domain changes

- Browsers keep localStorage per origin, so everyone starts fresh on `drumline.rud3.net`: a
  new private uuid, no recent list. `ADMIN_USER_UUIDS` therefore needs Chris's *new* uuid,
  which exists only after the first visit to the deployed site.
- `UUID_NAMESPACE` in `drumline-lib/lib/user_id.ts` contains the old hostname. It is only a
  seed for the public ids, not an address, so leave it.

## Development environment (no Docker)

Everything runs from npm packages; there is no Redis and no container.

- **`npm run dev`** in `drumline-worker` (`wrangler dev`) runs the Worker and its Durable Objects in a
  local workerd process, with SQLite state on disk in `.wrangler/state/` (gitignored;
  delete it to reset). It needs no Cloudflare account. wrangler requires Node ≥ 22.19,
  which `.node-version` already satisfies.
- **The client** keeps `npm run dev` (Vite with hot reload), with a Vite proxy that sends
  `/api` (including WebSocket upgrades) to wrangler's port (8791, in `wrangler.toml`). Or build the client once
  and let `wrangler dev` serve it, just as production does.
- **Tests:** `@cloudflare/vitest-plugin` runs vitest inside workerd with real Durable
  Objects, and can evict them, to test hibernation. The client's Playwright tests run against
  `wrangler dev`, some with two browsers.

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
2. **The Worker** (done, Dec 2026): `drumline-worker`, and the client's new URLs.
3. **Tests** (done, Dec 2026): in workerd, and two browsers against `wrangler dev`; in CI.
4. **Deploy**, by hand from Chris's machine (the agent VM has no Cloudflare credentials): the
   `[ME]` item in TODO.md. The salt goes in before anyone creates a puzzle, since it decides
   every id; the Worker refuses new puzzles until then. `ADMIN_USER_UUIDS` comes after a first
   visit, which makes the uuid.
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
