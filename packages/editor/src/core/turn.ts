import { IPoint } from '../types'

export type Turn =
    | 'flip-horizontal'
    | 'flip-vertical'
    | 'rotate-clockwise'
    | 'rotate-counterclockwise'

export const isRotation = (turn: Turn): boolean =>
    turn === 'rotate-clockwise' || turn === 'rotate-counterclockwise'

/** The game turns a snapped blueprint inside its cell (tools/oracle/fixtures/turn-blueprint.json). */
export function turnPoint(p: IPoint, turn: Turn, cell: IPoint = { x: 0, y: 0 }): IPoint {
    switch (turn) {
        case 'flip-horizontal':
            return { x: cell.x - p.x, y: p.y }
        case 'flip-vertical':
            return { x: p.x, y: cell.y - p.y }
        case 'rotate-clockwise':
            return { x: cell.y - p.y, y: p.x }
        case 'rotate-counterclockwise':
            return { x: p.y, y: cell.x - p.x }
    }
}

/** Hazard stripes run the other way after a quarter turn or a flip. */
export function turnedTile(name: string): string {
    const stripes = /^((?:refined-)?hazard-concrete)-(left|right)$/.exec(name)
    if (!stripes) return name
    return `${stripes[1]}-${stripes[2] === 'left' ? 'right' : 'left'}`
}

/** Any other point would turn tiles off the tile grid, or rails off their 2-tile grid. */
export function turnPivotNear(
    middle: IPoint,
    rail?: IPoint,
    drawn: IPoint = { x: 0, y: 0 }
): IPoint {
    const spots: IPoint[] = []
    for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
            const corner = {
                x: Math.floor(middle.x) + dx + drawn.x,
                y: Math.floor(middle.y) + dy + drawn.y,
            }
            if (!rail) spots.push(corner, { x: corner.x + 0.5, y: corner.y + 0.5 })
            else if ((corner.x + corner.y - rail.x - rail.y) % 2 === 0) spots.push(corner)
        }
    }
    const far = (p: IPoint): number => Math.hypot(p.x - middle.x, p.y - middle.y)
    return spots.reduce((best, p) => (far(p) < far(best) ? p : best))
}
