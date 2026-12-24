import { IPoint } from '../types'

/**
 * Which half of the 2-tile rail grid a rail's position falls on: 1 for an odd
 * coordinate, 0 for an even one. Undefined for anything the grid does not hold.
 *
 * Rails join only when each is on its own half, and the game moves one that is
 * not. Measured for every rail and direction in
 * tools/oracle/fixtures/rail-lattice.json (#686).
 */
export function railHalf(type: string, direction: number): IPoint | undefined {
    const eighth = direction % 8
    switch (type) {
        case 'straight-rail':
        case 'elevated-straight-rail':
            return eighth % 4 === 2 ? { x: 0, y: 0 } : { x: 1, y: 1 }
        case 'curved-rail-a':
        case 'elevated-curved-rail-a':
        case 'rail-ramp':
            return eighth < 4 ? { x: 1, y: 0 } : { x: 0, y: 1 }
        case 'legacy-curved-rail':
            return { x: 0, y: 0 }
        case 'legacy-straight-rail':
        case 'half-diagonal-rail':
        case 'elevated-half-diagonal-rail':
        case 'curved-rail-b':
        case 'elevated-curved-rail-b':
        case 'train-stop':
            return { x: 1, y: 1 }
        default:
            return undefined
    }
}
