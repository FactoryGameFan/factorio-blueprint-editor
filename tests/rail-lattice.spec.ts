import { test, expect, type Page } from '@playwright/test'
import { encodeBlueprint, packVersion } from './helpers/encode-blueprint'
import { loadBlueprint, waitForEditor } from './helpers/fbe-test-api'
import { suppressOverlays } from './helpers/overlays'

/*
    Each rail type sits on its own half of the 2-tile rail grid (#686), so a
    diagonal rail beside a cardinal one has to land an odd number of tiles from
    it. The rule itself is checked against the game in rail-lattice.test.ts.
    These two are for the places only a pointer reaches: painting and pasting.
*/

const TRACK = encodeBlueprint({
    item: 'blueprint',
    version: packVersion(2, 0, 55),
    entities: [
        { entity_number: 1, name: 'straight-rail', position: { x: 1, y: 1 } },
        { entity_number: 2, name: 'straight-rail', position: { x: 12, y: 0 }, direction: 2 },
        // far out, so the view has room
        { entity_number: 3, name: 'wooden-chest', position: { x: -11.5, y: -11.5 } },
        { entity_number: 4, name: 'wooden-chest', position: { x: 24.5, y: 12.5 } },
    ],
})

async function at(page: Page, n: number): Promise<{ x: number; y: number }> {
    const position = await page.evaluate(id => window.__fbe_test.entityScreenPosition(id), n)
    if (!position) throw new Error(`no entity ${n}`)
    return position
}

/** Every new diagonal rail's offset from the cardinal one, which must be odd. */
async function newOffsets(page: Page): Promise<number[][]> {
    return page.evaluate(() => {
        const first = window.__fbe_test.entityPosition(1)
        const offsets = []
        for (let n = 5; n < 40; n++) {
            const p = window.__fbe_test.entityPosition(n)
            if (first && p) offsets.push([Math.abs(p.x - first.x) % 2, Math.abs(p.y - first.y) % 2])
        }
        return offsets
    })
}

/** Clicks at pointer positions on both halves of the grid in x and in y. */
async function placeOnBothHalves(page: Page): Promise<void> {
    const rail = await at(page, 1)
    const tile = ((await at(page, 2)).x - rail.x) / 11
    for (const [dx, dy] of [
        [-6, 6],
        [1, 7],
        [6, 7],
        [13, 6],
    ]) {
        await page.mouse.move(rail.x + (dx + 0.3) * tile, rail.y + (dy + 0.3) * tile, { steps: 3 })
        await page.mouse.down()
        await page.mouse.up()
    }
}

test('a painted diagonal rail lands on its own half of the grid', async ({ page }) => {
    await suppressOverlays(page)
    await waitForEditor(page)
    await loadBlueprint(page, TRACK)

    const diagonal = await at(page, 2)
    await page.mouse.move(diagonal.x, diagonal.y)
    await expect.poll(() => page.evaluate(() => window.__fbe_test.hoveredEntityNumber())).toBe(2)
    await page.keyboard.press('KeyQ')
    await placeOnBothHalves(page)

    expect(await newOffsets(page)).toEqual([
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
    ])
})

test('a pasted diagonal rail lands on its own half of the grid', async ({ page }) => {
    await suppressOverlays(page)
    await waitForEditor(page)
    await loadBlueprint(page, TRACK)

    const rail = await at(page, 1)
    const diagonal = await at(page, 2)
    const tile = (diagonal.x - rail.x) / 11
    await page.mouse.move(diagonal.x - 2 * tile, diagonal.y - 2 * tile)
    await page.keyboard.down('Control')
    await page.mouse.down()
    await page.mouse.move(diagonal.x + 2 * tile, diagonal.y + 2 * tile, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Control')
    await placeOnBothHalves(page)

    expect(await newOffsets(page)).toEqual([
        [1, 1],
        [1, 1],
        [1, 1],
        [1, 1],
    ])
})
