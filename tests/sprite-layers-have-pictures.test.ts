import { readFileSync } from 'node:fs'
import { beforeAll, expect, it } from 'vite-plus/test'
import FD, { loadData } from '../packages/editor/src/core/factorioData'
import { getSpriteData } from '../packages/editor/src/core/spriteDataBuilder'

beforeAll(() => loadData(readFileSync('packages/exporter/data/output/data.json', 'utf8')))

/*
    The data often holds several pictures together under `layers`. A generator
    that passes on the holder draws nothing for it and says nothing, which hid the
    steel frame of every elevated rail, and the body of the pump (#745).
*/
it('every layer that a generator returns has a picture', () => {
    const empty = new Set<string>()
    let checked = 0
    for (const name of Object.keys(FD.entities)) {
        if (name.startsWith('dummy-')) continue
        for (let dir = 0; dir < 16; dir += 2) {
            const drawn = getSpriteData({ name, dir, position: { x: 0, y: 0 } } as Parameters<
                typeof getSpriteData
            >[0])
            // A direction that some entities cannot face, such as an artillery turret's diagonal.
            if (!Array.isArray(drawn)) continue
            for (const layer of drawn) {
                checked += 1
                if (!layer.filename && !('filenames' in layer)) empty.add(name)
            }
        }
    }
    expect(checked).toBeGreaterThan(2000)
    expect([...empty]).toEqual([])
})
