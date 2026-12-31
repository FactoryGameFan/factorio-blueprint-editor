import EventEmitter from 'eventemitter3'
import { IBPConnection, IConnSide, IPoint, IWireColor, BlueprintWire, WireColor } from '../types'
import FD, { getMaxWireDistance } from './factorioData'
import U from './geometry'
import { Blueprint } from './Blueprint'
import { WireConnectionMap } from './WireConnectionMap'
// Type-only: a value-level import here would cycle back through Blueprint,
// which this file already imports. Erased at compile time, so it does not.
import type { Entity } from './Entity'

/** A wire endpoint anchored to one of an entity's connection points. */
export interface IEntityConnectionPoint {
    entityNumber: number
    entitySide: number
}

/**
 * A wire endpoint that is a bare world position. Only the wire currently being
 * dragged has one - it is where the cursor is, before the far end is anchored.
 */
export interface ILooseConnectionPoint {
    position: IPoint
}

export type IConnectionPoint = IEntityConnectionPoint | ILooseConnectionPoint

/**
 * A wire between two entities. This is what gets stored, hashed and serialized,
 * so both ends are always anchored.
 */
export interface IConnection {
    color: WireColor
    cps: [IEntityConnectionPoint, IEntityConnectionPoint]
}

/**
 * A wire that can be drawn but not necessarily stored, because one end may still
 * be a loose position. Every IConnection is also drawable.
 */
export interface IDrawableConnection {
    color: WireColor
    cps: [IConnectionPoint, IConnectionPoint]
}

export interface WireConnectionsEvents {
    create: [hash: string, connection: IConnection]
    remove: [hash: string, connection: IConnection]
}

export class WireConnections extends EventEmitter<WireConnectionsEvents> {
    private bp: Blueprint
    private readonly connections = new WireConnectionMap()

    public constructor(bp: Blueprint) {
        super()
        this.bp = bp
    }

    private static hash(conn: IConnection): string {
        // Sorts in place on purpose: this normalises the connection before it is
        // stored, so cps[0] is always the lower entity number afterwards.
        const cps = conn.cps.sort(
            (cp1, cp2) => cp1.entityNumber - cp2.entityNumber || cp1.entitySide - cp2.entitySide
        )
        const [firstE, secondE] = cps.map(cp => cp.entityNumber)
        const [firstS, secondS] = cps.map(cp => cp.entitySide)
        return `${conn.color}-${firstE}-${secondE}-${firstS}-${secondS}`
    }

    public static deserialize(
        entityNumber: number,
        connections: IBPConnection | undefined,
        neighbours: number[] | undefined
    ): IConnection[] {
        const parsedConnections: IConnection[] = []

        const addConnSide = (connSide: IConnSide | undefined, side: '1' | '2'): void => {
            if (connSide === undefined) return
            for (const c in connSide) {
                const color = c as WireColor
                const wires = connSide[color]
                if (wires === undefined) continue
                for (const data of wires) {
                    parsedConnections.push({
                        color,
                        cps: [
                            {
                                entityNumber: entityNumber,
                                entitySide: Number(side),
                            },
                            {
                                entityNumber: data.entity_id,
                                entitySide: data.circuit_id || 1,
                            },
                        ],
                    })
                }
            }
        }

        const addCopperConnSide = (
            wires: IWireColor[] | undefined,
            side: 'Cu0' | 'Cu1',
            color: WireColor
        ): void => {
            // For some reason Cu0 and Cu1 are arrays but the switch can only have 1 copper connection
            const data = wires?.[0]
            if (data === undefined) return
            parsedConnections.push({
                color,
                cps: [
                    {
                        entityNumber: entityNumber,
                        entitySide: Number(side.slice(2, 3)) + 1,
                    },
                    {
                        entityNumber: data.entity_id,
                        entitySide: 1,
                    },
                ],
            })
        }

        if (connections) {
            addConnSide(connections['1'], '1')
            addConnSide(connections['2'], '2')
            // power_switch only connections
            addCopperConnSide(connections.Cu0, 'Cu0', 'copper')
            addCopperConnSide(connections.Cu1, 'Cu1', 'copper')
        }

        if (neighbours) {
            for (const entNr of neighbours) {
                parsedConnections.push(WireConnections.toPoleConnection(entityNumber, entNr))
            }
        }

        return parsedConnections
    }

    // pre 2.0
    public static serialize(
        entityNumber: number,
        connections: IConnection[],
        getType: (entityNumber: number) => string,
        entNrWhitelist?: Set<number>
    ): { connections: IBPConnection | undefined; neighbours: number[] | undefined } {
        const serialized: IBPConnection = {}
        const neighbours: number[] = []

        for (const connection of connections) {
            const isEntity0 = connection.cps[0].entityNumber === entityNumber
            // Not connection.cps.reverse() - that reordered the caller's connection in place
            const [thisE, otherE] = isEntity0
                ? connection.cps
                : [connection.cps[1], connection.cps[0]]
            const entitySide = thisE.entitySide
            const color = connection.color

            if (entNrWhitelist && !entNrWhitelist.has(otherE.entityNumber)) continue

            if (color === 'copper' && getType(otherE.entityNumber) === 'electric-pole') {
                if (getType(entityNumber) === 'electric-pole') {
                    neighbours.push(otherE.entityNumber)
                } else if (getType(entityNumber) === 'power-switch') {
                    const SIDE = `Cu${entitySide - 1}` as 'Cu0' | 'Cu1'
                    let wires = serialized[SIDE]
                    if (wires === undefined) {
                        wires = []
                        serialized[SIDE] = wires
                    }
                    wires.push({
                        entity_id: otherE.entityNumber,
                        wire_id: 0,
                    })
                }
            } else if (color === 'red' || color === 'green') {
                const sideKey = entitySide as 1 | 2
                let side = serialized[sideKey]
                if (side === undefined) {
                    side = {}
                    serialized[sideKey] = side
                }
                let wires = side[color]
                if (wires === undefined) {
                    wires = []
                    side[color] = wires
                }
                wires.push({
                    entity_id: otherE.entityNumber,
                    circuit_id: otherE.entitySide,
                })
            }
        }

        return {
            connections: Object.keys(serialized).length === 0 ? undefined : serialized,
            neighbours: neighbours.length === 0 ? undefined : neighbours,
        }
    }

    private static toPoleConnection(entityNumber1: number, entityNumber2: number): IConnection {
        return {
            color: 'copper',
            cps: [
                {
                    entityNumber: entityNumber1,
                    entitySide: 1,
                },
                {
                    entityNumber: entityNumber2,
                    entitySide: 1,
                },
            ],
        }
    }

    /**
     * Whether a wire between `a` and `b` would still reach, given each one's
     * position - hypothetical, or by default its current one. The one piece
     * of arithmetic `Entity.position`'s setter, `Entity.connectionsReach` and
     * `BlueprintContainer.canRelocateGroup` each had their own copy of -
     * shared here rather than on `Entity` because it is symmetric in the two
     * entities, where a method on one would have to pretend it belongs to
     * only one of them (issue #390).
     *
     * Two poles measure between their centers. Any other pair measures the gap
     * between the two selection boxes. Measured in tools/oracle/probe-wire-reach.mjs.
     */
    public static reaches(
        a: Entity,
        b: Entity,
        aPosition = a.position,
        bPosition = b.position
    ): boolean {
        const reach = Math.min(a.maxWireDistance, b.maxWireDistance)
        if (a.type === 'electric-pole' && b.type === 'electric-pole') {
            return U.pointInCircle(bPosition, aPosition, reach)
        }
        const boxA = a.selectionBox
        const boxB = b.selectionBox
        const gap = (axis: 'x' | 'y'): number =>
            Math.max(
                0,
                aPosition[axis] + boxA.min[axis] - bPosition[axis] - boxB.max[axis],
                bPosition[axis] + boxB.min[axis] - aPosition[axis] - boxA.max[axis]
            )
        // The boxes hold tenths, so an exact reach can come out a hair over.
        return Math.hypot(gap('x'), gap('y')) <= reach + 1e-6
    }

    public has(connection: IConnection): boolean {
        const hash = WireConnections.hash(connection)
        return this.connections.has(hash)
    }

    public create(connection: IConnection): void {
        const hash = WireConnections.hash(connection)
        if (this.connections.has(hash)) return

        this.bp.history
            .updateMap(this.connections, hash, connection, 'Connect entities')
            .onDone(this.onCreateOrRemoveConnection.bind(this))
            .commit()
    }

    public remove(connection: IConnection): void {
        const hash = WireConnections.hash(connection)
        if (!this.connections.has(hash)) return

        this.bp.history
            .updateMap(this.connections, hash, undefined, 'Disconnect entities')
            .onDone(this.onCreateOrRemoveConnection.bind(this))
            .commit()
    }

    private onCreateOrRemoveConnection(newValue?: IConnection, oldValue?: IConnection): void {
        if (newValue) {
            this.emit('create', WireConnections.hash(newValue), newValue)
        } else if (oldValue) {
            this.emit('remove', WireConnections.hash(oldValue), oldValue)
        }
    }

    /** The hash must be one that getEntityConnectionHashes handed out. */
    public get(hash: string): IConnection {
        const connection = this.connections.get(hash)
        if (connection === undefined) {
            throw new Error(`Connection ${hash} is indexed but missing from the connection map`)
        }
        return connection
    }

    public forEach(fn: (value: IConnection, key: string) => void): void {
        this.connections.forEach(fn)
    }

    /**
     * Post 2.0. Answers how many wires it skipped because a connector id maps to
     * nothing (#488). Those used to throw `Missing mapping!` here, which lost the
     * whole blueprint at decode for one wire.
     */
    public createBpConnections(wires: BlueprintWire[]): number {
        const connections: IConnection[] = []
        let skipped = 0
        const getColorAndSide = (
            id: defines.wire_connector_id
        ): [WireColor, number] | undefined => {
            switch (id) {
                case FD.defines.wire_connector_id.circuit_red:
                    return ['red', 1]
                case FD.defines.wire_connector_id.circuit_green:
                    return ['green', 1]
                case FD.defines.wire_connector_id.combinator_input_red:
                    return ['red', 1]
                case FD.defines.wire_connector_id.combinator_input_green:
                    return ['green', 1]
                case FD.defines.wire_connector_id.combinator_output_red:
                    return ['red', 2]
                case FD.defines.wire_connector_id.combinator_output_green:
                    return ['green', 2]
                case FD.defines.wire_connector_id.pole_copper:
                    return ['copper', 1]
                case FD.defines.wire_connector_id.power_switch_left_copper:
                    return ['copper', 1]
                case FD.defines.wire_connector_id.power_switch_right_copper:
                    return ['copper', 2]
                default:
                    return undefined
            }
        }
        for (const wire of wires) {
            const end0 = getColorAndSide(wire[1])
            const end1 = getColorAndSide(wire[3])
            if (end0 === undefined || end1 === undefined) {
                skipped += 1
                continue
            }
            const [c0, s0] = end0
            const [c1, s1] = end1
            if (c0 !== c1) {
                throw new Error('Wire color mismatch!')
            }
            connections.push({
                color: c0,
                cps: [
                    {
                        entityNumber: wire[0],
                        entitySide: s0,
                    },
                    {
                        entityNumber: wire[2],
                        entitySide: s1,
                    },
                ],
            })
        }
        for (const conn of connections) {
            this.create(conn)
        }
        return skipped
    }

    // pre 2.0
    public createEntityConnections(
        entityNumber: number,
        connections: IBPConnection | undefined,
        neighbours: number[] | undefined
    ): void {
        const conns = WireConnections.deserialize(entityNumber, connections, neighbours)
        for (const conn of conns) {
            this.create(conn)
        }
    }

    public removeEntityConnections(entityNumber: number): void {
        const conns = this.getEntityConnections(entityNumber)
        for (const conn of conns) {
            this.remove(conn)
        }
    }

    public getEntityConnectionHashes(entityNumber: number): string[] {
        return this.connections.getEntityConnectionHashes(entityNumber)
    }

    public getEntityConnections(entityNumber: number): IConnection[] {
        return this.connections.getEntityConnections(entityNumber)
    }

    // post 2.0
    public serializeBpWires(): BlueprintWire[] {
        const wires: BlueprintWire[] = []
        const getId = (type: string, color: string, side: number): defines.wire_connector_id => {
            switch (color) {
                case 'red':
                    switch (type) {
                        case 'arithmetic-combinator':
                        case 'decider-combinator':
                        case 'selector-combinator':
                            if (side === 1) {
                                return FD.defines.wire_connector_id.combinator_input_red
                            } else {
                                return FD.defines.wire_connector_id.combinator_output_red
                            }
                        default:
                            return FD.defines.wire_connector_id.circuit_red
                    }
                case 'green':
                    switch (type) {
                        case 'arithmetic-combinator':
                        case 'decider-combinator':
                        case 'selector-combinator':
                            if (side === 1) {
                                return FD.defines.wire_connector_id.combinator_input_green
                            } else {
                                return FD.defines.wire_connector_id.combinator_output_green
                            }
                        default:
                            return FD.defines.wire_connector_id.circuit_green
                    }
                case 'copper':
                    switch (type) {
                        case 'power-switch': {
                            if (side === 1) {
                                return FD.defines.wire_connector_id.power_switch_left_copper
                            } else {
                                return FD.defines.wire_connector_id.power_switch_right_copper
                            }
                        }
                        case 'electric-pole':
                            return FD.defines.wire_connector_id.pole_copper
                        default:
                            throw new Error('Missing mapping!')
                    }
                default:
                    throw new Error('Missing mapping!')
            }
        }
        for (const conn of this.connections.values()) {
            const en0 = conn.cps[0].entityNumber
            const en1 = conn.cps[1].entityNumber
            const id0 = getId(this.entityType(en0), conn.color, conn.cps[0].entitySide)
            const id1 = getId(this.entityType(en1), conn.color, conn.cps[1].entitySide)
            wires.push([en0, id0, en1, id1])
        }
        return wires
    }

    /**
     * Throws rather than skipping the wire: a connection to an entity the blueprint
     * does not have cannot be serialized, and dropping it would silently export a
     * blueprint that is missing wires.
     */
    private entityType(entityNumber: number): string {
        const entity = this.bp.entities.get(entityNumber)
        if (entity === undefined) {
            throw new Error(
                `Wire connects to entity ${entityNumber}, which is not in the blueprint`
            )
        }
        return entity.type
    }

    // pre 2.0
    public serializeConnectionData(
        entityNumber: number,
        entNrWhitelist?: Set<number>
    ): { connections: IBPConnection | undefined; neighbours: number[] | undefined } {
        const connections = this.getEntityConnections(entityNumber)
        return WireConnections.serialize(
            entityNumber,
            connections,
            entityNumber => this.entityType(entityNumber),
            entNrWhitelist
        )
    }

    /** Hand placement of one pole: the same rule as a paste, with a set of one. */
    public connectPowerPole(entityNumber: number): void {
        this.autoConnectPoles([entityNumber])
    }

    /**
     * Copies a paste's own wires onto the entities it created, then auto-wires
     * the pasted poles to the poles already on the map - in that order, because
     * the blueprint's wires count toward the cap and the triangle check below.
     * `oldEntIDToNewEntID` maps each pasted entity's number in `source` to the
     * number it got here; an entity the paste did not create (a fast replace, a
     * rotate in place) is absent from it, so its wires are not copied and it is
     * not auto-wired. `existing` holds the ones that landed on an identical
     * entity, which the game wires but does not auto-wire.
     * `oldEntIDToNewEntID` runs in the order the paste created them in, which
     * breaks distance ties the way the game's blueprint list order does. The
     * caller holds the paste's transaction, so the entities,
     * their wires and the auto-wires are one undo step.
     */
    public wirePastedEntities(
        source: WireConnections,
        oldEntIDToNewEntID: ReadonlyMap<number, number>,
        existing: ReadonlyMap<number, number> = new Map()
    ): void {
        const pasted = new Map([...oldEntIDToNewEntID, ...existing])
        for (const [oldID] of pasted) {
            for (const connection of source.getEntityConnections(oldID)) {
                const en0 = pasted.get(connection.cps[0].entityNumber)
                const en1 = pasted.get(connection.cps[1].entityNumber)
                // only copy a wire when both of its ends are on the map
                if (en0 === undefined || en1 === undefined) continue
                this.create({
                    ...connection,
                    cps: [
                        { ...connection.cps[0], entityNumber: en0 },
                        { ...connection.cps[1], entityNumber: en1 },
                    ],
                })
            }
        }

        this.autoConnectPoles(oldEntIDToNewEntID.values(), existing.values())
    }

    /**
     * Wires newly built poles to the poles that were already there, the way
     * Factorio 2.0 does when a pole or a blueprint is built. Measured on 2.0.77
     * headless by the three `tools/oracle/probe-pole-autoconnect*.mjs` probes
     * (issue #343):
     *
     * - A new pole wires only to a pole that is not new. Two poles built by one
     *   paste never auto-wire to each other; only the blueprint's own wires join
     *   them. The same holds for an `existing` pole that a pasted one landed on
     *   (tools/oracle/fixtures/paste-onto-existing.json).
     * - Every (new, old) pair within reach is a candidate - the reach being the
     *   shorter of the two poles' own, edge included - and all of them are
     *   tried in one walk, closest first by straight-line distance. Not
     *   Manhattan distance, which this used to sort by and which picks a
     *   different pole in measured layouts; not blueprint entity order (#150);
     *   and not each new pole wired in full before the next, which gives a
     *   map pole's last free slot to the wrong one.
     * - At the same distance, a new pole earlier in `newPoles` goes first, and
     *   for one new pole the old pole further north, then further west. The
     *   game's own order is the blueprint's list order, whatever the entity
     *   numbers say, and the old poles' order held across chunk edges. Two tied
     *   pairs with no pole in common cannot affect each other, so their order
     *   is not a rule anyone can see.
     * - A pair is skipped when either end already has as many copper wires as
     *   its own pole's `auto_connect_up_to_n_wires` allows (5 for every vanilla
     *   pole, 0 turning it off), counting wires the blueprint brought and wires
     *   made earlier in this walk. See `getAutoConnectWireCount`.
     *   A power switch's copper wire counts toward it, on a map pole and on a
     *   pasted one alike.
     * - A pair is skipped when the two poles already share a copper neighbour,
     *   so no triangle is made. Direct neighbours only, not the whole network.
     */
    public autoConnectPoles(newPoles: Iterable<number>, existing: Iterable<number> = []): void {
        const isNew = new Set(newPoles)
        const inPaste = new Set([...isNew, ...existing])

        const pairs: {
            newPole: Entity
            oldPole: Entity
            distanceSquared: number
            newIndex: number
        }[] = []
        let newIndex = 0
        for (const entityNumber of isNew) {
            newIndex += 1
            const newPole = this.bp.entities.get(entityNumber)
            if (newPole === undefined || newPole.type !== 'electric-pole') continue

            const areaSize = (newPole.maxWireDistance + 1) * 2
            const nearby = this.bp.entityPositionGrid.getEntitiesInArea({
                x: newPole.position.x,
                y: newPole.position.y,
                w: areaSize,
                h: areaSize,
            })
            for (const oldPole of nearby) {
                if (oldPole.type !== 'electric-pole' || inPaste.has(oldPole.entityNumber)) continue
                if (!WireConnections.reaches(newPole, oldPole)) continue
                const dx = newPole.position.x - oldPole.position.x
                const dy = newPole.position.y - oldPole.position.y
                pairs.push({ newPole, oldPole, distanceSquared: dx * dx + dy * dy, newIndex })
            }
        }

        pairs.sort(
            (a, b) =>
                a.distanceSquared - b.distanceSquared ||
                a.newIndex - b.newIndex ||
                a.oldPole.position.y - b.oldPole.position.y ||
                a.oldPole.position.x - b.oldPole.position.x
        )

        // Both read live, so a wire made earlier in this loop counts.
        for (const { newPole, oldPole } of pairs) {
            const newNeighbours = this.copperNeighbours(newPole.entityNumber)
            const oldNeighbours = this.copperNeighbours(oldPole.entityNumber)
            if (newNeighbours.length >= newPole.autoConnectWireCount) continue
            if (oldNeighbours.length >= oldPole.autoConnectWireCount) continue
            if (newNeighbours.some(n => oldNeighbours.includes(n))) continue

            this.create(
                WireConnections.toPoleConnection(newPole.entityNumber, oldPole.entityNumber)
            )
        }
    }

    /** The entity at the far end of each of this entity's copper wires. */
    private copperNeighbours(entityNumber: number): number[] {
        return this.getEntityConnections(entityNumber)
            .filter(c => c.color === 'copper')
            .map(c =>
                c.cps[0].entityNumber === entityNumber
                    ? c.cps[1].entityNumber
                    : c.cps[0].entityNumber
            )
    }

    public generatePowerPoleWires(): void {
        interface IPole extends IPoint {
            entityNumber: number
            name: string
        }

        const poles = this.bp.entities
            .filter(e => e.type === 'electric-pole')
            .map<IPole>(e => ({
                entityNumber: e.entityNumber,
                name: e.name,
                x: e.position.x,
                y: e.position.y,
            }))

        if (poles.length < 2) return

        const poleSetsTriangles = U.pointsToTriangles(poles).map(tri =>
            tri
                .flatMap<[IPole, IPole]>((_, i, arr) => {
                    if (i === arr.length - 1) return [[arr[0], arr[i]]]
                    return [[arr[i], arr[i + 1]]]
                })
                .filter(([pole0, pole1]) =>
                    U.pointInCircle(
                        pole0,
                        pole1,
                        Math.min(
                            getMaxWireDistance(FD.entities[pole0.name]),
                            getMaxWireDistance(FD.entities[pole1.name])
                        )
                    )
                )
        )

        const poleSets = poleSetsTriangles
            .flat()
            .sort((a, b) => {
                const minPos = (l: IPole[]): number =>
                    Math.min(l[0].x, l[1].x) + Math.min(l[0].y, l[1].y)
                return minPos(a) - minPos(b)
            })
            .sort((a, b) => U.manhattenDistance(a[0], a[1]) - U.manhattenDistance(b[0], b[1]))

        const hashPoleSet = ([pole0, pole1]: [IPole, IPole]): string => {
            const min = Math.min(pole0.entityNumber, pole1.entityNumber)
            const max = Math.max(pole0.entityNumber, pole1.entityNumber)
            return `${min}-${max}`
        }

        const hashedTriangles = poleSetsTriangles
            .filter(lines => lines.length === 3)
            .map(lines => lines.map(hashPoleSet))

        const finalPoleSets: [IPole, IPole][] = []
        const addedMap: Set<string> = new Set()

        let poleSet: [IPole, IPole] | undefined
        while ((poleSet = poleSets.shift()) !== undefined) {
            const hash = hashPoleSet(poleSet)

            const formsATriangle = hashedTriangles
                .filter(tri => tri.includes(hash))
                .map(tri => tri.filter(h => h !== hash))
                .map(oLines => oLines.every(h => addedMap.has(h)))
                .reduce((acc, bool) => acc || bool, false)

            if (!formsATriangle) {
                finalPoleSets.push(poleSet)
                addedMap.add(hash)
            }
        }

        for (const poleSet of finalPoleSets) {
            this.create(
                WireConnections.toPoleConnection(poleSet[0].entityNumber, poleSet[1].entityNumber)
            )
        }
    }

    public getPowerPoleDirection(entityNumber: number): number {
        const connections = this.getEntityConnections(entityNumber).map(conn =>
            entityNumber === conn.cps[0].entityNumber
                ? conn.cps[1].entityNumber
                : conn.cps[0].entityNumber
        )
        if (connections.length === 0) return 0

        const points = connections
            .map(entNr => this.bp.entities.get(entNr))
            .filter(e => !!e)
            .map(ent => ent.position)

        if (points.length === 0) return 0

        const pole = this.bp.entities.get(entityNumber)
        if (pole === undefined) return 0

        return getPowerPoleRotation(pole.position, points)

        function getPowerPoleRotation(centre: IPoint, points: IPoint[]): number {
            const sectorSum = points
                .map(p =>
                    U.getAngle(0, 0, p.x - centre.x, (p.y - centre.y) * -1 /* invert Y axis */)
                )
                .map(angleToSector)
                .reduce<number>((acc, sec) => acc + sec, 0)

            return Math.floor(sectorSum / points.length) * 4

            function angleToSector(angle: number): 0 | 1 | 2 | 3 {
                const cwAngle = 360 - angle
                const sectorAngle = 360 / 8
                const offset = sectorAngle * 1.5
                let newAngle = cwAngle - offset
                if (Math.sign(newAngle) === -1) {
                    newAngle = 360 + newAngle
                }
                const sector = Math.floor(newAngle / sectorAngle)
                return (sector % 4) as 0 | 1 | 2 | 3
            }
        }
    }
}
