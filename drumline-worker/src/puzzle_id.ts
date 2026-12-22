import { to_emojis } from './emoji';

export { puzzle_id_for };

// 128 bits, which makes 13 emoji
const ID_BYTES = 16;

// The same text always has the same id, so entering a puzzle that someone else has entered already finds
// theirs. The salt keeps others from working out a puzzle's id, and so finding its solve, from its text.
const puzzle_id_for = async (original_text: string, salt: string): Promise<string> => {
    const data = new TextEncoder().encode(original_text + salt);
    const hash = await crypto.subtle.digest('SHA-512', data);
    return to_emojis(new Uint8Array(hash, 0, ID_BYTES));
};
