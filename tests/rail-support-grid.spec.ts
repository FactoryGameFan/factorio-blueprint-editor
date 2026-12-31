import { expect, test } from '@playwright/test'
import { encodeBlueprint, packVersion } from './helpers/encode-blueprint'
import { loadBlueprint, waitForEditor } from './helpers/fbe-test-api'
import { suppressOverlays } from './helpers/overlays'

// A rail support covers 3x3 tiles but is centered on a whole number, like a rail.
const TRACK = encodeBlueprint({
    item: 'blueprint',
    version: packVersion(2, 0, 55),
    entities: [
        {
            entity_number: 1,
            name: 'elevated-straight-rail',
            position: { x: 1, y: 1 },
            direction: 4,
        },
        { entity_number: 2, name: 'rail-support', position: { x: 12, y: 1 }, direction: 4 },
        // far out, so the view has room
        { entity_number: 3, name: 'wooden-chest', position: { x: -11.5, y: -11.5 } },
        { entity_number: 4, name: 'wooden-chest', position: { x: 24.5, y: 12.5 } },
    ],
})

test('a painted rail support lands a whole number of tiles from the rail', async ({ page }) => {
    await suppressOverlays(page)
    await waitForEditor(page)
    await loadBlueprint(page, TRACK)

    const [rail, support] = await page.evaluate(() =>
        [1, 2].map(n => window.__fbe_test.entityScreenPosition(n))
    )
    if (!rail || !support) throw new Error('the track did not load')
    const tile = (support.x - rail.x) / 11

    await page.mouse.move(support.x, support.y + tile)
    await expect.poll(() => page.evaluate(() => window.__fbe_test.hoveredEntityNumber())).toBe(2)
    await page.keyboard.press('KeyQ')
    for (const [dx, dy] of [
        [-6, 6],
        [1, 7],
        [6, 6],
    ]) {
        await page.mouse.move(rail.x + (dx + 0.3) * tile, rail.y + (dy + 0.3) * tile, { steps: 3 })
        await page.mouse.down()
        await page.mouse.up()
    }

    const offsets = await page.evaluate(() => {
        const first = window.__fbe_test.entityPosition(1)
        return [5, 6, 7].map(n => {
            const p = window.__fbe_test.entityPosition(n)
            return first && p ? [Math.abs(p.x - first.x) % 1, Math.abs(p.y - first.y) % 1] : null
        })
    })
    expect(offsets).toEqual([
        [0, 0],
        [0, 0],
        [0, 0],
    ])
})
