import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { readFileSync } from 'node:fs'
import { likelyMods } from '../packages/editor/src/core/modNames'
import {
    getAndClearLoadWarnings,
    getBlueprintOrBookFromSource,
} from '../packages/editor/src/core/bpString'
import { loadData } from '../packages/editor/src/core/factorioData'
import { encodeBlueprint, packVersion } from './helpers/encode-blueprint'
import table from '../packages/editor/src/core/modNames.json'

describe('likelyMods', () => {
    it('names a mod from its prefix without fetching the table', async () => {
        const load = vi.fn(async () => ({}))
        expect(await likelyMods(['kr-fluid-burner', 'ee-infinity-loader', 'kr-x'], load)).toEqual([
            'Editor Extensions',
            'Krastorio 2',
        ])
        expect(load).not.toHaveBeenCalled()
    })

    it.each([
        ['mukmoux-pasture', 'Pyanodons'],
        ['industrial-furnace', 'AAI mods'],
        // Bob's name for it before 2.0. The dataset is Sea Block's, but Bob's
        // alone has it too, so the answer must not be Sea Block.
        ['ultimate-transport-belt', "Bob's or Angel's Mods"],
    ])('names a mod for %s, which has no prefix', async (name, mod) => {
        expect(await likelyMods([name])).toEqual([mod])
    })

    it.each([
        ['a name no mod is known for', 'no-such-thing'],
        ['a name several mods share', 'concrete-wall'],
        ['a tile the base game has and data.json does not', 'red-refined-concrete'],
        ['a tile from an older Factorio', 'grass-1'],
        ['an entity from Factorio 1.1', 'filter-inserter'],
        ['an entity from Factorio 1.0', 'crash-site-assembling-machine-1-repaired'],
        ['a mod that Sea Block bundles', 'spacex-combinator'],
        ['another mod that Sea Block bundles', 'sct-lab-t2'],
        ['a property every object has', 'constructor'],
    ])('stays silent on %s', async (_, name) => {
        expect(await likelyMods([name])).toEqual([])
    })

    it('ignores a name that is not a string', async () => {
        expect(await likelyMods([null, undefined, 7, {}, 'se-pylon'])).toEqual([
            'Space Exploration',
        ])
    })

    it('keeps the prefix answers when the table cannot be loaded', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const load = () => Promise.reject(new Error('offline'))
        expect(await likelyMods(['mukmoux-pasture', 'kr-x'], load)).toEqual(['Krastorio 2'])
        expect(warn).toHaveBeenCalledOnce()
        warn.mockRestore()
    })
})

it('does not wait forever for the table', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
        const mods = likelyMods(['mukmoux-pasture', 'kr-x'], () => new Promise(() => {}))
        await vi.advanceTimersByTimeAsync(3000)
        expect(await mods).toEqual(['Krastorio 2'])
        expect(vi.getTimerCount()).toBe(0)
    } finally {
        warn.mockRestore()
        vi.useRealTimers()
    }
})

describe('a load overtaken by a newer one leaves no warnings behind', () => {
    const source = (name: string): string =>
        encodeBlueprint({
            item: 'blueprint',
            version: packVersion(2, 0, 55),
            entities: [{ entity_number: 1, name, position: { x: 0.5, y: 0.5 } }],
        })

    beforeAll(() => loadData(readFileSync('packages/exporter/data/output/data.json', 'utf8')))
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.spyOn(console, 'log').mockImplementation(() => {})
    })
    afterEach(() => {
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
    })

    it('while it waits for its URL', async () => {
        let respond: (response: Response) => void = () => {}
        vi.stubGlobal('fetch', () => new Promise<Response>(resolve => (respond = resolve)))
        const older = getBlueprintOrBookFromSource('https://example.com/blueprint.txt')
        await getBlueprintOrBookFromSource(source('inserter'))
        getAndClearLoadWarnings()
        respond(new Response(source('kr-fluid-burner')))
        expect(await older).toBeDefined()
        expect(getAndClearLoadWarnings()).toEqual([])
    })
})

describe('modNames.json', () => {
    it('holds no name the editor knows', () => {
        const fd = JSON.parse(readFileSync('packages/exporter/data/output/data.json', 'utf8'))
        const clashes = Object.values(table.mods)
            .flat()
            .filter(name => name in fd.entities || name in fd.tiles)
        expect(clashes).toEqual([])
    })
})
