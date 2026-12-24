import { expect, it } from 'vite-plus/test'
import fixture from '../../../../tools/oracle/fixtures/rolling-stock-direction.json'
import { rollingStockHeading } from './factorioData'

/*
    The editor writes only a `direction` for a train it placed, which is safe
    only while the game reads that the way the editor does (#551).
*/
it.each(
    fixture.cases.map(c => ({
        name: c.name,
        direction: 'direction' in c.input ? c.input.direction : undefined,
        orientation: 'orientation' in c.input ? c.input.orientation : undefined,
        built: c.built,
    }))
)(
    '$name with direction $direction and orientation $orientation faces as the game builds it',
    ({ direction, orientation, built }) => {
        expect(rollingStockHeading(orientation, direction ?? 0)).toBe(built)
    }
)
