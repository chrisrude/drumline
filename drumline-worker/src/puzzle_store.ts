import type { PuzzleListInfo } from '@chrisrude/drumline-lib';
import { DurableObject } from 'cloudflare:workers';
import { MAX_NEW_PUZZLES_PER_HOUR } from './limits';

export { PuzzleStore };

const HOUR_MS = 60 * 60 * 1000;

// Every puzzle. There is one of these objects.
class PuzzleStore extends DurableObject<Cloudflare.Env> {
    private readonly sql: SqlStorage;

    constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
        super(ctx, env);
        this.sql = ctx.storage.sql;
        this.sql.exec(`
            CREATE TABLE IF NOT EXISTS puzzles (
                id TEXT PRIMARY KEY,
                author_private_uuid TEXT NOT NULL,
                text TEXT NOT NULL,
                size INTEGER NOT NULL,
                created INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS puzzles_by_author ON puzzles (author_private_uuid);
            CREATE INDEX IF NOT EXISTS puzzles_by_created ON puzzles (created);
        `);
    }

    // Returns false if there have been too many new puzzles lately. If we have the puzzle already, it keeps
    // its first author, who is the one who can delete it.
    create(id: string, author_private_uuid: string, text: string, size: number): boolean {
        if (this.size_of(id) !== null) {
            return true;
        }
        const now = Date.now();
        const { recent } = this.sql
            .exec<{ recent: number }>(
                'SELECT COUNT(*) AS recent FROM puzzles WHERE created > ?',
                now - HOUR_MS
            )
            .one();
        if (recent >= MAX_NEW_PUZZLES_PER_HOUR) {
            return false;
        }
        this.sql.exec(
            'INSERT INTO puzzles (id, author_private_uuid, text, size, created) VALUES (?, ?, ?, ?, ?)',
            id,
            author_private_uuid,
            text,
            size,
            now
        );
        return true;
    }

    text_of(id: string): string | null {
        const [row] = this.sql.exec<{ text: string }>('SELECT text FROM puzzles WHERE id = ?', id);
        return row?.text ?? null;
    }

    size_of(id: string): number | null {
        const [row] = this.sql.exec<{ size: number }>('SELECT size FROM puzzles WHERE id = ?', id);
        return row?.size ?? null;
    }

    // the newest first
    list(author_private_uuid: string, everyones: boolean): PuzzleListInfo[] {
        return this.sql
            .exec<{ puzzle_id: string; size: number; yours: number }>(
                `SELECT id AS puzzle_id, size, author_private_uuid = ?1 AS yours FROM puzzles
                 WHERE ?2 OR author_private_uuid = ?1 ORDER BY created DESC`,
                author_private_uuid,
                everyones ? 1 : 0
            )
            .toArray()
            .map(({ puzzle_id, size, yours }) => ({ puzzle_id, size, your_puzzle: yours === 1 }));
    }

    ids(): string[] {
        return this.sql
            .exec<{ id: string }>('SELECT id FROM puzzles')
            .toArray()
            .map(({ id }) => id);
    }

    // returns false if there is no such puzzle, or it is someone else's
    delete(id: string, author_private_uuid: string): boolean {
        const deleted = this.sql.exec(
            'DELETE FROM puzzles WHERE id = ? AND author_private_uuid = ? RETURNING id',
            id,
            author_private_uuid
        );
        return deleted.toArray().length === 1;
    }
}
