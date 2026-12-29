import { describe, expect, it, vi } from 'vite-plus/test'
import { readFileSync } from 'node:fs'
import { likelyMods } from '../packages/editor/src/core/modNames'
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

describe('modNames.json', () => {
    it('holds no name the editor knows', () => {
        const fd = JSON.parse(readFileSync('packages/exporter/data/output/data.json', 'utf8'))
        const clashes = Object.values(table.mods)
            .flat()
            .filter(name => name in fd.entities || name in fd.tiles)
        expect(clashes).toEqual([])
    })
})
