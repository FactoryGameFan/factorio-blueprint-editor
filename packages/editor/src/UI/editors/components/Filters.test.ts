import { beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { Container, Text, Texture } from 'pixi.js'
import G from '../../../common/globals'
import { Blueprint } from '../../../core/Blueprint'
import { Entity, IFilter } from '../../../core/Entity'
import { loadData } from '../../../core/factorioData'
import { QualityChoice, QualityPicker, QualityPickerOptions } from '../../controls/QualityPicker'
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
            utilityConstants: { max_logistic_filter_count: 1000, logistic_slots_per_row: 10 },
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
                'requester-chest': {
                    type: 'logistic-container',
                    logistic_mode: 'requester',
                    name: 'requester-chest',
                    size: { width: 1, height: 1 },
                    collision_box: [
                        [-0.35, -0.35],
                        [0.35, 0.35],
                    ],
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
        // No quality is any quality, which is not what normal means.
        expect(drawn(dialog, 3)).toEqual({ quality: undefined, text: 'Any' })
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

    /** Clicks a slot and picks copper, at `choice` or at what the picker opened with. */
    function pick(dialog: Filters, slot: number, choice?: QualityChoice): QualityPickerOptions {
        let options: QualityPickerOptions | undefined
        vi.spyOn(G.UI, 'createInventory').mockImplementation((_title, _items, cb, _panel, o) => {
            if (o === undefined) throw new Error('no quality row')
            options = o
            cb('copper-plate', choice ?? new QualityPicker(o).choice)
            return new Container() as never
        })
        click(dialog, slot, 0)
        if (options === undefined) throw new Error('no window opened')
        return options
    }

    it('a new filter starts at = normal, and a set one at what it holds (#503)', () => {
        const { entity, dialog } = open([
            { index: 1, quality: 'normal', comparator: '≠' },
            { index: 2, name: 'iron-plate', quality: 'rare', comparator: '≥' },
            { index: 3, name: 'iron-plate' },
        ])
        for (const slot of [0, 1, 2, 3]) expect(pick(dialog, slot).comparator).toBe(true)

        expect(entity.filters).toEqual([
            { index: 1, name: 'copper-plate', quality: 'normal', comparator: '≠' },
            { index: 2, name: 'copper-plate', quality: 'rare', comparator: '≥' },
            { index: 3, name: 'copper-plate' },
            { index: 4, name: 'copper-plate', quality: 'normal', comparator: '=' },
        ])
    })

    it('a chest takes an item once for each quality, and an inserter any number of times (#710)', () => {
        const bp = new Blueprint({
            entities: [
                {
                    entity_number: 1,
                    name: 'requester-chest',
                    position: { x: 0.5, y: 0.5 },
                    request_filters: {
                        sections: [
                            {
                                index: 1,
                                filters: [
                                    {
                                        index: 1,
                                        name: 'iron-plate',
                                        quality: 'rare',
                                        comparator: '=',
                                        count: 5,
                                    },
                                    { index: 2, name: 'copper-plate', count: 5 },
                                ],
                            },
                        ],
                    },
                },
            ],
        } as ConstructorParameters<typeof Blueprint>[0])
        const chest = bp.entities.get(1)
        if (chest === undefined) throw new Error('no chest')
        const taken = pick(new Filters(chest), 2, { quality: 'rare', comparator: '=' }).isTaken
        expect(taken?.('iron-plate', { quality: 'rare' })).toBe(true)
        expect(taken?.('iron-plate', { quality: 'normal' })).toBe(false)
        // An old request with no quality counts as normal.
        expect(taken?.('copper-plate', { quality: 'normal' })).toBe(true)
        expect(taken?.('copper-plate', { quality: 'rare' })).toBe(false)
        // The window stays open over an undo, which can bring a request back.
        chest.filters = [{ index: 1, name: 'copper-plate', quality: 'rare', comparator: '=' }]
        expect(taken?.('copper-plate', { quality: 'rare' })).toBe(true)

        const { dialog } = open([{ index: 1, name: 'iron-plate' }])
        expect(pick(dialog, 1).isTaken).toBeUndefined()
    })

    it('picking "any" clears a held quality', () => {
        const { entity, dialog } = open([
            { index: 1, name: 'copper-plate', quality: 'rare', comparator: '≥' },
        ])
        pick(dialog, 0, { quality: undefined, comparator: undefined })
        expect(entity.filters).toEqual([{ index: 1, name: 'copper-plate' }])
        expect(drawn(dialog, 0)?.text).toBe('Any')
    })
})
