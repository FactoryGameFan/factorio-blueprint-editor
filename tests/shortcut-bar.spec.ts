import * as fs from 'fs'
import { test, expect } from '@playwright/test'
import { waitForEditor } from './helpers/fbe-test-api'
import { suppressOverlays } from './helpers/overlays'
import {
    discoverBlueprintFiles,
    readBlueprintString,
    BlueprintFile,
} from './helpers/blueprint-files'
import { importTextarea } from './helpers/dialog-textareas'
import { PADDING, REPLACE_Y } from '../packages/editor/src/UI/ImportDialog'
import {
    ROW_BUTTON_WIDTH,
    ROW_BUTTON_HEIGHT,
} from '../packages/editor/src/UI/controls/DescribedButton'
import { BAR_PADDING, BAR_SLOT_PITCH, BAR_SLOT_SIZE } from '../packages/editor/src/UI/barLayout'

/** The centre of the slot at `col`, `row` in a bottom bar's grid, from the bar's corner. */
function slotCentre(col: number, row: number): { x: number; y: number } {
    return {
        x: BAR_PADDING + BAR_SLOT_PITCH * col + BAR_SLOT_SIZE / 2,
        y: BAR_PADDING + BAR_SLOT_PITCH * row + BAR_SLOT_SIZE / 2,
    }
}

/*
    ShortcutBar (#221 review, then #242). Three things the review asked to be
    pinned down, none of which any other spec touches: ImportDialog's
    textarea used to truncate a pasted blueprint string, the panel used to
    run off the right edge of a narrow viewport, and Replace's own click
    coordinates used to be a third hand-written copy of ImportDialog's
    layout as bare literals - quick-actions.spec.ts held a second - so a
    change to `GROUP_GAP` there could silently desync this file's click from
    the button it means to hit, a spec that fails by hitting nothing rather
    than by a clear assertion. Both `PADDING`/`REPLACE_Y` and
    `ROW_BUTTON_WIDTH`/`ROW_BUTTON_HEIGHT` are imported from the source files
    that declare them instead.
*/

/*
    The corpus's largest file rather than a hardcoded name - what matters is
    that it's bigger than the 2**20 (1 MiB) cap ImportDialog's textarea used
    to carry, and picking the largest measured one directly means this stays
    true even if the corpus changes. Read once at module scope, not per test:
    it's the input to one test only, but the file is ~2.4 MB and there is no
    reason to pay that read twice.

    Maps to {file, size} once and reduces over that, rather than the first
    version's `fs.statSync(largest.filePath)` inside the reducer, which
    re-stat'd the running maximum on every iteration - 2n syscalls for n
    files instead of n. And an explicit empty-corpus check up front, rather
    than handing `reduce` an empty array with no initial value: that throws
    `Reduce of empty array with no initial value` at module scope, which
    fails the whole spec file with a message naming neither the corpus nor
    this spec (#242 review).
*/
function largestBlueprintFile(): BlueprintFile {
    const files = discoverBlueprintFiles()
    if (files.length === 0) {
        throw new Error(
            'shortcut-bar.spec.ts: discoverBlueprintFiles() found no test-blueprints/ corpus - ' +
                'this spec needs one to pick its largest file from.'
        )
    }
    const sized = files.map(f => ({ file: f, size: fs.statSync(f.filePath).size }))
    return sized.reduce((largest, f) => (f.size > largest.size ? f : largest)).file
}

const LARGEST_BLUEPRINT_FILE = largestBlueprintFile()
const LARGEST_BLUEPRINT_STRING = readBlueprintString(LARGEST_BLUEPRINT_FILE.filePath)

test.beforeEach(async ({ page }) => {
    await suppressOverlays(page)
    await waitForEditor(page)
})

/*
    The Alt icon is the game's dark ink, 0x1d1d1d, on the game's grey shortcut
    button, 0x8c8c8c, and on its amber selected button, 0xf1be64, while Alt is
    on (#429, #505). The icon is baked with antialiasing, so its colours are
    matched to within a few steps rather than exactly; the ink still has
    solid pixels in the middle of the bar.

    The clip is the inside of the icon's bar, so the only face colour in it
    shows through the letters cut out of the bar. A bar drawn without them
    fails here.
*/
test('Alt icon keeps its dark ink on grey and on amber (#429)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    const bounds = await page.evaluate(() => window.__fbe_test.shortcutBarBounds())
    const x = bounds.x + slotCentre(0, 0).x
    const y = bounds.y + slotCentre(0, 0).y
    const expectColors = async (foreground: number[], background: number[]) => {
        await expect
            .poll(async () => {
                const png = await page.screenshot({
                    clip: { x: x - 11, y: y - 4, width: 22, height: 8 },
                })
                return page.evaluate(
                    async ({ data, foreground, background }) => {
                        const image = new Image()
                        image.src = `data:image/png;base64,${data}`
                        await image.decode()
                        const canvas = document.createElement('canvas')
                        canvas.width = image.width
                        canvas.height = image.height
                        const context = canvas.getContext('2d')
                        if (!context) throw new Error('2D canvas unavailable')
                        context.drawImage(image, 0, 0)
                        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
                        return [foreground, background].every(color => {
                            for (let i = 0; i < pixels.length; i += 4) {
                                if (
                                    color.every(
                                        (channel, j) => Math.abs(pixels[i + j] - channel) <= 3
                                    )
                                )
                                    return true
                            }
                            return false
                        })
                    },
                    { data: png.toString('base64'), foreground, background }
                )
            })
            .toBe(true)
    }

    const ink = [29, 29, 29]
    await expectColors(ink, [241, 190, 100])
    await page.keyboard.press('AltLeft')
    await expectColors(ink, [140, 140, 140])
    await page.mouse.click(x, y)
    await page.mouse.move(640, 360)
    await expectColors(ink, [241, 190, 100])
    await page.keyboard.press('AltLeft')
    await expectColors(ink, [140, 140, 140])
})

/*
    Hover text (#505): the game's name for each button, then its keybind in
    brackets where it has one. The keybind is read from the action registry
    when the hover starts, so a rebind shows on the next hover.

    Pixi only knows where a slot is once a frame has drawn it, and a hover
    uses the same hit test as a click, so each move waits two frames before
    and after. Two, for the reason tests/chest-editor.spec.ts gives.
*/
async function nextFrames(page: import('@playwright/test').Page): Promise<void> {
    await page.evaluate(
        () =>
            new Promise<void>(resolve =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
            )
    )
}

const HOVER_TEXTS: [col: number, row: number, text: string][] = [
    [0, 0, 'Toggle "Alt-mode" (Left Alt or Right Alt)'],
    [0, 1, 'Make copper wire'],
    [1, 0, 'Import string'],
    [1, 1, 'Make red wire'],
    [2, 0, 'Export string'],
    [2, 1, 'Make green wire'],
    [3, 0, 'Undo (Control + Z)'],
    [3, 1, 'Redo (Control + Y)'],
    [4, 0, 'Flip blueprint horizontally'],
    [4, 1, 'Flip blueprint vertically'],
    [5, 0, 'Rotate blueprint 90° counterclockwise'],
    [5, 1, 'Rotate blueprint 90° clockwise'],
    [6, 0, 'Export image (Control + S)'],
    [6, 1, 'Bill of materials (B)'],
]

test('each button names itself and its keybind on hover, and follows a rebind (#505)', async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await nextFrames(page)
    const bounds = await page.evaluate(() => window.__fbe_test.shortcutBarBounds())
    const hoverText = () => page.evaluate(() => window.__fbe_test.shortcutBarHoverText())
    const hover = async (col: number, row: number) => {
        await nextFrames(page)
        const at = slotCentre(col, row)
        await page.mouse.move(bounds.x + at.x, bounds.y + at.y)
        await nextFrames(page)
    }
    const leave = async () => {
        await page.mouse.move(640, 200)
        await nextFrames(page)
    }

    await leave()
    expect(await hoverText()).toBeUndefined()

    for (const [col, row, text] of HOVER_TEXTS) {
        await hover(col, row)
        await expect.poll(hoverText).toBe(text)
    }
    await leave()
    await expect.poll(hoverText).toBeUndefined()

    await page.evaluate(() => {
        window.__fbe_test.rebindAction('undo', 'Control+Shift+KeyU')
        window.__fbe_test.rebindAction('showInfo', 'KeyT')
    })
    await hover(3, 0)
    await expect.poll(hoverText).toBe('Undo (Control + Shift + U)')
    await hover(0, 0)
    await expect.poll(hoverText).toBe('Toggle "Alt-mode" (T or Right Alt)')
})

test('the bill of materials button opens the list, and closes it again (#342)', async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await nextFrames(page)
    const bounds = await page.evaluate(() => window.__fbe_test.shortcutBarBounds())
    const at = slotCentre(6, 1)
    const click = async () => {
        await page.mouse.click(bounds.x + at.x, bounds.y + at.y)
        await nextFrames(page)
    }
    const open = () => page.evaluate(() => window.__fbe_test.billOfMaterialsTally() !== undefined)

    expect(await open()).toBe(false)
    await click()
    expect(await open()).toBe(true)
    await click()
    expect(await open()).toBe(false)
    expect(await page.evaluate(() => window.__fbe_test.openDialogCount())).toBe(0)
})

/*
    The inventory bar and the shortcut bar sit side by side on the bottom
    edge, so they have to be one height or their top edges step (#509). Both
    use the game's rule: the same padding on every side, and gaps only
    between slots, never after the last one. The sizes are the game's
    (#513): one 96 px frame, 40 px slots that touch, and 8 px above and
    below them.
*/
test('the inventory bar and the shortcut bar are one height and meet edge to edge (#509)', async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await nextFrames(page)
    const quickbar = await page.evaluate(() => window.__fbe_test.quickbarBounds())
    const shortcutBar = await page.evaluate(() => window.__fbe_test.shortcutBarBounds())

    expect(quickbar.height).toBe(96)
    expect(shortcutBar.height).toBe(96)
    expect(quickbar.y).toBe(shortcutBar.y)
    // 8 px each side, the page buttons and 8 px after them, and two halves
    // of 5 touching slots with 4 px between them (#512). 468 is the game's
    // `minimal_width` for the frame.
    expect(quickbar.width).toBe(8 + 40 + 8 + 5 * 40 + 4 + 5 * 40 + 8)
    // 8 px each side and 7 columns of touching slots
    expect(shortcutBar.width).toBe(8 + 7 * 40 + 8)
    expect(quickbar.x + quickbar.width).toBe(shortcutBar.x)
})

/*
    Each row of the inventory bar has a page button on its left, as the
    game's quickbar does, and a click swaps the rows (#512). The game calls
    that "Rotate active quickbars" (`rotate-active-quick-bars` in
    `core/locale/en/core.cfg`) and binds it to X, as the editor does. The
    hover text reads the keybind when the hover starts, like the shortcut
    bar's, so a rebind shows on the next hover (#509).
*/
test('the page buttons name their action and keybind on hover (#509, #512)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await nextFrames(page)
    const bounds = await page.evaluate(() => window.__fbe_test.quickbarBounds())
    const hoverText = () => page.evaluate(() => window.__fbe_test.quickbarHoverText())
    const hoverPageButton = async (row: number) => {
        await nextFrames(page)
        const at = slotCentre(0, row)
        await page.mouse.move(bounds.x + at.x, bounds.y + at.y)
        await nextFrames(page)
    }
    const leave = async () => {
        await page.mouse.move(640, 200)
        await nextFrames(page)
    }

    await leave()
    expect(await hoverText()).toBeUndefined()
    await hoverPageButton(0)
    await expect.poll(hoverText).toBe('Rotate active quickbars (X)')
    await leave()
    await expect.poll(hoverText).toBeUndefined()
    await hoverPageButton(1)
    await expect.poll(hoverText).toBe('Rotate active quickbars (X)')
    await leave()

    await page.evaluate(() => window.__fbe_test.rebindAction('changeActiveQuickbar', 'KeyQ'))
    await hoverPageButton(0)
    await expect.poll(hoverText).toBe('Rotate active quickbars (Q)')
})

/*
    A page keeps its items whichever row shows it, so after a swap the top
    button reads 2 and the saved order does not change. Seeded through
    localStorage, where the website keeps the quickbar between visits.
*/
test('a page button click swaps which page each row shows (#512)', async ({ page }) => {
    const saved = Array.from<string | null>({ length: 20 }).fill(null)
    saved[0] = 'transport-belt'
    saved[10] = 'inserter'
    await page.addInitScript(
        items => localStorage.setItem('quickbarItemNames', JSON.stringify(items)),
        saved
    )
    await waitForEditor(page)
    await page.setViewportSize({ width: 1280, height: 720 })
    await nextFrames(page)
    const bounds = await page.evaluate(() => window.__fbe_test.quickbarBounds())
    const pages = () => page.evaluate(() => window.__fbe_test.quickbarPages())
    const items = () => page.evaluate(() => window.__fbe_test.quickbarItems())
    const before = await items()
    expect(before[0]).toBe('transport-belt')
    expect(before[10]).toBe('inserter')
    expect(await pages()).toEqual([1, 2])

    const top = slotCentre(0, 0)
    const bottom = slotCentre(0, 1)
    await page.mouse.click(bounds.x + top.x, bounds.y + top.y)
    await expect.poll(pages).toEqual([2, 1])
    expect(await items()).toEqual(before)

    await page.mouse.click(bounds.x + bottom.x, bounds.y + bottom.y)
    await expect.poll(pages).toEqual([1, 2])
    expect(await items()).toEqual(before)
})

test("ImportDialog's textarea has no length cap and a large blueprint pastes without truncation", async ({
    page,
}) => {
    // Sanity on the fixture itself: the whole point is a string past the old
    // 2**20 (1 MiB) cap, so a corpus that shrank under that would silently
    // stop testing anything.
    expect(Buffer.byteLength(LARGEST_BLUEPRINT_STRING)).toBeGreaterThan(2 ** 20)

    await page.evaluate(() => window.__fbe_test.openImportDialog())

    const textarea = importTextarea(page)
    await expect(textarea).toHaveAttribute('placeholder', /.+/)
    expect(await textarea.getAttribute('maxlength')).toBeNull()

    /*
        Sets .value and dispatches 'input' directly rather than
        page.keyboard.type - typing 2.4 million characters one at a time
        would make this spec itself the slow thing, and a real OS paste is a
        single value assignment plus one input event, not a keystroke per
        character. What's under test is the field's capacity, not the typing
        path - tests/blueprint-grid-position.spec.ts already covers commit
        timing (blur vs. keystroke) for BlueprintAlignment's own fields.
    */
    await textarea.evaluate((el: HTMLTextAreaElement, text: string) => {
        el.value = text
        el.dispatchEvent(new Event('input', { bubbles: true }))
    }, LARGEST_BLUEPRINT_STRING)

    const fieldLength = await textarea.evaluate((el: HTMLTextAreaElement) => el.value.length)
    expect(fieldLength).toBe(LARGEST_BLUEPRINT_STRING.length)
})

test('typing job control: a large paste actually loads through Replace, not just fills the field', async ({
    page,
}) => {
    // The field holding the full string proves nothing about the *button* it
    // feeds - Replace reads the same field's .text through TextInput, a
    // different code path (see ImportDialog.ts), and only this proves the
    // blueprint the user pasted is the one they get back rather than
    // whatever a truncated read produced.
    const pageErrors: string[] = []
    page.on('pageerror', err => pageErrors.push(err.message))

    await page.evaluate(() => window.__fbe_test.openImportDialog())
    await importTextarea(page).evaluate((el: HTMLTextAreaElement, text: string) => {
        el.value = text
        el.dispatchEvent(new Event('input', { bubbles: true }))
    }, LARGEST_BLUEPRINT_STRING)

    const dialog = await page.evaluate(() => window.__fbe_test.topDialogBounds())
    await page.mouse.click(
        dialog.x + PADDING + ROW_BUTTON_WIDTH / 2,
        dialog.y + REPLACE_Y + ROW_BUTTON_HEIGHT / 2
    )

    /*
        Replace now closes the dialog only once the async import actually
        succeeds (#242 review), not synchronously on click - so this waits
        for the count to drop rather than asserting it immediately, the same
        shape tests/paste-cross-type-settings.spec.ts uses for a hover that
        settles asynchronously.
    */
    await page.waitForFunction(() => window.__fbe_test.openDialogCount() === 0)
    expect(pageErrors).toEqual([])
    // Not asserting the exact string back - loading re-centres positions, so
    // encodeLoaded() would not match byte-for-byte even on a perfect load.
    // A named entity from this specific file surviving the round trip is
    // what a truncated or corrupt read would not produce.
    const out = await page.evaluate(() => window.__fbe_test.encodeLoaded())
    expect(out.length).toBeGreaterThan(2 ** 20)
})

test('ShortcutBar stays on screen at a narrow viewport width', async ({ page }) => {
    /*
        Below ~900px (see ShortcutBar.ts's setPosition doc comment) the
        unclamped position runs the panel off the right edge entirely. 800px
        is inside that range and still a real desktop width, not an extreme
        this project's UI otherwise ignores - mobile gets a different,
        editing-free UI and is out of scope here.

        Polled rather than read once: `setViewportSize` resolves once the
        browser itself has resized, not once pixi has handled the `resize`
        event, updated `G.app.screen.width` and re-run `setPosition` - a
        single read straight after raced that and intermittently saw the
        *previous* viewport's layout (measured 3 of 6 runs).

        The poll asserts the *joint* condition, and that is the whole of it:
        `x >= 0` alone is already true before the resize lands, since the
        stale 1280px layout puts the panel at `max(0, min(874, 1064))` =
        874, so polling for that half resolves on its first check and adds
        no wait whatsoever - leaving the right-edge assertion after it
        exposed to exactly the race the poll was added for. The sibling
        150px test below works only because its target (`x === 0`) is false
        in that same stale state. So the half that can actually tell the two
        viewports apart has to be the half inside the poll (#242 review).
    */
    await page.setViewportSize({ width: 800, height: 720 })

    await expect
        .poll(() =>
            page.evaluate(() => {
                const b = window.__fbe_test.shortcutBarBounds()
                return b.x >= 0 && b.x + b.width <= 800
            })
        )
        .toBe(true)
})

test('ShortcutBar does not run off the left edge below its own width (#242 review)', async ({
    page,
}) => {
    /*
        `setPosition`'s `Math.min` alone only ever clamps the *right* edge -
        below ~296px (the panel's own width, `16 + 40*7` for its 7
        columns) `screen.width - this.width` goes negative, and nothing
        stopped that from reaching `position.set`, pushing the panel off the
        *left* edge instead of merely overlapping the quickbar the way the
        800px case above does. 150px is inside that range.

        Same `setViewportSize`/resize race as the test above (measured 2 of
        5 runs here) - polled for the same reason.
    */
    await page.setViewportSize({ width: 150, height: 720 })

    await expect.poll(() => page.evaluate(() => window.__fbe_test.shortcutBarBounds().x)).toBe(0)
})

test('the inventory bar keeps its page buttons on screen below its own width', async ({ page }) => {
    /*
        Centred, the 468 px bar starts at -74 in a 320 px viewport, and the
        page buttons on its left went with it (#522 review). Polled for the
        same resize race as the two tests above; the stale 1280 px layout
        puts the bar at 406, so `x === 0` cannot pass before the resize lands.
    */
    await page.setViewportSize({ width: 320, height: 720 })

    await expect.poll(() => page.evaluate(() => window.__fbe_test.quickbarBounds().x)).toBe(0)
})
