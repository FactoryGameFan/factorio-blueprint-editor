import { CanvasTextMetrics, Container, Text, TextStyle } from 'pixi.js'
import {
    IconRun,
    iconTagSource,
    nameAsWords,
    RichTextRun,
    splitRichTextIcons,
    TextRun,
    wrapRichText,
} from '../../core/richTextIcons'
import FD from '../../core/factorioData'
import F from './functions'

/*
    Draws rich text with icons in line with the words, in the colors and weights
    that the tags name. The list of tags is in core/richTextIcons.ts. Station
    names, display panel messages, book rows and train schedules all use this file.

    A name that the data does not have is written as words, so the label still
    says what its author meant. There is no warning, because a label can hold
    dozens of such names.
*/

/** The size of a quality mark, as a share of its icon. */
const QUALITY_MARK_SCALE = 0.5

/**
 * The icon an icon tag draws, from the collection its type names (see
 * `iconTagSource`), or undefined when there is none or it cannot be built.
 *
 * The drawn icon sits in a wrapper so it can keep a label of its own: the
 * file, or files joined with ` + `, it was drawn from, which the
 * `stationNameIconFiles` test hook reads. The run's `icon:<name>` says only
 * that some icon was drawn for the tag; the file says which prototype it came
 * from, and so whether `[recipe=pentapod-egg]` drew the recipe's icon or the
 * item's.
 */
function createIconTagIcon(run: IconRun, size: number): Container | undefined {
    const source = iconTagSource(run.type, run.name)
    if (source === undefined) return undefined
    const icon = new Container()
    try {
        const drawn = F.CreateIconFrom(source, size)
        drawn.label = source.icons ? source.icons.map(i => i.icon).join(' + ') : (source.icon ?? '')
        icon.addChild(drawn)
        const quality = run.quality === undefined ? undefined : FD.qualities[run.quality]
        if (quality !== undefined) {
            const markSize = size * QUALITY_MARK_SCALE
            const mark = F.CreateIconFrom(quality, markSize)
            mark.label = `quality:${run.quality}`
            mark.position.set((markSize - size) / 2, (size - markSize) / 2)
            icon.addChild(mark)
        }
    } catch {
        return undefined
    }
    icon.label = `icon:${run.name}`
    return icon
}

const iconWords = ({ name, color, bold }: IconRun): TextRun => ({
    kind: 'text',
    text: nameAsWords(name),
    color,
    bold,
})

/** The runs of `text`, with each icon that has no picture turned into words. */
function drawableRuns(text: string): RichTextRun[] {
    return splitRichTextIcons(text).map(run =>
        run.kind === 'icon' && iconTagSource(run.type, run.name) === undefined
            ? iconWords(run)
            : run
    )
}

/**
 * Copies of `style` for the runs of one text. Pixi's Text never stops listening
 * to its style, so a shared style would keep every text ever built.
 */
function runStyles(style: TextStyle): (run: TextRun) => TextStyle {
    const made = new Map<string, TextStyle>()
    return run => {
        const key = `${run.color}/${run.bold}`
        let own = made.get(key)
        if (own === undefined) {
            own = style.clone()
            if (run.color !== undefined) own.fill = run.color
            // 500 is the heaviest weight that `index.css` loads.
            if (run.bold) own.fontWeight = '500'
            made.set(key, own)
        }
        return own
    }
}

const PLAIN: TextRun = { kind: 'text', text: '' }

const descentOf = (style: TextStyle): number =>
    CanvasTextMetrics.measureText(' ', style).fontProperties.descent

/** One line, hanging upwards from `y = 0`, with icons centred half a line above it. */
function layoutLine(
    runs: readonly RichTextRun[],
    styleOf: (run: TextRun) => TextStyle,
    lineHeight: number,
    iconSize: number
): { row: Container; width: number } {
    const row = new Container()
    let x = 0
    for (const run of runs) {
        const icon = run.kind === 'icon' ? createIconTagIcon(run, iconSize) : undefined
        if (icon !== undefined) {
            icon.position.set(x + iconSize / 2, -lineHeight / 2)
            row.addChild(icon)
            x += iconSize
            continue
        }
        const words: TextRun = run.kind === 'text' ? run : iconWords(run)
        const part = new Text({ text: words.text, style: styleOf(words) })
        part.anchor.set(0, 1)
        // A heavier weight has other font measures, so line up the baselines.
        part.position.set(x, descentOf(styleOf(words)) - descentOf(styleOf(PLAIN)))
        row.addChild(part)
        x += part.width
    }
    return { row, width: x }
}

const lineHeightOf = (style: TextStyle): number =>
    CanvasTextMetrics.measureText(' ', style).lineHeight

/**
 * Draws `text` on one line, with a space for each line break. The container's
 * origin is the bottom left corner. The test hooks read the `icon:<name>` labels.
 */
export function layoutRichTextLine(
    text: string,
    style: TextStyle,
    iconSize: number
): { row: Container; width: number; lineHeight: number } {
    const styleOf = runStyles(style)
    const lineHeight = new Text({ text: ' ', style: styleOf(PLAIN) }).height
    const runs = drawableRuns(text.replaceAll('\n', ' '))
    return { ...layoutLine(runs, styleOf, lineHeight, iconSize), lineHeight }
}

export interface RichTextBlockOptions {
    /** Lines wrap at this width. Without it, only the text's own line breaks count. */
    maxWidth?: number
    align?: 'left' | 'center'
}

interface WrappedLines {
    lines: RichTextRun[][]
    /** The height of each line. A line with an icon can be higher than its words. */
    heights: number[]
    height: number
    lineHeight: number
    styleOf: (run: TextRun) => TextStyle
}

function wrapLines(
    text: string,
    style: TextStyle,
    iconSize: number,
    maxWidth: number
): WrappedLines {
    const styleOf = runStyles(style)
    const lineHeight = lineHeightOf(styleOf(PLAIN))
    const lines = wrapRichText(
        drawableRuns(text),
        maxWidth,
        iconSize,
        (piece, run) => CanvasTextMetrics.measureText(piece, styleOf(run)).width
    )
    const heights = lines.map(line =>
        line.some(run => run.kind === 'icon') ? Math.max(lineHeight, iconSize + 1) : lineHeight
    )
    return { lines, heights, height: heights.reduce((a, b) => a + b, 0), lineHeight, styleOf }
}

/** The height `layoutRichTextBlock` would take, without building anything. */
export function richTextBlockHeight(
    text: string,
    style: TextStyle,
    iconSize: number,
    maxWidth: number
): number {
    return wrapLines(text, style, iconSize, maxWidth).height
}

/** Draws `text` on several lines. The container's origin is the top left corner. */
export function layoutRichTextBlock(
    text: string,
    style: TextStyle,
    iconSize: number,
    { maxWidth = Infinity, align = 'left' }: RichTextBlockOptions = {}
): { block: Container; width: number; height: number } {
    const { lines, heights, height, lineHeight, styleOf } = wrapLines(
        text,
        style,
        iconSize,
        maxWidth
    )
    const block = new Container()
    const rows = lines.map(line => layoutLine(line, styleOf, lineHeight, iconSize))
    const width = Math.max(0, ...rows.map(r => r.width))
    let y = 0
    for (const [i, { row, width: rowWidth }] of rows.entries()) {
        row.position.set(
            align === 'center' ? (width - rowWidth) / 2 : 0,
            y + (heights[i] + lineHeight) / 2
        )
        y += heights[i]
        block.addChild(row)
    }
    return { block, width, height }
}
