import G from '../common/globals'
import { Container, Text, isMobile } from 'pixi.js'
import { Entity } from '../core/Entity'
import type { Blueprint } from '../core/Blueprint'
import { DebugContainer } from './DebugContainer'
import { QuickbarPanel } from './QuickbarPanel'
import { EntityInfoPanel } from './EntityInfoPanel'
import { InventoryDialog } from './InventoryDialog'
import { QualityChoice, QualityPicker, QualityPickerOptions } from './controls/QualityPicker'
import { ImportDialog } from './ImportDialog'
import { ExportDialog, setReencodeDebounceMsForTests } from './ExportDialog'
import { BookButton } from './BookButton'
import { BookDialog } from './BookDialog'
import { ShortcutBar } from './ShortcutBar'
import { BlueprintInfoButton } from './BlueprintInfoButton'
import { BlueprintInfoEditor } from './BlueprintInfoEditor'
import { BillOfMaterialsDialog, DrawnMaterialSlot } from './BillOfMaterialsDialog'
import { ScrollArea, type ScrollAreaState } from './controls/ScrollArea'
import type { BillOfMaterials } from '../core/billOfMaterials'
import { createEditor } from './editors/factory'
import { bottomBarTop } from './barLayout'

export class UIContainer extends Container {
    private debugContainer: DebugContainer
    public quickbarPanel: QuickbarPanel
    private bookButton: BookButton
    private bookDialog: BookDialog | undefined
    private shortcutBar: ShortcutBar
    private entityInfoPanel: EntityInfoPanel
    private dialogsContainer: Container
    private paintIconContainer: Container
    private importDialog: ImportDialog | undefined
    private exportDialog: ExportDialog | undefined
    private blueprintInfoButton: BlueprintInfoButton
    private blueprintInfoEditor: BlueprintInfoEditor | undefined
    private billOfMaterialsDialog: BillOfMaterialsDialog | undefined

    public constructor() {
        super()

        this.debugContainer = new DebugContainer()
        this.quickbarPanel = new QuickbarPanel(2)
        this.shortcutBar = new ShortcutBar()
        this.entityInfoPanel = new EntityInfoPanel()
        this.dialogsContainer = new Container()
        this.paintIconContainer = new Container()
        this.blueprintInfoButton = new BlueprintInfoButton()
        this.bookButton = new BookButton()

        this.addChild(
            this.debugContainer,
            this.entityInfoPanel,
            this.dialogsContainer,
            this.paintIconContainer
        )

        if (!isMobile.any) {
            this.addChild(
                this.quickbarPanel,
                this.shortcutBar,
                this.blueprintInfoButton,
                this.bookButton
            )
        }
    }

    /**
     * The top of the bars along the bottom edge - the inventory bar and the
     * shortcut bar - or the screen's bottom where neither is shown, as on
     * mobile. Dialogs centre in the space above it (#347): both bars are
     * added after `dialogsContainer`, so they draw over a dialog and take its
     * clicks, and a dialog that reaches below this line is partly unusable.
     *
     * Worked out from each bar's height rather than read from its `y`, so a
     * dialog repositioning on a resize gets the new value whether or not the
     * bars have handled that resize yet.
     */
    public bottomBarsTop(): number {
        const screenHeight = G.app.screen.height
        let top = screenHeight
        for (const bar of [this.quickbarPanel, this.shortcutBar]) {
            if (bar.parent === this && bar.visible) {
                top = Math.min(top, bottomBarTop(screenHeight, bar.height))
            }
        }
        return top
    }

    public updateBookButton(): void {
        this.bookButton.visible = G.quickActions.getCurrentBook() !== undefined
    }

    public toggleBookDialog(): void {
        if (this.bookDialog) {
            const dialogs = this.dialogsContainer.children
            if (dialogs[dialogs.length - 1] === this.bookDialog) {
                this.bookDialog.close()
            }
            return
        }
        const book = G.quickActions.getCurrentBook()
        if (!book) return
        this.bookDialog = new BookDialog(book)
        this.bookDialog.once('destroyed', () => {
            this.bookDialog = undefined
        })
        this.dialogsContainer.addChild(this.bookDialog)
    }

    /** What the entity info panel says, or undefined while it is hidden. */
    public get entityInfoPanelText(): string | undefined {
        return this.entityInfoPanel.visible ? this.entityInfoPanel.infoText : undefined
    }

    /** `undefined` hides the panel, which is what a hover-out sends. */
    public updateEntityInfoPanel(entity: Entity | undefined): void {
        this.entityInfoPanel.updateVisualization(entity)
    }

    public addPaintIcon(icon: Container): void {
        this.paintIconContainer.addChild(icon)
    }

    public set showDebuggingLayer(visible: boolean) {
        this.debugContainer.visible = visible
    }

    /*
        Deliberately still a bare call with no try/catch, and that is a
        narrower statement than it looks (issue #280).

        A throwing editor constructor no longer damages anything outside
        itself: `Dialog` registers on `added` rather than in its constructor,
        so an editor that dies part-built is never added and never counted as
        open. See the comment there.

        What a catch here would add is swallowing the throw, and that is the
        wrong trade. `createEditor` is the point where a dialog is asked for
        because the user clicked an entity; an editor that cannot be built is a
        bug in that editor, and it should say so loudly - the failure is
        already visible as one entity with no dialog, and the console keeps the
        stack that names which one. Catching it here would turn every future
        broken editor into a click that does nothing.

        The fix for a specific editor is in that editor - `DisplayPanelEditor`
        and `F.SafeIcon` are the worked example.
    */
    public createEditor(entity: Entity): void {
        const editor = createEditor(entity)
        if (editor) {
            this.dialogsContainer.addChild(editor)
        }
    }

    /**
     * Where the topmost open dialog sits, in the client coordinates a synthetic
     * pointer event takes, or undefined when no dialog is open.
     *
     * Same purpose as `BlueprintContainer.toScreen`: the dialogs are drawn with
     * pixi, so nothing outside the canvas can find a control to click, and
     * every dialog positions itself relative to the screen centre. A spec that
     * knows a dialog's own layout constants can locate a control from this.
     * See tests/chest-editor.spec.ts.
     */
    public get topDialogBounds(): { x: number; y: number; width: number; height: number } {
        const dialogs = this.dialogsContainer.children
        const top = dialogs[dialogs.length - 1]
        if (top === undefined) {
            throw new Error('no dialog is open')
        }
        const at = top.toGlobal({ x: 0, y: 0 })
        return { x: at.x, y: at.y, width: top.width, height: top.height }
    }

    /** The topmost open dialog, or undefined when none is open. */
    public get topDialog(): Container | undefined {
        const dialogs = this.dialogsContainer.children
        return dialogs[dialogs.length - 1]
    }

    /**
     * The string of every `Text` built inside the topmost dialog, in
     * display-tree order, hidden ones included - so a spec can tell a label
     * that was never built from one that is merely not shown. Labels are drawn
     * with pixi like everything else in a dialog, so nothing outside the
     * canvas can read them. Throws when nothing is open.
     * See tests/display-panel-editor.spec.ts.
     */
    public get topDialogTexts(): string[] {
        const dialogs = this.dialogsContainer.children
        const top = dialogs[dialogs.length - 1]
        if (top === undefined) {
            throw new Error('no dialog is open')
        }
        const texts: string[] = []
        const walk = (node: Container): void => {
            if (node instanceof Text) texts.push(node.text)
            for (const child of node.children) walk(child)
        }
        walk(top)
        return texts
    }

    /**
     * The scroll state of the topmost open dialog's scroll area: how far it has
     * moved, how far it can, and where its viewport, track and thumb are in
     * client coordinates. Undefined when that dialog has none. Dialogs are
     * drawn with pixi, so a spec has no other way to read a scroll offset
     * without clicking a row. See tests/book-dialog.spec.ts.
     */
    public get topDialogScroll(): ScrollAreaState | undefined {
        const find = (node: Container): ScrollArea | undefined => {
            if (node instanceof ScrollArea) return node
            for (const child of node.children) {
                const found = find(child)
                if (found) return found
            }
            return undefined
        }
        const top = this.topDialog
        return top === undefined ? undefined : find(top)?.state
    }

    /** The centre of each group tab of the topmost dialog, when that is an inventory. See tests/dialog-scrolling.spec.ts. */
    public get topDialogInventoryTabs(): { x: number; y: number }[] | undefined {
        const top = this.topDialog
        return top instanceof InventoryDialog ? top.groupTabCentres : undefined
    }

    /** The quality picker's buttons in the topmost dialog, when it has one. See tests/quality-picker.spec.ts. */
    public get topDialogQualityButtons():
        | { label: string; x: number; y: number; active: boolean }[]
        | undefined {
        const top = this.topDialog
        return top?.children.find(child => child instanceof QualityPicker)?.buttonStates
    }

    /** How many dialogs are open. 0 when the canvas has none. */
    public get openDialogCount(): number {
        return this.dialogsContainer.children.length
    }

    /**
     * Where ShortcutBar sits, in the same client coordinates `topDialogBounds`
     * answers in - for tests/shortcut-bar.spec.ts, which needs to check it
     * stays on screen at a narrow viewport width rather than running off the
     * right edge (ShortcutBar.setPosition's own clamp).
     */
    public get shortcutBarBounds(): { x: number; y: number; width: number; height: number } {
        const at = this.shortcutBar.toGlobal({ x: 0, y: 0 })
        return { x: at.x, y: at.y, width: this.shortcutBar.width, height: this.shortcutBar.height }
    }

    /** The hover text ShortcutBar is showing, or undefined when it shows none. */
    public get shortcutTooltip(): string | undefined {
        return this.shortcutBar.shortcutTooltip
    }

    public get quickbarBounds(): { x: number; y: number; width: number; height: number } {
        const at = this.quickbarPanel.toGlobal({ x: 0, y: 0 })
        return {
            x: at.x,
            y: at.y,
            width: this.quickbarPanel.width,
            height: this.quickbarPanel.height,
        }
    }

    /** The hover text QuickbarPanel is showing, or undefined when it shows none. */
    public get quickbarTooltip(): string | undefined {
        return this.quickbarPanel.hoverTextShown
    }

    /**
     * Opens ImportDialog, or closes it if it is already open - the ShortcutBar
     * button that reaches this is a single toggle, not a spawner, so a
     * second click has to answer "close" rather than stacking a second copy
     * on top of the first.
     */
    public toggleImportDialog(): void {
        if (this.importDialog) {
            this.importDialog.close()
            return
        }

        this.importDialog = new ImportDialog()
        this.importDialog.on('close', () => {
            this.importDialog = undefined
        })
        this.dialogsContainer.addChild(this.importDialog)
    }

    /** Same as `toggleImportDialog`, for ExportDialog. */
    public toggleExportDialog(): void {
        if (this.exportDialog) {
            this.exportDialog.close()
            return
        }

        this.exportDialog = new ExportDialog()
        this.exportDialog.on('close', () => {
            this.exportDialog = undefined
        })
        this.dialogsContainer.addChild(this.exportDialog)
    }

    /** `ExportDialog.encodeCount` for the currently open one, or undefined
     * when none is open - see that getter's own doc comment. */
    public get exportEncodeCount(): number | undefined {
        return this.exportDialog?.encodeCount
    }

    /** Pending export deadline, or undefined when none is armed. */
    public get exportReencodeDueAt(): number | undefined {
        return this.exportDialog?.reencodeDueAt
    }

    /** `ExportDialog.reencodePending` for the open one, undefined when none is. */
    public get exportReencodePending(): boolean | undefined {
        return this.exportDialog?.reencodePending
    }

    /** `ExportDialog.flushPendingReencode` for the open one, undefined when none is. */
    public flushExportReencode(): boolean | undefined {
        return this.exportDialog?.flushPendingReencode()
    }

    /** Test-only; see `ExportDialog.setReencodeDebounceMsForTests`. */
    public setExportReencodeDebounceMs(ms: number): void {
        setReencodeDebounceMsForTests(ms)
    }

    public createInventory(
        title: string | undefined,
        itemsFilter: string[] | undefined,
        selectedCallBack: (selectedItem: string, quality: QualityChoice) => void,
        showRecipePanel = true,
        quality?: QualityPickerOptions
    ): InventoryDialog {
        const inv = new InventoryDialog(
            title,
            itemsFilter,
            selectedCallBack,
            showRecipePanel,
            quality
        )
        this.dialogsContainer.addChild(inv)
        return inv
    }

    /**
     * Opens BlueprintInfoEditor for `blueprint`, or closes it if already
     * open - the corner button's click handler.
     *
     * The button itself is drawn outside `dialogsContainer` and stays
     * clickable at its own fixed corner regardless of what dialog is on
     * top, so a second click used to close `blueprintInfoEditor`
     * unconditionally even with something stacked above it - opening
     * Blueprint Info, then its icon picker, then clicking the corner button
     * destroyed the info dialog out from under the still-open picker and
     * orphaned it (#243 review). Only acts while the info editor is
     * actually the topmost dialog; otherwise this is a no-op rather than
     * reaching past whatever is stacked on it.
     */
    public toggleBlueprintInfoEditor(blueprint: Blueprint): void {
        if (this.blueprintInfoEditor !== undefined) {
            const dialogs = this.dialogsContainer.children
            if (dialogs[dialogs.length - 1] === this.blueprintInfoEditor) {
                this.blueprintInfoEditor.close()
            }
            return
        }

        this.blueprintInfoEditor = new BlueprintInfoEditor(blueprint)
        this.blueprintInfoEditor.once('destroyed', () => {
            this.blueprintInfoEditor = undefined
        })
        this.dialogsContainer.addChild(this.blueprintInfoEditor)
    }

    /**
     * Opens BillOfMaterialsDialog for `blueprint`, or closes it if it is the
     * topmost dialog - the `billOfMaterials` keybind. Same rule as
     * `toggleBlueprintInfoEditor`: with something stacked on top of it, the
     * key does nothing rather than reaching past that dialog.
     */
    public toggleBillOfMaterials(blueprint: Blueprint): void {
        if (this.billOfMaterialsDialog !== undefined) {
            const dialogs = this.dialogsContainer.children
            if (dialogs[dialogs.length - 1] === this.billOfMaterialsDialog) {
                this.billOfMaterialsDialog.close()
            }
            return
        }

        this.billOfMaterialsDialog = new BillOfMaterialsDialog(blueprint)
        this.billOfMaterialsDialog.once('destroyed', () => {
            this.billOfMaterialsDialog = undefined
        })
        this.dialogsContainer.addChild(this.billOfMaterialsDialog)
    }

    /** The open BillOfMaterialsDialog's tally, or undefined when none is open. */
    public get billOfMaterials(): BillOfMaterials | undefined {
        return this.billOfMaterialsDialog?.materials
    }

    /** What the open BillOfMaterialsDialog drew in each slot, or undefined when none is open. */
    public get billOfMaterialsSlots(): DrawnMaterialSlot[] | undefined {
        return this.billOfMaterialsDialog?.drawnSlots
    }

    // public changeQuickbarRows(rows: number): void {
    //     const itemNames = this.quickbarPanel.serialize()
    //     this.quickbarPanel.destroy()
    //     this.quickbarPanel = new QuickbarContainer(rows, itemNames)

    //     const index = this.getChildIndex(this.quickbarPanel)
    //     this.addChildAt(this.quickbarPanel, index)
    // }
}
