import { reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { MAX_NEW_PUZZLES_PER_HOUR, MAX_PUZZLE_TEXT } from '../src/limits';
import { ADMIN, Client, api, change, create, new_user, puzzle_text, room } from './helpers';

afterEach(async () => {
    vi.restoreAllMocks();
    await reset();
});

const list = async (user: string) =>
    (await api('POST', '/puzzles/list', { private_uuid: user })).json.puzzle_list;

describe('creating a puzzle', () => {
    it('gives it an id of 13 emoji, always the same for the same text', async () => {
        const id = await create(new_user());
        expect([...id]).toHaveLength(13);
        expect(await create(new_user())).toBe(id);
        expect(await create(new_user(), puzzle_text('other'))).not.toBe(id);
    });

    it('can be read back', async () => {
        const id = await create(new_user());
        const { status, json } = await api('GET', `/puzzles/${encodeURIComponent(id)}`);
        expect(status).toBe(200);
        expect(json.puzzle).toEqual({ original_text: puzzle_text() });
        // in particular, not who the author is
        expect(Object.keys(json).sort()).toEqual(['puzzle', 'result']);
    });

    it.each([
        ['no user', { input_text: puzzle_text() }, 401],
        ['a public uuid', { private_uuid: '00000000-0000-5000-8000-000000000000' }, 401],
        ['no text', { private_uuid: ADMIN }, 400],
        ['text which is not a puzzle', { private_uuid: ADMIN, input_text: 'hello' }, 400],
        [
            'text which is too long',
            { private_uuid: ADMIN, input_text: puzzle_text('x'.repeat(MAX_PUZZLE_TEXT)) },
            400
        ],
        ['a body which is too long', { private_uuid: ADMIN, x: 'x'.repeat(200_000) }, 413],
        ['a body which is not json', '{', 400],
        ['a body which is not an object', 'null', 400]
    ])('is refused with %s', async (_name, body, status) => {
        expect((await api('POST', '/puzzles', body)).status).toBe(status);
    });

    it('is refused until the salt is set', async () => {
        const request = new Request('https://drumline.example/api/puzzles', {
            method: 'POST',
            headers: { 'Content-Length': '500' },
            body: JSON.stringify({ private_uuid: ADMIN, input_text: puzzle_text() })
        });
        const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], {
            ...env,
            SECRET_PUZZLE_ID_SALT: ''
        });
        expect(response.status).toBe(503);
    });

    it('is limited by the hour, except for puzzles which we have', async () => {
        const id = await create(ADMIN);
        await runInDurableObject(env.PUZZLES.get(env.PUZZLES.idFromName('puzzles')), (store) => {
            for (let i = 1; i < MAX_NEW_PUZZLES_PER_HOUR; i++) {
                expect(store.create(`id ${i}`, ADMIN, '', 3)).toBe(true);
            }
        });
        const body = { private_uuid: ADMIN, input_text: puzzle_text('one more') };
        expect((await api('POST', '/puzzles', body)).status).toBe(429);
        expect(await create(ADMIN)).toBe(id);

        const later = Date.now() + 61 * 60 * 1000;
        vi.spyOn(Date, 'now').mockReturnValue(later);
        expect((await api('POST', '/puzzles', body)).status).toBe(201);
    });
});

describe('listing puzzles', () => {
    it('shows your own, or everyone’s to an admin', async () => {
        const [a, b] = [new_user(), new_user()];
        const id = await create(a);
        expect(await list(a)).toEqual([{ puzzle_id: id, size: 3, your_puzzle: true }]);
        expect(await list(b)).toEqual([]);
        expect(await list(ADMIN)).toEqual([{ puzzle_id: id, size: 3, your_puzzle: false }]);
    });

    it('needs a user', async () => {
        expect((await api('POST', '/puzzles/list', {})).status).toBe(401);
    });
});

describe('deleting a puzzle', () => {
    it('is only for whoever created it first', async () => {
        const [author, other] = [new_user(), new_user()];
        const id = await create(author);
        await create(other);
        const path = `/puzzles/${encodeURIComponent(id)}`;
        expect((await api('DELETE', path, { private_uuid: other })).status).toBe(404);
        expect((await api('DELETE', path, { private_uuid: author })).status).toBe(204);
        expect((await api('GET', path)).status).toBe(404);
        expect((await api('DELETE', path, { private_uuid: author })).status).toBe(404);
    });

    it('deletes its solve', async () => {
        const author = new_user();
        const id = await create(author);
        const client = await Client.join(id);
        client.send(change({ row: 0, col: 0 }, 'X'));
        await client.wait(1);
        await api('DELETE', `/puzzles/${encodeURIComponent(id)}`, { private_uuid: author });
        expect((await client.wait_closed()).code).toBe(4001);
        expect((await Client.upgrade(id)).status).toBe(404);
        await runInDurableObject(room(id), (_room, { storage }) => {
            const tables = storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'solve'");
            expect(tables.toArray()).toEqual([]);
        });
    });
});

describe('clearing solves', () => {
    const clear = (body: object) => api('POST', '/admin/clear-solves', body);

    const solve_with_a_change = async (name: string): Promise<string> => {
        const id = await create(ADMIN, puzzle_text(name));
        const client = await Client.join(id);
        client.send(change({ row: 0, col: 0 }, 'X'));
        await client.wait(1);
        client.ws.close();
        return id;
    };
    const has_changes = async (id: string): Promise<boolean> =>
        runInDurableObject(room(id), (_room, { storage }) => {
            const tables = storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'actions'");
            return tables.toArray().length > 0;
        });

    it('is only for an admin', async () => {
        expect((await clear({ private_uuid: new_user(), idle_days: 0 })).status).toBe(403);
        expect((await clear({ idle_days: 0 })).status).toBe(401);
    });

    it('needs to know which', async () => {
        for (const which of [{}, { idle_days: -1 }, { idle_days: '1' }, { solve_id: 1 }]) {
            expect((await clear({ private_uuid: ADMIN, ...which })).status).toBe(400);
        }
        const both = { private_uuid: ADMIN, solve_id: 'a', idle_days: 1 };
        expect((await clear(both)).status).toBe(400);
    });

    it('clears one, and keeps its puzzle', async () => {
        const [a, b] = [await solve_with_a_change('a'), await solve_with_a_change('b')];
        const { json } = await clear({ private_uuid: ADMIN, solve_id: a });
        expect(json.cleared).toBe(1);
        expect(await has_changes(a)).toBe(false);
        expect(await has_changes(b)).toBe(true);
        expect((await api('GET', `/puzzles/${encodeURIComponent(a)}`)).status).toBe(200);
        expect((await clear({ private_uuid: ADMIN, solve_id: a })).json.cleared).toBe(0);
    });

    it('clears those which are idle', async () => {
        const old = await solve_with_a_change('old');
        await create(ADMIN, puzzle_text('never opened'));
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 24 * 60 * 60 * 1000);
        const recent = await solve_with_a_change('recent');

        expect((await clear({ private_uuid: ADMIN, idle_days: 11 })).json.cleared).toBe(0);
        expect((await clear({ private_uuid: ADMIN, idle_days: 9 })).json.cleared).toBe(1);
        expect(await has_changes(old)).toBe(false);
        expect(await has_changes(recent)).toBe(true);
    });
});

it('has nothing else', async () => {
    for (const [method, path] of [
        ['GET', '/'],
        ['GET', '/puzzles'],
        ['GET', '/puzzles/%'],
        ['GET', '/puzzles/a/b'],
        ['PUT', '/puzzles/a'],
        ['GET', '/solves/a'],
        ['GET', '/admin/clear-solves']
    ]) {
        const { status } = await api(method, path);
        expect(status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
        expect(status, `${method} ${path}`).toBeLessThan(500);
    }
    expect((await api('GET', '/solves/a/ws')).status).toBe(426);
});
