import './index.css'

import { Container, Text, isMobile } from 'pixi.js'
import EDITOR, {
    Editor,
    Blueprint,
    Book,
    CorruptedBlueprintStringError,
    GitHubRateLimitError,
    BookWithNoBlueprintsError,
    EmptyBlueprintStringError,
    encode,
    getBlueprintOrBookFromSource,
    getAndClearLoadWarnings,
    OverlayContainer,
    EntityContainer,
    Entity,
    FD,
    EntitySprite,
    EntityInfoPanel,
    getSpriteData,
    SPRITE_GENERATION_FAILED,
    type QuickActions,
    Dialog,
} from '@fbe/editor'
import { initToasts } from './toasts'
import { initSettingsPane } from './settingsPane'
import {
    buildShareLink,
    readPageSourceParams,
    readSourceParams,
    shareLinkCopiedText,
} from './sourceParams'
import { storedJson } from './storage'

document.addEventListener('contextmenu', e => e.preventDefault())

/**
 * An element this page's own index.html declares, by id.
 *
 * `getElementById` answers `HTMLElement | null` because in general an id may
 * not be there. Every id read here is written statically in index.html and
 * shipped with it, so absence means the markup and this file have drifted -
 * which is worth a sentence naming the id rather than a null that reaches
 * `.classList` a line later. Same shape as the editor's `PositionGrid.entityAt`
 * and `EntityContainer.containerOf`.
 */
function element<T extends HTMLElement = HTMLElement>(id: string): T {
    const el = document.getElementById(id)
    if (el === null) throw new Error(`index.html has no element with id "${id}"`)
    return el as T
}

const editor = new Editor()

/**
 * The loaded blueprint's entity by number, for the test hooks below. A miss
 * means the spec named an entity its blueprint does not have, which is worth
 * saying rather than an undefined that reaches `.filters` a line later.
 */
function entityOf(entityNumber: number): Entity {
    const entity = bp.entities.get(entityNumber)
    if (entity === undefined) {
        throw new Error(`no entity ${entityNumber} in the loaded blueprint`)
    }
    return entity
}

/**
 * The runs of the first train stop name label found under `root`, for the
 * station name test hooks: each text run's text, and each icon as
 * `icon:<name>`. Undefined when there is no label.
 */
function stationNameRunsIn(root: Container | undefined): string[] | undefined {
    if (root === undefined) return undefined
    for (const child of root.children) {
        if (child.label === 'station-name') {
            const row = child.children[1]
            return row?.children.map(c => (c instanceof Text ? c.text : c.label))
        }
        const found = stationNameRunsIn(child)
        if (found !== undefined) return found
    }
    return undefined
}

/**
 * The file each icon in the first train stop name label under `root` was drawn
 * from, in order - the label on the drawn icon inside each `icon:<name>` run
 * (see UI/controls/richTextLine's createIconTagIcon). Undefined when there is no label.
 */
function stationNameIconFilesIn(root: Container | undefined): string[] | undefined {
    if (root === undefined) return undefined
    for (const child of root.children) {
        if (child.label === 'station-name') {
            const row = child.children[1]
            return (row?.children ?? [])
                .filter(c => !(c instanceof Text))
                .map(c => {
                    // Typed string, but null at runtime on a node nobody labelled.
                    const file: string | null = c.children[0]?.label ?? null
                    return file ?? ''
                })
        }
        const found = stationNameIconFilesIn(child)
        if (found !== undefined) return found
    }
    return undefined
}

/**
 * The runs of every row label in the book dialog under `root`, one list per
 * row, in the order stationNameRunsIn reports them: each text run's text, and
 * each icon as `icon:<name>`.
 */
function bookRowRunsIn(root: Container | undefined): string[][] {
    const out: string[][] = []
    const walk = (node: Container): void => {
        if (node.label === 'book-row-label') {
            out.push(node.children.map(c => (c instanceof Text ? c.text : c.label)))
            return
        }
        for (const child of node.children) walk(child)
    }
    if (root !== undefined) walk(root)
    return out
}

/**
 * Where each row label in the book dialog under `root` sits vertically, in its
 * own row's coordinates (the row's top is 0): the top and bottom of everything
 * the label draws, text and icons both. A label that stays in its row has both
 * inside the row's height.
 */
function bookRowBandsIn(root: Container | undefined): { top: number; bottom: number }[] {
    const out: { top: number; bottom: number }[] = []
    const walk = (node: Container): void => {
        if (node.label === 'book-row-label') {
            const bounds = node.getLocalBounds()
            out.push({ top: node.y + bounds.minY, bottom: node.y + bounds.maxY })
            return
        }
        for (const child of node.children) walk(child)
    }
    if (root !== undefined) walk(root)
    return out
}

let t0 = performance.now()

const CANVAS = element<HTMLCanvasElement>('editor')

let bp: Blueprint
// undefined whenever a bare blueprint is loaded rather than a book, which is
// what loadBp's else branch assigns and what getBook/encodeLoaded read.
let book: Book | undefined

/*
    Whether startup has run to the point where `bp` and the editor's `G.UI`
    both exist - set in the same `.then` that would put `__fbe_test` on
    `window`, and for the same reason its own comment gives. Read by the
    clipboard listeners below; see clipboardShortcutsBelongToCanvas for why
    they need it.

    The two used to be one statement. Since #292 the hook is behind
    `import.meta.env.DEV` and this flag is not, so in a production build this
    is set and `__fbe_test` is absent. **Do not collapse them back.** Reading
    `window.__fbe_test !== undefined` instead of this flag would leave the
    clipboard listeners permanently disabled in production and nowhere else,
    which is the #109 Ctrl+C crash again in the one environment no spec
    covers - the whole suite runs against `vp dev`, where the hook is there.

    Measured before it existed: with the canvas focused during a cold data.json
    load, Ctrl+C threw an uncaught "Cannot read properties of undefined
    (reading 'isEmpty')" and Ctrl+V raised a "Blueprint string could not be
    loaded" toast naming nothing about the real problem. Neither is what a
    keypress before the editor is up should do.
*/
let startupFinished = false

const loadingScreen = {
    el: element('loadingScreen'),
    show() {
        this.el.classList.add('active')
        t0 = performance.now()
    },
    hide() {
        this.el.classList.remove('active')
        const t1 = performance.now()
        if (editor.debug) {
            console.log('Load time:', t1 - t0)
        }
    },
}

console.log(
    '\n%cLooking for the source?\nhttps://github.com/FactoryGameFan/factorio-blueprint-editor\n',
    'color: #1f79aa; font-weight: bold'
)

const createToast = initToasts()

function saveBlob(blob: Blob, filename: string): void {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = filename
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href))
}

if (isMobile.any) {
    createToast({
        text: 'Viewing in read-only mode. Editing features are not available on mobile devices.',
        type: 'warning',
        timeout: 10000,
    })
}

if (typeof WebAssembly !== 'object' && typeof WebAssembly.instantiate !== 'function') {
    createToast({
        text:
            "Current browser doesn't support WebAssembly.\n" +
            'If you think this is a mistake, feel free to report this bug on github.',
        type: 'error',
        timeout: Infinity,
    })
    loadingScreen.el.classList.add('error')
    throw new Error('WEB_ASSEMBLY_NOT_SUPPORTED')
}

const startupParams = readPageSourceParams(window.location.search, window.location.hash)
const bpSource = startupParams.source
/** The book page `loadBp` opens on. A fragment link opened later in the same
 * tab replaces it with its own, as a fresh load of that link would. */
let bpIndex = startupParams.index

let changeBookForIndexSelector: (bpOrBook: Book | Blueprint) => void

/**
 * The four actions ShortcutBar's quick-action buttons trigger through
 * `G.quickActions` (see `QuickActions` in `packages/editor/src/common/globals.ts`) -
 * the same logic the `copy`/`paste` document listeners and the
 * `appendBlueprint`/`takePicture` keybinds below call, extracted so both the
 * keyboard and the button reach one implementation instead of two.
 *
 * `importReplace`/`importAppend` read the OS clipboard when called with no
 * argument - a key press or a ShortcutBar button - or use `source` directly
 * when ImportDialog's textarea calls them, which never touches the
 * clipboard at all.
 */
/**
 * Resolves `true` once the loaded blueprint has actually changed, `false`
 * after a failure this already reported through `createBPImportError` - see
 * `QuickActions.importReplace`'s own doc comment for who reads that and why.
 */
/*
    Bumped by every `importReplace`. A URL source is a fetch, so two in quick
    succession - Back and Forward through share links, or a paste during a
    slow one - can finish out of order. Only the newest may load, hide the
    loading screen or report an error; an older one resolves `false` and
    leaves everything to it.
*/
let importGeneration = 0

function importReplace(source?: string): Promise<boolean> {
    const generation = ++importGeneration
    loadingScreen.show()

    return (source !== undefined ? Promise.resolve(source) : navigator.clipboard.readText())
        .then(getBlueprintOrBookFromSource)
        .then(bpOrBook => {
            if (generation !== importGeneration) return false
            return loadBp(bpOrBook).then(() => true)
        })
        .catch(error => {
            if (generation !== importGeneration) return false
            loadingScreen.hide()
            createBPImportError(error)
            return false
        })
}

/** Same as `importReplace` re: the resolved value. */
function importAppend(source?: string): Promise<boolean> {
    return (source !== undefined ? Promise.resolve(source) : navigator.clipboard.readText())
        .then(getBlueprintOrBookFromSource)
        .then(bp => editor.appendBlueprint(bp instanceof Book ? bp.selectBlueprint(0) : bp))
        .then(() => true)
        .catch(error => {
            createBPImportError(error)
            return false
        })
}

/*
    G used to run an oil outpost generator of FBE's own. It now hands the
    blueprint to the oil field planner (FactorioTools), which plans better
    layouts, runs in a background worker so the tab never freezes, and links
    back here with "View in FBE". FBE's generator ran on the main thread with
    no limit on how far apart the pumpjacks were (GHSA-9w8p-4q25-qv54).

    The blueprint goes in the URL fragment, `#source=`, which a browser never
    sends to a server: it travels from this tab to the planner's tab and nowhere
    else, and no server-side URL length limit applies. A `?source=` query would
    send it to Cloudflare with the page request. The planner reads the fragment
    since FactorioTools#226.

    The tab is opened during the key press and pointed at the planner once the
    string is encoded, because encoding is async and a browser blocks a tab
    opened after an await. Its `opener` is cut first, so the planner page gets
    no handle on this one.
*/
const OIL_FIELD_PLANNER = 'https://oilfieldplanner.factorygamefan.com/oil-field'

function openOilFieldPlanner(): void {
    if (bp.entities.find(e => e.name === 'pumpjack') === undefined) {
        createToast({
            text: 'Place pumpjacks first: G opens them in the oil field planner.',
            type: 'warning',
        })
        return
    }
    const tab = window.open('', '_blank')
    if (tab === null) {
        createToast({ text: 'The browser blocked the oil field planner tab.', type: 'warning' })
        return
    }
    tab.opener = null
    encode(bp)
        .then(source =>
            tab.location.replace(`${OIL_FIELD_PLANNER}#source=${encodeURIComponent(source)}`)
        )
        .catch((error: unknown) => {
            tab.close()
            createErrorMessage('Could not open the oil field planner.', error)
        })
}

function exportString(): boolean {
    if (bp.isEmpty()) return false

    encode(book || bp)
        .then(s => navigator.clipboard.writeText(s))
        .then(() => createToast({ text: 'Blueprint string copied to clipboard', type: 'success' }))
        .catch(error => createErrorMessage('Blueprint string could not be generated.', error))
    return true
}

function exportImage(): boolean {
    if (bp.isEmpty()) return false

    editor
        .getPicture()
        .then(blob => {
            saveBlob(blob, `${bp.name}.png`)
            createToast({ text: 'Blueprint image successfully generated', type: 'success' })
        })
        .catch(error => createErrorMessage('Failed to generate the image.', error))
    return true
}

/** For ExportDialog's textarea - the same guard `exportString`/`exportImage`
 * use, but handing back the string instead of writing it to the clipboard. */
function encodeCurrent(): Promise<string | undefined> {
    if (bp.isEmpty()) return Promise.resolve(undefined)
    return encode(book || bp)
}

/** For ExportDialog's Copy link button. A refused clipboard still hands the
 * link back, so the dialog can show it where it can be copied by hand. */
function copyShareLink(): Promise<{ link: string; copied: boolean } | undefined> {
    return encodeCurrent()
        .then(s => {
            if (s === undefined) return undefined
            const link = buildShareLink(window.location.origin, s)
            // Inside a `then` so a missing Clipboard API (an http page that
            // is not localhost has none) rejects into the refused branch
            // instead of throwing past it.
            return Promise.resolve()
                .then(() => navigator.clipboard.writeText(link))
                .then(
                    () => {
                        createToast({ text: shareLinkCopiedText(link), type: 'success' })
                        return { link, copied: true }
                    },
                    () => {
                        createToast({
                            text: 'The clipboard is blocked. The link is in the field instead.',
                            type: 'warning',
                        })
                        return { link, copied: false }
                    }
                )
        })
        .catch(error => {
            createErrorMessage('The link could not be generated.', error)
            return undefined
        })
}

/** For ImportDialog's Paste button - fills the textarea from the OS
 * clipboard without parsing or loading it, unlike `importReplace`/
 * `importAppend`'s own clipboard reads. */
function readClipboardText(): Promise<string> {
    return navigator.clipboard.readText()
}

/*
    exportString stays a local function - it's what the `copy` listener below
    calls directly - but is deliberately not part of `quickActions`: nothing
    in the editor package has a one-click "copy the string" action to trigger
    it from (see QuickActions' own doc comment in common/globals.ts).
*/
async function selectBookIndex(index: number): Promise<void> {
    if (!book) throw new Error('No book loaded')
    const current = book
    const previous = { bp, selection: current.selection }
    // A page whose own data is bad throws here, before anything has moved.
    bp = current.selectBlueprint(index)
    if (import.meta.env.DEV) addArmedUndrawableWire(bp)
    /*
        One that fails to draw throws in loadBlueprint instead, by which time
        the book has moved to it. Both go back, as loadBp's do: the editor puts
        its own globals back, and a book left on the failed page would export
        that page, not the one on screen, and take none of its later edits.
    */
    try {
        await editor.loadBlueprint(bp)
    } catch (error) {
        bp = previous.bp
        current.restoreSelection(previous.selection)
        throw error
    }
    changeBookForIndexSelector(current)
}

const quickActions: QuickActions = {
    getCurrentBook: () => book,
    selectBookEntry: selectBookIndex,
    importReplace,
    importAppend,
    exportImage,
    encodeCurrent,
    copyShareLink,
    readClipboardText,
}

editor
    .init(CANVAS, { quickActions, logger: createToast })
    .then(() => {
        const quickbarItems = storedJson<string[]>('quickbarItemNames')
        if (quickbarItems) {
            editor.quickbarItems = quickbarItems
        }

        registerActions()

        changeBookForIndexSelector = initSettingsPane(editor, selectBookIndex).changeBook

        getBlueprintOrBookFromSource(bpSource)
            .catch(error => createBPImportError(error))

            .then(bpOrBook =>
                loadBp(bpOrBook || new Blueprint()).catch(error => {
                    /*
                        It decoded but did not load: initBP threw, and the editor
                        rolled back to the empty blueprint it started with. Say
                        so the way a failed fetch is said above, then load an
                        empty Blueprint through loadBp, so the loading screen
                        comes down and `bp` is set. Before, the overlay stayed up
                        over an editor nobody could reach.
                    */
                    createBPImportError(error)
                    return loadBp(new Blueprint())
                })
            )

            .then(() => createWelcomeMessage())
            .catch(error => {
                loadingScreen.hide()
                createBPImportError(error)
            })

            /*
                Only now does the test hook go on `window`. It is the signal every
                spec waits for, so it has to mean the data is loaded and the
                initial blueprint is on screen, not merely that this module has
                run (issue #109). It comes after the catch on purpose: a source
                that fails to import is a state specs still need to drive.

                `import.meta.env.DEV` keeps the test API out of the executable
                production JavaScript (issue #292). Public source maps retain
                the original source for debugging, including this API (#328).
                Vite replaces the guard with `false` in a `vp build`, which drops
                this branch and lets Rolldown tree-shake `testApi` and everything
                only it references. The e2e job serves the app with `vp dev`
                (via `npm run localpreview`), where it is `true`, so every spec
                still gets its hook. `startupFinished` stays outside the guard -
                the clipboard listeners below read it in production too.
            */
            .then(() => {
                startupFinished = true
                setTimeout(createStarMessage, 60000)
                if (import.meta.env.DEV) {
                    ;(window as any).__fbe_test = testApi
                }
            })
            .catch(error => createErrorMessage('Could not finish starting up.', error))
    })
    .catch(error => {
        createErrorMessage('Something went wrong.', error, Infinity)
        loadingScreen.el.classList.add('error')
        throw new Error('UNRECOVERABLE_ERROR')
    })

/*
    A share link opened in a tab already showing the editor changes only the
    fragment, and that does not reload the page - so the address bar would
    change and the blueprint would not. This loads it the way Ctrl+V does, and
    replaces the blueprint the same way. Before startup finishes, the startup
    load is still reading the fragment itself; and a fragment with no `source`
    is not a share link.
*/
window.addEventListener('hashchange', () => {
    if (!startupFinished) return
    const { source, index } = readSourceParams(window.location.hash.replace(/^#/, ''))
    if (!source) return
    bpIndex = index
    void importReplace(source)
})

window.addEventListener('visibilitychange', () => {
    localStorage.setItem('quickbarItemNames', JSON.stringify(editor.quickbarItems))
})

async function loadBp(bpOrBook: Blueprint | Book): Promise<void> {
    const previous = { bp, book }
    if (bpOrBook instanceof Book) {
        book = bpOrBook
        bp = book.selectBlueprint(bpIndex ? bpIndex : undefined)
    } else {
        book = undefined
        bp = bpOrBook
    }
    if (import.meta.env.DEV) addArmedUndrawableWire(bp)

    /*
        Assigned before the load, not after, because loadBlueprint reads them:
        its G.UI.updateBookButton() asks quickActions.getCurrentBook(), which is
        `book`. So on a throw they go back, the same way loadBlueprint puts its
        own globals back. Otherwise the screen shows the old blueprint while
        Ctrl+C exports the one that failed to load.
    */
    try {
        await editor.loadBlueprint(bp)
    } catch (error) {
        ;({ bp, book } = previous)
        throw error
    }
    changeBookForIndexSelector(bpOrBook)

    loadingScreen.hide()

    const bpIsEmpty = bpOrBook instanceof Blueprint && bpOrBook.isEmpty()
    if (!bpIsEmpty) {
        createToast({ text: 'Blueprint string loaded successfully', type: 'success' })
    }

    const warnings = getAndClearLoadWarnings()
    for (const warning of warnings) {
        console.warn(warning)
        createToast({ text: warning, type: 'warning', timeout: 10000 })
    }
}

/**
 * Whether Ctrl+C and Ctrl+V belong to the canvas right now (issue #279).
 *
 * The focus half alone is not enough, and the reason is that the ordinary
 * route to ImportDialog leaves the canvas focused: clicking ShortcutBar's
 * Import slot *is* a click on the canvas, and ImportDialog never focuses its
 * own field (only ExportDialog does). So Ctrl+V with that dialog open ran
 * `importReplace()` -> `loadBp` -> `Editor.loadBlueprint`, which assigns a
 * fresh `G.bp` and calls `Dialog.closeAll()`. The whole blueprint was replaced
 * from the OS clipboard, the dialog went with it along with anything typed
 * into its field, and the new blueprint's empty `History` meant neither Ctrl+Z
 * nor the ShortcutBar Undo slot brought the old one back. The dialog on screen
 * offers Paste, Replace and Append as three separate choices, and the shortcut
 * silently picked Replace.
 *
 * **Both listeners take this, not only `paste`.** Copy is the milder twin
 * rather than a different case. With ImportDialog open, the only Ctrl+C that
 * reaches here is one pressed while the user is looking at a field they were
 * about to paste a blueprint string into - clicking into that field would make
 * it the `activeElement` and stop the listener anyway - and what it does is
 * overwrite that string on the OS clipboard with the loaded blueprint's own.
 * Losing the string you were about to import is smaller than losing the
 * blueprint you had, but it is the same mistake, silent in the same way, and
 * gating one and not the other is not explainable from the outside: nothing on
 * screen tells a user that the two halves of the clipboard follow different
 * rules while a dialog is up.
 *
 * ExportDialog is unaffected either way - it focuses its own textarea on open,
 * so it already fails the focus half.
 *
 * The order is load-bearing. `Editor.openDialogCount` reads `G.UI`, which
 * `Editor.init` assigns only after awaiting data.json, and these listeners are
 * registered while that await is still in flight. The canvas is reachable in
 * that window - it carries `tabindex="1"` and one Tab press focuses it through
 * the loading screen (measured) - so `startupFinished` has to be read before
 * `openDialogCount`, or a keypress during a cold load throws a TypeError
 * naming `G.UI` instead of doing nothing.
 */
function clipboardShortcutsBelongToCanvas(): boolean {
    return startupFinished && document.activeElement === CANVAS && editor.openDialogCount === 0
}

document.addEventListener('copy', (e: ClipboardEvent) => {
    if (!clipboardShortcutsBelongToCanvas()) return
    e.preventDefault()
    exportString()
})

document.addEventListener('paste', (e: ClipboardEvent) => {
    if (!clipboardShortcutsBelongToCanvas()) return
    e.preventDefault()
    // Fire-and-forget, same as before importReplace reported success/failure
    // to its callers - this one has nothing to do with the resolved value,
    // unlike ImportDialog's Replace button.
    void importReplace(e.clipboardData?.getData('text/plain') || undefined)
})

/*
    The Playwright test API. Built here, but not put on `window` until startup
    has finished - see the `.then` above that assigns it, and issue #109 - and
    then only under `import.meta.env.DEV`, so a production build strips the whole
    thing (issue #292).

    Every spec waits for `window.__fbe_test` and treats its arrival as "the
    editor is ready". That was only true by luck: this used to be assigned
    synchronously while `editor.init()` - which fetches data.json and calls
    `loadData` - was still in flight, so a spec could start work against an
    empty `FD`. Measured with data.json held back 1.5s, the first call after the
    hook appeared failed with `Cannot read properties of undefined (reading
    'wooden-chest')` from `stripUnknownPrototypes`, and kept failing for the
    length of the delay. Warm, the gap is 0ms, which is why it only ever showed
    up under load or on a cold start - as two to five random specs failing per
    full run, each passing in isolation.
*/

/*
    A dialog whose constructor throws after `super()` has run, and nothing else.

    `tests/dialog-registry-leak.spec.ts` needs one to prove that `Dialog`
    registers on the pixi `added` event rather than in its constructor - a
    phantom entry in `Dialog.s_openDialogs` is invisible to `openDialogCount`,
    which counts pixi children, so the only thing that can see one is the `E`
    keybind branching on `Dialog.anyOpen()`.

    It used to reach a throwing constructor through a live bug instead, an editor
    drawing an icon the data did not have. #286 guarded every one of those, so
    that fixture is gone - and a test that needs a bug to stay unfixed is a test
    that argues against fixing it. This is the fixture written down instead.
*/
class ThrowingDialog extends Dialog {
    public constructor() {
        super(300, 200, 'never shown')
        throw new Error('deliberate: a dialog constructor that throws after super()')
    }
}

/*
    A wire initBP cannot draw, added to the next blueprint handed to
    `editor.loadBlueprint` - the fixture the rollback specs fail with.

    `tests/load-rollback.spec.ts` and `tests/book-selection-rollback.spec.ts`
    need a load that throws inside initBP, after it has built a container for
    every entity. They used to get one from a blueprint string: a copper wire
    between two chests, which have no copper connection point. #488 made the
    Blueprint constructor drop that wire, and with it the last string that
    failed there - a test that needs a bug to stay unfixed argues against fixing
    it, so this is the failure written down instead, as ThrowingDialog is.

    The wire is added after the constructor has run, so it reaches initBP and
    throws the real "Could not find the wire connection point!" from
    `WiresContainer.getWireSprite`, not a stand-in. It joins the first two
    entities, so the target needs two.

    Armed by `armUndrawableWire`, or for a `?source=` load by a
    `__fbe_arm_undrawable_wire` flag set before the page runs, since that load
    starts before any spec can reach the test API. Fires once.
*/
let undrawableWireArmed = import.meta.env.DEV && (window as any).__fbe_arm_undrawable_wire === true

function addArmedUndrawableWire(target: Blueprint): void {
    if (!undrawableWireArmed) return
    undrawableWireArmed = false
    const [a, b] = target.entities.valuesArray()
    target.wireConnections.create({
        color: 'copper',
        cps: [
            { entityNumber: a.entityNumber, entitySide: 1 },
            { entityNumber: b.entityNumber, entitySide: 1 },
        ],
    })
}

const testApi = {
    getBlueprintOrBookFromSource,
    loadBp,
    /**
     * Opens BlueprintInfoEditor, whose persistent button has no keybind of
     * its own. See tests/blueprint-grid-position.spec.ts.
     */
    openBlueprintInfoEditor: () => editor.openBlueprintInfoEditor(),
    blueprintIcons: () => [1, 2, 3, 4].map(i => bp.getIcon(i as 1 | 2 | 3 | 4)),
    createEntity: (name: string, x: number, y: number) => {
        bp.createEntity({ name, position: { x, y } })
    },
    /**
     * Opens ImportDialog, ShortcutBar's Import slot with no keybind of its own
     * to reach it by. See tests/quick-actions.spec.ts.
     */
    openImportDialog: () => editor.openImportDialog(),
    /** Opens ExportDialog. See tests/quick-actions.spec.ts. */
    openExportDialog: () => editor.openExportDialog(),
    /** `Editor.exportEncodeCount`. See tests/quick-actions.spec.ts. */
    exportEncodeCount: () => editor.exportEncodeCount,
    /** `Editor.exportReencodePending`. See tests/quick-actions.spec.ts. */
    exportReencodePending: () => editor.exportReencodePending,
    /** `Editor.flushExportReencode`. See tests/quick-actions.spec.ts. */
    flushExportReencode: () => editor.flushExportReencode(),
    /** `Editor.setExportReencodeDebounceMs`. See tests/quick-actions.spec.ts. */
    setExportReencodeDebounceMs: (ms: number) => editor.setExportReencodeDebounceMs(ms),
    /** Pending export deadline on the performance clock. */
    exportReencodeDueAt: () => editor.exportReencodeDueAt,
    /**
     * `exportString`/`exportImage`'s own guard result, without running
     * either - `!bp.isEmpty()` is the exact condition both functions open
     * with, before either touches `navigator.clipboard`/`saveBlob`. This
     * used to call `exportString()`/`exportImage()` themselves and report
     * whatever they returned, which mirrors the guard only for an *empty*
     * blueprint; for a loaded one it silently performs the real action -
     * an actual clipboard write and an actual PNG download - every time it
     * is called. The gate below removes one half of that reach: this no
     * longer sits on `window` at fbe.factorygamefan.com for any script on the
     * page to call (issue #292). It does not remove the other half. The specs
     * run against `vp dev`, where the hook is present, so a mutating predicate
     * would still do a real clipboard write and a real PNG download on every
     * call inside a Playwright run. What makes this safe is that it reads
     * state instead of changing it, not the gate. See
     * tests/quick-actions.spec.ts.
     */
    exportGuardResult: () => ({ exportString: !bp.isEmpty(), exportImage: !bp.isEmpty() }),
    /**
     * `encodeCurrent`'s own empty-blueprint guard - undefined rather than a
     * string, the same condition `exportGuardResult` pins for the other two
     * QuickActions members. See tests/quick-actions.spec.ts.
     */
    encodeCurrentResult: () => encodeCurrent(),
    /** ExportDialog's Copy link action, result and all. See tests/share-link.spec.ts. */
    copyShareLink: () => copyShareLink(),
    /**
     * `Editor.getPicture` - the PNG `exportImage` would save, without the
     * download. See tests/image-export.spec.ts.
     */
    getPicture: (resolution?: number) => editor.getPicture(resolution),
    /*
        The interaction mode the canvas is in, by name. The first thing any spec
        driving real pointer or keyboard input needs to assert on (issue #44).
    */
    editorMode: () => editor.mode,
    /*
        The persistent selection, its blocked tint, and the history revision.
        Together the only way a spec can see a selection at all: it is not a
        mode, its move-drag writes nothing until the drop, and whether that
        drop was one undo step or two leaves the entities in the same place.
    */
    selectedEntityNumbers: () => editor.selectedEntityNumbers,
    selectionHighlightBlocked: (entityNumber: number) =>
        editor.selectionHighlightBlocked(entityNumber),
    entityDragOffset: (entityNumber: number) => editor.entityDragOffset(entityNumber),
    historyRevision: () => editor.historyRevision,
    infoOverlayVisible: () => editor.infoOverlayVisible,
    markedUnpairedUndergrounds: () => editor.unpairedUndergroundMarkers,
    undergroundLineCount: () => editor.undergroundLineCount,
    /*
        Where an entity sits on screen, so a spec can put the pointer on it.
        Hovering is the only way into EDIT, and that is the entry point for
        pipette, the entity editor and settings copy/paste (issue #44).
    */
    entityScreenPosition: (entityNumber: number) => editor.entityScreenPosition(entityNumber),
    /*
        Which entity is hovered. `editorMode` says EDIT at both ends of a move
        from one entity to the next, so it cannot see a hover swap that stopped
        happening.
    */
    hoveredEntityNumber: () => editor.hoveredEntityNumber,
    /*
        Whether the paint container is drawn, undefined when there is none.
        `editorMode` says PAINT for both a shown and a hidden one, and the
        difference is the whole of issue #53.
    */
    paintContainerVisible: () => editor.paintContainerVisible,
    viewportRenderedInSync: () => editor.viewportRenderedInSync,
    viewportScale: () => editor.viewportScale,
    paintContainerState: () => editor.paintContainerState,
    entityPosition: (entityNumber: number) => editor.entityPosition(entityNumber),
    /*
        How many tile sprites are drawn. Nothing else asserts that tiles render
        at all - the round-trip spec only checksums their positions in the model.
    */
    tileSpriteCount: () => editor.tileSpriteCount,
    /*
        The keybinds that differ from their defaults, which is what
        importKeybinds was asked to apply and what exportKeybinds would persist.
        Empty means every action is on its default combo.
    */
    keyCombos: () => EDITOR.exportKeybinds(),
    /*
        The loaded blueprint's wires, in the form they would be serialized to a
        blueprint string. Reads live editor state, unlike wire-connections.spec,
        which walks a blueprint it decoded itself - pasting is the case that
        needs the difference.
    */
    wireCount: () => bp.wireConnections.serializeBpWires().length,
    /*
        Where a wire attaches to an entity and how far it may run. Both answers
        come from a per-type switch in factorioData.ts, and neither is visible
        from outside: the connection point only becomes a wire sprite's origin,
        and the distance only becomes that sprite's alpha.

        Side 1 is the circuit side for everything that is not a combinator or a
        power switch, which is what the entities asking this are.
    */
    entityWireAttachment: (entityNumber: number) => {
        const entity = entityOf(entityNumber)
        return {
            maxWireDistance: entity.maxWireDistance,
            red: entity.getWireConnectionPoint('red', 1) !== undefined,
            green: entity.getWireConnectionPoint('green', 1) !== undefined,
        }
    },
    loadingScreen,
    getBook: () => book,
    selectBookIndex,
    /*
        The blueprint string a copy would put on the clipboard, which for a loaded
        book is Book.serialize(). Nothing else reaches that method: the round-trip
        spec serializes the selected Blueprint, never the book around it, so the
        active_index Book writes - its own and each nested book's - was read by
        nothing at all.
    */
    encodeLoaded: () => encode(book || bp),
    /*
        An entity's filters, and a write through the same setter. Reading covers
        the paste-settings path a spec can drive with real input; writing covers
        what that path cannot say, since paste always sends a full list copied
        off another entity - clearing a chest, and the partial slot lists the
        chest editor sends. The chest editor drives those through real clicks in
        tests/chest-editor.spec.ts now that #87 has it back in the factory; this
        stays because it says them directly, without a dialog layout in between.
    */
    entityFilters: (entityNumber: number) => entityOf(entityNumber).filters,
    // No dialog can set a quality yet (#503).
    setEntityQuality: (entityNumber: number, quality: string | undefined) => {
        entityOf(entityNumber).quality = quality
    },
    setEntityFilters: (
        entityNumber: number,
        list: { index: number; name: string | undefined; count?: number }[] | undefined
    ) => {
        entityOf(entityNumber).filters = list
    },
    /*
        A cargo wagon's inventory limit and slot filters, which it nests in one
        field. Written here rather than read, because the thing it exists to
        check cannot be seen in a single paste: whether the target ended up with
        its own copy of the source's object or a reference to it. Change the
        target, then look at the source (tests/paste-entity-settings.spec.ts).
    */
    setWagonInventory: (
        entityNumber: number,
        inventory: { bar?: number; filters?: { index: number; name: string }[] } | undefined
    ) => {
        entityOf(entityNumber).wagonInventory = inventory
    },
    /*
        A constant combinator's signals. The only reader of
        control_behavior.sections there is, which makes it the only way to ask
        whether the pre-2.0 migration that builds that field produced something
        the model can read, rather than only something that serializes.
    */
    constantCombinatorFilters: (entityNumber: number) =>
        entityOf(entityNumber).constantCombinatorFilters,
    /*
        The dialogs are drawn with pixi, so nothing outside the canvas can find
        a control inside one to click. These two are the entity editor's
        equivalent of entityScreenPosition: a count, and where the topmost
        dialog sits in client coordinates.
    */
    /*
        Modules by slot, and what the entity would accept. `modules` is a
        positional array - undefined for an empty slot - so a spec can see a
        module that moved, which a set or a count could not (issue #100).
    */
    entityModules: (entityNumber: number) => entityOf(entityNumber).modules,
    /** The entity's recipe, for a spec that sets one through its editor (tests/machine-editors.spec.ts). */
    entityRecipe: (entityNumber: number) => entityOf(entityNumber).recipe,
    /*
        A write through `Entity.set modules`, the list of names the module
        dialog sends when one slot changes. The dialog is drawn with pixi, so
        this says the same write without clicking through it
        (tests/quality-edits.spec.ts).
    */
    setEntityModules: (entityNumber: number, modules: (string | undefined)[]) => {
        entityOf(entityNumber).modules = modules
    },
    /*
        What the info panel says about an entity. Builds a panel of its own
        rather than reading the live one, the same way recipeShapeTally does, so
        the app's panel is not left showing whatever a spec last asked about.
        Given more than one entity, it shows each in turn on that one panel and
        answers what the last left there.
    */
    entityInfoText: (...entityNumbers: number[]) => {
        const panel = new EntityInfoPanel()
        try {
            for (const n of entityNumbers) panel.updateVisualization(entityOf(n))
            return panel.infoText
        } finally {
            panel.destroy()
        }
    },
    /*
        What the app's own info panel says right now, or undefined while it is
        hidden - the live one, which entityInfoText above deliberately is not,
        for a spec checking that the panel follows an edit (#339, and
        tests/train-schedule-panel.spec.ts for a schedule change).
    */
    entityInfoPanelText: () => editor.entityInfoPanelText,
    /*
        Whether the copy cursor box is drawn - the outline shown on a settings
        copy source while hovering a valid target. The only visible consequence
        of Entity.canPasteSettings, and so the only way to tell a pair the editor
        refuses from one it accepts and then writes nothing for.
    */
    copyCursorBoxVisible: () => editor.copyCursorBoxVisible,
    /** The display panel tooltip's text while it is up. See tests/display-panel-editor.spec.ts. */
    entityTooltipText: () => editor.entityTooltipText,
    /*
        Constructs a dialog whose constructor throws, and answers whether it did.
        Never added to the display tree, so with registration on the `added`
        event it leaves nothing behind; with the pre-#280 constructor push it
        leaves a phantom that the next `E` press is swallowed by.

        The return value is the control: it says the constructor really threw,
        which a spec cannot otherwise tell from the throw being swallowed
        somewhere. See tests/dialog-registry-leak.spec.ts.
    */
    /** Arms `addArmedUndrawableWire`. See tests/load-rollback.spec.ts. */
    armUndrawableWire: () => {
        undrawableWireArmed = true
    },
    throwingDialogAttempt: () => {
        try {
            new ThrowingDialog()
            return false
        } catch {
            return true
        }
    },
    openDialogCount: () => editor.openDialogCount,
    topDialogBounds: () => editor.topDialogBounds,
    topDialogTexts: () => editor.topDialogTexts,
    topDialogScroll: () => editor.topDialogScroll,
    topDialogInventoryTabs: () => editor.topDialogInventoryTabs,
    topDialogQualityButtons: () => editor.topDialogQualityButtons,
    shortcutBarBounds: () => editor.shortcutBarBounds,
    /*
        The shortcut bar's hover text is drawn on the canvas, so a spec cannot
        read it from the page. Undefined when none is showing.
    */
    shortcutBarHoverText: () => editor.shortcutTooltip,
    quickbarBounds: () => editor.quickbarBounds,
    // The page buttons' hover text, drawn on the canvas like the shortcut bar's.
    quickbarHoverText: () => editor.quickbarTooltip,
    quickbarPages: () => editor.quickbarPages,
    quickbarItems: () => editor.quickbarItems,
    /*
        Rebinds one action the way the settings pane does, by assigning its
        keyCombo, so a spec can check that something reading the keybind
        follows the change.
    */
    rebindAction: (name: string, keyCombo: string) => EDITOR.importKeybinds({ [name]: keyCombo }),
    /*
        The count beside a sweeping marquee, the open bill of materials'
        tally, and what each of its slots drew. All are drawn on the canvas,
        so a spec cannot read them from the page (issue #342).
    */
    marqueeCountText: () => editor.selectionCountText,
    billOfMaterialsTally: () => editor.billOfMaterials,
    billOfMaterialsDrawn: () => editor.billOfMaterialsSlots,
    /*
        Whether the entity's info overlay container is currently visible - not
        what it was built with, which overlayInfoTally already covers, but
        whether EntityContainer has it switched on right now. The display panel
        editor swaps this opposite the hover tooltip so the two never draw at
        once; nothing else needed to read it before.
    */
    entityInfoVisible: (entityNumber: number) =>
        EntityContainer.containerOf(entityNumber).entityInfoVisible,
    /*
        The size of EntityContainer.mappings, the static entity-number -> container
        index. Loading a blueprint should leave it holding exactly that
        blueprint's containers; anything above is retention from a previously
        loaded one (issue #42).
    */
    entityContainerCount: () => EntityContainer.mappings.size,
    liveOverlayPosition: (entityNumber: number) =>
        EntityContainer.containerOf(entityNumber).entityInfoPosition,
    /*
        Per entity name, the number of children each entity's info overlay came
        out with, or -1 where it produced no overlay at all. Deliberately calls
        the static createEntityInfo rather than the instance method, so a throw
        propagates instead of being swallowed by the latter's try/catch.
    */
    /*
        Every quality badge an entity's info overlay draws (#348), as frames in
        tiles from the entity's centre: `x`,`y` the frame's top-left and `size`
        its side. Found by the label the badge carries, and placed by summing
        position and scale down the tree by hand rather than through pixi's
        toLocal, since the overlay built here is never on stage and its world
        transforms are never computed. Nothing in the overlay rotates, so
        position and scale are the whole transform.

        `live` reads the overlay on screen instead of building one, for a spec
        that asks whether an edit redrew it. Its frames are not from the centre.
    */
    qualityBadgeFrames: (entityNumber: number, live = false) => {
        const entity = bp.entities.get(entityNumber)
        if (entity === undefined) return undefined
        const info = live
            ? EntityContainer.containerOf(entityNumber).liveEntityInfo
            : OverlayContainer.createEntityInfo(entity, { x: 0, y: 0 })
        const out: { quality: string; x: number; y: number; size: number }[] = []
        const walk = (node: Container, ox: number, oy: number, scale: number): void => {
            for (const child of node.children) {
                const x = ox + scale * child.position.x
                const y = oy + scale * child.position.y
                const s = scale * child.scale.x
                // Typed string, but null at runtime on a node nobody labelled.
                const label: string | null = child.label
                if (label?.startsWith('quality-badge:')) {
                    out.push({
                        quality: label.slice('quality-badge:'.length),
                        x: x / 32,
                        y: y / 32,
                        size: (24 * s) / 32,
                    })
                } else {
                    walk(child, x, y, s)
                }
            }
        }
        if (info) walk(info, 0, 0, 1)
        return out
    },
    /*
        What a train stop's live name label shows, run by run: each text run's
        text, and each icon as `icon:<name>`. Reads the overlay EntityContainer
        is showing rather than building a fresh one, so a spec can tell a
        rename that redrew it from one that only changed the model. Undefined
        when there is no label.
    */
    stationNameRuns: (entityNumber: number) =>
        stationNameRunsIn(EntityContainer.containerOf(entityNumber).liveEntityInfo),
    /*
        The same, for the preview in the topmost open dialog - the entity
        editor draws its preview's overlay with createEntityInfo too, so a
        train stop editor shows the name there as well.
    */
    previewStationNameRuns: () => stationNameRunsIn(editor.topDialog),
    /*
        The row labels of the topmost open dialog when it is the book dialog,
        run by run, in row order - see tests/book-dialog.spec.ts. Empty when no
        dialog is open.
    */
    bookRowRuns: () => bookRowRunsIn(editor.topDialog),
    // Each of those labels' vertical extent within its row; see bookRowBandsIn.
    bookRowBands: () => bookRowBandsIn(editor.topDialog),
    /*
        How many EntitySprites the preview in the topmost open dialog draws,
        one per sprite layer - so a spec can see the display panel's icon layer
        come and go as the editor sets it. Preview is the only thing in a
        dialog that builds an EntitySprite, so counting under the whole dialog
        counts the preview's. Undefined when no dialog is open.
    */
    previewSpriteCount: () => {
        const top = editor.topDialog
        if (top === undefined) return undefined
        let count = 0
        const walk = (node: Container): void => {
            if (node instanceof EntitySprite) count++
            for (const child of node.children) walk(child)
        }
        walk(top)
        return count
    },
    /*
        Which file each icon in that live label was drawn from. The runs say an
        icon was drawn for a tag; this says which prototype it came from - for
        `[recipe=pentapod-egg]`, whether it was the recipe's icon or the item's.
    */
    stationNameIconFiles: (entityNumber: number) =>
        stationNameIconFilesIn(EntityContainer.containerOf(entityNumber).liveEntityInfo),
    /*
        A write through `Entity.set station`, which is what TrainStopEditor's
        name field sends.
    */
    setStation: (entityNumber: number, station: string | undefined) => {
        entityOf(entityNumber).station = station
    },
    overlayInfoTally: () => {
        const out: Record<string, number[]> = {}
        for (const entity of bp.entities.valuesArray()) {
            const info = OverlayContainer.createEntityInfo(entity, { x: 0, y: 0 })
            ;(out[entity.name] ??= []).push(info === undefined ? -1 : info.children.length)
        }
        return out
    },
    /*
        Per entity name, a digest of the sprite data every placement generated:
        "<layer count>:<hash of the layer fields>", or "FAILED" where the
        generator threw. Calls getSpriteData rather than EntitySprite.getParts so
        no textures are needed and nothing is mutated on the way out.

        The layer count alone would miss a layer whose shift or sheet offset
        moved, and a hash alone would say nothing useful when it changes, so the
        digest carries both.

        draw_wall and draw_heat_pipe pick a sprite variation at random, so
        Math.random is swapped for a fixed sequence while the tally runs -
        otherwise their digests differ run to run.

        Takes the blueprint to walk rather than reading the loaded one, so the
        caller can tally every blueprint of a book without loading each in turn -
        the position grid a Blueprint carries is populated as its entities are
        created, so no rendering is needed for the neighbour branches to work.

        `withGrid: false` withholds the grid, which is what the entity editor
        preview and the paint preview do. Nothing else in the suite draws an
        entity that way, and the branches it reaches are different ones - a wall
        with no neighbours, a belt with no connector index.
    */
    spriteDataTally: (blueprint?: Blueprint, opts?: { withGrid?: boolean }) => {
        const target = blueprint ?? bp
        const grid = opts?.withGrid === false ? undefined : target.entityPositionGrid
        const out: Record<string, string[]> = {}
        const realRandom = Math.random
        let seed = 1
        Math.random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed / 2147483648
        }
        try {
            for (const entity of target.entities.valuesArray()) {
                const data = getSpriteData(EntitySprite.getDrawData(entity, grid)) as unknown
                ;(out[entity.name] ??= []).push(spriteDataDigest(data))
            }
        } finally {
            Math.random = realRandom
        }
        return out
    },
    /*
        The sheet each sprite layer of one loaded entity is cut from, in draw
        order: `filename`, or a multi-file layer's `filenames` joined with ",".
        The digest above hashes the order away into a number, so a spec that
        needs to say which sheet lands in front of which reads this instead.
        Same grid choice as spriteDataTally; "FAILED" where the generator threw.
    */
    spriteLayerFiles: (entityNumber: number, opts?: { withGrid?: boolean }) => {
        const grid = opts?.withGrid === false ? undefined : bp.entityPositionGrid
        const data = getSpriteData(
            EntitySprite.getDrawData(entityOf(entityNumber), grid)
        ) as unknown
        if (data === SPRITE_GENERATION_FAILED) return 'FAILED' as const
        return (data as readonly { filename?: string; filenames?: readonly string[] }[]).map(
            layer => layer.filename ?? layer.filenames?.join(',') ?? ''
        )
    },
    /*
        The same digest for the bare `{ name, direction, directionType }` object
        PaintEntityContainer draws with - no Entity, no position, no grid, and
        none of the flags. That is the only caller that reaches
        EntitySprite.getDrawData's defaults, since anything walking a blueprint
        hands over an Entity that supplies every field.
    */
    paintPreviewTally: (directions: (number | undefined)[]) => {
        const out: Record<string, string[]> = {}
        const realRandom = Math.random
        let seed = 1
        Math.random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed / 2147483648
        }
        try {
            for (const name of Object.keys(FD.entities).sort()) {
                for (const direction of directions) {
                    const data = getSpriteData(
                        EntitySprite.getDrawData({ name, direction })
                    ) as unknown
                    ;(out[name] ??= []).push(spriteDataDigest(data))
                }
            }
        } finally {
            Math.random = realRandom
        }
        return out
    },
    /*
        Per recipe, what each reader of its ingredient and result lists answers,
        or "THREW" where it did not answer at all.

        The two fields hold three runtime shapes - a list, `{}`, or nothing - and
        the readers disagree about which they handle: OverlayContainer defends
        against the missing one, Entity's accessors against the missing one, and
        EntityInfoPanel against neither. `{}` defeats all three, since it is
        neither undefined nor iterable.

        Keyed by recipe rather than by entity because that is what varies here; the
        machine is the same one throughout. This walks every recipe in FD, not just
        the ones the test blueprints use, which is the point - the shapes that
        break are on recipes no real base contains.

        Takes the blueprint to walk rather than reading the loaded one, and for the
        same reason spriteDataTally does plus a sharper one: loading this blueprint
        renders it, EntitySprite.getDrawData asks every crafting machine for
        assemblerHasFluidInputs, and on the `{}` recipes that throws inside
        EntityContainer's constructor and takes the whole load down. Decoding
        without rendering is the only way to reach the readers one at a time.
    */
    recipeShapeTally: (blueprint?: Blueprint) => {
        const bpToWalk = blueprint ?? bp
        const out: Record<string, string[]> = {}
        const attempt = (fn: () => unknown): string => {
            try {
                return String(fn())
            } catch {
                return 'THREW'
            }
        }
        // A panel of its own rather than the live one, so the tally does not leave
        // the app's info panel showing the last recipe walked.
        const panel = new EntityInfoPanel()
        for (const entity of bpToWalk.entities.valuesArray()) {
            const recipe = entity.recipe
            if (recipe === undefined) continue
            out[recipe] = [
                attempt(() => entity.assemblerHasFluidInputs),
                attempt(() => entity.assemblerHasFluidOutputs),
                attempt(() => {
                    const info = OverlayContainer.createEntityInfo(entity, { x: 0, y: 0 })
                    return info === undefined ? -1 : info.children.length
                }),
                attempt(() => {
                    panel.updateVisualization(entity)
                    return 'ok'
                }),
            ]
        }
        panel.destroy()
        return out
    },
}

/*
    The layer fields that decide what ends up on screen, in a fixed order so the
    digest does not depend on the key order of whatever prototype object the
    generator happened to return.
*/
const DIGESTED_FIELDS = [
    'filename',
    'filenames',
    'x',
    'y',
    'width',
    'height',
    'size',
    'scale',
    'shift',
    'tint',
    'anchorX',
    'anchorY',
    'squishY',
    'rotAngle',
    'flipX',
    'flipY',
    'divW',
    'divH',
    'draw_as_shadow',
    'blend_mode',
] as const

function spriteDataDigest(data: unknown): string {
    if (data === SPRITE_GENERATION_FAILED) return 'FAILED'
    const layers = data as readonly Record<string, unknown>[]
    const parts = layers.map(layer =>
        layer === undefined || layer === null
            ? 'MISSING'
            : DIGESTED_FIELDS.map(f => JSON.stringify(layer[f] ?? null)).join(',')
    )
    // FNV-1a, 32 bit. Only needs to be stable and to change when the input does.
    let h = 0x811c9dc5
    const s = parts.join('|')
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i)
        h = Math.imul(h, 0x01000193)
    }
    return `${layers.length}:${(h >>> 0).toString(16).padStart(8, '0')}`
}

function registerActions(): void {
    EDITOR.registerAction('clear', {
        trigger: { code: 'KeyN' },
        modifiers: { shift: true },
        callbacks: {
            onPress: () => {
                loadBp(new Blueprint()).catch(error => createBPImportError(error))
                return true
            },
        },
    })

    EDITOR.registerAction('appendBlueprint', {
        trigger: { code: 'KeyV' },
        modifiers: { shift: true, control: true },
        callbacks: {
            onPress: () => {
                // Fire-and-forget, same reason as the `paste` listener above.
                void importAppend()
                return true
            },
        },
    })

    /*
        Bound to the physical `=` and `-` keys, which are matched on `e.code` -
        so they work without a layout table on keyboards where those characters
        need a modifier. The game has the same two controls (`zoom-in` and
        `zoom-out`); this editor had none, which left the measured ladder
        reachable only from tests once the wheel went continuous (#206).
    */
    EDITOR.registerAction('zoomIn', {
        trigger: { code: 'Equal' },
        callbacks: {
            onPress: () => {
                editor.zoomStep(true)
                return true
            },
        },
    })

    EDITOR.registerAction('zoomOut', {
        trigger: { code: 'Minus' },
        callbacks: {
            onPress: () => {
                editor.zoomStep(false)
                return true
            },
        },
    })

    EDITOR.registerAction('openOilFieldPlanner', {
        trigger: { code: 'KeyG' },
        callbacks: {
            onPress: () => {
                openOilFieldPlanner()
                return true
            },
        },
    })

    EDITOR.registerAction('takePicture', {
        trigger: { code: 'KeyS' },
        modifiers: { control: true },
        callbacks: {
            onPress: () => exportImage(),
        },
    })

    window.addEventListener('keydown', e => {
        if (e.target instanceof HTMLInputElement) return
        if (e.target instanceof HTMLTextAreaElement) return
        const infoPanel = element('info-panel')
        if (e.key === 'i') {
            if (infoPanel.classList.contains('active')) {
                infoPanel.classList.remove('active')
            } else {
                infoPanel.classList.add('active')
            }
        } else if (e.key === 'Escape') {
            infoPanel.classList.remove('active')
        }
    })

    EDITOR.importKeybinds(storedJson<Record<string, string>>('keybinds2'))

    window.addEventListener('visibilitychange', () => {
        const keybinds = EDITOR.exportKeybinds()
        if (Object.keys(keybinds).length) {
            localStorage.setItem('keybinds2', JSON.stringify(keybinds))
        } else {
            localStorage.removeItem('keybinds2')
        }
    })
}

/**
 * The one-time "give us a star" prompt. Its own element in the left-hand
 * chrome, under the GitHub tab, and deliberately not a toast (issue #430).
 *
 * A toast has to be click-through: the toast column sits on top of the
 * ShortcutBar, and #228 made every expiring toast `pointer-events: none` so it
 * stops taking clicks meant for the slots under it. This prompt needs a live
 * link and a live Dismiss button, and as a toast those two opted back into
 * pointer events - measured at 1280x720, five of the nine slots then lost part
 * of their face for the prompt's thirty seconds, Redo 78% of it. The
 * `.toasts-persistent` exception does not transfer either: its callers throw
 * straight afterwards, so nothing is under those toasts to block. Here there
 * is a live editor underneath, so the prompt goes where the chrome already
 * takes clicks and no editor panel is drawn - `#buttons` and `#corner-panel`
 * hold that corner. `tests/star-prompt.spec.ts` walks every slot face to pin
 * it.
 *
 * It only shows in a visible tab (issue #444). The 60s startup timer fires
 * whether or not anyone is looking, so if the tab is hidden then, this waits
 * for it to come back before it writes the one-time flag or builds anything.
 * The 30s expiry starts when the prompt is actually on screen. The cases are
 * spelled out inside.
 */
function createStarMessage(): void {
    /*
        The one-time flag used to be written the moment the 60s timer fired,
        and a user away from the tab across the prompt's 30s was then never
        asked at all. So the flag, the element and the expiry all wait for a
        visible tab:

        (a) The tab is hidden when the timer fires. Nothing is written and
            nothing is built. One listener waits for the next
            `visibilitychange` and runs this function again from the top.
        (b) The tab becomes visible later. That listener runs this whole
            function, so the flag check, the flag write, the element and the
            30s expiry all happen at that moment, and the 30s counts from
            then. The state is re-read rather than assumed, because a change
            that leaves the tab hidden must only re-arm the wait, not spend
            the one-shot listener and drop the prompt for good.
        (c) The tab goes hidden while the prompt is on screen. Nothing
            changes: it was put on screen in a visible tab, so the flag is
            rightly spent and the 30s keeps running. Pausing it would need
            more state for a user who has already seen the prompt.
    */
    if (document.visibilityState === 'hidden') {
        document.addEventListener('visibilitychange', createStarMessage, { once: true })
        return
    }
    try {
        if (localStorage.getItem('starPromptShown')) return
        localStorage.setItem('starPromptShown', 'true')
    } catch {
        // Storage can be disabled; the prompt still appears only once this visit.
    }
    const prompt = document.createElement('div')
    prompt.id = 'star-prompt'
    prompt.innerHTML =
        '<span role="status">Enjoying the editor? We\'re open source!</span>' +
        '<a href="https://github.com/FactoryGameFan/factorio-blueprint-editor" ' +
        'target="_blank" rel="noopener noreferrer">★ Give us a star on GitHub</a>' +
        '<button type="button" aria-label="Dismiss star prompt">Dismiss</button>'

    const dismiss = (): void => {
        clearTimeout(timer)
        prompt.remove()
    }
    const timer = setTimeout(dismiss, 30000)
    // Following the link is an answer too, so the prompt goes with it.
    prompt.querySelector('a')?.addEventListener('click', dismiss)
    prompt.querySelector('button')?.addEventListener('click', dismiss)
    document.body.appendChild(prompt)
}

function createWelcomeMessage(): void {
    const notFirstRun = localStorage.getItem('firstRun') === 'false'
    if (notFirstRun) return
    localStorage.setItem('firstRun', 'false')

    // Wait a bit just to capture the users attention
    // This way they will see the toast animation
    setTimeout(() => {
        createToast({
            text:
                '> To access the inventory and start building press E\n' +
                '> To import/export a blueprint string use ctrl/cmd + C/V\n' +
                '> For more info press I\n' +
                '> Also check out the settings area',
            timeout: 30000,
        })
    }, 1000)
}
function createErrorMessage(text: string, error: unknown, timeout = 10000): void {
    console.error(error)
    createToast({
        text:
            `${text}\n` +
            'Please check out the console (F12) for an error message and ' +
            'report this bug on github.',
        type: 'error',
        timeout,
    })
}
function createBPImportError(
    error:
        | Error
        | CorruptedBlueprintStringError
        | BookWithNoBlueprintsError
        | EmptyBlueprintStringError
): void {
    /*
        Not through `createErrorMessage`, which is the whole point of the class
        existing (issue #298). That helper appends "report this bug on github",
        and an empty `?source=` or a paste from an empty clipboard is not a bug
        anyone should file. It is also not an error: the import declined to
        happen and whatever was already loaded is untouched, so this says what
        happened and gets out of the way.

        It comes first because the arms below it end in a catch-all - an
        unrecognised error is exactly what this used to be.
    */
    if (error instanceof EmptyBlueprintStringError) {
        createToast({ text: error.error, type: 'warning' })
        return
    }

    if (error instanceof GitHubRateLimitError) {
        createToast({ text: error.message, type: 'warning' })
        return
    }

    if (error instanceof CorruptedBlueprintStringError) {
        createErrorMessage(
            'Blueprint string might be corrupted. If you think this is a mistake:',
            error.error
        )
        return
    }

    if (error instanceof BookWithNoBlueprintsError) {
        createErrorMessage(`${error.error} If you think this is a mistake:`, error.error)
        return
    }

    createErrorMessage('Blueprint string could not be loaded.', error)
}
