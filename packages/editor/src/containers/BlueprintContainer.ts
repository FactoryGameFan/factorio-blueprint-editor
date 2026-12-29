import {
    TilingSprite,
    Rectangle,
    Container,
    Graphics,
    RenderTexture,
    Texture,
    EventBoundary,
    FederatedPointerEvent,
    Ticker,
    isMobile,
} from 'pixi.js'
import FD from '../core/factorioData'
import G from '../common/globals'
import { Tile } from '../core/Tile'
import { Entity } from '../core/Entity'
import { Blueprint } from '../core/Blueprint'
import { IConnection, WireConnections } from '../core/WireConnections'
import { GroupRelocation } from '../core/PositionGrid'
import { Turn } from '../core/turn'
import { stepZoom, WheelZoom } from '../core/zoomLevels'
import { clampPictureResolution, pictureScaleNotice } from '../core/pictureResolution'
import { IPoint } from '../types'
import { Dialog } from '../UI/controls/Dialog'
import { Viewport } from './Viewport'
import { EntitySprite } from './EntitySprite'
import { WiresContainer } from './WiresContainer'
import { UnderlayContainer } from './UnderlayContainer'
import { EntityContainer } from './EntityContainer'
import { OverlayContainer } from './OverlayContainer'
import { PaintEntityContainer } from './PaintEntityContainer'
import { TileContainer } from './TileContainer'
import { PaintTileContainer } from './PaintTileContainer'
import { PaintWireContainer } from './PaintWireContainer'
import { Axis, IllegalFlipError, PaintContainer } from './PaintContainer'
import { PaintBlueprintContainer } from './PaintBlueprintContainer'
import { GridData } from './GridData'
import { ShortcutBar } from '../UI/ShortcutBar'

export enum GridPattern {
    CHECKER = 'checker',
    GRID = 'grid',
}

/**
 * The item the user picked cannot be painted at all: `FD.items` has no entry
 * for it, or it has one that places nothing (a science pack, a fluid barrel).
 *
 * Separate from the errors a `Paint*Container` constructor throws, which mean
 * something different - the item *is* placeable and the editor failed to build
 * a preview for it - and so earns a different message in `spawnPaintContainer`.
 * A class rather than a message comparison because the messages carry the item
 * name, and because `IllegalFlipError` next door already sets the pattern.
 */
export class UnplaceableItemError extends Error {}

type MoveDirections = {
    up: boolean
    left: boolean
    down: boolean
    right: boolean
}

export enum EditorMode {
    /** Default */
    NONE,
    /** Active when an entity is being hovered */
    EDIT,
    /** Active when "painting" */
    PAINT,
    /** Active when panning */
    PAN,
    /** Active when selecting multiple entities for copy/stamp */
    COPY,
    /** Active when selecting multiple entities for deletion */
    DELETE,
    /** Active while Alt+dragging the rectangle that becomes the persistent selection */
    SELECT,
    /** Active while dragging the persistent selection to a new place */
    MOVE,
}

/** The live rectangle's colour in SELECT mode - not copy's green nor delete's red. */
const SELECT_AREA_COLOR = 0x3399ff

/**
 * The widest texture side the renderer can allocate. WebGPU gets the device's
 * own limit, which pixi requests at the default of 8192; WebGL asks the
 * context. 4096 for pixi's canvas renderer, or a context with nothing to say.
 */
function maxTextureSize(): number {
    const renderer = G.app.renderer
    if ('gpu' in renderer) return renderer.gpu.device.limits.maxTextureDimension2D
    if (!('gl' in renderer)) return 4096
    const size: unknown = renderer.gl.getParameter(renderer.gl.MAX_TEXTURE_SIZE)
    return typeof size === 'number' && size > 0 ? size : 4096
}

export class BlueprintContainer extends Container {
    private static _moveSpeed = 10
    private static _gridColor = 0x303030
    private static _gridPattern = GridPattern.GRID
    private static _limitWireReach = true
    private static _pictureResolution = 1

    /** Nr of cunks */
    private readonly chunks = 32
    /** Chunk offset - from 0,0 - Measured in tiles */
    private readonly chunkOffset = 16
    private readonly size: IPoint = {
        x: this.chunks * 32 * 32,
        y: this.chunks * 32 * 32,
    }
    private readonly anchor: IPoint = {
        x: 0.5,
        y: 0.5,
    }
    private viewport: Viewport = new Viewport(
        this.size,
        {
            x: G.app.screen.width,
            y: G.app.screen.height,
        },
        this.anchor
    )

    private _mode: EditorMode = EditorMode.NONE
    public readonly bp: Blueprint
    public readonly gridData: GridData

    // Children
    private grid: TilingSprite
    private readonly chunkGrid: TilingSprite
    private readonly tileSprites: Container<EntitySprite>
    private readonly tilePaintSlot: Container<PaintTileContainer>
    public readonly underlayContainer: UnderlayContainer
    private readonly entitySprites: Container<EntitySprite>
    public readonly wiresContainer: WiresContainer
    public readonly overlayContainer: OverlayContainer
    private readonly entityPaintSlot: Container<PaintEntityContainer | PaintBlueprintContainer>
    private readonly wirePaintSlot: Container<PaintWireContainer>

    /*
        Both are genuinely absent most of the time - `hoverContainer` only while
        the pointer is over an entity, `paintContainer` only while something is
        being placed - and both are assigned undefined to clear them. Editor.ts
        and OverlayContainer already read them with `?.` and `!== undefined`,
        which is the shape agreeing with itself.

        Everything else reads them having first checked `mode`, and a mode of
        EDIT or PAINT is exactly the statement that the matching one exists.
        TypeScript cannot connect an enum to a field's definedness, so the
        invariant gets a named reader below rather than 35 local guards for a
        case none of them can actually reach.
    */
    public hoverContainer: EntityContainer | undefined
    public paintContainer: PaintContainer | undefined

    /**
     * The hovered entity's container, which EDIT mode guarantees.
     *
     * Throws rather than hand back an undefined that would be dereferenced one
     * line later with nothing but "of undefined" to say - the same signal
     * `PositionGrid.entityAt()` and `EntityContainer.containerOf()` give when
     * their own invariant has drifted. Reading it outside EDIT is a bug in the
     * caller, not a state to handle.
     */
    public get hovered(): EntityContainer {
        if (this.hoverContainer === undefined) {
            throw new Error('hoverContainer read while nothing is hovered')
        }
        return this.hoverContainer
    }

    /** The container being placed, which PAINT mode guarantees. @see hovered */
    public get painting(): PaintContainer {
        if (this.paintContainer === undefined) {
            throw new Error('paintContainer read while not in PAINT mode')
        }
        return this.paintContainer
    }

    /*
        The entity a settings copy was taken from, absent until one is taken.
        `pasteEntitySettings` below already tests it for truthiness and
        OverlayContainer already tests it for `!== undefined`, so every reader
        was written for the undefined the declaration denied.
    */
    private _entityForCopyData: Entity | undefined
    private copyModeEntities: Entity[] = []
    private deleteModeEntities: Entity[] = []
    /*
        The unregister function `trackMarquee` hands back, held while
        COPY/DELETE mode is active and called on the way out - so it exists
        only for that span, same reason the entity lists above are cleared on
        exit as well as this being called.
    */
    private copyMarqueeStop: (() => void) | undefined
    private deleteMarqueeStop: (() => void) | undefined
    private copySettingsActive = false

    /*
        The persistent selection: what an Alt-drag swept, kept past the mouse-up
        so it can be dragged somewhere else or mirrored. The only entity list
        here that outlives a gesture - copyModeEntities and deleteModeEntities
        above are emptied on the way out of their modes.
    */
    private readonly selectedEntities = new Set<Entity>()
    /*
        Per member, the function that detaches the listeners keeping it
        selected: the ones that move its box when it moves and drop it from the
        set when it is destroyed by anything else - a delete drag, a mine. Every
        way out of the selection goes through deselect(), which runs and forgets
        this.
    */
    private readonly selectionListeners = new Map<Entity, () => void>()
    /* The SELECT-mode pair, same shape and lifetime as the copy/delete ones above. */
    private selectModeEntities: Entity[] = []
    private selectMarqueeStop: (() => void) | undefined
    /*
        Present only during a MOVE drag. `moved` flips on the first tile
        crossed, and is what separates a drag from a click on a selected
        entity: a click still opens the entity's editor, as it does anywhere.
    */
    private moveDrag:
        | { entities: Entity[]; pressed: Entity; delta: IPoint; moved: boolean }
        | undefined
    private moveDragUpdateFn: ((endX: number, endY: number) => void) | undefined

    // PIXI properties
    public readonly eventMode = 'static'
    public readonly interactiveChildren = false
    public readonly hitArea = new Rectangle(
        -this.size.x * this.anchor.x,
        -this.size.y * this.anchor.y,
        this.size.x,
        this.size.y
    )
    panStart: () => boolean
    panEnd: () => void
    moveStart: (dir: keyof MoveDirections) => boolean
    moveEnd: (dir: keyof MoveDirections) => void
    buildStart: () => boolean
    buildEnd: () => void
    openEditor: () => boolean
    mineStart: () => boolean
    mineEnd: () => void
    pasteEntitySettingsStart: () => boolean
    pasteEntitySettingsEnd: () => void
    pasteEntitySettingsModifiersStart: () => boolean
    pasteEntitySettingsModifiersEnd: () => void

    public constructor(bp: Blueprint) {
        super()

        this.enableRenderGroup()

        this.bp = bp
        this.gridData = new GridData(this)

        this.grid = this.generateGrid()
        this.chunkGrid = this.generateChunkGrid(this.chunkOffset)
        this.tileSprites = new Container()
        this.tilePaintSlot = new Container()
        this.underlayContainer = new UnderlayContainer()
        this.entitySprites = new Container()
        this.wiresContainer = new WiresContainer(this.bp)
        this.overlayContainer = new OverlayContainer(this)
        this.entityPaintSlot = new Container()
        this.wirePaintSlot = new Container()

        this.tileSprites.enableRenderGroup()
        this.entitySprites.enableRenderGroup()

        this.addChild(
            this.grid,
            this.chunkGrid,
            this.tileSprites,
            this.tilePaintSlot,
            this.underlayContainer,
            this.entitySprites,
            this.wiresContainer,
            this.overlayContainer,
            this.entityPaintSlot,
            this.wirePaintSlot
        )

        const update = () => {
            if (this.viewport.update()) {
                this.gridData.recalculate()
                const t = this.viewport.getTransform()
                this.position.set(t.tx, t.ty)
                this.scale.set(t.a, t.d)
            }
        }
        G.app.ticker.add(update)
        this.on('destroyed', () => {
            G.app.ticker.remove(update)
        })

        this.on('pointerover', () => {
            if (this.mode === EditorMode.PAINT) {
                this.painting.show()
            }
            this.updateHoverContainer()
        })
        this.on('pointerout', () => {
            if (this.mode === EditorMode.PAINT) {
                this.painting.hide()
            }
            this.updateHoverContainer()
        })

        const onUpdate32 = (): void => {
            // Instead of decreasing the global interactionFrequency, call the over and out entity events here
            this.updateHoverContainer()
        }

        this.gridData.on('update32', onUpdate32)

        this.on('destroyed', () => {
            this.gridData.off('update32', onUpdate32)
            this.gridData.destroy()
        })

        {
            const onResize = (): void => {
                this.viewport.setSize(G.app.screen.width, G.app.screen.height)
            }

            window.addEventListener('resize', onResize, false)
            this.on('destroyed', () => {
                window.removeEventListener('resize', onResize, false)
            })
        }

        const panModule = {
            _onPan: (e: FederatedPointerEvent): void => {
                this.viewport.translateBy(e.movement.x, e.movement.y)
            },
            panStart: (): boolean => {
                /*
                    First, because it cannot be a sibling action: `pan` is the
                    first plain-Left, zero-modifier action registered, and
                    ActionRegistry tries equal-modifier actions in registration
                    order and stops at the first that answers true - which this
                    does for every press in NONE. A "drag the selection" action
                    registered anywhere else would never be reached.
                */
                if (this.enterMoveMode()) return true
                if (this.mode === EditorMode.NONE) {
                    this.cursor = 'move'
                    this.setMode(EditorMode.PAN)
                    this.on('globalpointermove', panModule._onPan)
                    return true
                }
                return false
            },
            panEnd: (): void => {
                if (this.mode === EditorMode.MOVE) {
                    this.exitMoveMode()
                    return
                }
                if (this.mode === EditorMode.PAN) {
                    this.off('globalpointermove', panModule._onPan)
                    this.setMode(EditorMode.NONE)
                    // pixi's setCursor does `mode || (mode = 'default')`, so this is
                    // the same reset-to-default the `null` here used to mean.
                    this.cursor = undefined
                }
            },
        }
        this.panStart = panModule.panStart
        this.panEnd = panModule.panEnd

        const moveTracker = {
            directions: {
                up: false,
                left: false,
                down: false,
                right: false,
            },
            start: (dir: keyof MoveDirections): boolean => {
                moveTracker.directions[dir] = true
                return true
            },
            end: (dir: keyof MoveDirections): void => {
                moveTracker.directions[dir] = false
            },
        }
        this.moveStart = moveTracker.start
        this.moveEnd = moveTracker.end

        {
            const panCb = (ticker: Ticker): void => {
                if (this.mode !== EditorMode.PAN) {
                    const WSXOR = moveTracker.directions.up !== moveTracker.directions.down
                    const ADXOR = moveTracker.directions.left !== moveTracker.directions.right
                    if (WSXOR || ADXOR) {
                        const mult = ticker.elapsedMS / 16.66
                        const finalSpeed = (this.moveSpeed / (WSXOR && ADXOR ? 1.4142 : 1)) * mult
                        this.viewport.translateBy(
                            (ADXOR ? (moveTracker.directions.left ? 1 : -1) : 0) * finalSpeed,
                            (WSXOR ? (moveTracker.directions.up ? 1 : -1) : 0) * finalSpeed
                        )
                    }
                }
            }

            G.app.ticker.add(panCb)
            this.on('destroyed', () => {
                G.app.ticker.remove(panCb)
            })
        }

        // Tri-state: undefined until the first drag decides whether to lock an axis.
        let constraint: boolean | undefined
        const build = (_x: number, _y: number, dx: number, dy: number): void => {
            if (constraint === undefined) {
                const cX = Math.abs(Math.sign(dx))
                const cY = Math.abs(Math.sign(dy))
                if (cX !== cY) {
                    constraint = true
                    if (cX === 1) {
                        this.painting.setPosConstraint(Axis.X)
                    } else {
                        this.painting.setPosConstraint(Axis.Y)
                    }
                }
            }
            this.painting.placeEntityContainer()
        }

        let draggingCreateMode = false
        this.buildStart = (): boolean => {
            if (this.mode !== EditorMode.PAINT) return false

            draggingCreateMode = true

            this.painting.placeEntityContainer()

            this.gridData.on('update32', build)

            return true
        }
        this.buildEnd = (): void => {
            if (!draggingCreateMode) return

            draggingCreateMode = false

            constraint = undefined
            this.painting.setPosConstraint(undefined)

            this.gridData.off('update32', build)
        }

        this.openEditor = (): boolean => {
            if (this.mode === EditorMode.EDIT) {
                if (G.debug) {
                    console.log(this.hovered.entity.serialize())
                }

                Dialog.closeAll()
                G.UI.createEditor(this.hovered.entity)
                return true
            }
            return false
        }

        let remove = false
        this.mineStart = (): boolean => {
            // A right-click mid-drag puts the selection back where it was.
            if (this.mode === EditorMode.MOVE) {
                this.exitMoveMode(true)
                return true
            }
            remove = true
            this.gridData.on('update32', mine)
            mine()
            return true
        }
        const mine = (): void => {
            if (remove) {
                if (this.mode === EditorMode.EDIT) {
                    this.bp.removeEntity(this.hovered.entity)
                }
                if (this.mode === EditorMode.PAINT) {
                    this.painting.removeContainerUnder()
                }
            }
        }
        this.mineEnd = (): void => {
            remove = false
            this.gridData.off('update32', mine)
        }

        this.pasteEntitySettingsStart = (): boolean => {
            const isValid = this.pasteEntitySettings()
            if (isValid) this.gridData.on('update32', this.pasteEntitySettings)
            return isValid
        }
        this.pasteEntitySettingsEnd = (): void => {
            this.gridData.off('update32', this.pasteEntitySettings)
        }
        this.pasteEntitySettingsModifiersStart = (): boolean => {
            this.copySettingsActive = true
            this.updateCopyCursorBox()
            return true
        }
        this.pasteEntitySettingsModifiersEnd = (): void => {
            this.copySettingsActive = false
            this.updateCopyCursorBox()
        }

        /*
            One `WheelZoom` for the life of the container, because it holds the
            continuous position that makes zoom exactly reversible (#206
            defect 2). The handler used to read only `Math.sign(e.deltaY)`, so a
            trackpad emitting a burst of small pixel deltas and a mouse emitting
            one notch produced the same fixed jump.

            The viewport's scale is passed in as the authority rather than kept
            here: a blueprint load re-fits it and mobile pinch writes it
            directly, and neither goes through this handler.
        */
        const wheel = new WheelZoom(this.viewport.getCurrentScale())
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault()
            e.stopPropagation()

            const scale = wheel.feed(e.deltaY, e.deltaMode, this.viewport.getCurrentScale())
            this.viewport.setScaleCenter(this.gridData.x, this.gridData.y)
            this.viewport.setCurrentScale(scale)
        }

        this.addEventListener('wheel', onWheel, { passive: false })
        this.on('destroyed', () => {
            this.removeEventListener('wheel', onWheel)
        })

        if (isMobile.any) {
            const prevTouches: Map<number, { x: number; y: number }> = new Map()
            let lastPinchDist = 0
            let lastPinchCenter = { x: 0, y: 0 }

            const onTouchStart = (e: TouchEvent): void => {
                e.preventDefault()
                for (let i = 0; i < e.changedTouches.length; i++) {
                    const t = e.changedTouches[i]
                    prevTouches.set(t.identifier, { x: t.clientX, y: t.clientY })
                }
                if (prevTouches.size === 2) {
                    const pts = [...prevTouches.values()]
                    lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y)
                    lastPinchCenter = {
                        x: (pts[0].x + pts[1].x) / 2,
                        y: (pts[0].y + pts[1].y) / 2,
                    }
                }
            }

            const onTouchMove = (e: TouchEvent): void => {
                e.preventDefault()

                if (prevTouches.size === 1 && e.touches.length === 1) {
                    // Single finger pan
                    const t = e.touches[0]
                    const prev = prevTouches.get(t.identifier)
                    if (prev) {
                        this.viewport.translateBy(t.clientX - prev.x, t.clientY - prev.y)
                    }
                    prevTouches.set(t.identifier, { x: t.clientX, y: t.clientY })
                } else if (e.touches.length === 2) {
                    // Pinch to zoom + two-finger pan
                    const t0 = e.touches[0]
                    const t1 = e.touches[1]
                    const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY)
                    const center = {
                        x: (t0.clientX + t1.clientX) / 2,
                        y: (t0.clientY + t1.clientY) / 2,
                    }

                    if (lastPinchDist > 0) {
                        const scaleDelta = (dist - lastPinchDist) / lastPinchDist
                        this.viewport.setScaleCenter(center.x, center.y)
                        this.viewport.zoomBy(scaleDelta)
                        this.viewport.translateBy(
                            center.x - lastPinchCenter.x,
                            center.y - lastPinchCenter.y
                        )
                    }

                    lastPinchDist = dist
                    lastPinchCenter = center
                    prevTouches.set(t0.identifier, { x: t0.clientX, y: t0.clientY })
                    prevTouches.set(t1.identifier, { x: t1.clientX, y: t1.clientY })
                }
            }

            const onTouchEnd = (e: TouchEvent): void => {
                for (let i = 0; i < e.changedTouches.length; i++) {
                    prevTouches.delete(e.changedTouches[i].identifier)
                }
                lastPinchDist = 0
            }

            const canvas = G.app.canvas
            canvas.addEventListener('touchstart', onTouchStart, { passive: false })
            canvas.addEventListener('touchmove', onTouchMove, { passive: false })
            canvas.addEventListener('touchend', onTouchEnd)
            canvas.addEventListener('touchcancel', onTouchEnd)
            this.on('destroyed', () => {
                canvas.removeEventListener('touchstart', onTouchStart)
                canvas.removeEventListener('touchmove', onTouchMove)
                canvas.removeEventListener('touchend', onTouchEnd)
                canvas.removeEventListener('touchcancel', onTouchEnd)
            })
        }

        // pointerdown delivers a Pixi FederatedPointerEvent; pressButton wants
        // the underlying DOM PointerEvent. Bind the handler once so that the
        // destroy-time removeEventListener actually matches (a fresh .bind()
        // would create a new function that never removes the added listener).
        const onPointerDown = (e: FederatedPointerEvent): void =>
            G.actions.pressButton(e.nativeEvent as PointerEvent)
        this.addEventListener('pointerdown', onPointerDown)
        this.on('destroyed', () => {
            this.removeEventListener('pointerdown', onPointerDown)
            G.actions.releaseAll()
            /*
                Detach only. The entities outlive this container (a blueprint
                swap never destroys the outgoing one's entities, see
                EntityContainer) and the overlay is already gone, so there are
                no boxes left to hide - only listeners left to unhook.
            */
            for (const detach of this.selectionListeners.values()) {
                detach()
            }
            this.selectionListeners.clear()
            this.selectedEntities.clear()
        })
    }

    public get entityForCopyData(): Entity | undefined {
        return this._entityForCopyData
    }

    public copyEntitySettings(): boolean {
        if (this.mode === EditorMode.EDIT) {
            // Store reference to source entity
            this._entityForCopyData = this.hovered.entity
            this.updateCopyCursorBox()
            return true
        }
        return false
    }

    /*
        Arrow property: registered on gridData for the duration of a paste drag
        and removed again, so it needs one identity across the on/off pair.
    */
    public readonly pasteEntitySettings = (): boolean => {
        if (this._entityForCopyData && this.mode === EditorMode.EDIT) {
            // Hand over reference of source entity to target entity for pasting data
            this.hovered.entity.pasteSettings(this._entityForCopyData)
            return true
        }
        return false
    }

    public getViewportScale(): number {
        return this.viewport.getCurrentScale()
    }

    /**
     * Whether what is drawn matches the viewport that decides where things are.
     *
     * These two can only ever disagree for the moment between a viewport change
     * and the next render frame, because `update()` writes this container's
     * position and scale and does so **only when it was dirty**. That gate is
     * the reason `Viewport.getTransform` rebuilds the matrix without clearing
     * the flag (issue #144): clearing it there answers a fresh transform to the
     * caller and then skips this write, so the model is centred and the pixels
     * are not.
     *
     * Exists because nothing else can see that. `toScreen` and `toWorld` both
     * read the transform, so they would agree with each other and with every
     * hover while the blueprint was drawn somewhere else entirely - only a
     * screenshot would show it. Used by
     * `tests/viewport-transform-freshness.spec.ts`.
     */
    public get viewportRenderedInSync(): boolean {
        const t = this.viewport.getTransform()
        return this.x === t.tx && this.y === t.ty && this.scale.x === t.a && this.scale.y === t.d
    }

    /** screen to world */
    public toWorld(x: number, y: number): [number, number] {
        const t = this.viewport.getTransform()
        return [(x - t.tx) / t.a, (y - t.ty) / t.d]
    }

    /**
     * world to screen, the exact inverse of toWorld.
     *
     * Only tests use this so far - it is what lets a spec put the pointer on a
     * chosen entity, which every EDIT mode transition needs (issue #44). The
     * pair is kept adjacent deliberately: a change to the viewport transform
     * that updates one and not the other is a silent break, since nothing in
     * the app itself round-trips them.
     */
    public toScreen(x: number, y: number): [number, number] {
        const t = this.viewport.getTransform()
        return [x * t.a + t.tx, y * t.d + t.ty]
    }

    public get mode(): EditorMode {
        return this._mode
    }

    private setMode(mode: EditorMode): void {
        this._mode = mode
        this.emit('mode', mode)
    }

    public rotate(ccw: boolean): void {
        if (this.mode === EditorMode.EDIT) {
            this.hovered.entity.rotate(ccw, true)
        } else if (this.mode === EditorMode.PAINT) {
            if (this.painting.canFlipOrRotateByCopying()) {
                const copies = this.painting.rotatedEntities(ccw)
                this.painting.destroy()
                this.spawnPaintContainer(copies, 0)
            } else {
                this.painting.rotate(ccw)
            }
        }
    }

    public flip(vertical: boolean): void {
        if (
            (this.mode === EditorMode.NONE || this.mode === EditorMode.EDIT) &&
            this.selectedEntities.size !== 0
        ) {
            this.mirrorSelection(vertical)
            return
        }
        if (this.mode === EditorMode.PAINT && this.painting.canFlipOrRotateByCopying()) {
            try {
                const copies = this.painting.flippedEntities(vertical)
                this.painting.destroy()
                this.spawnPaintContainer(copies, 0)
            } catch (e) {
                if (e instanceof IllegalFlipError) {
                    G.logger({ text: e.message, type: 'warning' })
                } else {
                    throw e
                }
            }
        }
    }

    public pipette(): void {
        /*
            Mid-drag, Q means "put it back," same as right-click and Escape -
            not "pipette whatever happens to be under the pointer," which
            EDIT/PAINT below never see anyway since the mode is MOVE, and not
            "clear the selection," which would leave the drag's own click-vs-
            drag bookkeeping to run anyway: a stationary release after Q would
            still open the pressed entity's editor (issue #389).
        */
        if (this.mode === EditorMode.MOVE) {
            this.exitMoveMode(true)
            return
        }
        if (this.mode === EditorMode.EDIT) {
            const entity = this.hovered.entity
            const itemName = Entity.getItemName(entity.name)
            if (itemName !== undefined) {
                const direction =
                    entity.effectiveDirectionType === 'output'
                        ? (entity.direction + 8) % 16
                        : entity.direction
                this.spawnPaintContainer(itemName, direction, entity.quality)
            }
        } else if (this.mode === EditorMode.PAINT) {
            this.painting.destroy()
        } else if (this.mode === EditorMode.NONE) {
            /*
                Nothing hovered and nothing carried: Q is a second way to
                clear a settled selection, alongside Escape. Scoped to NONE
                rather than unconditional - pipetting an entity that is not
                selected (the EDIT branch above) must not wipe an unrelated
                active selection as a side effect, which every other caller of
                spawnPaintContainer (the quickbar, Ctrl+V) already leaves
                alone (issue #389).
            */
            this.clearSelection()
        }
        this.exitCopyMode(true)
        this.exitDeleteMode(true)
        this.exitSelectMode(true)
    }

    public moveEntity(offset: IPoint) {
        if (this.mode === EditorMode.EDIT) {
            this.hovered.entity.moveBy(offset)
        }
    }

    /**
     * The rectangle-drag mechanics COPY, DELETE and SELECT all share: track a
     * marquee from the press tile to wherever the pointer goes, recomputing
     * which entities it covers on every tile crossed and handing the fresh
     * list to `onChange` - which owns storing it (each mode keeps its own
     * field) and applying whatever per-entity visual that mode uses. The
     * visual step stays the caller's rather than becoming a parameter: copy
     * and delete use `EntityContainer.cursorBox`, SELECT uses
     * `OverlayContainer.showSelectionHighlight` on a separate map so hovering
     * a selected entity does not clobber its box, and those are not close
     * enough to share one call shape (issue #390).
     *
     * Returns the function that undoes this - unregisters the listener and
     * hides the rectangle - which the matching `exit*Mode` calls once.
     */
    private trackMarquee(color: number, onChange: (entities: Entity[]) => void): () => void {
        this.overlayContainer.showSelectionArea(color)

        const startPos = { x: this.gridData.x32, y: this.gridData.y32 }
        const updateFn = (endX: number, endY: number): void => {
            const X = Math.min(startPos.x, endX)
            const Y = Math.min(startPos.y, endY)
            const W = Math.abs(endX - startPos.x) + 1
            const H = Math.abs(endY - startPos.y) + 1

            const entities = this.bp.entityPositionGrid.getEntitiesInArea({
                x: X + W / 2,
                y: Y + H / 2,
                w: W,
                h: H,
            })
            this.overlayContainer.setSelectionCount(entities.length)
            onChange(entities)
        }
        updateFn(startPos.x, startPos.y)
        this.gridData.on('update32', updateFn, this)

        return () => {
            this.overlayContainer.hideSelectionArea()
            this.gridData.off('update32', updateFn, this)
        }
    }

    public enterCopyMode(): boolean {
        if (this.mode === EditorMode.COPY) return false
        if (this.mode === EditorMode.PAINT) this.painting.destroy()

        this.updateHoverContainer(true)
        this.setMode(EditorMode.COPY)

        this.copyMarqueeStop = this.trackMarquee(0x00d400, entities => {
            for (const e of this.copyModeEntities) {
                EntityContainer.containerOf(e.entityNumber).cursorBox = undefined
            }
            this.copyModeEntities = entities
            for (const e of this.copyModeEntities) {
                EntityContainer.containerOf(e.entityNumber).cursorBox = 'copy'
            }
        })

        return true
    }

    public exitCopyMode(cancel = false): void {
        if (this.mode !== EditorMode.COPY) return

        this.copyMarqueeStop?.()
        this.copyMarqueeStop = undefined

        this.setMode(EditorMode.NONE)
        this.updateHoverContainer()

        if (!cancel && this.copyModeEntities.length !== 0) {
            this.spawnPaintContainer(this.copyModeEntities)
        }
        for (const e of this.copyModeEntities) {
            EntityContainer.containerOf(e.entityNumber).cursorBox = undefined
        }
        this.copyModeEntities = []
    }

    public enterDeleteMode(): boolean {
        if (this.mode === EditorMode.DELETE) return false
        if (this.mode === EditorMode.PAINT) this.painting.destroy()

        this.updateHoverContainer(true)
        this.setMode(EditorMode.DELETE)

        this.deleteMarqueeStop = this.trackMarquee(0xff3200, entities => {
            for (const e of this.deleteModeEntities) {
                EntityContainer.containerOf(e.entityNumber).cursorBox = undefined
            }
            this.deleteModeEntities = entities
            for (const e of this.deleteModeEntities) {
                EntityContainer.containerOf(e.entityNumber).cursorBox = 'not_allowed'
            }
        })

        return true
    }

    public exitDeleteMode(cancel = false): void {
        if (this.mode !== EditorMode.DELETE) return

        this.deleteMarqueeStop?.()
        this.deleteMarqueeStop = undefined

        this.setMode(EditorMode.NONE)
        this.updateHoverContainer()

        if (cancel) {
            for (const e of this.deleteModeEntities) {
                EntityContainer.containerOf(e.entityNumber).cursorBox = undefined
            }
        } else {
            this.bp.removeEntities(this.deleteModeEntities)
        }

        this.deleteModeEntities = []
    }

    // Persistent selection --------------------------------------------------

    /** The selection's entity numbers, for tests/persistent-selection.spec.ts. */
    public get selectedEntityNumbers(): number[] {
        return [...this.selectedEntities].map(e => e.entityNumber)
    }

    /** Whether the entity-info overlay is showing. See tests/persistent-selection.spec.ts. */
    public get infoOverlayVisible(): boolean {
        return this.overlayContainer.entityInfoVisible
    }

    /** Which undergrounds alt mode marks as unpaired. See tests/unpaired-underground-markers.spec.ts. */
    public get unpairedUndergroundMarkers(): number[] {
        return this.overlayContainer.unpairedMarkerEntities
    }

    /** How many underground lines are drawn. See tests/paste-underground-line.spec.ts. */
    public get undergroundLineCount(): number {
        return this.overlayContainer.undergroundLineCount
    }

    /** Whether an entity's selection box is drawn as blocked. See tests/persistent-selection.spec.ts. */
    public selectionHighlightBlocked(entityNumber: number): boolean {
        return this.overlayContainer.selectionHighlightBlocked(entityNumber)
    }

    /**
     * What Escape does on the canvas, innermost state first: a drag in progress
     * is put back, a rectangle being swept is dropped, and only then does a
     * settled selection clear. False when there was nothing of the kind to do.
     */
    public escape(): boolean {
        if (this.mode === EditorMode.MOVE) {
            this.exitMoveMode(true)
            return true
        }
        if (this.mode === EditorMode.SELECT) {
            this.exitSelectMode(true)
            return true
        }
        if (this.selectedEntities.size !== 0) {
            this.clearSelection()
            return true
        }
        return false
    }

    public clearSelection(): void {
        // Deleting the current member mid-iteration is safe for a Set.
        for (const entity of this.selectedEntities) {
            this.deselect(entity)
        }
    }

    private select(entity: Entity): void {
        if (this.selectedEntities.has(entity)) return
        this.selectedEntities.add(entity)

        const n = entity.entityNumber
        const redrawBox = (): void => {
            this.overlayContainer.showSelectionHighlight(
                n,
                EntityContainer.containerOf(n).position,
                entity.size
            )
        }
        const onDestroy = (): void => this.deselect(entity)
        redrawBox()
        entity.on('position', redrawBox)
        // a rotation can change the footprint the box has to fit
        entity.on('direction', redrawBox)
        entity.on('destroy', onDestroy)
        this.selectionListeners.set(entity, () => {
            entity.off('position', redrawBox)
            entity.off('direction', redrawBox)
            entity.off('destroy', onDestroy)
        })
    }

    private deselect(entity: Entity): void {
        const detach = this.selectionListeners.get(entity)
        if (detach === undefined) return
        detach()
        this.selectionListeners.delete(entity)
        this.selectedEntities.delete(entity)
        this.overlayContainer.hideSelectionHighlight(entity.entityNumber)
        /*
            A drag in progress holds its own copy of the selection, taken at the
            press. Undo is not gated on mode, so it can destroy a member while
            that copy is live - and the copy would then name an entity with no
            container, which throws on the next pointer move and again on the
            release, before exitMoveMode ever reaches setMode(NONE). Every way
            out of the selection comes through here, so this is where the copy
            is kept honest.
        */
        if (this.moveDrag !== undefined) {
            /*
                exitMoveMode puts sprites back through drag.entities, so one
                leaving the drag here has to be put back now or it stays drawn
                where the drag left it. Q mid-drag is the path: pipette clears
                the selection while the drag is live. `mappings.get` rather than
                `containerOf`, because on the destroy path the container is
                already gone.
            */
            if (this.moveDrag.entities.includes(entity)) {
                EntityContainer.mappings.get(entity.entityNumber)?.setDragOffset({ x: 0, y: 0 })
            }
            this.moveDrag.entities = this.moveDrag.entities.filter(e => e !== entity)
        }
    }

    /**
     * Alt+Left-drag: the copy-mode marquee, except that on release the swept
     * entities *stay* selected instead of being handed to a paint container.
     * The box each one gets while the rectangle covers it is the persistent
     * one, so nothing changes visually on release - it simply stops being
     * cleared. A new sweep replaces the previous selection outright.
     */
    public enterSelectMode(): boolean {
        if (this.mode === EditorMode.SELECT) return false
        if (this.mode === EditorMode.PAINT) this.painting.destroy()

        this.clearSelection()
        this.updateHoverContainer(true)
        this.setMode(EditorMode.SELECT)

        this.selectMarqueeStop = this.trackMarquee(SELECT_AREA_COLOR, entities => {
            for (const e of this.selectModeEntities) {
                this.overlayContainer.hideSelectionHighlight(e.entityNumber)
            }
            this.selectModeEntities = entities
            for (const e of this.selectModeEntities) {
                this.overlayContainer.showSelectionHighlight(
                    e.entityNumber,
                    EntityContainer.containerOf(e.entityNumber).position,
                    e.size
                )
            }
        })

        return true
    }

    public exitSelectMode(cancel = false): void {
        if (this.mode !== EditorMode.SELECT) return

        this.selectMarqueeStop?.()
        this.selectMarqueeStop = undefined

        this.setMode(EditorMode.NONE)
        this.updateHoverContainer()

        for (const e of this.selectModeEntities) {
            // Undo can destroy a swept entity without another pointer update.
            if (cancel || !EntityContainer.mappings.has(e.entityNumber)) {
                this.overlayContainer.hideSelectionHighlight(e.entityNumber)
            } else {
                this.select(e)
            }
        }
        this.selectModeEntities = []
    }

    /**
     * Picks the selection up, if a plain Left press landed on one of its
     * members; false - and nothing done - otherwise, so `panStart` carries on
     * to pan exactly as it did before selections existed. A press on the
     * background or on an entity that is not selected is therefore still a pan.
     *
     * Nothing is written to the model from here until `exitMoveMode` commits:
     * the drag previews by displacing the real sprites (`EntityContainer.
     * setDragOffset`) and the selection boxes, and a cancel just puts them
     * back. That is what makes cancelling a true no-op and a completed move a
     * single undo step, and why the selection is not handed to a paint
     * container the way a copy-mode sweep is: that route rebuilds entities,
     * so a cancel would have to put them back and a move would be a delete
     * and a paste in the history.
     */
    private enterMoveMode(): boolean {
        if (this.mode !== EditorMode.NONE && this.mode !== EditorMode.EDIT) return false
        if (this.selectedEntities.size === 0) return false

        const pressed = this.bp.entityPositionGrid.getEntityAtPosition({
            x: this.gridData.x32,
            y: this.gridData.y32,
        })
        if (pressed === undefined || !this.selectedEntities.has(pressed)) return false

        this.updateHoverContainer(true)
        this.setMode(EditorMode.MOVE)
        this.cursor = 'grabbing'

        const start = { x: this.gridData.x32, y: this.gridData.y32 }
        this.moveDrag = {
            entities: [...this.selectedEntities],
            pressed,
            delta: { x: 0, y: 0 },
            moved: false,
        }
        this.moveDragUpdateFn = (endX: number, endY: number) =>
            this.previewMove({ x: endX - start.x, y: endY - start.y })
        this.gridData.on('update32', this.moveDragUpdateFn, this)

        return true
    }

    private previewMove(delta: IPoint): void {
        const drag = this.moveDrag
        if (drag === undefined) return

        drag.delta = delta
        drag.moved = drag.moved || delta.x !== 0 || delta.y !== 0

        const blocked = !this.canRelocateGroup(this.translationsOf(drag.entities, delta))
        const px = { x: delta.x * 32, y: delta.y * 32 }
        for (const e of drag.entities) {
            const container = EntityContainer.containerOf(e.entityNumber)
            container.setDragOffset(px)
            this.overlayContainer.moveSelectionHighlight(e.entityNumber, {
                x: container.position.x + px.x,
                y: container.position.y + px.y,
            })
            this.overlayContainer.setSelectionHighlightBlocked(e.entityNumber, blocked)
        }
    }

    /**
     * Drops the selection where the drag left it, or on `cancel` where it was.
     *
     * A press that never crossed a tile boundary is a click, not a drag, and a
     * click on an entity opens its editor everywhere else on the canvas - so
     * it does here too, rather than the selection making its members
     * un-openable. `openEntityGUI` never saw the press (`panStart` consumed
     * it), which is why this calls `openEditor` itself.
     */
    public exitMoveMode(cancel = false): void {
        if (this.mode !== EditorMode.MOVE) return
        const drag = this.moveDrag
        this.moveDrag = undefined
        if (this.moveDragUpdateFn !== undefined) {
            this.gridData.off('update32', this.moveDragUpdateFn, this)
            this.moveDragUpdateFn = undefined
        }
        if (drag === undefined) throw new Error('MOVE mode with no drag in progress')

        for (const e of drag.entities) {
            const container = EntityContainer.containerOf(e.entityNumber)
            container.setDragOffset({ x: 0, y: 0 })
            this.overlayContainer.moveSelectionHighlight(e.entityNumber, container.position)
            this.overlayContainer.setSelectionHighlightBlocked(e.entityNumber, false)
        }

        this.setMode(EditorMode.NONE)
        this.cursor = undefined
        this.updateHoverContainer()

        if (cancel) return
        if (!drag.moved) {
            // updateHoverContainer just re-hovered whatever is under the pointer
            if (this.hoverContainer?.entity === drag.pressed) {
                this.openEditor()
            }
            return
        }

        const targets = this.translationsOf(drag.entities, drag.delta)
        if (!this.canRelocateGroup(targets)) return
        this.bp.history.transaction('Move selection', () => {
            this.withDeferredSort(() => {
                for (const { entity, position } of targets) {
                    entity.relocate(position)
                }
            })
        })
    }

    private translationsOf(entities: readonly Entity[], delta: IPoint): GroupRelocation[] {
        return entities.map(entity => ({
            entity,
            position: { x: entity.position.x + delta.x, y: entity.position.y + delta.y },
            direction: entity.direction,
            orientation: entity.orientation,
        }))
    }

    /**
     * Whether the group fits its targets and every wire that reaches now still
     * reaches afterwards - the two checks `Entity.position`'s setter makes for
     * one entity, made for the group at once so members do not block each
     * other. The wire rule is the setter's exactly: a wire that already does
     * not reach is not a reason to refuse, only one this move would break.
     */
    private canRelocateGroup(targets: readonly GroupRelocation[]): boolean {
        if (!this.bp.entityPositionGrid.canGroupRelocate(targets)) return false
        if (!this.limitWireReach) return true

        const destination = new Map(targets.map(t => [t.entity, t.position]))
        return targets.every(({ entity, position }) =>
            this.bp.wireConnections.getEntityConnections(entity.entityNumber).every(c => {
                const otherNumber =
                    c.cps[0].entityNumber === entity.entityNumber
                        ? c.cps[1].entityNumber
                        : c.cps[0].entityNumber
                const other = this.bp.entities.get(otherNumber)
                if (other === undefined) return true
                if (!WireConnections.reaches(entity, other)) return true
                return WireConnections.reaches(
                    entity,
                    other,
                    position,
                    destination.get(other) ?? other.position
                )
            })
        )
    }

    /**
     * Mirrors the selection in place about its own bounding box centre, in one
     * undo step.
     *
     * The per-entity maths - the direction constraint, the splitter priority
     * swap, the refusal for train stops and rail signals - already lives in
     * `Entity.getFlippedCopy`, which flips about (0, 0) and hands back a
     * detached copy because its only other caller (PaintBlueprintContainer)
     * holds a group already re-centred on the origin. So each member is fed
     * through it as a throwaway re-centred on this selection's centre, and
     * what comes back is applied to the live entity through its own setters.
     * The bounding box's edges are whole tiles, so the centre is a whole or
     * half tile and `2 * centre - position` keeps every member on the parity
     * its footprint needs.
     */
    private mirrorSelection(vertical: boolean): void {
        const entities = [...this.selectedEntities]

        let minX = Infinity
        let minY = Infinity
        let maxX = -Infinity
        let maxY = -Infinity
        for (const e of entities) {
            minX = Math.min(minX, e.position.x - e.size.x / 2)
            minY = Math.min(minY, e.position.y - e.size.y / 2)
            maxX = Math.max(maxX, e.position.x + e.size.x / 2)
            maxY = Math.max(maxY, e.position.y + e.size.y / 2)
        }
        const centre = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 }

        let flipped: { entity: Entity; copy: Entity }[]
        try {
            flipped = entities.map(entity => ({
                entity,
                copy: new Entity(
                    {
                        ...entity.rawEntity,
                        position: {
                            x: entity.position.x - centre.x,
                            y: entity.position.y - centre.y,
                        },
                    },
                    this.bp
                ).getFlippedCopy(vertical),
            }))
        } catch (e) {
            if (e instanceof IllegalFlipError) {
                G.logger({ text: e.message, type: 'warning' })
                return
            }
            throw e
        }

        const targets: GroupRelocation[] = flipped.map(({ entity, copy }) => ({
            entity,
            position: { x: copy.position.x + centre.x, y: copy.position.y + centre.y },
            direction: copy.rawEntity.direction ?? 0,
            orientation: copy.orientation,
        }))
        if (!this.canRelocateGroup(targets)) {
            G.logger({ text: 'The mirrored selection does not fit.', type: 'warning' })
            return
        }

        this.bp.history.transaction(
            vertical ? 'Mirror selection vertically' : 'Mirror selection horizontally',
            () => {
                this.withDeferredSort(() => {
                    for (let i = 0; i < flipped.length; i++) {
                        const { entity, copy } = flipped[i]
                        // position and heading together: the grid needs both (see relocate)
                        entity.relocate(
                            targets[i].position,
                            targets[i].direction,
                            targets[i].orientation
                        )
                        entity.splitterInputPriority = copy.splitterInputPriority
                        entity.splitterOutputPriority = copy.splitterOutputPriority
                        entity.mirror = copy.mirror
                    }
                })
            }
        )
    }

    /** Turns the whole blueprint, or says why the game would not. */
    public turnBlueprint(turn: Turn): void {
        if (this.mode === EditorMode.MOVE || this.mode === EditorMode.SELECT) return
        try {
            this.bp.turn(turn)
        } catch (e) {
            if (!(e instanceof IllegalFlipError)) throw e
            G.logger({ text: `Not turned, as in the game: ${e.message}.`, type: 'warning' })
        }
    }

    /** Shows what `other` showed, for a container that redraws its blueprint. */
    public takeViewFrom(other: BlueprintContainer): void {
        this.viewport = other.viewport
        this.gridData.takePointerFrom(other.gridData)
        // Marks the view as changed, so this container takes its position and scale.
        this.viewport.translateBy(0, 0)
        if (this.overlayContainer.entityInfoVisible !== other.overlayContainer.entityInfoVisible) {
            this.overlayContainer.toggleEntityInfoVisibility()
        }
    }

    /** Moves the view by a distance in tiles, so that what moved stays in place on the screen. */
    public follow(moved: IPoint): void {
        const scale = this.viewport.getCurrentScale() * 32
        this.viewport.translateBy(-moved.x * scale, -moved.y * scale)
        // Asked for here, since a pointer on tile (0, 0) has not left the tile this started on.
        this.gridData.recalculate()
        this.updateHoverContainer()
    }

    /**
     * One discrete step of the measured zoom ladder (#206), landing on a rung.
     *
     * The old flat `zoomFactor = 0.1` fed `zoomBy`, whose effective multiplier
     * is `1 + delta` - so zooming in was x1.1 and out x0.9, and those are not
     * inverses: one notch each way left the view 1% further out than it started,
     * with nothing to snap back to.
     *
     * The wheel does **not** come through here any more - it moves continuously
     * along the same curve, because quantising every trackpad event to a whole
     * rung is what made scrolling feel chunky. This is the stepped entry point,
     * which is what a zoom-in/zoom-out command wants; the game has exactly those
     * two keybinds (`zoom-in`/`zoom-out` in its own locale) and this editor has
     * none bound yet.
     *
     * The next scale is read **before** the scale centre is moved, so the rung
     * is computed from the scale actually in effect.
     */
    public zoom(zoomIn = true): void {
        const next = stepZoom(this.viewport.getCurrentScale(), zoomIn ? 1 : -1)
        this.viewport.setScaleCenter(this.gridData.x, this.gridData.y)
        this.viewport.setCurrentScale(next)
    }

    private get isPointerInside(): boolean {
        const boundary = new EventBoundary(G.app.stage)
        const container = boundary.hitTest(this.gridData.x, this.gridData.y)
        return container === this
    }

    private updateHoverContainer(forceRemove = false): void {
        const removeHoverContainer = (): void => {
            this.hovered.pointerOutEventHandler()
            this.hoverContainer = undefined
            this.setMode(EditorMode.NONE)
            this.cursor = 'inherit'
            this.updateCopyCursorBox()
        }

        if (forceRemove || !this.isPointerInside) {
            if (this.hoverContainer) {
                removeHoverContainer()
            }
            return
        }

        if (!this.bp) return

        const entity = this.bp.entityPositionGrid.getEntityAtPosition({
            x: this.gridData.x32,
            y: this.gridData.y32,
        })
        const eC = entity ? EntityContainer.mappings.get(entity.entityNumber) : undefined

        if (eC && this.hoverContainer === eC) return

        if (this.mode === EditorMode.EDIT) {
            removeHoverContainer()
        }

        if (eC && this.mode === EditorMode.NONE) {
            this.hoverContainer = eC
            this.setMode(EditorMode.EDIT)
            this.cursor = 'pointer'
            eC.pointerOverEventHandler()
            this.updateCopyCursorBox()
        }
    }

    private updateCopyCursorBox(): void {
        this.overlayContainer.updateCopyCursorBox(!this.copySettingsActive)
    }

    public get moveSpeed(): number {
        return BlueprintContainer._moveSpeed
    }

    public set moveSpeed(speed: number) {
        BlueprintContainer._moveSpeed = speed
    }

    public get gridColor(): number {
        return BlueprintContainer._gridColor
    }

    public set gridColor(color: number) {
        BlueprintContainer._gridColor = color
        this.grid.tint = color
    }

    public get gridPattern(): GridPattern {
        return BlueprintContainer._gridPattern
    }

    public set gridPattern(pattern: GridPattern) {
        BlueprintContainer._gridPattern = pattern

        const index = this.getChildIndex(this.grid)
        const old = this.grid
        this.grid = this.generateGrid()
        this.addChildAt(this.grid, index)
        old.destroy()
    }

    public get limitWireReach(): boolean {
        return BlueprintContainer._limitWireReach
    }

    public set limitWireReach(limit: boolean) {
        BlueprintContainer._limitWireReach = limit
    }

    /** What `getPicture` renders at when not told otherwise - 1 is 32 px per tile. */
    public get pictureResolution(): number {
        return BlueprintContainer._pictureResolution
    }

    public set pictureResolution(resolution: number) {
        BlueprintContainer._pictureResolution = resolution
    }

    private generateGrid(pattern = this.gridPattern): TilingSprite {
        const gridGraphics =
            pattern === 'checker'
                ? new Graphics()
                      .rect(0, 0, 32, 32)
                      .rect(32, 32, 32, 32)
                      .fill(0x808080)
                      .rect(0, 32, 32, 32)
                      .rect(32, 0, 32, 32)
                      .fill(0xffffff)
                : new Graphics().rect(0, 0, 32, 32).fill(0x808080).rect(1, 1, 31, 31).fill(0xffffff)

        const renderTexture = RenderTexture.create({
            width: gridGraphics.width,
            height: gridGraphics.height,
            autoGenerateMipmaps: true,
        })

        G.app.renderer.render({ container: gridGraphics, target: renderTexture })
        renderTexture.source.updateMipmaps()

        const grid = new TilingSprite({
            texture: renderTexture,
            width: this.size.x,
            height: this.size.y,
        })
        grid.anchor.set(this.anchor.x, this.anchor.y)

        grid.tint = this.gridColor

        return grid
    }

    private generateChunkGrid(chunkOffset: number): TilingSprite {
        const W = 32 * 32
        const H = 32 * 32
        const gridGraphics = new Graphics()
            .moveTo(0, 0)
            .lineTo(W, 0)
            .lineTo(W, H)
            .lineTo(0, H)
            .lineTo(0, 0)
            .stroke({ width: 2, color: 0x000000 })

        const renderTexture = RenderTexture.create({
            width: W,
            height: H,
            autoGenerateMipmaps: true,
        })

        G.app.renderer.render({ container: gridGraphics, target: renderTexture })
        renderTexture.source.updateMipmaps()

        // Add one more chunk to the size because of the offset
        const grid = new TilingSprite({
            texture: renderTexture,
            width: this.size.x + W,
            height: this.size.y + H,
        })
        // Offset chunk grid
        grid.position.set(chunkOffset * 32, chunkOffset * 32)
        grid.anchor.set(this.anchor.x, this.anchor.y)

        return grid
    }

    public initBP(): void {
        // Render Bp
        for (const [, e] of this.bp.entities) {
            new EntityContainer(e, false)
        }
        for (const [, t] of this.bp.tiles) {
            new TileContainer(t)
        }

        const onCreateEntity = (entity: Entity): void => {
            new EntityContainer(entity)
            this.updateHoverContainer()
        }
        const onRemoveEntity = (): void => {
            this.updateHoverContainer()
        }
        const onCreateTile = (tile: Tile): TileContainer => new TileContainer(tile)

        this.bp.on('create-entity', onCreateEntity)
        this.bp.on('remove-entity', onRemoveEntity)
        this.bp.on('create-tile', onCreateTile)
        // the alt-mode underground markers wait for a whole edit to land (#344)
        const offSettled = this.bp.history.onSettled(() => EntityContainer.flushUnpairedChecks())

        const onConnectionCreated = (hash: string, connection: IConnection): void => {
            this.wiresContainer.connect(hash, connection)
        }
        const onConnectionRemoved = (hash: string, connection: IConnection): void => {
            this.wiresContainer.disconnect(hash, connection)
        }
        this.bp.wireConnections.on('create', onConnectionCreated)
        this.bp.wireConnections.on('remove', onConnectionRemoved)
        this.bp.wireConnections.forEach((connection, hash) =>
            this.wiresContainer.add(hash, connection)
        )

        this.on('destroyed', () => {
            this.bp.off('create-entity', onCreateEntity)
            this.bp.off('remove-entity', onRemoveEntity)
            this.bp.off('create-tile', onCreateTile)
            offSettled()

            this.bp.wireConnections.off('create', onConnectionCreated)
            this.bp.wireConnections.off('remove', onConnectionRemoved)
        })

        this.sortEntities()
        this.centerViewport()
    }

    public destroy(): void {
        // Taken off together, since one at a time searches the whole list for each.
        for (const sprite of this.entitySprites.removeChildren()) sprite.destroy()
        super.destroy({ children: true })
    }

    public addEntitySprites(entitySprites: EntitySprite[], sort = true): void {
        if (entitySprites.length === 0) return
        this.entitySprites.addChild(...entitySprites)
        if (sort) {
            this.sortEntities()
        }
    }

    /**
     * How many tile sprites are currently drawn. One per tile of the loaded
     * blueprint, unless a tile had nothing to draw with - see
     * TileContainer.generateSprite.
     */
    public get tileSpriteCount(): number {
        return this.tileSprites.children.length
    }

    public addTileSprites(tileSprites: EntitySprite[]): void {
        if (tileSprites.length === 0) return
        this.tileSprites.addChild(...tileSprites)
    }

    private sortEntities(): void {
        this.entitySprites.children.sort(EntitySprite.compareFn)
    }

    /**
     * True while a bulk operation is deliberately holding off the per-entity
     * resort `EntityContainer`'s position/direction-change handlers would
     * otherwise trigger on every single member - read by those handlers
     * (`sort = !G.BPC.sortDeferred`), the same way `initBP` builds every
     * `EntityContainer` with `sort = false` and sorts once at the end instead
     * of once per entity (issue #390).
     */
    private deferringSort = false

    public get sortDeferred(): boolean {
        return this.deferringSort
    }

    /**
     * Runs `fn` with the per-entity resort above suppressed, then sorts once
     * at the end - `exitMoveMode` and `mirrorSelection` wrap their commit
     * loops in this so relocating N entities costs one sort of the whole
     * blueprint rather than N.
     */
    public withDeferredSort(fn: () => void): void {
        if (this.deferringSort) {
            // Already inside an outer deferral - let it own the eventual sort.
            fn()
            return
        }
        this.deferringSort = true
        try {
            fn()
        } finally {
            this.deferringSort = false
            this.sortEntities()
        }
    }

    public transparentEntities(bool = true): void {
        const alpha = bool ? 0.5 : 1
        this.entitySprites.alpha = alpha
        this.wiresContainer.alpha = alpha
        this.overlayContainer.alpha = alpha
    }

    public centerViewport(): void {
        const bounds = this.bp.isEmpty()
            ? new Rectangle(-16 * 32, -16 * 32, 32 * 32, 32 * 32)
            : this.getBlueprintBounds()

        this.viewport.centerViewPort(
            {
                x: bounds.width,
                y: bounds.height,
            },
            {
                x: (this.size.x - bounds.width) / 2 - bounds.x,
                y: (this.size.y - bounds.height) / 2 - bounds.y,
            }
        )
    }

    public getBlueprintBounds(): Rectangle {
        const rect = this.entitySprites
            .getLocalBounds()
            .rectangle.enlarge(this.tileSprites.getLocalBounds().rectangle)

        const X = Math.floor(rect.x / 32) * 32
        const Y = Math.floor(rect.y / 32) * 32
        const W = Math.ceil((rect.width + rect.x - X) / 32) * 32
        const H = Math.ceil((rect.height + rect.y - Y) / 32) * 32
        rect.x = X
        rect.y = Y
        rect.width = W
        rect.height = H

        return rect
    }

    /**
     * Rejects rather than resolving to nothing, on all three ways this can fail to
     * produce an image. The bare `return` this used to do on an empty blueprint
     * handed back `undefined` instead of a promise, so the caller's `.then` threw
     * before its `.catch` was attached - and the only caller already refuses to ask
     * for a picture of an empty blueprint, so that path was unreachable anyway.
     *
     * The background grids are hidden for the render, so everything outside the
     * blueprint's own sprites is transparent (#341). `resolution` is clamped to
     * what the GPU can hold, and to 8192 px a side past that - see
     * `clampPictureResolution` - so a large request comes back smaller rather
     * than failing, with a warning through `G.logger` naming the scale used.
     */
    public async getPicture(resolution = this.pictureResolution): Promise<Blob> {
        if (this.bp.isEmpty()) throw new Error('Cannot take a picture of an empty blueprint')

        const frame = this.getBlueprintBounds()
        const gridVisible = this.grid.visible
        const chunkGridVisible = this.chunkGrid.visible
        this.grid.visible = false
        this.chunkGrid.visible = false
        const used = clampPictureResolution(resolution, frame.width, frame.height, maxTextureSize())
        let texture: Texture
        try {
            texture = G.app.renderer.generateTexture({
                target: this,
                frame,
                resolution: used,
                textureSourceOptions: {
                    scaleMode: 'linear',
                },
            })
        } finally {
            this.grid.visible = gridVisible
            this.chunkGrid.visible = chunkGridVisible
        }

        let toBlob: (callback: (blob: Blob | null) => void) => void
        try {
            const canvas = G.app.renderer.extract.canvas(texture)
            // Held as a local because narrowing a property does not survive into
            // the closure below.
            const bound = canvas.toBlob?.bind(canvas)
            if (bound === undefined) throw new Error('Canvas cannot produce a blob')
            toBlob = bound
        } catch (error) {
            texture.destroy(true)
            throw error
        }

        const blob = await new Promise<Blob>((resolve, reject) => {
            toBlob(result => {
                texture.destroy(true)
                if (result === null) {
                    reject(new Error('Canvas failed to produce a blob'))
                } else {
                    resolve(result)
                }
            })
        })
        const notice = pictureScaleNotice(resolution, used)
        if (notice !== undefined) G.logger({ text: notice, type: 'warning' })
        return blob
    }

    /** `quality` is for placing one entity. Copied entities bring their own. */
    public spawnPaintContainer(
        itemNameOrEntities: string | Entity[],
        direction = 0,
        quality?: string
    ): void {
        if (this.mode === EditorMode.PAINT) {
            this.painting.destroy()
        }

        this.updateHoverContainer(true)
        this.setMode(EditorMode.PAINT)
        this.cursor = 'pointer'

        try {
            if (typeof itemNameOrEntities === 'string') {
                const itemData = FD.items[itemNameOrEntities]
                if (!itemData)
                    throw new UnplaceableItemError(`Item data not found: ${itemNameOrEntities}`)

                const wireResult =
                    ShortcutBar.Wires.includes(itemNameOrEntities) && itemNameOrEntities
                const tileResult = itemData.place_as_tile && itemData.place_as_tile.result
                const placeResult = itemData.place_result || tileResult || wireResult

                if (!placeResult)
                    throw new UnplaceableItemError(
                        `No place result for item: ${itemNameOrEntities}`
                    )

                if (wireResult) {
                    this.paintContainer = this.wirePaintSlot.addChild(
                        new PaintWireContainer(this, placeResult)
                    )
                } else if (tileResult) {
                    this.paintContainer = this.tilePaintSlot.addChild(
                        new PaintTileContainer(this, placeResult)
                    )
                } else {
                    this.paintContainer = this.entityPaintSlot.addChild(
                        new PaintEntityContainer(this, placeResult, direction, quality)
                    )
                }
            } else {
                this.paintContainer = this.entityPaintSlot.addChild(
                    new PaintBlueprintContainer(this, itemNameOrEntities)
                )
            }
        } catch (e) {
            console.error('Failed to create paint container:', e)
            /*
                Without this the failure was completely silent: the console line
                is not something a player sees, the mode drops straight back to
                NONE, and clicking the item simply did nothing. Upstream PR #274
                raised a toast here too, keyed off the message 'Not implemented!'
                - a string this fork never produces, so the branch is on
                UnplaceableItemError instead. That splits the two cases the way
                they actually differ: an item that places nothing at all, versus
                a placeable one whose paint preview could not be built (a missing
                sprite field, getDirName on a diagonal, an unhandled prototype
                shape).

                `warning` rather than `error`, because nothing is broken and the
                editor carries on. It also keeps this out of the persistent
                class: both of the website's `timeout: Infinity` toasts are
                `error`s that throw straight afterwards, and a mis-click must not
                leave behind an overlay the user has to dismiss by hand.
            */
            G.logger({
                text:
                    e instanceof UnplaceableItemError
                        ? 'Could not place this item.'
                        : 'This entity is not supported yet.',
                type: 'warning',
            })
            this.setMode(EditorMode.NONE)
            this.cursor = 'inherit'
            return
        }

        if (!this.isPointerInside) {
            this.painting.hide()
        }

        this.painting.on('destroyed', () => {
            this.paintContainer = undefined
            this.setMode(EditorMode.NONE)
            this.updateHoverContainer()
            this.cursor = 'inherit'
        })
    }
}
