import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import fixture from '../tools/oracle/fixtures/turn-blueprint.json'
import { IBlueprint, IEntity, IPoint } from '../packages/editor/src/types'
import { Blueprint } from '../packages/editor/src/core/Blueprint'
import FD, { loadData } from '../packages/editor/src/core/factorioData'

/** The installed game's own answers, from tools/oracle/probe-turn-blueprint.mjs. */
type Got = { name: string; direction: number; x: number; y: number }
type Case = {
    label: string
    name: string
    ref: string
    ops: Record<string, { got: Got[] | object }>
}
const cases = fixture.cases as unknown as Case[]
const protos = fixture.protos as Record<string, { type: string; supports: boolean }>

beforeAll(() => loadData(readFileSync('packages/exporter/data/output/data.json', 'utf8')))

/** A rail needs its own place on the rail grid, so the measured cases cover rails. */
const known = (supports: boolean): string[] =>
    Object.keys(protos).filter(
        name =>
            protos[name].supports === supports &&
            FD.entities[name] &&
            !/rail(-|$)/.test(protos[name].type)
    )
/** A case that the game built whole holds its part and one reference part. */
const isPair = (got: Got[] | object): got is Got[] => Array.isArray(got) && got.length === 2
const isTrain = (name: string): boolean => /wagon|locomotive/.test(protos[name].type)

/** The first entity's direction after each quarter turn. */
const directions = (raw: Partial<IEntity>, turns: number, beside: Partial<IEntity>[] = []) => {
    const bp = new Blueprint({
        version: 562954248388608,
        entities: [{ position: { x: 0, y: 0 }, ...raw }, ...beside].map(
            (e, i) => ({ ...e, entity_number: i + 1 }) as IEntity
        ),
    })
    return Array.from({ length: turns }, () => {
        bp.turn('rotate-clockwise')
        const [entity] = bp.serialize().entities ?? []
        if (entity.direction === 0) throw new Error('a direction of 0 has to be left out')
        return entity.direction ?? 0
    })
}

describe('the direction of a part after a quarter turn', () => {
    it('is gone where the game keeps none', () => {
        const names = known(false)
        for (const name of ['laser-turret', 'gun-turret', 'beacon', 'roboport', 'rocket-silo'])
            expect(names).toContain(name)
        const kept = names.filter(name =>
            [0, 12].some(direction => {
                const heading = isTrain(name) && { orientation: direction / 16 }
                return directions({ name, direction, ...heading }, 4).some(d => d !== 0)
            })
        )
        expect(kept).toEqual([])
    })

    it('changes where the game keeps one', () => {
        const names = known(true)
        for (const name of [
            'artillery-turret',
            'railgun-turret',
            'flamethrower-turret',
            'inserter',
        ])
            expect(names).toContain(name)
        const wrong = names.filter(name => directions({ name }, 1)[0] !== 4)
        expect(wrong).toEqual([])
    })

    it('comes back after four turns', () => {
        for (const name of known(true)) {
            for (const start of [0, 4]) {
                expect(directions({ name, direction: start }, 4)[3], `${name} ${start}`).toBe(start)
            }
        }
    })

    it('is the one that the game builds', () => {
        const wrong: string[] = []
        let checked = 0
        for (const { label, name, ref, ops } of cases) {
            const plain = ops.plain.got
            const turned = ops.cw.got
            if (!isPair(plain) || !isPair(turned) || !FD.entities[name]) continue
            checked += 1
            // A part of the same kind as its reference sits south east of it.
            const last = (got: Got[]): Got =>
                got.filter(e => e.name === name).reduce((a, b) => (b.y > a.y ? b : a))
            const part = last(plain)
            const raw = (e: Got): Partial<IEntity> => ({
                name: e.name,
                direction: e.direction,
                position: { x: e.x, y: e.y },
            })
            const beside = plain.filter(e => e !== part).map(raw)
            const [mine] = directions(raw(part), 1, beside)
            const game = last(turned).direction
            if (mine !== game) wrong.push(`${label} beside ${ref}: ${mine}, game ${game}`)
        }
        expect(checked).toBeGreaterThan(100)
        expect(wrong).toEqual([])
    })
})

type Part = [name: string, x: number, y: number, direction?: number]
const layout = (parts: Part[], tiles: [x: number, y: number][] = []): IBlueprint =>
    ({
        item: 'blueprint',
        version: 562954248388608,
        entities: parts.map(([name, x, y, direction], i) => ({
            entity_number: i + 1,
            name,
            position: { x, y },
            direction,
        })),
        tiles: tiles.map(([x, y]) => ({ name: 'concrete', position: { x, y } })),
    }) as unknown as IBlueprint

/** Every place counted from the first. A file names the north west corner of a tile. */
const spots = (bp: Blueprint): IPoint[] => {
    const { entities = [], tiles = [] } = bp.serialize()
    const all = [
        ...entities.map(e => e.position),
        ...tiles.map(t => ({ x: t.position.x + 0.5, y: t.position.y + 0.5 })),
    ]
    return all.map(p => ({ x: p.x - all[0].x + 0, y: p.y - all[0].y + 0 }))
}

describe('the places of a turned layout', () => {
    it.each([
        [
            'a rail support with tiles',
            layout(
                [
                    ['rail-support', 190, 69, 4],
                    ['iron-chest', 195.5, 72.5],
                ],
                [
                    [188, 66],
                    [190, 70],
                ]
            ),
        ],
        [
            'an elevated rail',
            layout([
                ['rail-support', 190, 69, 4],
                ['elevated-straight-rail', 191, 69, 4],
                ['iron-chest', 195.5, 72.5],
            ]),
        ],
    ])('stay together: %s', (_, source) => {
        const bp = new Blueprint(source, true)
        const before = spots(bp)
        bp.turn('rotate-clockwise')
        expect(spots(bp)).toEqual(before.map(p => ({ x: -p.y + 0, y: p.x })))
    })

    // The game moves a pad or bay on odd coordinates by a tile.
    it('keep a landing pad and its bays on even coordinates', () => {
        const source = layout([
            ['cargo-landing-pad', 718, -300],
            ['cargo-bay', 712, -296],
            ['heat-pipe', 599.5, -290.5],
        ])
        const bp = new Blueprint(source, true)
        bp.turn('rotate-clockwise')
        const { entities = [] } = bp.serialize()
        for (const { position } of entities.slice(0, 2))
            expect([Math.abs(position.x % 2), Math.abs(position.y % 2)]).toEqual([0, 0])
    })
})
