import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import fixture from '../tools/oracle/fixtures/rail-lattice.json'
import { Blueprint } from '../packages/editor/src/core/Blueprint'
import FD, { loadData } from '../packages/editor/src/core/factorioData'
import { railHalf } from '../packages/editor/src/core/railLattice'

beforeAll(() => {
    loadData(readFileSync('packages/exporter/data/output/data.json', 'utf8'))
})

const mod2 = (n: number): number => ((n % 2) + 2) % 2

it('is the half the game puts every rail on, in every direction', () => {
    expect(new Set(fixture.rails.map(r => r.type)).size).toBe(12)
    for (const { name, type, direction, half } of fixture.rails) {
        const { x, y } = railHalf(type, direction) ?? {}
        expect([x, y], `${name} ${direction}`).toEqual(half)
    }
})

it('is undefined for a rail signal, which follows a rail and not the grid', () => {
    expect(railHalf('rail-signal', 0)).toBeUndefined()
})

it('matters: the game loses the train on a track that is off by one on one axis', () => {
    expect(fixture.moved.map(m => [m.move, m.locomotives])).toEqual([
        [[0, 0], 1],
        [[0, 1], 0],
        [[1, 0], 0],
        [[1, 1], 1],
    ])
})

describe('an export with no absolute snapping', () => {
    // A chest on either side moves the centre by one, so both parities are asked.
    it.each([10.5, 12.5])('puts every rail on its own half, with a chest at %s', chest => {
        const wrong: string[] = []
        for (const { name, direction, half } of fixture.rails) {
            if (!FD.entities[name]) continue
            const bp = new Blueprint({
                entities: [
                    { entity_number: 1, name, direction, position: { x: half[0], y: half[1] } },
                    { entity_number: 2, name: 'wooden-chest', position: { x: chest, y: chest } },
                ],
            })
            const at = bp.serialize().entities?.[0].position
            if (!at || mod2(at.x) !== half[0] || mod2(at.y) !== half[1]) {
                wrong.push(`${name} ${direction} at ${at?.x},${at?.y}`)
            }
        }
        expect(wrong).toEqual([])
    })
})
