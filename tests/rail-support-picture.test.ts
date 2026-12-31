import { readFileSync } from 'node:fs'
import { beforeAll, expect, it } from 'vite-plus/test'
import { loadData } from '../packages/editor/src/core/factorioData'
import { getSpriteData } from '../packages/editor/src/core/spriteDataBuilder'

const WIDTH = 280
const HEIGHT = 430

beforeAll(() => {
    loadData(readFileSync('packages/exporter/data/output/data.json', 'utf8'))
})

const cell = (dir: number) => {
    const [{ x = 0, y = 0 }] = getSpriteData({
        name: 'rail-support',
        dir,
        position: { x: 0, y: 0 },
    } as Parameters<typeof getSpriteData>[0])
    return [x / WIDTH, y / HEIGHT]
}

// The sheet has four frames in each of two rows, clockwise from north.
it.each(Array.from({ length: 16 }, (_, dir) => dir))('direction %i draws one whole frame', dir => {
    const frame = dir % 8
    expect(cell(dir)).toEqual([frame % 4, Math.floor(frame / 4)])
})
