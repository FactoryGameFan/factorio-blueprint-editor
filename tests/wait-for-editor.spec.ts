import { test, expect } from '@playwright/test'
import { waitForEditor } from './helpers/fbe-test-api'

/*
    A spec that never gets the editor used to end in a bare timeout that named
    nothing (#514, and #321 before it). These hold `waitForEditor` to naming the
    request that kept the page on its loading screen.
*/

test('a request that never finishes is named', async ({ page }) => {
    await page.route('**/data/data.json', () => {})
    await expect(waitForEditor(page, '/', 5_000)).rejects.toThrow(
        /GET \S+\/data\/data\.json still open after \d+s/
    )
})

test('a request that fails ends the wait at once and is named', async ({ page }) => {
    await page.route('**/data/data.json', route => route.abort('connectionreset'))
    const start = Date.now()
    await expect(waitForEditor(page)).rejects.toThrow(/GET \S+\/data\/data\.json failed: /)
    expect(Date.now() - start).toBeLessThan(30_000)
})
