import { beforeAll, describe, expect, it } from 'vite-plus/test'
import * as fs from 'fs'
import * as path from 'path'
import { Blueprint } from '../packages/editor/src/core/Blueprint'
import type { Entity } from '../packages/editor/src/core/Entity'
import { loadData } from '../packages/editor/src/core/factorioData'

/*
    The game's own answers, from LuaEntity.copy_settings: a settings paste takes
    the recipe's quality with the recipe (#503). A blueprint leaves the quality
    out for a machine with no recipe, which the probe reads back as "none".
*/
type Recipe = { recipe: string; quality: string }
type Case = { label: string; from?: Recipe; before?: Recipe; after: Recipe }

const read = (file: string): string => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8')
const fixture = JSON.parse(read('tools/oracle/fixtures/copy-recipe-quality.json')) as {
    cases: Case[]
}

beforeAll(() => loadData(read('packages/exporter/data/output/data.json')))

const fields = ({ recipe, quality }: Recipe): object =>
    recipe === 'none' ? {} : { recipe, recipe_quality: quality }

function pair(
    from: Recipe,
    before: Recipe,
    targetName: string
): { bp: Blueprint; source: Entity; target: Entity } {
    const bp = new Blueprint({
        entities: [from, before].map((recipe, i) => ({
            entity_number: i + 1,
            name: i === 0 ? 'assembling-machine-3' : targetName,
            position: { x: i * 10 + 0.5, y: 0.5 },
            ...fields(recipe),
        })),
    } as ConstructorParameters<typeof Blueprint>[0])
    const [source, target] = [bp.entities.get(1), bp.entities.get(2)]
    if (source === undefined || target === undefined) throw new Error('no pair')
    return { bp, source, target }
}

const exported = (bp: Blueprint): object => {
    const { recipe, recipe_quality } = bp.serialize().entities?.[1] ?? {}
    return { recipe, recipe_quality }
}

describe('pasting settings carries the recipe quality', () => {
    for (const { label, from, before, after } of fixture.cases) {
        if (from === undefined || before === undefined) continue

        it(label, () => {
            const onto = label.endsWith('machine-1')
                ? 'assembling-machine-1'
                : 'assembling-machine-3'
            const { bp, source, target } = pair(from, before, onto)
            let redraws = 0
            target.on('recipe', () => redraws++)

            target.pasteSettings(source)
            expect(exported(bp)).toEqual(fields(after))
            expect(redraws).toBeGreaterThan(0)

            bp.history.undo()
            expect(exported(bp)).toEqual(fields(before))
        })
    }
})
