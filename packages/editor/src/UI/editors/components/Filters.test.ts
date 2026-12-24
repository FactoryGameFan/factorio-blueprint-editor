import { beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { Container, Text, Texture } from 'pixi.js'
import G from '../../../common/globals'
import { Blueprint } from '../../../core/Blueprint'
import { Entity, IFilter } from '../../../core/Entity'
import { loadData } from '../../../core/factorioData'
import { Filters } from './Filters'

vi.mock('../../../common/globals', () => ({
    default: {
        getTexture: vi.fn(() => Texture.EMPTY),
        logger: vi.fn(),
        app: { renderer: { render: vi.fn() } },
        UI: { createInventory: vi.fn() },
    },
}))

const icon = (name: string) => ({ name, icon: `${name}.png` })

beforeAll(() => {
    loadData(
        JSON.stringify({
            items: { 'iron-plate': icon('iron-plate'), 'copper-plate': icon('copper-plate') },
            fluids: {},
            signals: {},
            recipes: {},
            tiles: {},
            spaceLocations: {},
            qualities: { normal: icon('normal'), rare: icon('rare') },
            inventoryLayout: [],
            entities: {
                'bulk-inserter': {
                    type: 'inserter',
                    name: 'bulk-inserter',
                    size: { width: 1, height: 1 },
                    collision_box: [
                        [-0.15, -0.15],
                        [0.15, 0.15],
                    ],
                    filter_count: 5,
                },
            },
        })
    )
})

function open(filters: IFilter[]): { entity: Entity; dialog: Filters } {
    const bp = new Blueprint({
        entities: [
            { entity_number: 1, name: 'bulk-inserter', position: { x: 0.5, y: 0.5 }, filters },
        ],
    } as ConstructorParameters<typeof Blueprint>[0])
    const entity = bp.entities.get(1)
    if (entity === undefined) throw new Error('no inserter')
    return { entity, dialog: new Filters(entity) }
}

/** What a slot draws: its quality icon's label and its text. */
function drawn(dialog: Filters, slot: number): { quality?: string; text?: string } | undefined {
    const content = dialog.children[slot].content
    if (content === undefined) return undefined
    const parts: Container[] = content.children
    return {
        quality: parts.find(c => c.label?.startsWith('quality:'))?.label,
        text: parts.find(c => c instanceof Text)?.text,
    }
}

const click = (dialog: Filters, slot: number, button: number): void => {
    const target = dialog.children[slot]
    target.emit('pointerdown', { button, target, stopPropagation: () => undefined } as never)
}

describe('an inserter filter slot (#555)', () => {
    beforeEach(() => vi.clearAllMocks())

    it('draws a quality-only filter, and tells its comparators apart', () => {
        const { dialog } = open([
            { index: 1, quality: 'normal', comparator: '=' },
            { index: 2, quality: 'normal', comparator: '≠' },
        ])
        expect(drawn(dialog, 0)).toEqual({ quality: 'quality:normal', text: '=' })
        expect(drawn(dialog, 1)).toEqual({ quality: 'quality:normal', text: '≠' })
        expect(drawn(dialog, 2)).toBeUndefined()
    })

    it('redraws when only the comparator changes', () => {
        const { entity, dialog } = open([{ index: 1, quality: 'normal', comparator: '=' }])
        entity.filters = [{ index: 1, quality: 'normal', comparator: '≠' }]
        expect(drawn(dialog, 0)?.text).toBe('≠')
    })

    it('shows the quality beside an item, except for a plain normal', () => {
        const { dialog } = open([
            { index: 1, name: 'iron-plate', quality: 'normal', comparator: '=' },
            { index: 2, name: 'iron-plate', quality: 'normal', comparator: '≠' },
            { index: 3, name: 'iron-plate', quality: 'rare', comparator: '=' },
            { index: 4, name: 'iron-plate' },
        ])
        const plain = { quality: undefined, text: undefined }
        expect(drawn(dialog, 0)).toEqual(plain)
        expect(drawn(dialog, 1)).toEqual({ quality: 'quality:normal', text: '≠' })
        expect(drawn(dialog, 2)).toEqual({ quality: 'quality:rare', text: '=' })
        expect(drawn(dialog, 3)).toEqual(plain)
    })

    it('still draws the comparator for a quality it has no icon for', () => {
        const { dialog } = open([{ index: 1, quality: 'modded', comparator: '≥' }])
        expect(drawn(dialog, 0)?.text).toBe('≥')
    })

    it('clears a quality-only filter on a right click', () => {
        const { entity, dialog } = open([{ index: 1, quality: 'normal', comparator: '≠' }])
        click(dialog, 0, 2)
        expect(entity.filters).toEqual([])
        expect(drawn(dialog, 0)).toBeUndefined()
    })

    it('picking an item writes what it wrote before, and now shows what it keeps', () => {
        const { entity, dialog } = open([
            { index: 1, quality: 'normal', comparator: '≠' },
            { index: 2, name: 'iron-plate', quality: 'rare', comparator: '=' },
        ])
        vi.spyOn(G.UI, 'createInventory').mockImplementation((_title, _items, cb) => {
            cb?.('copper-plate')
            return new Container() as never
        })
        click(dialog, 0, 0)
        click(dialog, 1, 0)

        // The quality-only slot keeps its condition; a named one drops it with its item.
        expect(entity.filters).toEqual([
            { index: 1, name: 'copper-plate', quality: 'normal', comparator: '≠' },
            { index: 2, name: 'copper-plate' },
        ])
        expect(drawn(dialog, 0)?.text).toBe('≠')
        expect(drawn(dialog, 1)).toEqual({ quality: undefined, text: undefined })
    })
})
