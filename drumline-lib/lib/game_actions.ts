export {
    GAME_ACTIONS,
    WS_CLOSE_RESYNC,
    actionToString,
    areActionsEqual,
    clear,
    clearSegment,
    cursor,
    joinPuzzle,
    leavePuzzle,
    markSegment,
    newActionId,
    removeCursor,
    set,
    stringToAction
};
export type {
    ClearActionType,
    ClearSegmentActionType,
    ClueListActionType,
    CreatePuzzleActionType,
    CursorActionType,
    GameActionKinds,
    GameActionType,
    GameActions,
    GridActionType,
    GridLocationType,
    JoinPuzzleActionType,
    LeavePuzzleActionType,
    MarkSegmentActionType,
    RemoveCursorActionType,
    SetActionType,
    SolveIdActionType
};
import { v4 as uuidv4 } from 'uuid';
import type { ClueListIdentifier } from './puzzle';
import { validateProperties } from './validation';

// these actions change the game state
type GameActions =
    | JoinPuzzleActionType
    | LeavePuzzleActionType
    | SetActionType
    | ClearActionType
    | CursorActionType
    | RemoveCursorActionType
    | MarkSegmentActionType
    | ClearSegmentActionType;

const GAME_ACTIONS = [
    'joinPuzzle',
    'leavePuzzle',
    'set',
    'clear',
    'cursor',
    'removeCursor',
    'markSegment',
    'clearSegment'
] as const;

// The server closes a WebSocket with this code to say that the client's copy of
// the solve is out of date, and it should drop it and join again from the start.
const WS_CLOSE_RESYNC = 4001;

const newActionId = (): string => uuidv4();

type GameActionKinds = (typeof GAME_ACTIONS)[number];
type GameActionType = {
    action: GameActionKinds;
    user_id: string;
    change_count: number;

    // Set by the client on each action that the server will store, so that the
    // server can tell when it is sent the same one twice.
    action_id?: string;
};

type CreatePuzzleActionType = GameActionType & {
    action: 'createPuzzle';
    change_count: -1;
    puzzle_input: string;
};

type SolveIdActionType = GameActionType & {
    solve_id: string;
};

type JoinPuzzleActionType = SolveIdActionType & {
    action: 'joinPuzzle';

    // The action_id of the last action that the client has, whose number is
    // change_count.  If the server has another action there, then the solve was
    // cleared, and the client's copy is of the old one.
    last_action_id?: string;
};

type LeavePuzzleActionType = GameActionType & {
    action: 'leavePuzzle';
};

type GridLocationType = {
    row: number;
    col: number;
};

// takes an i,j location on the grid
type GridActionType = GameActionType & GridLocationType;

// takes a clue list identifier
type ClueListActionType = GameActionType & ClueListIdentifier;

// grid actions
type SetActionType = GridActionType & {
    action: 'set';
    text: string;
};

type ClearActionType = GridActionType & {
    action: 'clear';
};

type CursorActionType = GridActionType & {
    action: 'cursor';
};

type RemoveCursorActionType = GameActionType & {
    action: 'removeCursor';
};

// clue list actions
type MarkSegmentActionType = ClueListActionType & {
    action: 'markSegment';
    idx_cell_start: number;
    idx_cell_end: number;
};

type ClearSegmentActionType = ClueListActionType & {
    action: 'clearSegment';
    idx_cell: number;
};

function set(at: GridLocationType, text: string): SetActionType {
    return {
        action: 'set',
        user_id: '',
        change_count: -1,
        row: at.row,
        col: at.col,
        text
    };
}

function clear(at: GridLocationType): ClearActionType {
    return {
        action: 'clear',
        user_id: '',
        change_count: -1,
        row: at.row,
        col: at.col
    };
}

function cursor(at: GridLocationType): CursorActionType {
    return {
        action: 'cursor',
        user_id: '',
        change_count: -1,
        row: at.row,
        col: at.col
    };
}

function removeCursor(): RemoveCursorActionType {
    return {
        action: 'removeCursor',
        user_id: '',
        change_count: -1
    };
}

function markSegment(
    clue_list: ClueListIdentifier,
    idx_cell_start: number,
    idx_cell_end: number
): MarkSegmentActionType {
    return {
        action: 'markSegment',
        user_id: '',
        change_count: -1,
        index: clue_list.index,
        kind: clue_list.kind,
        idx_cell_start,
        idx_cell_end
    };
}

function clearSegment(clue_list: ClueListIdentifier, idx_cell: number): ClearSegmentActionType {
    return {
        action: 'clearSegment',
        user_id: '',
        change_count: -1,
        index: clue_list.index,
        kind: clue_list.kind,
        idx_cell
    };
}

// known_change_count is the number of the last action which the client has, or -1
function joinPuzzle(
    solve_id: string,
    known_change_count: number,
    last_action_id?: string
): JoinPuzzleActionType {
    return {
        action: 'joinPuzzle',
        user_id: '',
        change_count: known_change_count,
        solve_id,
        ...(last_action_id === undefined ? {} : { last_action_id })
    };
}

function leavePuzzle(): LeavePuzzleActionType {
    return {
        action: 'leavePuzzle',
        user_id: '',
        change_count: -1
    };
}

function stringToAction(str: string): GameActions {
    if (str === null) {
        throw new Error('Invalid action: (null)');
    }
    const numProperties = [];
    const strProperties = [];

    const obj = JSON.parse(str);

    // it should have an "action" property.  Check this early
    // so we know what other properties to look for.
    validateProperties(obj, [], ['action']);
    switch (obj.action) {
        case 'set':
            strProperties.push('text');
        // fall through
        case 'clear':
        case 'cursor':
            numProperties.push('col');
            numProperties.push('row');
            break;
        case 'markSegment':
            numProperties.push('idx_cell_start');
            numProperties.push('idx_cell_end');
            numProperties.push('index');
            strProperties.push('kind');
            break;
        case 'clearSegment':
            numProperties.push('idx_cell');
            numProperties.push('index');
            strProperties.push('kind');
            break;
        case 'joinPuzzle':
            strProperties.push('solve_id');
            break;
        case 'leavePuzzle':
        case 'removeCursor':
            break;
        default:
            throw new Error('Invalid action: ' + str);
    }
    strProperties.push('user_id');
    numProperties.push('change_count');

    for (const optional of ['action_id', 'last_action_id']) {
        if (obj[optional] !== undefined) {
            strProperties.push(optional);
        }
    }

    validateProperties(obj, numProperties, strProperties);

    // check "kind" enumeration if it should exist
    if (strProperties.includes('kind')) {
        if (obj.kind !== 'row' && obj.kind !== 'band') {
            throw new Error('Invalid action: ' + str);
        }
    }
    return obj;
}

function actionToString(action: GameActions): string {
    return JSON.stringify(action);
}

function areActionsEqual(a: GameActions, b: GameActions): boolean {
    if (a.user_id !== b.user_id) {
        return false;
    }
    if (a.action !== b.action) {
        return false;
    }
    if (a.action_id !== b.action_id) {
        return false;
    }
    if (a.change_count !== b.change_count) {
        // the change_count of -1 will match anything
        if (a.change_count !== -1 && b.change_count !== -1) {
            return false;
        }
    }
    switch (a.action) {
        case 'set':
            const set_a = a as SetActionType;
            const set_b = b as SetActionType;
            if (set_a.text !== set_b.text) {
                return false;
            }
        // fall through on purpose
        case 'clear':
        case 'cursor':
            const grid_a = a as GridActionType;
            const grid_b = b as GridActionType;
            if (grid_a.row !== grid_b.row) {
                return false;
            }
            if (grid_a.col !== grid_b.col) {
                return false;
            }
            break;

        case 'markSegment':
            const mark_a = a as MarkSegmentActionType;
            const mark_b = b as MarkSegmentActionType;
            if (mark_a.idx_cell_start !== mark_b.idx_cell_start) {
                return false;
            }
            if (mark_a.idx_cell_end !== mark_b.idx_cell_end) {
                return false;
            }
        // fall through
        case 'clearSegment':
            const clue_a = a as ClueListActionType;
            const clue_b = b as ClueListActionType;
            if (clue_a.index !== clue_b.index) {
                return false;
            }
            if (clue_a.kind !== clue_b.kind) {
                return false;
            }
            if ('clearSegment' == a.action) {
                const clear_a = a as ClearSegmentActionType;
                const clear_b = b as ClearSegmentActionType;
                if (clear_a.idx_cell !== clear_b.idx_cell) {
                    return false;
                }
            }
            break;
        case 'joinPuzzle':
            const solve_id_a = a as SolveIdActionType;
            const solve_id_b = b as SolveIdActionType;
            if (solve_id_a.solve_id !== solve_id_b.solve_id) {
                return false;
            }
            break;
        case 'leavePuzzle':
        case 'removeCursor':
            break;
    }

    return true;
}
