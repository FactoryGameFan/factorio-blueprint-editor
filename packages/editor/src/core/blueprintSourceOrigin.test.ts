import { beforeAll, describe, expect, it } from 'vite-plus/test'
import type { IBlueprint } from '../types'
import fixture from '../../../../tools/oracle/fixtures/blueprint-snap-origin.json'
import { Blueprint } from './Blueprint'
import { Book } from './Book'
import { loadData } from './factorioData'

/*
    An export has to keep the coordinates of a blueprint that uses absolute
    snapping, because the game builds it by them (#693). Measured in
    tools/oracle/probe-blueprint-snap-origin.mjs.
*/

beforeAll(() => {
    const entity = (name: string, half: number): Record<string, unknown> => ({
        type: 'container',
        name,
        flags: ['placeable-neutral', 'player-creation'],
        collision_box: [
            [-half, -half],
            [half, half],
        ],
    })
    loadData(
        JSON.stringify({
            items: {},
            fluids: {},
            signals: {},
            recipes: {},
            entities: { 'wooden-chest': entity('wooden-chest', 0.35) },
            tiles: {},
            inventoryLayout: [],
            utilitySprites: {},
            utilityConstants: {},
            guiStyle: {},
            defines: {},
        })
    )
})

const ABSOLUTE = { 'snap-to-grid': { x: 16, y: 16 }, 'absolute-snapping': true }
const CHESTS = [
    { x: 2.5, y: 2.5 },
    { x: 5.5, y: 2.5 },
]

const data = (snapping: Partial<IBlueprint>, at = CHESTS): Partial<IBlueprint> => ({
    ...snapping,
    entities: at.map((position, i) => ({
        entity_number: i + 1,
        name: 'wooden-chest',
        position: { ...position },
    })),
})

const positions = (bp: IBlueprint): unknown => bp.entities?.map(e => e.position)

describe('the game', () => {
    const at = (mode: string, move: string): string =>
        JSON.stringify(
            fixture.results.find(r => r.mode === mode && r.move === move)?.built.map(b => b.at)
        )

    it('builds a moved blueprint elsewhere only under absolute snapping', () => {
        expect(at('absolute', 'recentred')).not.toBe(at('absolute', 'none'))
        expect(at('relative', 'recentred')).toBe(at('relative', 'none'))
        expect(at('none', 'recentred')).toBe(at('none', 'none'))
    })
})

describe('a blueprint loaded with absolute snapping', () => {
    it.each([
        ['on a positive cell', CHESTS],
        [
            'across the origin',
            [
                { x: -7.5, y: -0.5 },
                { x: 40.5, y: 12.5 },
            ],
        ],
        ['far away', [{ x: 1000.5, y: -2000.5 }]],
    ])('exports the coordinates it came with, %s', (_name, at) => {
        expect(positions(new Blueprint(data(ABSOLUTE, at)).serialize())).toEqual(at)
    })

    it('exports its tiles where they were', () => {
        const tiles = [
            { name: 'concrete', position: { x: 3, y: 4 } },
            { name: 'concrete', position: { x: 8, y: -5 } },
        ]
        for (const entities of [undefined, data(ABSOLUTE).entities]) {
            const bp = new Blueprint({
                ...ABSOLUTE,
                // chosen, so the export does not derive one from the tiles
                icons: [{ index: 1, signal: { name: 'wooden-chest' } }],
                entities,
                tiles: structuredClone(tiles),
            })
            expect(bp.serialize().tiles).toEqual(tiles)
        }
    })

    it('stays put when an edit changes its size', () => {
        const bp = new Blueprint(data(ABSOLUTE))
        const first = bp.entities.get(1)
        if (!first) throw new Error('the blueprint lost its entity')
        bp.createEntity({
            name: 'wooden-chest',
            position: { x: first.position.x + 9, y: first.position.y + 4 },
        })
        expect(positions(bp.serialize())).toEqual([...CHESTS, { x: 11.5, y: 6.5 }])
    })

    it('shows the grid position of the exported coordinates, in any mode', () => {
        const bp = new Blueprint(data(ABSOLUTE))
        expect(bp.getGridPositionDisplay()).toEqual({ x: -2, y: -2 })
        bp.absoluteSnapping = false
        expect(bp.getGridPositionDisplay()).toEqual({ x: -2, y: -2 })
    })

    it('still moves by a typed grid position', () => {
        const bp = new Blueprint(data(ABSOLUTE))
        bp.gridPositionOffset = { x: 3, y: 1 }
        expect(positions(bp.serialize())).toEqual([
            { x: 5.5, y: 3.5 },
            { x: 8.5, y: 3.5 },
        ])
    })
})

it.each([
    ['no snapping', {}],
    ['relative snapping', { 'snap-to-grid': { x: 16, y: 16 } }],
])('a blueprint with %s is still centred', (_name, snapping) => {
    expect(positions(new Blueprint(data(snapping)).serialize())).toEqual([
        { x: -1.5, y: -0.5 },
        { x: 1.5, y: -0.5 },
    ])
})

it('a book page keeps a typed grid position once, however often it is opened', () => {
    const book = new Book({
        item: 'blueprint-book',
        version: 0,
        active_index: 0,
        blueprints: [
            { index: 0, blueprint: data(ABSOLUTE) as IBlueprint },
            { index: 1, blueprint: data({}) as IBlueprint },
        ],
    })
    book.selectBlueprint(0).gridPositionOffset = { x: 3, y: 1 }
    for (let i = 0; i < 3; i++) {
        book.selectBlueprint(1)
        expect(positions(book.selectBlueprint(0).serialize())).toEqual([
            { x: 5.5, y: 3.5 },
            { x: 8.5, y: 3.5 },
        ])
    }
})

it('a book page keeps its place after a spell in relative snapping', () => {
    const book = new Book({
        item: 'blueprint-book',
        version: 0,
        active_index: 0,
        blueprints: [
            { index: 0, blueprint: data(ABSOLUTE) as IBlueprint },
            { index: 1, blueprint: data({}) as IBlueprint },
        ],
    })
    const page = book.selectBlueprint(0)
    page.gridPositionOffset = { x: 3, y: 1 }
    page.absoluteSnapping = false
    book.selectBlueprint(1)

    const reopened = book.selectBlueprint(0)
    expect(reopened.getGridPositionDisplay()).toEqual({ x: -5, y: -3 })
    reopened.absoluteSnapping = true
    expect(positions(reopened.serialize())).toEqual([
        { x: 5.5, y: 3.5 },
        { x: 8.5, y: 3.5 },
    ])
})
