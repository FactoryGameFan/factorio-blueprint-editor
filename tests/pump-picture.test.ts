import { readFileSync } from 'node:fs'
import { beforeAll, expect, it } from 'vite-plus/test'
import { loadData } from '../packages/editor/src/core/factorioData'
import { getSpriteData } from '../packages/editor/src/core/spriteDataBuilder'

beforeAll(() => {
    loadData(readFileSync('packages/exporter/data/output/data.json', 'utf8'))
})

// data.json holds each direction as a body and a shadow, together under `layers`.
it.each([
    [0, 'north'],
    [4, 'east'],
    [8, 'south'],
    [12, 'west'],
])('direction %i draws the body and the shadow of the %s picture', (dir, name) => {
    const files = getSpriteData({
        name: 'pump',
        dir,
        position: { x: 0, y: 0 },
    } as Parameters<typeof getSpriteData>[0]).map(s => s.filename)
    expect(files).toContain(`__base__/graphics/entity/pump/pump-${name}.png`)
    expect(files).toContain(`__base__/graphics/entity/pump/pump-${name}-shadow.png`)
})
