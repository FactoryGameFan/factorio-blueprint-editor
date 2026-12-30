import type { ErrorObject, ValidateFunction } from 'ajv'
import { withTimeout } from '../common/withTimeout'

/*
    Checks a decoded blueprint against blueprintSchema.json. The result is advice:
    bpString.ts warns and loads the blueprint either way, and what keeps a bad
    one from breaking the editor is `stripUnknownPrototypes`.

    So the validator and its schema load with the first blueprint rather than with
    the page (#158). Most visits open the editor with nothing to check.
*/
const loadValidator = async (): Promise<ValidateFunction> =>
    (await import('./blueprintValidator')).validate

/** How long a load may wait for the validator before going ahead without it. */
const VALIDATOR_TIMEOUT = 3000

/** What the schema finds wrong with `data`; empty if nothing, or if it could not be checked. */
export async function schemaErrors(
    data: unknown,
    load: () => Promise<ValidateFunction> = loadValidator
): Promise<ErrorObject[]> {
    try {
        const validate = await withTimeout(load(), VALIDATOR_TIMEOUT)
        return validate(data) ? [] : (validate.errors ?? [])
    } catch (error) {
        // A chunk that will not load, or not soon, costs the check, not the blueprint.
        console.warn('Could not check the blueprint against the schema:', error)
        return []
    }
}
