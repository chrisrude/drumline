import type { PuzzleStore } from './puzzle_store';
import type { SolveRoom } from './solve_room';

export { puzzle_store, solve_room };

// what wrangler.toml and the secrets give us
declare global {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Cloudflare {
        interface Env {
            PUZZLES: DurableObjectNamespace<PuzzleStore>;
            SOLVES: DurableObjectNamespace<SolveRoom>;
            SECRET_PUZZLE_ID_SALT?: string;
            ADMIN_USER_UUIDS?: string;
        }
        interface GlobalProps {
            mainModule: typeof import('./index');
        }
    }
}

// all puzzles are in one object
const puzzle_store = (env: Cloudflare.Env): DurableObjectStub<PuzzleStore> =>
    env.PUZZLES.get(env.PUZZLES.idFromName('puzzles'));

const solve_room = (env: Cloudflare.Env, solve_id: string): DurableObjectStub<SolveRoom> =>
    env.SOLVES.get(env.SOLVES.idFromName(solve_id));
