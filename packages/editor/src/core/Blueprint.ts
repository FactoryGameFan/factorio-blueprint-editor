import { IllegalFlipError } from '../containers/PaintContainer'
import EventEmitter from 'eventemitter3'
import { Turn, isRotation, turnPivotNear, turnPoint, turnedTile } from './turn'
import {
    BlueprintInsertPlan,
    IBlueprint,
    IEntity,
    InventoryPosition,
    IPoint,
    ISchedule,
    ISignal,
    ScheduleData,
    LogisticFilter,
    LogisticSection,
    LogisticSections,
    SignalType,
} from '../types'
import G from '../common/globals'
import util from '../common/util'
import FD, {
    getEntityAlignSize,
    getEntityGridSize,
    getEntitySize,
    getModuleInventoryIndex,
    hasModuleFunctionality,
    isRollingStock,
} from './factorioData'
import { Entity, Placement } from './Entity'
import { IConnection, WireConnections } from './WireConnections'
import { PositionGrid } from './PositionGrid'
import { History } from './History'
import { Tile } from './Tile'
import { need } from './need'
import { railHalf } from './railLattice'
import { getFactorioVersion } from './factorioVersion'

/**
 * The signal type for a name the editor picked itself, in `computeAutoIcons`.
 *
 * Only for that case. An icon that came from a blueprint keeps the type it
 * arrived with, because this cannot reproduce it: `wooden-chest` is an item, a
 * recipe and an entity at once, and nothing in the name says which was meant.
 *
 * The order is measured rather than chosen (issue #264). Scored against what
 * Factorio itself wrote for the 152 distinct icon names in `test-blueprints/`,
 * checking `FD.items` first is right for 148 of them where the previous order -
 * recipes before entities, and `FD.items` never consulted at all - was right for
 * 55.
 *
 * The 4 it still misses are planets, and they are deliberately not handled here.
 * `computeAutoIcons` only ever passes an item name (from `Entity.getItemName`) or an
 * entity prototype name, and no planet is either: planets live in `FD.spaceLocations`
 * (#652), which nothing here passes a name from, and no item or entity shares a
 * planet's name. A planet icon therefore only ever arrives by being parsed, where its
 * type is preserved rather than derived. A `space-location` arm here would be
 * unreachable.
 */
function deriveSignalType(name: string): SignalType {
    if (FD.items[name]) return 'item'
    if (FD.signals[name]) return 'virtual'
    if (FD.fluids[name]) return 'fluid'
    if (FD.recipes[name]) return 'recipe'
    if (FD.entities[name]) return 'entity'
    return 'item'
}

class OurMap<K, V> extends Map<K, V> {
    // The two arguments only ever make sense together - there is no key without
    // a key function - which the overloads say and a pair of optionals did not.
    public constructor()
    public constructor(values: V[], mapFn: (value: V) => K)
    public constructor(values?: V[], mapFn?: (value: V) => K) {
        if (values !== undefined && mapFn !== undefined) {
            super(values.map(e => [mapFn(e), e]))
        } else {
            super()
        }
    }

    public isEmpty(): boolean {
        return this.size === 0
    }

    public valuesArray(): V[] {
        return [...this.values()]
    }

    public find(predicate: (value: V, key: K) => boolean): V | undefined {
        for (const [k, v] of this) {
            if (predicate(v, k)) return v
        }
        return undefined
    }

    public filter(predicate: (value: V, key: K) => boolean): V[] {
        const result: V[] = []
        for (const [k, v] of this) {
            if (predicate(v, k)) {
                result.push(v)
            }
        }
        return result
    }
}

interface IEntityData extends Omit<IEntity, 'entity_number'> {
    entity_number?: number
}

export interface BlueprintEvents {
    'create-entity': [entity: Entity]
    'remove-entity': []
    'create-tile': [tile: Tile]
    'remove-tile': []
    name: []
    description: []
    icon: [index: 1 | 2 | 3 | 4]
    snapToGrid: []
    absoluteSnapping: []
    positionRelativeToGrid: []
    gridPositionOffset: []
    /** The canvas has to be drawn again. `moved` is how far the middle of the blueprint went. */
    turn: [moved: IPoint]
}

interface Layout {
    placements: ReadonlyMap<number, Placement>
    tiles: readonly Tile[]
}

/** `IPoint`s compare by value everywhere they're read; this is the one place
 * that needs to know whether a new one is actually a change. */
function pointsEqual(a: IPoint | undefined, b: IPoint | undefined): boolean {
    if (a === b) return true
    if (a === undefined || b === undefined) return false
    return a.x === b.x && a.y === b.y
}

/** Blueprint base class */
class Blueprint extends EventEmitter<BlueprintEvents> {
    // Boxed rather than bare fields, same reasoning as scheduleStore below:
    // `History.updateValue` needs `keyof T` on whatever it is handed, and
    // `keyof this` never includes a private member, so routing edits through
    // `this` directly does not type check.
    private readonly nameStore: { name: string } = { name: 'Blueprint' }
    private readonly descriptionStore: { description?: string } = {}
    /*
        The whole signal, not just the name. An icon's type is a choice the
        blueprint made, and a name cannot be relied on to reproduce it: most
        placeable things are an item, a recipe and an entity at once, and the
        planets are none of the three. Keeping only the name meant re-deriving
        the type on the way out, which rewrote it for 37.6% of the corpus's
        icons - see `deriveSignalType` and issue #264.
    */
    private readonly icons = new Map<1 | 2 | 3 | 4, ISignal>()
    public readonly wireConnections = new WireConnections(this)
    public readonly entityPositionGrid = new PositionGrid(this)
    public readonly entities = new OurMap<number, Entity>()
    public readonly tiles = new OurMap<string, Tile>()
    public readonly history = new History()

    // unused blueprint properties
    private readonly parameters?: unknown[]
    private readonly stockConnections?: unknown[]
    /*
        Boxed, unlike its neighbours, because it is the one of them that changes:
        `setSchedule` rewrites it when a locomotive is pasted onto (issue #115),
        and that goes through `history` so it undoes with everything else.
        `History.updateValue` takes an object and a key, and `keyof this` never
        includes a private member, so handing it `this` does not type check and
        casting around that would mean asserting a lie about the class. A box it
        can address honestly is cheaper than either.

        Still carried verbatim in every other respect - the editor has no schedule
        editor, and nothing reads the contents.
    */
    private readonly scheduleStore: { schedules?: ISchedule[] } = {}
    // Boxed for the same reason as nameStore/descriptionStore above - editable
    // now via BlueprintAlignmentEditor, so each needs a History.updateValue
    // target `keyof this` cannot give it directly.
    private readonly snapToGridStore: { snapToGrid?: IPoint } = {}
    private readonly absoluteSnappingStore: { absoluteSnapping?: boolean } = {}
    private readonly positionRelativeToGridStore: { positionRelativeToGrid?: IPoint } = {}
    /**
     * `BlueprintAlignment`'s "Grid position" field - carries no field of its
     * own in the blueprint string, unlike `absoluteSnapping`/
     * `positionRelativeToGrid` beside it, and is not directly settable
     * through the game's own scripting API either (confirmed against
     * `probe-blueprint-grid-position.mjs`, which set
     * `blueprint_position_relative_to_grid` - that is Absolute X/Y, a
     * different field, and its own conclusion that grid position leaves
     * entities alone does not transfer). Round-tripping a real export
     * directly through the game showed the opposite for the field this
     * class means: typing a target there moves every entity so that
     * `getGridPositionDisplay()`'s formula, applied to the result, equals
     * what was typed - see that method's own doc comment for the formula.
     *
     * This store holds that shift, applied only inside `serialize()` against
     * `computeExportCenter()`'s result - never against `entities`/`tiles`
     * themselves. An earlier version moved every entity directly and relied
     * on the shifted bounding box surviving into the export; that cannot
     * work in *this* codebase, since `serialize()` re-centers on that same
     * bounding box on every call, which any uniform translation is invisible
     * to by construction - translating every entity by (dx, dy) moves the
     * box's centre by exactly (dx, dy) too, so subtracting the (now-shifted)
     * centre from the (now-shifted) positions always reproduces the
     * pre-translation numbers. (The game itself evidently does not re-centre
     * an export around its own bounding box the way this class does - a
     * real export's entities sit nowhere near centred on their own bounding
     * box - which is the other half of why moving entities here would not
     * reproduce what the game does even if the recentre problem were fixed.)
     * Storing the offset separately and applying it once, after the real
     * centre is computed, is what a bounding-box recentre cannot undo - and
     * it comes with tiles for free, since both loops in `serialize()`
     * subtract the same adjusted centre and can no longer drift apart the
     * way moving only entities did.
     */
    private readonly gridPositionOffsetStore: { gridPositionOffset?: IPoint } = {}

    /**
     * Where the origin of a blueprint loaded with absolute snapping landed on
     * the canvas, which an export then measures from. The game puts such a
     * blueprint on the map by its own coordinates, so centring it instead
     * builds it on other tiles (#693, tools/oracle/fixtures/blueprint-snap-
     * origin.json). Undefined for any other blueprint: the game centres those
     * itself, whatever their coordinates are.
     *
     * Set by how the blueprint was loaded and not by the mode it is in now, so
     * switching the mode never moves what "Grid position" shows.
     */
    private readonly sourceOrigin: IPoint | undefined

    private readonly layoutStore: { layout?: Layout } = {}
    private turnPivot: IPoint | undefined

    private m_nextEntityNumber = 1

    /**
     * How many of the data's wires were left out because they cannot be drawn:
     * a connector id that maps to nothing, or an end on an entity with no
     * connection point for that colour and side (#488). `Editor.loadBlueprint`
     * warns with it.
     */
    public readonly skippedWires: number = 0

    /**
     * `keepOrigin` is for a page a `Book` reopens. A page that kept its origin
     * still has to after it was switched to relative snapping, which its saved
     * data no longer says.
     */
    public constructor(data?: Partial<IBlueprint>, keepOrigin = false) {
        super()

        if (data) {
            if (data.label) {
                this.name = data.label
            }

            if (data.icons) {
                for (const icon of data.icons) {
                    if (!icon.signal.name) continue
                    // Copied rather than aliased: `data` outlives this call for
                    // a paste, and a shared signal object would let two
                    // blueprints edit one icon.
                    this.icons.set(icon.index, { ...icon.signal })
                }
            }

            const offset = getOffset(data)
            if (keepOrigin || (data['snap-to-grid'] && data['absolute-snapping'])) {
                this.sourceOrigin = offset
            }

            if (data.tiles) {
                this.tiles = new OurMap(
                    data.tiles.map(
                        tile =>
                            new Tile(
                                tile.name,
                                Math.floor(tile.position.x + offset.x) + 0.5,
                                Math.floor(tile.position.y + offset.y) + 0.5
                            )
                    ),
                    t => t.hash
                )
            }

            if (data.entities !== undefined) {
                const pre_2_0 =
                    data.version !== undefined && data.version < getFactorioVersion(2, 0, 0)
                const dirMult = pre_2_0 ? 2 : 1

                this.m_nextEntityNumber =
                    data.entities.reduce((acc, e) => Math.max(acc, e.entity_number), 0) + 1

                this.history.startTransaction()

                if (pre_2_0) {
                    for (const e of data.entities) {
                        this.wireConnections.createEntityConnections(
                            e.entity_number,
                            e.connections,
                            e.neighbours
                        )
                        delete e.connections
                        delete e.neighbours
                    }
                } else if (data.wires) {
                    this.skippedWires += this.wireConnections.createBpConnections(data.wires)
                    delete data.wires
                }

                this.entities = new OurMap(
                    data.entities.map(e => {
                        const direction = (e.direction || 0) * dirMult
                        let position = util.sumprod(e.position, offset)
                        /*
                            Approximate position of placeable_off_grid entities (i.e. landmines).
                            Rolling stock carries the flag too and must keep the position it
                            came with: a wagon is 5 tiles long and the game writes its centre on
                            a whole number, so this moved it half a tile, and the game builds
                            nothing for a wagon that far across its rail (#573, measured in
                            tools/oracle/fixtures/rolling-stock-position.json).
                        */
                        const prototype = FD.entities[e.name]
                        if (
                            prototype?.flags?.includes('placeable-off-grid') &&
                            !isRollingStock(prototype)
                        ) {
                            const e_size = getEntitySize(prototype)
                            const size = util.rotatePointBasedOnDir(
                                [e_size.x / 2, e_size.y / 2],
                                direction
                            )
                            // Take the offset into account for accurate positioning
                            const x = Math.round(e.position.x + offset.x - size.x) + size.x
                            const y = Math.round(e.position.y + offset.y - size.y) + size.y
                            position = { x, y }
                        }
                        if (pre_2_0 && e.name === 'straight-rail') {
                            e.name = 'legacy-straight-rail'
                        }
                        let items: BlueprintInsertPlan[] | undefined
                        if (e.items) {
                            if (!Array.isArray(e.items)) {
                                if (!pre_2_0) {
                                    throw new Error('Items is object but bp is not pre 2.0')
                                }
                                items = []
                                let stack = 0
                                // `count` is attacker-controlled and unbounded - the schema types
                                // it as an integer with no maximum and a schema failure is only a
                                // warning - so a `?source=` link once drove this loop billions of
                                // times at load time and hung or crashed the tab
                                // (GHSA-2662-38w8-mv2c). Cap the total placed at the entity's module
                                // slots, keeping the first ones in order and dropping the rest,
                                // which is exactly what the game does on import: measured on
                                // Factorio 2.0.77 (tools/oracle), a 1.1 assembling-machine-2 given
                                // 3, 5 or 100 modules always keeps 2, its slot count. `stack` runs
                                // across every module name, so the cap is on the total, not per name.
                                const proto = FD.entities[e.name]
                                const moduleSlots = hasModuleFunctionality(proto)
                                    ? proto.module_slots || 0
                                    : 0
                                for (const [name, count] of Object.entries(e.items)) {
                                    const item = FD.items[name]
                                    if (!item) continue
                                    if (item.type === 'module') {
                                        const inventory = getModuleInventoryIndex(proto)
                                        if (!inventory) {
                                            throw new Error("Can't find inventory index!")
                                        }
                                        const in_inventory: InventoryPosition[] = []
                                        for (let i = 0; i < count && stack < moduleSlots; i++) {
                                            in_inventory.push({
                                                inventory,
                                                stack,
                                            })
                                            stack += 1
                                        }
                                        // Drop a name that got no slot, matching the game, which
                                        // keeps only the names that fit rather than an empty entry.
                                        if (in_inventory.length > 0) {
                                            items.push({
                                                id: { name },
                                                items: { in_inventory },
                                            })
                                        }
                                    } else {
                                        throw new Error("Can't map item to new format!")
                                    }
                                }
                            } else {
                                items = e.items
                            }
                        }
                        if (
                            e.parameters &&
                            e.parameters.playback_globally !== undefined &&
                            !e.parameters.playback_mode
                        ) {
                            e.parameters.playback_mode = e.parameters.playback_globally
                                ? 'global'
                                : 'local'
                            delete e.parameters.playback_globally
                        }
                        if (
                            e.control_behavior &&
                            e.control_behavior.read_logistics !== undefined &&
                            !e.control_behavior.read_items_mode
                        ) {
                            e.control_behavior.read_items_mode = e.control_behavior.read_logistics
                                ? FD.defines.control_behavior.roboport.read_items_mode.logistics
                                : FD.defines.control_behavior.roboport.read_items_mode.none
                            delete e.control_behavior.read_logistics
                        }
                        if (
                            e.control_behavior &&
                            e.control_behavior.filters !== undefined &&
                            !e.control_behavior.sections
                        ) {
                            const filters: LogisticFilter[] = e.control_behavior.filters.map(f => ({
                                index: f.index,
                                type: f.signal.type,
                                name: f.signal.name,
                                count: f.count,
                            }))
                            const section: LogisticSection = { index: 1, filters }
                            e.control_behavior.sections = { sections: [section] }
                            delete e.control_behavior.filters
                        }
                        if (
                            e.control_behavior &&
                            e.control_behavior.circuit_enable_disable !== undefined &&
                            e.control_behavior.circuit_enabled === undefined
                        ) {
                            e.control_behavior.circuit_enabled =
                                e.control_behavior.circuit_enable_disable
                            delete e.control_behavior.circuit_enable_disable
                        }
                        if (
                            e.control_behavior &&
                            e.control_behavior.decider_conditions !== undefined &&
                            e.control_behavior.decider_conditions.conditions === undefined &&
                            e.control_behavior.decider_conditions.outputs === undefined
                        ) {
                            const c = e.control_behavior.decider_conditions
                            c.conditions = [
                                {
                                    comparator: c.comparator,
                                    constant: c.constant,
                                    first_signal: c.first_signal,
                                    first_signal_networks: c.first_signal_networks,
                                    second_signal: c.second_signal,
                                    second_signal_networks: c.second_signal_networks,
                                },
                            ]
                            c.outputs =
                                c.output_signal === undefined
                                    ? []
                                    : [
                                          {
                                              signal: c.output_signal,
                                              copy_count_from_input: c.copy_count_from_input,
                                          },
                                      ]
                            delete c.comparator
                            delete c.constant
                            delete c.copy_count_from_input
                            delete c.first_signal
                            delete c.first_signal_networks
                            delete c.second_signal
                            delete c.second_signal_networks
                            delete c.output_signal
                        }
                        if (typeof e.filter === 'string') {
                            e.filter = { name: e.filter }
                        }
                        if (
                            e.auto_launch !== undefined &&
                            e.launch_to_orbit_automatically === undefined
                        ) {
                            e.launch_to_orbit_automatically = e.auto_launch
                            delete e.auto_launch
                        }
                        if (
                            (e.request_filters !== undefined && Array.isArray(e.request_filters)) ||
                            e.request_from_buffers !== undefined
                        ) {
                            if (!pre_2_0) {
                                throw new Error('request_filters is array but bp is not pre 2.0')
                            }
                            const out: LogisticSections = {
                                request_from_buffers: e.request_from_buffers,
                            }
                            delete e.request_from_buffers
                            if (Array.isArray(e.request_filters)) {
                                const filters: LogisticFilter[] = e.request_filters.map(f => ({
                                    index: f.index,
                                    name: f.name,
                                    count: f.count === undefined ? 1 : f.count,
                                }))
                                /*
                                    1, not 0: every section Factorio writes is
                                    numbered from 1 - measured over the corpus,
                                    all 6017 request_filters sections are at 1,
                                    2 or 3 and all 1344 control_behavior ones run
                                    1 to 15. Nothing in this editor could see
                                    the difference, since every reader indexes
                                    the array positionally rather than by the
                                    section's own index, so a 0 round-tripped
                                    here perfectly and showed up only in the
                                    game (issue #89).
                                */
                                const section: LogisticSection = { index: 1, filters }
                                out.sections = [section]
                            }
                            e.request_filters = out
                        }

                        return this.createEntity({
                            ...e,
                            direction,
                            position,
                            items,
                        })
                    }),
                    e => e.entityNumber
                )

                if (data.version !== undefined && data.version < getFactorioVersion(1, 1, 11)) {
                    this.wireConnections.generatePowerPoleWires()
                }

                this.skippedWires += this.dropUndrawableWires()

                this.history.commitTransaction()
            }

            this.description = data.description
            this.parameters = data.parameters
            this.stockConnections = data.stock_connections
            this.scheduleStore.schedules = data.schedules
            this.snapToGridStore.snapToGrid = data['snap-to-grid']
            this.absoluteSnappingStore.absoluteSnapping = data['absolute-snapping']
            this.positionRelativeToGridStore.positionRelativeToGrid =
                data['position-relative-to-grid']
        }

        // makes initial entities non undoable and resets the history if the user cleared the editor
        this.history.reset()
        this.history.logging = G.debug

        return this
    }

    /*
        Every wire with an end on an entity that has no connection point for its
        colour and side, removed, and the count returned (#488).

        Such a wire threw "Could not find the wire connection point!" in
        `WiresContainer.getWireSprite`, and nothing catches around initBP, so
        one wire lost the whole blueprint. A real export reaches it: Factorio
        2.1 gave labs a circuit connector, so a 2.1 biolab wired to a substation
        carries wires the 2.0 data cannot attach anywhere.

        Asked of `Entity.getWireConnectionPoint` - the same question
        `getWireSprite` asks - once every entity is built, rather than of the
        raw JSON at decode beside #457's dangling-endpoint drop. Which point an
        entity has depends on its direction, on a loader's mode and on a belt's
        neighbours in the position grid, and none of that exists at decode.

        An end on an entity the blueprint does not have is left alone. bpString
        drops those on decode, and they are a different failure from this one.
    */
    private dropUndrawableWires(): number {
        const undrawable: IConnection[] = []
        this.wireConnections.forEach(connection => {
            const attaches = connection.cps.every(cp => {
                const entity = this.entities.get(cp.entityNumber)
                return (
                    entity === undefined ||
                    !!entity.getWireConnectionPoint(connection.color, cp.entitySide)
                )
            })
            if (!attaches) undrawable.push(connection)
        })
        for (const connection of undrawable) {
            this.wireConnections.remove(connection)
        }
        return undrawable.length
    }

    public get name(): string {
        return this.nameStore.name
    }

    public set name(name: string) {
        if (this.nameStore.name === name) return

        this.history
            .updateValue(this.nameStore, 'name', name, 'Change blueprint name')
            .onDone(() => this.emit('name'))
            .commit()
    }

    public get description(): string | undefined {
        return this.descriptionStore.description
    }

    public set description(description: string | undefined) {
        if (this.descriptionStore.description === description) return

        this.history
            .updateValue(
                this.descriptionStore,
                'description',
                description,
                'Change blueprint description'
            )
            .onDone(() => this.emit('description'))
            .commit()
    }

    /** Undefined means snapping is off - the same absence that made the
     * blueprint string omit `snap-to-grid` in the first place. */
    public get snapToGrid(): IPoint | undefined {
        return this.snapToGridStore.snapToGrid
    }

    public set snapToGrid(point: IPoint | undefined) {
        if (pointsEqual(this.snapToGridStore.snapToGrid, point)) return

        this.history.startTransaction('Change blueprint grid size')
        this.history
            .updateValue(this.snapToGridStore, 'snapToGrid', point, 'Change blueprint grid size')
            .onDone(() => this.emit('snapToGrid'))
            .commit()

        /*
            `gridPositionOffset` applies inside `serialize()` unconditionally
            (see that store's own doc comment) - it has no field of its own
            to omit the way `snap-to-grid`/`absolute-snapping`/`position-
            relative-to-grid` do, so turning the grid off left it in place
            with no field left enabled to zero it: every export stayed
            shifted for the rest of the session, undo being the only way
            back (#243 review). Bundled into the same transaction as the
            write above, so switching the grid off and on again the same way
            is one undo step, not two.
        */
        if (point === undefined) {
            this.gridPositionOffset = { x: 0, y: 0 }
        }
        this.history.commitTransaction()
    }

    /**
     * False (relative) is Factorio's own default - confirmed by decoding a
     * real blueprint string exported with Relative selected: the game omits
     * `absolute-snapping` entirely rather than writing `false`, the same way
     * it omits `position-relative-to-grid` at `{0, 0}`. Only an explicit
     * Absolute choice serializes the key, as `true`.
     */
    public get absoluteSnapping(): boolean {
        return this.absoluteSnappingStore.absoluteSnapping ?? false
    }

    public set absoluteSnapping(value: boolean) {
        if (this.absoluteSnapping === value) return

        this.history
            .updateValue(
                this.absoluteSnappingStore,
                'absoluteSnapping',
                value,
                'Change blueprint grid position mode'
            )
            .onDone(() => this.emit('absoluteSnapping'))
            .commit()
    }

    /** Only meaningful while `absoluteSnapping` is true - Absolute is the
     * mode the game actually carries a grid position under (issue #226);
     * `serialize()` drops it under Relative regardless of what this holds. */
    public get positionRelativeToGrid(): IPoint | undefined {
        return this.positionRelativeToGridStore.positionRelativeToGrid
    }

    public set positionRelativeToGrid(point: IPoint | undefined) {
        if (pointsEqual(this.positionRelativeToGridStore.positionRelativeToGrid, point)) return

        this.history
            .updateValue(
                this.positionRelativeToGridStore,
                'positionRelativeToGrid',
                point,
                'Change blueprint grid position'
            )
            .onDone(() => this.emit('positionRelativeToGrid'))
            .commit()
    }

    /** See `gridPositionOffsetStore`'s own doc comment - a pure export-time
     * shift, accumulated across every "Grid position" commit, never applied
     * to `entities`/`tiles` themselves. */
    public get gridPositionOffset(): IPoint {
        return this.gridPositionOffsetStore.gridPositionOffset ?? { x: 0, y: 0 }
    }

    public set gridPositionOffset(point: IPoint) {
        /*
            Against the getter, not the raw store field. `pointsEqual(undefined,
            {x: 0, y: 0})` is false, so an unset store compared raw differs from
            the `{0, 0}` every reader of it already sees - and `commitGridPosition`
            solves for exactly that value whenever the typed target matches what
            is displayed. Clicking into Grid position X and straight back out
            without typing anything therefore wrote `{0, 0}` over an absent
            offset and pushed a `Change blueprint grid position offset`
            transaction, so the next Ctrl+Z undid that instead of the user's
            last real edit (#243 review). Absent and `{0, 0}` are the same
            export - `serialize()` reads this getter - so this is the
            comparison that matches what a write would actually change.
        */
        if (pointsEqual(this.gridPositionOffset, point)) return

        this.history
            .updateValue(
                this.gridPositionOffsetStore,
                'gridPositionOffset',
                point,
                'Change blueprint grid position offset'
            )
            .onDone(() => this.emit('gridPositionOffset'))
            .commit()
    }

    /** The icon's name only: `F.CreateIcon` resolves the type itself from FD. */
    public getIcon(index: 1 | 2 | 3 | 4): string | undefined {
        return this.icons.get(index)?.name
    }

    /** The quality the icon was given, or undefined at normal. */
    public getIconQuality(index: 1 | 2 | 3 | 4): string | undefined {
        return this.icons.get(index)?.quality
    }

    /**
     * `serialize()` exports `computeAutoIcons()` instead whenever this map is
     * empty, so clearing every slot by hand (all four `undefined`) is a real
     * choice rather than a no-op - it puts the blueprint back into "auto" the
     * same way it started, rather than locking in an all-empty icon set. This
     * map holds only what someone chose; an auto icon is never written here.
     *
     * Takes a bare name, not a signal - every caller (the icon picker) only
     * ever has a name to offer, so this derives the type the same way
     * `computeAutoIcons`'s own local `setIcon` does. That is a real guess and
     * not the "trust what was parsed" case issue #264 fixed - there is
     * nothing parsed to trust for an icon the user is choosing fresh. Changing
     * only the quality keeps the type that was there.
     */
    public setIcon(index: 1 | 2 | 3 | 4, name: string | undefined, quality?: string): void {
        const old = this.icons.get(index)
        const newQuality = quality === 'normal' ? undefined : quality
        if (old?.name === name && (old?.quality ?? 'normal') === (newQuality ?? 'normal')) return

        this.history
            .updateMap(
                this.icons,
                index,
                name === undefined
                    ? undefined
                    : {
                          name,
                          type: old?.name === name ? old.type : deriveSignalType(name),
                          quality: newQuality,
                      },
                'Change blueprint icon'
            )
            .onDone(() => this.emit('icon', index))
            .commit()
    }

    public createEntity(rawData: IEntityData, connectPowerPole = false): Entity {
        const rawEntity = new Entity(
            {
                ...rawData,
                entity_number: rawData.entity_number
                    ? rawData.entity_number
                    : this.nextEntityNumber,
            },
            this
        )

        // One transaction, so a hand-placed pole and the wires it makes to its
        // neighbours are one undo step rather than one per wire (#343). It nests
        // inside a paste's or a fast replace's own transaction.
        this.history.transaction('Create entity', () => {
            this.history
                .updateMap(this.entities, rawEntity.entityNumber, rawEntity, 'Create entity')
                .onDone(this.onCreateOrRemoveEntity.bind(this))
                .commit()

            if (connectPowerPole) this.wireConnections.connectPowerPole(rawEntity.entityNumber)
        })

        return rawEntity
    }

    public removeEntity(entity: Entity): void {
        this.history.transaction('Remove entity', () => {
            this.wireConnections.removeEntityConnections(entity.entityNumber)

            this.history
                .updateMap(this.entities, entity.entityNumber, undefined, 'Remove entity')
                .onDone(this.onCreateOrRemoveEntity.bind(this))
                .commit()
        })
    }

    public removeEntities(entities: Entity[]): void {
        this.history.transaction('Remove entities', () => {
            for (const e of entities) {
                this.removeEntity(e)
            }
        })
    }

    /** The new entity has the quality given, not the old one's, as in the game. */
    public fastReplaceEntity(
        name: string,
        direction: number,
        position: IPoint,
        quality?: string
    ): boolean {
        const entity = this.entityPositionGrid.checkFastReplaceableGroup(name, direction, position)

        if (!entity) return false

        this.history.transaction('Fast replace entity', () => {
            const connections = this.wireConnections.getEntityConnections(entity.entityNumber)

            this.removeEntity(entity)

            this.createEntity({
                name,
                direction,
                position: entity.position,
                entity_number: entity.entityNumber,
                quality,
            }).pasteSettings(entity)

            for (const conn of connections) {
                this.wireConnections.create(conn)
            }
        })

        return true
    }

    private onCreateOrRemoveEntity(
        newValue: Entity | undefined,
        oldValue: Entity | undefined
    ): void {
        if (newValue) {
            this.entityPositionGrid.setTileData(newValue)
            this.emit('create-entity', newValue)
        } else if (oldValue) {
            this.entityPositionGrid.removeTileData(oldValue)
            oldValue.destroy()
            this.emit('remove-entity')
        }
    }

    public createTiles(name: string, positions: IPoint[]): void {
        this.history.transaction('Create tiles', () => {
            for (const p of positions) {
                const tile = new Tile(name, p.x, p.y)
                this.history
                    .updateMap(this.tiles, tile.hash, tile, 'Create tile')
                    .onDone(this.onCreateOrRemoveTile.bind(this))
                    .commit()
            }
        })
    }

    public removeTiles(positions: IPoint[]): void {
        this.history.transaction('Remove tiles', () => {
            positions
                .map(p => this.tiles.get(`${p.x},${p.y}`))
                .filter(tile => !!tile)
                .forEach(tile => {
                    this.history
                        .updateMap(this.tiles, tile.hash, undefined, 'Remove tile')
                        .onDone(this.onCreateOrRemoveTile.bind(this))
                        .commit()
                })
        })
    }

    /** An absolute grid turns inside its own cell, as in the game, so the result still tiles. */
    public turn(turn: Turn): void {
        if (this.isEmpty()) return

        // A thruster needs open space to its south. Where the platform's own
        // tiles block it, the game builds none of the blueprint.
        const thruster = this.entities.find(e => e.type === 'thruster')
        if (thruster && !this.tiles.isEmpty() && turn !== 'flip-horizontal') {
            throw new IllegalFlipError('a thruster only works facing south')
        }

        const rotates = isRotation(turn)
        const origin = this.exportOrigin
        const half = this.tileOffset()
        const grid = this.snapToGrid
        const absolute = grid !== undefined && this.absoluteSnapping
        const pivot = this.pivotFor()
        const from = absolute ? origin : pivot
        const land = (p: IPoint): IPoint => {
            const to = turnPoint(
                { x: p.x - from.x, y: p.y - from.y },
                turn,
                absolute ? grid : undefined
            )
            return { x: to.x + from.x, y: to.y + from.y }
        }

        const placements = new Map<number, Placement>()
        for (const [number, entity] of this.entities) {
            const copy = rotates
                ? entity.getRotatedCopy(turn === 'rotate-counterclockwise')
                : entity.getFlippedCopy(turn === 'flip-vertical')
            placements.set(number, { ...copy.placement, position: land(entity.position) })
        }
        const tiles = this.tiles.valuesArray().map(tile => {
            const to = land({ x: tile.x + half.x, y: tile.y + half.y })
            return new Tile(turnedTile(tile.name), to.x - half.x, to.y - half.y)
        })

        this.history.transaction('Turn blueprint', () => {
            this.layoutStore.layout = {
                placements: new Map([...this.entities].map(([n, e]) => [n, e.placement])),
                tiles: this.tiles.valuesArray(),
            }
            this.history
                .updateValue(this.layoutStore, 'layout', { placements, tiles }, 'Turn blueprint')
                .onDone(layout => this.applyLayout(layout))
                .commit()
            if (grid && rotates) this.snapToGrid = { x: grid.y, y: grid.x }
            if (absolute) {
                const now = this.exportOrigin
                const offset = this.gridPositionOffset
                this.gridPositionOffset = {
                    x: offset.x + now.x - origin.x,
                    y: offset.y + now.y - origin.y,
                }
            }
        })
    }

    private applyLayout(layout: Layout | undefined): void {
        if (layout === undefined) throw new Error('turned to or from no layout')
        const before = this.getMiddle()
        for (const [number, placement] of layout.placements) {
            this.entities.get(number)?.place(placement)
        }
        this.entityPositionGrid.rebuild()
        // Their listeners belong to the canvas that the turn replaces.
        for (const tile of this.tiles.values()) tile.removeAllListeners()
        this.tiles.clear()
        for (const tile of layout.tiles) this.tiles.set(tile.hash, tile)
        const after = this.getMiddle()
        this.emit('turn', { x: after.x - before.x, y: after.y - before.y })
    }

    /** Rail sizes here differ from the game's, so a load can draw entities half a tile off. */
    private tileOffset(): IPoint {
        const entity = this.entities.find(
            e => !e.type.includes('rail') && !e.entityData.flags?.includes('placeable-off-grid')
        )
        if (!entity) {
            const { x, y } = this.exportOrigin
            return { x: x - Math.floor(x), y: y - Math.floor(y) }
        }
        const off = (at: number, size: number): number => Math.abs(at - size / 2) % 1
        return {
            x: off(entity.position.x, entity.size.x),
            y: off(entity.position.y, entity.size.y),
        }
    }

    /** Reused while the blueprint stays near it, so that turning back restores every position. */
    private pivotFor(): IPoint {
        // The game lays a platform out from its hub, so the hub stays put.
        const hub = this.entities.find(e => e.type === 'space-platform-hub')
        if (hub) return { ...hub.position }

        const { x, y } = this.getMiddle()
        const rail = this.getFirstRailRelatedEntityPos()
        const last = this.turnPivot
        if (last && Math.abs(last.x - x) <= 2 && Math.abs(last.y - y) <= 2) return last
        this.turnPivot = turnPivotNear({ x, y }, rail, this.tileOffset())
        return this.turnPivot
    }

    private onCreateOrRemoveTile(newValue: Tile | undefined, oldValue: Tile | undefined): void {
        if (oldValue) {
            oldValue.destroy()
        }

        if (newValue) {
            this.emit('create-tile', newValue)
        } else if (oldValue) {
            // Mirrors onCreateOrRemoveEntity's 'remove-entity' - a tile
            // deletion moves the blueprint's minimum corner just as an
            // entity's does, and BlueprintAlignment's Grid position display
            // reads that corner (#243 review).
            this.emit('remove-tile')
        }
    }

    private get nextEntityNumber(): number {
        const nr = this.m_nextEntityNumber
        this.m_nextEntityNumber += 1
        return nr
    }

    /**
     * Where a cardinal straight rail on the same 2-tile grid as the first rail
     * would be, which is on odd coordinates in the game. Each rail type has its
     * own half of that grid, so a rail's own position will not do. The game
     * builds a landing pad and its bays on even coordinates of the same grid.
     */
    public getFirstRailRelatedEntityPos(): IPoint | undefined {
        for (const [, e] of this.entities) {
            const pad = e.type === 'cargo-bay' || e.type === 'cargo-landing-pad'
            const half = pad ? { x: 0, y: 0 } : railHalf(e.type, e.direction)
            if (half) {
                return { x: e.position.x + half.x - 1, y: e.position.y + half.y - 1 }
            }
        }
        return undefined
    }

    public isEmpty(): boolean {
        return this.entities.isEmpty() && this.tiles.isEmpty()
    }

    /** Full tile extents. Export centering keeps its existing occupancy sizes;
     * the Grid position reading, which passes `tileShift`, uses the game's
     * measured tile sizes instead. */
    private footprintData(tileShift?: IPoint): { x: number; y: number; w: number; h: number }[] {
        return [
            ...this.entities.valuesArray().map(e => {
                const size = tileShift ? getEntityGridSize(e.entityData, e.direction) : e.size
                return { x: e.position.x, y: e.position.y, w: size.x, h: size.y }
            }),
            ...this.tiles.valuesArray().map(t => ({
                x: t.x + (tileShift?.x ?? 0),
                y: t.y + (tileShift?.y ?? 0),
                w: 1,
                h: 1,
            })),
        ]
    }

    /** The minimum corner of a `footprintData()` set - each entry's own edge,
     * not its centre. Empty input answers `Infinity` on both axes; every
     * caller here already guards on `isEmpty()` first. */
    private minCorner(data: { x: number; y: number; w: number; h: number }[]): IPoint {
        return {
            x: data.reduce((min, d) => Math.min(min, d.x - d.w / 2), Infinity),
            y: data.reduce((min, d) => Math.min(min, d.y - d.h / 2), Infinity),
        }
    }

    private getCenter(): IPoint {
        const { x, y } = this.getMiddle()
        return { x: Math.round(x), y: Math.round(y) }
    }

    private getMiddle(): IPoint {
        if (this.isEmpty()) return { x: 0, y: 0 }

        const data = this.footprintData()
        const min = this.minCorner(data)
        const maxX = data.reduce((max, d) => Math.max(max, d.x + d.w / 2), -Infinity)
        const maxY = data.reduce((max, d) => Math.max(max, d.y + d.h / 2), -Infinity)

        return { x: (min.x + maxX) / 2, y: (min.y + maxY) / 2 }
    }

    /** behaves like in Factorio 0.17.14 */
    /**
     * The icons `serialize()` exports for a blueprint carrying none of its
     * own - including the "back to auto" case `setIcon`'s own doc comment
     * describes, where clearing every slot by hand is a deliberate return to
     * this.
     *
     * Computed and handed back rather than written anywhere. It used to
     * write: first straight into `this.icons` (a plain Map, no History
     * involved), then - to make that undoable, which was the right call for
     * the bypass - through `setIcon` and History. But `serialize()` is what
     * calls this, so copying became a write, and `commitTransaction` trims
     * the redo stack before pushing: on a blueprint with no icons of its own,
     * three edits, three undos and then one Ctrl+C threw all three redos
     * away. The share URL and ExportDialog serialize too, so a read the user
     * never asked for could cost them their redo stack (#243 review).
     *
     * Writing nothing also takes the escalation in #255 off this path for
     * good. `getIconPairs` skips every entity with no `minable.result`, so a
     * blueprint of nothing but a `space-platform-hub` produced an empty list
     * and threw on `iconPairs[0][0]` (#254) - between a `startTransaction`
     * and its `commitTransaction`, which left the transaction open and killed
     * undo for the rest of the session. There is no transaction here to leave
     * open now, and the empty list is handled below on its own terms besides.
     *
     * So an auto icon stays a derived reading of what the blueprint holds,
     * the way `getGridPositionDisplay()` is: `this.icons` carries only what
     * someone actually chose.
     */
    private computeAutoIcons(): Map<1 | 2 | 3 | 4, ISignal> {
        const icons = new Map<1 | 2 | 3 | 4, ISignal>()
        if (this.isEmpty()) return icons

        /*
            A local writer again, unlike the version that routed through the
            class's own `setIcon` - that one existed to put these into
            History, which is the write this no longer does. It derives the
            same `{name, type: deriveSignalType(name)}` the class's setter
            does for a fresh name (issue #264); nothing parsed is being
            re-derived here, since this only ever runs when the blueprint
            carried no icons to trust.
        */
        const setIcon = (index: 1 | 2 | 3 | 4, name: string): void => {
            icons.set(index, { name, type: deriveSignalType(name) })
        }

        /** returns [iconName, count][] */
        const getIconPairs = (
            tilesOrEntities: (Tile | Entity)[],
            getItemName: (name: string) => string | undefined
        ): [string, number][] => [
            ...tilesOrEntities.reduce<Map<string, number>>((map, tileOrEntity) => {
                const itemName = getItemName(tileOrEntity.name)
                // nothing to show for an entity no item mines into or places
                if (itemName === undefined) return map
                const count = map.get(itemName)
                return map.set(itemName, count === undefined ? 0 : count + 1)
            }, new Map()),
        ]

        if (!this.entities.isEmpty()) {
            const getSize = (name: string): number => {
                const e_size = getEntitySize(FD.entities[need(FD.items[name], 'place_result')])
                return e_size.x * e_size.y
            }
            const getItemScore = (item: [string, number]): number => getSize(item[0]) * item[1]

            const iconPairs = getIconPairs(this.entities.valuesArray(), Entity.getItemName).sort(
                (a, b) => getItemScore(b) - getItemScore(a)
            )

            if (iconPairs.length === 0) {
                // No entity here can be mined into an item - name the icon
                // after the first entity anyway rather than leaving the
                // blueprint iconless (#254).
                setIcon(1, this.entities.valuesArray()[0].name)
            } else {
                setIcon(1, iconPairs[0][0])
                if (
                    iconPairs[1] &&
                    getSize(iconPairs[1][0]) > 1 &&
                    getItemScore(iconPairs[1]) * 2.5 > getItemScore(iconPairs[0])
                ) {
                    setIcon(2, iconPairs[1][0])
                }
            }
        } else if (!this.tiles.isEmpty()) {
            const iconPairs = getIconPairs(this.tiles.valuesArray(), Tile.getItemName).sort(
                (a, b) => b[1] - a[1]
            )

            // Defensive only: every current tile has an item, and Factorio has
            // no tile signal type to use as a schema-valid fallback.
            if (iconPairs.length > 0) {
                setIcon(1, iconPairs[0][0])
            }
        }

        return icons
    }

    /**
     * The schedule the locomotive with this entity number is on, or undefined for
     * one that is on none.
     *
     * A schedule lives on the blueprint rather than on the entity - `schedules` is
     * a top-level list of `{locomotives, schedule}` - so this is the only way an
     * `Entity` can reach its own.
     */
    public getSchedule(entityNumber: number): ScheduleData | undefined {
        return this.scheduleStore.schedules?.find(s => s.locomotives.includes(entityNumber))
            ?.schedule
    }

    /**
     * Puts a locomotive on `schedule`, or takes it off whatever it was on when
     * that is undefined.
     *
     * Three behaviours here are measured rather than chosen, from
     * `tools/oracle/fixtures/copy-settings-schedule.json`:
     *
     * - it **replaces**. A locomotive already on a schedule is taken off that one
     *   first, so nothing merges.
     * - **undefined clears**, and is a real case rather than a no-op: the game's
     *   own copy from a locomotive with no schedule empties the target's, and the
     *   resulting blueprint has no `schedules` key at all.
     * - locomotives holding the **same** schedule share one entry, the way the
     *   game writes it, rather than getting one entry each.
     *
     * The sameness test is a JSON compare, which is exact for the case that
     * matters - a paste assigns the source's own schedule object, so the two
     * stringify identically. A separately built but equal schedule whose keys are
     * in another order would get its own entry, which is still valid output.
     */
    public setSchedule(entityNumber: number, schedule: ScheduleData | undefined): void {
        const key = schedule === undefined ? undefined : JSON.stringify(schedule)

        const next = (this.scheduleStore.schedules ?? [])
            .map(s => ({
                ...s,
                locomotives: s.locomotives.filter(n => n !== entityNumber),
            }))
            .filter(s => s.locomotives.length > 0)

        if (key !== undefined) {
            const existing = next.find(s => JSON.stringify(s.schedule) === key)
            if (existing) {
                existing.locomotives = [...existing.locomotives, entityNumber]
            } else {
                next.push({ locomotives: [entityNumber], schedule: schedule as ScheduleData })
            }
        }

        /*
            Absent rather than empty when nothing is left, so a blueprint that has
            had its last schedule removed serializes without the key, the way one
            that never had any does.
        */
        this.history
            .updateValue(
                this.scheduleStore,
                'schedules',
                next.length > 0 ? next : undefined,
                'Change train schedule'
            )
            /*
                On the history entry rather than after `commit`, so an undo or
                redo says so too. Only this locomotive's schedule changed: the
                others on its old or new entry keep the same stops.
            */
            .onDone(() => this.entities.get(entityNumber)?.emit('schedule'))
            .commit()
    }

    /** The canvas point that an export writes as (0, 0). */
    public get exportOrigin(): IPoint {
        const centre = this.computeExportCenter()
        const offset = this.gridPositionOffset
        return { x: centre.x - offset.x, y: centre.y - offset.y }
    }

    /** Whether an export keeps the coordinates the blueprint was loaded with. */
    public get keepsSourceOrigin(): boolean {
        return this.sourceOrigin !== undefined
    }

    /** The point `serialize()` and `getGridPositionDisplay()` both measure
     * from: the blueprint's own origin where that has to be kept, or else
     * `getCenter()` plus the rail-parity nudge. */
    private computeExportCenter(): IPoint {
        if (this.sourceOrigin) return { ...this.sourceOrigin }

        const center = this.getCenter()
        const firstRailPos = this.getFirstRailRelatedEntityPos()

        if (firstRailPos) {
            // To the nearest centre that leaves that place on an odd coordinate.
            // That can be half a tile, which undoes the one a load can add.
            const nudge = (n: number): number => {
                const up = (((n - 1) % 2) + 2) % 2
                return up > 1 ? up - 2 : up
            }
            center.x += nudge(firstRailPos.x - center.x)
            center.y += nudge(firstRailPos.y - center.y)
        }

        return center
    }

    /**
     * What "Grid position" should display right now - measured directly
     * against the game rather than inferred from a screenshot (the #222
     * mistake `probe-blueprint-grid-position.mjs`'s own header describes):
     * typing a target into the field there moves every entity so that the
     * floored, negated minimum corner of the blueprint's own content equals
     * what was typed, and re-importing the result reproduces the same
     * number. That is this formula, applied to what this model would
     * currently export - `-floor(min x/y)` over every entity's and tile's
     * position, offset by `gridPositionOffset` exactly the way `serialize()`
     * offsets `computeExportCenter()`'s result, so the two stay in lockstep
     * without duplicating that arithmetic.
     *
     * Reads the minimum corner through `minCorner(footprintData(half))`,
     * using runtime tile edges rather than each entity's own centre.
     * The two used to disagree without anything here
     * being able to tell: every case measured so far used 1x1 entities on a
     * half-integer centre, where centre-floor and edge-floor land on the
     * same tile by construction. `tools/oracle/fixtures/blueprint-grid-
     * position-gui.json` (`entityEdgesAndTiles` the sole surviving reading
     * of five tried) settles which one the game actually reads, and a
     * single multi-tile entity - `assembling-machine-1`, a 3x3, at
     * (10.5, 10.5) - is what separates them: edge-based gives 2, a
     * centre-based reading gives 1 (#243 review).
     *
     * No longer special-cases an empty blueprint to `{0, 0}` outright - the
     * formula already answers correctly there once `min`/`center` both fall
     * back to `{0, 0}` rather than being skipped, since `-floor(0 - 0 +
     * offset.x)` reproduces whatever was typed into an empty blueprint
     * exactly the way a non-empty one does. The old early return ignored
     * `gridPositionOffset` entirely, so typing a target on an empty
     * blueprint committed the offset correctly and then immediately
     * displayed `{0, 0}` back at the user on the very refresh that commit
     * triggers - the value they just typed visibly reset in front of them,
     * with every entity placed afterwards still exporting shifted by it and
     * nothing on screen saying why (#243 review).
     *
     * Rails use measured runtime tile sizes via `getEntityGridSize` (#393).
     * Placement and selection keep their separate `getEntitySize` rectangles;
     * tests/rail-footprints.spec.ts records why those must not change.
     */
    public getGridPositionDisplay(): IPoint {
        const center = this.isEmpty() ? { x: 0, y: 0 } : this.computeExportCenter()
        const offset = this.gridPositionOffset
        // Tiles are floored on their own in `serialize()`, so where the centre
        // is on a half tile they sit half a tile further on than they are drawn.
        const half = { x: center.x - Math.floor(center.x), y: center.y - Math.floor(center.y) }
        const min = this.isEmpty() ? { x: 0, y: 0 } : this.minCorner(this.footprintData(half))

        return {
            x: -Math.floor(min.x - center.x + offset.x),
            y: -Math.floor(min.y - center.y + offset.y),
        }
    }

    public serialize(): IBlueprint {
        const entityInfo = this.entities.valuesArray().map(e => e.serialize())
        const wires = this.wireConnections.serializeBpWires()
        const center = this.computeExportCenter()

        /*
            "Grid position"'s whole effect - see gridPositionOffsetStore's doc
            comment for why this has to land here, after the real centre (and
            its rail-parity nudge) are both settled, rather than as a move
            applied to entities/tiles beforehand: a recentre on the bounding
            box is blind to any translation of everything inside that box by
            the same amount, so the shift can only survive by being applied
            to the number doing the subtracting, once, after that number is
            final.
        */
        const offset = this.gridPositionOffset
        center.x -= offset.x
        center.y -= offset.y

        for (const e of entityInfo) {
            e.position.x -= center.x
            e.position.y -= center.y
        }
        const tileInfo = this.tiles.valuesArray().map(tile => ({
            position: {
                x: Math.floor(tile.x) - Math.floor(center.x),
                y: Math.floor(tile.y) - Math.floor(center.y),
            },
            name: tile.name,
        }))
        /*
            A blueprint carrying no icons of its own exports the auto set
            instead - the same reading `generateIcons` used to write into the
            model from here, now computed and used without touching it, so
            serializing stays a read (see `computeAutoIcons`, #243 review).

            The stored signal goes out as it came in. Nothing is re-derived
            here: an auto icon got its type inside `computeAutoIcons`, and a
            parsed one has carried the blueprint's own choice since the
            constructor.
        */
        const icons = this.icons.size ? this.icons : this.computeAutoIcons()
        const iconData = [...icons.entries()].map(([index, signal]) => ({
            signal: { ...signal },
            index,
        }))
        /*
            Measured against Factorio 2.0.77 (issue #226, tools/oracle/probe-
            blueprint-snapping.mjs), not reasoned about - the first version of
            this comment guessed `position-relative-to-grid` belongs to
            Relative mode from three hand-decoded strings, and the guess was
            wrong. The game writes the position under Absolute snapping and
            omits it under Relative; `tools/oracle/fixtures/blueprint-
            snapping.json` is the measured table this reads back to zero
            disagreements, the current condition disagreed on three of seven
            grid-bearing rows. Factorio omits each field at its own default
            (`snap-to-grid` off, `absolute-snapping` false, `position-
            relative-to-grid` `{0, 0}`) rather than writing it in both modes,
            and the two alignment fields both need `snap-to-grid` present
            before they mean anything - so this can't just forward the boxed
            stores the way `label`/`description` do, or turning `snap-to-grid`
            back off would leave a stale `absolute-snapping: true` behind from
            before it was.
        */
        const snapToGrid = this.snapToGridStore.snapToGrid
        const absoluteSnapping = this.absoluteSnappingStore.absoluteSnapping ?? false
        const positionRelativeToGrid = this.positionRelativeToGridStore.positionRelativeToGrid
        /*
            Unset only, not "or equals {0, 0}" - tests/blueprint-snapping.spec.ts's
            origin case pins that an explicit `{0, 0}` a blueprint arrived with
            passes straight through rather than being stripped as if it matched
            the game's own omit-at-origin behaviour. That is a deliberate
            difference from the game: this layer round-trips what it was given,
            and only an absent position (never set at all) counts as "nothing to
            write" here.
        */
        const positionIsUnset = positionRelativeToGrid === undefined

        return {
            icons: iconData,
            entities: this.entities.isEmpty() ? undefined : entityInfo,
            tiles: this.tiles.isEmpty() ? undefined : tileInfo,
            item: 'blueprint',
            version: getFactorioVersion(),
            label: this.name,
            description: this.description,
            schedules: this.scheduleStore.schedules,
            parameters: this.parameters,
            stock_connections: this.stockConnections,
            'absolute-snapping': snapToGrid && absoluteSnapping ? true : undefined,
            'snap-to-grid': snapToGrid,
            'position-relative-to-grid':
                snapToGrid && absoluteSnapping && !positionIsUnset
                    ? positionRelativeToGrid
                    : undefined,
            wires,
        }
    }
}

function getOffset(data: Partial<IBlueprint>): IPoint {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    const comp = (x: number, y: number, w: number, h: number): void => {
        minX = Math.min(minX, x - w / 2)
        minY = Math.min(minY, y - h / 2)
        maxX = Math.max(maxX, x + w / 2)
        maxY = Math.max(maxY, y + h / 2)
    }

    if (data.entities) {
        for (const entity of data.entities) {
            if (FD.entities[entity.name]?.flags?.includes('placeable-off-grid')) continue

            const dirMult =
                data.version !== undefined && data.version < getFactorioVersion(2, 0, 0) ? 2 : 1
            const size = getEntityAlignSize(
                FD.entities[entity.name],
                (entity.direction || 0) * dirMult
            )
            comp(entity.position.x, entity.position.y, size.x, size.y)
        }
    } else if (data.tiles) {
        for (const tile of data.tiles) {
            comp(tile.position.x + 0.5, tile.position.y + 0.5, 1, 1)
        }
    }

    if (minX === Infinity) {
        return { x: 0, y: 0 }
    }

    // The offset takes into account that the center of the blueprint might be shifted
    return {
        x: -Math.floor((minX + maxX) / 2) + (minX % 1),
        y: -Math.floor((minY + maxY) / 2) + (minY % 1),
    }
}

export { Blueprint, getFactorioVersion }
