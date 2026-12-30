import { Text } from 'pixi.js'
import { Entity } from '../../core/Entity'
import { styles } from '../style'
import { Slider } from '../controls/Slider'
import { TextInput } from '../controls/TextInput'
import { Checkbox } from '../controls/Checkbox'
import { RadioButton } from '../controls/RadioButton'
import { Editor } from './Editor'
import G from '../../common/globals'
import { takesRequests } from '../../core/logisticMode'
import FD from '../../core/factorioData'
import { LogisticMode } from '../../types'

/** An infinity chest's modes, in the order they are drawn: three to a row. */
const LOGISTIC_MODES: readonly [LogisticMode | undefined, string][] = [
    [undefined, 'None'],
    ['passive-provider', 'Passive provider'],
    ['active-provider', 'Active provider'],
    ['storage', 'Storage'],
    ['buffer', 'Buffer'],
    ['requester', 'Requester'],
]

/** Logistic Chest Editor */
export class ChestEditor extends Editor {
    // buffer_chest
    // >> Counts

    // requester_chest
    // >> Counts / Request from Buffer

    // storage_chest
    // >> 1 Slot / No Count

    // infinity_chest
    // >> Mode, and in requester and buffer mode the same as those chests

    /*
        Slot counts are no longer written here. Pre-2.0 the two requesting chests
        had a fixed twelve request slots; 2.0 keeps requests in sections with no
        per-entity cap, so `Entity.filterSlots` decides how many to draw and this
        lays out however many that is (issue #93).
    */

    /** Where `Editor.addFilters` puts the grid, and the pitch `Filters` lays it out on. */
    private static readonly FILTERS_X = 208
    private static readonly SLOT_PITCH = 38

    /** Height of an infinity chest's mode buttons, with their label. */
    private static readonly MODES_H = 74

    /** Field to determine whether amount shall be shown or not */
    private readonly m_Amount: boolean

    /** Field to store filter slot index for further usage with amount */
    private m_Filter: number

    public constructor(entity: Entity) {
        /*
            The grid is as wide as the game draws logistic slots, or narrower if
            there are not that many slots to draw - which is what keeps the
            storage chest, with its single slot, at the same 446 as every other
            editor rather than opening a near-empty 600px dialog.
        */
        /*
            An infinity chest is always given room for its request slots, so the
            dialog does not resize under the pointer as the mode changes (#611).
        */
        const hasModes = entity.name === 'infinity-chest'
        const slotCount = hasModes ? entity.requestSlots : entity.filterSlots
        const modesHeight = hasModes ? ChestEditor.MODES_H : 0
        const hasBufferCheckbox = hasModes || entity.name === 'requester-chest'
        const columns = Math.min(FD.utilityConstants.logistic_slots_per_row, Math.max(1, slotCount))
        const rows = Math.ceil(slotCount / columns)
        const filterAreaHeight = rows * 38 + Math.min(0, rows - 1) * 2
        const requesterCheckboxHeight = hasBufferCheckbox ? 23 + 6 : 0
        const countAreaHeight = entity.name === 'storage-chest' ? 0 : 23 + 6

        super(
            Math.max(446, ChestEditor.FILTERS_X + columns * ChestEditor.SLOT_PITCH + 12),
            Math.max(
                171,
                45 + modesHeight + filterAreaHeight + requesterCheckboxHeight + countAreaHeight + 12
            ),
            entity
        )

        this.m_Amount = entity.name !== 'storage-chest'
        this.m_Filter = -1

        let yOffset = 45 + modesHeight

        // Add Filters
        const filtersLabel = this.addLabel(
            140,
            yOffset + 11,
            hasModes ? 'Requests:' : `Filter${slotCount === 1 ? '' : 's'}:`
        )
        const filters = this.addFilters(
            ChestEditor.FILTERS_X,
            yOffset,
            this.m_Amount,
            columns,
            slotCount
        )
        yOffset += filterAreaHeight

        /** Remaining controls are not needed if amount shall not be shown */
        if (!this.m_Amount) return

        // For Requester Chest: Add Request from Buffer Chest for
        let checkbox: Checkbox | undefined
        if (hasBufferCheckbox) {
            const fromBuffers = new Checkbox(
                this.m_Entity.requestFromBufferChest,
                'Request from buffer chests'
            )
            yOffset += 6
            fromBuffers.position.set(208, yOffset)
            yOffset += 22
            fromBuffers.on('changed', () => {
                this.m_Entity.requestFromBufferChest = fromBuffers.checked
            })
            this.onEntityChange('requestFromBufferChest', () => {
                fromBuffers.checked = this.m_Entity.requestFromBufferChest
            })
            this.addChild(fromBuffers)
            checkbox = fromBuffers
        }

        // Add Label
        const label = new Text({ text: 'Count:', style: styles.dialog.label })
        label.position.set(140, yOffset + 8)
        label.visible = false
        this.addChild(label)

        // Add Slider
        const slider = new Slider(10)
        slider.position.set(194, yOffset + 9)
        slider.visible = false
        this.addChild(slider)

        // Add Textbox
        const textbox = new TextInput(G.app.renderer, 60, '10', 6, true)
        textbox.position.set(374, yOffset + 6)
        textbox.visible = false
        this.addChild(textbox)

        // We need to hide the HTML text input since it's on top of the canvas
        // before we creare the inventory dialog
        filters.on('selection-started', () => {
            textbox.visible = false
        })
        filters.on('selection-ended', () => {
            textbox.visible = true
        })

        // Attach Events
        filters.on('selected', (index: number, count: number) => {
            if (index < 0) {
                label.visible = false
                slider.visible = false
                textbox.visible = false
            } else {
                this.m_Filter = index
                slider.value = count

                label.visible = true
                slider.visible = true
                textbox.visible = true
            }
        })
        slider.on('changed', () => {
            if (slider.value !== 0) {
                if (slider.value !== undefined) {
                    textbox.text = slider.value.toString()
                }
                filters.updateFilter(this.m_Filter, slider.value)
            }
        })
        textbox.on('changed', () => {
            const value = textbox.text === '' ? 0 : +textbox.text
            slider.value = value
            filters.updateFilter(this.m_Filter, value)
        })
        this.onEntityChange('filters', () => {
            /*
                getFilterCount answers undefined for a filter carrying no stack
                count. This used to assign that straight into `slider.value`,
                which is typed number and does arithmetic on it in
                updateButtonPosition - the visibility check below was then
                reading the undefined back out of the slider. Held in a local
                instead, so nothing has to launder an undefined through Slider.

                One deliberate difference: the slider no longer *retains* the
                undefined. Previously a later 'filters' event with no filter
                selected would re-read it and hide again; now it does not. The
                controls are already hidden at that point and only the
                'selected' handler shows them, so the visible state is the same.
            */
            const count = this.m_Filter > -1 ? filters.getFilterCount(this.m_Filter) : slider.value
            if (count === undefined) {
                label.visible = false
                slider.visible = false
                textbox.visible = false
            } else {
                slider.value = count
            }
        })

        if (!hasModes) return

        const buttons = this.addModes()
        const showMode = (): void => {
            const mode = this.m_Entity.logisticMode
            for (const [value, button] of buttons) button.checked = value === mode
            const requests = takesRequests(mode)
            filtersLabel.visible = requests
            filters.visible = requests
            if (checkbox) checkbox.visible = mode === 'requester'
            // The slot being counted may hold something else now, or nothing.
            this.m_Filter = -1
            label.visible = false
            slider.visible = false
            textbox.visible = false
        }
        showMode()
        this.onEntityChange('logisticMode', showMode)
    }

    /** The infinity chest's mode buttons, by the mode each one sets. */
    private addModes(): Map<LogisticMode | undefined, RadioButton> {
        this.addLabel(140, 45, 'Logistic mode:')
        const buttons = new Map<LogisticMode | undefined, RadioButton>()
        for (const [i, [mode, text]] of LOGISTIC_MODES.entries()) {
            const button = new RadioButton(false, text)
            button.position.set(140 + (i % 3) * 150, 68 + Math.floor(i / 3) * 24)
            button.on('changed', () => {
                this.m_Entity.logisticMode = mode
            })
            this.addChild(button)
            buttons.set(mode, button)
        }
        return buttons
    }
}
