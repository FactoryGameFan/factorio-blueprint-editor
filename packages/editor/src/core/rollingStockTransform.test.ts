import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { Blueprint } from './Blueprint'
import { Entity } from './Entity'
import { loadData, wrapTurn } from './factorioData'

/*
    Rotating or flipping a group has to turn a loaded train's `orientation`
    (#552): the game reads that and ignores `direction` beside it.

    The rotations are the game's own answers, from the probe in #552 on 2.0.77.
    A flip needs a player, which a headless run has not got, so its rule was
    read out of the game's code instead: `-o` across x and half a turn minus
    `o` across y. Neither swaps front and back.
*/

const stock = (name: string, halfLength: number): Record<string, unknown> => ({
    type: name,
    name,
    flags: ['placeable-neutral', 'player-creation', 'placeable-off-grid'],
    collision_box: [
        [-0.6, -halfLength],
        [0.6, halfLength],
    ],
})

beforeAll(() => {
    loadData(
        JSON.stringify({
            items: {},
            fluids: {},
            signals: {},
            recipes: {},
            entities: {
                locomotive: stock('locomotive', 2.6),
                'cargo-wagon': stock('cargo-wagon', 2.4),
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

const load = (name: string, heading: { orientation?: number; direction?: number }): Entity => {
    const bp = new Blueprint({
        entities: [{ entity_number: 1, name, position: { x: 0, y: 0 }, ...heading }],
    })
    const entity = bp.entities.get(1)
    if (entity === undefined) throw new Error('the blueprint lost its entity')
    return entity
}

const blueprintOf = (entity: Entity): Blueprint => entity.Blueprint

/** The tiles the grid finds the entity on, relative to its position. */
const extentOf = (entity: Entity): { x: number; y: number } => {
    const xs = new Set<number>()
    const ys = new Set<number>()
    for (let x = -12; x < 12; x++) {
        for (let y = -12; y < 12; y++) {
            const at = { x: entity.position.x + x + 0.5, y: entity.position.y + y + 0.5 }
            if (blueprintOf(entity).entityPositionGrid.getEntityAtPosition(at) === entity) {
                xs.add(x)
                ys.add(y)
            }
        }
    }
    return { x: xs.size, y: ys.size }
}

describe('a rotated copy', () => {
    it.each([
        ['locomotive', 0.75, 0],
        ['locomotive', 0.5, 0.75],
        ['locomotive', 0.125, 0.375],
        // the game does not fold a wagon into half a turn, though its back equals its front
        ['cargo-wagon', 0.25, 0.5],
        ['cargo-wagon', 0.625, 0.875],
    ])('%s at %s turns clockwise to %s, and back', (name, before, after) => {
        const turned = load(name, { orientation: before }).getRotatedCopy()
        expect(turned.orientation).toBe(after)
        expect(turned.getRotatedCopy(true).orientation).toBe(before)
    })

    it('is itself again after four turns', () => {
        let entity = load('locomotive', { orientation: 0.125 })
        for (let i = 0; i < 4; i++) entity = entity.getRotatedCopy()
        expect(entity.orientation).toBe(0.125)
    })

    it('covers the turned tiles', () => {
        const entity = load('locomotive', { orientation: 0.75 })
        expect(entity.size).toEqual({ x: 6, y: 2 })
        expect(entity.getRotatedCopy().size).toEqual({ x: 2, y: 6 })
    })
})

describe('a flipped copy', () => {
    it.each([
        // orientation, flipped across x, flipped across y
        [0, 0, 0.5],
        [0.25, 0.75, 0.25],
        [0.5, 0.5, 0],
        [0.75, 0.25, 0.75],
        [0.125, 0.875, 0.375],
    ])('at %s gives %s across x and %s across y', (before, acrossX, acrossY) => {
        const entity = load('locomotive', { orientation: before })
        expect(entity.getFlippedCopy(false).orientation).toBe(acrossX)
        expect(entity.getFlippedCopy(true).orientation).toBe(acrossY)
        for (const vertical of [false, true]) {
            const twice = entity.getFlippedCopy(vertical).getFlippedCopy(vertical)
            expect(twice.orientation).toBe(before)
        }
    })
})

it('gives no orientation to a train the editor placed', () => {
    const entity = load('locomotive', { direction: 4 })
    for (const copy of [
        entity.getRotatedCopy(),
        entity.getFlippedCopy(false),
        entity.getFlippedCopy(true),
    ]) {
        expect(copy.rawEntity).not.toHaveProperty('orientation')
    }
    entity.turnTo(8)
    expect(entity.orientation).toBeUndefined()
    expect(entity.direction).toBe(8)
    expect(extentOf(entity)).toEqual({ x: 2, y: 6 })
})

it('relocates with an orientation as one undo step, on the right tiles', () => {
    const entity = load('locomotive', { orientation: 0.75 })
    const { history } = blueprintOf(entity)
    const start = { ...entity.position }
    const { revision } = history

    entity.relocate({ x: start.x + 3, y: start.y + 1 }, 4, 0)
    expect(history.revision).toBe(revision + 1)
    expect(extentOf(entity)).toEqual({ x: 2, y: 6 })

    history.undo()
    expect(entity.position).toEqual(start)
    expect(entity.orientation).toBe(0.75)
    expect(extentOf(entity)).toEqual({ x: 6, y: 2 })

    history.redo()
    expect(entity.orientation).toBe(0)
    expect(extentOf(entity)).toEqual({ x: 2, y: 6 })
})

describe('placing a train onto the same train', () => {
    it('turns a loaded one to the heading placed on it', () => {
        const entity = load('locomotive', { orientation: 0.75 })
        // painted east from the toolbox, which gives only a direction
        entity.turnTo(4)
        expect(entity.orientation).toBe(0.25)
        // pasted north from a blueprint, which gives only an orientation
        entity.turnTo(0, 0)
        expect(entity.orientation).toBe(0)
        expect(extentOf(entity)).toEqual({ x: 2, y: 6 })
    })

    it('compares headings, not directions', () => {
        const entity = load('locomotive', { orientation: 0.75 })
        const grid = blueprintOf(entity).entityPositionGrid
        const placed = (direction: number, orientation?: number): Entity | undefined =>
            grid.checkSameEntityAndDifferentDirection(
                'locomotive',
                direction,
                entity.position,
                orientation
            )
        expect(placed(0, 0.25)).toBe(entity)
        expect(placed(4)).toBe(entity)
        expect(placed(0, 0.75)).toBeUndefined()
        expect(placed(12)).toBeUndefined()
    })
})

it('wraps an orientation into one turn', () => {
    expect([-0.25, 0, 0.5, 1, 1.125].map(wrapTurn)).toEqual([0.75, 0, 0.5, 0, 0.125])
})
