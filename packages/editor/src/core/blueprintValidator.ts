import Ajv, { KeywordDefinition } from 'ajv'
import FD from './factorioData'
import blueprintSchema from './blueprintSchema.json'

/*
    Import this only through schemaErrors.ts, which loads it on demand. A static
    import would put ajv and the schema back into the entry chunk (#158).
*/

const keywords: KeywordDefinition[] = [
    {
        keyword: 'entityName',
        validate: (data: string) => !!FD.entities[data],
        errors: false,
        schema: false,
    },
    {
        keyword: 'itemName',
        validate: (data: string) => !!FD.items[data],
        errors: false,
        schema: false,
    },
    {
        keyword: 'fluidName',
        validate: (data: string) => !!FD.fluids[data],
        errors: false,
        schema: false,
    },
    {
        keyword: 'recipeName',
        validate: (data: string) => !!FD.recipes[data],
        errors: false,
        schema: false,
    },
    {
        keyword: 'tileName',
        validate: (data: string) => !!FD.tiles[data],
        errors: false,
        schema: false,
    },
]

export const validate = new Ajv({
    keywords,
    verbose: true,
    strict: true,
    allowUnionTypes: true,
}).compile(blueprintSchema)
