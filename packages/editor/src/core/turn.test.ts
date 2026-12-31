import { describe, expect, it } from 'vite-plus/test'
import fixture from '../../../../tools/oracle/fixtures/turn-blueprint.json'
import { Turn, turnPivotNear, turnPoint, turnedTile } from './turn'

/** The game's own builds of a snapped blueprint, from tools/oracle/probe-turn-blueprint.mjs. */
type Grid = { label: string; ops: Record<string, { got: { x: number; y: number }[] }> }
const grids = fixture.grids as unknown as Grid[]

const wrap = (n: number, size: number): number => ((n % size) + size) % size

describe('turnPoint', () => {
    it('lands a chest where the game does when a snapped blueprint is rotated', () => {
        const snapped = grids.filter(g => g.label.startsWith('grid'))
        expect(snapped.length).toBeGreaterThan(3)
        for (const { label, ops } of snapped) {
            const [w, h, rx, ry] = (label.match(/-?\d+/g) ?? []).map(Number)
            const turns = { '4': 'rotate-clockwise', '12': 'rotate-counterclockwise' } as const
            for (const [direction, turn] of Object.entries(turns)) {
                const mine = turnPoint({ x: 0.5, y: 0.5 }, turn, { x: w, y: h })
                const [game] = ops[direction].got
                // The turned cell is as wide as the old one was tall.
                expect({ x: wrap(game.x - rx, h), y: wrap(game.y - ry, w) }, label).toEqual(mine)
            }
        }
    })

    it('undoes each turn with its opposite', () => {
        const cell = { x: 10, y: 16 }
        const at = { x: 3.5, y: 2.5 }
        const pairs: [Turn, Turn, boolean][] = [
            ['flip-horizontal', 'flip-horizontal', false],
            ['flip-vertical', 'flip-vertical', false],
            ['rotate-clockwise', 'rotate-counterclockwise', true],
        ]
        for (const [turn, back, swaps] of pairs) {
            const there = turnPoint(at, turn, cell)
            expect(turnPoint(there, back, swaps ? { x: cell.y, y: cell.x } : cell)).toEqual(at)
        }
    })
})

describe('turnPivotNear', () => {
    it('takes the exact middle when the tile grid allows it', () => {
        expect(turnPivotNear({ x: 1.5, y: 1.5 })).toEqual({ x: 1.5, y: 1.5 })
        expect(turnPivotNear({ x: 4, y: -7 })).toEqual({ x: 4, y: -7 })
    })

    it('stays within half a tile, or one tile with a rail', () => {
        const far = (
            ...where: [rail?: { x: number; y: number }, drawn?: { x: number; y: number }]
        ) => {
            const at = turnPivotNear({ x: 2.5, y: 3 }, ...where)
            return Math.hypot(at.x - 2.5, at.y - 3)
        }
        expect(far()).toBe(0.5)
        for (const rail of [
            { x: 9, y: 5 },
            { x: 8, y: 5 },
        ]) {
            expect(far(rail)).toBeLessThanOrEqual(1)
            // Every entity can be drawn half a tile over, on one axis or both.
            const drawn = { x: 0.5, y: 0 }
            expect(far({ x: rail.x + 0.5, y: rail.y }, drawn)).toBeLessThanOrEqual(1)
        }
    })
})

it('swaps the hazard stripes and leaves other tiles alone', () => {
    expect(turnedTile('hazard-concrete-left')).toBe('hazard-concrete-right')
    expect(turnedTile('refined-hazard-concrete-right')).toBe('refined-hazard-concrete-left')
    expect(turnedTile('refined-concrete')).toBe('refined-concrete')
})
