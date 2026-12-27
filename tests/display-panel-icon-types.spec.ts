import { test, expect } from '@playwright/test'
import { encodeBlueprint, packVersion } from './helpers/encode-blueprint'
import { loadBlueprint, waitForEditor } from './helpers/fbe-test-api'
import { suppressOverlays } from './helpers/overlays'

/*
    A display panel's icon can be any kind of signal the game has
    (tools/oracle/fixtures/signal-quality.json). A kind the panel's draw did not
    know threw, and the panel became a placeholder box. A recipe that shows its
    product's icon, and an item whose icon is drawn in layers, got a blank one.
*/
const PANEL = '__base__/graphics/entity/display-panel/'
const ICONS: { signal: { name: string; type?: string }; draws: string[] }[] = [
    { signal: { name: 'iron-plate' }, draws: ['iron-plate'] },
    { signal: { type: 'fluid', name: 'water' }, draws: ['water'] },
    { signal: { type: 'virtual', name: 'signal-A' }, draws: ['signal_A'] },
    { signal: { type: 'entity', name: 'stone-furnace' }, draws: ['stone-furnace'] },
    { signal: { type: 'space-location', name: 'vulcanus' }, draws: ['vulcanus'] },
    { signal: { type: 'quality', name: 'epic' }, draws: ['quality-epic'] },
    {
        signal: { type: 'asteroid-chunk', name: 'metallic-asteroid-chunk' },
        draws: ['metallic-asteroid-chunk'],
    },
    { signal: { type: 'recipe', name: 'speed-module' }, draws: ['speed-module'] },
    { signal: { name: 'lane-splitter' }, draws: ['splitter', 'signal_1'] },
    // From a mod: the panel is still drawn, only without the icon.
    { signal: { name: 'not-in-the-data' }, draws: [] },
]

test('a display panel is drawn with every kind of icon', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', e => errors.push(String(e)))
    await suppressOverlays(page)
    await waitForEditor(page)
    await loadBlueprint(
        page,
        encodeBlueprint({
            item: 'blueprint',
            version: packVersion(2, 0, 77),
            icons: [{ index: 1, signal: { name: 'display-panel' } }],
            entities: ICONS.map(({ signal }, i) => ({
                entity_number: i + 1,
                name: 'display-panel',
                position: { x: i * 2 + 0.5, y: 0.5 },
                icon: signal,
            })) as any,
        })
    )
    const drawn = await page.evaluate(
        count => Array.from({ length: count }, (_, i) => window.__fbe_test.spriteLayerFiles(i + 1)),
        ICONS.length
    )
    const summary = drawn.map((files, i) => ({
        signal: ICONS[i].signal,
        panel: files !== 'FAILED' && files.some(f => f.startsWith(PANEL)),
        draws:
            files === 'FAILED'
                ? files
                : files.filter(f => !f.startsWith(PANEL)).map(f => f.replace(/^.*\/|\.png$/g, '')),
    }))
    expect(summary).toEqual(ICONS.map(icon => ({ ...icon, panel: true })))
    expect(errors).toEqual([])
})
