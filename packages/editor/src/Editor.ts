// import pixi modules first (they will register themselves as extensions)
import 'pixi.js/app'
import 'pixi.js/events'
import 'pixi.js/filters'
import 'pixi.js/sprite-tiling'
import 'pixi.js/text'
import 'pixi.js/graphics'
import 'pixi.js/basis'

import { Application, Container, TextureSource, setBasisTranscoderPath, Assets } from 'pixi.js'
import basisTranscoderJS from './basis/transcoder.1.16.4.js?url'
import basisTranscoderWASM from './basis/transcoder.1.16.4.wasm?url'
import { loadData } from './core/factorioData'
import G, { Logger, QuickActions } from './common/globals'
import { Blueprint } from './core/Blueprint'
import { BlueprintContainer, EditorMode, GridPattern } from './containers/BlueprintContainer'
import { EntityContainer } from './containers/EntityContainer'
import { PaintTileContainer } from './containers/PaintTileContainer'
import { UIContainer } from './UI/UIContainer'
import { Dialog } from './UI/controls/Dialog'
import { ActionRegistry, MouseButton } from './actions'
import { IPoint } from './types'
import type { BillOfMaterials } from './core/billOfMaterials'
import type { DrawnMaterialSlot } from './UI/BillOfMaterialsDialog'
import type { ScrollAreaState } from './UI/controls/ScrollArea'

/**
 * A single object rather than trailing positional parameters, so a caller
 * can supply just `logger` without also passing `quickActions` positionally
 * ahead of it (or the reverse) - two optional-ish things read far more
 * clearly as named fields than as an ordered pair, and a third one added
 * later cannot reshuffle anyone's call site the way a new positional
 * parameter would.
 */
export interface EditorInitOptions {
    quickActions?: QuickActions
    logger?: Logger
}

/**
 * What `G.quickActions` falls back to when `init` is called without one - a
 * partial options object, or any JS-side caller, previously left it
 * `undefined` with nothing guarding a single read site, so the first click
 * on ShortcutBar's export-image slot threw `Cannot read properties of
 * undefined (reading 'exportImage')`, naming neither `quickActions` nor
 * that it was ever optional to begin with (#242 review). `@fbe/editor` is
 * workspace-internal with one consumer today (`packages/website`, which
 * always supplies the real one), so this is about failure *shape* for a
 * future or partial caller rather than a broken published API - every
 * member here reports the same clear reason through `G.logger` instead of
 * crashing, so a read-only or otherwise clipboard/file-less embed degrades
 * instead of throwing from deep inside a click handler.
 */
const missingQuickActionsMessage =
    'This embed has no import/export/clipboard actions configured (EditorInitOptions.quickActions was not supplied).'
const noopQuickActions: QuickActions = {
    getCurrentBook: () => undefined,
    selectBookEntry: () => Promise.resolve(),
    importReplace: () => {
        G.logger({ text: missingQuickActionsMessage, type: 'error' })
        return Promise.resolve(false)
    },
    importAppend: () => {
        G.logger({ text: missingQuickActionsMessage, type: 'error' })
        return Promise.resolve(false)
    },
    exportImage: () => {
        G.logger({ text: missingQuickActionsMessage, type: 'error' })
        return false
    },
    encodeCurrent: () => {
        G.logger({ text: missingQuickActionsMessage, type: 'error' })
        return Promise.resolve(undefined)
    },
    copyShareLink: () => {
        G.logger({ text: missingQuickActionsMessage, type: 'error' })
        return Promise.resolve(undefined)
    },
    readClipboardText: () => {
        /*
            Resolves rather than rejects, unlike an earlier version of this
            (#242 review): every other member here reports through
            `G.logger` and resolves to a falsy value instead, and
            `ImportDialog`'s Paste button both `.then`s a successful read
            into the field *and* `.catch`es a failed one into a second
            `G.logger` call - so rejecting here logged this message once
            and then the caught error a second time, two toasts for one
            click where every sibling action logs once. An empty string
            resolves the same way `importReplace`/`importAppend`/
            `exportImage` resolve `false` and `encodeCurrent` resolves
            `undefined` - Paste's `.then` sets the field to it, which is a
            harmless no-op here since there was never anything to read.
        */
        G.logger({ text: missingQuickActionsMessage, type: 'error' })
        return Promise.resolve('')
    },
}

export class Editor {
    public async init(canvas: HTMLCanvasElement, options: EditorInitOptions): Promise<void> {
        setBasisTranscoderPath({ jsUrl: basisTranscoderJS, wasmUrl: basisTranscoderWASM })

        TextureSource.defaultOptions.scaleMode = 'linear'
        TextureSource.defaultOptions.addressMode = 'repeat'

        if (options.logger) {
            G.logger = options.logger
        }

        G.quickActions = options.quickActions ?? noopQuickActions

        const app = new Application()

        await Promise.all([
            fetch('/data/data.json')
                .then(res => res.text())
                .then(modules => loadData(modules)),
            app.init({
                canvas,
                // Pixi's WebGPU renderer throws once a frame draws about 2,000 quality badges.
                preference: 'webgl',
                resolution: window.devicePixelRatio,
                autoDensity: true,
                skipExtensionImports: true,
                roundPixels: true,
                bezierSmoothness: 0.75,
                hello: true,
            }),
            Assets.init(),
        ])

        G.app = app

        G.app.renderer.resize(window.innerWidth, window.innerHeight)
        window.addEventListener(
            'resize',
            () => G.app.renderer.resize(window.innerWidth, window.innerHeight),
            false
        )

        this.initActions()

        G.bp = new Blueprint()
        G.BPC = new BlueprintContainer(G.bp)
        G.app.stage.addChild(G.BPC)

        G.UI = new UIContainer()
        G.app.stage.addChild(G.UI)
        G.UI.showDebuggingLayer = G.debug
    }

    public get moveSpeed(): number {
        return G.BPC.moveSpeed
    }
    public set moveSpeed(speed: number) {
        G.BPC.moveSpeed = speed
    }

    public get gridColor(): number {
        return G.BPC.gridColor
    }
    public set gridColor(color: number) {
        G.BPC.gridColor = color
    }

    public get gridPattern(): GridPattern {
        return G.BPC.gridPattern
    }
    public set gridPattern(pattern: GridPattern) {
        G.BPC.gridPattern = pattern
    }

    /** One entry per slot, undefined where the slot is empty. */
    public get quickbarItems(): (string | undefined)[] {
        return G.UI.quickbarPanel.serialize()
    }
    public set quickbarItems(items: (string | undefined)[]) {
        G.UI.quickbarPanel.generateSlots(items)
    }

    public get limitWireReach(): boolean {
        return G.BPC.limitWireReach
    }
    public set limitWireReach(limit: boolean) {
        G.BPC.limitWireReach = limit
    }

    /** The resolution the image export renders at: 1 is 32 px per tile. */
    public get pictureResolution(): number {
        return G.BPC.pictureResolution
    }
    public set pictureResolution(resolution: number) {
        G.BPC.pictureResolution = resolution
    }

    /**
     * The interaction mode the canvas is in, by name - NONE, EDIT, PAINT, PAN,
     * COPY, DELETE, SELECT or MOVE. Exposed for tests/editor-mode-input.spec.ts,
     * which is the first spec to drive real pointer and keyboard input (issue
     * #44); the name rather than the enum member so a test does not have to
     * import it.
     */
    public get mode(): string {
        return EditorMode[G.BPC.mode]
    }

    /**
     * The entity numbers in the persistent selection, in insertion order. The
     * only way a spec can see what an Alt-drag swept, since the selection is
     * not a mode - `mode` reads NONE once the drag is released. See
     * tests/persistent-selection.spec.ts.
     */
    public get selectedEntityNumbers(): number[] {
        return G.BPC.selectedEntityNumbers
    }

    /** Whether the entity's selection box is tinted as blocked. See tests/persistent-selection.spec.ts. */
    public selectionHighlightBlocked(entityNumber: number): boolean {
        return G.BPC.selectionHighlightBlocked(entityNumber)
    }

    /**
     * How far the entity's sprites are drawn from where its model says it is,
     * in pixels. A move-drag previews by displacing the sprites and nothing
     * else can see that; a leaked offset leaves an entity drawn where it is
     * not. Undefined for an entity with no container. See
     * tests/persistent-selection.spec.ts.
     */
    public entityDragOffset(entityNumber: number): IPoint | undefined {
        return EntityContainer.mappings.get(entityNumber)?.dragOffsetPx
    }

    /**
     * Whether the entity-info overlay (the AltLeft toggle) is showing. Needed
     * to prove a tap of Alt still toggles it while an Alt-drag selection does
     * not - each overlay action tracks its own pending tap. See
     * tests/persistent-selection.spec.ts.
     */
    public get infoOverlayVisible(): boolean {
        return G.BPC.infoOverlayVisible
    }

    /**
     * The entity numbers of the underground belts and pipes to ground alt mode
     * marks as having no partner (#344), none while alt mode is off. See
     * tests/unpaired-underground-markers.spec.ts.
     */
    public get unpairedUndergroundMarkers(): number[] {
        return G.BPC.unpairedUndergroundMarkers
    }

    /**
     * How many underground lines are drawn, for the hovered entity or a paste
     * preview. See tests/paste-underground-line.spec.ts.
     */
    public get undergroundLineCount(): number {
        return G.BPC.undergroundLineCount
    }

    /**
     * `History.revision`. A group move or mirror has to be *one* undo step, and
     * counting transactions is the only way a spec can tell one from two - the
     * end state of the entities is the same either way. See
     * tests/persistent-selection.spec.ts, and `revision`'s own doc comment for
     * what this number does and does not promise.
     */
    public get historyRevision(): number {
        return G.bp.history.revision
    }

    /**
     * Where an entity currently sits in screen coordinates, or undefined if no
     * blueprint is loaded or it holds no such entity.
     *
     * The counterpart to `mode` for issue #44: asserting that hovering an entity
     * enters EDIT first needs a way to put the pointer on one, and the editor
     * only ever mapped screen -> world. Kept here rather than in the spec so the
     * tile -> world pixel convention stays inside the package that owns it.
     *
     * The point returned is the entity's centre, which is always inside one of
     * the tiles it occupies - so it hits the same position grid cell the hover
     * lookup reads, for a 1x1 entity on a half-tile centre as much as for an
     * even-sized one.
     *
     * These are client coordinates, the same space GridData reads pointer
     * events in, so a test can pass them straight to a synthetic pointer move
     * without correcting for the canvas offset.
     */
    public entityScreenPosition(entityNumber: number): IPoint | undefined {
        const entity = G.bp?.entities.get(entityNumber)
        if (entity === undefined) return undefined
        const [x, y] = G.BPC.toScreen(entity.position.x * 32, entity.position.y * 32)
        return { x, y }
    }

    /**
     * Where the entity sits in the **model**, in tiles.
     *
     * Not the same coordinates the blueprint was written with: loading
     * re-centres, so an entity encoded at (1, 1) is somewhere else by the time
     * it is in `G.bp`. A spec that needs to compute a position relative to a
     * loaded entity - rail signal snapping offsets, say - has to ask rather than
     * assume, and finding that out from a failing assertion costs a run.
     */
    public entityPosition(entityNumber: number): IPoint | undefined {
        return G.bp?.entities.get(entityNumber)?.position
    }

    /**
     * Whether the blueprint is drawn where the viewport says it is.
     *
     * See `BlueprintContainer.viewportRenderedInSync` - it is false only between
     * a viewport change and the next frame, and a mistake in
     * `Viewport.getTransform` can make it false permanently while every
     * coordinate the editor reports stays perfectly self-consistent (issue
     * #144).
     */
    /**
     * One step of the measured zoom ladder, for the `zoomIn`/`zoomOut` keybinds.
     *
     * The wheel does not come through here - it moves continuously along the
     * same curve, since quantising every trackpad event to a whole rung is what
     * made scrolling feel chunky (#206). This is the stepped route, and it is
     * the only one that lands on the values the game itself stops on. The game
     * has exactly these two controls, `zoom-in` and `zoom-out`.
     */
    public zoomStep(zoomIn: boolean): void {
        G.BPC.zoom(zoomIn)
    }

    /**
     * The viewport's current continuous scale, which is the zoom level.
     *
     * The editor draws 32 px per tile at scale 1, and so does Factorio at zoom
     * 1 - measured, not assumed (#206). Exposed because the zoom ladder is
     * otherwise invisible from outside: `zoom()` changes nothing a spec can
     * read, since entity positions move with the view rather than against it.
     */
    public get viewportScale(): number {
        return G.BPC.getViewportScale()
    }

    public get viewportRenderedInSync(): boolean {
        return G.BPC.viewportRenderedInSync
    }

    /**
     * Which entity the canvas currently considers hovered, or undefined when
     * none is - which is every mode but EDIT.
     *
     * `mode` alone cannot tell a test that the hover moved from one entity to
     * the next, since both ends of that move report EDIT (issue #44).
     */
    public get hoveredEntityNumber(): number | undefined {
        return G.BPC.hoverContainer?.entity.entityNumber
    }

    /**
     * Whether the paint container is currently drawn, or undefined when there
     * is no paint container at all.
     *
     * The two are worth telling apart: the container is hidden rather than
     * destroyed whenever the pointer leaves the canvas, and `mode` reports
     * PAINT either way (issue #53).
     */
    /** How many tile sprites the canvas is drawing. See tests/tiles.spec.ts. */
    public get tileSpriteCount(): number {
        return G.BPC.tileSpriteCount
    }

    public get paintContainerVisible(): boolean | undefined {
        return G.BPC.paintContainer?.visible
    }

    /**
     * Where the paint container sits, in tiles, and which way it faces.
     *
     * The only way a spec can see rail signal snapping (issue #133 item 2).
     * Nothing else exposes it: `paintContainerVisible` says the container is
     * drawn and `editorMode` says PAINT, but the whole of snapping is *which*
     * position and direction it settled on, and both are otherwise invisible
     * until the entity is placed - by which time a wrong snap and a missed
     * click look identical.
     *
     * Direction is undefined for a paint container that has none, which is
     * every blueprint paste.
     */
    public get paintContainerState():
        | { x: number; y: number; direction: number | undefined }
        | undefined {
        const pc = G.BPC.paintContainer
        if (pc === undefined) return undefined
        return {
            x: pc.x / 32,
            y: pc.y / 32,
            direction: (pc as unknown as { direction?: number }).direction,
        }
    }

    /**
     * Whether the copy cursor box is drawn on the settings-copy source.
     *
     * The one visible consequence of `Entity.canPasteSettings`, and so the only
     * way a spec can tell a pair the editor refuses from one it accepts and
     * writes nothing for. See tests/paste-cross-type-settings.spec.ts.
     */
    public get copyCursorBoxVisible(): boolean {
        return G.BPC.overlayContainer.copyCursorBoxVisible
    }

    /** The display panel hover tooltip's text. See tests/display-panel-editor.spec.ts. */
    public get entityTooltipText(): string | undefined {
        return G.BPC.overlayContainer.entityTooltipText
    }

    /**
     * The entity count drawn beside a copy, delete or select marquee, or
     * undefined when none is sweeping. See tests/bill-of-materials.spec.ts.
     */
    public get selectionCountText(): string | undefined {
        return G.BPC.overlayContainer.selectionCountText
    }

    /** How many dialogs are open. See tests/chest-editor.spec.ts. */
    public get openDialogCount(): number {
        return G.UI.openDialogCount
    }

    /** The topmost open dialog, for test hooks that read what it draws. */
    public get topDialog(): Container | undefined {
        return G.UI.topDialog
    }

    /** What the live entity info panel says, or undefined while it is hidden. */
    public get entityInfoPanelText(): string | undefined {
        return G.UI.entityInfoPanelText
    }

    /**
     * Where the topmost open dialog sits in client coordinates, so a spec can
     * click a control drawn inside it. Throws when nothing is open.
     */
    public get topDialogBounds(): { x: number; y: number; width: number; height: number } {
        return G.UI.topDialogBounds
    }

    /** Where the topmost open dialog's scroll area sits and how far it has scrolled, if it has one. */
    public get topDialogScroll(): ScrollAreaState | undefined {
        return G.UI.topDialogScroll
    }

    /** See `UIContainer.topDialogQualityButtons`. */
    public get topDialogQualityButtons(): UIContainer['topDialogQualityButtons'] {
        return G.UI.topDialogQualityButtons
    }

    /** The centre of each group tab of the topmost dialog, when that is an inventory. */
    public get topDialogInventoryTabs(): { x: number; y: number }[] | undefined {
        return G.UI.topDialogInventoryTabs
    }

    /** The string of every `Text` in the topmost open dialog, hidden ones included. Throws when nothing is open. */
    public get topDialogTexts(): string[] {
        return G.UI.topDialogTexts
    }

    /**
     * Opens BlueprintInfoEditor, the same as clicking its persistent
     * top-left button - which sits at a fixed screen position a spec could
     * click directly, but this avoids hardcoding that position in a second
     * place. See tests/blueprint-grid-position.spec.ts.
     */
    public openBlueprintInfoEditor(): void {
        G.UI.toggleBlueprintInfoEditor(G.bp)
    }

    /**
     * The tally the open bill of materials was drawn from, or undefined when
     * none is open. See tests/bill-of-materials.spec.ts.
     */
    public get billOfMaterials(): BillOfMaterials | undefined {
        return G.UI.billOfMaterials
    }

    /**
     * What the open bill of materials drew in each slot - amount text and
     * quality badge - or undefined when none is open. See
     * tests/bill-of-materials.spec.ts.
     */
    public get billOfMaterialsSlots(): DrawnMaterialSlot[] | undefined {
        return G.UI.billOfMaterialsSlots
    }

    /** Where ShortcutBar sits in client coordinates. See tests/shortcut-bar.spec.ts. */
    public get shortcutBarBounds(): { x: number; y: number; width: number; height: number } {
        return G.UI.shortcutBarBounds
    }

    /** The shortcut bar's hover text on show, or undefined. See tests/shortcut-bar.spec.ts. */
    public get shortcutTooltip(): string | undefined {
        return G.UI.shortcutTooltip
    }

    /** Where the inventory bar sits in client coordinates. See tests/shortcut-bar.spec.ts. */
    public get quickbarBounds(): { x: number; y: number; width: number; height: number } {
        return G.UI.quickbarBounds
    }

    /** The inventory bar's hover text on show, or undefined. See tests/shortcut-bar.spec.ts. */
    public get quickbarTooltip(): string | undefined {
        return G.UI.quickbarTooltip
    }

    /** The page each inventory bar row shows, top row first, as its page button reads. */
    public get quickbarPages(): number[] {
        return G.UI.quickbarPanel.pages
    }

    /**
     * Opens ImportDialog, the same as clicking ShortcutBar's Import slot -
     * there is no keybind for opening it (only for the paste/append it
     * shortcuts), so a spec has no other way to reach it without computing
     * ShortcutBar's own screen position. See tests/quick-actions.spec.ts.
     */
    public openImportDialog(): void {
        G.UI.toggleImportDialog()
    }

    /** Same as `openImportDialog`, for ExportDialog. See tests/quick-actions.spec.ts. */
    public openExportDialog(): void {
        G.UI.toggleExportDialog()
    }

    /** `UIContainer.exportEncodeCount`. See tests/quick-actions.spec.ts. */
    public get exportEncodeCount(): number | undefined {
        return G.UI.exportEncodeCount
    }

    /** Pending export deadline, or undefined when none is armed. */
    public get exportReencodeDueAt(): number | undefined {
        return G.UI.exportReencodeDueAt
    }

    /** `UIContainer.exportReencodePending`. See tests/quick-actions.spec.ts. */
    public get exportReencodePending(): boolean | undefined {
        return G.UI.exportReencodePending
    }

    /** `UIContainer.flushExportReencode`. See tests/quick-actions.spec.ts. */
    public flushExportReencode(): boolean | undefined {
        return G.UI.flushExportReencode()
    }

    /** `UIContainer.setExportReencodeDebounceMs`. See tests/quick-actions.spec.ts. */
    public setExportReencodeDebounceMs(ms: number): void {
        G.UI.setExportReencodeDebounceMs(ms)
    }

    public get debug(): boolean {
        return G.debug
    }
    public set debug(debug: boolean) {
        G.debug = debug
        G.UI.showDebuggingLayer = debug
        if (G.bp) {
            G.bp.history.logging = debug
        }
    }

    /** `resolution` defaults to `pictureResolution`. */
    public getPicture(resolution?: number): Promise<Blob> {
        return G.BPC.getPicture(resolution)
    }

    public haveBlueprint(): boolean {
        return !G.bp.isEmpty()
    }

    /*
        The appended blueprint's own entities, still bound to it. They were
        rebound to G.BPC.bp, and PaintBlueprintContainer reads its wires from
        the first entity's blueprint - so an append lost its own wires and
        picked up the loaded blueprint's wherever entity numbers matched (#469).
        Nothing else there reads the binding: Entity.serialize copies the raw
        entity, and placing renumbers into G.BPC.bp.

        PaintBlueprintContainer also reads `entities[0]`, so an empty list threw
        and surfaced as "This entity is not supported yet." That path still
        dropped whatever the cursor was carrying, and an empty append keeps
        doing so, or the next click would place the previous paste.
    */
    public async appendBlueprint(bp: Blueprint): Promise<void> {
        const entities = bp.entities.valuesArray()
        if (entities.length === 0) {
            if (G.BPC.mode === EditorMode.PAINT) G.BPC.painting.destroy()
            G.logger({ text: 'This blueprint has no entities to append.', type: 'warning' })
            return
        }

        G.BPC.spawnPaintContainer(entities, 0)
    }

    /** Building the canvas once is far faster than moving every sprite on it. */
    private readonly redrawBlueprint = (moved: IPoint): void => {
        void this.loadBlueprint(G.bp)
        G.BPC.follow(moved)
    }

    public async loadBlueprint(bp: Blueprint): Promise<void> {
        const last = G.BPC
        const lastBp = G.bp
        let i: number
        try {
            i = G.app.stage.getChildIndex(last)
        } catch {
            i = G.app.stage.children.length
        }

        /*
            Publish, then undo on failure - not build first and publish after.
            Everything initBP builds reads the globals while it is being built:
            EntityContainer's constructor takes G.BPC.underlayContainer and
            G.BPC.overlayContainer, and TileContainer calls G.BPC.addTileSprites.
            A container filled before G.BPC pointed at it would put every sprite
            on the outgoing one.

            The undo has three parts, and the third is the one that is easy to
            miss. EntityContainer.mappings is static and keyed by entity number,
            so the new containers overwrite the outgoing blueprint's entries for
            every number the two share - and when the half-built container is
            destroyed, each of them deletes its own entry rather than putting the
            old one back. Restoring G.bp and G.BPC alone would leave the
            blueprint on screen with no containers in the index, and the next
            selection or wire redraw would throw in containerOf.

            Before this, a throw inside initBP left G.bp and G.BPC pointing at
            a blueprint that never reached the stage, while the stage kept
            drawing the old one.

            Both of the inputs that used to reach it are now dropped before
            initBP: a wire naming an entity the blueprint does not have, on
            decode since #457, and a wire to a connection point its entity does
            not have, in the Blueprint constructor since #488. The rollback
            specs arm a deliberate one instead (armUndrawableWire in
            packages/website).
        */
        const lastMappings = new Map(EntityContainer.mappings)
        let next: BlueprintContainer | undefined
        G.bp = bp
        try {
            next = new BlueprintContainer(bp)
            G.BPC = next
            next.initBP()
        } catch (error) {
            next?.destroy()
            G.bp = lastBp
            G.BPC = last
            EntityContainer.mappings.clear()
            for (const [entityNumber, container] of lastMappings) {
                EntityContainer.mappings.set(entityNumber, container)
            }
            throw error
        }

        Dialog.closeAll()
        G.UI.updateBookButton()
        G.app.stage.addChildAt(G.BPC, i)
        if (bp === lastBp) next.takeViewFrom(last)
        if (last.parent) {
            last.destroy()
        }
        lastBp?.off('turn', this.redrawBlueprint)
        bp.on('turn', this.redrawBlueprint)

        /*
            Here rather than in bpString's load warnings, because a book page is
            built when it is selected, long after decode has reported. Every page
            shown passes through this, so each one says what it left out. A turn
            redraws the blueprint already on show, which has said it once.
        */
        if (bp !== lastBp && bp.skippedWires > 0) {
            const n = bp.skippedWires
            G.logger({
                text: `Skipped ${n} wire${n === 1 ? '' : 's'} to connection points that do not exist`,
                type: 'warning',
            })
        }
    }

    private initActions(): void {
        G.actions = new ActionRegistry({
            // NONE -> PAN
            pan: {
                trigger: {
                    button: MouseButton.Left,
                },
                callbacks: {
                    onPress: () => G.BPC.panStart(),
                    onRelease: () => G.BPC.panEnd(),
                },
            },
            // PAINT
            build: {
                trigger: {
                    button: MouseButton.Left,
                },
                callbacks: {
                    onPress: () => G.BPC.buildStart(),
                    onRelease: () => G.BPC.buildEnd(),
                },
            },
            // PAINT | EDIT
            mine: {
                trigger: {
                    button: MouseButton.Right,
                },
                callbacks: {
                    onPress: () => G.BPC.mineStart(),
                    onRelease: () => G.BPC.mineEnd(),
                },
            },
            // EDIT
            openEntityGUI: {
                trigger: {
                    button: MouseButton.Left,
                },
                callbacks: {
                    onPress: () => G.BPC.openEditor(),
                },
            },
            // EDIT
            copyEntitySettings: {
                trigger: {
                    button: MouseButton.Right,
                },
                modifiers: {
                    shift: true,
                },
                callbacks: {
                    onPress: () => G.BPC.copyEntitySettings(),
                },
            },
            // EDIT
            pasteEntitySettings: {
                trigger: {
                    button: MouseButton.Left,
                },
                modifiers: {
                    shift: true,
                },
                callbacks: {
                    onPress: () => G.BPC.pasteEntitySettingsStart(),
                    onRelease: () => G.BPC.pasteEntitySettingsEnd(),
                },
                modifierCallbacks: {
                    onPress: () => G.BPC.pasteEntitySettingsModifiersStart(),
                    onRelease: () => G.BPC.pasteEntitySettingsModifiersEnd(),
                },
            },
            // any -> COPY
            copySelection: {
                trigger: {
                    button: MouseButton.Left,
                },
                modifiers: {
                    control: true,
                },
                callbacks: {
                    onPress: () => G.BPC.enterCopyMode(),
                    onRelease: () => G.BPC.exitCopyMode(),
                },
            },
            // any -> DELETE
            deleteSelection: {
                trigger: {
                    button: MouseButton.Right,
                },
                modifiers: {
                    control: true,
                },
                callbacks: {
                    onPress: () => G.BPC.enterDeleteMode(),
                    onRelease: () => G.BPC.exitDeleteMode(),
                },
            },
            // any -> SELECT; the swept entities stay selected after release
            selectGroup: {
                trigger: {
                    button: MouseButton.Left,
                },
                modifiers: {
                    alt: true,
                },
                callbacks: {
                    onPress: () => {
                        // A selection using Alt consumes every overlay tap held for that drag.
                        if (G.actions.get('selectGroup')?.keyCombo.includes('Alt')) {
                            infoOverlayTaps.clear()
                        }
                        return G.BPC.enterSelectMode()
                    },
                    onRelease: () => G.BPC.exitSelectMode(),
                },
            },

            moveUp: {
                trigger: {
                    code: 'KeyW',
                },
                callbacks: {
                    onPress: () => G.BPC.moveStart('up'),
                    onRelease: () => G.BPC.moveEnd('up'),
                },
            },
            moveLeft: {
                trigger: {
                    code: 'KeyA',
                },
                callbacks: {
                    onPress: () => G.BPC.moveStart('left'),
                    onRelease: () => G.BPC.moveEnd('left'),
                },
            },
            moveDown: {
                trigger: {
                    code: 'KeyS',
                },
                callbacks: {
                    onPress: () => G.BPC.moveStart('down'),
                    onRelease: () => G.BPC.moveEnd('down'),
                },
            },
            moveRight: {
                trigger: {
                    code: 'KeyD',
                },
                callbacks: {
                    onPress: () => G.BPC.moveStart('right'),
                    onRelease: () => G.BPC.moveEnd('right'),
                },
            },
            // Each physical Alt key owns its tap; a selection consumes all held taps.
            showInfo: {
                trigger: { code: 'AltLeft' },
                callbacks: {
                    onPress: () => armInfoOverlay('showInfo'),
                    onRelease: () => toggleInfoOverlay('showInfo'),
                },
            },
            showInfoRight: {
                trigger: { code: 'AltRight' },
                callbacks: {
                    onPress: () => armInfoOverlay('showInfoRight'),
                    onRelease: () => toggleInfoOverlay('showInfoRight'),
                },
            },
            closeWindow: {
                trigger: {
                    code: 'Escape',
                },
                callbacks: {
                    onPress: () => {
                        // A dialog is on top of the canvas, so it goes first.
                        if (Dialog.anyOpen()) {
                            Dialog.closeLast()
                        } else {
                            G.BPC.escape()
                        }
                        return true
                    },
                },
            },
            inventory: {
                trigger: {
                    code: 'KeyE',
                },
                callbacks: {
                    onPress: () => {
                        // If there is a dialog open, assume user wants to close it
                        if (Dialog.anyOpen()) {
                            Dialog.closeLast()
                        } else {
                            G.UI.createInventory(
                                'Inventory',
                                undefined,
                                (name, { quality }) => G.BPC.spawnPaintContainer(name, 0, quality),
                                true,
                                { initial: {} }
                            )
                        }
                        return true
                    },
                },
            },
            billOfMaterials: {
                trigger: {
                    code: 'KeyB',
                },
                callbacks: {
                    onPress: () => {
                        G.UI.toggleBillOfMaterials(G.bp)
                        return true
                    },
                },
            },
            focus: {
                trigger: {
                    code: 'KeyF',
                },
                callbacks: {
                    onPress: () => {
                        G.BPC.centerViewport()
                        return true
                    },
                },
            },
            rotate: {
                trigger: {
                    code: 'KeyR',
                },
                callbacks: {
                    onPress: () => {
                        G.BPC.rotate(false)
                        return true
                    },
                },
            },
            reverseRotate: {
                trigger: {
                    code: 'KeyR',
                },
                modifiers: { shift: true },
                callbacks: {
                    onPress: () => {
                        G.BPC.rotate(true)
                        return true
                    },
                },
            },
            flipHorizontal: {
                trigger: {
                    code: 'KeyF',
                },
                modifiers: { shift: true },
                callbacks: {
                    onPress: () => {
                        G.BPC.flip(false)
                        return true
                    },
                },
            },
            flipVertical: {
                trigger: {
                    code: 'KeyG',
                },
                modifiers: { shift: true },
                callbacks: {
                    onPress: () => {
                        G.BPC.flip(true)
                        return true
                    },
                },
            },
            pipette: {
                trigger: {
                    code: 'KeyQ',
                },
                callbacks: {
                    onPress: () => {
                        G.BPC.pipette()
                        return true
                    },
                },
            },
            increaseTileBuildingArea: {
                trigger: {
                    code: 'BracketRight',
                },
                callbacks: {
                    onPress: () => {
                        if (G.BPC.paintContainer instanceof PaintTileContainer) {
                            G.BPC.paintContainer.increaseSize()
                        }
                        return true
                    },
                },
            },
            decreaseTileBuildingArea: {
                trigger: {
                    code: 'BracketLeft',
                },
                callbacks: {
                    onPress: () => {
                        if (G.BPC.paintContainer instanceof PaintTileContainer) {
                            G.BPC.paintContainer.decreaseSize()
                        }
                        return true
                    },
                },
            },
            undo: {
                trigger: {
                    code: 'KeyZ',
                },
                modifiers: { control: true },
                callbacks: {
                    onPress: () => {
                        G.bp.history.undo()
                        return true
                    },
                },
            },
            redo: {
                trigger: {
                    code: 'KeyY',
                },
                modifiers: { control: true },
                callbacks: {
                    onPress: () => {
                        G.bp.history.redo()
                        return true
                    },
                },
            },
            moveEntityUp: {
                trigger: {
                    code: 'ArrowUp',
                },
                callbacks: {
                    onPress: () => {
                        G.BPC.moveEntity({ x: 0, y: -1 })
                        return true
                    },
                },
            },
            moveEntityLeft: {
                trigger: {
                    code: 'ArrowLeft',
                },
                callbacks: {
                    onPress: () => {
                        G.BPC.moveEntity({ x: -1, y: 0 })
                        return true
                    },
                },
            },
            moveEntityDown: {
                trigger: {
                    code: 'ArrowDown',
                },
                callbacks: {
                    onPress: () => {
                        G.BPC.moveEntity({ x: 0, y: 1 })
                        return true
                    },
                },
            },
            moveEntityRight: {
                trigger: {
                    code: 'ArrowRight',
                },
                callbacks: {
                    onPress: () => {
                        G.BPC.moveEntity({ x: 1, y: 0 })
                        return true
                    },
                },
            },
            quickbar1: {
                trigger: { code: 'Digit1' },
                callbacks: { onPress: () => bindKeyToSlot(0) },
            },
            quickbar2: {
                trigger: { code: 'Digit2' },
                callbacks: { onPress: () => bindKeyToSlot(1) },
            },
            quickbar3: {
                trigger: { code: 'Digit3' },
                callbacks: { onPress: () => bindKeyToSlot(2) },
            },
            quickbar4: {
                trigger: { code: 'Digit4' },
                callbacks: { onPress: () => bindKeyToSlot(3) },
            },
            quickbar5: {
                trigger: { code: 'Digit5' },
                callbacks: { onPress: () => bindKeyToSlot(4) },
            },
            quickbar6: {
                trigger: { code: 'Digit1' },
                modifiers: { shift: true },
                callbacks: { onPress: () => bindKeyToSlot(5) },
            },
            quickbar7: {
                trigger: { code: 'Digit2' },
                modifiers: { shift: true },
                callbacks: { onPress: () => bindKeyToSlot(6) },
            },
            quickbar8: {
                trigger: { code: 'Digit3' },
                modifiers: { shift: true },
                callbacks: { onPress: () => bindKeyToSlot(7) },
            },
            quickbar9: {
                trigger: { code: 'Digit4' },
                modifiers: { shift: true },
                callbacks: { onPress: () => bindKeyToSlot(8) },
            },
            quickbar10: {
                trigger: { code: 'Digit5' },
                modifiers: { shift: true },
                callbacks: { onPress: () => bindKeyToSlot(9) },
            },
            changeActiveQuickbar: {
                trigger: { code: 'KeyX' },
                callbacks: {
                    onPress: () => {
                        G.UI.quickbarPanel.changeActiveQuickbar()
                        return true
                    },
                },
            },
        })

        const bindKeyToSlot = (slot: number): boolean => {
            G.UI.quickbarPanel.bindKeyToSlot(slot)
            return true
        }

        const infoOverlayTaps = new Set<string>()
        const armInfoOverlay = (action: string): boolean => {
            infoOverlayTaps.add(action)
            return true
        }
        const toggleInfoOverlay = (action: string): void => {
            if (infoOverlayTaps.delete(action)) {
                G.BPC.overlayContainer.toggleEntityInfoVisibility()
            }
        }

        const pointerup = (e: PointerEvent): void => {
            G.actions.releaseButton(e)
        }

        window.addEventListener('pointerup', pointerup)

        const keydown = (e: KeyboardEvent): void => {
            if (e.repeat) return
            if (e.target instanceof HTMLInputElement) return
            if (e.target instanceof HTMLTextAreaElement) return
            G.actions.pressKey(e)
        }

        const keyup = (e: KeyboardEvent): void => {
            if (e.target instanceof HTMLInputElement) return
            if (e.target instanceof HTMLTextAreaElement) return
            G.actions.releaseKey(e)
        }

        const releaseAll = (): void => {
            G.actions.releaseAll()
        }

        window.addEventListener('keydown', keydown)
        window.addEventListener('keyup', keyup)
        window.addEventListener('blur', releaseAll)
    }
}
