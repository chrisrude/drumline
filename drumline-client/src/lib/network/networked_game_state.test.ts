import {
    GameState,
    UserId,
    WS_CLOSE_RESYNC,
    actionToString,
    clear,
    cursor,
    markSegment,
    set,
    stringToAction,
    type GameActions
} from '@chrisrude/drumline-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NetworkedGameState } from './networked_game_state';

// the real store pulls in the router and window.localStorage.  All we need is
// somewhere to keep the state, and to see what would have been saved.
const saved = vi.hoisted(() => ({ json: '' }));
vi.mock('$lib/stores/game_state_store', async () => {
    const { writable } = await import('svelte/store');
    const storedGameState = writable<NetworkedGameState | null>(null);
    storedGameState.subscribe((state) => {
        saved.json = state ? JSON.stringify(state.to_json()) : '';
    });
    return { storedGameState };
});
vi.mock('$lib/stores/settings_store', () => ({
    solve_ws_url: (solve_id: string) => `ws://test/${solve_id}`
}));
import { storedGameState } from '$lib/stores/game_state_store';

const SIZE = 5;
const A1 = { row: 0, col: 0 };
const A2 = { row: 0, col: 1 };

class FakeWebSocket extends EventTarget {
    static OPEN = 1;
    static all: FakeWebSocket[] = [];
    static latest = () => FakeWebSocket.all[FakeWebSocket.all.length - 1];

    readyState = 0;
    sent: GameActions[] = [];

    constructor() {
        super();
        FakeWebSocket.all.push(this);
    }
    open() {
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
    }
    send(message: string) {
        this.sent.push(stringToAction(message));
    }
    // as in a browser, the close event arrives later: tests send it with drop()
    close() {
        this.readyState = 2;
    }
    drop(code: number = 1006) {
        this.readyState = 3;
        this.dispatchEvent(Object.assign(new Event('close'), { code }));
    }
    // the server's echo of the last action that we sent
    echo(change_count: number, user_id: string) {
        this.receive(this.sent[this.sent.length - 1], change_count, user_id);
    }
    receive(action: GameActions, change_count: number, user_id: string) {
        const data = actionToString({ ...action, change_count, user_id } as GameActions);
        this.dispatchEvent(new MessageEvent('message', { data }));
    }
}

describe('NetworkedGameState', () => {
    const me = new UserId(null);
    const other = new UserId(null).public_uuid;

    const open = (stored: string | null = null): [NetworkedGameState, FakeWebSocket] => {
        const state = NetworkedGameState.from_stored(SIZE, 'solve', me, stored);
        storedGameState.set(state);
        state.connect();
        const ws = FakeWebSocket.latest();
        ws.open();
        return [state, ws];
    };
    const text = (state: GameState, at: { row: number; col: number }) =>
        state.cell([at.row, at.col]).text;
    const kinds = (ws: FakeWebSocket) => ws.sent.map((action) => action.action);

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('WebSocket', FakeWebSocket);
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        FakeWebSocket.all = [];
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        storedGameState.set(null);
    });

    it('joins from the start, then applies what the server sends', () => {
        const [state, ws] = open();
        expect(ws.sent).toMatchObject([{ action: 'joinPuzzle', change_count: -1 }]);
        ws.receive(set(A1, 'X'), 0, other);
        ws.receive(set(A2, 'Y'), 1, other);
        expect(text(state, A1) + text(state, A2)).toBe('XY');
    });

    it('rejoins after the last action it has', () => {
        const [, ws] = open();
        ws.receive(set(A1, 'X'), 0, other);
        const [state, ws2] = open(saved.json);
        expect(ws2.sent).toMatchObject([{ action: 'joinPuzzle', change_count: 0 }]);
        expect(text(state, A1)).toBe('X');
    });

    it('keeps an action pending until the server echoes it', () => {
        const [state, ws] = open();
        state.apply_from_ui(set(A1, 'X'));
        expect(text(state, A1)).toBe('X');
        // someone else's earlier action doesn't undo ours
        ws.receive(set(A1, 'Y'), 0, other);
        expect(text(state, A1)).toBe('X');
        expect(state._pending_actions).toHaveLength(1);
        // nor does our own from another tab, though it looks the same
        ws.receive({ ...set(A1, 'X'), action_id: 'other' }, 1, me.public_uuid);
        expect(state._pending_actions).toHaveLength(1);
        ws.echo(2, me.public_uuid);
        expect(state._pending_actions).toHaveLength(0);
    });

    it('does not send an action again once the server has echoed it', () => {
        const [state, ws] = open();
        state.apply_from_ui(set(A1, 'X'));
        ws.echo(0, me.public_uuid);
        const { action_id } = ws.sent[1];
        const [, ws2] = open(saved.json);
        expect(ws2.sent).toMatchObject([
            { action: 'joinPuzzle', change_count: 0, last_action_id: action_id }
        ]);
    });

    it('sends an unconfirmed action again with the same id', () => {
        const [state, ws] = open();
        state.apply_from_ui(set(A1, 'X'));
        ws.drop();
        vi.runOnlyPendingTimers();
        const ws2 = FakeWebSocket.latest();
        ws2.open();
        expect(ws2.sent[1].action_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(ws2.sent[1]).toEqual(ws.sent[1]);
    });

    it('never sends an action which the server would drop', () => {
        const [state, ws] = open();
        state.apply_from_ui(set({ row: 2, col: 2 }, 'X'));
        state.apply_from_ui(clear({ row: 0, col: SIZE }));
        state.apply_from_ui(markSegment({ kind: 'row', index: 0 }, 3, 2));
        expect(kinds(ws)).toEqual(['joinPuzzle']);
        expect(state._pending_actions).toHaveLength(0);
        state.apply_from_ui(cursor({ row: 2, col: 2 }));
        expect(kinds(ws)).toEqual(['joinPuzzle', 'cursor']);
    });

    it('skips an invalid action from the server, and stays in sync', () => {
        const [state, ws] = open();
        ws.receive(set({ row: 99, col: 0 }, 'X'), 0, other);
        ws.receive(set(A1, 'Y'), 1, other);
        expect(text(state, A1)).toBe('Y');
        expect(FakeWebSocket.all).toHaveLength(1);
    });

    describe('when the action count does not match', () => {
        it('starts again on a new connection, keeping unsent actions', () => {
            const [state, ws] = open();
            ws.receive(set(A1, 'X'), 0, other);
            state.apply_from_ui(set(A2, 'M'));

            // the solve was cleared, and someone has started it again
            ws.receive(set({ row: 1, col: 1 }, 'N'), 0, other);
            expect(ws.readyState).toBe(2);
            // still on its way to us when we closed the socket
            ws.receive(set(A1, 'Z'), 1, other);

            vi.runOnlyPendingTimers();
            const ws2 = FakeWebSocket.latest();
            expect(ws2).not.toBe(ws);
            // the old socket's close event must not end the new connection
            ws.drop();
            ws2.open();
            expect(ws2.sent).toMatchObject([
                { action: 'joinPuzzle', change_count: -1 },
                { action: 'set', text: 'M' }
            ]);

            ws2.receive(set({ row: 1, col: 1 }, 'N'), 0, other);
            expect(text(state, A1)).toBe(' ');
            expect(text(state, A2)).toBe('M');
            expect(text(state, { row: 1, col: 1 })).toBe('N');
            expect(FakeWebSocket.all).toHaveLength(2);
        });

        it('starts again when the server says that the solve was cleared', () => {
            const [state, ws] = open();
            ws.receive({ ...set(A1, 'X'), action_id: 'a' }, 0, other);
            ws.drop(WS_CLOSE_RESYNC);
            expect(text(state, A1)).toBe(' ');
            vi.runOnlyPendingTimers();
            const ws2 = FakeWebSocket.latest();
            ws2.open();
            expect(ws2.sent).toMatchObject([{ action: 'joinPuzzle', change_count: -1 }]);
            expect(ws2.sent[0]).not.toHaveProperty('last_action_id');
        });

        it('backs off if the server keeps doing it', () => {
            vi.spyOn(Math, 'random').mockReturnValue(0.999);
            let [, ws] = open();
            const delays: number[] = [];
            for (let i = 0; i < 6; i++) {
                const start = Date.now();
                ws.receive(set(A1, 'X'), 5, other);
                vi.runOnlyPendingTimers();
                delays.push(Date.now() - start);
                ws = FakeWebSocket.latest();
                ws.open();
            }
            expect(delays).toEqual([...delays].sort((a, b) => a - b));
            expect(delays[5]).toBeGreaterThan(5000);

            // after a connection which lasts, start again from a short delay
            vi.advanceTimersByTime(60_000);
            const start = Date.now();
            ws.drop();
            vi.runOnlyPendingTimers();
            expect(Date.now() - start).toBeLessThan(300);
        });
    });

    describe('with a save it cannot use', () => {
        const damaged = (change: (json: ReturnType<NetworkedGameState['to_json']>) => void) => {
            const json = new NetworkedGameState(SIZE, 'solve', me).to_json();
            json.server_update_count = 7;
            change(json);
            return JSON.stringify(json);
        };

        it.each([
            ['not json', '{'],
            ['another shape', '{}'],
            ['another size', damaged((json) => json.game_state_json.grid.pop())],
            ['no count', damaged((json) => (json.server_update_count = NaN))],
            ['a malformed action', damaged((json) => json.pending_actions.push({} as GameActions))]
        ])('starts afresh: %s', (_name, stored) => {
            const [state, ws] = open(stored);
            expect(ws.sent).toMatchObject([{ action: 'joinPuzzle', change_count: -1 }]);
            expect(state._pending_actions).toEqual([]);
        });

        it('drops only the pending actions which are out of bounds', () => {
            const stored = damaged((json) =>
                json.pending_actions.push(set({ row: 9, col: 9 }, 'X'), set(A1, 'Y'))
            );
            const [state, ws] = open(stored);
            expect(ws.sent).toMatchObject([{ change_count: 7 }, { action: 'set', text: 'Y' }]);
            expect(text(state, A1)).toBe('Y');
        });
    });

    it('stops for good once closed', () => {
        const [state, ws] = open();
        state.close();
        expect(kinds(ws)).toEqual(['joinPuzzle', 'leavePuzzle']);
        ws.drop();
        vi.advanceTimersByTime(600_000);
        expect(FakeWebSocket.all).toHaveLength(1);
    });
});
