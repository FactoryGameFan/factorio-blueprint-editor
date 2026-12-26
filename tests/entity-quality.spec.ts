import * as fs from 'fs'
import { test, expect } from '@playwright/test'
import { decodeBlueprintString, encodeBlueprint, packVersion } from './helpers/encode-blueprint'
import { loadBlueprint, waitForEditor } from './helpers/fbe-test-api'
import { suppressOverlays } from './helpers/overlays'

/*
    An entity's own quality (#503), with real input: picked in the inventory,
    carried by Q, painted over what is there, and changed in the entity's window.
    What painting over should give is the game's own answer, from the fixture.
*/
type Page = import('@playwright/test').Page
type Raw = Record<string, any>

const FIXTURE = JSON.parse(
    fs.readFileSync('tools/oracle/fixtures/replace-quality.json', 'utf8')
) as {
    replace: {
        from: string
        from_quality: string
        to: string
        to_quality: string
        direction: number
        entities: Raw[]
    }[]
}

const blueprint = (...entities: Raw[]): string =>
    encodeBlueprint({
        item: 'blueprint',
        version: packVersion(2, 0, 77),
        icons: [{ index: 1, signal: { name: 'iron-plate' } }],
        entities: entities.map((e, i) => ({ entity_number: i + 1, ...e })) as any,
    })

/** Two frames, so pixi has placed what was only just added. */
const settle = (page: Page): Promise<void> =>
    page.evaluate(
        () =>
            new Promise<void>(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
    )

async function screenOf(page: Page, entity: number): Promise<{ x: number; y: number }> {
    const at = await page.evaluate(n => window.__fbe_test.entityScreenPosition(n), entity)
    if (!at) throw new Error(`no entity ${entity}`)
    return at
}

/** Steps off first, as hover only updates when the pointer crosses a tile boundary. */
async function hover(page: Page, entity: number): Promise<{ x: number; y: number }> {
    const at = await screenOf(page, entity)
    await page.mouse.move(at.x, at.y + 240)
    await page.mouse.move(at.x, at.y)
    await page.waitForFunction(n => window.__fbe_test.hoveredEntityNumber() === n, entity, {
        timeout: 10_000,
    })
    return at
}

async function paintOver(page: Page, source: number, target: number): Promise<void> {
    await hover(page, source)
    await page.keyboard.press('KeyQ')
    const at = await screenOf(page, target)
    await page.mouse.move(at.x, at.y, { steps: 5 })
    await settle(page)
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.press('Escape')
}

async function exported(page: Page): Promise<Raw[]> {
    const source = await page.evaluate(() => window.__fbe_test.encodeLoaded())
    return decodeBlueprintString(source).blueprint.entities
}

async function press(page: Page, label: string): Promise<void> {
    await settle(page)
    const row = await page.evaluate(() => window.__fbe_test.topDialogQualityButtons())
    const button = row?.find(b => b.label === label)
    if (button === undefined) throw new Error(`no ${label} button`)
    await page.mouse.click(button.x, button.y)
}

const selected = async (page: Page): Promise<string[]> =>
    ((await page.evaluate(() => window.__fbe_test.topDialogQualityButtons())) ?? [])
        .filter(b => b.active)
        .map(b => b.label)

let errors: string[] = []

test.beforeEach(async ({ page }) => {
    errors = []
    page.on('pageerror', e => errors.push(String(e)))
    await suppressOverlays(page)
    await waitForEditor(page)
})

test.afterEach(() => {
    expect(errors, `page errors: ${errors.join(' | ')}`).toEqual([])
})

/** What the probe puts in each entity before replacing it. */
function contents(name: string): Raw {
    const held = { index: 1, name: 'coal', quality: 'rare', comparator: '=' }
    if (name.startsWith('assembling')) {
        return {
            recipe: 'electronic-circuit',
            recipe_quality: 'epic',
            items: [
                {
                    id: { name: 'speed-module', quality: 'rare' },
                    items: { in_inventory: [{ inventory: 4, stack: 0 }] },
                },
            ],
        }
    }
    if (name === 'fast-inserter') return { filters: [held], use_filters: true }
    if (name === 'requester-chest') {
        return { request_filters: { sections: [{ index: 1, filters: [{ ...held, count: 7 }] }] } }
    }
    return {}
}

for (const c of FIXTURE.replace) {
    test(`${c.to_quality} ${c.to} over ${c.from_quality} ${c.from}, direction ${c.direction}`, async ({
        page,
    }) => {
        const rail = c.from === 'straight-rail'
        await loadBlueprint(
            page,
            blueprint(
                {
                    name: c.from,
                    position: rail ? { x: 1, y: 1 } : { x: 0.5, y: 0.5 },
                    ...(c.from_quality === 'normal' ? {} : { quality: c.from_quality }),
                    ...contents(c.from),
                },
                {
                    name: c.to,
                    position: rail ? { x: 7, y: 1 } : { x: 6.5, y: 0.5 },
                    direction: c.direction,
                    ...(c.to_quality === 'normal' ? {} : { quality: c.to_quality }),
                }
            )
        )
        const before = (await exported(page)).find(e => e.entity_number === 1)
        await paintOver(page, 2, 1)

        const after = await exported(page)
        expect(after).toHaveLength(2)
        const {
            position: _p,
            entity_number: _n,
            ...target
        } = after.find(e => e.entity_number === 1) ?? {}
        const { entity_number: _, ...game } = c.entities[0]
        // An entity facing north may say so or leave it out.
        expect({ direction: 0, ...target }).toEqual({ direction: 0, ...game })

        // One undo step takes all of it back.
        await page.keyboard.press('ControlOrMeta+KeyZ')
        expect((await exported(page)).find(e => e.entity_number === 1)).toEqual(before)
    })
}

test('an entity is placed at the quality picked in the inventory', async ({ page }) => {
    await loadBlueprint(page, blueprint({ name: 'lab', position: { x: 0.5, y: 0.5 } }))
    const at = await screenOf(page, 1)
    await page.keyboard.press('KeyE')
    expect(await selected(page)).toEqual(['normal'])
    await press(page, 'legendary')
    const dialog = await page.evaluate(() => window.__fbe_test.topDialogBounds())
    await page.mouse.click(dialog.x + 12 + 18, dialog.y + 126 + 18)
    await page.mouse.move(at.x, at.y + 160, { steps: 5 })
    await settle(page)
    await page.mouse.down()
    await page.mouse.up()

    const placed = (await exported(page)).filter(e => e.name !== 'lab')
    expect(placed).toHaveLength(1)
    expect(placed[0].quality).toBe('legendary')
})

test('the row in an entity window changes its quality, and follows undo', async ({ page }) => {
    await loadBlueprint(
        page,
        blueprint({ name: 'assembling-machine-3', position: { x: 0.5, y: 0.5 }, quality: 'rare' })
    )
    const at = await hover(page, 1)
    await page.mouse.click(at.x, at.y)
    await settle(page)
    expect(await selected(page)).toEqual(['rare'])

    await press(page, 'epic')
    expect((await exported(page))[0].quality).toBe('epic')
    await page.keyboard.press('ControlOrMeta+KeyZ')
    expect(await selected(page)).toEqual(['rare'])
    expect((await exported(page))[0].quality).toBe('rare')

    await press(page, 'normal')
    expect((await exported(page))[0]).not.toHaveProperty('quality')
})
