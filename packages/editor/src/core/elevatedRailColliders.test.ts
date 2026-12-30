import { expect, it } from 'vite-plus/test'
import fixture from '../../../../tools/oracle/fixtures/elevated-rail-collision.json'
import { COLLIDES_WITH_ELEVATED_RAILS } from './PositionGrid'

/*
    Holds the hand-written list to what the game reported. If this fails after a
    recapture, the game changed: update the list, not the fixture.
*/
it('lists every ground entity the game collides with an elevated rail', () => {
    const measured = fixture.colliders
        // Neither is a ground entity a blueprint can hold.
        .filter(({ name, type }) => !type.startsWith('elevated-') && !name.startsWith('dummy-'))
        .map(({ name }) => name)
    expect([...COLLIDES_WITH_ELEVATED_RAILS].sort()).toEqual(measured.sort())
})
