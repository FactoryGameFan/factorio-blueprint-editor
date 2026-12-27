import { test, expect } from '@playwright/test'
import { decodeBlueprintString, encodeBlueprint, packVersion } from './helpers/encode-blueprint'
import { loadBlueprint, waitForEditor } from './helpers/fbe-test-api'
import { suppressOverlays } from './helpers/overlays'

/*
    The quality row in the item window (#503), with real clicks: open an entity's
    dialog, click a slot, click a quality, click an item, and read the export.
    The row itself is unit tested in UI/controls/QualityPicker.test.ts. This is
    that each dialog asks for the right row and writes what was picked.
*/
type Page = import('@playwright/test').Page

const SLOT_CENTRE = 18
/** Each dialog's first slot, from the editor that lays it out. */
const RECIPE = { x: 208, y: 45 }
const MODULES = { x: 208, y: 83 }
const INSERTER = { x: 208, y: 70 }
const CHEST = { x: 208, y: 45 }
const PANEL_ICON = { x: 140, y: 65 }
const BLUEPRINT_ICON = { x: 12, y: 119 }

const BLUEPRINT = encodeBlueprint({
    item: 'blueprint',
    version: packVersion(2, 0, 77),
    icons: [{ index: 1, signal: { name: 'iron-plate' } }],
    entities: [
        { entity_number: 1, name: 'assembling-machine-3', position: { x: 0.5, y: 0.5 } },
        { entity_number: 2, name: 'bulk-inserter', position: { x: 6.5, y: 0.5 } },
        // Below, not further right, where a hover did not register reliably.
        { entity_number: 3, name: 'requester-chest', position: { x: 0.5, y: 5.5 } },
        // Between the others: further out moves one under the shortcut bar.
        { entity_number: 4, name: 'display-panel', position: { x: 3.5, y: 2.5 } },
    ],
})

/** Two frames, so pixi has placed a dialog that was only just added. */
const settle = (page: Page): Promise<void> =>
    page.evaluate(
        () =>
            new Promise<void>(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
    )

async function click(page: Page, at: { x: number; y: number }): Promise<void> {
    await settle(page)
    await page.mouse.click(at.x, at.y)
}

const inTopDialog = async (page: Page, at: { x: number; y: number }) => {
    await settle(page)
    const dialog = await page.evaluate(() => window.__fbe_test.topDialogBounds())
    return { x: dialog.x + at.x + SLOT_CENTRE, y: dialog.y + at.y + SLOT_CENTRE }
}

async function openWindow(
    page: Page,
    entity: number,
    slot: { x: number; y: number }
): Promise<void> {
    const at = await page.evaluate(n => window.__fbe_test.entityScreenPosition(n), entity)
    if (!at) throw new Error(`no entity ${entity}`)
    await page.mouse.move(at.x, at.y + 240)
    await page.mouse.move(at.x, at.y)
    await page.waitForFunction(n => window.__fbe_test.hoveredEntityNumber() === n, entity, {
        timeout: 10_000,
    })
    await page.mouse.click(at.x, at.y)
    await click(page, await inTopDialog(page, slot))
    expect(await page.evaluate(() => window.__fbe_test.openDialogCount())).toBe(2)
}

const row = async (page: Page) =>
    (await page.evaluate(() => window.__fbe_test.topDialogQualityButtons())) ?? []

async function press(page: Page, label: string): Promise<void> {
    const button = (await row(page)).find(b => b.label === label)
    if (button === undefined) throw new Error(`no ${label} button`)
    await click(page, button)
}

/** Picks the window's first item, which closes it, then closes the entity's dialog. */
async function pickFirstItem(page: Page): Promise<void> {
    await click(page, await inTopDialog(page, { x: 12, y: 126 }))
    expect(await page.evaluate(() => window.__fbe_test.openDialogCount())).toBe(1)
    await page.keyboard.press('Escape')
}

async function exported(page: Page, entity: number): Promise<any> {
    const source = await page.evaluate(() => window.__fbe_test.encodeLoaded())
    return decodeBlueprintString(source).blueprint.entities.find(
        (e: { entity_number: number }) => e.entity_number === entity
    )
}

const QUALITIES = ['normal', 'uncommon', 'rare', 'epic', 'legendary']
const labels = async (page: Page) => (await row(page)).map(b => b.label)
const selected = async (page: Page) => (await row(page)).filter(b => b.active).map(b => b.label)

let errors: string[] = []

test.beforeEach(async ({ page }) => {
    errors = []
    page.on('pageerror', e => errors.push(String(e)))
    await suppressOverlays(page)
    await waitForEditor(page)
    await loadBlueprint(page, BLUEPRINT)
})

test.afterEach(() => {
    expect(errors, `page errors: ${errors.join(' | ')}`).toEqual([])
})

test('a recipe is picked with its quality, which can then change alone', async ({ page }) => {
    await openWindow(page, 1, RECIPE)
    expect(await labels(page)).toEqual(QUALITIES)
    await press(page, 'rare')
    await pickFirstItem(page)
    const { recipe, recipe_quality } = await exported(page, 1)
    expect(recipe).toBeTruthy()
    expect(recipe_quality).toBe('rare')

    await openWindow(page, 1, RECIPE)
    expect(await selected(page)).toEqual(['rare'])
    await press(page, 'legendary')
    await pickFirstItem(page)
    expect(await exported(page, 1)).toMatchObject({ recipe, recipe_quality: 'legendary' })
})

test('a module is picked with its quality', async ({ page }) => {
    await openWindow(page, 1, MODULES)
    expect(await labels(page)).toEqual(QUALITIES)
    await press(page, 'epic')
    await pickFirstItem(page)
    const { items } = await exported(page, 1)
    expect(items).toHaveLength(1)
    expect(items[0].id.quality).toBe('epic')
})

test('an inserter filter is picked with a quality and comparator, or for any', async ({ page }) => {
    await openWindow(page, 2, INSERTER)
    expect(await labels(page)).toEqual(['any', ...QUALITIES, 'comparator'])
    await pickFirstItem(page)
    expect((await exported(page, 2)).filters[0]).toMatchObject({
        quality: 'normal',
        comparator: '=',
    })

    await openWindow(page, 2, INSERTER)
    await press(page, 'uncommon')
    await press(page, 'comparator')
    await pickFirstItem(page)
    expect((await exported(page, 2)).filters[0]).toMatchObject({
        quality: 'uncommon',
        comparator: '≠',
    })

    await openWindow(page, 2, INSERTER)
    await press(page, 'any')
    await pickFirstItem(page)
    const [filter] = (await exported(page, 2)).filters
    expect(filter.name).toBeTruthy()
    expect(filter).not.toHaveProperty('quality')
    expect(filter).not.toHaveProperty('comparator')
})

/*
    The game will not request an item at anything but one exact quality
    (tools/oracle/fixtures/request-quality.json), so a chest is not offered
    more. A request with no quality, which every pick here used to write, brings
    nothing.
*/
test('a chest request always gets one exact quality', async ({ page }) => {
    const request = async () => (await exported(page, 3)).request_filters.sections[0].filters[0]

    await openWindow(page, 3, CHEST)
    expect(await labels(page)).toEqual(QUALITIES)
    await pickFirstItem(page)
    expect(await request()).toMatchObject({ quality: 'normal', comparator: '=' })
})

test('a chest requests one item at two qualities, but not twice at one (#710)', async ({
    page,
}) => {
    await openWindow(page, 3, CHEST)
    await pickFirstItem(page)

    await openWindow(page, 3, { x: CHEST.x + 38, y: CHEST.y })
    const firstItem = await inTopDialog(page, { x: 12, y: 126 })
    await click(page, firstItem)
    // Refused, so the window is still open.
    expect(await page.evaluate(() => window.__fbe_test.openDialogCount())).toBe(2)
    await press(page, 'rare')
    await pickFirstItem(page)

    const { filters } = (await exported(page, 3)).request_filters.sections[0]
    expect(filters).toMatchObject([
        { index: 1, quality: 'normal' },
        { index: 2, quality: 'rare' },
    ])
    expect(filters[1].name).toBe(filters[0].name)
})

/*
    An icon takes a quality whatever kind of signal it is, has no comparator, and
    is written with no quality at normal
    (tools/oracle/fixtures/signal-quality.json).
*/
const ICONS: {
    what: string
    open: (page: Page) => Promise<void>
    icon: (page: Page) => Promise<any>
}[] = [
    {
        what: 'display panel',
        open: page => openWindow(page, 4, PANEL_ICON),
        icon: async page => (await exported(page, 4)).icon,
    },
    {
        what: 'blueprint',
        open: async page => {
            await page.evaluate(() => window.__fbe_test.openBlueprintInfoEditor())
            await click(page, await inTopDialog(page, BLUEPRINT_ICON))
            expect(await page.evaluate(() => window.__fbe_test.openDialogCount())).toBe(2)
        },
        icon: async page => {
            const source = await page.evaluate(() => window.__fbe_test.encodeLoaded())
            return decodeBlueprintString(source).blueprint.icons?.[0].signal
        },
    },
]
for (const { what, open, icon } of ICONS) {
    test(`a ${what} icon is picked with its quality, which can then change alone (#713)`, async ({
        page,
    }) => {
        await open(page)
        expect(await labels(page)).toEqual(QUALITIES)
        expect(await selected(page)).toEqual(['normal'])
        await press(page, 'rare')
        await pickFirstItem(page)
        const rare = await icon(page)
        expect(rare.name).toBeTruthy()
        expect(rare.quality).toBe('rare')

        await open(page)
        expect(await selected(page)).toEqual(['rare'])
        await press(page, 'legendary')
        await pickFirstItem(page)
        expect(await icon(page)).toEqual({ ...rare, quality: 'legendary' })

        await page.keyboard.press('ControlOrMeta+KeyZ')
        expect(await icon(page), 'one undo step').toEqual(rare)

        await open(page)
        await press(page, 'normal')
        await pickFirstItem(page)
        const { quality: _, ...normal } = rare
        expect(await icon(page)).toEqual(normal)
    })

    test(`a ${what} icon keeps its type at a new quality, and an unchanged pick is no undo step`, async ({
        page,
    }) => {
        // The window's first item, as an icon of a type no pick here would write.
        const signal = { type: 'recipe', name: 'wooden-chest' }
        await loadBlueprint(
            page,
            encodeBlueprint({
                item: 'blueprint',
                version: packVersion(2, 0, 77),
                icons: [{ index: 1, signal }],
                entities: [
                    {
                        entity_number: 4,
                        name: 'display-panel',
                        position: { x: 0.5, y: 0.5 },
                        icon: signal,
                    },
                ],
            })
        )
        await open(page)
        await press(page, 'rare')
        await pickFirstItem(page)
        expect(await icon(page)).toEqual({ ...signal, quality: 'rare' })

        await open(page)
        await pickFirstItem(page)
        expect(await icon(page)).toEqual({ ...signal, quality: 'rare' })

        await page.keyboard.press('ControlOrMeta+KeyZ')
        expect(await icon(page)).toEqual(signal)
    })
}

test('the windows with no quality to pick have no row', async ({ page }) => {
    // Blueprint info, which has icon slots but nothing with a quality.
    await page.evaluate(() => window.__fbe_test.openBlueprintInfoEditor())
    expect(await page.evaluate(() => window.__fbe_test.openDialogCount())).toBe(1)
    expect(await page.evaluate(() => window.__fbe_test.topDialogQualityButtons())).toBeUndefined()
})
