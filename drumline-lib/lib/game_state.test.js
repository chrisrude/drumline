import { beforeEach, describe, expect, it } from 'vitest';
import { clear, clearSegment, cursor, markSegment, removeCursor, set } from './game_actions';
import { AnswerSegments, GameState } from './game_state';
import { set_from_json_struct, to_json_struct } from './game_state_json';

const SIZE = 5;
const ROW = { kind: 'row', index: 1 };

const segment = (idx_start, idx_end) => ({ idx_start, idx_end });

const fill = (state) => {
    for (let row = 0; row < SIZE; row++) {
        for (let col = 0; col < SIZE; col++) {
            if (row !== 2 || col !== 2) {
                state.apply(set({ row, col }, 'A'));
            }
        }
    }
};

describe('AnswerSegments', () => {
    let segments;
    beforeEach(() => {
        segments = new AnswerSegments();
        segments.markSegment(segment(6, 8));
        segments.markSegment(segment(1, 3));
    });

    it('keeps segments in order', () => {
        expect(segments.segments).toEqual([segment(1, 3), segment(6, 8)]);
        expect(segments.numAnsweredCells()).toBe(6);
    });

    it.each([
        ['between', segment(4, 5), [segment(1, 3), segment(4, 5), segment(6, 8)]],
        ['touching the end of one', segment(3, 5), [segment(3, 5), segment(6, 8)]],
        ['touching the start of one', segment(4, 6), [segment(1, 3), segment(4, 6)]],
        ['inside one', segment(7, 7), [segment(1, 3), segment(7, 7)]],
        ['around one', segment(5, 9), [segment(1, 3), segment(5, 9)]],
        ['equal to one', segment(1, 3), [segment(1, 3), segment(6, 8)]],
        ['across both', segment(3, 6), [segment(3, 6)]]
    ])('replaces what a new segment overlaps: %s', (_name, added, expected) => {
        segments.markSegment(added);
        expect(segments.segments).toEqual(expected);
    });

    it('clears the segment which contains a cell', () => {
        segments.clearSegment(4);
        expect(segments.segments).toHaveLength(2);
        segments.clearSegment(3);
        expect(segments.segments).toEqual([segment(6, 8)]);
    });

    it('describes a cell', () => {
        // [in an answer, starts it, ends it]
        expect(segments.in_answer_at_offset(0)).toEqual([false, false, false]);
        expect(segments.in_answer_at_offset(1)).toEqual([true, true, false]);
        expect(segments.in_answer_at_offset(2)).toEqual([true, false, false]);
        expect(segments.in_answer_at_offset(3)).toEqual([true, false, true]);
    });
});

describe('GameState', () => {
    let state;
    beforeEach(() => {
        state = new GameState(SIZE, 'solve');
    });

    it('sets and clears cells', () => {
        state.apply(set({ row: 0, col: 1 }, 'A'));
        expect(state.cell([0, 1]).text).toBe('A');
        expect(state.cell([1, 0]).is_filled()).toBe(false);
        state.apply(clear({ row: 0, col: 1 }));
        expect(state.cell([0, 1]).is_filled()).toBe(false);
    });

    it('is solved when every cell but the center is filled', () => {
        fill(state);
        expect(state.is_solved).toBe(true);
        state.apply(clear({ row: 4, col: 4 }));
        expect(state.is_solved).toBe(false);
    });

    it('marks and clears segments in rows and bands', () => {
        const band = { kind: 'band', index: 1 };
        state.apply(markSegment(ROW, 0, 2));
        state.apply(markSegment(band, 3, 7));
        expect(state.row_answer_segments[1].segments).toEqual([segment(0, 2)]);
        expect(state.band_answer_segments[1].segments).toEqual([segment(3, 7)]);
        state.apply(clearSegment(ROW, 1));
        expect(state.row_answer_segments[1].segments).toEqual([]);
        expect(state.band_answer_segments[1].segments).toHaveLength(1);
    });

    it('tracks a cursor for each user', () => {
        state.apply({ ...cursor({ row: 0, col: 1 }), user_id: 'a' });
        state.apply({ ...cursor({ row: 2, col: 3 }), user_id: 'b' });
        state.apply({ ...cursor({ row: 0, col: 2 }), user_id: 'a' });
        expect([...state.cursors]).toEqual([
            ['a', [0, 2]],
            ['b', [2, 3]]
        ]);
        state.apply({ ...removeCursor(), user_id: 'a' });
        expect([...state.cursors.keys()]).toEqual(['b']);
    });

    it('copies are independent', () => {
        fill(state);
        state.apply(markSegment(ROW, 0, 2));
        const copy = new GameState(SIZE, 'solve');
        copy.copy_from(state);
        expect(to_json_struct(copy)).toEqual(to_json_struct(state));
        expect(copy.is_solved).toBe(true);

        copy.apply(set({ row: 0, col: 0 }, 'Z'));
        copy.apply(clearSegment(ROW, 0));
        expect(state.cell([0, 0]).text).toBe('A');
        expect(state.row_answer_segments[1].segments).toHaveLength(1);
    });
});

describe('game state json', () => {
    let json;
    beforeEach(() => {
        const state = new GameState(SIZE, 'solve');
        state.apply(set({ row: 0, col: 1 }, 'A'));
        state.apply(markSegment(ROW, 0, 2));
        state.apply(markSegment({ kind: 'band', index: 0 }, 3, 15));
        json = JSON.parse(JSON.stringify(to_json_struct(state)));
    });

    it('survives a round trip', () => {
        const state = new GameState(SIZE, 'solve');
        set_from_json_struct(json, state);
        expect(to_json_struct(state)).toEqual(json);
        expect(state.cell([0, 1]).text).toBe('A');
    });

    it.each([
        ['a missing row', (json) => json.grid.pop()],
        ['a short row', (json) => json.grid[3].pop()],
        ['text which is not a string', (json) => (json.grid[3][3] = null)],
        ['text which is too long', (json) => (json.grid[3][3] = 'AB')],
        ['a missing row of segments', (json) => json.row_segments.pop()],
        ['an extra band of segments', (json) => json.band_segments.push([])],
        ['a segment past the end', (json) => (json.row_segments[1][0].idx_end = 5)],
        ['a backwards segment', (json) => (json.band_segments[0][0].idx_start = 16)]
    ])('rejects %s, and changes nothing', (_name, break_it) => {
        break_it(json);
        const state = new GameState(SIZE, 'solve');
        expect(() => set_from_json_struct(json, state)).toThrow();
        expect(to_json_struct(state)).toEqual(to_json_struct(new GameState(SIZE, 'solve')));
    });
});
