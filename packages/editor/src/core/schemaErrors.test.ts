import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { schemaErrors } from './schemaErrors'

/*
    The validator is a chunk of its own (#158), so it can be missing or slow.
    Neither may cost the user the blueprint. What the schema accepts is in
    blueprintSchema.test.ts.
*/

describe('schemaErrors without a validator', () => {
    beforeEach(() => {
        vi.spyOn(console, 'warn').mockImplementation(() => {})
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.restoreAllMocks()
    })

    it('answers with no errors when the chunk does not load', async () => {
        const load = () => Promise.reject(new Error('Failed to fetch'))
        await expect(schemaErrors({}, load)).resolves.toEqual([])
        expect(console.warn).toHaveBeenCalledOnce()
    })

    it('gives up on a chunk that never arrives', async () => {
        vi.useFakeTimers()
        const errors = schemaErrors({}, () => new Promise(() => {}))
        await vi.advanceTimersByTimeAsync(3000)
        await expect(errors).resolves.toEqual([])
        expect(console.warn).toHaveBeenCalledOnce()
    })
})
