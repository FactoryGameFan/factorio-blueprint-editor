import { test, expect } from '@playwright/test'
import { loadBlueprint, waitForEditor } from './helpers/fbe-test-api'
import { encodeBlueprint, packVersion } from './helpers/encode-blueprint'

/*
    ajv and the blueprint schema are about 40 kB of gzipped JavaScript that only
    a loaded blueprint needs, so opening the editor must not fetch them (#158).
*/

const chest = (extra: object) =>
    encodeBlueprint({
        item: 'blueprint',
        version: packVersion(2, 0, 55),
        entities: [
            { entity_number: 1, name: 'wooden-chest', position: { x: 0.5, y: 0.5 }, ...extra },
        ],
    })

test('the validator loads with the first blueprint, not with the page', async ({ page }) => {
    const fetched: string[] = []
    page.on('request', request => {
        if (/blueprintValidator|blueprintSchema|ajv/.test(request.url()))
            fetched.push(request.url())
    })

    await waitForEditor(page)
    expect(fetched).toEqual([])

    await loadBlueprint(page, chest({ not_a_real_key: 1 }))
    expect(fetched.join(' ')).toContain('blueprintValidator')
    const text = 'Blueprint had validation warnings (loaded anyway)'
    await expect(page.locator('.toasts-warning', { hasText: text })).toBeVisible()
})

test('a blueprint still loads when the validator cannot be fetched', async ({ page }) => {
    await page.route('**/blueprintValidator*', route => route.abort())
    await waitForEditor(page)
    await loadBlueprint(page, chest({}))
    expect(await page.evaluate(() => window.__fbe_test.entityScreenPosition(1))).toBeDefined()
})
