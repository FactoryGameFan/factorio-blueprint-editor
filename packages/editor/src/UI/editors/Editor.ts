import EventEmitter from 'eventemitter3'
import { Entity, EntityEvents } from '../../core/Entity'
import { localisedName } from '../../core/factorioData'
import { Dialog } from '../controls/Dialog'
import { QualityPicker } from '../controls/QualityPicker'
import { Preview } from './components/Preview'
import { Recipe } from './components/Recipe'
import { Modules } from './components/Modules'
import { Filters } from './components/Filters'

/** Editor */
export abstract class Editor extends Dialog {
    /** Added to every editor's own height, for the quality row under it. */
    private static readonly QUALITY_ROW_H = 36

    /** Blueprint Editor Entity reference */
    protected readonly m_Entity: Entity

    /** Reference to preview container */
    protected readonly m_Preview: Preview

    /**
     * Base Constructor for Editors
     *
     * @param width - Width of the Editor Dialog
     * @param height - Height of the Editor Dialog, without the quality row
     * @param entity - Reference to Entity Data
     */
    public constructor(width: number, height: number, entity: Entity) {
        super(width, height + Editor.QUALITY_ROW_H, localisedName(entity.entityData))

        // Store reference to entity for later use
        this.m_Entity = entity

        // Create preview container
        this.m_Preview = new Preview(this.m_Entity, 114)
        this.m_Preview.position.set(12, 45)
        this.addChild(this.m_Preview)

        // The entity's own quality. The editor's height ends in a 12 px margin,
        // half of which goes above the row.
        const quality = new QualityPicker({ initial: { quality: entity.quality } })
        quality.position.set(12, height - 6)
        quality.onChange = () => {
            this.m_Entity.quality = quality.choice.quality
        }
        this.onEntityChange('quality', () => quality.select(this.m_Entity.quality ?? 'normal'))
        this.addChild(quality)

        // Close on entity destroy
        this.m_Entity.once('destroy', () => this.close())
    }

    /**
     * Add Recipe Slot to Editor
     * @description Defined in Base Editor class so extensions can use it when they need to
     * @param x - Horizontal position of Recipe Slot from top left corner
     * @param y - Vertical position of Recipe Slot from top left corner
     */
    protected addRecipe(x = 208, y = 45): Recipe {
        const recipe = new Recipe(this.m_Entity)
        recipe.position.set(x, y)
        this.addChild(recipe)

        // Return component in case extension wants to use it
        return recipe
    }

    /**
     * Add Module Slots to Editor
     * @description Defined in Base Editor class so extensions can use it when they need to
     * @param x - Horizontal position of Module Slots from top left corner
     * @param y - Vertical position of Module Slots from top left corner
     */
    protected addModules(x = 208, y = 83): Modules {
        const modules = new Modules(this.m_Entity)
        modules.position.set(x, y)
        this.addChild(modules)

        // Return component in case extension wants to use it
        return modules
    }

    /**
     * Add Filter Slots to Editor
     * @description Defined in Base Editor class so extensions can use it when they need to
     * @param x - Horizontal position of Filter Slots from top left corner
     * @param y - Vertical position of Filter Slots from top left corner
     * @param counts - Shall filter counts be shown
     * @param columns - Slots to a row
     * @param slotCount - Slots to draw, when not the entity's own `filterSlots`
     */
    protected addFilters(
        x = 208,
        y = 83,
        amount = false,
        columns?: number,
        slotCount?: number
    ): Filters {
        const filters = new Filters(this.m_Entity, amount, columns, slotCount)
        filters.position.set(x, y)
        this.addChild(filters)

        // Return component in case extension wants to use it
        return filters
    }

    protected onEntityChange<T extends EventEmitter.EventNames<EntityEvents>>(
        event: T,
        fn: EventEmitter.EventListener<EntityEvents, T>
    ): void {
        this.m_Entity.on(event, fn)
        this.once('destroyed', () => this.m_Entity.off(event, fn))
    }
}
