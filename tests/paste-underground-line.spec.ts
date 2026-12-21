import { test, expect } from '@playwright/test'
import { encodeBlueprint as encode, packVersion as version } from './helpers/encode-blueprint'
import { loadBlueprint, waitForEditor } from './helpers/fbe-test-api'
import { suppressOverlays } from './helpers/overlays'

/*
    The line a paste preview draws from an underground to the partner it will
    pair with (#557). The preview kept its own copy of the search rule and
    flipped an output's direction before asking, so it looked for a belt facing
    the other way: no line to the real partner, and one to a belt that is not.

    Each case copies entity 1 and holds the preview over a tile 3 away from
    entity 2. Entity 1 sits 4 rows off, so it can never be the partner itself.
    The input and pipe cases are controls, which drew their line before too.

    What pairs is measured: tools/oracle/fixtures/underground-type.json.
*/

type Page = import('@playwright/test').Page
type Underground = { name: string; direction: number; type?: 'input' | 'output' }

const EAST = 4
const WEST = 12

const belt = (direction: number, type: 'input' | 'output'): Underground => ({
    name: 'underground-belt',
    direction,
    type,
})
const pipe = (direction: number): Underground => ({ name: 'pipe-to-ground', direction })

const CASES: { label: string; copied: Underground; placed: Underground; dx: number; n: number }[] =
    [
        {
            label: 'an output downstream of its input draws the line',
            copied: belt(EAST, 'output'),
            placed: belt(EAST, 'input'),
            dx: 3,
            n: 1,
        },
        {
            label: 'an output draws no line to an output facing the other way',
            copied: belt(EAST, 'output'),
            placed: belt(WEST, 'output'),
            dx: 3,
            n: 0,
        },
        {
            label: 'an input upstream of its output draws the line',
            copied: belt(EAST, 'input'),
            placed: belt(EAST, 'output'),
            dx: -3,
            n: 1,
        },
        {
            label: 'a pipe to ground draws the line to the pipe facing away from it',
            copied: pipe(EAST),
            placed: pipe(WEST),
            dx: 3,
            n: 1,
        },
    ]

const lineCount = (page: Page): Promise<number> =>
    page.evaluate(() => window.__fbe_test.undergroundLineCount())

async function screenOf(page: Page, n: number): Promise<{ x: number; y: number }> {
    const at = await page.evaluate((n: number) => window.__fbe_test.entityScreenPosition(n), n)
    if (!at) throw new Error(`entity ${n} is not on screen`)
    return at
}

for (const { label, copied, placed, dx, n } of CASES) {
    test(`pasting ${label}`, async ({ page }) => {
        const pageErrors: string[] = []
        page.on('pageerror', e => pageErrors.push(String(e)))

        await suppressOverlays(page)
        await waitForEditor(page)
        await loadBlueprint(
            page,
            encode({
                item: 'blueprint',
                version: version(2, 0, 55),
                entities: [
                    { entity_number: 1, position: { x: 0.5, y: 0.5 }, ...copied },
                    { entity_number: 2, position: { x: 0.5, y: 4.5 }, ...placed },
                ],
            })
        )

        const from = await screenOf(page, 1)
        const target = await screenOf(page, 2)
        const tile = (target.y - from.y) / 4

        // Ctrl-drag over entity 1 alone, which leaves it in the paste preview.
        await page.mouse.move(from.x, from.y)
        await page.keyboard.down('Control')
        await page.mouse.down()
        await page.mouse.move(from.x + 4, from.y + 4)
        await page.mouse.up()
        await page.keyboard.up('Control')
        expect(await page.evaluate(() => window.__fbe_test.editorMode())).toBe('PAINT')

        // Off to the side of everything first, so a line left over from the
        // copy cannot be the one counted below.
        await page.mouse.move(from.x, from.y - 3 * tile)
        await expect.poll(() => lineCount(page)).toBe(0)

        await page.mouse.move(target.x + dx * tile, target.y)
        // The preview follows on the next tick, and one case expects nothing
        // to change, so wait for frames rather than polling for the answer.
        await page.evaluate(
            () =>
                new Promise<void>(done => {
                    requestAnimationFrame(() => requestAnimationFrame(() => done()))
                })
        )
        expect(await lineCount(page)).toBe(n)
        expect(pageErrors).toEqual([])
    })
}
