import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';

type Message = { action: string; change_count: number; text?: string };
type Socket = { ws: WebSocketRoute; sent: Message[] };

// The smallest puzzle: 3x3, with one band around the center cell.
const PUZZLE = `ROWS
1 a first row
2 a second row
3 a third row
BANDS
A a the band`;

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
const OTHER_USER = '00000000-0000-5000-8000-000000000000';

const setAction = (row: number, col: number, text: string, change_count: number) =>
    JSON.stringify({ action: 'set', user_id: OTHER_USER, change_count, row, col, text });

// Opens the puzzle with a stand-in for the server.  Returns the sockets which the
// client opened, each with the messages it sent.
const openPuzzle = async (page: Page): Promise<Socket[]> => {
    const sockets: Socket[] = [];
    await page.route('**/puzzles/test', (route) =>
        route.fulfill({ headers: CORS, json: { puzzle: { original_text: PUZZLE } } })
    );
    await page.routeWebSocket(/.*/, (ws) => {
        const socket: Socket = { ws, sent: [] };
        sockets.push(socket);
        ws.onMessage((message) => socket.sent.push(JSON.parse(message.toString())));
    });
    await page.goto('/#/puzzles/3/test');
    await expect(page.getByText('second row')).toBeVisible();
    await expect.poll(() => sockets[0]?.sent.length).toBeGreaterThan(0);
    return sockets;
};

const sentText = (socket: Socket) =>
    socket.sent.filter((a) => a.action === 'set').map((a) => a.text);

test('typing fills in the row, skipping the center cell', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const [socket] = await openPuzzle(page);

    const cells = page.locator('.letter');
    await expect(cells).toHaveCount(9);
    await cells.nth(3).click(); // left of the center
    await page.keyboard.press('Space'); // a click selects the band; switch to the row
    await page.keyboard.press('X');
    await expect(cells.nth(3)).toHaveText('X');
    await page.keyboard.press('Y');
    await expect(cells.nth(5)).toHaveText('Y');

    // the arrow keys do go through the center, but typing there does nothing
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Z');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('W');
    await expect(cells.nth(3)).toHaveText('W');
    expect(sentText(socket)).toEqual(['X', 'Y', 'W']);
    expect(errors).toEqual([]);
});

test('starts again when the solve was cleared on the server', async ({ page }) => {
    const sockets = await openPuzzle(page);
    const cells = page.locator('.letter');
    sockets[0].ws.send(setAction(0, 1, 'Q', 0));
    await expect(cells.nth(1)).toHaveText('Q');

    // an action count that we've already had: this is a different solve now
    sockets[0].ws.send(setAction(0, 2, 'R', 0));
    await expect
        .poll(() => sockets[1]?.sent[0])
        .toMatchObject({
            action: 'joinPuzzle',
            change_count: -1
        });
    sockets[1].ws.send(setAction(0, 2, 'R', 0));
    await expect(cells.nth(2)).toHaveText('R');
    await expect(cells.nth(1)).toHaveText('');
});
