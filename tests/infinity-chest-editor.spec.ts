import { test, expect, type Page } from '@playwright/test'
import { decodeBlueprintString, encodeBlueprint, packVersion } from './helpers/encode-blueprint'
import { loadBlueprint, waitForEditor } from './helpers/fbe-test-api'
import { suppressOverlays } from './helpers/overlays'

/*
    The infinity chest's logistic mode, set from its dialog (#611). What a mode
    does to the requests is unit tested against the game in logisticMode.test.ts;
    this is that a click on a button reaches the exported blueprint, and that the
    request slots work only in the modes that have them.

    The positions mirror ChestEditor, as in chest-editor.spec.ts.
*/

const MODE = {
    none: { x: 150, y: 77 },
    'passive-provider': { x: 300, y: 77 },
    storage: { x: 150, y: 101 },
    buffer: { x: 300, y: 101 },
    requester: { x: 450, y: 101 },
}
const FIRST_SLOT = { x: 208 + 18, y: 119 + 18 }
const FIRST_ITEM = { x: 12 + 18, y: 126 + 18 }
const FROM_BUFFERS = { x: 217, y: 119 + 3 * 38 + 4 + 6 + 9 }

const CHESTS = encodeBlueprint({
    item: 'blueprint',
    version: packVersion(2, 1, 28),
    icons: [{ index: 1, signal: { type: 'item', name: 'infinity-chest' } }],
    entities: [
        {
            entity_number: 1,
            name: 'infinity-chest',
            position: { x: 0.5, y: 0.5 },
            infinity_settings: {
                remove_unfiltered_items: false,
                filters: [{ name: 'iron-ore', count: 50, mode: 'at-least', index: 1 }],
            },
        },
        { entity_number: 2, name: 'infinity-chest', position: { x: 4.5, y: 0.5 } },
    ],
})

interface Chest {
    override_logistic_mode?: string
    request_filters?: { sections: { filters?: { name: string }[] }[]; request_from_buffers?: true }
    saved_request_filters?: Chest['request_filters']
    saved_request_from_buffers?: boolean
    infinity_settings?: { filters: { name: string }[] }
}

/** The chests as the export writes them, left to right. */
async function chests(page: Page): Promise<Chest[]> {
    const source = await page.evaluate(() => window.__fbe_test.encodeLoaded())
    const { blueprint } = decodeBlueprintString(String(source))
    return blueprint.entities.toSorted(
        (a: { position: { x: number } }, b: { position: { x: number } }) =>
            a.position.x - b.position.x
    )
}

async function hover(page: Page, entityNumber: number): Promise<void> {
    const at = await page.evaluate(
        (n: number) => window.__fbe_test.entityScreenPosition(n),
        entityNumber
    )
    if (!at) throw new Error(`no entity ${entityNumber}`)
    await page.mouse.move(at.x, at.y + 240)
    await page.mouse.move(at.x, at.y)
}

/** Clicks a point of the topmost dialog, once a frame has drawn it. */
async function clickInDialog(page: Page, { x, y }: { x: number; y: number }): Promise<void> {
    await page.evaluate(
        () =>
            new Promise<void>(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
    )
    const dialog = await page.evaluate(() => window.__fbe_test.topDialogBounds())
    await page.mouse.click(dialog.x + x, dialog.y + y)
}

const dialogCount = (page: Page): Promise<number> =>
    page.evaluate(() => window.__fbe_test.openDialogCount())

test.beforeEach(async ({ page }) => {
    await suppressOverlays(page)
    await waitForEditor(page)
    await loadBlueprint(page, CHESTS)
    await hover(page, 1)
    await page.mouse.down()
    await page.mouse.up()
    expect(await dialogCount(page)).toBe(1)
})

test('a mode button sets the mode, and None leaves no key', async ({ page }) => {
    for (const mode of ['passive-provider', 'storage', 'buffer', 'requester'] as const) {
        await clickInDialog(page, MODE[mode])
        expect((await chests(page))[0].override_logistic_mode).toBe(mode)
    }

    // The game refuses a whole blueprint that spells out "none".
    await clickInDialog(page, MODE.none)
    expect((await chests(page))[0]).not.toHaveProperty('override_logistic_mode')
})

test('requests are set, saved with the mode away, and restored', async ({ page }) => {
    // The slots are there only in a mode that takes requests.
    await clickInDialog(page, FIRST_SLOT)
    expect(await dialogCount(page)).toBe(1)

    await clickInDialog(page, MODE.requester)
    await clickInDialog(page, FIRST_SLOT)
    expect(await dialogCount(page)).toBe(2)
    await clickInDialog(page, FIRST_ITEM)
    await clickInDialog(page, FROM_BUFFERS)

    const requester = (await chests(page))[0]
    expect(requester.request_filters?.sections[0].filters).toHaveLength(1)
    expect(requester.request_filters?.request_from_buffers).toBe(true)
    // What the chest makes is a separate list.
    expect(requester.infinity_settings?.filters.map(f => f.name)).toEqual(['iron-ore'])

    await clickInDialog(page, MODE['passive-provider'])
    const provider = (await chests(page))[0]
    expect(provider).not.toHaveProperty('request_filters')
    expect(provider.saved_request_filters?.sections).toEqual(requester.request_filters?.sections)
    expect(provider.saved_request_from_buffers).toBe(true)

    await clickInDialog(page, MODE.requester)
    expect((await chests(page))[0]).toEqual(requester)
})

test('one undo takes back a mode change, requests and all', async ({ page }) => {
    await clickInDialog(page, MODE.requester)
    await clickInDialog(page, FIRST_SLOT)
    await clickInDialog(page, FIRST_ITEM)
    const requester = (await chests(page))[0]

    await clickInDialog(page, MODE.none)
    expect((await chests(page))[0]).not.toEqual(requester)
    await page.keyboard.press('ControlOrMeta+KeyZ')
    expect((await chests(page))[0]).toEqual(requester)

    // The dialog followed: its slots answer again.
    await clickInDialog(page, { x: FIRST_SLOT.x + 38, y: FIRST_SLOT.y })
    expect(await dialogCount(page)).toBe(2)
})

test('copying settings carries the mode, the requests and the infinity filters', async ({
    page,
}) => {
    await clickInDialog(page, MODE.buffer)
    await clickInDialog(page, FIRST_SLOT)
    await clickInDialog(page, FIRST_ITEM)
    await page.keyboard.press('Escape')
    expect(await dialogCount(page)).toBe(0)

    await hover(page, 1)
    await page.keyboard.down('Shift')
    await page.mouse.click(...(await pointer(page, 1)), { button: 'right' })
    await hover(page, 2)
    await page.mouse.click(...(await pointer(page, 2)))
    await page.keyboard.up('Shift')

    const [source, target] = await chests(page)
    expect(target.override_logistic_mode).toBe('buffer')
    expect(target.request_filters).toEqual(source.request_filters)
    expect(target.infinity_settings).toEqual(source.infinity_settings)
})

async function pointer(page: Page, entityNumber: number): Promise<[number, number]> {
    const at = await page.evaluate(
        (n: number) => window.__fbe_test.entityScreenPosition(n),
        entityNumber
    )
    if (!at) throw new Error(`no entity ${entityNumber}`)
    return [at.x, at.y]
}
