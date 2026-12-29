import Ajv, { KeywordDefinition } from 'ajv'
import { IBlueprint, IBlueprintBook, IBlueprintBookEntry, IWireColor } from '../types'
import G from '../common/globals'
import FD from './factorioData'
import blueprintSchema from './blueprintSchema.json'
import { Blueprint } from './Blueprint'
import { Book } from './Book'
import { migrateNames } from './nameMigrations'
import { likelyMods } from './modNames'

/*
    Base64 without the `buffer` polyfill, which was pulled into the bundle for
    these two calls and nothing else - 26 kB of a 799 kB entry chunk, measured.

    The leniency is reproduced rather than dropped, because these two are the
    only way a blueprint string enters or leaves the editor and this change is
    meant to be invisible. `Buffer.from(s, 'base64')` ignores every character
    outside the alphabet and accepts the URL-safe one.

    `atob` covers **less** of that than it looks, and the split was measured
    rather than assumed - a first draft of this comment had it wrong. `atob`
    implements the WHATWG forgiving-base64 algorithm, so it strips ASCII
    whitespace and tolerates missing padding **on its own**: a wrapped string
    needs nothing from us. What it does throw on is the URL-safe alphabet
    (`a-b_` is a DOMException) and any single stray character, which is what a
    quote mark or an ellipsis picked up from a chat client or a PDF looks like.
    Those two are what the normalisation below is for, and mutation-checking
    says so - removing it fails exactly the URL-safe and stray-character tests
    in tests/blueprint-string-tolerance.spec.ts and leaves the whitespace ones
    passing.
*/
const base64ToBytes = (s: string): Uint8Array<ArrayBuffer> => {
    const normalised = s
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        .replace(/[^A-Za-z0-9+/]/g, '')
    const binary = atob(normalised)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
}

const bytesToBase64 = (bytes: Uint8Array): string => {
    /* Chunked because String.fromCharCode takes its input as arguments, and a
       blueprint of any size overflows the argument limit in one call. */
    const CHUNK = 0x8000
    let binary = ''
    for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
    }
    return btoa(binary)
}

class CorruptedBlueprintStringError {
    public error: unknown
    public constructor(error: unknown) {
        this.error = error
    }
}

class BookWithNoBlueprintsError {
    public error = 'Blueprint book contains no blueprints!'
}

/**
 * There was nothing to import - an empty `?source=`, or a paste from an empty
 * clipboard (issue #298).
 *
 * A rejection rather than an empty `Blueprint`, which is what the issue first
 * proposed, because every caller pipes a resolved value straight into `loadBp`
 * -> `Editor.loadBlueprint`, which assigns `G.bp` and destroys the old
 * container. `History` is per-`Blueprint`, so the replacement carries an empty
 * undo stack - the mechanism issue #279 measured. Resolving would have turned a
 * confusing message into a silent wipe on any stray Ctrl+V. Rejecting reaches
 * the catch every caller already has, none of which loads anything.
 *
 * Its own class, and not a bare `Error`, so `createBPImportError` can tell it
 * from a real failure: an unrecognised error there renders through
 * `createErrorMessage`, which asks the user to report a bug on github. An empty
 * clipboard is not a bug to report.
 */
class EmptyBlueprintStringError {
    public error = 'There was nothing to import.'
}

export class GitHubRateLimitError extends Error {
    constructor() {
        super('GitHub rate limit reached. Please try importing again later.')
    }
}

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
    {
        keyword: 'itemFluidSignalRecipeEntityName',
        validate: () => true,
        errors: false,
        schema: false,
    },
]

type StringData = { blueprint?: IBlueprint; blueprint_book?: IBlueprintBook }

const validate = new Ajv({
    keywords,
    verbose: true,
    strict: true,
    allowUnionTypes: true,
}).compile<StringData>(blueprintSchema)

let loadWarnings: string[] = []
/** Counts loads, so that one overtaken by a newer one keeps its warnings to itself. */
let loadCount = 0

function getAndClearLoadWarnings(): string[] {
    const warnings = loadWarnings
    loadWarnings = []
    return warnings
}

/**
 * The prototype names a blueprint used that this build does not have, by kind.
 * Both kinds have to be dropped before the blueprint reaches the model: an
 * unknown entity throws in the sprite builder, and an unknown tile throws in
 * TileContainer, which reads `FD.tiles[name].variants` (issue #46).
 */
interface StrippedNames {
    entities: string[]
    tiles: string[]
    /** Wire endpoints dropped for naming an entity the blueprint does not have. */
    danglingWires: number
    /** Entities dropped for an entity_number the editor cannot key them by. */
    badEntityNumbers: number
}

/*
    The largest entity_number kept. Factorio numbers a blueprint's entities 1 to
    n on export, so a real one is far below this: the largest of the 350,862
    entities in the committed corpus is 35,964 (tests/entity-numbers.test.ts). What the game itself accepts here has
    not been measured.

    The bound matters because `Blueprint` gives each new entity the largest
    number plus one. Past 2^53 that sum stops changing, so new entities shared a
    key and replaced one another: measured, two entities placed after a
    blueprint holding 2^53 - 1 left 2 entities instead of 3, and after 1e300
    left 1 (#469). 2^32 - 1 keeps that sum exact for far more entities than any
    blueprint can hold.
*/
const MAX_ENTITY_NUMBER = 2 ** 32 - 1

export function isUsableEntityNumber(n: unknown): n is number {
    return typeof n === 'number' && Number.isSafeInteger(n) && n >= 1 && n <= MAX_ENTITY_NUMBER
}

/*
    Every entity whose entity_number the model cannot key it by, dropped (#469).

    The schema types the field as an integer with no bounds, and a schema failure
    only warns, so anything reached `Blueprint`. Two kinds of number broke it:

    - one outside 1 to MAX_ENTITY_NUMBER, or not a whole number, which breaks the
      numbering of new entities as described above. 0 also slipped past
      `createEntity`, which reads a falsy number as "assign one".
    - one already used by an earlier entity. `Blueprint` keys entities by
      number, so the later one replaced the earlier without a word: measured, a
      wooden chest and an iron chest both numbered 1 loaded as the iron chest.

    Dropped rather than renumbered. An export never holds either kind, so only a
    hand-made string loses anything, and a wire to a repeated number cannot say
    which of the two it meant. Runs before dropDanglingWires, which then cleans
    up wires to the dropped entities in all three shapes. The first holder of a
    repeated number is the one kept.
*/
function dropUnusableEntityNumbers(bp: IBlueprint): number {
    if (!Array.isArray(bp.entities)) return 0
    const seen = new Set<number>()
    const before = bp.entities.length
    bp.entities = bp.entities.filter(e => {
        const n = e.entity_number
        if (!isUsableEntityNumber(n) || seen.has(n)) return false
        seen.add(n)
        return true
    })
    return before - bp.entities.length
}

/*
    Every wire endpoint that names an entity the blueprint does not have, dropped
    (issue #457).

    Nothing checked endpoints against the entity set, so such a wire reached
    `initBP` and threw in `WiresContainer.entityOf`, losing the whole blueprint.
    The strip filter above is the usual source: it removes entities this build
    does not know, such as a modded `ee-infinity-loader`, but it looks only at
    names, so a wire that pointed at a removed entity was left with one end
    hanging. That made a modded blueprint unopenable whenever its modded entity
    was wired to anything - although dropping the modded entity is exactly what
    the strip filter exists to make possible.

    This runs on every blueprint, not only one that lost an entity, because an
    author can write a dangling endpoint by hand. The corpus says nothing real is
    touched: the 16 committed files decode to 372 blueprints carrying 49,182
    `wires` entries, 40 `connections` endpoints and 110 `neighbours` endpoints,
    and not one of them dangles.

    Three shapes carry an endpoint and, measured, all three threw the same error.
    Issue #457 named only the first:

    - `blueprint.wires`, post-2.0, both ends in one entry
    - each entity's `connections`, pre-2.0: red and green under sides `1` and
      `2`, plus power-switch copper under `Cu0` and `Cu1`
    - each entity's `neighbours`, pre-2.0, copper between power poles

    All three are cleaned whatever the version declares, rather than behind the
    same `pre_2_0` test `Blueprint`'s constructor uses. A blueprint carrying a
    shape its version does not call for is ignored downstream either way, so the
    version is not worth trusting here.
*/
function dropDanglingWires(bp: IBlueprint): number {
    // No `entities` key means every endpoint dangles. `Blueprint` never reads
    // `wires` without entities, so this changes nothing but the warning.
    const entities = bp.entities ?? []
    const present = new Set(entities.map(e => e.entity_number))
    let dropped = 0

    /*
        Every field below is checked with `Array.isArray` or an object test, not
        `!== undefined`. Schema validation only warns, so `null` or an object can
        reach here, and the model reads each of these fields through a
        truthiness check or an optional chain that skips such a value. Calling
        `.filter` on one instead would throw and lose the blueprint this pass
        exists to save - measured, `wires: null`, `neighbours: null`,
        `Cu0: null` and a 2.0 blueprint's leftover `neighbours: {}` all loaded
        before this pass and threw with a naive guard. A malformed element is
        dropped as dangling, since it names no entity that is present.
    */
    if (Array.isArray(bp.wires)) {
        const before = bp.wires.length
        bp.wires = bp.wires.filter(w => present.has(w?.[0]) && present.has(w?.[2]))
        dropped += before - bp.wires.length
    }

    /*
        Rewrites the array in place with only the endpoints that are present.

        An emptied array is left as `[]` rather than deleted, which reads as
        untidy and is not. Nothing downstream can tell the two apart: schema
        validation has already run by the time this is called, `deserialize`
        skips an empty array exactly as it skips an absent key, and the
        `Blueprint` constructor deletes `connections` and `neighbours` outright
        once it has read them. Deleting a computed key is also what `oxlint`'s
        no-dynamic-delete rule is about.
    */
    const keepPresent = (ids: IWireColor[] | undefined): void => {
        if (!Array.isArray(ids)) return
        const kept = ids.filter(w => present.has(w?.entity_id))
        dropped += ids.length - kept.length
        ids.length = 0
        ids.push(...kept)
    }

    for (const entity of entities) {
        const conn = entity.connections
        if (typeof conn === 'object' && conn !== null) {
            for (const side of [conn['1'], conn['2']]) {
                if (typeof side !== 'object' || side === null) continue
                keepPresent(side.red)
                keepPresent(side.green)
                keepPresent(side.copper)
            }
            keepPresent(conn.Cu0)
            keepPresent(conn.Cu1)
        }

        if (Array.isArray(entity.neighbours)) {
            const kept = entity.neighbours.filter(n => present.has(n))
            dropped += entity.neighbours.length - kept.length
            entity.neighbours = kept
        }
    }

    return dropped
}

function stripUnknownPrototypes(data: StringData): StrippedNames {
    const strippedEntities = new Set<string>()
    const strippedTiles = new Set<string>()
    let danglingWires = 0
    let badEntityNumbers = 0
    const stripBlueprint = (bp: IBlueprint): void => {
        if (bp.entities) {
            const before = bp.entities.length
            bp.entities = bp.entities.filter(e => {
                if (!FD.entities[e.name]) {
                    strippedEntities.add(e.name)
                    return false
                }
                return true
            })
            if (bp.entities.length < before) {
                console.warn(`Stripped ${before - bp.entities.length} unknown entities`)
            }
        }
        if (bp.tiles) {
            const before = bp.tiles.length
            bp.tiles = bp.tiles.filter(t => {
                if (!FD.tiles[t.name]) {
                    strippedTiles.add(t.name)
                    return false
                }
                return true
            })
            if (bp.tiles.length < before) {
                console.warn(`Stripped ${before - bp.tiles.length} unknown tiles`)
            }
        }
        const badNumbers = dropUnusableEntityNumbers(bp)
        if (badNumbers > 0) {
            badEntityNumbers += badNumbers
            console.warn(`Dropped ${badNumbers} entities with unusable entity numbers`)
        }
        // After both entity filters, so a wire to a dropped entity counts as
        // dangling. Before them, every such wire still had both ends.
        const dangling = dropDanglingWires(bp)
        if (dangling > 0) {
            danglingWires += dangling
            console.warn(`Dropped ${dangling} wires to missing entities`)
        }
    }

    const stripBook = (entries: IBlueprintBookEntry[] = []): void => {
        for (const entry of entries) {
            if (entry.blueprint) stripBlueprint(entry.blueprint)
            if (entry.blueprint_book) stripBook(entry.blueprint_book.blueprints)
        }
    }

    if (data.blueprint) {
        stripBlueprint(data.blueprint)
    } else if (data.blueprint_book) {
        stripBook(data.blueprint_book.blueprints)
    }
    return {
        entities: [...strippedEntities],
        tiles: [...strippedTiles],
        danglingWires,
        badEntityNumbers,
    }
}

function decode(str: string, loadId: number): Promise<Blueprint | Book> {
    return (async () => {
        try {
            const decodedStr = base64ToBytes(str.slice(1))
            const inflated = new Blob([decodedStr])
                .stream()
                .pipeThrough(new DecompressionStream('deflate'))
            const parsedData = JSON.parse(await new Response(inflated).text())
            // Factorio ignores a leftover book-slot index at the root (#383).
            if (parsedData !== null && typeof parsedData === 'object') delete parsedData.index
            // Before validation, since the schema checks names against FD.
            migrateNames(parsedData)
            return parsedData
        } catch (e) {
            throw new CorruptedBlueprintStringError(e)
        }
    })().then(async data => {
        if (G.debug) console.log(data)
        const warnings: string[] = []
        if (!validate(data)) {
            const errors = validate.errors
            // Log validation warnings but try to load the blueprint anyway
            console.warn('Blueprint validation warnings (loading anyway):', JSON.stringify(errors))
            warnings.push('Blueprint had validation warnings (loaded anyway)')
        }
        // Always strip unknown names - they crash during rendering if they reach
        // Blueprint.ts (e.g., mod entities like ee-infinity-loader, or a tile from
        // a Factorio version newer than the exporter ran against)
        const stripped = stripUnknownPrototypes(data as StringData)
        if (stripped.entities.length > 0) {
            warnings.push(
                `Skipped ${stripped.entities.length} unknown entit${stripped.entities.length === 1 ? 'y' : 'ies'}: ${stripped.entities.join(', ')}`
            )
        }
        if (stripped.tiles.length > 0) {
            warnings.push(
                `Skipped ${stripped.tiles.length} unknown tile${stripped.tiles.length === 1 ? '' : 's'}: ${stripped.tiles.join(', ')}`
            )
        }
        const mods = await likelyMods([...stripped.entities, ...stripped.tiles])
        if (mods.length > 0) {
            warnings.push(
                `This blueprint likely needs ${mods.length === 1 ? 'a mod' : 'mods'}: ${mods.join(', ')}`
            )
        }
        if (stripped.badEntityNumbers > 0) {
            const n = stripped.badEntityNumbers
            warnings.push(
                `Skipped ${n} entit${n === 1 ? 'y' : 'ies'} with an unusable or repeated entity number`
            )
        }
        if (stripped.danglingWires > 0) {
            warnings.push(
                `Skipped ${stripped.danglingWires} wire${stripped.danglingWires === 1 ? '' : 's'} to ${stripped.danglingWires === 1 ? 'a missing entity' : 'missing entities'}`
            )
        }
        // A newer load can finish while this one waits for its URL or the mod
        // names. The website then drops this one unread, so publishing its
        // warnings would leave them to show up on whatever is loaded next.
        if (loadId === loadCount) loadWarnings = warnings

        const bpData = data as StringData
        if (bpData.blueprint_book === undefined) {
            return new Blueprint(bpData.blueprint)
        } else {
            const hasBlueprint = (entries: IBlueprintBookEntry[] = []): boolean => {
                for (const entry of entries) {
                    if (entry.blueprint) return true
                    if (entry.blueprint_book && hasBlueprint(entry.blueprint_book.blueprints))
                        return true
                }
                return false
            }
            if (hasBlueprint(bpData.blueprint_book.blueprints)) {
                return new Book(bpData.blueprint_book)
            } else {
                throw new BookWithNoBlueprintsError()
            }
        }
    })
}

async function encode(bpOrBook: Blueprint | Book): Promise<string> {
    const keyName = bpOrBook instanceof Blueprint ? 'blueprint' : 'blueprint_book'
    const data = { [keyName]: bpOrBook.serialize() }
    const deflated = new Blob([JSON.stringify(data)])
        .stream()
        .pipeThrough(new CompressionStream('deflate'))
    return `0${bytesToBase64(new Uint8Array(await new Response(deflated).arrayBuffer()))}`
}

function getBlueprintOrBookFromSource(source: string | undefined): Promise<Blueprint | Book> {
    // Here and not in decode(), which a slow URL reaches long after it was asked for.
    const loadId = ++loadCount
    if (source === undefined) return Promise.resolve(new Blueprint())

    // trim whitespace
    const DATA = source.replace(/\s/g, '')

    /*
        After the strip, not before it: a whitespace-only source has to reach
        this and not `new URL('https://')`, which is what an empty one used to
        hit - `DATA[0]` is undefined, so the `'0'` test fails and the URL branch
        builds a scheme with no host. That threw `TypeError: Invalid URL`, an
        error naming neither the source nor the real problem (issue #298).

        `undefined` above is a different case and stays silent: it means no
        `?source=` param at all, which is how the editor opens for most
        visitors. `?source=` with an empty value is someone who meant to pass
        something, and is worth saying so.
    */
    if (DATA === '') return Promise.reject(new EmptyBlueprintStringError())

    let bpString
    if (DATA[0] === '0') {
        bpString = Promise.resolve(DATA)
    } else {
        bpString = new Promise<URL>((resolve, reject) => {
            const url = `https://${DATA.replace(/https?:\/\//g, '')}`
            try {
                resolve(new URL(url))
            } catch (e) {
                reject(e)
            }
        }).then((url: URL) => {
            console.log(`Loading data from: ${url}`)
            const pathParts = url.pathname.slice(1).split('/')
            // One strip, read by both the switch discriminant and the
            // factorioprints host check below - the two have to agree on what
            // "the host" is, and a second copy is a bound written down twice.
            const host = url.hostname.replace(/^www\./, '')

            /*
                GitHub's API is asked directly, not through /corsproxy, which
                refuses it. GitHub answers cross-origin requests from any origin
                and exposes X-RateLimit-Remaining to them, so the check below
                reads the same header either way. What changes is whose allowance
                is spent: GitHub keys its 60 anonymous requests an hour on the
                address a request comes from, and through the proxy that was one
                Cloudflare egress address shared by every visitor, so one caller
                looping the proxy could stop gist imports for everyone.

                Trailing dots are stripped before the comparison, as the proxy's
                checkProxyTarget strips them before its refusal: the parser keeps
                `api.github.com.` as written, and the two have to agree on what
                the host is, or that spelling goes to a proxy that refuses it.
            */
            const fetchData = (url: string): Promise<Response> => {
                const target = new URL(url)
                target.hostname = target.hostname.replace(/\.+$/, '')
                const github = target.hostname === 'api.github.com'
                return fetch(
                    github ? target.href : `/corsproxy?url=${encodeURIComponent(url)}`
                ).then(response => {
                    if (response.ok) return response
                    if (
                        github &&
                        (response.status === 429 ||
                            (response.status === 403 &&
                                response.headers.get('x-ratelimit-remaining') === '0'))
                    ) {
                        throw new GitHubRateLimitError()
                    }
                    throw new Error('Network response was not ok.')
                })
            }

            /*
                Dropbox is deliberately unsupported - see #98, closed wontfix, which
                records the probes. Two things a future handler would have to reckon
                with, neither obvious from the cases below: a share link is now
                `/scl/fi/<id>/<name>?rlkey=...`, and the `rlkey` is required, so the
                handler would have to preserve the incoming query string - every case
                here rebuilds from `pathParts` and throws the query away. And a link
                missing it answers the HTML login page at status 200, so the `ok`
                check above passes and the markup reaches decode() as a corrupt
                blueprint string. That second one is a property of fetchData rather
                than of Dropbox, and so applies to every source below.
            */
            switch (host.split('.')[0]) {
                case 'pastebin':
                    /*
                        A raw link - `pastebin.com/raw/<id>`, what the paste's
                        own "raw" button gives you - is already the URL this arm
                        would rewrite to, so pass it through. Rewriting it blind
                        makes `pathParts[0]` the literal `raw` and fetches
                        `pastebin.com/raw/raw`, a 404 (issue #297). Same fork as
                        the `factorio` and `factorioprints` arms below.
                    */
                    if (pathParts[0] === 'raw') {
                        return fetchData(url.href).then(r => r.text())
                    }

                    return fetchData(`https://pastebin.com/raw/${pathParts[0]}`).then(r => r.text())
                case 'hastebin':
                    return fetchData(`https://hastebin.com/raw/${pathParts[0]}`).then(r => r.text())
                case 'gist':
                    return fetchData(`https://api.github.com/gists/${pathParts[1]}`)
                        .then(r => r.json())
                        .then(data => data.files[Object.keys(data.files)[0]].content)
                case 'gitlab':
                    return fetchData(`https://gitlab.com/${pathParts.join('/')}/raw`).then(r =>
                        r.text()
                    )
                case 'factorioprints':
                    /*
                        A pass-through like the factorio.school arm below, but a
                        narrower one: that arm keys on the path alone, this arm
                        has to check the host as well. `factorioprints.xyz` is
                        the API, and a link to one blueprint *inside a book* is
                        an `/api/blueprintData/<sha>/position/<i>` URL, which the
                        pass-through hands to the proxy untouched. The firebase
                        rewrite below cannot serve that link: `pathParts[1]` of
                        an API path is the literal string `blueprintData`, not a
                        blueprint key, so the rewrite fetches
                        `blueprints/blueprintData.json`, which answers 200 with a
                        body of `null`, and `data.blueprintString` throws.

                        The host check is what keeps `factorioprints.com` out.
                        This arm is reached by first label alone, so
                        `factorioprints` under *any* TLD lands here, and `.com`
                        is the site rather than the API: `factorioprints.com/api/
                        ...` answers the SPA's index.html at status 200, which
                        would reach `decode` as a page of HTML. Routing it to the
                        firebase rewrite instead is not a fix - it hits the same
                        missing-record throw as above - so both routes fail for a
                        `.com` API link, and the host check only decides which
                        failure it is.
                    */
                    if (host === 'factorioprints.xyz' && pathParts[0] === 'api') {
                        return fetchData(url.href).then(r => r.text())
                    }

                    return fetchData(
                        `https://facorio-blueprints.firebaseio.com/blueprints/${pathParts[1]}.json`
                    )
                        .then(r => r.json())
                        .then(data => data.blueprintString)
                case 'factorio': // factorio.school
                    /*
                        Keyed on the path alone, unlike the factorioprints arm
                        above - not because that is safer, but because no other
                        `factorio.<tld>` is known to reach this case. Any
                        `factorio.<tld>` lands here, an `/api/` path is passed
                        through and every other path is rewritten to
                        `www.factorio.school/api/blueprint/<pathParts[1]>`. If a
                        second `factorio.<tld>` ever serves blueprints, this arm
                        needs the same host check #291 added above.
                    */
                    if (pathParts[0] === 'api') {
                        return fetchData(url.href).then(r => r.text())
                    }

                    return fetchData(`https://www.factorio.school/api/blueprint/${pathParts[1]}`)
                        .then(r => r.json())
                        .then(data => data.blueprintString.blueprintString)
                // Factoriobin support added by wormeyman, originally by nyakokitsu (upstream PR #272)
                case 'factoriobin':
                    return fetchData(
                        `https://factoriobin.com/${pathParts.join('/')}/blueprint.txt`
                    ).then(r => r.text())
                case 'docs':
                    return fetchData(
                        `https://docs.google.com/document/d/${pathParts[2]}/export?format=txt`
                    ).then(r => r.text())
                default:
                    return fetchData(url.href).then(r => r.text())
            }
        })
    }

    return bpString.then(str => decode(str, loadId))
}

export {
    CorruptedBlueprintStringError,
    BookWithNoBlueprintsError,
    EmptyBlueprintStringError,
    encode,
    getBlueprintOrBookFromSource,
    getAndClearLoadWarnings,
}
