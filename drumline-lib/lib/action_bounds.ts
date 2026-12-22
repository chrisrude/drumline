import { memoizedLocationsForBand, memoizedLocationsForRow } from './cell_attributes';
import type { GameActions } from './game_actions';
import type { ClueListIdentifier } from './puzzle';

export { CELL_TEXT_LENGTH, isActionInBounds };

// a cell holds exactly one character (or a space, when it is empty)
const CELL_TEXT_LENGTH = 1;

const _isIndex = (value: number, length: number): boolean =>
    Number.isInteger(value) && value >= 0 && value < length;

// number of cells which can hold answers in the given row or band, or 0 if
// there is no such row or band
const _groupLength = (clue_list: ClueListIdentifier, size: number): number => {
    const is_row = clue_list.kind === 'row';
    // the center cell is not a band
    const num_groups = is_row ? size : Math.floor((size - 1) / 2);
    if (!_isIndex(clue_list.index, num_groups)) {
        return 0;
    }
    const locations = is_row ? memoizedLocationsForRow : memoizedLocationsForBand;
    return locations(size, clue_list.index).length;
};

/**
 * Returns true if the action can be applied to a grid of the given size.
 *
 * stringToAction() checks that an action has the right shape.  This checks its
 * values, which it can't do since an action doesn't say how big the grid is.
 *
 * The client and the server must agree on this: the client waits for the server
 * to echo each action back, so it must never send one that the server will drop.
 */
const isActionInBounds = (action: GameActions, size: number): boolean => {
    switch (action.action) {
        case 'set':
        case 'clear':
        case 'cursor': {
            if (!_isIndex(action.row, size) || !_isIndex(action.col, size)) {
                return false;
            }
            if (action.action === 'cursor') {
                // the cursor may cross the center cell
                return true;
            }
            const center = Math.floor(size / 2);
            if (action.row === center && action.col === center) {
                return false;
            }
            return action.action === 'clear' || action.text.length === CELL_TEXT_LENGTH;
        }
        case 'markSegment': {
            const length = _groupLength(action, size);
            return (
                _isIndex(action.idx_cell_start, length) &&
                _isIndex(action.idx_cell_end, length) &&
                action.idx_cell_start <= action.idx_cell_end
            );
        }
        case 'clearSegment':
            return _isIndex(action.idx_cell, _groupLength(action, size));
        case 'joinPuzzle':
        case 'leavePuzzle':
        case 'removeCursor':
            return true;
    }
};
