import { Text, Container, FederatedPointerEvent } from 'pixi.js'
import EventEmitter from 'eventemitter3'
import FD from '../../../core/factorioData'
import G from '../../../common/globals'
import F from '../../controls/functions'
import { Slot } from '../../controls/Slot'
import { styles } from '../../style'
import { Entity, EntityEvents, IFilterSlot } from '../../../core/Entity'

/** Module Slots for Entity */
export class Filters extends Container<Slot<number>> {
    /* Blueprint Splitters
    ########################
    entity_number: 1
    filter: "assembling-machine-2"
    input_priority: "right"
    name: "express-splitter"
    output_priority: "left"
    position: { x: -0.5, y: 0 }
    // Filter Slots: 1
    // Filter Count: N/A
    */

    /* Blueprint Filter Inserters
    ########################
    entity_number: 1
    filters: Array(2)
        0: {index: 1, name: "long-handed-inserter"}
        1: {index: 2, name: "inserter"}
    name: "filter-inserter"
    override_stack_size: 3
    position: {x: -1, y: 0}
    // Filter Slots: 5
    // Filter Count: N/A >> Does not need to be written
    ########################
    entity_number: 2
    filters: Array(1)
        0: {index: 1, name: "express-transport-belt"}
    length: 1
    name: "stack-filter-inserter"
    override_stack_size: 10
    position: {x: 0, y: 0}
    // Filter Slots: 1
    // Filter Count: N/A >> Does not need to be written
    */

    /* Blueprint Logist Chests
    ########################
    entity_number: 2
    name: "storage-chest"
    position: {x: 0, y: 0}
    request_filters: Array(1)
        0: {index: 1, name: "assembling-machine-2", count: 0}
    // Filter Slots: 1
    // Filter Count: N/A >> Needs to be written as 0
    ########################
    entity_number: 4
    name: "requester-chest"
    position: {x: 0, y: 2}
    request_filters: Array(1)
        0: {index: 1, name: "storage-chest", count: 50}
    request_from_buffers: true
    // Filter Slots: 12
    // Filter Count: Stack Size
    ########################
    entity_number: 5
    name: "buffer-chest"
    position: {x: 0, y: 1}
    request_filters: Array(2)
        0: {index: 1, name: "assembling-machine-2", count: 50}
        1: {index: 2, name: "assembling-machine-3", count: 10}
    // Filter Slots: 12
    // Filter Count: Stack Size
    */

    /** Blueprint Editor Entity reference */
    private readonly m_Entity: Entity

    /** Field to indicate whether counts shall be shown (Used for 2 chests) */
    private readonly m_Amount: boolean

    /** Field to hold data for module visualization */
    /*
        One entry per slot, so an empty slot is present with no name. Entity's
        setter is built for exactly this and strips the empty entries on the way
        in - those with no name, quality or comparator.
    */
    private m_Filters: IFilterSlot[] = []

    /**
     * Slots to a row. Six is what every filter dialog used to draw, and is still
     * what the inserter one wants - its five slots fit a single row. The logistic
     * chests pass the game's own `logistic_slots_per_row` instead, since their
     * grid is large enough for the width to matter (issue #93).
     */
    private readonly m_Columns: number

    /**
     * Slots drawn, fixed when they are created.
     *
     * `Entity.filterSlots` is not constant for a logistic chest - it is a floor
     * raised to whatever the chest is holding, so clearing a filter above the
     * floor lowers it. The slots themselves are only ever built once, in the
     * constructor, so re-reading it would leave `m_Filters` shorter than the
     * children `m_UpdateSlots` walks and throw on the first one past the end.
     * A chest arriving with a request at index 45 and having it cleared did
     * exactly that (issue #93).
     */
    private readonly m_SlotCount: number

    public constructor(
        entity: Entity,
        amount = false,
        columns = 6,
        slotCount = entity.filterSlots
    ) {
        super()

        // Store entity data reference for later usage
        this.m_Entity = entity
        this.m_Amount = amount
        this.m_Columns = columns
        this.m_SlotCount = slotCount

        // Get filters from entity
        this.m_UpdateFilters()

        // Create slots for entity
        for (let slotIndex = 0; slotIndex < this.m_Filters.length; slotIndex++) {
            const slot = new Slot<number>(slotIndex)
            slot.position.set(
                Math.floor((slotIndex % this.m_Columns) * 38),
                Math.floor(slotIndex / this.m_Columns) * 38
            )
            slot.on('pointerdown', this.onSlotPointerDown, this)
            this.addChild(slot)
        }
        this.m_UpdateSlots()

        // Listen to filter changes on entity
        this.onEntityChange('filters', () => {
            this.m_UpdateFilters()
            this.m_UpdateSlots()
        })
    }

    private onEntityChange<T extends EventEmitter.EventNames<EntityEvents>>(
        event: T,
        fn: EventEmitter.EventListener<EntityEvents, T>
    ): void {
        this.m_Entity.on(event, fn)
        this.once('destroyed', () => this.m_Entity.off(event, fn))
    }

    /**
     * Update filter count
     * @param index - Index of filter
     * @param count - New count
     */
    public updateFilter(index: number, count: number): void {
        if (this.m_Filters[index].count === count) return
        this.m_Filters[index].count = count
        this.m_Entity.dialogFilters = this.m_Filters
        this.m_UpdateSlots()
    }

    /**
     * Return filter count of specific filter
     * @param index Index of filter
     */
    public getFilterCount(index: number): number | undefined {
        // Undefined for a filter with no stack count, which a logistic section
        // filter is free to be - ChestEditor reads that as "hide the count
        // controls" and has always had the check for it.
        return this.m_Filters[index].count
    }

    /** Update local filters array */
    private m_UpdateFilters(): void {
        /*
            Never below the slots on screen, and never below what the entity is
            holding either - a write while the dialog is open can push a filter
            past the grid, and an entry with nowhere to draw is better than one
            the array does not have at all.
        */
        /*
            The `if (slots > 0)` this replaces left m_Filters unassigned entirely
            for an entity with no filter slots, and the constructor reads
            `this.m_Filters.length` on the next line - so that case threw on
            undefined rather than drawing an empty grid. Building the array
            unconditionally answers it: `Array.from({ length: 0 })` is `[]`, both
            loops below then do nothing, and the constructor's own loop does not
            run either. Identical for every slots > 0, which is every entity that
            reaches this dialog today.
        */
        const slots = Math.max(this.m_SlotCount, this.m_Entity.filterSlots)
        this.m_Filters = Array.from<IFilterSlot>({ length: slots })
        const filters = this.m_Entity.dialogFilters
        if (filters !== undefined) {
            // No slot can hold these, and one far past the end would make the
            // array as long as the number the blueprint names.
            const last = Math.max(slots, FD.utilityConstants.max_logistic_filter_count)
            for (const item of filters) {
                if (!Number.isInteger(item.index) || item.index < 1 || item.index > last) continue
                /*
                    A quality-only filter keeps its quality and comparator here,
                    because this list is sent back whole when any slot changes
                    and the setter would read that slot as empty without them
                    (issue #493). A named filter does not need to: the setter
                    keeps those fields while the slot holds the same item.
                */
                this.m_Filters[item.index - 1] =
                    item.name === undefined
                        ? {
                              index: item.index,
                              name: item.name,
                              count: item.count,
                              quality: item.quality,
                              comparator: item.comparator,
                          }
                        : { index: item.index, name: item.name, count: item.count }
            }
        }
        for (let slotIndex = 0; slotIndex < slots; slotIndex++) {
            this.m_Filters[slotIndex] =
                this.m_Filters[slotIndex] === undefined
                    ? { index: slotIndex + 1, name: undefined }
                    : this.m_Filters[slotIndex]
        }
    }

    /**
     * The icon of a slot with no amount: the item, the filter's quality and its
     * comparator. A quality-only filter has no item, and used to look like an
     * empty slot (#555), so its quality is drawn at full size and its comparator
     * always, `= normal` and `≠ normal` being near opposites. Beside an item,
     * the plain `= normal` that nearly every filter carries is left out, and one
     * with no quality says "Any", because it takes every quality (#503).
     *
     * The layout is this editor's own. How the game's filter slot looks has not
     * been measured.
     */
    private static createFilterIcon({ name, quality, comparator }: IFilterSlot): Container {
        const icon = new Container()
        if (name !== undefined) {
            icon.addChild(F.SafeIcon(name, () => F.CreateIcon(name)))
            if (quality === 'normal' && (comparator ?? '=') === '=') return icon
            if (quality !== undefined) icon.addChild(F.CreateCornerQuality(quality))
        } else if (quality !== undefined) {
            const badge = F.SafeIcon(quality, () => F.CreateIcon(quality))
            badge.label = `quality:${quality}`
            icon.addChild(badge)
        }

        const isAny = name !== undefined && quality === undefined
        const text = new Text({
            text: isAny ? 'Any' : (comparator ?? '='),
            style: styles.icon.amount,
        })
        text.anchor.set(1, 1)
        text.position.set(17, 17)
        icon.addChild(text)
        return icon
    }

    /** Update slot icons */
    private m_UpdateSlots(): void {
        const held = new Map(this.m_Entity.dialogFilters?.map(filter => [filter.index, filter]))
        for (const slot of this.children) {
            const slotIndex = slot.data
            const slotFilter = this.m_Filters[slotIndex]

            if (!this.m_Amount) {
                /*
                    A named filter's quality is read from the entity, because
                    m_Filters leaves it out on purpose: a quality there would be
                    written onto whatever item is picked next.
                */
                const filter = slotFilter.name === undefined ? slotFilter : held.get(slotIndex + 1)
                const { name, quality, comparator } = filter ?? slotFilter
                const isSet = (name ?? quality ?? comparator) !== undefined
                const key = isSet ? [name, quality, comparator].join() : undefined
                if (slot.iconName === key) continue

                slot.content = isSet
                    ? Filters.createFilterIcon({ index: slotIndex + 1, name, quality, comparator })
                    : undefined
                slot.iconName = key
            } else if (slotFilter.name === undefined) {
                if (slot.content !== undefined) {
                    slot.content = undefined
                }
            } else {
                /*
                    Read into a local: TypeScript drops a narrowing of
                    `slotFilter.name` inside the callbacks below, since it
                    cannot prove the property does not change in between.
                */
                const name = slotFilter.name
                if (slot.content !== undefined) {
                    const text = slot.children[1] as Text
                    /*
                        `?? 1` matches what was actually drawn, not a
                        guess: the icon below is built by
                        CreateIconWithAmount, whose `amount` defaults to
                        1, so a filter with no count rendered as "1".
                        Comparing against "undefined" would have made
                        every such slot look stale and rebuild forever.
                    */
                    if (text.text !== (slotFilter.count ?? 1).toString()) {
                        slot.content = undefined
                    }
                }
                /*
                    `CreateIconWithAmount` fills a container rather than
                    answering one, so the container is built here and
                    handed back from the callback. A throw part way
                    through leaves a half-filled container behind, which
                    is why `SafeIcon`'s empty one is used instead of the
                    local.
                */
                slot.content = F.SafeIcon(name, () => {
                    const container = new Container()
                    F.CreateIconWithAmount(container, -16, -16, name, slotFilter.count)
                    const quality = held.get(slotIndex + 1)?.quality ?? 'normal'
                    if (quality !== 'normal') container.addChild(F.CreateCornerQuality(quality))
                    return container
                })
            }
        }

        this.emit('changed')
    }

    /** Slot pointer down event handler */
    private readonly onSlotPointerDown = (e: FederatedPointerEvent): void => {
        e.stopPropagation()
        const slot = e.target as Slot<number>
        const index = slot.data
        if (e.button === 0) {
            if (!this.m_Amount || this.m_Filters[index].name === undefined) {
                this.emit('selection-started')
                const isChest =
                    this.m_Entity.type === 'logistic-container' ||
                    this.m_Entity.type === 'infinity-container'
                const held = this.m_Entity.dialogFilters?.find(filter => filter.index === index + 1)
                const inv = G.UI.createInventory(
                    'Select Filter',
                    this.m_Entity.acceptedFilters,
                    (name, { quality, comparator }) => {
                        this.m_Filters[index].name = name
                        // Written even when undefined, which is what clears the
                        // held quality when "any" is picked.
                        this.m_Filters[index].quality = quality
                        this.m_Filters[index].comparator = comparator
                        if (this.m_Amount) {
                            this.m_Filters[index].count = FD.items[name].stack_size
                        }
                        this.m_Entity.dialogFilters = this.m_Filters

                        if (this.m_Amount) {
                            this.emit('selected', index, this.m_Filters[index].count)
                        }
                    },
                    true,
                    {
                        /*
                            An empty slot starts at `= normal`, what the game's
                            own exports nearly always hold. A chest gets no
                            "any" and no comparator: the game will not request
                            an item at anything but one exact quality
                            (tools/oracle/fixtures/request-quality.json).
                        */
                        initial: held ?? { quality: 'normal' },
                        comparator: !isChest,
                        // A chest holds one request for each item and quality.
                        // The game drops the first of two that match (#710,
                        // tools/oracle/fixtures/request-quality.json).
                        // Read at each ask, as undo can bring one back meanwhile.
                        isTaken: isChest
                            ? (name, { quality }) =>
                                  (this.m_Entity.dialogFilters ?? []).some(
                                      other =>
                                          other.index !== index + 1 &&
                                          other.name === name &&
                                          (other.quality ?? 'normal') === quality
                                  )
                            : undefined,
                    }
                )
                inv.on('close', () => this.emit('selection-ended'))
            } else {
                if (this.m_Amount) {
                    this.emit('selected', index, this.m_Filters[index].count)
                }
            }
        } else if (e.button === 2) {
            // Clearing also takes a quality-only filter's fields, which are
            // all that would otherwise keep the slot set.
            this.m_Filters[index].name = undefined
            this.m_Filters[index].quality = undefined
            this.m_Filters[index].comparator = undefined
            this.m_Entity.dialogFilters = this.m_Filters
            if (this.m_Amount) {
                this.emit('selected', -1, 0)
            }
        }
    }
}
