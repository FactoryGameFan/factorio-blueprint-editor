import FD, { hasIcon, IconSource, recipeIconSource } from './factorioData'
import { SignalType } from '../types'

/*
    Factorio draws an icon tag inside a player-typed name - `[item=iron-plate]`,
    `[virtual-signal=signal-fuel]` - as the icon itself, in line with the text
    around it. Station names are where that matters: 35 of the 36 distinct
    station names in test-blueprints/ carry one, so a label that printed them
    raw would mostly be tag syntax. The book dialog's row labels draw them the
    same way (UI/controls/richTextLine.ts).

    Only the tag types naming a prototype data.json exports are split out, and
    each resolves in its own collection (`iconTagSource`): `[recipe=pentapod-egg]`
    draws the recipe's icon rather than the item's, and `[entity=straight-rail]`
    the rail entity's, although no item has that name. A planet is a space
    location, so the `space-location` tag takes either; the `planet` tag takes
    only a planet. A name its collection lacks, `[entity=character]`, has no
    icon, so the label shows the word "Character".

    `[color=...]` and `[font=...]` style the words inside them. Tags for things
    of a running game (`gps`, `train`, `armor`) stay as typed. The tag list is
    the one on https://wiki.factorio.com/Rich_text, read on 28 December 2026.
*/

export type IconTagType =
    | 'item'
    | 'fluid'
    | 'recipe'
    | 'virtual-signal'
    | 'entity'
    | 'planet'
    | 'space-location'
    | 'quality'
    | 'asteroid-chunk'
    | 'item-group'
    | 'technology'
    | 'tile'
    | 'equipment'
    | 'achievement'
    | 'shortcut'

/** Where each tag type finds its prototype. The data has none for the types left out. */
const PROTOTYPES: Partial<Record<string, (name: string) => IconSource | undefined>> = {
    item: name => FD.items[name],
    fluid: name => FD.fluids[name],
    'virtual-signal': name => FD.signals[name],
    entity: name => FD.entities[name],
    'space-location': name => FD.spaceLocations[name],
    quality: name => FD.qualities[name],
    // The data has no asteroid chunks, but the item of the same name is there.
    'asteroid-chunk': name => FD.items[name],
    'item-group': name => FD.inventoryLayout.find(g => g.name === name),
}

const ICON_TAG_TYPES = new Set([
    ...Object.keys(PROTOTYPES),
    'recipe',
    'planet',
    'technology',
    'tile',
    'equipment',
    'achievement',
    'shortcut',
])

export type RunStyle = {
    /** From `[color=...]`, as 0xRRGGBB. */
    color?: number
    /** From a `[font=...]` whose name says bold. */
    bold?: boolean
}

export type TextRun = RunStyle & { kind: 'text'; text: string }

/** The style is for the words that stand in for an icon with no picture. */
export type IconRun = RunStyle & {
    kind: 'icon'
    type: IconTagType
    name: string
    quality?: string
    /** The whole tag as typed. */
    source: string
}

export type RichTextRun = TextRun | IconRun

// A name stops at `,`, `[` or `]`, so an unclosed tag cannot backtrack.
// Without that stop, 2,000 unclosed tags took 27 s.
const TAG =
    /\[(item|fluid|recipe|virtual-signal|entity|planet|space-location|quality|asteroid-chunk|item-group|technology|tile|equipment|achievement|shortcut)=([^,[\]]+)(?:,([^[\]]*))?\]|\[img=([^[\]]+)\]|\[tooltip=([^,[\]]+),[^[\]]*\]|\[(space-age)\]|\[(color|font)=([^[\]]+)\]|\[[/.](color|font)\]/g

/** A prototype name as words, for a tag that has no icon to draw. */
export function nameAsWords(name: string): string {
    const words = name.replace(/[-_]+/g, ' ').trim()
    return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The color of a `[color=...]` value, or undefined when the game has no such color. */
export function parseTagColor(value: string): number | undefined {
    const text = value.trim()
    const hex = /^#(?:[0-9a-f]{2})?([0-9a-f]{6})$/i.exec(text)
    if (hex) return parseInt(hex[1], 16)

    let parts: readonly number[] | undefined
    if (text.includes(',')) {
        const typed = text.split(',').map(p => (p.trim() === '' ? NaN : Number(p)))
        if (typed.length < 3 || typed.length > 4 || typed.some(Number.isNaN)) return undefined
        // The game reads 0 to 1, or 0 to 255 as soon as one part is above 1.
        parts = typed.some(p => p > 1) ? typed.map(p => p / 255) : typed
    } else {
        const named = FD.utilityConstants.player_colors?.find(c => c.name === text)
        parts = named?.chat_color as readonly number[] | undefined
    }
    if (parts === undefined) return undefined
    const [r, g, b] = parts.map(p => Math.round(Math.min(1, Math.max(0, p)) * 255))
    return r * 0x10000 + g * 0x100 + b
}

/**
 * Splits `text` into styled words and icon tags, in order. Empty runs are
 * omitted. A tag the editor does not know, such as `[gps=1,2]`, stays as typed.
 */
export function splitRichTextIcons(text: string): RichTextRun[] {
    const runs: RichTextRun[] = []
    const colors: number[] = []
    const fonts: string[] = []
    let words = ''
    const push = (run: RichTextRun): void => {
        const color = colors.at(-1)
        if (color !== undefined) run.color = color
        if (fonts.at(-1)?.includes('bold')) run.bold = true
        runs.push(run)
    }
    const flush = (): void => {
        if (words === '') return
        push({ kind: 'text', text: words })
        words = ''
    }
    const icon = (type: string, name: string, tail: string | undefined, source: string): void => {
        flush()
        const run: IconRun = { kind: 'icon', type: type as IconTagType, name, source }
        const quality = /(?:^|,)quality=([^,]+)/.exec(tail ?? '')?.[1]
        if (quality !== undefined && quality !== 'normal') run.quality = quality
        push(run)
    }

    let last = 0
    for (const match of text.matchAll(TAG)) {
        const [source, type, name, tail, img, tooltip, spaceAge, opens, value, closes] = match
        words += text.slice(last, match.index)
        last = match.index + source.length

        if (type !== undefined) icon(type, name, tail, source)
        else if (img !== undefined) {
            // `item/iron-plate` or `item.iron-plate`, else a sprite's own name.
            const path = /^([a-z-]+)[./]([^,]+)$/.exec(img)
            if (path && ICON_TAG_TYPES.has(path[1])) icon(path[1], path[2], undefined, source)
            else words += nameAsWords(path ? path[2] : img)
        } else if (tooltip !== undefined) words += tooltip
        else if (spaceAge !== undefined) words += 'Space Age'
        else if (opens === 'color') {
            const color = parseTagColor(value)
            if (color === undefined) words += source
            else {
                flush()
                colors.push(color)
            }
        } else if (opens === 'font') {
            flush()
            fonts.push(value)
        } else {
            const open = closes === 'color' ? colors : fonts
            if (open.length === 0) words += source
            else {
                flush()
                open.pop()
            }
        }
    }
    words += text.slice(last)
    flush()
    return runs
}

/**
 * Breaks `runs` into lines, at each line break and wherever a line would pass
 * `maxWidth`. `measure` gives the width of a text in its run's style.
 */
export function wrapRichText(
    runs: readonly RichTextRun[],
    maxWidth: number,
    iconWidth: number,
    measure: (text: string, run: TextRun) => number
): RichTextRun[][] {
    let line: RichTextRun[] = []
    const lines = [line]
    let width = 0

    const newLine = (): void => {
        line = []
        lines.push(line)
        width = 0
    }
    // Pieces of one run join up again, so a line that fits is a single text.
    let joined: TextRun | undefined
    const add = (text: string, run: TextRun, w: number): void => {
        const end = line.at(-1)
        if (end?.kind === 'text' && joined === run) end.text += text
        else line.push({ ...run, text })
        joined = run
        width += w
    }

    for (const run of runs) {
        if (run.kind === 'icon') {
            if (width > 0 && width + iconWidth > maxWidth) newLine()
            line.push(run)
            width += iconWidth
            continue
        }
        for (const [i, row] of run.text.split('\n').entries()) {
            if (i > 0) newLine()
            if (maxWidth === Infinity) {
                if (row !== '') add(row, run, 0)
                continue
            }
            for (const piece of row.match(/\s+|\S+/g) ?? []) {
                const w = measure(piece, run)
                if (width + w <= maxWidth) {
                    add(piece, run, w)
                    continue
                }
                // The space at a break is dropped, as in any wrapped text.
                if (/^\s/.test(piece)) {
                    newLine()
                    continue
                }
                if (width > 0) newLine()
                if (w <= maxWidth) {
                    add(piece, run, w)
                    continue
                }
                for (const char of piece) {
                    const c = measure(char, run)
                    if (width > 0 && width + c > maxWidth) newLine()
                    add(char, run, c)
                }
            }
        }
    }
    return lines
}

/**
 * The prototype an icon tag's icon comes from, looked up only in the
 * collection its type names. Undefined when that collection has no such name,
 * or the prototype carries no icon.
 */
export function iconTagSource(type: IconTagType, name: string): IconSource | undefined {
    if (type === 'recipe') {
        const recipe = FD.recipes[name]
        return recipe === undefined ? undefined : recipeIconSource(recipe)
    }
    if (type === 'planet') {
        const planet = FD.spaceLocations[name]
        return planet?.type === 'planet' && hasIcon(planet) ? planet : undefined
    }
    return hasIcon(PROTOTYPES[type]?.(name)) ? PROTOTYPES[type]?.(name) : undefined
}

/** The same for a signal in a blueprint, which names its types a little differently. */
export function signalIconSource(
    type: SignalType | undefined,
    name: string
): IconSource | undefined {
    // An asteroid chunk is not in the data, but the item of the same name is.
    if (type === undefined || type === 'asteroid-chunk') return iconTagSource('item', name)
    return iconTagSource(type === 'virtual' ? 'virtual-signal' : type, name)
}
