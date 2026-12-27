import { Container, Text } from 'pixi.js'
import FD, { localisedName } from '../../core/factorioData'
import { ComparatorString } from '../../types'
import { styles } from '../style'
import { Button } from './Button'
import F from './functions'

/** What the picker holds. No quality is "any", which only a filter can ask for. */
export interface QualityChoice {
    quality?: string
    comparator?: ComparatorString
}

export interface QualityPickerOptions {
    /** Selected when the picker opens. */
    initial: QualityChoice
    /** Offer "any" and a comparator, which inserter and splitter filters take. */
    comparator?: boolean
    /**
     * Whether an item cannot be picked at the selected quality. The window dims
     * it, and asks again whenever the quality changes.
     */
    isTaken?: (item: string, choice: QualityChoice) => boolean
}

const COMPARATORS: readonly ComparatorString[] = ['=', '≠', '>', '≥', '<', '≤']

const SIZE = 30
const PITCH = 32

/**
 * A row of quality buttons, drawn in the item window under the items and at the
 * bottom of an entity's window (#503).
 *
 * The layout is this editor's own. The game's has not been measured.
 */
export class QualityPicker extends Container {
    private m_Quality: string | undefined
    private m_Comparator: ComparatorString

    private readonly m_Buttons: Button<string | undefined>[] = []
    private readonly m_ComparatorButton: Button | undefined
    private readonly m_Label: Text

    /** Called after a button changes `choice`. */
    public onChange: (() => void) | undefined

    public constructor({ initial, comparator = false }: QualityPickerOptions) {
        super()

        this.m_Quality = initial.quality ?? (comparator ? undefined : 'normal')
        this.m_Comparator = (comparator ? initial.comparator : undefined) ?? '='

        const names: (string | undefined)[] = Object.values(FD.qualities)
            .sort((a, b) => ((a.order ?? '') < (b.order ?? '') ? -1 : 1))
            .map(quality => quality.name)
        if (comparator) names.unshift(undefined)
        // One the data does not know, from a mod: offered back, so that picking
        // the same item again does not have to change it.
        if (!names.includes(this.m_Quality)) names.push(this.m_Quality)

        for (const name of names) {
            const button = new Button<string | undefined>(name, SIZE, SIZE, 1)
            button.position.set(this.m_Buttons.length * PITCH, 0)
            button.label = `quality-picker:${name ?? 'any'}`
            button.content =
                name === undefined
                    ? QualityPicker.text('Any')
                    : F.SafeIcon(name, () => F.CreateIcon(name, 24))
            button.on('pointerdown', e => {
                e.stopPropagation()
                if (e.button !== 0) return
                this.m_Quality = name
                this.update()
                this.onChange?.()
            })
            this.m_Buttons.push(button)
            this.addChild(button)
        }

        let x = names.length * PITCH + 8
        if (comparator) {
            const button = new Button(undefined, SIZE, SIZE, 1)
            button.position.set(x, 0)
            button.label = 'quality-picker:comparator'
            button.on('pointerdown', e => {
                e.stopPropagation()
                if (e.button !== 0 && e.button !== 2) return
                const step = e.button === 0 ? 1 : COMPARATORS.length - 1
                const at = COMPARATORS.indexOf(this.m_Comparator)
                this.m_Comparator = COMPARATORS[(at + step) % COMPARATORS.length]
                this.update()
                this.onChange?.()
            })
            this.m_ComparatorButton = button
            this.addChild(button)
            x += PITCH + 8
        }

        this.m_Label = new Text({ text: '', style: styles.dialog.label })
        this.m_Label.anchor.set(0, 0.5)
        this.m_Label.position.set(x, SIZE / 2)
        this.addChild(this.m_Label)

        this.update()
    }

    private static text(text: string): Text {
        const label = new Text({ text, style: styles.dialog.label })
        label.anchor.set(0.5)
        return label
    }

    /** What is selected: a quality with its comparator, or neither for "any". */
    public get choice(): QualityChoice {
        return this.m_Quality === undefined
            ? { quality: undefined, comparator: undefined }
            : { quality: this.m_Quality, comparator: this.m_Comparator }
    }

    /** Each visible button's name, centre and state, for specs, which cannot find a pixi button. */
    public get buttonStates(): { label: string; x: number; y: number; active: boolean }[] {
        return this.children
            .filter(child => child instanceof Button)
            .filter(button => button.visible)
            .map(button => {
                const at = button.toGlobal({ x: SIZE / 2, y: SIZE / 2 })
                return {
                    label: button.label.slice('quality-picker:'.length),
                    x: at.x,
                    y: at.y,
                    active: button.active,
                }
            })
    }

    /** Selects a quality that was changed elsewhere, such as by undo. */
    public select(quality: string | undefined): void {
        this.m_Quality = quality
        this.update()
    }

    private update(): void {
        for (const button of this.m_Buttons) button.active = button.data === this.m_Quality

        const quality = this.m_Quality
        if (this.m_ComparatorButton !== undefined) {
            // The game drops a comparator that has no quality beside it.
            this.m_ComparatorButton.visible = quality !== undefined
            this.m_ComparatorButton.content = QualityPicker.text(this.m_Comparator)
        }
        this.m_Label.text =
            quality === undefined
                ? 'Any quality'
                : localisedName(FD.qualities[quality] ?? {}) || quality
    }
}
