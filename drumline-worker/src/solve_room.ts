import {
    UserId,
    WS_CLOSE_RESYNC,
    actionToString,
    cursor,
    isActionInBounds,
    removeCursor,
    stringToAction,
    type GameActions,
    type JoinPuzzleActionType
} from '@chrisrude/drumline-lib';
import { DurableObject } from 'cloudflare:workers';
import { puzzle_store } from './env';
import {
    MAX_ACTIONS_PER_SOLVE,
    MAX_MESSAGE,
    MAX_SOCKETS_PER_SOLVE,
    MESSAGES_PER_SECOND,
    MESSAGE_BURST
} from './limits';
import { is_private_uuid } from './validation';

export { SolveRoom };

// Kept with each WebSocket, so that it survives hibernation. A socket has none until it joins.
type Player = {
    private_uuid: string;
    public_uuid: string;
    cursor: [number, number] | null;
};

type Allowance = { messages: number; at: number };

// Something that our client never does. We close the socket rather than ignore the message: the client waits
// for the echo of each action that it sends, so if we ignored one, it would wait forever.
class Refused extends Error {}

const WS_CLOSE_REFUSED = 1008;
const WS_CLOSE_INTERNAL_ERROR = 1011;

/**
 * One solve: its players' WebSockets, and every action they've taken.
 *
 * The runtime drops this object from memory when nobody has sent anything for a few seconds, while keeping its
 * WebSockets open, and makes it anew for the next message. So whatever matters is in storage, or attached to a
 * socket.
 *
 * Nothing here awaits between reading and writing, so actions are numbered, stored and sent in one order.
 */
class SolveRoom extends DurableObject<Cloudflare.Env> {
    private readonly sql: SqlStorage;

    // the size of the puzzle's grid, or null if nobody has opened this solve since it was cleared. Then it
    // has no tables either, so that asking about a solve doesn't store anything.
    private size: number | null;

    private readonly allowances: WeakMap<WebSocket, Allowance>;

    constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
        super(ctx, env);
        this.sql = ctx.storage.sql;
        this.allowances = new WeakMap();
        this.size = this._load_size();
    }

    _load_size(): number | null {
        const tables = this.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'solve'").toArray();
        if (tables.length === 0) {
            return null;
        }
        return this.sql.exec<{ size: number }>('SELECT size FROM solve').one().size;
    }

    // returns false if there is no such solve
    async _open(solve_id: string): Promise<boolean> {
        if (this.size === null) {
            // block, so that if the puzzle is being deleted, our clear() comes after this
            await this.ctx.blockConcurrencyWhile(async () => {
                if (this.size !== null) {
                    return;
                }
                // for now, each puzzle has one solve, with the same id
                const size = await puzzle_store(this.env).size_of(solve_id);
                if (size === null) {
                    return;
                }
                this.ctx.storage.transactionSync(() => {
                    this.sql.exec(`
                        CREATE TABLE solve (solve_id TEXT, size INTEGER, created INTEGER);
                        CREATE TABLE actions (
                            change_count INTEGER PRIMARY KEY,
                            action_id TEXT NOT NULL UNIQUE,
                            created INTEGER NOT NULL,
                            action TEXT NOT NULL
                        );
                    `);
                    this.sql.exec('INSERT INTO solve VALUES (?, ?, ?)', solve_id, size, Date.now());
                });
                this.size = size;
            });
        }
        return this.size !== null;
    }

    // opens a WebSocket to the solve named in the X-Solve-Id header, which the Worker sets
    async fetch(request: Request): Promise<Response> {
        const solve_id = decodeURIComponent(request.headers.get('X-Solve-Id') ?? '');
        if (!(await this._open(solve_id))) {
            return new Response('Solve not found', { status: 404 });
        }
        if (this.ctx.getWebSockets().length >= MAX_SOCKETS_PER_SOLVE) {
            return new Response('Too many players', { status: 503 });
        }
        const { 0: client, 1: server } = new WebSocketPair();
        this.ctx.acceptWebSocket(server);
        return new Response(null, { status: 101, webSocket: client });
    }

    /**
     * Deletes the solve, and tells anyone who is connected to start again. With idle_ms, only if nobody has
     * changed anything for that long. Returns whether there was anything to delete.
     */
    async clear(idle_ms: number = 0): Promise<boolean> {
        if (this.size === null || Date.now() - this._last_changed() < idle_ms) {
            return false;
        }
        this.size = null;
        for (const ws of this.ctx.getWebSockets()) {
            this._close(ws, WS_CLOSE_RESYNC, 'solve cleared');
        }
        await this.ctx.storage.deleteAll();
        return true;
    }

    _last_changed(): number {
        return this.sql
            .exec<{ at: number }>(
                `SELECT COALESCE((SELECT created FROM actions ORDER BY change_count DESC LIMIT 1),
                                 (SELECT created FROM solve)) AS at`
            )
            .one().at;
    }

    webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
        if (this.size === null || ws.readyState !== WebSocket.OPEN) {
            // sent before the client saw that we closed the socket
            return;
        }
        try {
            this._on_message(ws, message, this.size);
        } catch (e) {
            if (e instanceof Refused) {
                this._close(ws, WS_CLOSE_REFUSED, e.message);
            } else {
                console.error('Error handling message: ', e);
                this._close(ws, WS_CLOSE_INTERNAL_ERROR, 'internal error');
            }
        }
    }

    webSocketClose(ws: WebSocket): void {
        this._on_gone(ws);
        this._close(ws);
    }

    webSocketError(ws: WebSocket): void {
        this._on_gone(ws);
        this._close(ws, WS_CLOSE_INTERNAL_ERROR, 'error');
    }

    _on_message(ws: WebSocket, message: string | ArrayBuffer, size: number): void {
        if (typeof message !== 'string' || message.length > MAX_MESSAGE) {
            throw new Refused('message too long');
        }
        this._use_allowance(ws);

        let action: GameActions;
        try {
            action = stringToAction(message);
        } catch {
            throw new Refused('invalid message');
        }
        if (!isActionInBounds(action, size)) {
            throw new Refused('action out of bounds');
        }

        const player = this._player(ws);
        if (action.action === 'joinPuzzle') {
            if (player) {
                throw new Refused('already joined');
            }
            this._on_join(ws, action);
            return;
        }
        if (!player) {
            throw new Refused('not joined');
        }
        if (action.user_id !== player.private_uuid || action.change_count !== -1) {
            throw new Refused('invalid message');
        }

        switch (action.action) {
            case 'leavePuzzle':
                this._on_gone(ws);
                this._close(ws, 1000, 'left');
                break;
            case 'cursor':
                player.cursor = [action.row, action.col];
                ws.serializeAttachment(player);
                this._send_to_all(this._cursor_message(player));
                break;
            case 'set':
            case 'clear':
            case 'markSegment':
            case 'clearSegment':
                this._on_change(action, player);
                break;
            default:
                throw new Refused('invalid message');
        }
    }

    // refills steadily, up to a full burst
    _use_allowance(ws: WebSocket): void {
        const now = Date.now();
        const last = this.allowances.get(ws) ?? { messages: MESSAGE_BURST, at: now };
        const refill = ((now - last.at) / 1000) * MESSAGES_PER_SECOND;
        const messages = Math.min(last.messages + refill, MESSAGE_BURST) - 1;
        if (messages < 0) {
            throw new Refused('too many messages');
        }
        this.allowances.set(ws, { messages, at: now });
    }

    _on_join(ws: WebSocket, join: JoinPuzzleActionType): void {
        if (!is_private_uuid(join.user_id)) {
            throw new Refused('invalid user_id');
        }
        const { solve_id } = this.sql
            .exec<{ solve_id: string }>('SELECT solve_id FROM solve')
            .one();
        if (join.solve_id !== solve_id) {
            throw new Refused('wrong solve');
        }

        // Is the last action that the client has also ours? If not, the solve was cleared since.
        const known = join.change_count;
        if (known !== -1) {
            const [last] = this.sql.exec<{ action_id: string }>(
                'SELECT action_id FROM actions WHERE change_count = ?',
                known
            );
            if (!last || last.action_id !== join.last_action_id) {
                this._close(ws, WS_CLOSE_RESYNC, 'solve cleared');
                return;
            }
        }

        const { private_uuid, public_uuid } = new UserId(join.user_id);
        ws.serializeAttachment({ private_uuid, public_uuid, cursor: null } satisfies Player);

        const missed = this.sql.exec<{ action: string }>(
            'SELECT action FROM actions WHERE change_count > ? ORDER BY change_count',
            known
        );
        for (const { action } of missed) {
            ws.send(action);
        }
        for (const other of this._players()) {
            if (other.public_uuid !== public_uuid && other.cursor) {
                ws.send(this._cursor_message(other));
            }
        }
    }

    _on_change(action: GameActions, player: Player): void {
        const { action_id } = action;
        if (!action_id || action_id.length > 36) {
            throw new Refused('invalid action_id');
        }
        const seen = this.sql.exec('SELECT 1 FROM actions WHERE action_id = ?', action_id);
        if (seen.toArray().length > 0) {
            // The client lost its connection before it saw our echo, and sent this again. It has had it from
            // us by now, when it joined.
            return;
        }
        const { change_count } = this.sql
            .exec<{
                change_count: number;
            }>('SELECT COALESCE(MAX(change_count) + 1, 0) AS change_count FROM actions')
            .one();
        if (change_count >= MAX_ACTIONS_PER_SOLVE) {
            throw new Refused('too many changes');
        }

        const message = actionToString({ ...action, user_id: player.public_uuid, change_count });
        this.sql.exec(
            'INSERT INTO actions (change_count, action_id, created, action) VALUES (?, ?, ?, ?)',
            change_count,
            action_id,
            Date.now(),
            message
        );
        // to everyone, including whoever sent it: that's how they know that we have it
        this._send_to_all(message);
    }

    // the player's cursor goes, unless they still have the solve open elsewhere
    _on_gone(ws: WebSocket): void {
        const player = this._player(ws);
        if (!player) {
            return;
        }
        ws.serializeAttachment(null);
        const { public_uuid } = player;
        if (!this._players().some((other) => other.public_uuid === public_uuid)) {
            this._send_to_all(actionToString({ ...removeCursor(), user_id: public_uuid }));
        }
    }

    _cursor_message({ public_uuid, cursor: at }: Player): string {
        const [row, col] = at!;
        return actionToString({ ...cursor({ row, col }), user_id: public_uuid });
    }

    _player(ws: WebSocket): Player | null {
        return ws.deserializeAttachment() as Player | null;
    }

    _joined(): [WebSocket, Player][] {
        return this.ctx.getWebSockets().flatMap((ws): [WebSocket, Player][] => {
            const player = ws.readyState === WebSocket.OPEN ? this._player(ws) : null;
            return player ? [[ws, player]] : [];
        });
    }

    _players(): Player[] {
        return this._joined().map(([, player]) => player);
    }

    _send_to_all(message: string): void {
        for (const [ws] of this._joined()) {
            try {
                ws.send(message);
            } catch {
                // it has just gone away, and we'll be told so
            }
        }
    }

    _close(ws: WebSocket, code?: number, reason?: string): void {
        try {
            ws.close(code, reason);
        } catch {
            // it was closed already
        }
    }
}
