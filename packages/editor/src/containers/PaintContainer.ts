import { ColorSource, Container, FederatedPointerEvent } from 'pixi.js'
import { IPoint } from '../types'
import G from '../common/globals'
import { Entity } from '../core/Entity'
import F from '../UI/controls/functions'
import { BlueprintContainer } from './BlueprintContainer'
import { EntitySprite } from './EntitySprite'

export class IllegalFlipError {
    public message: string
    public constructor(message: string) {
        this.message = message
    }
}

export enum Axis {
    X,
    Y,
}

export abstract class PaintContainer<Child extends Container = Container> extends Container<Child> {
    protected readonly bpc: BlueprintContainer
    private _name: string
    /** What gets placed has this quality. Undefined is normal, as in a blueprint. */
    protected readonly quality: string | undefined
    private icon: Container
    private _blocked = false
    private _posConstraint?: Axis
    private _children_tint: ColorSource

    protected constructor(bpc: BlueprintContainer, name: string, quality?: string) {
        super()
        this.bpc = bpc

        /*
            The two writes the `name` setter makes, done here instead. The setter
            destroys the previous icon before drawing the next, and its
            `this.icon?.destroy()` was optional only to survive this first call,
            when there was no previous icon. Same calls in the same order.
        */
        this._name = name
        this.quality = quality === 'normal' ? undefined : quality
        this.icon = F.CreateIconWithQuality(this.getItemName(), this.quality)
        G.UI.addPaintIcon(this.icon)

        this._children_tint = F.rgbToColorSource(0.4, 1, 0.4)

        // The sprites only: a quality badge has to keep its colour.
        this.on('childAdded', (s: Container) => {
            if (s instanceof EntitySprite) s.tint = this._children_tint
        })

        this.bpc.on('globalpointermove', this.updateIconPos, this)
        this.show()
    }

    protected attachUpdateOn1(): void {
        const onUpdate1 = (): void => {
            this.moveAtCursor()
        }
        this.bpc.gridData.on('update', onUpdate1)
        this.on('destroyed', () => {
            this.bpc.gridData.off('update', onUpdate1)
        })
    }

    protected attachUpdateOn16(): void {
        const onUpdate16 = (): void => {
            this.moveAtCursor()
        }
        this.bpc.gridData.on('update16', onUpdate16)
        this.on('destroyed', () => {
            this.bpc.gridData.off('update16', onUpdate16)
        })
    }

    public get name(): string {
        return this._name
    }

    protected set name(name: string) {
        this._name = name
        // Not `?.` any more: the constructor draws the first icon, so every call
        // that reaches here has one to replace.
        this.icon.destroy()
        this.icon = F.CreateIconWithQuality(this.getItemName(), this.quality)
        G.UI.addPaintIcon(this.icon)
    }

    protected get blocked(): boolean {
        return this._blocked
    }

    protected set blocked(value: boolean) {
        this._blocked = value
        this._children_tint = F.rgbToColorSource(
            this.blocked ? 1 : 0.4,
            this.blocked ? 0.4 : 1,
            0.4
        )
        for (const s of this.children) {
            if (s instanceof EntitySprite) s.tint = this._children_tint
        }
    }

    public hide(): void {
        this.visible = false
        this.icon.visible = true
    }

    public show(): void {
        this.visible = true
        this.icon.visible = false
    }

    public destroy(): void {
        this.bpc.off('globalpointermove', this.updateIconPos, this)
        this.icon.destroy()
        super.destroy()
    }

    protected getGridPosition(): IPoint {
        return {
            x: Math.round((this.x / 32) * 10) / 10,
            y: Math.round((this.y / 32) * 10) / 10,
        }
    }

    public setPosConstraint(axis?: Axis): void {
        this._posConstraint = axis
        this.moveAtCursor()
    }

    // Not optional: all four call sites pass a position, and every branch below
    // reads it. Unlike setNewPosition's `size`, where PaintWireContainer really
    // does omit it and the undefined arm is the one it takes.
    protected setPosition(position: IPoint): void {
        if (this._posConstraint === undefined) {
            this.position = position
        } else {
            if (this._posConstraint === Axis.X) {
                this.position.x = position.x
            } else {
                this.position.y = position.y
            }
        }
    }

    protected setNewPosition(size?: IPoint): void {
        const position = { x: 0, y: 0 }

        if (size === undefined) {
            position.x = this.bpc.gridData.x
        } else if (size.x % 2 === 0) {
            const npx = this.bpc.gridData.x16 * 16
            position.x = npx + (npx % 32 === 0 ? 0 : 16)
        } else {
            position.x = this.bpc.gridData.x32 * 32 + 16
        }

        if (size === undefined) {
            position.y = this.bpc.gridData.y
        } else if (size.y % 2 === 0) {
            const npy = this.bpc.gridData.y16 * 16
            position.y = npy + (npy % 32 === 0 ? 0 : 16)
        } else {
            position.y = this.bpc.gridData.y32 * 32 + 16
        }

        this.setPosition(position)
    }

    private readonly updateIconPos = (e: FederatedPointerEvent): void => {
        this.icon.position.set(e.globalX + 16, e.globalY + 16)
    }

    // override
    public abstract getItemName(): string

    // override
    public abstract rotate(ccw?: boolean): void

    /**
     * Whether rotating or flipping this container means replacing it with a
     * container of transformed copies, rather than transforming it in place.
     * This is the guard on the two below - `BlueprintContainer.rotate` and
     * `.flip` ask it first and call them only when it answers true.
     */
    // override
    public abstract canFlipOrRotateByCopying(): boolean

    /**
     * The copies to respawn with, valid only where `canFlipOrRotateByCopying()`
     * is true. The three containers that answer false throw instead of returning
     * anything, because there is no list that means "not applicable" - the
     * caller destroys this container before spawning whatever comes back, so an
     * empty array or undefined would take paint mode down with it.
     */
    // override
    public abstract rotatedEntities(ccw?: boolean): Entity[]

    /** As `rotatedEntities`, and guarded by the same predicate. */
    // override
    public abstract flippedEntities(vertical: boolean): Entity[]

    // override
    protected abstract redraw(): void

    // override
    public abstract moveAtCursor(): void

    // override
    public abstract removeContainerUnder(): void

    // override
    public abstract placeEntityContainer(): void
}
