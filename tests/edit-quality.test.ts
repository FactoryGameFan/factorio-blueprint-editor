import { beforeAll, describe, expect, it } from 'vite-plus/test'
import * as fs from 'fs'
import * as path from 'path'
import { Blueprint } from '../packages/editor/src/core/Blueprint'
import {
    getAndClearLoadWarnings,
    getBlueprintOrBookFromSource,
} from '../packages/editor/src/core/bpString'
import type { Entity } from '../packages/editor/src/core/Entity'
import { loadData } from '../packages/editor/src/core/factorioData'
import { encodeBlueprint, packVersion } from './helpers/encode-blueprint'

/*
    Setting a quality, below any dialog (#503): the entity's own, its recipe's, a
    module's and a filter's. What a paste or an import should give is the game's
    own answer, read from the fixture.
*/
type Filter = {
    index: number
    name: string
    quality: string
    comparator: string
    count?: number
}
const read = (file: string): string => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')
const fixture = JSON.parse(read('tools/oracle/fixtures/filter-quality.json')) as {
    paste: { target: string; quality: string; filters: Filter[] }[]
    chests: {
        source: string
        empty: boolean
        target: string
        bar?: number
        filters: Filter[] | 'none'
    }[]
    imports: { shape: string; fields: string; entity: Record<string, unknown>; code: number }[]
}

beforeAll(() => loadData(read('packages/exporter/data/output/data.json')))

const MACHINE = 'assembling-machine-3'
const SPEED = 'speed-module-3'

function build(...entities: Record<string, unknown>[]): { bp: Blueprint; entities: Entity[] } {
    const bp = new Blueprint({
        entities: entities.map((e, i) => ({
            entity_number: i + 1,
            position: { x: i * 10 + 0.5, y: 0.5 },
            ...e,
        })),
    } as ConstructorParameters<typeof Blueprint>[0])
    return { bp, entities: [...bp.entities.values()] }
}

/** The entity as the exported string would hold it, so an undefined key is no key. */
const exported = (entity: Entity): Record<string, any> =>
    JSON.parse(JSON.stringify(entity.rawEntity))

/** Runs one edit and checks that a single undo puts everything back. */
function oneUndoStep(bp: Blueprint, entity: Entity, edit: () => void): void {
    const before = exported(entity)
    const revision = bp.history.revision
    edit()
    const after = exported(entity)
    expect(bp.history.revision).toBe(revision + 1)
    bp.history.undo()
    expect(exported(entity)).toEqual(before)
    bp.history.redo()
    expect(exported(entity)).toEqual(after)
}

describe("an entity's own quality", () => {
    it('is written, and left out for normal', () => {
        const { bp, entities } = build({ name: MACHINE })
        const [entity] = entities
        let events = 0
        entity.on('quality', () => events++)

        oneUndoStep(bp, entity, () => (entity.quality = 'rare'))
        expect(exported(entity).quality).toBe('rare')
        expect(events).toBe(3)

        oneUndoStep(bp, entity, () => (entity.quality = 'normal'))
        expect(exported(entity)).not.toHaveProperty('quality')
    })

    it('adds no undo step when nothing changes', () => {
        const { bp, entities } = build({ name: MACHINE })
        entities[0].quality = 'normal'
        entities[0].quality = undefined
        expect(bp.history.revision).toBe(0)
    })
})

describe("a recipe's quality", () => {
    const RARE_GEARS = { name: MACHINE, recipe: 'iron-gear-wheel', recipe_quality: 'rare' }

    it('is set together with the recipe', () => {
        const { bp, entities } = build({ name: MACHINE })
        const [entity] = entities
        const seen: unknown[] = []
        entity.on('recipe', () => seen.push([entity.recipe, entity.recipeQuality]))

        oneUndoStep(bp, entity, () => entity.setRecipe('iron-gear-wheel', 'epic'))
        expect(exported(entity)).toMatchObject({
            recipe: 'iron-gear-wheel',
            recipe_quality: 'epic',
        })
        // Whoever redraws on the last event sees both.
        expect(seen.at(-1)).toEqual(['iron-gear-wheel', 'epic'])
    })

    it('changes on its own', () => {
        const { bp, entities } = build(RARE_GEARS)
        oneUndoStep(bp, entities[0], () => entities[0].setRecipe('iron-gear-wheel', 'legendary'))
        expect(entities[0].recipeQuality).toBe('legendary')
    })

    it('does not pass to a different recipe, and goes with a cleared one', () => {
        for (const recipe of ['copper-cable', undefined]) {
            const { bp, entities } = build(RARE_GEARS)
            oneUndoStep(bp, entities[0], () => (entities[0].recipe = recipe))
            expect(exported(entities[0])).not.toHaveProperty('recipe_quality')
        }
    })

    it('stays when the same recipe is picked again', () => {
        const { bp, entities } = build(RARE_GEARS)
        entities[0].recipe = 'iron-gear-wheel'
        expect(entities[0].recipeQuality).toBe('rare')
        expect(bp.history.revision).toBe(0)
    })
})

describe("a module's quality", () => {
    const items = [
        {
            id: { name: SPEED, quality: 'legendary' },
            items: { in_inventory: [0, 1].map(stack => ({ inventory: 4, stack })) },
        },
    ]

    it('is set for one slot, and leaves the others alone', () => {
        const { bp, entities } = build({ name: MACHINE, items })
        const [entity] = entities
        oneUndoStep(bp, entity, () => entity.setModule(1, SPEED, 'rare'))
        expect(entity.modules).toEqual([SPEED, SPEED, undefined, undefined])
        expect(entity.moduleQualities).toEqual(['legendary', 'rare', undefined, undefined])
    })

    it('is left out for normal, and goes with a cleared slot', () => {
        const { entities } = build({ name: MACHINE, items })
        entities[0].setModule(0, SPEED, 'normal')
        entities[0].setModule(1, undefined, 'rare')
        expect(exported(entities[0]).items).toEqual([
            { id: { name: SPEED }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } },
        ])
    })
})

describe("a filter's quality and comparator go together", () => {
    const HELD = { index: 1, name: 'iron-plate', quality: 'rare', comparator: '≥' }
    const holders: Record<string, [Record<string, unknown>, (e: Record<string, any>) => any]> = {
        inserter: [{ name: 'fast-inserter', filters: [HELD] }, e => e.filters[0]],
        splitter: [
            { name: 'splitter', filter: { name: 'iron-plate', quality: 'rare', comparator: '≥' } },
            e => e.filter,
        ],
        requester: [
            {
                name: 'requester-chest',
                request_filters: { sections: [{ index: 1, filters: [{ ...HELD, count: 5 }] }] },
            },
            e => e.request_filters.sections[0].filters[0],
        ],
    }

    for (const [label, [raw, filterOf]] of Object.entries(holders)) {
        it(`${label}: a lone quality on a new item gets =`, () => {
            const { entities } = build(raw)
            entities[0].filters = [{ index: 1, name: 'coal', quality: 'epic' }]
            expect(filterOf(exported(entities[0]))).toMatchObject({
                name: 'coal',
                quality: 'epic',
                comparator: '=',
            })
        })

        it(`${label}: clearing the quality clears the comparator`, () => {
            const { entities } = build(raw)
            entities[0].filters = [{ index: 1, name: 'iron-plate', quality: undefined }]
            const filter = filterOf(exported(entities[0]))
            expect(filter.name).toBe('iron-plate')
            expect(filter).not.toHaveProperty('quality')
            expect(filter).not.toHaveProperty('comparator')
        })
    }
})

describe("a pasted machine writes its recipe's quality, as the game does", () => {
    for (const { target, quality, filters } of fixture.paste) {
        // Refused, so there is no undo step. Covered with the other chests below.
        if (target === 'storage-chest') continue

        it(`${quality} onto ${target}`, () => {
            const { bp, entities } = build(
                { name: MACHINE, recipe: 'electronic-circuit', recipe_quality: quality },
                { name: target }
            )
            const [source, chest] = entities
            oneUndoStep(bp, chest, () => chest.pasteSettings(source))
            const raw = exported(chest)
            expect(raw.filters ?? raw.request_filters.sections[0].filters).toEqual(filters)
        })
    }

    it('writes normal for a recipe that names no quality', () => {
        const { entities } = build(
            { name: MACHINE, recipe: 'iron-gear-wheel' },
            { name: 'fast-inserter' }
        )
        entities[1].pasteSettings(entities[0])
        expect(exported(entities[1]).filters).toEqual([
            { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
        ])
    })
})

/*
    All logistic chests share a type, but filters only pass between two storage
    chests, or between two that request. The inventory limit always does (#707).
*/
describe('pasting onto a chest gives the filters the game gives', () => {
    const held = (chest: string, name: string): Record<string, unknown> => {
        if (chest === MACHINE) return { recipe: 'electronic-circuit', recipe_quality: 'rare' }
        if (chest === 'passive-provider-chest') return {}
        const count = chest === 'storage-chest' ? 0 : 7
        const filters = [{ index: 1, name, quality: 'epic', comparator: '=', count }]
        return { request_filters: { sections: [{ index: 1, filters }] } }
    }

    for (const { source, empty, target, bar, filters } of fixture.chests) {
        it(`${empty ? 'an empty ' : ''}${source} onto ${target}`, () => {
            const { entities } = build(
                {
                    name: source,
                    ...(bar === undefined ? {} : { bar }),
                    ...(empty ? {} : held(source, 'stone')),
                },
                { name: target, ...held(target, 'coal') }
            )
            const [from, to] = entities
            to.pasteSettings(from)
            const raw = exported(to)
            const got = raw.request_filters?.sections?.[0]?.filters ?? []
            expect(got).toEqual(filters === 'none' ? [] : filters)
            expect(raw.bar).toBe(bar)
        })
    }

    it('a machine is refused by a storage chest, so no paste is offered', () => {
        const { bp, entities } = build(
            { name: MACHINE, recipe: 'electronic-circuit' },
            { name: 'storage-chest', ...held('storage-chest', 'coal') },
            { name: 'requester-chest' }
        )
        const [machine, storage, requester] = entities
        expect(storage.canPasteSettings(machine)).toBe(false)
        expect(requester.canPasteSettings(machine)).toBe(true)
        const revision = bp.history.revision
        storage.pasteSettings(machine)
        expect(bp.history.revision).toBe(revision)
    })
})

describe('the schema warns about the filters the game refuses', () => {
    for (const { shape, fields, entity, code } of fixture.imports) {
        it(`${shape}, ${fields}`, async () => {
            getAndClearLoadWarnings()
            await getBlueprintOrBookFromSource(
                encodeBlueprint({
                    item: 'blueprint',
                    version: packVersion(2, 0, 77),
                    icons: [{ index: 1, signal: { name: 'iron-plate' } }],
                    entities: [entity],
                })
            )
            expect(getAndClearLoadWarnings().length > 0).toBe(code === -1)
        })
    }
})
