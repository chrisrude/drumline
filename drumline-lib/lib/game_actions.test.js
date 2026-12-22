import { describe, expect, it } from 'vitest';
import {
    GAME_ACTIONS,
    actionToString,
    areActionsEqual,
    clear,
    clearSegment,
    cursor,
    joinPuzzle,
    leavePuzzle,
    markSegment,
    removeCursor,
    set,
    stringToAction
} from './game_actions';

const AT = { row: 1, col: 2 };
const ROW = { kind: 'row', index: 3 };

// for each action, an example and what else it could be: the same action with
// each one of its fields changed
const EXAMPLES = {
    joinPuzzle: [joinPuzzle('a', 4), [joinPuzzle('b', 4)]],
    leavePuzzle: [leavePuzzle(), []],
    set: [set(AT, 'A'), [set(AT, 'B'), set({ row: 0, col: 2 }, 'A'), set({ row: 1, col: 0 }, 'A')]],
    clear: [clear(AT), [clear({ row: 0, col: 2 }), clear({ row: 1, col: 0 })]],
    cursor: [cursor(AT), [cursor({ row: 0, col: 2 }), cursor({ row: 1, col: 0 })]],
    removeCursor: [removeCursor(), []],
    markSegment: [
        markSegment(ROW, 1, 2),
        [
            markSegment(ROW, 0, 2),
            markSegment(ROW, 1, 3),
            markSegment({ kind: 'band', index: 3 }, 1, 2),
            markSegment({ kind: 'row', index: 0 }, 1, 2)
        ]
    ],
    clearSegment: [
        clearSegment(ROW, 1),
        [
            clearSegment(ROW, 0),
            clearSegment({ kind: 'band', index: 3 }, 1),
            clearSegment({ kind: 'row', index: 0 }, 1)
        ]
    ]
};

it('has an example of every action', () => {
    expect(Object.keys(EXAMPLES).sort()).toEqual([...GAME_ACTIONS].sort());
});

describe.each(Object.entries(EXAMPLES))('%s', (_name, [action, others]) => {
    it('survives a round trip', () => {
        const sent = { ...action, user_id: 'someone' };
        expect(stringToAction(actionToString(sent))).toEqual(sent);
    });

    it('is rejected if any property is missing or has the wrong type', () => {
        for (const property of Object.keys(action)) {
            const missing = { ...action };
            delete missing[property];
            expect(() => stringToAction(JSON.stringify(missing)), property).toThrow();
            const wrong_type = { ...action, [property]: [] };
            expect(() => stringToAction(JSON.stringify(wrong_type)), property).toThrow();
        }
    });

    it('is equal only to the same action', () => {
        expect(areActionsEqual(action, { ...action })).toBe(true);
        expect(areActionsEqual(action, { ...action, user_id: 'someone else' })).toBe(false);
        for (const other of others) {
            expect(areActionsEqual(action, other), JSON.stringify(other)).toBe(false);
        }
        for (const [name, [other]] of Object.entries(EXAMPLES)) {
            expect(areActionsEqual(action, other), name).toBe(name === action.action);
        }
    });

    it('matches any change_count with -1, but not two different counts', () => {
        const with_count = (change_count) => ({ ...action, change_count });
        expect(areActionsEqual(with_count(-1), with_count(7))).toBe(true);
        expect(areActionsEqual(with_count(7), with_count(-1))).toBe(true);
        expect(areActionsEqual(with_count(7), with_count(7))).toBe(true);
        expect(areActionsEqual(with_count(7), with_count(8))).toBe(false);
    });
});

describe('action ids', () => {
    it('are part of what makes two actions the same', () => {
        const a = { ...clear(AT), action_id: 'a' };
        expect(areActionsEqual(a, { ...a })).toBe(true);
        expect(areActionsEqual(a, { ...a, action_id: 'b' })).toBe(false);
        expect(areActionsEqual(a, clear(AT))).toBe(false);
    });
    it('are optional, but must be strings', () => {
        const action = { ...clear(AT), action_id: 'a' };
        expect(stringToAction(actionToString(action))).toEqual(action);
        expect(() => stringToAction(JSON.stringify({ ...action, action_id: 1 }))).toThrow();
        const join = joinPuzzle('solve', 3, 'a');
        expect(stringToAction(actionToString(join))).toEqual(join);
        expect(() => stringToAction(JSON.stringify({ ...join, last_action_id: 1 }))).toThrow();
    });
});

describe('stringToAction', () => {
    it('rejects anything which is not a known action', () => {
        for (const bad of ['', 'null', '1', '[]', '{}', '{"action":"explode"}', '{"action":1}']) {
            expect(() => stringToAction(bad), bad).toThrow();
        }
        expect(() => stringToAction(null)).toThrow();
    });

    it('rejects a clue list which is not a row or band', () => {
        const action = { ...clearSegment(ROW, 1), kind: 'column' };
        expect(() => stringToAction(JSON.stringify(action))).toThrow();
    });
});
