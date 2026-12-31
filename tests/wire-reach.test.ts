import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import fixture from '../tools/oracle/fixtures/wire-reach.json'
import { Blueprint } from '../packages/editor/src/core/Blueprint'
import { loadData } from '../packages/editor/src/core/factorioData'
import { WireConnections } from '../packages/editor/src/core/WireConnections'

// The game's own answers come from tools/oracle/probe-wire-reach.mjs, which
// explains `rows`.
beforeAll(() => loadData(readFileSync('packages/exporter/data/output/data.json', 'utf8')))

type End = (typeof fixture.pairs)[number]['a']
const title = ({ name, quality, direction }: End): string => `${quality} ${name} ${direction}`

describe('maxWireDistance', () => {
    it.each(Object.entries(fixture.reach))('%s at each quality', (name, reach) => {
        const bp = new Blueprint()
        const found = Object.keys(reach).map((quality, i) => {
            const entity = bp.createEntity({ name, quality, position: { x: 5 * i + 1, y: 1 } })
            return [quality, entity.maxWireDistance]
        })
        expect(Object.fromEntries(found)).toEqual(reach)
    })
})

describe('reaches', () => {
    it.each(fixture.pairs.map(pair => [title(pair.a), title(pair.b), pair] as const))(
        '%s to %s',
        (_a, _b, { a, b, offset, rows }) => {
            const bp = new Blueprint()
            const [first, second] = [a, b].map(({ name, quality, direction }, i) =>
                bp.createEntity({ name, quality, direction, position: { x: 50 * i, y: 0 } })
            )
            const zero = { x: 0, y: 0 }
            const mine = rows.map((row, dy) =>
                row
                    .split('')
                    .map((game, dx) => {
                        if (game === '.') return game
                        const at = { x: offset[0] + dx, y: offset[1] + dy }
                        const there = WireConnections.reaches(first, second, zero, at)
                        const back = WireConnections.reaches(second, first, at, zero)
                        expect(back).toBe(there)
                        return there ? '1' : '0'
                    })
                    .join('')
            )
            expect(mine).toEqual(rows)
        }
    )
})
