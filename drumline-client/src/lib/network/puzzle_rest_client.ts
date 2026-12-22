import { Puzzle, UserId, type PuzzleListInfo } from '@chrisrude/drumline-lib';

export { puzzles_create, puzzles_delete, puzzles_list, puzzles_read };
export type { PuzzleListResponse };

const HEADERS: HeadersInit = {
    'Content-Type': 'application/json'
};

//////

// POST /api/puzzles/list
// 200 - ok
// res.send({
//     result: 'OK',
//     puzzle_list: [PuzzleListInfo]
// });
type PuzzleListResponse = {
    result: 'OK';
    puzzle_list: PuzzleListInfo[];
};
const puzzles_list = async (user_id: UserId, base_url?: string): Promise<PuzzleListInfo[]> => {
    // a POST, so that the private uuid isn't in the url
    const url = (base_url ?? '') + '/puzzles/list';
    const response = await fetch(url, {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify({ private_uuid: user_id.private_uuid })
    });
    if (!response.ok) {
        throw new Error(`list: ${response.status} ${response.statusText}`);
    }
    const json = (await response.json()) as PuzzleListResponse;
    return json.puzzle_list;
};

// puzzle crud
// input:
//   input_text: string
//   private_uuid: string
//
// POST /api/puzzles
// 201 - ok
// 400 - bad input
// 429 - too many new puzzles; try later
//
// body is json, {input_text: string}
// res.send({
//     result: 'OK',
//     puzzle_id: puzzle_id
// });
const puzzles_create = async (
    input_text: string,
    user_id: UserId,
    base_url?: string
): Promise<string> => {
    const url = (base_url ?? '') + '/puzzles';
    const response = await fetch(url, {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify({
            input_text,
            private_uuid: user_id.private_uuid
        })
    });
    if (!response.ok) {
        throw new Error(`create: ${response.status} ${response.statusText}`);
    }
    return (await response.json()).puzzle_id;
};

// GET /api/puzzles/:id
// 200 - ok
// 404 - not found
// res.send({
//     result: 'OK',
//     puzzle: puzzle
// });
const puzzles_read = async (id: string, base_url?: string): Promise<Puzzle> => {
    const url = (base_url ?? '') + `/puzzles/${encodeURIComponent(id)}`;
    const response = await fetch(url, {
        method: 'GET',
        headers: HEADERS
    });
    if (!response.ok) {
        throw new Error(`read: ${response.status} ${response.statusText}`);
    }
    const puzzle_json = (await response.json()).puzzle;
    const puzzle = new Puzzle(puzzle_json.original_text);
    return puzzle;
};

// DELETE /api/puzzles/:id
// 200 - ok
// 401 - not logged in
// 404 - not owner of puzzle / puzzle doesn't exist
// res.send({
//     result: 'OK'
// });
const puzzles_delete = async (id: string, user_id: UserId, base_url?: string): Promise<void> => {
    const url = (base_url ?? '') + `/puzzles/${encodeURIComponent(id)}`;
    const response = await fetch(url, {
        method: 'DELETE',
        headers: HEADERS,
        body: JSON.stringify({
            private_uuid: user_id.private_uuid
        })
    });
    if (!response.ok) {
        throw new Error(`delete: ${response.status} ${response.statusText}`);
    }
    return;
};
