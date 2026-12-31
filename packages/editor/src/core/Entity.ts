import EventEmitter from 'eventemitter3'
import {
    IEntity,
    IPoint,
    FilterPriority,
    FilterMode,
    DirectionType,
    ComparatorString,
    ArithmeticOperation,
    ISignal,
    ICondition,
    SelectorCombinatorOperation,
    LogisticSection,
    LogisticMode,
    LogisticSections,
    ScheduleData,
    SplitterFilter,
} from '../types'
import util from '../common/util'
import { IllegalFlipError } from '../containers/PaintContainer'
import G from '../common/globals'
import FD, {
    ColorWithAlpha,
    getCircuitConnector,
    getWireConnectionPoint,
    getEntitySize,
    isRollingStock,
    rollingStockHeading,
    wrapTurn,
    getModule,
    getPossibleRotations,
    isCraftingMachine,
    isInserter,
    isLoader,
    isMiningDrill,
    isLogisticContainer,
    itemThatPlaces,
    isModule,
    isRoboport,
    mapBoundingBox,
    getWireReach,
    getAutoConnectWireCount,
    hasModuleFunctionality,
    recipeSupportsModule,
    getModuleInventoryIndex,
    recipeCategories,
    recipeIngredients,
    recipeResults,
    acceptedSignalIcons,
    usesMirroring,
} from './factorioData'
import { Blueprint } from './Blueprint'
import { copyLogisticMode, LogisticFields, switchLogisticMode, takesRequests } from './logisticMode'
import { WireConnections } from './WireConnections'
import { getBeltWireConnectionIndex, getPipeWireConnectionIndex } from './spriteDataBuilder'
import {
    EntityWithOwnerPrototype,
    CombinatorPrototype,
    StorageTankPrototype,
    WirePosition,
} from 'factorio:prototype'

export interface IFilter {
    /** Slot index (1 based ... not 0 like arrays) */
    index: number
    /**
        Name of entity to be filtered. Absent on a quality-only filter - an
        inserter can filter on `quality` and `comparator` with no item - so a
        filter is only empty when it has none of the three (issue #493).
    */
    name?: string
    /** If stacking is allowed, how many shall be stacked */
    count?: number
    /*
        The 2.0 fields this used to drop (issue #88). Optional because the
        entities sharing this shape do not all have them - a splitter filter
        reads back a name, quality and comparator only, and the pre-2.0 migration produces index/name/count - but
        for logistic chests they are the norm rather than the exception: every
        one of the 4069 filters in the corpus carries `quality` and `comparator`
        and 90 carry `max_count`.

        Absent is not the same as `normal` here. Factorio reads a filter with no
        quality as accepting any quality, so dropping the field on the way
        through is a silent change of meaning, not a cosmetic loss.
    */
    quality?: string
    comparator?: ComparatorString
    max_count?: number
}

/**
 * A filter as the editor's UI holds it, which is one entry per *slot* rather
 * than one per set filter - so an empty slot is present with no name.
 *
 * Only the `filters` setter takes these, and it drops the empty ones on the way
 * in (`isSetFilter`). This used to be a wider type than `IFilter`, whose name
 * was required, but a quality-only inserter filter has no name either and is
 * not empty (issue #493), so the two are now the same shape.
 */
export type IFilterSlot = IFilter

/**
 * Whether a filter says anything: an item, a quality or a comparator. A
 * quality-only filter - `{ index, quality: 'normal', comparator: '=' }` - is one
 * an inserter really holds, so a missing name alone does not make a slot empty
 * (issue #493). `!!name` rather than `!== undefined` keeps the empty-string
 * name the old `!!f.name` check treated as no name.
 */
const isSetFilter = (f: IFilter): boolean =>
    !!f.name || f.quality !== undefined || f.comparator !== undefined

/**
 * A filter's quality and comparator as the game stores them: both or neither.
 * It refuses the whole blueprint over a quality with no comparator, whatever
 * holds the filter (tools/oracle/fixtures/filter-quality.json), so a lone
 * quality gets `=`. An item with no quality means any quality, and the game
 * drops a comparator left on one, so that goes too.
 */
const pairQuality = <T extends IFilter>(filter: T): T => {
    const { quality, comparator, ...rest } = filter
    if (quality !== undefined) return { ...filter, comparator: comparator ?? '=' }
    return filter.name ? (rest as T) : filter
}

/**
 * The types that carry a top-level `bar` - a chest's inventory limiter.
 *
 * A cargo wagon has the same limiter but nests it under `inventory`, so it is
 * deliberately not here; `wagonInventory` handles that shape.
 */
const CONTAINER_TYPES = new Set(['container', 'logistic-container', 'infinity-container'])

/**
 * Pairs of *different* types whose settings Factorio's own copy carries, as
 * source type -> target types.
 *
 * Every one was tried against the game rather than reasoned about
 * (`tools/oracle/fixtures/copy-settings-cross-type.json`), including one that
 * does nothing: an assembling machine onto a plain `container` leaves it
 * untouched, so a chest with no logistic requests is not in here.
 *
 * Only `assembling-machine` is listed as a source, not every crafting machine.
 * That is what #94 asks for and what was measured; a furnace has a fixed recipe
 * and was not probed, so it stays out rather than being assumed.
 */
const CROSS_TYPE_PASTE = new Map<string, Set<string>>([
    ['assembling-machine', new Set(['logistic-container', 'inserter'])],
    ['train-stop', new Set(['locomotive'])],
    ['locomotive', new Set(['train-stop'])],
])

/**
 * How many seconds of production the game requests per ingredient when a
 * machine's settings are copied onto a logistic chest. Measured; see
 * `recipeIngredientRequests`.
 */
const REQUEST_SECONDS = 30

/** Factorio's crafting time when a recipe declares no `energy_required` */
const DEFAULT_CRAFTING_TIME = 0.5

/**
 * Whether two settings hold the same value, for the settings that are objects
 * rather than scalars - a speaker's parameters, a wagon's inventory, a colour.
 *
 * Not `util.areObjectsEquivalent`, which compares one level deep: a wagon's
 * `inventory` holds a `filters` array, and two equal-but-distinct arrays are
 * different references, so it would answer false for two wagons that match.
 *
 * Key order could in principle differ between two entities that mean the same
 * thing, in which case this answers false and the setter writes a value equal to
 * the one already there. That costs one redundant history entry and nothing
 * else, which is the right way round: the alternative is a paste that silently
 * does nothing.
 */
function sameSetting<T>(a: T | undefined, b: T | undefined): boolean {
    if (a === b) return true
    if (a === undefined || b === undefined) return false
    return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * A detached copy of a settings object, so two entities never share one.
 *
 * `pasteSettings` reads straight off the source entity's raw data, and assigning
 * that object to the target would leave both pointing at it - editing one would
 * edit the other, and undo would restore an object the other still holds.
 *
 * `util.duplicate` throws on undefined rather than answering it (see #64), so
 * the guard is load-bearing, not defensive.
 */
function copySetting<T>(value: T | undefined): T | undefined {
    return value === undefined ? undefined : (util.duplicate(value) as T)
}

export interface EntityEvents {
    destroy: []
    position: [newValue: IPoint, oldValue: IPoint]
    direction: []
    mirror: []
    directionType: []
    quality: []
    recipe: [recipe: string | undefined]
    modules: [modules: (string | undefined)[]]
    splitterInputPriority: [priority: FilterPriority | undefined]
    splitterOutputPriority: [priority: FilterPriority | undefined]
    splitterFilter: []
    filters: []
    inserterFilters: []
    inserterStackSize: []
    filterMode: [mode: FilterMode]
    logisticChestFilters: []
    requestFromBufferChest: []
    logisticMode: [mode: LogisticMode | undefined]
    station: []
    manualTrainsLimit: []
    color: []
    schedule: []
    speakerParameters: []
    speakerAlertParameters: []
    inventoryBar: []
    wagonInventory: []
    launchToOrbitAutomatically: []
    useTransitionalRequests: []
    displayPanelIcon: [icon: ISignal | undefined]
    displayPanelText: [text: string | undefined]
    displayPanelAlwaysShow: [alwaysShow: boolean]
}

/** What a turned blueprint changes on an entity, beside its position. */
const PLACEMENT_KEYS = [
    'direction',
    'orientation',
    'mirror',
    'input_priority',
    'output_priority',
] as const

export type Placement = Pick<IEntity, 'position' | (typeof PLACEMENT_KEYS)[number]>

/** The game turns these with a blueprint even with no fluid to connect. */
const TURNS_WITHOUT_FLUID: ReadonlySet<string> = new Set([
    'assembling-machine',
    'electric-energy-interface',
    'furnace',
])

/** Without `supports` in tools/oracle/fixtures/turn-blueprint.json. An 8-way railgun turret has it. */
const LOSES_DIRECTION: ReadonlySet<string> = new Set([
    'agricultural-tower',
    'ammo-turret',
    'electric-turret',
    'lightning-attractor',
    'turret',
])

/** The game writes north for south and east for west where both ends are alike. */
const SAME_BOTH_ENDS: ReadonlySet<string> = new Set([
    'elevated-half-diagonal-rail',
    'elevated-straight-rail',
    'gate',
    'generator',
    'half-diagonal-rail',
    'rail-support',
    'straight-rail',
])

/** Rails whose mirror image is two directions on (tools/oracle/fixtures/turn-blueprint.json). */
const HANDED_RAILS: ReadonlySet<string> = new Set([
    'curved-rail-a',
    'curved-rail-b',
    'half-diagonal-rail',
    'elevated-curved-rail-a',
    'elevated-curved-rail-b',
    'elevated-half-diagonal-rail',
    'legacy-curved-rail',
])

/** Entity Base Class */
export class Entity extends EventEmitter<EntityEvents> {
    /** Field to hold raw entity */
    private readonly m_rawEntity: IEntity

    /** Field to hold reference to blueprint */
    private readonly m_BP: Blueprint

    /**
     * Construct Entity Base Class
     * @param rawEntity Raw entity object
     * @param blueprint Reference to blueprint
     */
    public constructor(rawEntity: IEntity, blueprint: Blueprint) {
        super()
        this.m_BP = blueprint
        this.m_rawEntity = rawEntity
    }

    public get rawEntity(): IEntity {
        return this.m_rawEntity
    }

    /**
     * The item that places this entity, or undefined for one nothing places.
     *
     * `minable.result` first, then the item whose `place_result` is the entity.
     * Measured against data.json, the two agree for 134 of the 155 entities and
     * each side alone answers for some of the rest, which is why this is a
     * fallback and not a swap (issue #367):
     *
     * - 9 rails - `curved-rail-a`, `half-diagonal-rail`, `legacy-straight-rail`
     *   and the elevated ones - mine into `rail`, and no item places them
     *   because the rail planner does. Only the mining side knows them.
     * - `captive-biter-spawner` and `space-platform-hub` are `minable: null`
     *   and placed by the item of the same name. Only the placing side knows
     *   them, and reading the mining side alone left them unpaintable.
     * - 18 have neither - the dummy rails, `red-chest`, the logo tiles - and
     *   get undefined, which `generateIcons` and `pipette` both handle.
     */
    public static getItemName(name: string): string | undefined {
        const entity = FD.entities[name]
        if (entity === undefined) return undefined
        return entity.minable?.result ?? itemThatPlaces(name)
    }

    public destroy(): void {
        this.emit('destroy')
        this.removeAllListeners()
    }

    /** Return reference to blueprint */
    public get Blueprint(): Blueprint {
        return this.m_BP
    }

    /** Entity Number */
    public get entityNumber(): number {
        return this.m_rawEntity.entity_number
    }

    /** Entity Name */
    public get name(): string {
        return this.m_rawEntity.name
    }

    /** Entity Type */
    public get type(): EntityWithOwnerPrototype['type'] {
        return FD.entities[this.name].type
    }

    /** Direct access to entity meta data from core */
    public get entityData(): EntityWithOwnerPrototype {
        return FD.entities[this.name]
    }

    /**
     * The entity's own quality as the blueprint stores it, undefined when the
     * blueprint leaves it out - which is how Factorio writes normal, so setting
     * `normal` leaves it out too.
     */
    public get quality(): string | undefined {
        return this.m_rawEntity.quality
    }
    public set quality(quality: string | undefined) {
        if ((this.quality ?? 'normal') === (quality ?? 'normal')) return

        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'quality',
                quality === 'normal' ? undefined : quality,
                'Change quality'
            )
            .onDone(() => this.emit('quality'))
            .commit()
    }

    /** Entity size */
    public get size(): IPoint {
        return getEntitySize(this.entityData, this.direction, this.orientation)
    }

    /** Entity position */
    public get position(): IPoint {
        return this.m_rawEntity.position
    }

    public set position(position: IPoint) {
        if (util.areObjectsEquivalent(this.m_rawEntity.position, position)) return

        if (!this.m_BP.entityPositionGrid.canMoveTo(this, position)) return

        // Check if the new position breaks any valid entity connections
        const connectionsBreak = this.m_BP.wireConnections
            .getEntityConnections(this.entityNumber)
            .map(c =>
                c.cps[0].entityNumber === this.entityNumber
                    ? c.cps[1].entityNumber
                    : c.cps[0].entityNumber
            )
            .map(otherEntityNumer => this.m_BP.entities.get(otherEntityNumer))
            .filter(e => e !== undefined)
            .some(
                e =>
                    // Make sure that a reaching connection is not broken
                    WireConnections.reaches(this, e) && !WireConnections.reaches(this, e, position)
            )
        if (G.BPC.limitWireReach && connectionsBreak) return

        this.relocate(position)
    }

    /**
     * Moves the entity without the checks the `position` setter makes.
     *
     * For a caller that has already established the destination is free and
     * every wire still reaches - for the **whole group at once**, through
     * `PositionGrid.canGroupRelocate` and `BlueprintContainer`'s group wire
     * check. The setter's own `canMoveTo` lifts only this entity out of the
     * grid before asking, so a group whose members trade places, or shift as a
     * block, is refused one member at a time even though the group as a whole
     * fits: each member is blocked by a neighbour that is itself about to move
     * out of the way. The setter still routes through here, so the history
     * entry and the grid/emit bookkeeping are one piece of code either way.
     *
     * A `direction` is written in the same step, for a mirror. It cannot go
     * through the `direction` setter beside a position write, because the
     * setter never touches the grid and the grid sizes its cells from the
     * direction the entity has *now*: a curved-rail-a is 2x6 at direction 2
     * and 6x2 at 6, so whichever of the two writes runs first is sized
     * wrongly - and undo runs them in the other order, so no ordering fixes
     * it. The direction step below lifts the cells laid with the old
     * footprint and lays the new one, and reads the old footprint from the
     * value history hands back so it is right on undo as well. An
     * `orientation`, which rolling stock is sized from, works the same way.
     */
    public relocate(
        position: IPoint,
        direction: number = this.m_rawEntity.direction ?? 0,
        orientation: number | undefined = this.m_rawEntity.orientation
    ): void {
        // Raw on both sides: the `direction` getter answers for an electric pole
        // from its wires, and a move must not write that onto the entity.
        const moves = !util.areObjectsEquivalent(this.m_rawEntity.position, position)
        const turns = (this.m_rawEntity.direction ?? 0) !== direction
        const turnsOrientation = this.m_rawEntity.orientation !== orientation
        if (!moves && !turns && !turnsOrientation) return

        this.m_BP.history.transaction(undefined, () => {
            if (moves) {
                this.m_BP.history
                    .updateValue(this.m_rawEntity, 'position', position, 'Change position')
                    .onDone((newValue, oldValue) => {
                        /*
                            History hands both values back as `| undefined` because undo
                            swaps them and a key can be absent before its first write.
                            `position` is a required field on the raw entity, so neither
                            can be missing here - and if one were, the grid would be
                            updated against the wrong tile and drift from the blueprint,
                            which is the case entityAt() exists to catch loudly.
                        */
                        if (newValue === undefined || oldValue === undefined) {
                            throw new Error('position changed to or from no position')
                        }
                        this.m_BP.entityPositionGrid.removeTileData(this, oldValue)
                        this.m_BP.entityPositionGrid.setTileData(this, newValue)
                        this.emit('position', newValue, oldValue)
                    })
                    .commit()
            }
            if (turns) {
                this.m_BP.history
                    .updateValue(this.m_rawEntity, 'direction', direction, 'Change direction')
                    .onDone((_newValue, oldValue) => {
                        const grid = this.m_BP.entityPositionGrid
                        grid.removeTileData(
                            this,
                            this.position,
                            getEntitySize(this.entityData, oldValue ?? 0, this.orientation)
                        )
                        grid.setTileData(this)
                        this.emit('direction')
                    })
                    .commit()
            }
            if (turnsOrientation) {
                this.m_BP.history
                    .updateValue(this.m_rawEntity, 'orientation', orientation, 'Change orientation')
                    .onDone((_newValue, oldValue) => {
                        const grid = this.m_BP.entityPositionGrid
                        grid.removeTileData(
                            this,
                            this.position,
                            getEntitySize(this.entityData, this.direction, oldValue)
                        )
                        grid.setTileData(this)
                        this.emit('direction')
                    })
                    .commit()
            }
        })
    }

    public get maxWireDistance(): number {
        return getWireReach(this.entityData, this.quality)
    }

    /** The selection box turned with the entity, in tiles from its position. */
    public get selectionBox(): { min: IPoint; max: IPoint } {
        const box = this.entityData.selection_box
        if (box === undefined) return { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } }
        // A signal can face a diagonal, which keeps the box unturned.
        const direction = this.direction % 4 === 0 ? this.direction : 0
        const [a, b] = mapBoundingBox(box).map(p => util.rotatePointBasedOnDir(p, direction))
        return {
            min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
            max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
        }
    }

    public get autoConnectWireCount(): number {
        return getAutoConnectWireCount(this.entityData)
    }

    public connectionsReach(position?: IPoint): boolean {
        return this.m_BP.wireConnections
            .getEntityConnections(this.entityNumber)
            .map(c =>
                c.cps[0].entityNumber === this.entityNumber
                    ? c.cps[1].entityNumber
                    : c.cps[0].entityNumber
            )
            .map(otherEntityNumer => this.m_BP.entities.get(otherEntityNumer))
            .filter(e => e !== undefined)
            .every(e => WireConnections.reaches(this, e, position ?? this.position))
    }

    public moveBy(offset: IPoint): void {
        this.position = util.sumprod(this.position, offset)
    }

    /**
     * Whether the entity is flipped across the axis it faces. It moves the
     * fluid connections and picks the flipped graphics and circuit connector
     * where the prototype has them; see core/mirroring.ts.
     */
    public get mirror(): boolean {
        return this.m_rawEntity.mirror === true
    }
    /** Written only when true, as the game exports it; false removes the key. */
    public set mirror(mirror: boolean) {
        if (this.mirror === mirror) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'mirror', mirror || undefined, 'Change mirror')
            .onDone(() => this.emit('mirror'))
            .commit()
    }

    /** Entity direction */
    public get direction(): number {
        if (this.type === 'electric-pole') {
            return this.m_BP.wireConnections.getPowerPoleDirection(this.entityNumber)
        }
        return this.m_rawEntity.direction === undefined ? 0 : this.m_rawEntity.direction
    }
    public set direction(direction: number) {
        if (this.m_rawEntity.direction === direction) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'direction', direction, 'Change direction')
            .onDone(() => this.emit('direction'))
            .commit()
    }

    /**
     * A rolling stock's heading, as a fraction of a clockwise turn from north.
     * The game writes this and no `direction` for locomotives and wagons, so
     * `direction` above reads 0 for every one of them in a real blueprint.
     * Undefined for everything else, and for rolling stock the editor placed.
     */
    public get orientation(): number | undefined {
        return this.m_rawEntity.orientation
    }

    /** Rail layer (elevated) for rail signals on raised rails */
    public get railLayer(): string | undefined {
        return this.m_rawEntity.rail_layer
    }

    /** Direction Type (input|output) for underground belts */
    public get directionType(): DirectionType | undefined {
        return this.m_rawEntity.type
    }
    public set directionType(type: DirectionType | undefined) {
        if (this.m_rawEntity.type === type) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'type', type, 'Change direction type')
            .onDone(() => this.emit('directionType'))
            .commit()
    }

    /**
     * `directionType` as the game reads it, which differs from the stored value
     * in one case: an underground belt with no `type` is an input.
     *
     * The game writes `type` on every underground belt - all 28,660 in the
     * committed corpus carry one - so a belt without one only comes from a
     * hand-made string. Factorio 2.0.77 reads such a belt back as
     * `type: "input"`, builds it with `belt_to_ground_type == "input"`, pairs it
     * with an output downstream of it and not with an input upstream of it
     * (`tools/oracle/fixtures/underground-type.json`). #547 read it as an
     * output instead.
     *
     * The stored value is left alone, so a blueprint exports the way it came
     * in. Loaders carry the same field, but what the game makes of a loader
     * without one was not measured, so for them this is `directionType`
     * unchanged.
     */
    public get effectiveDirectionType(): DirectionType | undefined {
        return this.type === 'underground-belt'
            ? (this.directionType ?? 'input')
            : this.directionType
    }

    /**
     * The 16-way direction this entity's hidden underground connection runs in,
     * which is also the direction its partner has to be searched for in.
     *
     * An input faces the way it points; an output's connection comes from
     * behind it, and so does a pipe to ground's, whatever `type` it carries.
     *
     * A belt without a directionType is an input, as the game reads it - see
     * `effectiveDirectionType`. The hover line, the alt-mode marker (#344), the
     * sprite and `rotate` all read it that way, so they agree with each other.
     * `EntityContainer` once kept its own copy of this rule, so one end of a
     * pair saw its partner while the partner's check refused it.
     */
    public get undergroundSearchDirection(): number {
        return this.type !== 'pipe-to-ground' && this.effectiveDirectionType === 'input'
            ? this.direction
            : (this.direction + 8) % 16
    }

    /** Entity recipe */
    public get recipe(): string | undefined {
        return this.m_rawEntity.recipe
    }
    /** A new recipe starts at normal quality; the same one keeps what it has. */
    public set recipe(recipe: string | undefined) {
        if (this.m_rawEntity.recipe !== recipe) this.setRecipe(recipe, undefined)
    }

    /** Sets the recipe and its quality in one undo step. No recipe, no quality. */
    public setRecipe(recipe: string | undefined, quality: string | undefined): void {
        const isSame = recipe === this.recipe
        // A recipe with no quality is a normal one, so this would change nothing.
        if (isSame && (quality ?? 'normal') === (this.recipeQuality ?? 'normal')) return

        this.m_BP.history.transaction('Change recipe', () => {
            this.writeRecipeQuality(recipe === undefined ? undefined : quality)
            if (isSame) return

            this.m_BP.history
                .updateValue(this.m_rawEntity, 'recipe', recipe, 'Change recipe')
                .onDone(r => this.emit('recipe', r))
                .commit()

            // Some modules on the entity may not be compatible with the new selected recipe, filter those out
            if (recipe !== undefined) {
                this.modules = this.modules.map(m => {
                    if (!m) return
                    const module = getModule(m)
                    if (!recipeSupportsModule(recipe, module)) return
                    return m
                })
            }
        })
    }

    /**
     * The recipe's quality as the blueprint stores it, undefined when it is left
     * out. Drawn as a badge on the recipe icon. Set through `setRecipe`; the
     * recipe dialog cannot pick one yet (#503).
     */
    public get recipeQuality(): string | undefined {
        return this.m_rawEntity.recipe_quality
    }

    /** Emits `recipe`, which is what redraws the icon the badge sits on. */
    private writeRecipeQuality(quality: string | undefined): void {
        if (this.recipeQuality === quality) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'recipe_quality', quality, 'Change recipe quality')
            .onDone(() => this.emit('recipe', this.recipe))
            .commit()
    }

    /** Recipes this entity can accept */
    public get acceptedRecipes(): string[] {
        const e = this.entityData
        if (!isCraftingMachine(e)) return []

        return Object.keys(FD.recipes)
            .map(k => FD.recipes[k])
            .filter(recipe =>
                recipeCategories(recipe).some(category => e.crafting_categories.includes(category))
            )
            .map(recipe => recipe.name)
    }

    /** Count of module slots */
    public get moduleSlots(): number {
        const e = this.entityData
        if (hasModuleFunctionality(e)) return e.module_slots || 0
        return 0
    }

    /** Modules this entity can accept */
    public get acceptedModules(): string[] {
        const e = this.entityData
        if (!hasModuleFunctionality(e)) return []

        return (
            FD.getModulesFor(this.name)
                // filter modules based on recipe
                .filter(module => !this.recipe || recipeSupportsModule(this.recipe, module))
                .map(module => module.name)
        )
    }

    /** Filters this entity can accept (only splitters, inserters and logistic chests) */
    public get acceptedFilters(): string[] {
        if (this.filterSlots === 0) return []

        return Object.keys(FD.items)
            .map(k => FD.items[k])
            .map(item => item.name)
    }

    /** List of all modules. Slots that are undefined don't have a populated module. */
    public get modules(): (string | undefined)[] {
        const items = this.m_rawEntity.items
        const out = Array.from<string | undefined>({ length: this.moduleSlots })
        if (!items) return out
        if (!Array.isArray(items)) {
            throw new Error('Old format for items!')
        }
        const inventory = getModuleInventoryIndex(this.entityData)
        for (const item of items) {
            if (item.items.in_inventory) {
                for (const inv of item.items.in_inventory) {
                    if (inv.inventory === inventory) {
                        out[inv.stack] = item.id.name
                    }
                }
            }
        }
        return out
    }
    /**
     * Each module slot's quality, slot for slot with `modules`: undefined for an
     * empty slot and for a module the blueprint gives no quality. A separate
     * getter so `modules` stays a list of names for the code that writes it.
     */
    public get moduleQualities(): (string | undefined)[] {
        const items = this.m_rawEntity.items
        const out = Array.from<string | undefined>({ length: this.moduleSlots })
        if (!Array.isArray(items)) return out
        const inventory = getModuleInventoryIndex(this.entityData)
        for (const item of items) {
            for (const inv of item.items.in_inventory ?? []) {
                if (inv.inventory === inventory) {
                    out[inv.stack] = item.id.quality
                }
            }
        }
        return out
    }

    /**
     * The given list can be shorter than the one returned by the getter.
     *
     * Names only, because that is all the module dialog knows. A slot that
     * still holds the module it held keeps that module's quality; the dialog
     * sends every slot back when one changes, so without this a single edit
     * made every module on the entity normal quality.
     */
    public set modules(_modules: (string | undefined)[]) {
        const modules = _modules || []
        const names = this.modules
        const qualities = this.moduleQualities
        this.writeModules(
            modules,
            modules.map((m, i) => (m !== undefined && m === names[i] ? qualities[i] : undefined))
        )
    }

    /** Sets one slot's module and its quality, leaving the other slots alone. */
    public setModule(index: number, name: string | undefined, quality?: string): void {
        const modules = this.modules
        const qualities = this.moduleQualities
        modules[index] = name
        // The game leaves a normal module's quality out.
        qualities[index] = name === undefined || quality === 'normal' ? undefined : quality
        this.writeModules(modules, qualities)
    }

    /**
     * Writes each slot's module and its quality, slot for slot. `set modules`
     * comes through here, and so does `pasteSettings`, which knows the source's
     * qualities and passes them on rather than keeping the target's.
     */
    private writeModules(modules: (string | undefined)[], qualities: (string | undefined)[]): void {
        const names = this.modules
        const current = this.moduleQualities
        if (names.every((m, i) => m === modules[i] && current[i] === qualities[i])) return

        let items = util.duplicate(this.m_rawEntity.items || [])
        if (!Array.isArray(items)) {
            throw new Error('Old format for items!')
        }
        const inventory = getModuleInventoryIndex(this.entityData)
        if (inventory === null) {
            // moduleSlots said this entity takes modules but there is no inventory to
            // put them in, so the two mappings in factorioData disagree
            throw new Error(`${this.name} has module slots but no module inventory`)
        }
        items = items.filter(item => {
            if (item.items.in_inventory) {
                item.items.in_inventory = item.items.in_inventory.filter(
                    inv => inv.inventory !== inventory
                )
                if (item.items.in_inventory.length === 0) {
                    delete item.items.in_inventory
                }
            }
            return Object.keys(item.items).length !== 0
        })

        for (const [i, module] of modules.entries()) {
            if (!module) continue

            // One entry per module and quality, so the same module at two
            // qualities stays two entries.
            const quality = qualities[i]
            let found_module_entry = false
            const inv_entry = { inventory, stack: i }
            for (const item of items) {
                if (item.id.name === module && item.id.quality === quality) {
                    found_module_entry = true

                    if (item.items.in_inventory) {
                        item.items.in_inventory.push(inv_entry)
                    } else {
                        item.items.in_inventory = [inv_entry]
                    }
                }
            }
            if (!found_module_entry) {
                items.push({
                    id: quality === undefined ? { name: module } : { name: module, quality },
                    items: { in_inventory: [inv_entry] },
                })
            }
        }

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'items', items, 'Change modules')
            .onDone(() => this.emit('modules', this.modules))
            .commit()
    }

    /**
     * How many filters the entity can hold, which is a different question from
     * how many slots `filterSlots` draws for it.
     *
     * Every branch here reads the data. The one that cannot - a requester or
     * buffer chest, which declares no `max_logistic_slots` because 2.0 keeps
     * requests in sections that hold as many filters as they like - falls to the
     * game's own limit rather than to a number someone picked.
     *
     * `max_logistic_filter_count` is 1000, and the oracle says it is enforced
     * **per section**: two sections of 1000 on one chest import cleanly, one
     * section of 1001 makes `import_stack` return -1 and refuses the entire
     * blueprint string - not the extra filters, the whole string, the same
     * failure shape as the index-0 section in #91. The editor writes section 0
     * and stops (see `logisticChestFilters`), so per section is per chest here.
     * Captured in `tools/oracle/fixtures/filter-count-cap.json`.
     */
    public get maxFilters(): number {
        if (this.type === 'splitter') return 1
        const ed = this.entityData
        if (
            (isInserter(ed) || isLoader(ed) || isMiningDrill(ed)) &&
            ed.filter_count !== undefined
        ) {
            return ed.filter_count
        }
        if ((isLogisticContainer(ed) || isRoboport(ed)) && ed.max_logistic_slots !== undefined) {
            return ed.max_logistic_slots
        }
        if (
            isLogisticContainer(ed) &&
            (ed.logistic_mode === 'requester' || ed.logistic_mode === 'buffer')
        ) {
            return FD.utilityConstants.max_logistic_filter_count
        }
        if (takesRequests(this.logisticMode)) return FD.utilityConstants.max_logistic_filter_count
        return 0
    }

    /** Rows of filter slots drawn for a chest whose capacity the data does not state. */
    private static readonly LOGISTIC_FILTER_ROWS = 3

    /**
     * Count of filter slots to draw.
     *
     * The same as `maxFilters` for everything except the two chests that have no
     * declared limit, where drawing the real one would mean a grid of 1000.
     *
     * Those get `LOGISTIC_FILTER_ROWS` rows of `logistic_slots_per_row`, which is
     * the width the game itself lays logistic slots out at. Only the width is
     * read from the data: no prototype states a row count for the game's own
     * section GUI, and a 2.0 section holds as many filters as it likes, so there
     * is no number to find - three rows is a deliberate UI choice (issue #93),
     * landing on the same 30 the earlier guess happened to pick.
     *
     * The `reduce` raises that floor to fit whatever the blueprint arrived
     * holding, so a chest carrying a filter at index 40 draws 40 slots rather
     * than silently hiding one.
     *
     * Nothing that decides what gets *written* should read this; read
     * `maxFilters` instead.
     */
    public get filterSlots(): number {
        if (
            this.name === 'buffer-chest' ||
            this.name === 'requester-chest' ||
            takesRequests(this.logisticMode)
        ) {
            return this.requestSlots
        }
        return this.maxFilters
    }

    /**
     * Slots to draw for a chest's requests, `filterSlots` above without the
     * question of whether the chest takes any now. An infinity chest's dialog
     * draws its grid once and shows it when the mode does, so the requests it
     * has saved count too (#611).
     *
     * Capped at the game's own 1000 slots. The index comes straight out of the
     * blueprint, and the dialog builds a slot for every number up to it, so an
     * absurd one would hang the page.
     */
    public get requestSlots(): number {
        const { max_logistic_filter_count, logistic_slots_per_row } = FD.utilityConstants
        const saved = this.m_rawEntity.saved_request_filters?.sections?.[0]?.filters
        return [...this.logisticChestFilters, ...(Array.isArray(saved) ? saved : [])].reduce(
            (max, { index }) =>
                Number.isInteger(index)
                    ? Math.max(max, Math.min(index, max_logistic_filter_count))
                    : max,
            Entity.LOGISTIC_FILTER_ROWS * logistic_slots_per_row
        )
    }

    /** List of all filter(s) for splitters, inserters and logistic chests */
    public get filters(): IFilter[] | undefined {
        switch (this.name) {
            case 'splitter':
            case 'fast-splitter':
            case 'express-splitter':
            case 'turbo-splitter': {
                return this.splitterFilter
            }
            case 'burner-inserter':
            case 'inserter':
            case 'long-handed-inserter':
            case 'fast-inserter':
            case 'bulk-inserter':
            case 'stack-inserter': {
                return this.inserterFilters
            }
            case 'storage-chest':
            case 'requester-chest':
            case 'buffer-chest':
                return this.logisticChestFilters
            case 'infinity-chest':
                return this.infinityChestFilters
            case 'infinity-pipe':
                return this.infinityPipeFilters
            default: {
                return undefined
            }
        }
    }
    public set filters(list: IFilterSlot[] | undefined) {
        // Drops the empty slots the dialog sends, and only those - a slot with
        // no name but a quality or comparator is a filter (issue #493).
        const FILTERS =
            list === undefined || list.length === 0 ? undefined : list.filter(isSetFilter)
        switch (this.name) {
            case 'splitter':
            case 'fast-splitter':
            case 'express-splitter':
            case 'turbo-splitter': {
                this.splitterFilter = FILTERS
                return
            }
            case 'burner-inserter':
            case 'inserter':
            case 'long-handed-inserter':
            case 'fast-inserter':
            case 'bulk-inserter':
            case 'stack-inserter': {
                this.inserterFilters = FILTERS
                return
            }
            case 'storage-chest':
            case 'requester-chest':
            case 'buffer-chest': {
                this.logisticChestFilters = FILTERS
            }
        }
    }

    /** Splitter input priority */
    public get splitterInputPriority(): FilterPriority | undefined {
        return this.m_rawEntity.input_priority
    }
    public set splitterInputPriority(priority: FilterPriority | undefined) {
        if (this.m_rawEntity.input_priority === priority) return

        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'input_priority',
                priority,
                'Change splitter input priority'
            )
            .onDone(() => this.emit('splitterInputPriority', this.splitterInputPriority))
            .commit()
    }

    /** Splitter output priority */
    public get splitterOutputPriority(): FilterPriority | undefined {
        return this.m_rawEntity.output_priority
    }
    public set splitterOutputPriority(priority: FilterPriority | undefined) {
        if (this.m_rawEntity.output_priority === priority) return

        this.m_BP.history.transaction(undefined, () => {
            this.m_BP.history
                .updateValue(
                    this.m_rawEntity,
                    'output_priority',
                    priority,
                    'Change splitter output priority'
                )
                .onDone(() => this.emit('splitterOutputPriority', this.splitterOutputPriority))
                .commit()

            if (priority === undefined) {
                this.filters = undefined
            }
        })
    }

    /** Splitter filter */
    private get splitterFilter(): IFilter[] {
        if (!this.m_rawEntity.filter) return []
        if (typeof this.m_rawEntity.filter === 'string') {
            throw new Error('pre 2.0 format!')
        }
        const { name, quality, comparator } = this.m_rawEntity.filter
        if (name) {
            // Quality and comparator only when present, so a filter without them
            // reads as before. The comparator is read back with the quality
            // because a paste goes through this getter, and a quality that
            // arrives without its comparator is a shape Factorio refuses (#497).
            return [
                {
                    index: 1,
                    name,
                    ...(quality === undefined ? {} : { quality }),
                    ...(comparator === undefined ? {} : { comparator }),
                },
            ]
        }
        return []
    }
    private set splitterFilter(filters: IFilter[] | undefined) {
        const held = this.m_rawEntity.filter
        if (typeof held === 'string') {
            throw new Error('pre 2.0 format!')
        }
        const incoming = filters?.[0]
        const filter = incoming?.name

        /*
            The splitter dialog sends its slot back as index, name and count,
            with no quality or comparator, because it cannot show them. A pick
            of the item the filter already holds keeps the held quality and
            comparator, the rule `inserterFilters` and `logisticChestFilters`
            follow (issue #549). What the incoming filter carries still wins.
            A spread rather than `??` on purpose: an own `quality: undefined`
            clears the held one, which a later "any quality" choice needs (#503).
        */
        const merged =
            filter !== undefined && held?.name === filter
                ? { ...held, ...incoming, index: 1 }
                : incoming

        // used to write { name: undefined } when clearing, which serialized as an
        // empty filter object rather than as no filter at all. Quality and
        // comparator go with the name, the shape the getter reads back, so a
        // pasted filter keeps them. Built field by field, because the slot also
        // carries `index` and `count`, and SplitterFilter in the schema takes
        // no other keys.
        //
        // A quality never goes out alone; see `pairQuality`.
        const { quality, comparator } = merged === undefined ? {} : pairQuality(merged)
        const f: SplitterFilter | undefined =
            filter === undefined
                ? undefined
                : {
                      name: filter,
                      ...(quality === undefined ? {} : { quality }),
                      ...(comparator === undefined ? {} : { comparator }),
                  }

        // This compared the raw filter, an object since load turns a pre 2.0
        // string into `{ name }`, with the incoming name, a string. So it only
        // held when both were undefined, and an unchanged write still added an
        // undo step.
        if (f === undefined || held === undefined) {
            if (f === held) return
        } else if (util.areObjectsEquivalent(f, held)) {
            return
        }

        this.m_BP.history.transaction(undefined, () => {
            this.m_BP.history
                .updateValue(this.m_rawEntity, 'filter', f, 'Change splitter filter')
                .onDone(() => this.emit('splitterFilter'))
                .onDone(() => this.emit('filters'))
                .commit()

            if (filter !== undefined) {
                if (this.splitterOutputPriority === undefined) {
                    this.splitterOutputPriority = 'left'
                }
            }
        })
    }

    public get filterMode(): FilterMode {
        return this.m_rawEntity.filter_mode === 'blacklist' ? 'blacklist' : 'whitelist'
    }

    public set filterMode(filterMode: FilterMode) {
        const mode = filterMode === 'blacklist' ? 'blacklist' : undefined

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'filter_mode', mode, 'Change filter mode')
            .onDone(() => this.emit('filterMode', this.filterMode))
            .commit()
    }

    /** Inserter filter */
    private get inserterFilters(): IFilter[] | undefined {
        return this.m_rawEntity.filters
    }
    private set inserterFilters(_filters: IFilter[] | undefined) {
        if (_filters === undefined && this.m_rawEntity.filters === undefined) return

        /*
            The filter dialog sends every slot back when one changes, with its
            index, name and count and nothing else - bar a quality-only slot,
            which carries its own quality and comparator (issue #493). A slot
            still holding the same item keeps the quality and comparator the
            dialog cannot show, the same rule `logisticChestFilters` follows:
            what the incoming filter carries still wins.
        */
        const held = this.m_rawEntity.filters ?? []
        const filters = _filters?.map(f => {
            const before = held.find(h => h.index === f.index && h.name === f.name)
            return pairQuality({ ...before, ...f })
        })
        if (util.areArraysEquivalent(filters, this.m_rawEntity.filters)) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'filters', filters, 'Change inserter filter')
            .onDone(() => this.emit('inserterFilters'))
            .onDone(() => this.emit('filters'))
            .commit()
    }

    /**
     * The filters an entity's dialog edits. Those are its `filters`, except on
     * an infinity chest: there `filters` are the items it makes, which have no
     * dialog, and the slots are its logistic requests (#611).
     */
    public get dialogFilters(): IFilter[] | undefined {
        if (this.type !== 'infinity-container') return this.filters
        return takesRequests(this.logisticMode) ? this.logisticChestFilters : []
    }
    public set dialogFilters(list: IFilterSlot[] | undefined) {
        if (this.type !== 'infinity-container') {
            this.filters = list
        } else if (takesRequests(this.logisticMode)) {
            this.logisticChestFilters = list?.filter(isSetFilter)
        }
    }

    /** An infinity chest's logistic mode, or undefined for none (#611) */
    public get logisticMode(): LogisticMode | undefined {
        return this.m_rawEntity.override_logistic_mode
    }
    public set logisticMode(mode: LogisticMode | undefined) {
        if (this.logisticMode === mode) return
        this.writeLogisticFields(switchLogisticMode(this.m_rawEntity, mode))
    }

    private writeLogisticFields(fields: LogisticFields): void {
        const write = <K extends keyof LogisticFields>(key: K): void => {
            if (sameSetting(this.m_rawEntity[key], fields[key])) return
            // Each write reports, as an undo replays them in the other order.
            this.m_BP.history
                .updateValue<IEntity, K>(
                    this.m_rawEntity,
                    key,
                    fields[key] as IEntity[K],
                    'Change logistic mode'
                )
                .onDone(() => this.emit('logisticMode', this.logisticMode))
                .onDone(() => this.emit('filters'))
                .onDone(() => this.emit('requestFromBufferChest'))
                .commit()
        }
        this.m_BP.history.transaction('Change logistic mode', () => {
            write('override_logistic_mode')
            write('request_filters')
            write('saved_request_filters')
            write('saved_request_from_buffers')
            write('saved_storage_filters')
        })
    }

    /** Logistic chest filters */
    private get logisticChestFilters(): IFilter[] {
        if (!this.m_rawEntity.request_filters) return []
        if (Array.isArray(this.m_rawEntity.request_filters)) {
            throw new Error('pre 2.0 format!')
        }
        const sections = this.m_rawEntity.request_filters.sections
        if (!sections || !sections[0] || !sections[0].filters) return []

        const out: IFilter[] = []
        for (const filter of sections[0].filters) {
            if (!filter.name) continue
            out.push({
                index: filter.index,
                name: filter.name,
                count: filter.count,
                // Carried rather than dropped since #88. Listed one by one on
                // purpose: a LogisticFilter also holds `type`,
                // `minimum_delivery_count` and `import_from`, which nothing
                // reads, and spreading the raw filter would put them into the
                // model as though something did.
                quality: filter.quality,
                comparator: filter.comparator,
                max_count: filter.max_count,
            })
        }
        return out
    }
    private set logisticChestFilters(filters: IFilter[] | undefined) {
        const current = this.m_rawEntity.request_filters
        if (Array.isArray(current)) {
            throw new Error('pre 2.0 format!')
        }

        /*
            The getter answers [] for a chest with no filters, so the incoming
            undefined - which is what `set filters` sends for an empty list -
            has to become one too before the comparison. areArraysEquivalent
            answers false for two undefineds rather than true.
        */
        const wanted = filters ?? []
        if (util.areArraysEquivalent(wanted, this.logisticChestFilters)) return

        /*
            This writes the whole request_filters object, so everything it does
            not own has to be carried across rather than rebuilt. Measured over
            the corpus, that is not hypothetical: 433 of these objects carry
            request_from_buffers (which has a setter of its own writing to the
            same field), 54 carry trash_not_requested (which has no reader at
            all, so nothing would notice it going), and 14 hold a second section
            - invisible to the model either way, since the getter reads section 0
            and stops. Only that section's filter list is this setter's to
            replace.
        */
        const next: LogisticSections = current === undefined ? {} : util.duplicate(current)
        const sections = next.sections ?? []
        // Every section in the corpus is numbered from 1, so that is what a
        // chest that had none gets. Note the pre-2.0 migration in Blueprint.ts
        // writes 0 instead; that path is pinned by its own tests, left alone.
        const first: LogisticSection = sections[0] ?? { index: 1 }
        const held = first.filters ?? []

        first.filters =
            wanted.length === 0
                ? undefined
                : wanted.map(f => {
                      /*
                          Two layers, and the order is the point.

                          `before` is the filter this slot already held, kept
                          when the slot still holds the same item. That is what
                          stops a caller writing a partial filter - the chest
                          editor rebuilding the whole list to change one slot,
                          say - from stripping fields it never meant to touch.

                          `f` goes on top, so anything the incoming filter
                          actually carries wins. Since #88 that includes quality
                          and comparator, which means preservation can no longer
                          make them unchangeable: a caller that knows the value
                          sets it, one that does not leaves it alone.

                          A LogisticFilter can also hold `type`,
                          `minimum_delivery_count` and `import_from`, none of
                          which IFilter models. Those survive only through
                          `before`, which is why it is a spread of the raw
                          filter rather than a rebuild.
                      */
                      const before = held.find(h => h.index === f.index && h.name === f.name)
                      return pairQuality({
                          ...before,
                          ...f,
                          index: f.index,
                          name: f.name,
                          count: f.count ?? before?.count ?? 1,
                      })
                  })

        next.sections = [first, ...sections.slice(1)]

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'request_filters', next, 'Change chest filter')
            .onDone(() => this.emit('logisticChestFilters'))
            .onDone(() => this.emit('filters'))
            .commit()
    }

    private get infinityChestFilters(): IFilter[] | undefined {
        if (!this.m_rawEntity.infinity_settings) return []
        return this.m_rawEntity.infinity_settings.filters
    }

    private get infinityPipeFilters(): IFilter[] {
        const name = this.m_rawEntity.infinity_settings?.name
        if (name === undefined) return []
        return [{ name, index: 1 }]
    }

    /** Requester chest - request from buffer chest */
    public get requestFromBufferChest(): boolean {
        if (
            this.m_rawEntity.request_from_buffers ||
            Array.isArray(this.m_rawEntity.request_filters)
        ) {
            throw new Error('pre 2.0 format!')
        }
        return this.m_rawEntity.request_filters?.request_from_buffers ?? false
    }
    public set requestFromBufferChest(request: boolean) {
        if (this.requestFromBufferChest === request) return

        const current = this.m_rawEntity.request_filters
        if (Array.isArray(current)) {
            throw new Error('pre 2.0 format!')
        }
        /*
            The undefined case is handled before the copy rather than after it.
            `util.duplicate` is JSON.parse(JSON.stringify(x)), and on undefined
            that is JSON.parse("undefined"), which throws - so the `|| {}` this
            used to fall back on never ran. A chest with no request_filters at
            all is exactly what pasteSettings hands it: the filter write above
            creates nothing when the source has no filters, and this line is the
            next one (issue #64).
        */
        const obj: LogisticSections = current === undefined ? {} : util.duplicate(current)
        obj.request_from_buffers = request

        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'request_filters',
                obj,
                'Change request from buffer chest'
            )
            .onDone(() => this.emit('requestFromBufferChest'))
            .commit()
    }

    public get inserterStackSize(): null | number {
        if (this.m_rawEntity.override_stack_size) return this.m_rawEntity.override_stack_size
        if (isInserter(this.entityData)) {
            if (this.entityData.bulk) {
                return 12
            } else {
                return 3
            }
        }
        return null
    }

    /**
     * The hand size override exactly as the blueprint carries it: undefined
     * when the inserter has none, which `inserterStackSize` above hides behind
     * its fallback. Setting undefined deletes the field rather than writing a
     * value, so a cleared override exports the same as one never set (#339).
     */
    public get inserterStackSizeOverride(): number | undefined {
        return this.m_rawEntity.override_stack_size
    }

    public set inserterStackSizeOverride(size: number | undefined) {
        if (this.m_rawEntity.override_stack_size === size) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'override_stack_size', size, 'Change stack size')
            .onDone(() => this.emit('inserterStackSize'))
            .commit()
    }

    /*
        The largest hand the game can give this inserter with every technology
        researched, or undefined for an entity that is not an inserter. The
        technologies are not in data.json, so their totals are written here,
        read from factorio-data 2.0.77's technology.lua:

        - Every inserter starts at 1.
        - `inserter-stack-size-bonus` adds 1 each in inserter-capacity-bonus-2
          and -7, and Space Age's transport-belt-capacity-2 adds a third: 4.
        - `bulk-inserter-capacity-bonus` adds 1 in the bulk-inserter technology
          and 1, 1, 1, 1, 2, 2, 2 in inserter-capacity-bonus-1 to -7: 12.
        - The prototype's own `stack_size_bonus` goes on top, which only the
          stack inserter has (4): 16.
    */
    public get inserterStackSizeLimit(): number | undefined {
        if (!isInserter(this.entityData)) return undefined
        return (this.entityData.bulk ? 12 : 4) + (this.entityData.stack_size_bonus ?? 0)
    }

    public get constantCombinatorFilters(): string[] {
        return (this.m_rawEntity.control_behavior?.sections?.sections || [])
            .flatMap(f => f.filters ?? [])
            .map(f => f?.name)
            .filter(name => name !== undefined)
    }

    public get combinatorConditions():
        | {
              first_signal?: ISignal
              second_signal?: ISignal
              output_signal?: ISignal
          }
        | undefined {
        if (this.type === 'decider-combinator') {
            const decider_conditions = this.m_rawEntity.control_behavior?.decider_conditions
            return {
                first_signal: decider_conditions?.conditions?.[0]?.first_signal,
                second_signal: decider_conditions?.conditions?.[0]?.second_signal,
                output_signal: decider_conditions?.outputs?.[0]?.signal,
            }
        }
        if (this.type === 'arithmetic-combinator') {
            const arithmetic_conditions = this.m_rawEntity.control_behavior?.arithmetic_conditions
            return {
                first_signal: arithmetic_conditions?.first_signal,
                second_signal: arithmetic_conditions?.second_signal,
                output_signal: arithmetic_conditions?.output_signal,
            }
        }
        if (
            this.type === 'selector-combinator' &&
            this.m_rawEntity.control_behavior?.index_signal
        ) {
            return {
                first_signal: this.m_rawEntity.control_behavior?.index_signal,
            }
        }
    }

    public get generateConnector(): boolean {
        return this.hasConnections || this.connectToLogisticNetwork
    }

    private get connectToLogisticNetwork(): boolean {
        return !!this.m_rawEntity.control_behavior?.connect_to_logistic_network
    }

    private get hasConnections(): boolean {
        return this.m_BP.wireConnections.getEntityConnections(this.entityNumber).length > 0
    }

    /**
     * The entity's colour. Locomotives, train stops and lamps each carry one.
     *
     * Factorio's own settings copy carries it between two train stops and
     * between two locomotives (`tools/oracle/fixtures/copy-settings.json`), which
     * is what `pasteSettings` uses this setter for.
     */
    public get color(): ColorWithAlpha | undefined {
        return this.m_rawEntity.color
    }

    public set color(color: ColorWithAlpha | undefined) {
        if (sameSetting(this.m_rawEntity.color, color)) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'color', copySetting(color), 'Change color')
            .onDone(() => this.emit('color'))
            .commit()
    }

    /**
     * The schedule this locomotive is on, or undefined for one on none.
     *
     * The odd one out among the accessors here: it is not a field of
     * `m_rawEntity` at all. A schedule lives on the blueprint, as an entry in a
     * top-level `schedules` list naming the locomotives that share it, so this
     * reads and writes through `Blueprint` rather than through the raw entity.
     * That is why there is no `sameSetting` check and no `emit` here -
     * `setSchedule` owns the history entry, and emits `schedule` on this entity
     * from it, so a paste, an undo and a redo all refresh the info panel.
     *
     * Undefined is a real value to write, not a no-op: Factorio's own copy from a
     * locomotive with no schedule **clears** the target's
     * (`tools/oracle/fixtures/copy-settings-schedule.json`).
     */
    public get schedule(): ScheduleData | undefined {
        return this.m_BP.getSchedule(this.entityNumber)
    }

    public set schedule(schedule: ScheduleData | undefined) {
        this.m_BP.setSchedule(this.entityNumber, schedule)
    }

    /** The same field as `color`, under the name the sprite builder reads it by. */
    public get trainStopColor(): ColorWithAlpha | undefined {
        return this.color
    }

    /** Entity Train Stop Station name */
    public get station(): string | undefined {
        return this.m_rawEntity.station
    }

    public set station(station: string | undefined) {
        if (this.m_rawEntity.station === station) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'station', station, 'Change station name')
            .onDone(() => this.emit('station'))
            .commit()
    }

    /** Entity Train Stop Trains Limit */
    public get manualTrainsLimit(): number | undefined {
        return this.m_rawEntity.manual_trains_limit
    }

    public set manualTrainsLimit(limit: number | undefined) {
        if (this.m_rawEntity.manual_trains_limit === limit) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'manual_trains_limit', limit, 'Change trains limit')
            .onDone(() => this.emit('manualTrainsLimit'))
            .commit()
    }

    /** Programmable speaker volume, playback mode and polyphony */
    public get speakerParameters(): IEntity['parameters'] {
        return this.m_rawEntity.parameters
    }

    public set speakerParameters(parameters: IEntity['parameters']) {
        if (sameSetting(this.m_rawEntity.parameters, parameters)) return

        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'parameters',
                copySetting(parameters),
                'Change speaker parameters'
            )
            .onDone(() => this.emit('speakerParameters'))
            .commit()
    }

    /** Programmable speaker alert message, icon and where it shows */
    public get speakerAlertParameters(): IEntity['alert_parameters'] {
        return this.m_rawEntity.alert_parameters
    }

    public set speakerAlertParameters(parameters: IEntity['alert_parameters']) {
        if (sameSetting(this.m_rawEntity.alert_parameters, parameters)) return

        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'alert_parameters',
                copySetting(parameters),
                'Change speaker alert parameters'
            )
            .onDone(() => this.emit('speakerAlertParameters'))
            .commit()
    }

    /**
     * How much of a chest's inventory is blocked off, the red X limiter.
     *
     * A cargo wagon says the same thing under `inventory`, not here - see
     * `wagonInventory`. Two shapes for the two kinds of container, which is why
     * this is not one accessor.
     */
    public get inventoryBar(): number | undefined {
        return this.m_rawEntity.bar
    }

    public set inventoryBar(bar: number | undefined) {
        if (this.m_rawEntity.bar === bar) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'bar', bar, 'Change inventory limit')
            .onDone(() => this.emit('inventoryBar'))
            .commit()
    }

    /** A cargo wagon's inventory limit and slot filters, which it nests together */
    public get wagonInventory(): IEntity['inventory'] {
        return this.m_rawEntity.inventory
    }

    public set wagonInventory(inventory: IEntity['inventory']) {
        if (sameSetting(this.m_rawEntity.inventory, inventory)) return

        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'inventory',
                copySetting(inventory),
                'Change wagon inventory'
            )
            .onDone(() => this.emit('wagonInventory'))
            .commit()
    }

    /**
     * Whether a rocket silo launches on its own once the rocket is full.
     *
     * Pre-2.0 this was `auto_launch`; the field the editor writes is the 2.0
     * name. A probe that set the old one reported `LuaEntity doesn't contain key
     * auto_launch` and looked like the feature had gone - it was renamed
     * (`tools/oracle/fixtures/copy-settings.json`).
     */
    public get launchToOrbitAutomatically(): boolean | undefined {
        return this.m_rawEntity.launch_to_orbit_automatically
    }

    public set launchToOrbitAutomatically(launch: boolean | undefined) {
        if (this.m_rawEntity.launch_to_orbit_automatically === launch) return

        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'launch_to_orbit_automatically',
                launch,
                'Change automatic launch'
            )
            .onDone(() => this.emit('launchToOrbitAutomatically'))
            .commit()
    }

    /** The silo's transitional request setting, which the game copies alongside the launch flag */
    public get useTransitionalRequests(): boolean | undefined {
        return this.m_rawEntity.use_transitional_requests
    }

    public set useTransitionalRequests(use: boolean | undefined) {
        if (this.m_rawEntity.use_transitional_requests === use) return

        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'use_transitional_requests',
                use,
                'Change transitional requests'
            )
            .onDone(() => this.emit('useTransitionalRequests'))
            .commit()
    }

    public get selectorCombinatorSelectMax(): boolean {
        if (this.type !== 'selector-combinator') return false
        if (this.m_rawEntity.control_behavior?.operation === 'select') {
            const select_max = this.m_rawEntity.control_behavior?.select_max
            return select_max === undefined ? true : select_max
        }
        return false
    }

    public get operator():
        | undefined
        | ComparatorString
        | ArithmeticOperation
        | SelectorCombinatorOperation {
        if (this.type === 'decider-combinator') {
            return (
                this.m_rawEntity.control_behavior?.decider_conditions?.conditions?.[0].comparator ||
                '<'
            )
        }
        if (this.type === 'arithmetic-combinator') {
            return this.m_rawEntity.control_behavior?.arithmetic_conditions?.operation || '*'
        }
        if (this.type === 'selector-combinator') {
            return this.m_rawEntity.control_behavior?.operation || 'select'
        }
        return undefined
    }

    private get possibleRotations(): number[] {
        return getPossibleRotations(
            this.entityData,
            this.assemblerHasFluidInputs || this.assemblerHasFluidOutputs
        )
    }

    private get canBeRotated(): boolean {
        return (
            this.possibleRotations.length !== 0 &&
            !this.m_BP.entityPositionGrid.sharesCell({
                x: this.position.x,
                y: this.position.y,
                w: this.size.x,
                h: this.size.y,
            })
        )
    }

    /** Puts the entity where `placement` says, with no history or redraw of its own. */
    public place(placement: Placement): void {
        const raw = this.m_rawEntity
        raw.position = { ...placement.position }
        // Fields keep their order, so that undo gives back the same export string.
        for (const key of PLACEMENT_KEYS) {
            if (key in raw || key in placement) Object.assign(raw, { [key]: placement[key] })
        }
    }

    public get placement(): Placement {
        const raw = this.m_rawEntity
        const placement: Placement = { position: { ...raw.position } }
        for (const key of PLACEMENT_KEYS) {
            if (raw[key] !== undefined) Object.assign(placement, { [key]: raw[key] })
        }
        return placement
    }

    public getRotatedCopy(ccw = false): Entity {
        const position = ccw
            ? { x: this.m_rawEntity.position.y, y: -this.m_rawEntity.position.x }
            : { x: -this.m_rawEntity.position.y, y: this.m_rawEntity.position.x }
        const direction = this.turnedDirection((this.direction + (ccw ? 12 : 4)) % 16)
        const updatedRawEntity: IEntity = { ...this.m_rawEntity, position, direction }
        if (direction === 0) delete updatedRawEntity.direction
        if (this.orientation !== undefined) {
            updatedRawEntity.orientation = wrapTurn(this.orientation + (ccw ? -0.25 : 0.25))
        }

        return new Entity(updatedRawEntity, this.m_BP)
    }

    /** The direction that the game's own blueprint would hold after a turn. */
    private turnedDirection(direction: number): number {
        if (TURNS_WITHOUT_FLUID.has(this.type)) return direction
        // A train from the game has only an `orientation`.
        if (this.orientation !== undefined) return 0
        const eightWays = this.entityData.flags?.includes('building-direction-8-way')
        if (LOSES_DIRECTION.has(this.type) && !eightWays) return 0
        const straight = this.type === 'legacy-straight-rail' && direction % 4 === 0
        if (straight || SAME_BOTH_ENDS.has(this.type)) return direction % 8
        return this.constrainDirection(direction)
    }

    private constrainDirection(direction: number): number {
        const pr = this.possibleRotations
        const canRotate = pr.length !== 0

        if (canRotate) {
            if (!pr.includes(direction)) {
                if (direction === 8 && pr.includes(0)) {
                    return 0
                } else if (direction === 12 && pr.includes(4)) {
                    return 4
                } else {
                    return this.direction
                }
            }
        } else {
            return 0
        }
        return direction
    }

    private changePriority(priority?: FilterPriority): FilterPriority | undefined {
        if (priority === 'left') return 'right'
        else if (priority === 'right') return 'left'
        return priority
    }

    public getFlippedCopy(vertical: boolean): Entity {
        const non_flip_entities: EntityWithOwnerPrototype['type'][] = [
            'train-stop',
            'rail-chain-signal',
            'rail-signal',
        ]

        if (non_flip_entities.includes(this.type))
            throw new IllegalFlipError(`${this.name} cannot be flipped`)

        const axisDir = vertical ? 12 : 8
        // A two-direction tank's diagonal pipe connections swap on either flip.
        const direction = this.turnedDirection(
            this.type === 'storage-tank' &&
                (this.entityData as StorageTankPrototype).two_direction_only
                ? (this.direction + 4) % 8
                : (axisDir * 2 - this.direction + (HANDED_RAILS.has(this.type) ? 2 : 0)) % 16
        )

        const position = vertical
            ? { x: this.m_rawEntity.position.x, y: -this.m_rawEntity.position.y }
            : { x: -this.m_rawEntity.position.x, y: this.m_rawEntity.position.y }
        const updatedRawEntity: IEntity = {
            ...this.m_rawEntity,
            direction,
            position,
            input_priority: this.changePriority(this.m_rawEntity.input_priority),
            output_priority: this.changePriority(this.m_rawEntity.output_priority),
        }
        if (direction === 0) delete updatedRawEntity.direction
        // A flip toggles `mirror` where the prototype uses it and clears it
        // everywhere else; see usesMirroring.
        if (usesMirroring(this.entityData) && !this.mirror) updatedRawEntity.mirror = true
        else delete updatedRawEntity.mirror
        // A plain mirror, front and back not swapped. Read out of the game's
        // EntityToBeBuiltSettings::prepare, the same in 2.0.77 and 2.1.28.
        if (this.orientation !== undefined) {
            updatedRawEntity.orientation = wrapTurn((vertical ? 0.5 : 1) - this.orientation)
        }

        return new Entity(updatedRawEntity, this.m_BP)
    }

    private rotateDir(ccw: boolean): number {
        if (!this.canBeRotated) return this.direction
        const pr = this.possibleRotations
        // The prototype's own size: a train on a diagonal covers a square, and
        // still has to turn by half to stay on its rail.
        const size = getEntitySize(this.entityData)
        return pr[
            (pr.indexOf(this.direction) +
                (size.x !== size.y || this.type === 'underground-belt' ? 2 : 1) * (ccw ? 3 : 1)) %
                pr.length
        ]
    }

    public rotate(ccw = false, rotateOpposingUB = false): void {
        const newDir = this.rotateDir(ccw)

        if (newDir === this.direction) return

        this.m_BP.history.transaction('Rotate entity', () => {
            if (this.type === 'underground-belt' || this.type === 'loader') {
                // getUndergroundPartner, not getOpposingEntity: the first
                // same-facing belt can be another input, which is no partner.
                // A loader has none, as before, when it had no reach to search.
                if (rotateOpposingUB) {
                    this.m_BP.entityPositionGrid
                        .getUndergroundPartner(
                            this.name,
                            this.position,
                            this.direction,
                            this.undergroundSearchDirection
                        )
                        ?.rotate()
                }

                this.directionType = this.effectiveDirectionType === 'input' ? 'output' : 'input'
            }

            const turned = (newDir - this.direction) / 16
            this.direction = newDir
            this.turnOrientation(turned)
        })
    }

    /**
     * Rolling stock from a blueprint draws by `orientation`, not `direction`
     * (#520), so a rotate has to turn both or the drawing and the export stay
     * where they were. Its own action, emitting `direction` itself, because on
     * do and redo a transaction applies its actions in order: the `direction`
     * action redraws first, while the old orientation is still set, so without
     * this emit R would show no change. Undo runs them in reverse, restoring
     * the orientation before the `direction` action redraws, so there the emit
     * only repeats a redraw.
     */
    private turnOrientation(turns: number): void {
        const orientation = this.m_rawEntity.orientation
        if (orientation === undefined) return
        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'orientation',
                wrapTurn(orientation + turns),
                'Change orientation'
            )
            .onDone(() => this.emit('direction'))
            .commit()
    }

    /**
     * Turns the entity where it stands to face the way something pasted or
     * painted onto it does. A loaded train is drawn and exported by its
     * `orientation`, so writing `direction` alone would change nothing.
     */
    public turnTo(direction: number, orientation?: number): void {
        if (isRollingStock(this.entityData)) {
            // Left without an orientation when neither has one, as the editor places it.
            const oriented = orientation !== undefined || this.orientation !== undefined
            const heading = oriented ? rollingStockHeading(orientation, direction) : undefined
            this.relocate(this.position, direction, heading)
        } else {
            this.direction = direction
        }
    }

    /**
     * What a logistic chest's filters are for, or undefined for anything without
     * them. All logistic chests share one type, so the type cannot tell.
     */
    private get chestFilterKind(): 'storage' | 'request' | undefined {
        const ed = this.entityData
        if (!isLogisticContainer(ed)) return undefined
        if (ed.logistic_mode === 'storage') return 'storage'
        return ed.logistic_mode === 'requester' || ed.logistic_mode === 'buffer'
            ? 'request'
            : undefined
    }

    public canPasteSettings(sourceEntity: Entity): boolean {
        if (sourceEntity === this) return false
        if (sourceEntity.type === this.type) return true
        // The game leaves a storage chest alone here (#707).
        if (this.chestFilterKind === 'storage') return false
        return CROSS_TYPE_PASTE.get(sourceEntity.type)?.has(this.type) ?? false
    }

    /**
     * The requests Factorio writes onto a logistic chest when a crafting
     * machine's settings are copied onto it: thirty seconds of production of
     * each **item** ingredient, floored.
     *
     * Measured, not derived - #94 recorded
     * `min(amount, ceil(amount * speed / energy_required))`, which is a different
     * rule and gives different numbers. What the game does
     * (`tools/oracle/fixtures/copy-settings-cross-type.json`):
     *
     * | machine | recipe | ingredient | requested |
     * | --- | --- | --- | --- |
     * | assembling-machine-1 (0.5) | electronic-circuit (0.5s) | iron-plate x1 | 30 |
     * | assembling-machine-2 (0.75) | electronic-circuit | iron-plate x1 | 45 |
     * | assembling-machine-2 | processing-unit (10s) | advanced-circuit x2 | 4 |
     * | assembling-machine-3 (1.25) | processing-unit | advanced-circuit x2 | 7 |
     *
     * 4 and 7 come from 4.5 and 7.5, so it floors rather than rounds. Modules
     * count: the same machine with two speed modules asked for 62 where its base
     * rate says 63, which is float error in the game's own arithmetic and comes
     * out the same here because the multiplication happens in the same order.
     *
     * Fluid ingredients are dropped - a chest cannot request one, and the game
     * leaves them out rather than requesting zero.
     */
    private get recipeIngredientRequests(): IFilter[] {
        const recipe = this.recipe === undefined ? undefined : FD.recipes[this.recipe]
        if (recipe === undefined) return []

        const time = recipe.energy_required ?? DEFAULT_CRAFTING_TIME
        const speed = this.effectiveCraftingSpeed

        return recipeIngredients(recipe)
            .filter(ingredient => ingredient.type !== 'fluid')
            .map((ingredient, i) => ({
                index: i + 1,
                name: ingredient.name,
                count: Math.floor((REQUEST_SECONDS * ingredient.amount * speed) / time),
                // The recipe's own quality, `normal` written out like any other
                // (tools/oracle/fixtures/filter-quality.json).
                quality: this.recipeQuality ?? 'normal',
                comparator: '=',
            }))
    }

    /** Crafting speed including whatever modules are in the machine, as the game counts it */
    private get effectiveCraftingSpeed(): number {
        const ed = this.entityData
        const base = isCraftingMachine(ed) ? ed.crafting_speed : 1
        const bonus = this.modules.reduce((sum, name) => {
            if (name === undefined) return sum
            const item = FD.items[name]
            if (item === undefined || !isModule(item)) return sum
            return sum + (item.effect?.speed ?? 0)
        }, 0)
        return base * (1 + bonus)
    }

    /** Paste relevant data from source entity */
    public pasteSettings(sourceEntity: Entity): void {
        if (!this.canPasteSettings(sourceEntity)) return

        this.m_BP.history.transaction('Paste settings to entity', () => {
            // PASTE RECIPE
            let tRecipe = this.recipe
            const aR = this.acceptedRecipes
            if (aR.length > 0 && sourceEntity.acceptedRecipes) {
                tRecipe =
                    sourceEntity.recipe !== undefined && aR.includes(sourceEntity.recipe)
                        ? sourceEntity.recipe
                        : undefined
                // With its quality, even onto a machine already set to that
                // recipe (tools/oracle/fixtures/copy-recipe-quality.json).
                this.setRecipe(tRecipe, sourceEntity.recipeQuality)
            }

            // PASTE DIRECTION (only for type assembling_machine)
            if (
                this.type === 'assembling-machine' &&
                this.name !== 'assembling-machine' &&
                tRecipe &&
                recipeCategories(FD.recipes[tRecipe]).includes('crafting-with-fluid')
            ) {
                this.direction = sourceEntity.direction
            }

            // PASTE MODULES
            const aM = this.acceptedModules
            if (aM.length > 0 && sourceEntity.acceptedModules) {
                if (sourceEntity.modules && sourceEntity.modules.length > 0) {
                    /*
                    map, not filter. `modules` is positional - one entry per
                    slot, undefined for an empty one - so dropping the entries
                    rather than blanking them slid every module behind a gap
                    forward, and a source holding two modules in its back slots
                    pasted them into the front ones (issue #100). A module the
                    target will not accept still goes, it just leaves its slot
                    empty instead of closing it.
                */
                    const modules = sourceEntity.modules
                        .map(m => (m !== undefined && aM.includes(m) ? m : undefined))
                        .slice(0, this.moduleSlots)
                    const qualities = sourceEntity.moduleQualities
                    this.writeModules(
                        modules,
                        modules.map((m, i) => (m === undefined ? undefined : qualities[i]))
                    )
                } else {
                    this.modules = []
                }
            }

            // PASTE SPLITTER SETTINGS (Has to be before filters as otherwise business logic will overwrite)
            if (this.type === 'splitter' && sourceEntity.type === 'splitter') {
                this.splitterInputPriority = sourceEntity.splitterInputPriority
                this.splitterOutputPriority = sourceEntity.splitterOutputPriority
            }

            // PASTE FILTERS
            const aF = this.acceptedFilters
            // Between logistic chests, only from one that uses its filters the
            // same way. The rest leave the target's alone (#707, `chests` in
            // tools/oracle/fixtures/filter-quality.json).
            const sameFilterKind =
                sourceEntity.type !== 'logistic-container' ||
                sourceEntity.chestFilterKind === this.chestFilterKind
            if (sameFilterKind && aF.length > 0 && sourceEntity.acceptedFilters) {
                if (sourceEntity.filters && sourceEntity.filters.length > 0) {
                    /*
                    Capped by what the target can hold, not by what its dialog
                    draws. This read `filterSlots`, so a requester or buffer
                    chest silently dropped everything past the 30th filter -
                    a UI layout constant deciding how much data survived a copy.

                    A filter with no name is not an item the target could
                    refuse, so `aF` has nothing to say about it: a quality-only
                    inserter filter is carried like a named one (issue #493).
                */
                    this.filters = sourceEntity.filters
                        .filter(f => (f.name ? aF.includes(f.name) : isSetFilter(f)))
                        .slice(0, this.maxFilters)
                } else {
                    this.filters = []
                }
            }

            // PASTE REQUESTER CHEST SETTINGS
            if (this.name === 'requester-chest' && sourceEntity.name === 'requester-chest') {
                this.requestFromBufferChest = sourceEntity.requestFromBufferChest
            }

            // PASTE INFINITY CHEST SETTINGS (tools/oracle/fixtures/infinity-chest-switch.json)
            if (this.type === 'infinity-container' && sourceEntity.type === 'infinity-container') {
                this.writeLogisticFields(
                    copyLogisticMode(sourceEntity.m_rawEntity, this.m_rawEntity)
                )
                const settings = sourceEntity.m_rawEntity.infinity_settings
                if (!sameSetting(this.m_rawEntity.infinity_settings, settings)) {
                    this.m_BP.history
                        .updateValue(
                            this.m_rawEntity,
                            'infinity_settings',
                            settings && util.duplicate(settings),
                            'Change infinity filters'
                        )
                        .onDone(() => this.emit('filters'))
                        .commit()
                }
            }

            /*
            The rest of the same-type pairs from #94's TODO. What each one
            carries was measured against the game rather than taken from the
            list: a source and a blank target placed headless, `copy_settings`
            called, and the pair blueprinted - see
            `tools/oracle/fixtures/copy-settings.json`. Two fields turned up that
            the TODO does not mention (`manual_trains_limit` here,
            `use_transitional_requests` below) and one it does mention had been
            renamed.

            `canPasteSettings` already requires both entities to share a `type`,
            so each check below could name one side. Both are named anyway, the
            way the splitter block above does, because that gate is exactly what
            the cross-type half of #94 will have to relax.
        */

            // PASTE TRAIN STOP SETTINGS
            if (this.type === 'train-stop' && sourceEntity.type === 'train-stop') {
                this.station = sourceEntity.station
                this.color = sourceEntity.color
                this.manualTrainsLimit = sourceEntity.manualTrainsLimit
            }

            // PASTE LOCOMOTIVE SETTINGS
            if (this.type === 'locomotive' && sourceEntity.type === 'locomotive') {
                this.color = sourceEntity.color
                /*
                Schedule included, which is issue #115 and the last item of the
                2019 TODO #94 worked through. Measured rather than assumed: the
                game's own copy carries records, interrupts and the schedule
                group, replaces whatever the target was on rather than merging,
                and clears the target when the source has no schedule - which is
                why this assigns unconditionally instead of guarding on the
                source having one. See
                `tools/oracle/fixtures/copy-settings-schedule.json`.
            */
                this.schedule = sourceEntity.schedule
            }

            // PASTE CARGO WAGON SETTINGS
            if (this.type === 'cargo-wagon' && sourceEntity.type === 'cargo-wagon') {
                // bar and filters together, since a wagon nests them in one field
                this.wagonInventory = sourceEntity.wagonInventory
            }

            // PASTE CONTAINER INVENTORY LIMIT
            if (CONTAINER_TYPES.has(this.type) && CONTAINER_TYPES.has(sourceEntity.type)) {
                this.inventoryBar = sourceEntity.inventoryBar
            }

            // PASTE PROGRAMMABLE SPEAKER SETTINGS
            if (
                this.type === 'programmable-speaker' &&
                sourceEntity.type === 'programmable-speaker'
            ) {
                this.speakerParameters = sourceEntity.speakerParameters
                this.speakerAlertParameters = sourceEntity.speakerAlertParameters
            }

            // PASTE ROCKET SILO SETTINGS
            if (this.type === 'rocket-silo' && sourceEntity.type === 'rocket-silo') {
                this.launchToOrbitAutomatically = sourceEntity.launchToOrbitAutomatically
                this.useTransitionalRequests = sourceEntity.useTransitionalRequests
            }

            /*
            The cross-type pairs, which `canPasteSettings` refused outright until
            now. Each one was measured against the game rather than taken from
            #94's TODO - see `CROSS_TYPE_PASTE` and
            `tools/oracle/fixtures/copy-settings-cross-type.json`.

            Note what happens above when the source has no recipe: the filters
            block sends `this.filters = []`, which clears the target. That is the
            game's behaviour too - a machine with no recipe copied onto a chest
            empties its requests rather than leaving them - so it is left to do
            its work rather than special-cased here.
        */

            // PASTE A MACHINE'S INGREDIENTS ONTO A LOGISTIC CHEST AS REQUESTS
            if (sourceEntity.type === 'assembling-machine' && this.type === 'logistic-container') {
                const requests = sourceEntity.recipeIngredientRequests
                if (requests.length > 0) {
                    this.filters = requests.slice(0, this.maxFilters)
                }
            }

            // PASTE A MACHINE'S INGREDIENTS ONTO AN INSERTER AS FILTERS
            if (sourceEntity.type === 'assembling-machine' && this.type === 'inserter') {
                const ingredients = sourceEntity.recipeIngredientRequests
                if (ingredients.length > 0) {
                    /*
                    No counts. The game writes an inserter's filters without
                    them - the thirty-seconds arithmetic is a chest's business,
                    and an inserter filter has nowhere to put a number.
                */
                    this.filters = ingredients
                        .map(({ index, name, quality, comparator }) => ({
                            index,
                            name,
                            quality,
                            comparator,
                        }))
                        .slice(0, this.maxFilters)
                }
            }

            // PASTE COLOUR BETWEEN A TRAIN STOP AND A LOCOMOTIVE
            if (
                (sourceEntity.type === 'train-stop' && this.type === 'locomotive') ||
                (sourceEntity.type === 'locomotive' && this.type === 'train-stop')
            ) {
                /*
                Colour only, in both directions. A stop's name stays its own -
                measured: a locomotive copied onto a train stop left the stop's
                `station` untouched.
            */
                this.color = sourceEntity.color
            }
        })

        /*
            TODO:

            assembling machines -> filter inserters:
                filters

            assembling machines -> requester chest:
                filters
                request amount formula: Math.min(ingredientAmount, Math.ceil((ingredientAmount * newCraftingSpeed) / recipe.energy_required))

            Locomotive:
                Schedule
                Color

            TrainStop:
                Color
                Name

            TrainStop<->Locomotive:
                Color

            ProgrammableSpeaker:
                Parameters
                AlertParameters

            RocketSilo:
                LaunchWhenRocketHasItems

            CargoWagon:
            ContainerEntity:
                Bar
                Filters

            CREATIVE ENTITIES:
                ElectricEnergyInterface:
                    ElectricBufferSize
                    PowerProduction
                    PowerUsage

                HeatInterface:
                    temperature
                    mode

                InfinityContainer:
                    Filters
                    RemoveUnfilteredItems

                InfinityPipe:
                    Filter

                Loader:
                    Filters
        */
    }

    public get displayPanelIcon(): ISignal | undefined {
        if (this.type !== 'display-panel') return undefined
        return this.m_rawEntity.icon || this.m_rawEntity.control_behavior?.parameters?.[0]?.icon
    }

    public set displayPanelIcon(icon: ISignal | undefined) {
        if (this.m_rawEntity.icon === icon) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'icon', icon, 'Change display panel icon')
            .onDone(() => this.emit('displayPanelIcon', this.displayPanelIcon))
            .commit()
    }

    /**
     * Entity Display Panel text.
     *
     * Falls back to the first circuit-network condition's text (mirrors the
     * icon getter above) so a panel imported with only `control_behavior.parameters`
     * set still shows something here, even though this UI only ever writes the
     * top-level `text` field.
     */
    public get displayPanelText(): string | undefined {
        if (this.type !== 'display-panel') return undefined
        return this.m_rawEntity.text ?? this.m_rawEntity.control_behavior?.parameters?.[0]?.text
    }

    public set displayPanelText(text: string | undefined) {
        if (this.m_rawEntity.text === text) return

        this.m_BP.history
            .updateValue(this.m_rawEntity, 'text', text, 'Change display panel text')
            .onDone(() => this.emit('displayPanelText', this.displayPanelText))
            .commit()
    }

    /**
     * Whether the display panel's first line of text is always shown above the
     * entity, rather than only on hover. Stored as `undefined` rather than
     * `false` when off, to avoid persisting a field Factorio itself omits.
     */
    public get displayPanelAlwaysShow(): boolean {
        return !!this.m_rawEntity.always_show
    }

    public set displayPanelAlwaysShow(alwaysShow: boolean) {
        if (this.displayPanelAlwaysShow === alwaysShow) return

        this.m_BP.history
            .updateValue(
                this.m_rawEntity,
                'always_show',
                alwaysShow || undefined,
                'Change display panel always show text'
            )
            .onDone(() => this.emit('displayPanelAlwaysShow', this.displayPanelAlwaysShow))
            .commit()
    }

    /** Read-only circuit-network conditions of a circuit-connected display panel. Editing these is not yet supported. */
    public get displayPanelParameters():
        | { text?: string; icon?: ISignal; condition?: ICondition }[]
        | undefined {
        if (this.type !== 'display-panel') return undefined
        return this.m_rawEntity.control_behavior?.parameters
    }

    /**
     * Names of everything a display panel's icon can be set to: items,
     * fluids, and virtual signals - the same range `acceptedSignalIcons`
     * already computes for a blueprint's own icon slots, since a display
     * panel places no extra constraint of its own. Kept as a getter rather
     * than read directly from `factorioData.ts` so `DisplayPanelIcon` can
     * read it the same way it reads every other accepted-* list.
     */
    public get acceptedDisplayPanelIcons(): string[] {
        return acceptedSignalIcons()
    }

    /** The `ISignal.type` a name from `acceptedDisplayPanelIcons` should be set with. */
    public displayPanelIconType(name: string): ISignal['type'] {
        if (FD.fluids[name]) return 'fluid'
        if (FD.signals[name]) return 'virtual'
        return undefined
    }

    public get mayCraftWithFluid(): boolean {
        const e = this.entityData
        if (!isCraftingMachine(e)) return false
        return e.crafting_categories && e.crafting_categories.includes('crafting-with-fluid')
    }

    public get assemblerHasFluidInputs(): boolean {
        if (!this.recipe) return false
        const recipe = FD.recipes[this.recipe]
        if (!recipe) return false
        return !!recipeIngredients(recipe).find(ingredient => ingredient.type === 'fluid')
    }

    public get assemblerHasFluidOutputs(): boolean {
        if (!this.recipe) return false
        const recipe = FD.recipes[this.recipe]
        if (!recipe) return false
        return !!recipeResults(recipe).find(result => result.type === 'fluid')
    }

    public getWireConnectionPoint(
        color: string,
        side: number,
        direction = this.direction
    ): undefined | readonly [number, number] {
        const e = this.entityData

        // color is one of the WirePosition keys; the runtime value is a [x, y] tuple.
        const wireKey = color as keyof WirePosition
        const getCombinatorSide = () => (side === 1 ? 'input' : 'output')
        const getPowerSwitchSide = () =>
            color === 'copper' ? (side === 1 ? 'left' : 'right') : 'circuit'
        const wcp = getWireConnectionPoint(e, direction, getCombinatorSide, getPowerSwitchSide)
        if (wcp) {
            const pos = wcp.wire[wireKey]
            return pos && util.vectorToTuple(pos)
        }

        const isLoaderInputting = () => this.directionType === 'input'
        const getBeltConnectionIndex = () =>
            getBeltWireConnectionIndex(this.m_BP.entityPositionGrid, this.position, direction)
        const getPipeConnectionIndex = () =>
            getPipeWireConnectionIndex(this.m_BP.entityPositionGrid, this.position, e.type)
        const cc = getCircuitConnector(
            e,
            direction,
            isLoaderInputting,
            getBeltConnectionIndex,
            getPipeConnectionIndex,
            this.mirror
        )
        if (cc?.points) {
            const pos = cc.points.wire[wireKey]
            return pos && util.vectorToTuple(pos)
        }
    }

    private getWire_connection_box(
        color: string,
        side: number,
        direction = this.direction
    ): [[number, number], [number, number]] | undefined {
        const point = this.getWireConnectionPoint(color, side, direction)
        if (!point) return undefined

        const e = this.entityData
        const e_size = getEntitySize(e)
        const size_box: [[number, number], [number, number]] = [
            [-e_size.x / 2, -e_size.y / 2],
            [+e_size.x / 2, +e_size.y / 2],
        ]

        switch (e.type) {
            case 'arithmetic-combinator':
            case 'decider-combinator':
            case 'selector-combinator': {
                const e_resolved = e as CombinatorPrototype
                if (side === 1) {
                    return mapBoundingBox(e_resolved.input_connection_bounding_box)
                } else {
                    return mapBoundingBox(e_resolved.output_connection_bounding_box)
                }
            }
            case 'power-switch': {
                if (color === 'copper') {
                    if (side === 1) {
                        const box = util.duplicate(size_box)
                        box[1][0] = (box[0][0] + box[1][0]) / 2
                        return box
                    } else {
                        const box = util.duplicate(size_box)
                        box[0][0] = (box[0][0] + box[1][0]) / 2
                        return box
                    }
                }
            }
        }

        return size_box
    }

    public getWireConnectionBoundingBox(
        color: string,
        side: number,
        direction = this.direction
    ): IPoint[] | undefined {
        const box = this.getWire_connection_box(color, side, direction)
        if (box === undefined) return undefined
        let bbox: IPoint[] = box.map(util.Point)
        bbox = bbox.map(p => util.rotatePointBasedOnDir(p, direction))
        bbox = [
            { x: Math.min(...bbox.map(p => p.x)), y: Math.min(...bbox.map(p => p.y)) },
            { x: Math.max(...bbox.map(p => p.x)), y: Math.max(...bbox.map(p => p.y)) },
        ]
        return bbox
    }

    public serialize(_entNrWhitelist?: Set<number>): IEntity {
        return util.duplicate({
            ...this.m_rawEntity,
            // ...this.m_BP.wireConnections.serializeConnectionData(this.entityNumber, entNrWhitelist),
        })
    }
}
