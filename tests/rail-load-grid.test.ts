import { readFileSync } from 'node:fs'
import { beforeAll, expect, it } from 'vite-plus/test'
import { Blueprint } from '../packages/editor/src/core/Blueprint'
import FD, { loadData } from '../packages/editor/src/core/factorioData'
import { railHalf } from '../packages/editor/src/core/railLattice'

beforeAll(() => loadData(readFileSync('packages/exporter/data/output/data.json', 'utf8')))

/*
    A rail covering an odd number of tiles used to move the whole blueprint half
    a tile off the canvas grid when it was the one on the left or top edge. What
    was placed by hand then sat half a tile from everything loaded.
*/
it('a blueprint loads on whole tiles whichever rail is on its edge', () => {
    const wrong: string[] = []
    let checked = 0
    for (const { name, type } of Object.values(FD.entities)) {
        // The dummies are the game's own previews, which no blueprint holds.
        if (!type.includes('rail') || name.startsWith('dummy-')) continue
        if (type === 'rail-signal' || type === 'rail-chain-signal') continue
        for (let direction = 0; direction < 16; direction++) {
            const { x, y } = railHalf(type, direction) ?? { x: 0, y: 0 }
            const { entities } = new Blueprint({
                entities: [
                    { entity_number: 1, name, position: { x, y }, direction },
                    { entity_number: 2, name: 'iron-chest', position: { x: 20.5, y: 20.5 } },
                ],
            })
            const [rail, chest] = entities.valuesArray().map(e => e.position)
            checked += 1
            const onGrid =
                Number.isInteger(rail.x) &&
                Number.isInteger(rail.y) &&
                Number.isInteger(chest.x - 0.5) &&
                Number.isInteger(chest.y - 0.5)
            if (!onGrid) wrong.push(`${name} ${direction}`)
        }
    }
    expect(checked).toBeGreaterThan(150)
    expect(wrong).toEqual([])
})
