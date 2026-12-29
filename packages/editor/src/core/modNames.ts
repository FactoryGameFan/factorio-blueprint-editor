/*
    Which mod a prototype this build does not have probably came from (#219).

    Most big mods put a prefix on every name they add, and MOD_PREFIXES covers
    those. The rest - Pyanodons, AAI Industry, and Bob's and Angel's before
    they took up prefixes in 2.0 - need the name table in modNames.json. That is
    a separate chunk, fetched only when a skipped name has no known prefix, so a
    blueprint that loads clean never pays for it.

    A name neither one knows gets no answer. Naming the wrong mod sends someone
    off to install it, which is worse than naming none.
*/

/** Read by tools/generate-mod-names.mjs too, which leaves these names out of the table. */
export const MOD_PREFIXES: readonly (readonly [prefix: string, mod: string])[] = [
    ['aai-', 'AAI mods'],
    ['angels-', "Angel's Mods"],
    ['bob-', "Bob's Mods"],
    ['cybersyn-', 'Project Cybersyn'],
    ['ee-', 'Editor Extensions'],
    ['ei_', 'Exotic Industries'],
    ['factory-', 'Factorissimo'],
    ['kr-', 'Krastorio 2'],
    ['logistic-train-stop', 'Logistic Train Network'],
    ['mdrn-', 'Loaders Modernized'],
    ['nixie-tube', 'Nixie Tubes'],
    ['nullius-', 'Nullius'],
    ['py-', 'Pyanodons'],
    ['se-', 'Space Exploration'],
    ['textplate-', 'Text Plates'],
]

export function modFromPrefix(name: string): string | undefined {
    return MOD_PREFIXES.find(([prefix]) => name.startsWith(prefix))?.[1]
}

type ModTable = Readonly<Record<string, readonly string[]>>

const loadTable = async (): Promise<ModTable> => (await import('./modNames.json')).default.mods

/** How long a load may wait for the table before going ahead without it. */
const TABLE_TIMEOUT = 3000

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
    })
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

/** The mods `names` look like they came from, sorted, each once. Never rejects. */
export async function likelyMods(
    names: readonly unknown[],
    load: () => Promise<ModTable> = loadTable
): Promise<string[]> {
    const mods = new Set<string>()
    const unresolved: string[] = []
    for (const name of names) {
        // The schema only warns, so a name can be any JSON value.
        if (typeof name !== 'string') continue
        const mod = modFromPrefix(name)
        if (mod === undefined) unresolved.push(name)
        else mods.add(mod)
    }
    if (unresolved.length > 0) {
        try {
            for (const [mod, known] of Object.entries(await withTimeout(load(), TABLE_TIMEOUT))) {
                const set = new Set(known)
                if (unresolved.some(name => set.has(name))) mods.add(mod)
            }
        } catch (error) {
            // A chunk that will not load, or not soon, costs the hint, not the blueprint.
            console.warn('Could not load the mod name table:', error)
        }
    }
    return [...mods].sort()
}
