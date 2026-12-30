import { describe, expect, it } from 'vite-plus/test'
import measured from '../../../../tools/oracle/fixtures/infinity-chest-switch.json'
import { copyLogisticMode, LogisticFields, switchLogisticMode } from './logisticMode'

/** The probe names modes as the Lua API does; a blueprint writes them with a hyphen. */
const inBlueprint = (mode: string) =>
    (mode === 'none'
        ? undefined
        : mode.replace('_', '-')) as LogisticFields['override_logistic_mode']

const fields = (entity: object): LogisticFields => {
    const e = entity as LogisticFields
    return {
        override_logistic_mode: e.override_logistic_mode,
        request_filters: e.request_filters,
        saved_request_filters: e.saved_request_filters,
        saved_request_from_buffers: e.saved_request_from_buffers,
    }
}

describe('switchLogisticMode, against the game', () => {
    it.each(measured.switches)('$from to $to and back', ({ from, to, before, after, back }) => {
        expect(switchLogisticMode(fields(before), inBlueprint(to))).toEqual(fields(after))
        expect(switchLogisticMode(fields(after), inBlueprint(from))).toEqual(fields(back))
    })

    it.each(measured.chains.map(c => ({ ...c, path: c.modes.join(' to ') })))(
        '$path',
        ({ modes, steps }) => {
            // The game remembers a storage filter that no blueprint holds.
            const last = modes[0] === 'storage' ? 2 : modes.length
            for (let i = 1; i < last; i++) {
                expect(
                    switchLogisticMode(fields(steps[i - 1]), inBlueprint(modes[i])),
                    `step ${i}`
                ).toEqual(fields(steps[i]))
            }
        }
    )

    it('leaves the chest it was given alone', () => {
        const row = measured.switches.find(s => s.from === 'requester' && s.to === 'none')
        if (!row) throw new Error('expected that switch in the fixture')
        const chest = fields(structuredClone(row.before))
        switchLogisticMode(chest, undefined)
        expect(chest).toEqual(fields(row.before))
    })
})

describe('copyLogisticMode, against the game', () => {
    const modes = new Set(measured.switches.map(s => s.from))
    const copies = measured.copies.filter(c => modes.has(c.from) && modes.has(c.to))

    it('covers every pair of modes', () => {
        expect(copies).toHaveLength(36)
    })

    it.each(copies)('$from onto $to', ({ source, before, after }) => {
        expect(copyLogisticMode(fields(source), fields(before))).toEqual(fields(after))
    })
})
