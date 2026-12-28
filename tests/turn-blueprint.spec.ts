import { Page, expect, test } from '@playwright/test'
import { decodeBlueprintString, encodeBlueprint, packVersion } from './helpers/encode-blueprint'
import { waitForEditor } from './helpers/fbe-test-api'
import { suppressOverlays } from './helpers/overlays'
import { recordToasts, toastsSoFar } from './helpers/toast-log'
import { BAR_PADDING, BAR_SLOT_PITCH, BAR_SLOT_SIZE } from '../packages/editor/src/UI/barLayout'

/*
    The four buttons that turn the whole blueprint. What the game does to each
    entity and grid is in tools/oracle/fixtures/turn-blueprint.json.
*/
const BUTTONS = {
    undo: [3, 0],
    redo: [3, 1],
    flipH: [4, 0],
    flipV: [4, 1],
    ccw: [5, 0],
    cw: [5, 1],
} as const

const version = packVersion(2, 1, 28)

test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await suppressOverlays(page)
    await waitForEditor(page)
})

const load = (page: Page, blueprint: Record<string, unknown>) =>
    page.evaluate(
        async source => {
            const api = window.__fbe_test
            await api.loadBp(await api.getBlueprintOrBookFromSource(source))
        },
        encodeBlueprint({ item: 'blueprint', version, ...blueprint })
    )

const read = async (page: Page): Promise<Record<string, any>> => {
    const source = await page.evaluate(() => window.__fbe_test.encodeLoaded())
    return decodeBlueprintString(source).blueprint
}

async function press(page: Page, button: keyof typeof BUTTONS): Promise<Record<string, any>> {
    const bar = await page.evaluate(() => window.__fbe_test.shortcutBarBounds())
    const [col, row] = BUTTONS[button]
    const centre = BAR_PADDING + BAR_SLOT_SIZE / 2
    await page.mouse.click(
        bar.x + centre + BAR_SLOT_PITCH * col,
        bar.y + centre + BAR_SLOT_PITCH * row
    )
    return read(page)
}

const SNAPPED = {
    'snap-to-grid': { x: 10, y: 16 },
    'absolute-snapping': true,
    'position-relative-to-grid': { x: 3, y: 5 },
    entities: [
        { entity_number: 1, name: 'transport-belt', position: { x: 0.5, y: 0.5 }, direction: 4 },
        {
            entity_number: 2,
            name: 'splitter',
            position: { x: 5, y: 7.5 },
            input_priority: 'left',
        },
    ],
    tiles: [{ name: 'hazard-concrete-left', position: { x: 2, y: 3 } }],
}

test('an absolute grid turns inside its own cell, and undo puts it back', async ({ page }) => {
    await load(page, SNAPPED)
    const before = await read(page)

    const turned = await press(page, 'cw')
    expect(turned['snap-to-grid']).toEqual({ x: 16, y: 10 })
    expect(turned['position-relative-to-grid']).toEqual({ x: 3, y: 5 })
    expect(turned.entities[0]).toMatchObject({ position: { x: 15.5, y: 0.5 }, direction: 8 })
    expect(turned.entities[1]).toMatchObject({
        position: { x: 8.5, y: 5 },
        direction: 4,
        input_priority: 'left',
    })
    expect(turned.tiles).toEqual([{ name: 'hazard-concrete-right', position: { x: 12, y: 2 } }])

    // Compared as text, because a page can hold the string to tell what is unsaved.
    expect(JSON.stringify(await press(page, 'undo'))).toBe(JSON.stringify(before))
    expect(await press(page, 'redo')).toEqual(turned)
    // The loaded splitter writes north as 0, and a turn leaves north out.
    expect(before.entities[1].direction).toBe(0)
    delete before.entities[1].direction
    expect(await press(page, 'ccw')).toEqual(before)
})

test('each flip mirrors in the cell and swaps a splitter priority', async ({ page }) => {
    await load(page, SNAPPED)
    const across = await press(page, 'flipH')
    expect(across['snap-to-grid']).toEqual({ x: 10, y: 16 })
    expect(across.entities[0]).toMatchObject({ position: { x: 9.5, y: 0.5 }, direction: 12 })
    expect(across.entities[1]).toMatchObject({
        position: { x: 5, y: 7.5 },
        input_priority: 'right',
    })
    expect(across.tiles[0].position).toEqual({ x: 7, y: 3 })
    await press(page, 'undo')

    const over = await press(page, 'flipV')
    expect(over.entities[0]).toMatchObject({ position: { x: 0.5, y: 15.5 }, direction: 4 })
    expect(over.tiles[0].position).toEqual({ x: 2, y: 12 })
})

test('a flipped curved rail points the way its mirror image does', async ({ page }) => {
    await load(page, {
        entities: [
            { entity_number: 1, name: 'straight-rail', position: { x: 1, y: 1 } },
            { entity_number: 2, name: 'curved-rail-a', position: { x: 1, y: -2 } },
        ],
    })
    // Ends (0, 2) and (-1, -3) become (0, 2) and (1, -3), which is direction 2.
    expect((await press(page, 'flipH')).entities[1].direction).toBe(2)
    await press(page, 'undo')
    expect((await press(page, 'flipV')).entities[1].direction).toBe(10)
})

test('a platform turns about its hub, which stays at the origin', async ({ page }) => {
    await load(page, {
        entities: [
            { entity_number: 1, name: 'space-platform-hub', position: { x: 0, y: 0 } },
            { entity_number: 2, name: 'gun-turret', position: { x: 21, y: 0 } },
        ],
        tiles: [{ name: 'space-platform-foundation', position: { x: 21, y: 0 } }],
        'snap-to-grid': undefined,
    })
    // The live position, since an export is laid out from its own middle.
    const hubAt = () => page.evaluate(() => window.__fbe_test.entityPosition(1))
    const stays = await hubAt()
    const [hub, turret] = (await read(page)).entities
    const turned = (await press(page, 'cw')).entities
    const from = (a: any, b: any) => [a.position.x - b.position.x, a.position.y - b.position.y]
    expect(from(turret, hub)).toEqual([21, 0])
    expect(from(turned[1], turned[0])).toEqual([0, 21])
    expect(await hubAt()).toEqual(stays)
})

const LAYOUT = {
    entities: [
        { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } },
        { entity_number: 2, name: 'inserter', position: { x: 3.5, y: 1.5 }, direction: 4 },
        { entity_number: 3, name: 'transport-belt', position: { x: 4.5, y: 5.5 } },
    ],
}
const RAILS = [
    { entity_number: 4, name: 'straight-rail', position: { x: 9, y: 5 } },
    { entity_number: 5, name: 'curved-rail-a', position: { x: 9, y: 2 } },
]

for (const [what, blueprint] of [
    ['a layout', LAYOUT],
    ['a layout with rails', { entities: [...LAYOUT.entities, ...RAILS] }],
    ['a snapped layout', { ...SNAPPED, tiles: undefined }],
] as const) {
    test(`${what} stays in place however often it turns`, async ({ page }) => {
        await load(page, blueprint)
        const look = () =>
            page.evaluate(count => {
                const api = window.__fbe_test
                const at = Array.from({ length: count }, (_, i) => ({
                    screen: api.entityScreenPosition(i + 1),
                    tile: api.entityPosition(i + 1),
                }))
                return JSON.stringify(at)
            }, blueprint.entities.length)
        const start = await look()
        for (const [button, times] of [
            ['cw', 4],
            ['ccw', 4],
            ['flipH', 2],
            ['flipV', 2],
        ] as const) {
            for (let round = 0; round < 2; round++) {
                for (let i = 0; i < times; i++) await press(page, button)
                expect(await look(), `${button}, round ${round + 1}`).toBe(start)
            }
        }
    })
}

for (const [what, blueprint, button, reason] of [
    [
        'train stop',
        { entities: [{ entity_number: 1, name: 'train-stop', position: { x: 1, y: 1 } }] },
        'flipH',
        'train-stop cannot be flipped',
    ],
    [
        'thruster on foundation',
        {
            entities: [{ entity_number: 1, name: 'thruster', position: { x: 0, y: 0.5 } }],
            tiles: [{ name: 'space-platform-foundation', position: { x: 0, y: -4 } }],
        },
        'cw',
        'a thruster only works facing south',
    ],
] as const) {
    test(`a ${what} is refused with the reason, and nothing changes`, async ({ page }) => {
        await load(page, blueprint)
        const before = await read(page)
        await recordToasts(page)
        expect(await press(page, button)).toEqual(before)
        expect((await toastsSoFar(page)).join()).toContain(reason)
    })
}

test('a still pointer hovers what an undo puts under it', async ({ page }) => {
    // Four chests around the middle, so that one is on tile (0, 0), where a new canvas starts.
    const spots = [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
    ]
    await load(page, {
        entities: spots.map(([x, y], i) => ({
            entity_number: i + 1,
            name: 'wooden-chest',
            position: { x: x + 0.5, y: y + 0.5 },
        })),
    })
    const tiles: unknown[] = []
    for (let n = 1; n <= spots.length; n++) {
        const look = () =>
            page.evaluate(
                k => ({
                    tile: window.__fbe_test.entityPosition(k),
                    screen: window.__fbe_test.entityScreenPosition(k),
                }),
                n
            )
        const start = await look()
        if (!start.screen) throw new Error(`chest ${n} is not on screen`)
        tiles.push(start.tile)
        await press(page, 'cw')
        await page.mouse.move(start.screen.x, start.screen.y)
        await page.keyboard.press('Control+KeyZ')
        await expect.poll(look).toEqual(start)
        await expect
            .poll(() => page.evaluate(() => window.__fbe_test.hoveredEntityNumber()))
            .toBe(n)
    }
    expect(tiles).toContainEqual({ x: 0.5, y: 0.5 })
})

test('a turn does not repeat the warning about a skipped wire', async ({ page }) => {
    await recordToasts(page)
    const skipped = async () =>
        (await toastsSoFar(page)).filter(t => t.includes('Skipped 1 wire')).length
    // A chest has no copper connection for the pole's wire to reach.
    await load(page, {
        entities: [
            { entity_number: 1, name: 'wooden-chest', position: { x: 0.5, y: 0.5 } },
            { entity_number: 2, name: 'small-electric-pole', position: { x: 2.5, y: 0.5 } },
        ],
        wires: [[1, 5, 2, 5]],
    })
    expect(await skipped()).toBe(1)
    const before = await read(page)
    expect(await press(page, 'cw')).not.toEqual(before)
    expect(await press(page, 'undo')).toEqual(before)
    expect(await skipped()).toBe(1)
})
