// The API is public and has no logins, and use beyond what the plan includes is billed, so everything that a
// client can make us store or do has a limit. Each is far above what players need.

// a puzzle's clue text, in characters. The largest sample puzzle is around 3,000.
export const MAX_PUZZLE_TEXT = 32_768;
// a request's body, in bytes: a puzzle's text, with room for its encoding as UTF-8 and JSON
export const MAX_BODY_BYTES = 4 * MAX_PUZZLE_TEXT;
// new puzzles, from everyone together
export const MAX_NEW_PUZZLES_PER_HOUR = 100;

// a WebSocket message, in characters. The longest, joinPuzzle, is about 250.
export const MAX_MESSAGE = 1024;
// WebSockets connected to one solve
export const MAX_SOCKETS_PER_SOLVE = 100;
// actions stored for one solve. A 21x21 grid has 440 cells.
export const MAX_ACTIONS_PER_SOLVE = 20_000;
// Messages from one WebSocket: this many at once, and this many per second after that. A key held down sends
// about 60 a second, and a client which was offline sends everything it has saved up.
export const MESSAGE_BURST = 1000;
export const MESSAGES_PER_SECOND = 100;
