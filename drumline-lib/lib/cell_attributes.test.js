import { describe, expect, it } from 'vitest';
import {
    memoizedGenerateGridAttributes,
    memoizedLocationsForBand,
    memoizedLocationsForRow
} from './cell_attributes';

describe('rows', () => {
    it('go left to right', () => {
        expect(memoizedLocationsForRow(3, 0)).toEqual([
            [0, 0],
            [0, 1],
            [0, 2]
        ]);
    });
    it('skip the center cell', () => {
        expect(memoizedLocationsForRow(3, 1)).toEqual([
            [1, 0],
            [1, 2]
        ]);
    });
});

describe('bands', () => {
    it('go clockwise from the top left corner', () => {
        // prettier-ignore
        expect(memoizedLocationsForBand(5, 1)).toEqual([
            [1, 1], [1, 2], [1, 3],
            [2, 3],
            [3, 3], [3, 2], [3, 1],
            [2, 1]
        ]);
    });
});

describe.each([3, 5, 7, 15])('a grid of size %d', (size) => {
    const grid = memoizedGenerateGridAttributes(size);
    const center = (size - 1) / 2;
    const cells = grid.cells.flatMap((row, i) => row.map((cell, j) => ({ cell, at: [i, j] })));

    it('has one center cell, which counts as the last band', () => {
        expect(cells.filter(({ cell }) => cell.is_center).map(({ at }) => at)).toEqual([
            [center, center]
        ]);
        expect(grid.num_bands).toBe(center + 1);
        expect(grid.cells[center][center].band_group.index).toBe(center);
        expect(grid.cells[center][center].row_group.offset).toBe(-1);
    });

    it('puts every cell in exactly one band', () => {
        const in_bands = grid.locations_for_band.flat().map(String);
        expect(in_bands).toHaveLength(size * size);
        expect(new Set(in_bands).size).toBe(size * size);
    });

    it('gives each cell the offset at which its row and band list it', () => {
        for (const { cell, at } of cells) {
            const { band_group, row_group } = cell;
            expect(grid.locations_for_band[band_group.index][band_group.offset]).toEqual(at);
            if (!cell.is_center) {
                expect(grid.locations_for_row[row_group.index][row_group.offset]).toEqual(at);
            }
        }
    });

    it('wraps around bands, but stops at the ends of rows', () => {
        for (let band = 0; band < center; band++) {
            const locations = grid.locations_for_band[band];
            const first = grid.cells[band][band].band_group;
            expect(first.offset).toBe(0);
            expect(first.prev).toEqual(locations[locations.length - 1]);
            const [i, j] = first.prev;
            expect(grid.cells[i][j].band_group.next).toEqual([band, band]);
        }
        expect(grid.cells[0][0].row_group.prev).toEqual([0, 0]);
        expect(grid.cells[0][size - 1].row_group.next).toEqual([0, size - 1]);
        expect(grid.cells[center][center - 1].row_group.next).toEqual([center, center + 1]);
    });

    it('has four corners in each band, one on each side', () => {
        for (let band = 0; band < center; band++) {
            const far = size - 1 - band;
            const corners = cells
                .filter(({ cell }) => cell.band_group.index === band && cell.band_group.is_corner)
                .map(({ cell, at }) => [cell.band_group.side, ...at]);
            expect(corners).toHaveLength(4);
            expect(corners).toEqual(
                expect.arrayContaining([
                    ['top', band, band],
                    ['right', band, far],
                    ['bottom', far, far],
                    ['left', far, band]
                ])
            );
        }
    });
});
