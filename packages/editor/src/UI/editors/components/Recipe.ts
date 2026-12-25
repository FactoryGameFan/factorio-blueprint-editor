import { FederatedPointerEvent } from 'pixi.js'
import EventEmitter from 'eventemitter3'
import G from '../../../common/globals'
import { Entity, EntityEvents } from '../../../core/Entity'
import { Slot } from '../../controls/Slot'
import F from '../../controls/functions'

/** Module Slots for Entity */
export class Recipe extends Slot<undefined> {
    /** Blueprint Editor Entity reference */
    private readonly m_Entity: Entity

    public constructor(entity: Entity) {
        super(undefined)

        this.m_Entity = entity
        this.updateContent(this.m_Entity.recipe)
        this.on('pointerdown', this.onSlotPointerDown)

        this.onEntityChange('recipe', recipe => this.updateContent(recipe))
    }

    private onEntityChange<T extends EventEmitter.EventNames<EntityEvents>>(
        event: T,
        fn: EventEmitter.EventListener<EntityEvents, T>
    ): void {
        this.m_Entity.on(event, fn)
        this.once('destroyed', () => this.m_Entity.off(event, fn))
    }

    /** Update Content Icon */
    private updateContent(recipe: string | undefined): void {
        if (recipe === undefined) {
            if (this.content !== undefined) {
                this.content = undefined
            }
        } else {
            const quality = this.m_Entity.recipeQuality
            this.content = F.SafeIcon(recipe, () => F.CreateIconWithQuality(recipe, quality))
        }
        this.emit('changed')
    }

    /** Event handler for click on slot */
    /** Arrow property: handed to a pointerdown listener. */
    private readonly onSlotPointerDown = (e: FederatedPointerEvent): void => {
        e.stopPropagation()
        if (e.button === 0) {
            G.UI.createInventory(
                'Select Recipe',
                this.m_Entity.acceptedRecipes,
                (name, { quality }) => this.m_Entity.setRecipe(name, quality),
                true,
                { initial: { quality: this.m_Entity.recipeQuality } }
            )
        } else if (e.button === 2) {
            this.m_Entity.recipe = undefined
        }
    }
}
