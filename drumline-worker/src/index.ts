import { Puzzle } from '@chrisrude/drumline-lib';
import { puzzle_store, solve_room } from './env';
import { MAX_BODY_BYTES, MAX_PUZZLE_TEXT } from './limits';
import { puzzle_id_for } from './puzzle_id';
import { PuzzleStore } from './puzzle_store';
import { SolveRoom } from './solve_room';
import { is_private_uuid } from './validation';

export { PuzzleStore, SolveRoom };

type Env = Cloudflare.Env;
type Body = Record<string, unknown>;

const DAY_MS = 24 * 60 * 60 * 1000;

// how many solves to ask at once, when clearing those which are idle
const CLEAR_BATCH = 50;

class HttpError extends Error {
    constructor(
        readonly status: number,
        message: string
    ) {
        super(message);
    }
}

const reply = (body: object, status: number = 200): Response =>
    Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const read_body = async (request: Request): Promise<Body> => {
    // browsers always send the length
    const length = Number(request.headers.get('Content-Length') ?? NaN);
    if (!(length <= MAX_BODY_BYTES)) {
        throw new HttpError(413, 'Request too large');
    }
    const body: unknown = await request.json().catch(() => null);
    if (body === null || typeof body !== 'object') {
        throw new HttpError(400, 'Invalid JSON');
    }
    return body as Body;
};

// Private uuids are what a user has instead of a password. They come only in bodies, never in a url, and
// are never logged.
const user_of = (body: Body): string => {
    if (!is_private_uuid(body.private_uuid)) {
        throw new HttpError(401, 'No user ID');
    }
    return body.private_uuid;
};

const is_admin = (env: Env, private_uuid: string): boolean =>
    (env.ADMIN_USER_UUIDS ?? '').split(/[\s,]+/).includes(private_uuid);

const create_puzzle = async (env: Env, body: Body): Promise<Response> => {
    const { input_text } = body;
    const user = user_of(body);
    if (typeof input_text !== 'string' || input_text.length > MAX_PUZZLE_TEXT) {
        throw new HttpError(400, 'Invalid puzzle');
    }
    let puzzle: Puzzle;
    try {
        puzzle = new Puzzle(input_text);
    } catch {
        throw new HttpError(400, 'Invalid puzzle');
    }
    if (!env.SECRET_PUZZLE_ID_SALT) {
        // every id depends on it, so there can be no puzzles without it
        throw new HttpError(503, 'The server is not set up yet');
    }
    const puzzle_id = await puzzle_id_for(input_text, env.SECRET_PUZZLE_ID_SALT);
    if (!(await puzzle_store(env).create(puzzle_id, user, input_text, puzzle.size))) {
        throw new HttpError(429, 'Too many new puzzles, try again later');
    }
    return reply({ result: 'OK', puzzle_id }, 201);
};

const list_puzzles = async (env: Env, body: Body): Promise<Response> => {
    const user = user_of(body);
    const puzzle_list = await puzzle_store(env).list(user, is_admin(env, user));
    return reply({ result: 'OK', puzzle_list });
};

const read_puzzle = async (env: Env, id: string): Promise<Response> => {
    const original_text = await puzzle_store(env).text_of(id);
    if (original_text === null) {
        throw new HttpError(404, 'Puzzle not found');
    }
    return reply({ result: 'OK', puzzle: { original_text } });
};

const delete_puzzle = async (env: Env, id: string, body: Body): Promise<Response> => {
    if (!(await puzzle_store(env).delete(id, user_of(body)))) {
        throw new HttpError(404, 'Puzzle not found');
    }
    await solve_room(env, id).clear();
    return new Response(null, { status: 204 });
};

const open_solve = (env: Env, solve_id: string, request: Request): Promise<Response> => {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        throw new HttpError(426, 'Expected a WebSocket');
    }
    const headers = new Headers(request.headers);
    headers.set('X-Solve-Id', encodeURIComponent(solve_id));
    return solve_room(env, solve_id).fetch(new Request(request, { headers }));
};

// For an admin: {solve_id} clears one solve, and {idle_days} all those which nobody has changed for so long.
// The puzzles stay.
const clear_solves = async (env: Env, body: Body): Promise<Response> => {
    if (!is_admin(env, user_of(body))) {
        throw new HttpError(403, 'Not an admin');
    }
    const { solve_id, idle_days } = body;
    if (typeof solve_id === 'string' && idle_days === undefined) {
        return reply({ result: 'OK', cleared: (await solve_room(env, solve_id).clear()) ? 1 : 0 });
    }
    if (typeof idle_days !== 'number' || !(idle_days >= 0) || solve_id !== undefined) {
        throw new HttpError(400, 'Expected either solve_id or idle_days');
    }
    // each puzzle has one solve, with the same id
    const ids = await puzzle_store(env).ids();
    let cleared = 0;
    for (let i = 0; i < ids.length; i += CLEAR_BATCH) {
        const batch = ids.slice(i, i + CLEAR_BATCH);
        const results = await Promise.all(
            batch.map(async (id) => await solve_room(env, id).clear(idle_days * DAY_MS))
        );
        cleared += results.filter(Boolean).length;
    }
    return reply({ result: 'OK', cleared });
};

const route = async (request: Request, env: Env): Promise<Response> => {
    let path: string[];
    try {
        path = new URL(request.url).pathname.split('/').slice(2).map(decodeURIComponent);
    } catch {
        throw new HttpError(400, 'Invalid URL');
    }
    const [kind, id, rest] = path;
    switch (`${request.method} ${kind}/${path.length}`) {
        case 'POST puzzles/1':
            return create_puzzle(env, await read_body(request));
        case 'POST puzzles/2':
            if (id === 'list') {
                return list_puzzles(env, await read_body(request));
            }
            break;
        case 'GET puzzles/2':
            return read_puzzle(env, id);
        case 'DELETE puzzles/2':
            return delete_puzzle(env, id, await read_body(request));
        case 'GET solves/3':
            if (rest === 'ws') {
                return open_solve(env, id, request);
            }
            break;
        case 'POST admin/2':
            if (id === 'clear-solves') {
                return clear_solves(env, await read_body(request));
            }
            break;
    }
    throw new HttpError(404, 'Not found');
};

export default {
    // only for /api/*: the rest are static files (wrangler.toml)
    async fetch(request, env): Promise<Response> {
        try {
            return await route(request, env);
        } catch (e) {
            if (e instanceof HttpError) {
                return reply({ result: 'ERROR', error: e.message }, e.status);
            }
            console.error(e);
            return reply({ result: 'ERROR', error: 'Internal error' }, 500);
        }
    }
} satisfies ExportedHandler<Env>;
