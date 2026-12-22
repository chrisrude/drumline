import {
    UserId,
    clear,
    clearSegment,
    cursor,
    joinPuzzle,
    leavePuzzle,
    markSegment,
    removeCursor,
    set,
    type GameActions
} from '@chrisrude/drumline-lib';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    MAX_ACTIONS_PER_SOLVE,
    MAX_MESSAGE,
    MAX_SOCKETS_PER_SOLVE,
    MESSAGE_BURST
} from '../src/limits';
import { Client, change, create, new_user, room } from './helpers';

const A1 = { row: 0, col: 0 };
const A2 = { row: 0, col: 1 };
const ROW = { kind: 'row', index: 0 } as const;

let id: string;
beforeEach(async () => {
    id = await create(new_user());
});
afterEach(async () => {
    vi.restoreAllMocks();
    await reset();
});

const public_uuid = (client: Client) => new UserId(client.user).public_uuid;

describe('a change', () => {
    it('goes to everyone, numbered from 0, under its public user id', async () => {
        const [a, b] = [await Client.join(id), await Client.join(id)];
        const first = change(A1, 'X');
        a.send(first);
        await b.wait(1);
        b.send(change(A2, 'Y'));
        await a.wait(2);
        await b.wait(2);
        expect(a.received).toEqual(b.received);
        expect(a.received).toMatchObject([
            { ...first, change_count: 0, user_id: public_uuid(a) },
            { text: 'Y', change_count: 1, user_id: public_uuid(b) }
        ]);
        expect(JSON.stringify(a.received)).not.toContain(a.user);
    });

    it('is in the same order for everyone', async () => {
        const clients = await Promise.all([1, 2, 3].map(() => Client.join(id)));
        for (let i = 0; i < 20; i++) {
            clients.forEach((client, c) => client.send(change(A1, 'ABC'[c])));
        }
        await Promise.all(clients.map((client) => client.wait(60)));
        const [first, ...others] = clients.map((client) => client.received);
        expect(first.map((action) => action.change_count)).toEqual([...Array(60).keys()]);
        for (const other of others) {
            expect(other).toEqual(first);
        }
    });

    it('can be of any kind', async () => {
        const client = await Client.join(id);
        const actions = [clear(A1), markSegment(ROW, 0, 2), clearSegment(ROW, 1)];
        actions.forEach((action, i) => client.send({ ...action, action_id: `${i}` }));
        expect((await client.wait(3)).map(({ action }) => action)).toEqual([
            'clear',
            'markSegment',
            'clearSegment'
        ]);
    });

    it('is stored once, even if it is sent again', async () => {
        const a = await Client.join(id);
        const action = change(A1, 'X');
        a.send(action);
        await a.wait(1);
        a.send(change(A1, 'Y'));
        // as after a reconnect, by a client which didn't see the first echo
        const again = await Client.join(id, a.user);
        again.send(action);
        again.send(change(A2, 'Z'));
        await again.wait(3);
        expect(again.texts()).toEqual(['X', 'Y', 'Z']);
    });
});

describe('joining', () => {
    it('sends the changes after the last one that the client has', async () => {
        const a = await Client.join(id);
        ['X', 'Y', 'Z'].forEach((text) => a.send(change(A1, text)));
        const [first] = await a.wait(3);
        const b = await Client.join(id, new_user(), 0, first.action_id);
        await b.wait(2);
        expect(b.texts()).toEqual(['Y', 'Z']);
    });

    it('sends nothing to a client which has everything', async () => {
        const a = await Client.join(id);
        a.send(change(A1, 'X'));
        const [last] = await a.wait(1);
        const b = await Client.join(id, new_user(), 0, last.action_id);
        a.send(change(A1, 'Y'));
        await b.wait(1);
        expect(b.texts()).toEqual(['Y']);
    });

    it('tells a client whose copy is of a cleared solve to start again', async () => {
        const a = await Client.join(id);
        a.send(change(A1, 'X'));
        const [old] = await a.wait(1);
        await room(id).clear();
        expect(await a.wait_closed()).toEqual({ code: 4001, reason: 'solve cleared' });

        // when the solve is empty
        const b = await Client.join(id, a.user, 0, old.action_id);
        expect((await b.wait_closed()).code).toBe(4001);

        // and when it has as many changes again
        const c = await Client.join(id);
        c.send(change(A2, 'Y'));
        await c.wait(1);
        const d = await Client.join(id, a.user, 0, old.action_id);
        expect((await d.wait_closed()).code).toBe(4001);
        expect(d.received).toEqual([]);
    });

    it('is not possible without a puzzle, and stores nothing', async () => {
        expect((await Client.upgrade('no such puzzle')).status).toBe(404);
        await runInDurableObject(room('no such puzzle'), (_room, { storage }) => {
            const tables = storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'solve'");
            expect(tables.toArray()).toEqual([]);
        });
    });
});

describe('cursors', () => {
    it('go to everyone else, now and when they join, but are not stored', async () => {
        const [a, b] = [await Client.join(id), await Client.join(id)];
        a.send(cursor(A2));
        const expected = { ...cursor(A2), user_id: public_uuid(a) };
        expect(await b.wait(1)).toEqual([expected]);
        const c = await Client.join(id);
        expect(await c.wait(1)).toEqual([expected]);
        a.ws.close();
        await b.wait(2);
        const d = await Client.join(id);
        d.send(change(A1, 'X'));
        expect(await d.wait(1)).toMatchObject([{ action: 'set', change_count: 0 }]);
    });

    it.each([
        ['leaves', (client: Client) => client.send(leavePuzzle())],
        ['disconnects', (client: Client) => client.ws.close(1000, 'bye')]
    ])('go away when their player %s', async (_name, go) => {
        const [a, b] = [await Client.join(id), await Client.join(id)];
        a.send(cursor(A2));
        await b.wait(1);
        go(a);
        const [, last] = await b.wait(2);
        expect(last).toEqual({ ...removeCursor(), user_id: public_uuid(a) });
    });

    it('stay if the player still has the solve open', async () => {
        const [a, b] = [await Client.join(id), await Client.join(id)];
        const a2 = await Client.join(id, a.user);
        a2.send(cursor(A2));
        await b.wait(1);
        a.ws.close();
        await a.wait_closed();
        a2.send(cursor(A1));
        expect((await b.wait(2)).map(({ action }) => action)).toEqual(['cursor', 'cursor']);
    });
});

it('carries on after hibernating', async () => {
    const [a, b] = [await Client.join(id), await Client.join(id)];
    a.send(cursor(A2));
    a.send(change(A1, 'X'));
    await b.wait(2);
    await evictDurableObject(room(id));

    b.send(change(A1, 'Y'));
    await a.wait(3);
    expect(a.received[2]).toMatchObject({ text: 'Y', change_count: 1, user_id: public_uuid(b) });
    await evictDurableObject(room(id));
    // the room still knows where a's cursor is
    const c = await Client.join(id);
    expect((await c.wait(3))[2]).toEqual({ ...cursor(A2), user_id: public_uuid(a) });
    await evictDurableObject(room(id));
    a.ws.close();
    expect((await b.wait(4))[3]).toEqual({ ...removeCursor(), user_id: public_uuid(a) });
});

describe('closes the socket, and stores nothing, for', () => {
    const at = (row: number, col: number) => change({ row, col }, 'X');
    const REFUSED: [string, GameActions | string | ArrayBuffer][] = [
        ['a change outside the grid', at(3, 0)],
        ['a change to the center', at(1, 1)],
        ['too much text in a cell', change(A1, 'XY')],
        ['a segment past the end', { ...markSegment(ROW, 0, 3), action_id: 'a' }],
        ['a change without an id', set(A1, 'X')],
        ['a change with a long id', { ...set(A1, 'X'), action_id: 'x'.repeat(37) }],
        ['a change which claims a number', { ...at(0, 0), change_count: 5 }],
        ['a second join', joinPuzzle('?', -1)],
        ['an action that only we send', removeCursor()],
        ['something else', 'hello'],
        ['binary data', new ArrayBuffer(4)],
        ['a long message', ' '.repeat(MAX_MESSAGE + 1)]
    ];
    it.each(REFUSED)('%s', async (_name, message) => {
        const [bad, good] = [await Client.join(id), await Client.join(id)];
        if (typeof message === 'string' || message instanceof ArrayBuffer) {
            bad.ws.send(message);
        } else {
            bad.send(message);
        }
        expect((await bad.wait_closed()).code).toBe(1008);
        good.send(change(A2, 'Y'));
        const changes = (await good.wait(2)).filter(({ action }) => action !== 'removeCursor');
        expect(changes).toMatchObject([{ text: 'Y', change_count: 0 }]);
    });

    it('someone else’s user id', async () => {
        const a = await Client.join(id);
        a.ws.send(JSON.stringify({ ...at(0, 0), user_id: new_user() }));
        expect((await a.wait_closed()).code).toBe(1008);
    });

    it('anything before joining', async () => {
        const a = await Client.connect(id);
        a.send(at(0, 0));
        expect(await a.wait_closed()).toEqual({ code: 1008, reason: 'not joined' });
    });

    it('joining as nobody, or another solve', async () => {
        const nobody = await Client.join(id, 'nobody');
        expect((await nobody.wait_closed()).reason).toBe('invalid user_id');
        const lost = await Client.connect(id);
        lost.send(joinPuzzle('another', -1));
        expect((await lost.wait_closed()).reason).toBe('wrong solve');
    });
});

describe('limits', () => {
    it('messages from one socket', async () => {
        // the clock stands still, so that the allowance doesn't refill
        vi.spyOn(Date, 'now').mockReturnValue(Date.now());
        const [busy, other] = [await Client.join(id), await Client.join(id)];
        for (let i = 0; i < MESSAGE_BURST; i++) {
            busy.send(cursor(A1));
        }
        expect(await busy.wait_closed()).toEqual({ code: 1008, reason: 'too many messages' });
        other.send(change(A1, 'X'));
        await vi.waitFor(() => expect(other.texts()).toEqual(['X']));
    });

    it('changes to one solve', async () => {
        const a = await Client.join(id);
        a.send(change(A1, 'X'));
        await a.wait(1);
        await runInDurableObject(room(id), (_room, { storage }) => {
            storage.sql.exec('UPDATE actions SET change_count = ?', MAX_ACTIONS_PER_SOLVE - 2);
        });
        a.send(change(A1, 'Y'));
        await a.wait(2);
        a.send(change(A1, 'Z'));
        expect((await a.wait_closed()).reason).toBe('too many changes');
    });

    it('sockets for one solve', async () => {
        for (let i = 0; i < MAX_SOCKETS_PER_SOLVE; i++) {
            await Client.connect(id);
        }
        expect((await Client.upgrade(id)).status).toBe(503);
    });
});
