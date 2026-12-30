/*
    The `window.__fbe_test` surface the website exposes for these specs, declared
    once. Two specs used to declare it independently and TypeScript rejects two
    `declare global` blocks that give the same property different types, so any
    spec needing a new hook has to add it here.

    The implementation lives in packages/website/src/index.ts, and since #292 it
    is assigned only under `import.meta.env.DEV`. So the specs run against the
    dev server `npm run localpreview` starts, never `vp preview` /
    `preview:website`: a production bundle has no hook, and `waitForEditor` below
    would then wait out its full 60s on every spec (#321).
*/

/** Entity name -> info overlay child count per placement, -1 for no overlay. */
export type OverlayTally = Record<string, number[]>

/** Entity name -> sprite data digest per placement, "FAILED" if the generator threw. */
export type SpriteDataTally = Record<string, string[]>

/**
 * Recipe name -> what each reader of its ingredient/result lists answered, in the
 * order [assemblerHasFluidInputs, assemblerHasFluidOutputs, createEntityInfo child
 * count]. "THREW" where the reader did not answer.
 */
export type RecipeShapeTally = Record<string, string[]>

/**
 * A filter as `Entity.filters` answers it: 1-based slot index, item name, count,
 * plus the 2.0 fields that used to be dropped on the way through (#88).
 */
export interface TestFilter {
    index: number
    name: string
    count?: number
    quality?: string
    comparator?: string
    max_count?: number
}

/**
 * The wider shape the setter takes, one entry per *slot*, so an empty slot is
 * present with no name. Mirrors the editor's `IFilterSlot`, structurally rather
 * than by import - the editor does not export it and this only needs the shape.
 */
export interface TestFilterSlot extends Omit<TestFilter, 'name'> {
    name: string | undefined
}

/** One rectangle in client coordinates. */
export interface ScrollBox {
    x: number
    y: number
    width: number
    height: number
}

/** `ScrollAreaState` from the editor, restated here because the specs do not import editor code. */
export interface ScrollState {
    scroll: number
    maxScroll: number
    viewport: ScrollBox
    track: ScrollBox
    thumb: ScrollBox | undefined
}

export interface FbeTestApi {
    getBlueprintOrBookFromSource: (source: string) => Promise<BlueprintOrBook>
    loadBp: (bp: unknown) => Promise<void>
    /** Opens BlueprintInfoEditor. See tests/blueprint-grid-position.spec.ts. */
    openBlueprintInfoEditor: () => void
    /**
     * `Blueprint.getIcon(1..4)`, read directly rather than through a
     * serialize() call - `encodeLoaded()` would work too, but `serialize()`
     * regenerates empty icon slots on every call (by design, see
     * `Blueprint.setIcon`'s own doc comment), which makes it unable to tell
     * "undo removed the regenerated icon" from "nothing happened and
     * serialize() regenerated it again anyway" - both look identical
     * through a re-serialize. See tests/blueprint-info-editor.spec.ts.
     */
    blueprintIcons: () => (string | undefined)[]
    /**
     * `Blueprint.createEntity`, driven directly rather than through the
     * canvas. A write hook for the same reason `setEntityFilters` is one:
     * every user path that creates an entity starts with a click on the
     * canvas, and that click blurs whatever DOM field was focused first - so
     * a spec that needs an entity to appear *while* a dialog field still
     * holds the keyboard cannot get there by driving the real input. See
     * tests/blueprint-info-editor.spec.ts.
     */
    createEntity: (name: string, x: number, y: number) => void
    /** Opens ImportDialog. See tests/quick-actions.spec.ts. */
    openImportDialog: () => void
    /** Opens ExportDialog. See tests/quick-actions.spec.ts. */
    openExportDialog: () => void
    /**
     * How many times the open ExportDialog has actually re-encoded, or
     * undefined when none is open - `ExportDialog.encodeCount`'s own doc
     * comment explains why this exists: a re-encode of unchanged content is
     * textually identical to no re-encode at all, so nothing about the
     * field's own text can show whether the change-detection in the
     * constructor is skipping needless work while idle. See
     * tests/quick-actions.spec.ts.
     */
    exportEncodeCount: () => number | undefined
    /**
     * Whether the open ExportDialog has a debounced re-encode still waiting
     * for its window; undefined if no dialog is open.
     */
    exportReencodePending: () => boolean | undefined
    /**
     * Runs the open ExportDialog's pending debounced re-encode now, and
     * answers whether there was one, or undefined if no dialog is open. Paired with
     * `setExportReencodeDebounceMs` so a spec can widen the window past its
     * own round-trip latency, edit, then read the coalesced result on demand
     * rather than racing the timer (#313). See tests/quick-actions.spec.ts.
     */
    flushExportReencode: () => boolean | undefined
    /**
     * Overrides ExportDialog's re-encode debounce, in ms, for re-encodes
     * scheduled after this call. Page-global; restore 500 ms after use.
     */
    setExportReencodeDebounceMs: (ms: number) => void
    /** Pending export deadline on the performance clock; undefined when none is armed. */
    exportReencodeDueAt: () => number | undefined
    /**
     * `exportString`/`exportImage`'s own empty-blueprint guard result - the
     * only part of either that is safe to call from a spec, since a
     * non-empty blueprint would reach the OS clipboard or a file save. See
     * tests/quick-actions.spec.ts.
     */
    exportGuardResult: () => { exportString: boolean; exportImage: boolean }
    /** `encodeCurrent`'s own empty-blueprint guard result. See tests/quick-actions.spec.ts. */
    encodeCurrentResult: () => Promise<string | undefined>
    /** ExportDialog's Copy link action. Writes the clipboard. See tests/share-link.spec.ts. */
    copyShareLink: () => Promise<{ link: string; copied: boolean } | undefined>
    /** The PNG the image export would save, without the download. See tests/image-export.spec.ts. */
    getPicture: (resolution?: number) => Promise<Blob>
    /**
     * The size of `EntityContainer.mappings`, the static entity-number ->
     * container index. Loading a blueprint should leave it holding exactly that
     * blueprint's containers - see tests/entity-container-mappings.spec.ts.
     */
    entityContainerCount: () => number
    /** Actual displayed overlay origin, in pixels; absent when there is no overlay. */
    liveOverlayPosition: (entityNumber: number) => { x: number; y: number } | undefined
    /**
     * Each quality badge on an entity's info overlay, as a frame in tiles from
     * the entity's centre; undefined when no entity has that number. See
     * tests/quality-badges.spec.ts.
     */
    qualityBadgeFrames: (
        entityNumber: number,
        live?: boolean
    ) => { quality: string; x: number; y: number; size: number }[] | undefined
    /**
     * A train stop's live name label, run by run - text runs as their text,
     * icons as `icon:<name>`; undefined when it has none. See
     * tests/train-stop-name.spec.ts.
     */
    stationNameRuns: (entityNumber: number) => string[] | undefined
    /** The same, for the preview in the topmost open dialog. */
    previewStationNameRuns: () => string[] | undefined
    /**
     * The row labels in the topmost open dialog, one list per row in order:
     * text runs as their text, icons as `icon:<name>`. See
     * tests/book-dialog.spec.ts.
     */
    bookRowRuns: () => string[][]
    /**
     * The same labels' vertical extent in their own row's coordinates, the
     * row's top being 0: where the top and bottom of all the text and icons
     * sit. See tests/book-dialog.spec.ts.
     */
    bookRowBands: () => { top: number; bottom: number }[]
    /**
     * How many EntitySprites the preview in the topmost open dialog draws, one
     * per sprite layer; undefined when no dialog is open. See
     * tests/display-panel-editor.spec.ts.
     */
    previewSpriteCount: () => number | undefined
    /**
     * The file each icon in a train stop's live name label was drawn from, in
     * order; layered icons join their files with ` + `.
     */
    stationNameIconFiles: (entityNumber: number) => string[] | undefined
    /** Writes `Entity.station`, as TrainStopEditor's name field does. */
    setStation: (entityNumber: number, station: string | undefined) => void
    overlayInfoTally: () => OverlayTally
    /**
     * Defaults to the loaded blueprint; pass one to tally a book entry instead.
     * `withGrid: false` withholds the position grid, the way the entity editor
     * and paint previews draw.
     */
    spriteDataTally: (blueprint?: unknown, opts?: { withGrid?: boolean }) => SpriteDataTally
    /**
     * The sheet each sprite layer of one entity in the loaded blueprint is cut
     * from, in draw order - what the tally's digest hashes away. A multi-file
     * layer's `filenames` are joined with ",". See
     * tests/foundry-pipe-connectors.spec.ts.
     */
    spriteLayerFiles: (entityNumber: number, opts?: { withGrid?: boolean }) => string[] | 'FAILED'
    /**
     * The bare-object path PaintEntityContainer draws with, for each direction.
     * An `undefined` entry omits `direction` entirely, which is what exercises
     * EntitySprite.getDrawData's `dir` default.
     */
    paintPreviewTally: (directions: (number | undefined)[]) => SpriteDataTally
    /**
     * Keyed by the recipe each entity carries. Takes the blueprint rather than
     * reading the loaded one: loading renders, and rendering is itself one of the
     * readers that throws on the awkward shapes.
     */
    recipeShapeTally: (blueprint?: unknown) => RecipeShapeTally
    /**
     * The interaction mode the canvas is in: NONE, EDIT, PAINT, PAN, COPY,
     * DELETE, SELECT or MOVE. See tests/editor-mode-input.spec.ts.
     */
    editorMode: () => string
    /**
     * The entity numbers in the persistent selection. The selection is not a
     * mode - `editorMode` reads NONE once an Alt-drag is released - so this is
     * the only way to see what it holds. See tests/persistent-selection.spec.ts.
     */
    selectedEntityNumbers: () => number[]
    /**
     * Whether the entity's selection box is tinted as blocked, which a move-drag
     * does while the group would not fit where it is. See
     * tests/persistent-selection.spec.ts.
     */
    selectionHighlightBlocked: (entityNumber: number) => boolean
    /**
     * How far the entity's sprites are drawn from its model position, in
     * pixels - non-zero only during a move-drag. A leak here is an entity
     * drawn where it is not. See tests/persistent-selection.spec.ts.
     */
    entityDragOffset: (entityNumber: number) => { x: number; y: number } | undefined
    /**
     * `History.revision` - moves on every outermost commit. A group move must be
     * one undo step, and the entities end up in the same place whether it took
     * one transaction or two; only this can tell. See
     * tests/persistent-selection.spec.ts.
     */
    historyRevision: () => number
    /**
     * Whether the entity-info overlay is showing - the AltLeft toggle, which
     * has to defer to Alt's key-up so a tap still shows it while an Alt-drag
     * selection sweep does not. See tests/persistent-selection.spec.ts.
     */
    infoOverlayVisible: () => boolean
    /**
     * The entity numbers of the undergrounds alt mode marks as having no
     * partner, ascending; empty while alt mode is off. See
     * tests/unpaired-underground-markers.spec.ts.
     */
    markedUnpairedUndergrounds: () => number[]
    /**
     * How many underground lines are drawn, for the hovered entity or a paste
     * preview. See tests/paste-underground-line.spec.ts.
     */
    undergroundLineCount: () => number
    /**
     * Where the entity sits in client coordinates - the space a synthetic
     * pointer move takes - or undefined if the loaded blueprint has no such
     * entity. Hovering one is the only way into EDIT.
     */
    entityScreenPosition: (entityNumber: number) => { x: number; y: number } | undefined
    /**
     * Where the entity sits in the model, in tiles. Loading re-centres a
     * blueprint, so this is not the coordinate it was encoded with - a spec
     * computing positions relative to a loaded entity has to ask.
     */
    entityPosition: (entityNumber: number) => { x: number; y: number } | undefined
    /** The hovered entity's number, or undefined in any mode but EDIT. */
    hoveredEntityNumber: () => number | undefined
    /**
     * Whether the blueprint is drawn where the viewport says it is. False only
     * between a viewport change and the next frame - see
     * tests/viewport-transform-freshness.spec.ts.
     */
    viewportRenderedInSync: () => boolean
    /**
     * The viewport's continuous scale, ie. the zoom level. 32 px per tile at 1,
     * the same baseline Factorio uses - see tests/zoom-ladder.spec.ts.
     */
    viewportScale: () => number
    /** Whether the paint container is drawn; undefined when there is none. */
    paintContainerVisible: () => boolean | undefined
    /**
     * Where the paint container sits in tiles and which way it faces, or
     * undefined when there is none. The only way to see rail signal snapping -
     * which position and direction it settled on is otherwise invisible until
     * the entity is placed. See tests/rail-signal-snapping.spec.ts.
     */
    paintContainerState: () => { x: number; y: number; direction: number | undefined } | undefined
    /**
     * Action name -> key combo, for the actions not on their default combo.
     * Empty when every action is default. See tests/keybinds.spec.ts.
     */
    keyCombos: () => Record<string, string>
    /** How many wires the loaded blueprint would serialize. */
    wireCount: () => number
    /**
     * What a wire attaches to on this entity: the reach `getMaxWireDistance`
     * answers, and whether `getWireConnectionPoint` has a red and a green
     * position for the facing the entity is on.
     *
     * Both come from per-type switches in `factorioData.ts` that a new entity
     * type has to be added to by hand, and neither is otherwise readable. The
     * connector is at least fatal when it is missing - nothing catches around
     * `WiresContainer.add` - but the distance is silent: it defaults to 0, which
     * only draws the wire at alpha 0.3 as though it never reached, and no spec
     * reads a sprite alpha. See tests/splitter-wires.spec.ts.
     */
    entityWireAttachment: (entityNumber: number) => {
        maxWireDistance: number
        red: boolean
        green: boolean
    }
    /** How many tile sprites the canvas is drawing. See tests/tiles.spec.ts. */
    tileSpriteCount: () => number
    /**
     * The blueprint string a copy would produce - `Book.serialize()` when a book
     * is loaded, which nothing else reaches. See tests/book-serialize.spec.ts.
     */
    encodeLoaded: () => Promise<string>
    /** Make the book's blueprint at this flattened index the active one. */
    selectBookIndex: (index: number) => Promise<void>
    /**
     * What `Entity.filters` answers, or undefined for an entity type that has
     * none. See tests/chest-filters.spec.ts.
     */
    entityFilters: (entityNumber: number) => TestFilter[] | undefined
    setEntityQuality: (entityNumber: number, quality: string | undefined) => void
    /**
     * A write through `Entity.set filters`, saying the value directly where the
     * UI can only say it through a dialog layout. Paste-settings always sends a
     * full list taken from another entity, so it can express neither clearing a
     * chest nor a partial slot list; the chest editor can do both since #87, and
     * tests/chest-editor.spec.ts drives it that way.
     */
    /**
     * Whether the copy cursor box is drawn on a settings-copy source. The only
     * visible effect of `Entity.canPasteSettings`, which is otherwise
     * unobservable for a pair that is accepted but writes nothing. See
     * tests/paste-cross-type-settings.spec.ts.
     */
    copyCursorBoxVisible: () => boolean
    /** The display panel hover tooltip's text, or undefined while none is drawn. */
    entityTooltipText: () => string | undefined
    setEntityFilters: (entityNumber: number, list: TestFilterSlot[] | undefined) => void
    /**
     * Writes a cargo wagon's nested inventory - bar and slot filters together.
     * A write rather than a read because it exists to show the target holds its
     * own copy of a pasted settings object and not a reference to the source's;
     * one paste cannot tell those apart. See tests/paste-entity-settings.spec.ts.
     */
    setWagonInventory: (
        entityNumber: number,
        inventory: { bar?: number; filters?: { index: number; name: string }[] } | undefined
    ) => void
    /**
     * The signal names a constant combinator holds, flattened across all its
     * sections. The only reader of `control_behavior.sections`, and so the only
     * way to see whether the pre-2.0 migration that builds it produced
     * something the model can use. See tests/pre-2-0-shape-migrations.spec.ts.
     */
    constantCombinatorFilters: (entityNumber: number) => string[]
    /**
     * An entity's modules, one entry per slot with undefined for an empty one -
     * so the positions matter, not just the set. See tests/paste-modules.spec.ts.
     */
    entityModules: (entityNumber: number) => (string | undefined)[]
    /** An entity's recipe, or undefined. See tests/machine-editors.spec.ts. */
    entityRecipe: (entityNumber: number) => string | undefined
    /**
     * A write through `Entity.set modules`, names only, as the module dialog
     * sends it. See tests/quality-edits.spec.ts.
     */
    setEntityModules: (entityNumber: number, modules: (string | undefined)[]) => void
    /**
     * The detail line EntityInfoPanel shows for this entity - the inserter or
     * belt speed line, the crafting block for a machine. Given several, one
     * panel shows each in turn and this is what the last left. See
     * tests/inserter-throughput.spec.ts and tests/train-schedule-panel.spec.ts.
     */
    entityInfoText: (...entityNumbers: number[]) => string
    /**
     * The live info panel's text, or undefined while it is hidden. See
     * tests/inserter-stack-size.spec.ts and tests/train-schedule-panel.spec.ts.
     */
    entityInfoPanelText: () => string | undefined
    /**
     * Constructs a dialog whose constructor throws after `super()`, without
     * adding it to the display tree, and answers whether it threw.
     *
     * The only way left to make a dialog constructor throw. It exists because
     * `openDialogCount` counts pixi children and so cannot see a phantom entry
     * in `Dialog.s_openDialogs` at all - only the `E` keybind, which branches on
     * `Dialog.anyOpen()`, can. See tests/dialog-registry-leak.spec.ts.
     */
    /**
     * Adds a copper wire between the first two entities of the next blueprint
     * loaded, which initBP cannot draw. See tests/load-rollback.spec.ts.
     */
    armUndrawableWire: () => void
    throwingDialogAttempt: () => boolean
    /** How many dialogs are open. See tests/chest-editor.spec.ts. */
    openDialogCount: () => number
    /**
     * Where the topmost open dialog sits, in the client coordinates a synthetic
     * pointer event takes. Dialogs are drawn with pixi, so this plus the
     * dialog's own layout constants is the only way for a spec to click a
     * control inside one. Throws when nothing is open.
     */
    topDialogBounds: () => { x: number; y: number; width: number; height: number }
    /**
     * The topmost dialog's scroll area: `scroll` and `maxScroll` in px, and its
     * viewport, track and thumb (undefined when nothing scrolls) in the client
     * coordinates a synthetic pointer event takes. Undefined when the dialog has
     * no scroll area. See tests/book-dialog.spec.ts.
     */
    topDialogScroll: () => ScrollState | undefined
    /**
     * The centre of each group tab of the topmost dialog, left to right, in
     * client coordinates - or undefined when that dialog is not an inventory.
     * See tests/dialog-scrolling.spec.ts.
     */
    topDialogInventoryTabs: () => { x: number; y: number }[] | undefined
    /**
     * The item window's quality buttons: `any`, `comparator` or the quality's
     * name, the button's centre, and whether it is the selected one. Undefined
     * when that window has none. See tests/quality-picker.spec.ts.
     */
    topDialogQualityButtons: () =>
        | { label: string; x: number; y: number; active: boolean }[]
        | undefined
    /**
     * The string of every `Text` in the topmost open dialog, in display-tree
     * order and hidden ones included - pixi text, so a spec has no other way
     * to read it. Throws when nothing is open.
     * See tests/display-panel-editor.spec.ts.
     */
    topDialogTexts: () => string[]
    /**
     * Where ShortcutBar sits, in the same client coordinates `topDialogBounds`
     * answers in. See tests/shortcut-bar.spec.ts.
     */
    shortcutBarBounds: () => { x: number; y: number; width: number; height: number }
    /** The shortcut bar's hover text on show, or undefined. See tests/shortcut-bar.spec.ts. */
    shortcutBarHoverText: () => string | undefined
    /** Where the inventory bar (QuickbarPanel) sits, in the same coordinates as `shortcutBarBounds`. */
    quickbarBounds: () => { x: number; y: number; width: number; height: number }
    /** The inventory bar's hover text on show, or undefined. See tests/shortcut-bar.spec.ts. */
    quickbarHoverText: () => string | undefined
    /** The page each inventory bar row shows, top row first, as its page button reads. */
    quickbarPages: () => number[]
    /** The inventory bar's items in page order, as they are saved. */
    quickbarItems: () => (string | undefined)[]
    /** Assigns one action's key combo, as the settings pane does. */
    rebindAction: (name: string, keyCombo: string) => void
    /**
     * The entity count drawn beside a copy, delete or select marquee, or
     * undefined when none is sweeping. See tests/bill-of-materials.spec.ts.
     */
    marqueeCountText: () => string | undefined
    /**
     * What the open bill of materials was drawn from - item name, quality
     * when not normal, and count, most first, tiles apart - or undefined when
     * it is not open. See tests/bill-of-materials.spec.ts.
     */
    billOfMaterialsTally: () =>
        | {
              entities: { name: string; quality?: string; count: number }[]
              tiles: { name: string; quality?: string; count: number }[]
          }
        | undefined
    /**
     * What each slot of the open bill of materials drew, entities then tiles:
     * the amount label's text and whether a quality badge is there. Undefined
     * when it is not open. See tests/bill-of-materials.spec.ts.
     */
    billOfMaterialsDrawn: () =>
        | { name: string; quality?: string; amount: string; badge: boolean }[]
        | undefined
    /**
     * Whether `EntityContainer.entityInfo` is currently visible for this
     * entity - the persistent always-show label and the hover tooltip toggle
     * it opposite each other so the two never stack. See
     * tests/display-panel-editor.spec.ts.
     */
    entityInfoVisible: (entityNumber: number) => boolean
}

/**
 * What getBlueprintOrBookFromSource hands back, as much of it as the specs need.
 * A book answers selectBlueprint; a bare blueprint does not.
 */
export interface BlueprintOrBook {
    selectBlueprint: (index: number) => unknown
    lastBookIndex?: number
}

declare global {
    interface Window {
        __fbe_test: FbeTestApi
        /** Arms `armUndrawableWire` for a `?source=` load, set before the page runs. */
        __fbe_arm_undrawable_wire?: boolean
    }
}

type Page = import('@playwright/test').Page
type Request = import('@playwright/test').Request
type Response = import('@playwright/test').Response

/**
 * Load the editor and wait for the test hooks to be attached. If they never come,
 * the error lists the requests that were still open or had failed, because the
 * wait itself cannot say what it was waiting for (#514). With nothing on that
 * list, the target most likely has no hook to attach - a production bundle rather
 * than the `npm run localpreview` dev server (see the file header and #321).
 */
export async function waitForEditor(page: Page, path = '/', timeout = 60_000): Promise<void> {
    const start = Date.now()
    const open = new Set<Request>()
    const problems: string[] = []
    const describe = (request: Request) => `${request.method()} ${request.url().slice(0, 200)}`

    const onRequest = (request: Request) => void open.add(request)
    const onFinished = (request: Request) => void open.delete(request)
    const onFailed = (request: Request) => {
        open.delete(request)
        problems.push(`${describe(request)} failed: ${request.failure()?.errorText}`)
    }
    const onResponse = (response: Response) => {
        if (response.status() >= 400) {
            problems.push(`${describe(response.request())} answered ${response.status()}`)
        }
    }
    const onPageError = (error: Error) => void problems.push(`page error: ${error.message}`)

    page.on('request', onRequest)
    page.on('requestfinished', onFinished)
    page.on('requestfailed', onFailed)
    page.on('response', onResponse)
    page.on('pageerror', onPageError)
    try {
        await page.goto(path, { timeout })
        const outcome = await page.waitForFunction(
            () => {
                if (window.__fbe_test !== undefined) return 'ready'
                // Startup failed for good, so the hook is never coming.
                return document.querySelector('#loadingScreen.error') ? 'failed' : false
            },
            undefined,
            { timeout: Math.max(1, timeout - (Date.now() - start)) }
        )
        if ((await outcome.jsonValue()) === 'failed') {
            throw new Error('the editor reported that it could not start')
        }
    } catch (error) {
        const seconds = Math.round((Date.now() - start) / 1000)
        const details = [
            ...[...open].map(request => `${describe(request)} still open after ${seconds}s`),
            ...problems,
        ]
        throw new Error(
            `The editor did not start: ${error instanceof Error ? error.message : String(error)}\n` +
                (details.length > 0
                    ? details.map(line => `  - ${line}`).join('\n')
                    : '  No request was open or had failed. Is this the dev server (npm run localpreview)?'),
            { cause: error }
        )
    } finally {
        page.off('request', onRequest)
        page.off('requestfinished', onFinished)
        page.off('requestfailed', onFailed)
        page.off('response', onResponse)
        page.off('pageerror', onPageError)
    }
}

/** Load a blueprint string into the running editor. */
export async function loadBlueprint(page: Page, source: string): Promise<void> {
    await page.evaluate(async (src: string) => {
        const t = window.__fbe_test
        const bp = await t.getBlueprintOrBookFromSource(src)
        await t.loadBp(bp)
    }, source)
}
