import { describe, expect, it } from 'vitest';
import { isActionInBounds } from './action_bounds';
import {
    clear,
    clearSegment,
    cursor,
    joinPuzzle,
    leavePuzzle,
    markSegment,
    removeCursor,
    set
} from './game_actions';

// a 5x5 grid: bands of 16 and 8 cells, and a center cell at 2,2
const SIZE = 5;
const row = (index) => ({ kind: 'row', index });
const band = (index) => ({ kind: 'band', index });

const expectInBounds = (action) => expect(isActionInBounds(action, SIZE), JSON.stringify(action));

describe('isActionInBounds', () => {
    const BAD_INDEXES = [-1, SIZE, 0.5, NaN, Infinity];

    it('accepts every cell except the center for set and clear', () => {
        for (let r = 0; r < SIZE; r++) {
            for (let c = 0; c < SIZE; c++) {
                const is_center = r === 2 && c === 2;
                expectInBounds(set({ row: r, col: c }, 'A')).toBe(!is_center);
                expectInBounds(clear({ row: r, col: c })).toBe(!is_center);
                expectInBounds(cursor({ row: r, col: c })).toBe(true);
            }
        }
    });

    it('rejects cells outside the grid', () => {
        for (const bad of BAD_INDEXES) {
            for (const at of [
                { row: bad, col: 0 },
                { row: 0, col: bad }
            ]) {
                expectInBounds(set(at, 'A')).toBe(false);
                expectInBounds(clear(at)).toBe(false);
                expectInBounds(cursor(at)).toBe(false);
            }
        }
    });

    it('allows exactly one character in a cell', () => {
        const at = { row: 0, col: 0 };
        expectInBounds(set(at, '')).toBe(false);
        expectInBounds(set(at, 'AB')).toBe(false);
        expectInBounds(set(at, 'é')).toBe(true);
    });

    it('limits segments to the length of their row or band', () => {
        for (const [clue_list, length] of [
            [row(0), 5],
            [row(2), 4], // skips the center cell
            [band(0), 16],
            [band(1), 8]
        ]) {
            expectInBounds(markSegment(clue_list, 0, length - 1)).toBe(true);
            expectInBounds(markSegment(clue_list, 0, length)).toBe(false);
            expectInBounds(markSegment(clue_list, -1, 0)).toBe(false);
            expectInBounds(clearSegment(clue_list, length - 1)).toBe(true);
            expectInBounds(clearSegment(clue_list, length)).toBe(false);
            expectInBounds(clearSegment(clue_list, -1)).toBe(false);
        }
    });

    it('rejects a segment which ends before it starts', () => {
        expectInBounds(markSegment(row(0), 2, 2)).toBe(true);
        expectInBounds(markSegment(row(0), 3, 2)).toBe(false);
    });

    it('rejects rows and bands which do not exist', () => {
        for (const bad of BAD_INDEXES) {
            expectInBounds(markSegment(row(bad), 0, 0)).toBe(false);
            expectInBounds(clearSegment(band(bad), 0)).toBe(false);
        }
        // the center cell is not a band
        expectInBounds(markSegment(band(2), 0, 0)).toBe(false);
    });

    it('accepts actions without a location', () => {
        expectInBounds(joinPuzzle('solve', -1)).toBe(true);
        expectInBounds(leavePuzzle()).toBe(true);
        expectInBounds(removeCursor()).toBe(true);
    });
});
