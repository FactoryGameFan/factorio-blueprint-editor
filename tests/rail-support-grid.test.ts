import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { Blueprint } from '../packages/editor/src/core/Blueprint'
import { loadData } from '../packages/editor/src/core/factorioData'

beforeAll(() => {
    loadData(readFileSync('packages/exporter/data/output/data.json', 'utf8'))
})

/** What the blueprint exports, with positions counted from the rail support. */
const exported = (x: number, y: number, direction: number, chest: number) => {
    const { entities = [], tiles = [] } = new Blueprint({
        entities: [
            { entity_number: 1, name: 'rail-support', position: { x, y }, direction },
            { entity_number: 2, name: 'iron-chest', position: { x: x + chest, y: y + 3.5 } },
        ],
        tiles: [{ name: 'concrete', position: { x: x - 2, y: y - 3 } }],
    }).serialize()
    const support = entities[0].position
    const from = (p: { x: number; y: number }) => [p.x - support.x, p.y - support.y]
    return { support, chest: from(entities[1].position), tile: from(tiles[0].position) }
}

describe('a rail support with no rail', () => {
    for (let direction = 0; direction < 16; direction++) {
        // Both parities on each axis, and a chest that is or is not the left edge.
        for (const [x, y] of [
            [190, 69],
            [191, 69],
            [190, 70],
            [191, 70],
        ]) {
            for (const chest of [5.5, -5.5]) {
                it(`exports direction ${direction} at ${x},${y} on whole numbers, chest at ${chest}`, () => {
                    const out = exported(x, y, direction, chest)
                    expect([out.support.x % 1, out.support.y % 1].map(Math.abs)).toEqual([0, 0])
                    expect(out.chest).toEqual([chest, 3.5])
                    expect(out.tile).toEqual([-2, -3])
                })
            }
        }
    }
})

it('leaves rails on their own half of the grid beside a support', () => {
    const { entities = [] } = new Blueprint({
        entities: [
            { entity_number: 1, name: 'rail-support', position: { x: 0, y: 1 }, direction: 4 },
            {
                entity_number: 2,
                name: 'elevated-straight-rail',
                position: { x: 9, y: 1 },
                direction: 4,
            },
        ],
    }).serialize()
    expect(entities[1].position.x - entities[0].position.x).toBe(9)
    expect(entities[1].position.y - entities[0].position.y).toBe(0)
    expect([entities[1].position.x % 2, entities[1].position.y % 2].map(Math.abs)).toEqual([1, 1])
})
