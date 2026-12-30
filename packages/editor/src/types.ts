import { ColorWithAlpha } from './core/factorioData'

export interface IPoint {
    x: number
    y: number
}

export type NamedDirection = 'north' | 'east' | 'south' | 'west'
export type NamedDirection8Way =
    | NamedDirection
    | 'northeast'
    | 'southeast'
    | 'southwest'
    | 'northwest'

/** Interfaces and types for blueprint string JSON structure */
/*
    The full set `blueprintSchema.json` accepts. The last three arrived with
    Space Age and were missing here, which was only a type error rather than a
    runtime one - the values come from `JSON.parse`, so a `space-location`
    signal decoded and rendered while this type said it could not exist.
*/
export type SignalType =
    | 'item'
    | 'virtual'
    | 'fluid'
    | 'recipe'
    | 'entity'
    | 'space-location'
    | 'asteroid-chunk'
    | 'quality'

export type WireColor = 'copper' | 'red' | 'green'

export interface ISignal {
    name?: string
    type?: SignalType
    /** Absent at normal, which is how the game writes it. */
    quality?: string
}

/** If not specified, defaults to "<" */
export type ComparatorString = '<' | '>' | '≤' | '≥' | '=' | '≠'

export interface ICondition {
    comparator?: ComparatorString
    constant?: number
    first_signal?: ISignal
    second_signal?: ISignal
}

export interface ItemFilter {
    index: number
    /** Absent on a quality-only filter, which 2.0 inserters can hold (issue #493). */
    name?: string
    quality?: string
    comparator?: ComparatorString
}

export interface InventoryWithFilters {
    bar?: number
    filters?: ItemFilter[]
}

export interface SplitterFilter {
    name: string
    quality?: string
    comparator?: ComparatorString
}

export interface IWireColor {
    /** Entity number */
    entity_id: number
    /** Entity side (1 or 2) for red or green wires */
    circuit_id?: number
    /** Entity side (0 or 1) for copper wires */
    wire_id?: number
}

export interface IConnSide {
    red?: IWireColor[]
    green?: IWireColor[]
    copper?: IWireColor[]
}

export interface IBPConnection {
    '1'?: IConnSide
    '2'?: IConnSide
    Cu0?: IWireColor[]
    Cu1?: IWireColor[]
}

export interface IConstantCombinatorFilter {
    index: number
    count: number
    signal: ISignal
}

export interface BlueprintItemIDAndQualityIDPair {
    name: string
    quality?: string
}

export interface InventoryPosition {
    inventory: defines.inventory
    stack: number
    count?: number
}

export interface ItemInventoryPositions {
    in_inventory?: InventoryPosition[]
    grid_count?: number
}

export interface BlueprintInsertPlan {
    id: BlueprintItemIDAndQualityIDPair
    items: ItemInventoryPositions
}

export interface LogisticFilter {
    index: number
    type?: SignalType
    name?: string
    quality?: string
    comparator?: ComparatorString
    count: number
    max_count?: number
    minimum_delivery_count?: number
    import_from?: string
}

export interface LogisticSection {
    index: number
    filters?: LogisticFilter[]
    group?: string
    multiplier?: number
    active?: number
}

/** An infinity chest's mode. The game refuses the whole string over any other value. */
export type LogisticMode =
    | 'active-provider'
    | 'passive-provider'
    | 'storage'
    | 'requester'
    | 'buffer'

export interface LogisticSections {
    sections?: LogisticSection[]
    trash_not_requested?: boolean
    request_from_buffers?: boolean
}

export interface SlotFilter {
    index: number
    name: string
}

export interface CircuitNetworkSelection {
    red?: boolean
    green?: boolean
}

export interface DeciderCombinatorCondition {
    first_signal?: ISignal
    first_signal_networks?: CircuitNetworkSelection
    second_signal?: ISignal
    second_signal_networks?: CircuitNetworkSelection
    constant?: number
    comparator?: ComparatorString
    compare_type?: CompareType
}

export interface DeciderCombinatorOutput {
    signal: ISignal
    copy_count_from_input?: boolean
    constant?: number
    networks?: CircuitNetworkSelection
}

export interface IDeciderCondition {
    /** pre 2.0 */
    comparator?: ComparatorString
    /** pre 2.0 */
    constant?: number
    /** pre 2.0 */
    copy_count_from_input?: boolean
    /** pre 2.0 */
    first_signal?: ISignal
    /** pre 2.0 */
    first_signal_networks?: CircuitNetworkSelection
    /** pre 2.0 */
    second_signal?: ISignal
    /** pre 2.0 */
    second_signal_networks?: CircuitNetworkSelection
    /** pre 2.0 */
    output_signal?: ISignal

    /** post 2.0 */
    conditions?: DeciderCombinatorCondition[]
    /** post 2.0 */
    outputs?: DeciderCombinatorOutput[]
    /**
     * The else branch, added in Factorio 2.1.9. The game writes the key whether
     * or not it holds anything, so a 2.1 blueprint normally carries it as `[]`.
     */
    else_outputs?: DeciderCombinatorOutput[]
}

/** When not specified, defaults to "*". */
export type ArithmeticOperation =
    | '+'
    | '-'
    | '*'
    | '/'
    | '%'
    | '^'
    | '<<'
    | '>>'
    | 'AND'
    | 'OR'
    | 'XOR'

export interface IArithmeticCondition {
    operation?: ArithmeticOperation
    constant?: number
    first_constant?: number
    second_constant?: number
    first_signal?: ISignal
    first_signal_networks?: CircuitNetworkSelection
    second_signal?: ISignal
    second_signal_networks?: CircuitNetworkSelection
    output_signal?: ISignal
}

/** Defaults to "select". */
export type SelectorCombinatorOperation =
    | 'select'
    | 'count'
    | 'random'
    | 'quality-transfer'
    | 'rocket-capacity'
    | 'stack-size'
    | 'quality-filter'

export type FilterPriority = 'left' | 'right'
export type FilterMode = 'whitelist' | 'blacklist'
export type DirectionType = 'input' | 'output'
export type InfinityMode = 'at-least' | 'at-most' | 'exactly' | 'add' | 'remove'

export interface IEntity {
    entity_number: number
    name: string
    position: IPoint

    /** direction, can be ommited if 0 */
    direction?: number // 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15
    /** direction type, only present if entity is of type underground-belt */
    type?: DirectionType
    /** flipped across the axis it faces; written only when true (see core/mirroring.ts) */
    mirror?: boolean
    /** absent means normal; a quality this editor does not know is kept as it is */
    quality?: string
    /** recipe name, only present if entity is of type assembling-machine or has fixed_recipe */
    recipe?: string
    recipe_quality?: string
    /** inventory size limitation, only present if entity has inventory_size */
    bar?: number
    /**
     * pre 2.0 this has type Record<string, number>,
     * post 2.0 this has type BlueprintInsertPlan[]
     *
     * keys are item names and value nr of items, only present if entity is locomotive or has module_specification
     * for the locomotive it represents fuel and for an entity with module_specification it represents modules
     */
    items?: Record<string, number> | BlueprintInsertPlan[]

    /** splitter input priority, only present if entity is of type splitter */
    input_priority?: FilterPriority
    /** splitter input priority, only present if entity is of type splitter */
    output_priority?: FilterPriority
    /**
     * pre 2.0 - type is string
     * post 2.0 - type is SplitterFilter
     *
     * splitter filter for output priority, only present if entity is of type splitter
     */
    filter?: string | SplitterFilter

    /** train stop station name, only present if entity is train-stop */
    station?: string
    /** trains limit, only present if entity is train-stop */
    manual_trains_limit?: number
    /** only present if entity is locomotive, train-stop or lamp */
    color?: ColorWithAlpha
    /** only present if entity type is lamp */
    always_on?: boolean
    /** only present if entity is locomotive, cargo_wagon or fluid_wagon */
    orientation?: number
    /** only present if entity is cargo_wagon */
    inventory?: InventoryWithFilters

    /** only present if entity is power-switch */
    switch_state?: boolean
    /** pre 2.0 - auto launch, only present if entity is rocket-silo */
    auto_launch?: boolean
    /** post 2.0 - auto launch, only present if entity is rocket-silo */
    launch_to_orbit_automatically?: boolean
    use_transitional_requests?: boolean
    /** override stack size, only present if entity is of type inserter */
    override_stack_size?: number
    /** only present if entity is of type inserter */
    filter_mode?: FilterMode
    /** only present if entity is of type inserter */
    use_filters?: boolean
    /** only present if entity is of type container, infinity-container, logistic-container, inserter or loader */
    filters?: ItemFilter[]
    /**
     * post 2.0 format is LogisticSections,
     * pre 2.0 is array of filters
     *
     * only present if entity is cargo-landing-pad, infinity-container, logistic-container, roboport, space-platform-hub
     */
    request_filters?:
        | {
              index: number
              name: string
              count?: number
          }[]
        | LogisticSections
    /** pre 2.0, moved to request_filters, only present if entity is requester-chest */
    request_from_buffers?: boolean

    /** only present if entity is programmable-speaker */
    alert_parameters?: {
        alert_message?: string
        icon_signal_id?: ISignal
        show_alert?: boolean
        show_on_map?: boolean
    }
    /** only present if entity is programmable-speaker */
    parameters?: {
        playback_volume?: number
        /** pre 2.0 */
        playback_globally?: boolean
        /** post 2.0 */
        playback_mode?: 'global' | 'surface' | 'local'
        volume_controlled_by_signal?: boolean
        volume_signal_id?: ISignal
        allow_polyphony?: boolean
    }

    /** only present if entity is electric_energy_interface */
    buffer_size?: number
    /** only present if entity is electric_energy_interface */
    power_production?: number
    /** only present if entity is electric_energy_interface */
    power_usage?: number

    /** only present if entity is heat_interface */
    mode?: InfinityMode
    /** only present if entity is heat_interface */
    temperature?: number

    /** only present if entity is ammo-turret, electric-turret, fluid-turret or turret */
    'priority-list'?: SlotFilter[]
    /** only present if entity is ammo-turret, electric-turret, fluid-turret or turret */
    'ignore-unprioritised'?: boolean
    /** only present if entity is artillery-turret */
    artillery_auto_targeting?: boolean

    /** only present if entity is display-panel */
    text?: string
    /** only present if entity is display-panel */
    icon?: ISignal
    /** only present if entity is display-panel */
    always_show?: boolean
    /** only present if entity is display-panel */
    show_in_chart?: boolean

    /** only present if entity is infinity_chest or infinity_pipe */
    infinity_settings?: {
        /** only present if entity is infinity_pipe */
        name?: string
        /** only present if entity is infinity_pipe */
        mode?: InfinityMode
        /** only present if entity is infinity_pipe */
        percentage?: number
        /** only present if entity is infinity_pipe */
        temperature?: number

        /** only present if entity is infinity_chest */
        filters?: {
            name: string
            quality?: string
            mode?: InfinityMode
            index: number
            count?: number
        }[]
        /** only present if entity is infinity_chest */
        remove_unfiltered_items?: boolean
    }

    /** post 2.1 - only present if entity is infinity-container with a logistic mode */
    override_logistic_mode?: LogisticMode
    /** post 2.1 - an infinity-container's requests, kept while its mode takes none */
    saved_request_filters?: LogisticSections
    /** post 2.1 - only present if entity is infinity-container that was a requester */
    saved_request_from_buffers?: boolean
    /** post 2.1 - an infinity-container's storage filter, kept while it is in another mode */
    saved_storage_filters?: LogisticSections

    /** only present if entity is rail-signal or rail-chain-signal on elevated rails */
    rail_layer?: string

    /** pre 2.0 - power pole wire connections */
    neighbours?: number[]

    /** pre 2.0 - wire connections */
    connections?: IBPConnection

    control_behavior?: {
        /** only present if entity is constant-combinator */
        is_on?: boolean
        /** pre 2.0, only present if entity is constant-combinator */
        filters?: IConstantCombinatorFilter[]
        /** post 2.0, only present if entity is constant-combinator */
        sections?: LogisticSections

        /** only present if entity type is lamp */
        use_colors?: boolean
        /** only present if entity type is lamp */
        color_mode?: defines.control_behavior.lamp.color_mode
        /** only present if entity type is lamp */
        red_signal?: ISignal
        /** only present if entity type is lamp */
        green_signal?: ISignal
        /** only present if entity type is lamp */
        blue_signal?: ISignal
        /** only present if entity type is lamp */
        rgb_signal?: ISignal

        /** only present if entity is of type inserter */
        circuit_set_filters?: boolean
        /** only present if entity is of type inserter or transport-belt */
        circuit_read_hand_contents?: boolean
        /** 0 = pulse, 1 = hold, only present if entity is of type inserter and circuit_read_hand_contents is true */
        circuit_hand_read_mode?: defines.control_behavior.inserter.hand_read_mode
        /** only present if entity is of type inserter and override_stack_size is not set */
        circuit_set_stack_size?: boolean
        stack_control_input_signal?: ISignal
        /** 0 = pulse, 1 = hold, only present if entity is of type transport-belt and circuit_read_hand_contents is true */
        circuit_contents_read_mode?: defines.control_behavior.transport_belt.content_read_mode

        /** only present if entity is cargo landing pad, buffer-chest or requester-chest */
        circuit_mode_of_operation?:
            | defines.control_behavior.cargo_landing_pad.exclusive_mode
            | defines.control_behavior.logistic_container.exclusive_mode

        // only present if entity is roboport
        /** pre 2.0 */
        read_logistics?: boolean
        /** post 2.0 */
        read_items_mode?:
            | defines.control_behavior.roboport.read_items_mode
            | defines.control_behavior.rocket_silo.read_mode
        read_robot_stats?: boolean
        available_logistic_output_signal?: ISignal
        total_logistic_output_signal?: ISignal
        available_construction_output_signal?: ISignal
        total_construction_output_signal?: ISignal
        roboport_count_output_signal?: ISignal

        /** only present if entity is of type mining-drill */
        circuit_read_resources?: boolean
        /** only present if entity is burner-mining-drill or electric-mining-drill and circuit_read_resources is true */
        circuit_resource_read_mode?: defines.control_behavior.mining_drill.resource_read_mode

        /** only present if entity is stone-wall */
        circuit_open_gate?: boolean
        /** only present if entity is stone-wall */
        circuit_read_sensor?: boolean

        /** only present if entity is train-stop */
        send_to_train?: boolean
        /** only present if entity is train-stop */
        read_from_train?: boolean
        /** only present if entity is train-stop */
        read_stopped_train?: boolean
        /** only present if entity is train-stop */
        train_stopped_signal?: ISignal
        /** only present if entity is train-stop */
        set_trains_limit?: boolean
        /** only present if entity is train-stop */
        trains_limit_signal?: ISignal
        /** only present if entity is train-stop */
        read_trains_count?: boolean
        /** only present if entity is train-stop */
        trains_count_signal?: ISignal

        /** only present if entity is rail-signal */
        circuit_close_signal?: boolean
        /** only present if entity is rail-signal, for chain signals: you have the same signals */
        circuit_read_signal?: boolean
        red_output_signal?: ISignal
        orange_output_signal?: ISignal
        green_output_signal?: ISignal
        blue_output_signal?: ISignal

        /** only present if entity is stone-wall or accumulator */
        output_signal?: ISignal
        /** only present if entity type is accumulator */
        read_charge?: boolean

        /** only present if entity is programmable-speaker */
        circuit_parameters?: {
            instrument_id?: number
            note_id?: number
            signal_value_is_pitch?: boolean
            stop_playing_sounds?: boolean
        }

        /** only present if entity is display-panel */
        parameters?: {
            text?: string
            icon?: ISignal
            condition?: ICondition
        }[]

        /** only present if entity is decider-combinator */
        decider_conditions?: IDeciderCondition

        /** only present if entity is arithmetic-combinator */
        arithmetic_conditions?: IArithmeticCondition

        /** only present if entity is selector-combinator */
        operation?: SelectorCombinatorOperation
        /** only present if entity is selector-combinator and operation is 'select' */
        select_max?: boolean
        /** only present if entity is selector-combinator and operation is 'select' */
        index_signal?: ISignal
        /** only present if entity is selector-combinator and operation is 'select' */
        index_constant?: number
        /** only present if entity is selector-combinator and operation is 'count' */
        count_signal?: ISignal
        /** only present if entity is selector-combinator and operation is 'random' */
        random_update_interval?: number
        /** only present if entity is selector-combinator and operation is 'quality-filter' */
        quality_filter?: {
            quality?: string
            comparator?: ComparatorString
        }
        /** only present if entity is selector-combinator and operation is 'quality-transfer' */
        select_quality_from_signal?: boolean
        /** only present if entity is selector-combinator and operation is 'quality-transfer' */
        quality_source_static?: string
        /** only present if entity is selector-combinator and operation is 'quality-transfer' */
        quality_source_signal?: ISignal
        /** only present if entity is selector-combinator and operation is 'quality-transfer' */
        quality_destination_signal?: ISignal

        /** pre 2.0 - only present if entity is of type mining-drill or transport-belt or train-stop */
        circuit_enable_disable?: boolean
        /** post 2.0 - present on most entity types */
        circuit_enabled?: boolean
        /** post 2.0 - only present if entity is of type logistic-container or infinity-container */
        circuit_condition_enabled?: boolean
        /**
         *  only present if entity is pump, offshore-pump, rail-signal, train-stop, small-lamp,
         *  power-switch, stone-wall, programmable-speaker or of type: inserter, transport-belt or mining-drill
         */
        circuit_condition?: ICondition

        /**
         * only present if entity is pump, offshore-pump, train-stop, small-lamp, power-switch
         * or of type: inserter, transport-belt or mining-drill
         */
        connect_to_logistic_network?: boolean
        /**
         * only present if entity is pump, offshore-pump, train-stop, small-lamp, power-switch
         * or of type: inserter, transport-belt or mining-drill
         */
        logistic_condition?: ICondition
    }

    // `BlueprintEntity` added in v2.0.61
    // - 62, 63 no changes
    // - 64 documents new keys and fixes old ones
    // - 65, 66 no changes
    // - 67 type fixes + control_behavior for splitter
    // - 68, 69 no changes

    // remaining keys of BlueprintEntity from 'factorio:runtime'
    // quality: unknown
    // tags: unknown
    // wires: unknown
    // burner_fuel_inventory: unknown
    // player_description: unknown
    // enable_logistics_while_moving: unknown
    // grid: unknown
    // copy_color_from_train_stop: unknown
    // 'result-inventory': unknown
    // 'chunk-filter': unknown
    // trunk_inventory: unknown
    // ammo_inventory: unknown
    // driver_is_main_gunner: unknown
    // selected_gun_index: unknown
    // spoil_priority: unknown
    // drop_position: unknown
    // pickup_position: unknown
    // belt_link: unknown
    // link_id: unknown
    // belt_stack_size_override: unknown
    // schedule: unknown
    // fluid_filter: unknown
    // request_missing_construction_materials: unknown
    // automatic_targeting_parameters: unknown
    // label: unknown
    // priority: unknown
    // valve_threshold_override: unknown
}

export interface ITile {
    name: string
    position: IPoint
}

export type CompareType = 'and' | 'or'

/**
 * All ten values of `WaitConditionType` in the 1.1.110 runtime API, in its
 * order. The game writes them with underscores; until #558 this and the schema
 * had hyphens, from upstream's bulk "remove mapping of - to _" (49480f3d), which
 * swept this enum along with the prototype names it was meant for.
 */
export type WaitConditionType =
    | 'time'
    | 'full'
    | 'empty'
    | 'item_count'
    | 'circuit'
    | 'inactivity'
    | 'robots_inactive'
    | 'fluid_count'
    | 'passenger_present'
    | 'passenger_not_present'

/**
 * A wait condition in the pre-2.0 shape, the one `blueprintSchema.json` still
 * constrains - `WaitConditionType` is that schema's enum.
 */
export interface IWaitCondition {
    compare_type: CompareType
    type: WaitConditionType

    ticks?: number
    condition?: ICondition
}

/** Pre-2.0, a schedule was a flat list of these and nothing else. */
export interface ILegacyScheduleRecord {
    station: string
    wait_conditions: IWaitCondition[]
}

/**
 * The same idea in the 2.0 shape, whose `type` is deliberately a bare `string`.
 *
 * Both shapes spell a name the same way, with underscores - the game writes
 * `passenger_not_present` in a 2.0 record too, measured, see
 * `tools/oracle/fixtures/copy-settings-schedule.json`. But 2.0 added names the
 * 1.1 enum above lacks (`at_station`, `not_empty`, `fuel_item_count_any` and
 * more), and only four were observed there, so enumerating the rest from that
 * sample would be a guess that rejects valid data. `blueprintSchema.json`
 * constrains this shape no further than "an object" for the same reason. The
 * editor carries a schedule verbatim; `core/trainSchedule.ts` reads the names
 * only to label them in the entity info panel.
 */
export interface IScheduleWaitCondition {
    compare_type?: CompareType
    type: string

    ticks?: number
    condition?: ICondition
    /** The station an `at_station`-style condition names - seen in the corpus. */
    station?: string
}

/**
 * One stop in a 2.0 schedule.
 *
 * Every field is optional because a record is allowed to be a bare rail target
 * with no station, and because 2.0 added three flags that only some records
 * carry. Measured, an ordinary station record blueprints as `station` plus
 * `wait_conditions` and nothing else.
 */
export interface IScheduleRecord {
    station?: string
    wait_conditions?: IScheduleWaitCondition[]
    temporary?: boolean
    allows_unloading?: boolean
    created_by_interrupt?: boolean
}

/** A 2.0 interrupt: conditions that divert the train to `targets`. */
export interface IScheduleInterrupt {
    name?: string
    conditions?: IScheduleWaitCondition[]
    targets?: IScheduleRecord[]
    inside_interrupt?: boolean
}

/**
 * What a train's schedule is, in the two shapes a blueprint can carry it.
 *
 * Pre-2.0 it was a flat list of records. 2.0 wrapped that in an object and added
 * interrupts and a schedule group, which is what the game writes now - measured
 * against 2.1.12, `tools/oracle/fixtures/copy-settings-schedule.json`. Both are
 * described in `blueprintSchema.json`'s `oneOf`, the second as a bare object.
 *
 * The editor carries a schedule verbatim rather than editing one; it is typed
 * out this far so that copying a schedule between locomotives (issue #115) moves
 * something with a known shape rather than an `unknown`.
 */
export type ScheduleData =
    | ILegacyScheduleRecord[]
    | {
          records?: IScheduleRecord[]
          group?: string
          interrupts?: IScheduleInterrupt[]
      }

export interface ISchedule {
    /**
     * Every locomotive on this schedule. The game writes one entry per distinct
     * schedule rather than one per locomotive, so two locomotives holding the
     * same schedule appear here together - measured, and reproduced by
     * `Blueprint.setSchedule`.
     */
    locomotives: number[]
    schedule: ScheduleData
}

export interface IIcon {
    index: 1 | 2 | 3 | 4
    signal: ISignal
}

export interface IBlueprint {
    version: number
    item: 'blueprint'
    icons: IIcon[]

    label?: string
    description?: string
    entities?: IEntity[]
    tiles?: ITile[]
    schedules?: ISchedule[]
    parameters?: unknown[]
    stock_connections?: unknown[]
    'absolute-snapping'?: boolean
    'snap-to-grid'?: IPoint
    'position-relative-to-grid'?: IPoint

    /** post 2.0 */
    wires?: BlueprintWire[]
}

export type BlueprintWire = [
    source_entity_number: number,
    source_wire_connector_id: defines.wire_connector_id,
    target_entity_number: number,
    target_wire_connector_id: defines.wire_connector_id,
]

export interface IBlueprintBookEntry {
    index: number
    blueprint?: IBlueprint
    blueprint_book?: IBlueprintBook
    upgrade_planner?: Record<string, unknown>
    deconstruction_planner?: Record<string, unknown>
}

export interface IBlueprintBook {
    version: number
    item: 'blueprint-book'
    active_index: number
    blueprints?: IBlueprintBookEntry[]

    label?: string
    description?: string
    icons?: IIcon[]
}

// used to explore remaining control_behavior properties:

// import {
//     BlueprintEntity,
//     AccumulatorBlueprintControlBehavior,
//     AgriculturalTowerBlueprintControlBehavior,
//     TurretBlueprintControlBehavior,
//     ArithmeticCombinatorBlueprintControlBehavior,
//     ArtilleryTurretBlueprintControlBehavior,
//     AssemblingMachineBlueprintControlBehavior,
//     AsteroidCollectorBlueprintControlBehavior,
//     CargoLandingPadBlueprintControlBehavior,
//     ConstantCombinatorBlueprintControlBehavior,
//     ContainerBlueprintControlBehavior,
//     DeciderCombinatorBlueprintControlBehavior,
//     DisplayPanelBlueprintControlBehavior,
//     FurnaceBlueprintControlBehavior,
//     LogisticContainerBlueprintControlBehavior,
//     InserterBlueprintControlBehavior,
//     MiningDrillBlueprintControlBehavior,
//     PowerSwitchBlueprintControlBehavior,
//     ProgrammableSpeakerBlueprintControlBehavior,
//     ProxyContainerBlueprintControlBehavior,
//     PumpBlueprintControlBehavior,
//     RailSignalBaseBlueprintControlBehavior,
//     ReactorBlueprintControlBehavior,
//     RoboportBlueprintControlBehavior,
//     RocketSiloBlueprintControlBehavior,
//     SelectorCombinatorParameters,
//     SpacePlatformHubBlueprintControlBehavior,
//     SplitterBlueprintControlBehavior,
//     StorageTankBlueprintControlBehavior,
//     TrainStopBlueprintControlBehavior,
//     TransportBeltBlueprintControlBehavior,
//     WallBlueprintControlBehavior,
// } from 'factorio:runtime'

// type KeysOfUnion<T> = T extends T ? keyof T : never
// type Test = Exclude<KeysOfUnion<ControlBehavior>, keyof IEntity['control_behavior']>
// type ControlBehavior =
//     | AccumulatorBlueprintControlBehavior
//     | AgriculturalTowerBlueprintControlBehavior
//     | TurretBlueprintControlBehavior
//     | ArithmeticCombinatorBlueprintControlBehavior
//     | ArtilleryTurretBlueprintControlBehavior
//     | AssemblingMachineBlueprintControlBehavior
//     | AsteroidCollectorBlueprintControlBehavior
//     | CargoLandingPadBlueprintControlBehavior
//     | ConstantCombinatorBlueprintControlBehavior
//     | ContainerBlueprintControlBehavior
//     | DeciderCombinatorBlueprintControlBehavior
//     | DisplayPanelBlueprintControlBehavior
//     | FurnaceBlueprintControlBehavior
//     | LogisticContainerBlueprintControlBehavior
//     | InserterBlueprintControlBehavior
//     | MiningDrillBlueprintControlBehavior
//     | PowerSwitchBlueprintControlBehavior
//     | ProgrammableSpeakerBlueprintControlBehavior
//     | ProxyContainerBlueprintControlBehavior
//     | PumpBlueprintControlBehavior
//     | RailSignalBaseBlueprintControlBehavior
//     | ReactorBlueprintControlBehavior
//     | RoboportBlueprintControlBehavior
//     | RocketSiloBlueprintControlBehavior
//     | SelectorCombinatorParameters
//     | SpacePlatformHubBlueprintControlBehavior
//     | SplitterBlueprintControlBehavior
//     | StorageTankBlueprintControlBehavior
//     | TrainStopBlueprintControlBehavior
//     | TransportBeltBlueprintControlBehavior
//     | WallBlueprintControlBehavior
