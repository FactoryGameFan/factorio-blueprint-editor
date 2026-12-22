import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { IEntity, IPoint } from '../types'
import { Blueprint } from './Blueprint'
import { getFactorioVersion } from './factorioVersion'
import { loadData } from './factorioData'

/*
    Loading a blueprint used to snap a wagon to the tile grid, half a tile from
    where the game put it (#573). `serialize()` re-centres everything, so only a
    position relative to another entity can show it - hence the chest.
*/

const box = (w: number, h: number): [number, number][] => [
    [-w, -h],
    [w, h],
]

const stock = (name: string, halfLength: number): Record<string, unknown> => ({
    type: name,
    name,
    flags: ['placeable-neutral', 'player-creation', 'placeable-off-grid'],
    collision_box: box(0.6, halfLength),
})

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
                'land-mine': {
                    type: 'land-mine',
                    name: 'land-mine',
                    flags: ['placeable-off-grid'],
                    collision_box: box(0.4, 0.4),
                },
                locomotive: stock('locomotive', 2.6),
                'cargo-wagon': stock('cargo-wagon', 2.4),
                'fluid-wagon': stock('fluid-wagon', 2.4),
                'artillery-wagon': stock('artillery-wagon', 2.4),
                'infinity-cargo-wagon': stock('infinity-cargo-wagon', 2.4),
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

/** Where the entity ends up relative to a chest at (20.5, 20.5), after a load and an export. */
function roundTrip(entity: Omit<IEntity, 'entity_number'>): IPoint {
    const bp = new Blueprint({
        version: getFactorioVersion(2, 0, 55),
        entities: [
            { entity_number: 1, name: 'wooden-chest', position: { x: 20.5, y: 20.5 } },
            { ...entity, entity_number: 2 },
        ],
    })
    const [chest, other] = bp.serialize().entities ?? []
    return {
        x: other.position.x - chest.position.x + 20.5,
        y: other.position.y - chest.position.y + 20.5,
    }
}

describe('rolling stock keeps the position a blueprint gives it', () => {
    for (const name of [
        'locomotive',
        'cargo-wagon',
        'fluid-wagon',
        'artillery-wagon',
        'infinity-cargo-wagon',
    ]) {
        it.each([0, 0.25, 0.5, 0.75])(`${name} at orientation %d`, orientation => {
            const position = { x: 8, y: 1 }
            expect(roundTrip({ name, position, orientation })).toEqual(position)
        })
    }

    it('a wagon on a diagonal rail, where the game writes 1/256ths', () => {
        const position = { x: -35.05078125, y: 35.05078125 }
        expect(roundTrip({ name: 'cargo-wagon', position, orientation: 0.125 })).toEqual(position)
    })

    it('a land mine off the grid is still snapped to a tile', () => {
        expect(roundTrip({ name: 'land-mine', position: { x: 8.3, y: 1.6 } })).toEqual({
            x: 8.5,
            y: 1.5,
        })
    })
})
