import { Container, Graphics, RenderTexture, Sprite } from 'pixi.js'
import { Blueprint } from '../core/Blueprint'
import {
    IConnection,
    IConnectionPoint,
    IDrawableConnection,
    IEntityConnectionPoint,
    WireConnections,
} from '../core/WireConnections'
import U from '../core/geometry'
import { Entity } from '../core/Entity'
import { IPoint, WireColor } from '../types'
import { EntityContainer } from './EntityContainer'
import G from '../common/globals'

export class WiresContainer extends Container {
    private readonly bp: Blueprint
    private connectionToSprite = new Map<string, Sprite>()

    public constructor(bp: Blueprint) {
        super()
        this.bp = bp
    }

    private static createWire(
        p1: IPoint,
        p2: IPoint,
        color: WireColor,
        connectionsReach = true
    ): Sprite {
        const wire = new Graphics()

        const minX = Math.min(p1.x, p2.x)
        const minY = Math.min(p1.y, p2.y)
        const maxX = Math.max(p1.x, p2.x)
        const maxY = Math.max(p1.y, p2.y)
        const dX = maxX - minX
        const dY = maxY - minY

        const colorMap: Record<string, number> = {
            copper: 0xcf7c00,
            red: 0xc83718,
            green: 0x588c38,
        }

        wire.moveTo(0, 0)

        if (p1.x === p2.x) {
            wire.lineTo(dX, dY)
        } else {
            const d = Math.sqrt(dX * dX + dY * dY)
            const a = Math.atan2(dX, -dY)
            const height = Math.sin(a) * Math.min(1, d / 32 / 3) * 30

            const slope = dY / dX
            const uX = -dY / d
            const uY = dX / d

            const oX = dX / 5
            const oY = slope * oX
            const oX2 = (dX / 5) * 4
            const oY2 = slope * oX2

            const X = oX + height * uX
            const Y = oY + height * uY
            const X2 = oX2 + height * uX
            const Y2 = oY2 + height * uY

            wire.bezierCurveTo(X, Y, X2, Y2, dX, dY)
        }

        wire.stroke({
            width: 1.5,
            color: colorMap[color],
            alpha: connectionsReach ? 1 : 0.3,
        })

        const bounds = wire.bounds

        const renderTexture = RenderTexture.create({
            width: bounds.width,
            height: bounds.height,
            autoGenerateMipmaps: true,
            antialias: true,
            resolution: window.devicePixelRatio * 2,
        })

        G.app.renderer.render({ container: wire, target: renderTexture })
        renderTexture.source.updateMipmaps()

        wire.destroy()

        const s = new Sprite(renderTexture)

        s.position.set(minX + dX / 2, minY + dY / 2)
        s.pivot.set(dX / 2, dY / 2)

        if (!((p1.x < p2.x && p1.y < p2.y) || (p2.x < p1.x && p2.y < p1.y))) {
            s.scale.x = -1
        }

        return s
    }

    public connect(hash: string, connection: IConnection): void {
        this.add(hash, connection)
        this.updateConnectedEntities(connection)
    }

    public disconnect(hash: string, connection: IConnection): void {
        this.remove(hash)
        this.updateConnectedEntities(connection)
    }

    public add(hash: string, connection: IDrawableConnection): void {
        const sprite = this.getWireSprite(connection)
        this.addChild(sprite)
        this.connectionToSprite.set(hash, sprite)
    }

    public remove(hash: string): void {
        const sprite = this.connectionToSprite.get(hash)
        if (sprite) {
            sprite.destroy({ texture: true, textureSource: true })
            this.connectionToSprite.delete(hash)
        }
    }

    public update(entityNumber: number): void {
        const connections = this.bp.wireConnections.getEntityConnections(entityNumber)

        for (const conn of connections) {
            const entNr =
                entityNumber === conn.cps[0].entityNumber
                    ? conn.cps[1].entityNumber
                    : conn.cps[0].entityNumber
            const ec = EntityContainer.mappings.get(entNr)
            if (ec?.entity.type === 'electric-pole') {
                ec.redraw()
                this.redrawEntityConnections(entNr)
            }
        }

        this.redrawEntityConnections(entityNumber)
    }

    private updateConnectedEntities(connection: IConnection): void {
        for (const cp of connection.cps) {
            EntityContainer.mappings.get(cp.entityNumber)?.redraw()
            this.update(cp.entityNumber)
        }
    }

    /** This is done in cases where the connection doesn't change but the rotation does */
    private redrawEntityConnections(entityNumber: number): void {
        const hashes = this.bp.wireConnections.getEntityConnectionHashes(entityNumber)
        for (const hash of hashes) {
            const connection = this.bp.wireConnections.get(hash)
            this.remove(hash)
            this.add(hash, connection)
        }
    }

    private entityOf(cp: IEntityConnectionPoint): Entity {
        const entity = this.bp.entities.get(cp.entityNumber)
        if (entity === undefined) {
            throw new Error(
                `Wire connects to entity ${cp.entityNumber}, which is not in the blueprint`
            )
        }
        return entity
    }

    private reaches({ cps: [a, b] }: IDrawableConnection): boolean {
        if (!('position' in a) && !('position' in b)) {
            return WireConnections.reaches(this.entityOf(a), this.entityOf(b))
        }
        // Only the anchored end limits a wire with a loose end.
        const [loose, anchor] = 'position' in a ? [a, b] : [b, a]
        if (!('position' in loose) || 'position' in anchor) return true
        const entity = this.entityOf(anchor)
        return U.pointInCircle(loose.position, entity.position, entity.maxWireDistance)
    }

    private getWireSprite(connection: IDrawableConnection): Sprite {
        const getWirePos = (cp: IConnectionPoint, color: string): IPoint => {
            if ('position' in cp) {
                return {
                    x: cp.position.x * 32,
                    y: cp.position.y * 32,
                }
            }
            const entity = this.entityOf(cp)
            const point = entity.getWireConnectionPoint(color, cp.entitySide)
            if (!point) {
                throw new Error('Could not find the wire connection point!')
            }
            return {
                x: (entity.position.x + point[0]) * 32,
                y: (entity.position.y + point[1]) * 32,
            }
        }
        return WiresContainer.createWire(
            getWirePos(connection.cps[0], connection.color),
            getWirePos(connection.cps[1], connection.color),
            connection.color,
            this.reaches(connection)
        )
    }
}
