import { Container, FederatedPointerEvent } from 'pixi.js'
import EventEmitter from 'eventemitter3'
import G from '../../../common/globals'
import { Entity, EntityEvents } from '../../../core/Entity'
import { Slot } from '../../controls/Slot'
import F from '../../controls/functions'

/** Module Slots for Entity */
export class Modules extends Container<Slot<number>> {
    /**
     * Slots to a row. Four is the most any vanilla machine has, so each of
     * those still draws one row; the cryogenic plant's eight and the
     * electromagnetic plant's five wrap onto a second one. Laid out in a single
     * row, the cryogenic plant's reached x=510 in a 402-wide dialog (issue #345).
     */
    public static readonly COLUMNS = 4

    /** Blueprint Editor Entity reference */
    private readonly m_Entity: Entity

    /**
     * Field to hold data for module visualization. An entry is undefined for an
     * empty slot, which is what right-clicking a slot writes and what every read
     * of this array already checks for - `Entity.modules` has said so since the
     * Entity batch, and this was the only thing narrowing it back.
     */
    private readonly m_Modules: (string | undefined)[]

    public constructor(entity: Entity) {
        super()

        // Store entity data reference for later usage
        this.m_Entity = entity

        // Get modules from entity
        this.m_Modules = this.m_Entity.modules

        // Create slots for entity
        for (let slotIndex = 0; slotIndex < this.m_Modules.length; slotIndex++) {
            const slot = new Slot<number>(slotIndex)
            slot.position.set(
                (slotIndex % Modules.COLUMNS) * 38,
                Math.floor(slotIndex / Modules.COLUMNS) * 38
            )
            slot.on('pointerdown', this.onSlotPointerDown)
            // Read into a local first: `slotIndex` is a loop `let`, so
            // TypeScript will not carry a narrowing of `m_Modules[slotIndex]`
            // from the test to the use.
            const module = this.m_Modules[slotIndex]
            if (module !== undefined) {
                slot.content = this.createIcon(slotIndex, module)
            }
            this.addChild(slot)
        }

        this.onEntityChange('modules', modules => {
            for (const [i, module] of modules.entries()) {
                this.m_Modules[i] = module
                this.updateContent(this.getChildAt(i), module)
            }
        })
    }

    private onEntityChange<T extends EventEmitter.EventNames<EntityEvents>>(
        event: T,
        fn: EventEmitter.EventListener<EntityEvents, T>
    ): void {
        this.m_Entity.on(event, fn)
        this.once('destroyed', () => this.m_Entity.off(event, fn))
    }

    private createIcon(index: number, module: string): Container {
        const quality = this.m_Entity.moduleQualities[index]
        return F.SafeIcon(module, () => F.CreateIconWithQuality(module, quality))
    }

    /** Update Content Icon. An undefined module empties the slot. */
    private updateContent(slot: Slot<number>, module: string | undefined): void {
        if (module === undefined) {
            if (slot.content !== undefined) {
                slot.content = undefined
            }
        } else {
            slot.content = this.createIcon(slot.data, module)
        }
        this.emit('changed')
    }

    /** Event handler for click on slot */
    /** Arrow property: handed to a pointerdown listener. */
    private readonly onSlotPointerDown = (e: FederatedPointerEvent): void => {
        e.stopPropagation()
        const slot = e.target as Slot<number>
        const index = slot.data
        if (e.button === 0) {
            G.UI.createInventory(
                'Select Module',
                this.m_Entity.acceptedModules,
                (name, { quality }) => this.m_Entity.setModule(index, name, quality),
                true,
                { initial: { quality: this.m_Entity.moduleQualities[index] } }
            )
        } else if (e.button === 2) {
            this.m_Modules[index] = undefined
            this.m_Entity.modules = this.m_Modules
        }
    }
}
