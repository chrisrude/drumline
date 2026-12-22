import { expect, test, type Page } from '@playwright/test';

// These use the real server: see playwright.config.js.

const ADMIN = '7c1dbb8e-4f8a-4a53-9b0e-0d3c5a1f2e10';

const puzzle = (name: string) => `ROWS
1 a first row of ${name}
2 a second row
3 a third row
BANDS
A a the band`;

// Enters a new puzzle, and returns its url.  It's a different one each time, since an
// old one would come with its solve, and belong to whoever entered it first.
const enterPuzzle = async (page: Page): Promise<string> => {
    const name = crypto.randomUUID();
    await page.goto('/');
    await page.getByRole('textbox').fill(puzzle(name));
    await page.getByRole('button', { name: "let's play" }).click();
    await expect(page.getByText(`first row of ${name}`)).toBeVisible();
    return page.url();
};

const cell = (page: Page, i: number) => page.locator('.letter').nth(i);

const type = async (page: Page, i: number, text: string) => {
    await cell(page, i).click();
    await page.keyboard.press(text);
};

test('two people solve a puzzle together', async ({ browser }) => {
    const [a, b] = await Promise.all([
        browser.newContext().then((context) => context.newPage()),
        browser.newContext().then((context) => context.newPage())
    ]);
    const url = await enterPuzzle(a);
    await type(a, 0, 'X');
    await expect(cell(a, 0)).toContainText('X');

    // b sees what a did before, and then what a does
    await b.goto(url);
    await expect(cell(b, 0)).toContainText('X');
    await type(b, 8, 'Y');
    await expect(cell(a, 8)).toHaveText('Y');
    await type(a, 8, 'Z');
    await expect(cell(b, 8)).toHaveText('Z');

    // b sees a's cursor until a leaves
    await expect(b.locator('.hasCursor')).toHaveCount(1);
    await a.close();
    await expect(b.locator('.hasCursor')).toHaveCount(0);

    // b's letters are still there after a reload, and again without what b has saved
    await b.reload();
    await expect(cell(b, 8)).toHaveText('Z');
    await b.evaluate(() => window.localStorage.clear());
    await b.reload();
    await expect(cell(b, 0)).toContainText('X');
    await expect(cell(b, 8)).toHaveText('Z');
});

test('your puzzles are listed on the front page', async ({ page }) => {
    await enterPuzzle(page);
    await page.goto('/#/');
    await page.reload();
    await expect(page.locator('.puzzle-list-all a')).toHaveCount(1);
    await page.locator('.puzzle-list-all a').click();
    await expect(page.getByText('first row of')).toBeVisible();
});

test('an admin clears a solve while people are playing', async ({ page, browser, request }) => {
    const url = await enterPuzzle(page);
    const other = await (await browser.newContext()).newPage();
    await other.goto(url);
    await type(page, 8, 'X');
    // so the server has it
    await expect(cell(other, 8)).toHaveText('X');

    const solve_id = decodeURIComponent(url.split('/').pop()!);
    const response = await request.post('/api/admin/clear-solves', {
        data: { private_uuid: ADMIN, solve_id }
    });
    expect(await response.json()).toEqual({ result: 'OK', cleared: 1 });
    await expect(cell(page, 8)).toHaveText('');
    await expect(cell(other, 8)).toHaveText('');

    // and they can carry on
    await type(page, 8, 'Y');
    await expect(cell(other, 8)).toHaveText('Y');
});
