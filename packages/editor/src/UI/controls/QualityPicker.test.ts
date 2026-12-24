import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { Texture } from 'pixi.js'
import { loadData } from '../../core/factorioData'
import { Button } from './Button'
import { QualityPicker, QualityPickerOptions } from './QualityPicker'

vi.mock('../../common/globals', () => ({
    default: {
        getTexture: vi.fn(() => Texture.EMPTY),
        logger: vi.fn(),
        app: { renderer: { render: vi.fn() } },
    },
}))

// Out of order on purpose: the row follows the game's `order`.
beforeAll(() => {
    const quality = (name: string, order: string) => ({ name, order, icon: `${name}.png` })
    loadData(
        JSON.stringify({
            items: {},
            fluids: {},
            signals: {},
            recipes: {},
            tiles: {},
            entities: {},
            spaceLocations: {},
            inventoryLayout: [],
            qualities: {
                rare: quality('rare', 'c'),
                normal: quality('normal', 'a'),
                uncommon: quality('uncommon', 'b'),
            },
        })
    )
})

const buttons = (picker: QualityPicker): Button<unknown>[] =>
    picker.children.filter(child => child instanceof Button)
const shown = (picker: QualityPicker): string[] =>
    buttons(picker)
        .filter(b => b.visible)
        .map(b => b.label.replace('quality-picker:', '') + (b.active ? '*' : ''))
const press = (picker: QualityPicker, label: string, button = 0): void => {
    const target = buttons(picker).find(b => b.label === `quality-picker:${label}`)
    if (target === undefined) throw new Error(`no ${label} button`)
    target.emit('pointerdown', { button, stopPropagation: () => undefined } as never)
}
const open = (options: QualityPickerOptions): QualityPicker => new QualityPicker(options)

describe('the quality picker', () => {
    it('offers the qualities in order, and nothing else, without a comparator', () => {
        const picker = open({ initial: {} })
        expect(shown(picker)).toEqual(['normal*', 'uncommon', 'rare'])
        press(picker, 'rare')
        expect(shown(picker)).toEqual(['normal', 'uncommon', 'rare*'])
        expect(picker.choice).toEqual({ quality: 'rare', comparator: '=' })
    })

    it('ignores a held comparator where none can be chosen', () => {
        const picker = open({ initial: { quality: 'rare', comparator: '≥' } })
        expect(picker.choice).toEqual({ quality: 'rare', comparator: '=' })
    })

    it('hides the comparator for "any", and brings it back', () => {
        const picker = open({ initial: { quality: 'rare', comparator: '≥' }, comparator: true })
        expect(shown(picker)).toEqual(['any', 'normal', 'uncommon', 'rare*', 'comparator'])
        press(picker, 'any')
        expect(shown(picker)).toEqual(['any*', 'normal', 'uncommon', 'rare'])
        expect(picker.choice).toEqual({ quality: undefined, comparator: undefined })
        press(picker, 'normal')
        expect(picker.choice).toEqual({ quality: 'normal', comparator: '≥' })
    })

    it('steps through every comparator, both ways', () => {
        const picker = open({ initial: { quality: 'normal' }, comparator: true })
        const seen = Array.from({ length: 6 }, () => {
            press(picker, 'comparator')
            return picker.choice.comparator
        })
        expect(new Set(seen).size).toBe(6)
        expect(seen.at(-1)).toBe('=')
        press(picker, 'comparator', 2)
        expect(picker.choice.comparator).toBe(seen.at(-2))
    })

    it('keeps a quality it does not know', () => {
        const picker = open({ initial: { quality: 'mythic' } })
        expect(shown(picker)).toEqual(['normal', 'uncommon', 'rare', 'mythic*'])
        expect(picker.choice.quality).toBe('mythic')
    })
})
