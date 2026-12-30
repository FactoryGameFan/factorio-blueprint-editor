import { IEntity, LogisticMode, LogisticSections } from '../types'
import util from '../common/util'

/*
    An infinity chest's logistic mode, new in Factorio 2.1 (#611).

    Requests only exist in requester and buffer mode. Leaving those modes moves
    them to `saved_request_filters` rather than dropping them, and coming back
    restores them. A storage filter is kept the same way, in
    `saved_storage_filters`. "Request from buffer chests" only exists in requester mode,
    and is saved on its own beside them.

    All of it is measured: every switch between two modes, and every copy from
    one infinity chest onto another, is in
    tools/oracle/fixtures/infinity-chest-switch.json, and logisticMode.test.ts
    holds these functions to it.
*/

/** The keys a mode decides. Undefined means the key is left out of the string. */
export type LogisticFields = Pick<
    IEntity,
    | 'override_logistic_mode'
    | 'request_filters'
    | 'saved_request_filters'
    | 'saved_request_from_buffers'
    | 'saved_storage_filters'
>

export const takesRequests = (mode: LogisticMode | undefined): boolean =>
    mode === 'requester' || mode === 'buffer'

/** What the game writes for a chest that takes requests and has none. */
const noRequests = (): LogisticSections => ({ sections: [{ index: 1 }] })

/** A copy of what a chest requests, or no requests. The pre-2.0 array counts as none. */
const requestsOf = (filters: LogisticFields['request_filters']): LogisticSections =>
    filters === undefined || Array.isArray(filters) ? noRequests() : util.duplicate(filters)

/** The fields of a chest switched to `mode`; undefined for no mode. */
export function switchLogisticMode(
    chest: LogisticFields,
    mode: LogisticMode | undefined
): LogisticFields {
    const from = chest.override_logistic_mode
    if (from === mode) return chest

    let saved = chest.saved_request_filters
    let savedFromBuffers = chest.saved_request_from_buffers
    let savedStorage = chest.saved_storage_filters
    if (takesRequests(from)) {
        const { request_from_buffers, ...requests } = requestsOf(chest.request_filters)
        saved = requests
        if (from === 'requester') savedFromBuffers = request_from_buffers ?? false
    } else if (from === 'storage') {
        savedStorage = requestsOf(chest.request_filters)
    }

    let live: LogisticSections | undefined
    if (takesRequests(mode)) {
        live = saved ?? noRequests()
        saved = undefined
        if (mode === 'requester') {
            if (savedFromBuffers) live = { ...live, request_from_buffers: true }
            savedFromBuffers = undefined
        }
    } else if (mode === 'storage') {
        live = savedStorage ?? noRequests()
        savedStorage = undefined
    }

    return {
        override_logistic_mode: mode,
        request_filters: live,
        saved_request_filters: saved,
        saved_request_from_buffers: savedFromBuffers,
        saved_storage_filters: savedStorage,
    }
}

/** The fields of a chest that had the settings of `source` copied onto it. */
export function copyLogisticMode(source: LogisticFields, target: LogisticFields): LogisticFields {
    const mode = source.override_logistic_mode
    const switched = switchLogisticMode(target, mode)
    if (!takesRequests(mode) && mode !== 'storage') return switched
    return { ...switched, request_filters: requestsOf(source.request_filters) }
}
