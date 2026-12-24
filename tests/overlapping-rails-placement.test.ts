import { beforeAll, describe, expect, it } from 'vite-plus/test'
import * as fs from 'fs'
import * as path from 'path'
import { Blueprint } from '../packages/editor/src/core/Blueprint'
import type { Entity } from '../packages/editor/src/core/Entity'
import { loadData } from '../packages/editor/src/core/factorioData'

/*
    Issue #183. isAreaAvailable remembered only the last curved rail and the last
    gate it found, so what it answered over two of them depended on the order the
    grid listed them in.

    The rail refusal and the mixed gates fail on that code. The signal case does
    not: a cell lists its larger entity first, so the smaller 2.0 curve was always
    the last one found and gave the right answer by luck. It pins the measured rule.
*/

beforeAll(() => {
    const data = path.resolve(process.cwd(), 'packages/exporter/data/output/data.json')
    loadData(fs.readFileSync(data, 'utf8'))
})

type Placed = { name: string; direction: number; x: number; y: number }

/** The blueprint holding `placed` in the order given and in the reverse one. */
function bothOrders(placed: Placed[]): Blueprint[] {
    return [placed, [...placed].reverse()].map(
        list =>
            new Blueprint({
                entities: list.map(({ name, direction, x, y }, i) => ({
                    entity_number: i + 1,
                    name,
                    direction,
                    position: { x, y },
                })),
            } as ConstructorParameters<typeof Blueprint>[0])
    )
}

function find(bp: Blueprint, name: string): Entity {
    const entity = [...bp.entities.values()].find(e => e.name === name)
    if (entity === undefined) throw new Error(`no ${name}`)
    return entity
}

// A row of tools/oracle/fixtures/signal-on-two-curves.json: the game lets these
// two overlap, and takes a signal on one of the tiles both rectangles cover.
const OVERLAPPING_CURVES: Placed[] = [
    { name: 'legacy-curved-rail', direction: 0, x: 0, y: 0 },
    { name: 'curved-rail-a', direction: 0, x: -1, y: 4 },
]

describe('placing over two overlapping curved rails', () => {
    it('allows a signal on their shared tiles, whichever comes first', () => {
        for (const bp of bothOrders(OVERLAPPING_CURVES)) {
            const { x, y } = find(bp, 'curved-rail-a').position
            const answers: boolean[] = []
            for (let dx = -4.5; dx <= 4.5; dx++) {
                for (let dy = -4.5; dy <= 4.5; dy++) {
                    const pos = { x: Math.floor(x) + dx, y: Math.floor(y) + dy }
                    const here = bp.entityPositionGrid.getEntitiesInArea({ ...pos, w: 1, h: 1 })
                    if (here.length < 2) continue
                    answers.push(bp.entityPositionGrid.isAreaAvailable('rail-signal', pos))
                }
            }
            expect(answers.length).toBeGreaterThan(0)
            expect(answers).not.toContain(false)
        }
    })

    it('refuses a third rail exactly on either of them', () => {
        for (const bp of bothOrders(OVERLAPPING_CURVES)) {
            for (const { name } of OVERLAPPING_CURVES) {
                const { position } = find(bp, name)
                expect(bp.entityPositionGrid.isAreaAvailable(name, position, 0)).toBe(false)
            }
        }
    })
})

describe('placing a straight rail over two gates', () => {
    const overGates = (directions: [number, number]): boolean[] =>
        bothOrders(
            directions.map((direction, i) => ({ name: 'gate', direction, x: i + 0.5, y: 0.5 }))
        ).map(bp => {
            const [a, b] = [...bp.entities.values()].map(e => e.position)
            const pos = { x: (a.x + b.x) / 2, y: a.y + 0.5 }
            return bp.entityPositionGrid.isAreaAvailable('straight-rail', pos, 4)
        })

    it('allows it only when every gate crosses the rail', () => {
        expect(overGates([0, 0])).toEqual([true, true])
        expect(overGates([0, 4])).toEqual([false, false])
        expect(overGates([4, 0])).toEqual([false, false])
        expect(overGates([4, 4])).toEqual([false, false])
    })
})
