import { Container } from 'pixi.js'
import { IPoint } from '../types'
import FD, { isCraftingMachine } from '../core/factorioData'
import G from '../common/globals'
import { Entity } from '../core/Entity'
import { EntitySprite } from './EntitySprite'
import { VisualizationArea } from './VisualizationArea'
import type { CursorBoxType } from '../core/overlayShapes'

export class EntityContainer {
    public static readonly mappings: Map<number, EntityContainer> = new Map()

    /** Undergrounds whose marker waits for the edit batch to land; see queueUnpairedCheck. */
    private static readonly pendingUnpairedChecks = new Set<number>()
    /** Where those edits happened, to find the undergrounds in reach of each. */
    private static readonly pendingNeighbourScans: { name: string; position: IPoint }[] = []

    /**
     * The container drawing `entityNumber`, for callers holding an entity that is
     * live in the current blueprint.
     *
     * `mappings` is an index into `bp.entities`, not an independent store:
     * `initBP` constructs a container for every entity and the constructor is the
     * only thing that writes, while the only delete is on that same entity's
     * `destroy`. So an entity reached through `bp.entityPositionGrid` or through a
     * stored wire connection always has a container, and a miss means the two have
     * drifted apart rather than that the caller asked for something reasonable -
     * the same signal `PositionGrid.entityAt` gives.
     *
     * `mappings` stays public for the lookups where absence is a real answer:
     * `OverlayContainer` asks about `entityForCopyData`, which is remembered
     * across the entity being deleted.
     */
    public static containerOf(entityNumber: number): EntityContainer {
        const ec = EntityContainer.mappings.get(entityNumber)
        if (ec === undefined) {
            throw new Error(`Entity ${entityNumber} has no container`)
        }
        return ec
    }

    private static _updateGroups: Map<string, Set<string>>
    private static get updateGroups(): Map<string, Set<string>> {
        if (!EntityContainer._updateGroups) {
            EntityContainer._updateGroups = EntityContainer.generateUpdateGroups()
        }
        return EntityContainer._updateGroups
    }

    private visualizationArea: VisualizationArea
    private entityInfo: Container | undefined
    private entitySprites: EntitySprite[] = []
    /** This is only a reference */
    private cursorBoxContainer: Container | undefined
    /** This is only a reference */
    private undergroundLine: Container | undefined
    /** The alt-mode box on an underground with no partner (#344); see updateUnpairedMarker. */
    private unpairedMarker: Container | undefined

    private readonly m_Entity: Entity
    /*
        Where the sprites are drawn relative to where the model says the entity
        is, in pixels. Non-zero only while the entity is being dragged as part of
        a selection: the drag previews with the real sprites and writes nothing
        to the model until the drop, so this is the whole of the preview. Held
        here rather than recomputed so a redraw mid-drag lands the fresh sprites
        in the same displaced place.
    */
    private dragOffset: IPoint = { x: 0, y: 0 }

    public constructor(entity: Entity, sort = true) {
        this.m_Entity = entity

        EntityContainer.mappings.set(this.m_Entity.entityNumber, this)

        this.visualizationArea = G.BPC.underlayContainer.create(this.m_Entity.name, this.position)
        this.entityInfo = G.BPC.overlayContainer.createEntityInfo(this.m_Entity, this.position)

        this.redraw(false, sort)
        if (sort) {
            this.redrawSurroundingEntities()
            this.queueUnpairedCheck(this.m_Entity.position)
        } else {
            // initBP: the grid already holds the whole blueprint, so this
            // check is final and there are no neighbours to revisit
            this.updateUnpairedMarker()
        }

        const onRecipeChange = (): void => {
            this.redrawEntityInfo()
            if (this.m_Entity.name === 'chemical-plant' || this.m_Entity.mayCraftWithFluid) {
                this.redraw()
                this.redrawSurroundingEntities()
            }
        }

        const onDirectionChange = (): void => {
            this.redraw()
            this.redrawSurroundingEntities()

            this.updateUndergroundLine()
            this.queueUnpairedCheck(this.m_Entity.position)
            this.redrawEntityInfo()
            G.BPC.wiresContainer.update(this.m_Entity.entityNumber)
        }

        const onDirectionTypeChange = (): void => {
            this.redraw()
            this.redrawSurroundingEntities()

            this.updateUndergroundLine()
            this.queueUnpairedCheck(this.m_Entity.position)
        }

        const onPositionChange = (newPos: IPoint, oldPos: IPoint): void => {
            this.redraw()
            this.redrawSurroundingEntities(oldPos)
            this.redrawSurroundingEntities(newPos)

            this.updateUndergroundLine()
            this.queueUnpairedCheck(oldPos, newPos)
            this.redrawEntityInfo()
            G.BPC.wiresContainer.update(this.m_Entity.entityNumber)
            this.visualizationArea.moveTo(this.position)
        }

        const onModulesChange = (): void => {
            this.redrawEntityInfo()
            if (this.m_Entity.type === 'beacon') {
                this.redraw()
            }
        }

        /*
            The info panel's speed line reads the stack size, and nothing else
            drawn for an inserter does. Only while hovered, because that is when
            the panel is showing this entity - an undo pressed there would
            otherwise leave it on the old number until the pointer moved (#339).
        */
        const onInserterStackSizeChange = (): void => {
            if (G.BPC.hoverContainer === this) G.UI.updateEntityInfoPanel(this.m_Entity)
        }

        const onDisplayPanelIconChange = (): void => {
            this.redraw()
        }

        const onDisplayPanelLabelChange = (): void => {
            this.redrawEntityInfo()
            if (G.BPC.hoverContainer === this) this.updateDisplayPanelTooltip(true)
        }

        const onEntityDestroy = (): void => {
            this.redrawSurroundingEntities()

            for (const s of this.entitySprites) {
                s.destroy()
            }

            EntityContainer.mappings.delete(this.m_Entity.entityNumber)

            this.cursorBox = undefined
            this.destroyUnpairedMarker()
            // the grid has already let go of this entity, so a neighbour it was
            // paired with now finds nothing
            this.queueUnpairedCheck(this.m_Entity.position)

            this.visualizationArea.destroy()

            if (this.entityInfo !== undefined) {
                this.entityInfo.destroy()
            }
        }

        this.m_Entity.on('recipe', onRecipeChange)
        this.m_Entity.on('direction', onDirectionChange)
        // Mirroring moves fluid connections and the circuit connector, as turning does.
        this.m_Entity.on('mirror', onDirectionChange)
        this.m_Entity.on('directionType', onDirectionTypeChange)
        this.m_Entity.on('position', onPositionChange)
        this.m_Entity.on('modules', onModulesChange)

        this.m_Entity.on('quality', this.redrawEntityInfo)
        this.m_Entity.on('filters', this.redrawEntityInfo)
        this.m_Entity.on('inserterStackSize', onInserterStackSizeChange)
        this.m_Entity.on('splitterInputPriority', this.redrawEntityInfo)
        this.m_Entity.on('splitterOutputPriority', this.redrawEntityInfo)
        this.m_Entity.on('displayPanelIcon', onDisplayPanelIconChange)
        this.m_Entity.on('displayPanelText', onDisplayPanelLabelChange)
        this.m_Entity.on('displayPanelAlwaysShow', onDisplayPanelLabelChange)
        this.m_Entity.on('station', this.redrawEntityInfo)
        this.m_Entity.on('schedule', this.redrawEntityInfo)

        this.m_Entity.on('destroy', onEntityDestroy)

        G.BPC.on('destroyed', () => {
            this.m_Entity.off('recipe', onRecipeChange)
            this.m_Entity.off('direction', onDirectionChange)
            this.m_Entity.off('mirror', onDirectionChange)
            this.m_Entity.off('directionType', onDirectionTypeChange)
            this.m_Entity.off('position', onPositionChange)
            this.m_Entity.off('modules', onModulesChange)

            this.m_Entity.off('quality', this.redrawEntityInfo)
            this.m_Entity.off('filters', this.redrawEntityInfo)
            this.m_Entity.off('inserterStackSize', onInserterStackSizeChange)
            this.m_Entity.off('splitterInputPriority', this.redrawEntityInfo)
            this.m_Entity.off('splitterOutputPriority', this.redrawEntityInfo)
            this.m_Entity.off('displayPanelIcon', onDisplayPanelIconChange)
            this.m_Entity.off('displayPanelText', onDisplayPanelLabelChange)
            this.m_Entity.off('displayPanelAlwaysShow', onDisplayPanelLabelChange)
            this.m_Entity.off('station', this.redrawEntityInfo)
            this.m_Entity.off('schedule', this.redrawEntityInfo)

            this.m_Entity.off('destroy', onEntityDestroy)

            /*
                Replacing a blueprint never destroys the outgoing one's entities,
                so nothing else takes these out of the index (issue #42). The
                identity check is what makes this safe under the load ordering:
                Editor.loadBlueprint runs the new blueprint's initBP() *before*
                destroying the old container, so the new containers have already
                claimed the entity numbers they share - and a blanket delete here
                would remove the entries just written.
            */
            if (EntityContainer.mappings.get(this.m_Entity.entityNumber) === this) {
                EntityContainer.mappings.delete(this.m_Entity.entityNumber)
            }

            // Unlinking alone would leave these for the GC; the old container was
            // destroyed with pixi's default destroyChildren: false, so its sprites
            // are merely detached from the stage.
            for (const s of this.entitySprites) {
                s.destroy()
            }
            this.visualizationArea.destroy()
            if (this.entityInfo !== undefined) {
                this.entityInfo.destroy()
            }
            this.destroyUnpairedMarker()
        })
    }

    private static generateUpdateGroups(): Map<string, Set<string>> {
        const mappigs = [
            {
                is: [
                    'transport-belt',
                    'fast-transport-belt',
                    'express-transport-belt',
                    'turbo-transport-belt',
                    'splitter',
                    'fast-splitter',
                    'express-splitter',
                    'turbo-splitter',
                    'underground-belt',
                    'fast-underground-belt',
                    'express-underground-belt',
                    'turbo-underground-belt',
                    'loader',
                    'fast-loader',
                    'express-loader',
                    'turbo-loader',
                    'lane-splitter',
                ],
                updates: [
                    'transport-belt',
                    'fast-transport-belt',
                    'express-transport-belt',
                    'turbo-transport-belt',
                    'splitter',
                    'fast-splitter',
                    'express-splitter',
                    'turbo-splitter',
                    'underground-belt',
                    'fast-underground-belt',
                    'express-underground-belt',
                    'turbo-underground-belt',
                    'loader',
                    'fast-loader',
                    'express-loader',
                    'turbo-loader',
                    'lane-splitter',
                ],
            },
            {
                is: ['heat-pipe', 'nuclear-reactor', 'heat-exchanger', 'heat-interface'],
                updates: ['heat-pipe', 'nuclear-reactor', 'heat-exchanger', 'heat-interface'],
            },
            {
                has: ['fluid_box', 'output_fluid_box', 'fluid_boxes'],
                updates: ['fluid_box', 'output_fluid_box', 'fluid_boxes'],
            },
            {
                is: ['stone-wall', 'gate', 'legacy-straight-rail', 'straight-rail'],
                updates: ['stone-wall', 'gate', 'legacy-straight-rail', 'straight-rail'],
            },
            {
                // A platform hub carries the same connection graphics and joins
                // to a bay in game, so it has to redraw with them (issue #364).
                is: ['cargo-bay', 'cargo-landing-pad', 'space-platform-hub'],
                updates: ['cargo-bay', 'cargo-landing-pad', 'space-platform-hub'],
            },
        ]

        return mappigs
            .map(uG => {
                if (!uG.has) return uG
                const entities = Object.values(FD.entities)
                return {
                    is: entities
                        .filter(e => Object.keys(e).find(k => uG.has.includes(k)))
                        .map(e => e.name),
                    updates: entities
                        .filter(e => Object.keys(e).find(k => uG.updates.includes(k)))
                        .map(e => e.name),
                }
            })
            .reduce<Map<string, Set<string>>>((map, cV) => {
                for (const k of cV.is) {
                    const updates = map.get(k)
                    if (updates === undefined) {
                        map.set(k, new Set(cV.updates))
                    } else {
                        for (const v of cV.updates) {
                            updates.add(v)
                        }
                    }
                }
                return map
            }, new Map())
    }

    public get entity(): Entity {
        return this.m_Entity
    }

    /**
     * Whether the entity info overlay is currently shown, `false` when there is
     * none to show at all. Exposed for tests/display-panel-editor.spec.ts: the
     * hover-tooltip/always-show swap in pointerOverEventHandler and
     * pointerOutEventHandler toggles this container's own `visible` rather than
     * anything `overlayInfoTally` (tests/overlay-container.spec.ts) can see,
     * since that tally reads what `createEntityInfo` built, not whether the
     * container it produced is currently on screen.
     */
    public get entityInfoVisible(): boolean {
        return this.entityInfo?.visible ?? false
    }

    /** Live overlay origin in pixels, used to verify that badges follow moves and undo. */
    public get entityInfoPosition(): IPoint | undefined {
        return this.entityInfo ? { x: this.entityInfo.x, y: this.entityInfo.y } : undefined
    }

    /** The live overlay itself, for test hooks that read what it currently shows. */
    public get liveEntityInfo(): Container | undefined {
        return this.entityInfo
    }

    public get position(): IPoint {
        return {
            x: this.m_Entity.position.x * 32,
            y: this.m_Entity.position.y * 32,
        }
    }

    /**
     * Shifts the drawn sprites and the info overlay without touching the model
     * - the move-drag preview. Zero puts them back. The wires are not shifted:
     * `WiresContainer` draws from model positions and re-reads them on the
     * position event the drop emits, so they catch up on commit rather than
     * following the drag.
     */
    /** Where the sprites are drawn relative to the model, in pixels; zero outside a drag. See tests/persistent-selection.spec.ts. */
    public get dragOffsetPx(): IPoint {
        return { ...this.dragOffset }
    }

    public setDragOffset(offset: IPoint): void {
        const dx = offset.x - this.dragOffset.x
        const dy = offset.y - this.dragOffset.y
        this.dragOffset = offset
        this.shiftDrawn(dx, dy)
    }

    private shiftDrawn(dx: number, dy: number): void {
        if (dx === 0 && dy === 0) return
        for (const s of this.entitySprites) {
            s.position.set(s.x + dx, s.y + dy)
        }
        if (this.entityInfo !== undefined) {
            this.entityInfo.position.set(this.entityInfo.x + dx, this.entityInfo.y + dy)
        }
        if (this.unpairedMarker !== undefined) {
            this.unpairedMarker.position.set(this.unpairedMarker.x + dx, this.unpairedMarker.y + dy)
        }
    }

    /** `undefined` removes the box, which is how every hover-out and mode exit clears it. */
    public set cursorBox(type: CursorBoxType | undefined) {
        if (this.cursorBoxContainer) {
            this.cursorBoxContainer.destroy()
            this.cursorBoxContainer = undefined
        }
        if (type !== undefined) {
            this.cursorBoxContainer = G.BPC.overlayContainer.createCursorBox(
                this.position,
                this.m_Entity.size,
                type
            )
        }
    }

    private createUndergroundLine(): void {
        this.undergroundLine = G.BPC.overlayContainer.createUndergroundLine(
            this.m_Entity.name,
            this.m_Entity.position,
            this.m_Entity.direction,
            this.m_Entity.undergroundSearchDirection
        )
    }

    private get isUnderground(): boolean {
        return this.m_Entity.type === 'underground-belt' || this.m_Entity.type === 'pipe-to-ground'
    }

    /**
     * Draws or clears the alt-mode marker, from the same partner lookup the
     * hover line uses. `initBP` calls it directly; every edit goes through
     * `queueUnpairedCheck` instead.
     */
    private updateUnpairedMarker(): void {
        this.destroyUnpairedMarker()
        if (!this.isUnderground) return
        const partner = G.bp.entityPositionGrid.getUndergroundPartner(
            this.m_Entity.name,
            this.m_Entity.position,
            this.m_Entity.direction,
            this.m_Entity.undergroundSearchDirection
        )
        if (partner !== undefined) return
        this.unpairedMarker = G.BPC.overlayContainer.createUnpairedMarker(
            this.m_Entity.entityNumber,
            {
                x: this.position.x + this.dragOffset.x,
                y: this.position.y + this.dragOffset.y,
            },
            this.m_Entity.size
        )
    }

    private destroyUnpairedMarker(): void {
        if (this.unpairedMarker) {
            this.unpairedMarker.destroy()
            this.unpairedMarker = undefined
        }
    }

    /**
     * Asks for this underground's marker to be re-checked, together with every
     * same-name underground in reach of each of `positions` - the places it
     * arrived at, left or turned at, the only ones whose pairing that edit can
     * change. The check waits for the whole batch of edits to land
     * (`flushUnpairedChecks`, on `History.onSettled`) and runs at once only
     * outside one.
     *
     * The wait is what keeps a group edit right. A group move or mirror
     * relocates its members one at a time, and `getOpposingEntity` only reads
     * a cell holding a single entity, so partway through, a member sitting on
     * a tile another member has not left yet hides everything past it. A pair
     * checked at that moment kept its "unpaired" marker after the move had put
     * it back together (tests/unpaired-underground-markers.spec.ts). Undo and
     * redo replay the same one-at-a-time writes, so they wait too.
     */
    private queueUnpairedCheck(...positions: IPoint[]): void {
        if (!this.isUnderground) return
        EntityContainer.pendingUnpairedChecks.add(this.m_Entity.entityNumber)
        for (const position of positions) {
            EntityContainer.pendingNeighbourScans.push({
                name: this.m_Entity.name,
                position: { x: position.x, y: position.y },
            })
        }
        if (!G.bp.history.busy) EntityContainer.flushUnpairedChecks()
    }

    /**
     * Runs the checks `queueUnpairedCheck` held back, each underground once
     * however many edits named it, against the grid as the batch left it.
     * Numbers are looked up again rather than held as containers, so an
     * underground deleted within the batch is skipped and one re-created under
     * the same number (a fast replace, an undo) is checked as it is now.
     */
    public static flushUnpairedChecks(): void {
        if (EntityContainer.pendingUnpairedChecks.size === 0) return
        const numbers = new Set(EntityContainer.pendingUnpairedChecks)
        const scans = EntityContainer.pendingNeighbourScans.splice(0)
        EntityContainer.pendingUnpairedChecks.clear()

        for (const { name, position } of scans) {
            for (const entity of G.bp.entityPositionGrid.getUndergroundsInReach(name, position)) {
                numbers.add(entity.entityNumber)
            }
        }
        for (const entityNumber of numbers) {
            EntityContainer.mappings.get(entityNumber)?.updateUnpairedMarker()
        }
    }

    private destroyUndergroundLine(): void {
        if (this.undergroundLine) {
            this.undergroundLine.destroy()
            this.undergroundLine = undefined
        }
    }

    private updateUndergroundLine(): void {
        if (G.BPC.hoverContainer === this) {
            this.destroyUndergroundLine()
            this.createUndergroundLine()
        }
    }

    /*
        An arrow property, not a method, because it is handed to Entity's
        emitter as a listener. That gives it one stable identity per container
        for the paired off() to match on, and its own `this` - so the emitter's
        third context argument is no longer needed at either end.
    */
    private readonly redrawEntityInfo = (): void => {
        if (
            this.entityInfo !== undefined ||
            // Any entity can carry one, whatever its type.
            this.m_Entity.quality !== undefined ||
            this.m_Entity.moduleSlots !== 0 ||
            this.m_Entity.type === 'splitter' ||
            isCraftingMachine(this.m_Entity.entityData) ||
            this.m_Entity.type === 'mining-drill' ||
            this.m_Entity.type === 'boiler' ||
            this.m_Entity.type === 'generator' ||
            this.m_Entity.type === 'pump' ||
            this.m_Entity.type === 'offshore-pump' ||
            this.m_Entity.type === 'arithmetic-combinator' ||
            this.m_Entity.type === 'decider-combinator' ||
            this.m_Entity.type === 'inserter' ||
            this.m_Entity.type === 'logistic-container' ||
            this.m_Entity.type === 'display-panel' ||
            this.m_Entity.type === 'train-stop'
        ) {
            if (this.entityInfo !== undefined) {
                this.entityInfo.destroy()
            }
            this.entityInfo = G.BPC.overlayContainer.createEntityInfo(this.m_Entity, this.position)
            if (this.entityInfo !== undefined) {
                this.entityInfo.position.set(
                    this.entityInfo.x + this.dragOffset.x,
                    this.entityInfo.y + this.dragOffset.y
                )
            }
        }

        G.UI.updateEntityInfoPanel(this.m_Entity)
    }

    public pointerOverEventHandler(): void {
        this.cursorBox = 'regular'
        this.createUndergroundLine()

        G.UI.updateEntityInfoPanel(this.m_Entity)
        this.visualizationArea.show()

        this.updateDisplayPanelTooltip(true)
    }

    /**
     * Swaps a display panel's always-show label (drawn by createEntityInfo) for
     * the hover tooltip (all lines, per the wiki) or back, since the two would
     * otherwise stack. Hiding never asks for the text: an undo can take it away
     * while the pointer is on the panel, and the tooltip then stayed up (#234).
     */
    private updateDisplayPanelTooltip(hovered: boolean): void {
        if (this.m_Entity.type !== 'display-panel') return

        const show = hovered && !!this.m_Entity.displayPanelText
        if (this.entityInfo !== undefined) this.entityInfo.visible = !show

        if (show) G.BPC.overlayContainer.showEntityTooltip(this.m_Entity, this.position)
        else G.BPC.overlayContainer.hideEntityTooltip()
    }

    public pointerOutEventHandler(): void {
        this.cursorBox = undefined
        this.destroyUndergroundLine()

        G.UI.updateEntityInfoPanel(undefined)
        this.visualizationArea.hide()

        this.updateDisplayPanelTooltip(false)
    }

    private redrawSurroundingEntities(position: IPoint = this.m_Entity.position): void {
        const updatesEntities = EntityContainer.updateGroups.get(this.m_Entity.name)
        if (!updatesEntities) return
        const area = {
            x: position.x,
            y: position.y,
            w: this.m_Entity.size.x,
            h: this.m_Entity.size.y,
        }
        if (
            this.m_Entity.type === 'legacy-straight-rail' ||
            this.m_Entity.type === 'straight-rail'
        ) {
            G.bp.entityPositionGrid
                .getEntitiesInArea(area)
                .filter(e => e.type === 'gate')
                .forEach(entity => EntityContainer.containerOf(entity.entityNumber).redraw())
        } else {
            const entities = G.bp.entityPositionGrid.getSurroundingEntities(area)

            // We need to update a larger area because belt endings might change
            if (
                this.m_Entity.type === 'transport-belt' ||
                this.m_Entity.type === 'splitter' ||
                this.m_Entity.type === 'underground-belt' ||
                this.m_Entity.type === 'loader'
            ) {
                entities.push(
                    ...G.bp.entityPositionGrid.getSurroundingEntities({
                        ...area,
                        w: area.w + 2,
                        h: area.h + 2,
                    })
                )
            }

            entities
                .filter(entity => updatesEntities.has(entity.name))
                .forEach(entity => {
                    EntityContainer.containerOf(entity.entityNumber).redraw()
                    if (entity.type === 'transport-belt') {
                        G.BPC.wiresContainer.update(entity.entityNumber)
                    }
                })
        }
    }

    public redraw(ignoreConnections?: boolean, sort = !G.BPC.sortDeferred): void {
        for (const s of this.entitySprites) {
            s.destroy()
        }
        this.entitySprites = EntitySprite.getParts(
            this.m_Entity,
            this.position,
            ignoreConnections ? undefined : G.bp.entityPositionGrid
        )
        for (const s of this.entitySprites) {
            s.position.set(s.x + this.dragOffset.x, s.y + this.dragOffset.y)
        }
        G.BPC.addEntitySprites(this.entitySprites, sort)
    }
}
