import {
    joinPuzzle,
    newActionId,
    set,
    type GameActions,
    type GridLocationType
} from '@chrisrude/drumline-lib';
import { env, exports } from 'cloudflare:workers';
import { expect, vi } from 'vitest';

// in vitest.config.ts's ADMIN_USER_UUIDS
export const ADMIN = '7c1dbb8e-4f8a-4a53-9b0e-0d3c5a1f2e10';
export const new_user = (): string => crypto.randomUUID();

// a 3x3 grid, with one band. Each name makes another puzzle.
export const puzzle_text = (name: string = ''): string =>
    `ROWS\n1 a first ${name}\n2 a second\n3 a third\nBANDS\nA a band`;

const ORIGIN = 'https://drumline.example';

export const api = async (
    method: string,
    path: string,
    body?: object | string
): Promise<{ status: number; json: Record<string, unknown> }> => {
    const text = typeof body === 'object' ? JSON.stringify(body) : body;
    const response = await exports.default.fetch(`${ORIGIN}/api${path}`, {
        method,
        body: text,
        headers:
            text === undefined
                ? {}
                : { 'Content-Length': String(new TextEncoder().encode(text).length) }
    });
    const reply = await response.text();
    return { status: response.status, json: reply ? JSON.parse(reply) : {} };
};

export const create = async (user: string, text: string = puzzle_text()): Promise<string> => {
    const { status, json } = await api('POST', '/puzzles', {
        private_uuid: user,
        input_text: text
    });
    expect(status).toBe(201);
    return json.puzzle_id as string;
};

export const room = (solve_id: string) => env.SOLVES.get(env.SOLVES.idFromName(solve_id));

export const change = (at: GridLocationType, text: string): GameActions => ({
    ...set(at, text),
    action_id: newActionId()
});

// a player's end of a WebSocket
export class Client {
    received: GameActions[] = [];
    closed: { code: number; reason: string } | null = null;

    private constructor(
        readonly ws: WebSocket,
        readonly solve_id: string,
        readonly user: string
    ) {
        ws.addEventListener('message', ({ data }) => {
            this.received.push(JSON.parse(data as string));
        });
        ws.addEventListener('close', ({ code, reason }) => {
            this.closed = { code, reason };
        });
        ws.accept();
    }

    static upgrade = (solve_id: string): Promise<Response> =>
        exports.default.fetch(`${ORIGIN}/api/solves/${encodeURIComponent(solve_id)}/ws`, {
            headers: { Upgrade: 'websocket' }
        });

    static async connect(solve_id: string, user: string = new_user()): Promise<Client> {
        const response = await Client.upgrade(solve_id);
        expect(response.status).toBe(101);
        return new Client(response.webSocket!, solve_id, user);
    }

    static async join(
        solve_id: string,
        user?: string,
        known: number = -1,
        last_action_id?: string
    ): Promise<Client> {
        const client = await Client.connect(solve_id, user);
        client.send(joinPuzzle(solve_id, known, last_action_id));
        return client;
    }

    send(action: GameActions): void {
        this.ws.send(JSON.stringify({ ...action, user_id: this.user }));
    }

    // waits for this many messages in all
    async wait(count: number): Promise<GameActions[]> {
        await vi.waitFor(() => expect(this.received.length).toBeGreaterThanOrEqual(count));
        return this.received;
    }

    async wait_closed(): Promise<{ code: number; reason: string }> {
        await vi.waitFor(() => expect(this.closed).not.toBeNull());
        return this.closed!;
    }

    texts(): string[] {
        return this.received.flatMap((action) => ('text' in action ? [action.text] : []));
    }
}
