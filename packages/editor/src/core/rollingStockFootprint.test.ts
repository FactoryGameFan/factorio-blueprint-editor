import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { IEntity, IPoint } from '../types'
import { Blueprint } from './Blueprint'
import { Entity } from './Entity'
import FD, { getEntitySize, loadData } from './factorioData'

/*
    A blueprint gives rolling stock an `orientation` and no `direction`, and the
    footprint used to read only `direction`. So every east-west train held the
    tiles of a north-south one (#554): it blocked the ground above and below its
    rail, and the pointer found it only there.
*/

const box = (w: number, h: number): [number, number][] => [
    [-w, -h],
    [w, h],
]

const rotatable = ['placeable-neutral', 'player-creation']

beforeAll(() => {
    loadData(
        JSON.stringify({
            items: {},
            fluids: {},
            signals: {},
            recipes: {},
            entities: {
                'wooden-chest': {
                    type: 'container',
                    name: 'wooden-chest',
                    collision_box: box(0.35, 0.35),
                },
                'rail-signal': {
                    type: 'rail-signal',
                    name: 'rail-signal',
                    collision_box: box(0.2, 0.2),
                },
                'straight-rail': {
                    type: 'straight-rail',
                    name: 'straight-rail',
                    flags: ['building-direction-8-way'],
                    collision_box: box(0.7, 0.99),
                },
                locomotive: {
                    type: 'locomotive',
                    name: 'locomotive',
                    flags: [...rotatable, 'placeable-off-grid'],
                    collision_box: box(0.6, 2.6),
                },
                'cargo-wagon': {
                    type: 'cargo-wagon',
                    name: 'cargo-wagon',
                    flags: [...rotatable, 'placeable-off-grid'],
                    collision_box: box(0.6, 2.4),
                },
            },
            tiles: {},
            inventoryLayout: [],
            utilitySprites: {},
            utilityConstants: {},
            guiStyle: {},
            defines: {},
        })
    )
})

const load = (entities: Omit<IEntity, 'entity_number'>[]): Blueprint =>
    new Blueprint({ entities: entities.map((e, i) => ({ ...e, entity_number: i + 1 })) })

const entityOf = (bp: Blueprint, entityNumber: number): Entity => {
    const entity = bp.entities.get(entityNumber)
    if (entity === undefined) throw new Error(`no entity ${entityNumber} in this blueprint`)
    return entity
}

/** The tiles the pointer finds the entity on, relative to its position. */
const cellsHolding = (bp: Blueprint, entity: Entity): string[] => {
    const cells: string[] = []
    for (let x = -8; x < 8; x++) {
        for (let y = -8; y < 8; y++) {
            const at = { x: entity.position.x + x + 0.5, y: entity.position.y + y + 0.5 }
            if (bp.entityPositionGrid.getEntityAtPosition(at) === entity) cells.push(`${x},${y}`)
        }
    }
    return cells.sort()
}

const block = (x0: number, x1: number, y0: number, y1: number): string[] => {
    const cells: string[] = []
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) cells.push(`${x},${y}`)
    return cells.sort()
}

const EAST_WEST = block(-3, 2, -1, 0)
const NORTH_SOUTH = block(-1, 0, -3, 2)

const locomotive = (orientation: number, position: IPoint = { x: 0, y: 0 }) => ({
    name: 'locomotive',
    position,
    orientation,
})

const railsUnder = (): Omit<IEntity, 'entity_number'>[] =>
    [-5, -3, -1, 1, 3, 5].map(x => ({
        name: 'straight-rail',
        position: { x, y: 0 },
        direction: 4,
    }))

describe('the size of rolling stock', () => {
    it.each(['locomotive', 'cargo-wagon'])('%s: orientation and direction agree', name => {
        const e = FD.entities[name]
        const long = name === 'locomotive' ? 6 : 5
        for (const [orientation, direction] of [
            [0, 0],
            [0.25, 4],
            [0.5, 8],
            [0.75, 12],
        ]) {
            const size = direction % 8 === 0 ? { x: 2, y: long } : { x: long, y: 2 }
            expect(getEntitySize(e, 0, orientation), `orientation ${orientation}`).toEqual(size)
            expect(getEntitySize(e, direction), `direction ${direction}`).toEqual(size)
        }
        expect(getEntitySize(e, 0, 0.125)).toEqual({ x: 5, y: 5 })
    })

    it('ignores an orientation that is not a number', () => {
        for (const bad of [null, 'east', NaN, {}]) {
            expect(getEntitySize(FD.entities.locomotive, 4, bad as number)).toEqual({ x: 6, y: 2 })
        }
    })

    it('ignores an orientation on anything else', () => {
        const rail = FD.entities['straight-rail']
        expect(getEntitySize(rail, 0, 0.125)).toEqual(getEntitySize(rail, 0))
    })
})

describe('the tiles rolling stock holds', () => {
    it.each([
        [0, NORTH_SOUTH],
        [0.25, EAST_WEST],
        [0.5, NORTH_SOUTH],
        [0.75, EAST_WEST],
    ])('a locomotive at orientation %s', (orientation, cells) => {
        const bp = load([locomotive(orientation)])
        expect(cellsHolding(bp, entityOf(bp, 1))).toEqual(cells)
    })

    it.each(['rails first', 'train first'])('is found over its rails, %s', order => {
        const train = locomotive(0.75)
        const bp = load(
            order === 'rails first' ? [...railsUnder(), train] : [train, ...railsUnder()]
        )
        const loco = entityOf(bp, order === 'rails first' ? 7 : 1)
        expect(cellsHolding(bp, loco)).toEqual(EAST_WEST)
    })

    it('leaves a signal it reaches on a diagonal on top', () => {
        const bp = load([locomotive(0.125), { name: 'rail-signal', position: { x: 1.5, y: 1.5 } }])
        const signal = entityOf(bp, 2)
        expect(bp.entityPositionGrid.getEntityAtPosition(signal.position)).toBe(signal)
    })

    it('leaves the ground beside an east-west rail free', () => {
        const bp = load([...railsUnder(), locomotive(0.75)])
        const { x, y } = entityOf(bp, 7).position
        const free = (dx: number, dy: number): boolean =>
            bp.entityPositionGrid.isAreaAvailable('wooden-chest', { x: x + dx, y: y + dy })
        expect(free(0.5, -1.5)).toBe(true)
        expect(free(0.5, 1.5)).toBe(true)
        expect(free(0.5, 0.5)).toBe(false)
    })
})

describe('moving and turning a loaded train', () => {
    it('is refused where only its east-west tiles reach', () => {
        const bp = load([locomotive(0.25), { name: 'wooden-chest', position: { x: 4.5, y: 0.5 } }])
        const loco = entityOf(bp, 1)
        const by = (dx: number, dy: number) => ({
            x: loco.position.x + dx,
            y: loco.position.y + dy,
        })
        const grid = bp.entityPositionGrid
        expect(grid.canMoveTo(loco, by(1, 0))).toBe(true)
        expect(grid.canMoveTo(loco, by(2, 0))).toBe(false)
        for (const [dx, fits] of [
            [1, true],
            [2, false],
        ] as const) {
            const target = {
                entity: loco,
                position: by(dx, 0),
                direction: loco.direction,
                orientation: loco.orientation,
            }
            expect(grid.canGroupRelocate([target])).toBe(fits)
        }
    })

    it('leaves no stale tiles when a mirror turns its direction, or on undo', () => {
        const bp = load([locomotive(0.75)])
        const loco = entityOf(bp, 1)
        const { x, y } = loco.position
        const at = (px: number, py: number) =>
            bp.entityPositionGrid.getEntityAtPosition({ x: px + 0.5, y: py + 0.5 })

        loco.relocate({ x: x + 10, y }, 4)
        expect(cellsHolding(bp, loco)).toEqual(EAST_WEST)
        expect(at(x, y)).toBeUndefined()

        bp.history.undo()
        expect(cellsHolding(bp, loco)).toEqual(EAST_WEST)
        expect(at(x + 10, y)).toBeUndefined()

        bp.removeEntity(loco)
        for (let dx = -16; dx < 16; dx++) {
            for (let dy = -8; dy < 8; dy++) expect(at(x + dx, y + dy)).toBeUndefined()
        }
    })

    it('turns by half on a diagonal, where its tiles are a square', () => {
        const bp = load([locomotive(0.125)])
        const loco = entityOf(bp, 1)
        expect(loco.size).toEqual({ x: 5, y: 5 })
        loco.rotate()
        expect(loco.orientation).toBe(0.625)
    })
})
