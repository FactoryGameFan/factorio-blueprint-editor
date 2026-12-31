import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { loadData } from './factorioData'
import {
    iconTagSource,
    nameAsWords,
    parseTagColor,
    splitRichTextIcons,
    wrapRichText,
} from './richTextIcons'

describe('splitRichTextIcons', () => {
    it('leaves a name with no tags as one text run', () => {
        expect(splitRichTextIcons('Iron Pickup')).toEqual([{ kind: 'text', text: 'Iron Pickup' }])
    })

    it('splits icon tags out of the text around them, in order', () => {
        expect(splitRichTextIcons('[S] [virtual-signal=signal-fuel] Service')).toEqual([
            { kind: 'text', text: '[S] ' },
            {
                kind: 'icon',
                type: 'virtual-signal',
                name: 'signal-fuel',
                source: '[virtual-signal=signal-fuel]',
            },
            { kind: 'text', text: ' Service' },
        ])
    })

    it('keeps the quality that follows a name, and drops the normal one', () => {
        expect(splitRichTextIcons('[item=iron-plate,quality=normal]')).toEqual([
            expect.not.objectContaining({ quality: expect.anything() }),
        ])
        expect(splitRichTextIcons('[item=iron-plate,quality=rare]')).toEqual([
            {
                kind: 'icon',
                type: 'item',
                name: 'iron-plate',
                quality: 'rare',
                source: '[item=iron-plate,quality=rare]',
            },
        ])
    })

    it('handles adjacent tags and every drawable type', () => {
        expect(
            splitRichTextIcons('[item=a][fluid=b][recipe=c][entity=d]').map(r =>
                r.kind === 'icon' ? `${r.type}:${r.name}` : r.text
            )
        ).toEqual(['item:a', 'fluid:b', 'recipe:c', 'entity:d'])
    })

    it('keeps tags of a running game, and broken ones, as typed', () => {
        for (const text of [
            '[gps=1,2] [train=93] [armor=Player]',
            '[color=no-such-color]x',
            'x[/color][.font]',
        ]) {
            expect(splitRichTextIcons(text)).toEqual([{ kind: 'text', text }])
        }
    })

    it('splits the message of a real display panel', () => {
        const message =
            'Limit on [quality=legendary] reached => [virtual-signal=signal-blue] upcycling paused\n(recycling and requesting disabled)'
        expect(splitRichTextIcons(message)).toEqual([
            { kind: 'text', text: 'Limit on ' },
            {
                kind: 'icon',
                type: 'quality',
                name: 'legendary',
                source: '[quality=legendary]',
            },
            { kind: 'text', text: ' reached => ' },
            {
                kind: 'icon',
                type: 'virtual-signal',
                name: 'signal-blue',
                source: '[virtual-signal=signal-blue]',
            },
            { kind: 'text', text: ' upcycling paused\n(recycling and requesting disabled)' },
        ])
    })

    it('styles the words inside color and font tags, nested and closed either way', () => {
        expect(
            splitRichTextIcons(
                'a[color=red]b[font=default-bold]c[color=#0000ff]d[.color][/font]e[/color]f'
            )
        ).toEqual([
            { kind: 'text', text: 'a' },
            { kind: 'text', text: 'b', color: 0xff2a24 },
            { kind: 'text', text: 'c', color: 0xff2a24, bold: true },
            { kind: 'text', text: 'd', color: 0x0000ff, bold: true },
            { kind: 'text', text: 'e', color: 0xff2a24 },
            { kind: 'text', text: 'f' },
        ])
    })

    it('reads img paths, tooltips and the Space Age tag', () => {
        expect(
            splitRichTextIcons(
                '[img=item/iron-plate][img=virtual-signal.signal-blue][img=utility/played_green] [tooltip=Hover,item-name.x] [space-age]'
            )
        ).toEqual([
            {
                kind: 'icon',
                type: 'item',
                name: 'iron-plate',
                source: '[img=item/iron-plate]',
            },
            {
                kind: 'icon',
                type: 'virtual-signal',
                name: 'signal-blue',
                source: '[img=virtual-signal.signal-blue]',
            },
            { kind: 'text', text: 'Played green Hover Space Age' },
        ])
    })

    it('splits planet, space-location and quality tags out as icons (#652)', () => {
        expect(
            splitRichTextIcons('[planet=nauvis] [space-location=solar-system-edge] [quality=rare]')
        ).toEqual([
            { kind: 'icon', type: 'planet', name: 'nauvis', source: '[planet=nauvis]' },
            { kind: 'text', text: ' ' },
            {
                kind: 'icon',
                type: 'space-location',
                name: 'solar-system-edge',
                source: '[space-location=solar-system-edge]',
            },
            { kind: 'text', text: ' ' },
            { kind: 'icon', type: 'quality', name: 'rare', source: '[quality=rare]' },
        ])
    })

    it('leaves an unclosed tag as text', () => {
        expect(splitRichTextIcons('[item=a,b')).toEqual([{ kind: 'text', text: '[item=a,b' }])
    })

    it('matches a tag that starts inside an unclosed one', () => {
        expect(
            splitRichTextIcons('[item=[item=a]').map(r => (r.kind === 'icon' ? r.source : r.text))
        ).toEqual(['[item=', '[item=a]'])
    })

    /*
        The shapes CodeQL reported (js/polynomial-redos). Under the earlier
        pattern the first took 27 s at this length; both now take well under a
        millisecond. The bound is loose so a slow CI runner cannot trip it.
    */
    it.each([
        ['repeated unclosed tags', '[item='.repeat(2000)],
        ['repeated unclosed colors', '[color='.repeat(2000)],
        ['one unclosed tag with a long name', '[item=' + '+'.repeat(60000)],
    ])('splits %s in linear time', (_, text) => {
        const start = performance.now()
        expect(splitRichTextIcons(text)).toEqual([{ kind: 'text', text }])
        expect(performance.now() - start).toBeLessThan(250)
    })
})

/*
    The shapes below are the real ones out of data.json, cut down to the icon
    fields. `pentapod-egg` is an item and a recipe with icons of their own,
    which differ. `straight-rail` is an entity with no item of that name - the item
    that places it is `rail`. `fluoroketone` is a recipe with no icon of its
    own and a single fluid product, so it draws the product's.
*/
beforeAll(() => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    loadData(
        JSON.stringify({
            items: {
                'pentapod-egg': { name: 'pentapod-egg', icon: 'pentapod-egg.png' },
                rail: { name: 'rail', icon: 'item/rail.png' },
            },
            fluids: {
                'fluoroketone-hot': { name: 'fluoroketone-hot', icon: 'fluid/hot.png' },
            },
            signals: {
                'signal-fuel': { name: 'signal-fuel', icon: 'signal/fuel.png' },
                'signal-blue': { name: 'signal-blue', icon: 'signal/blue.png' },
            },
            recipes: {
                'pentapod-egg': { name: 'pentapod-egg', icon: 'pentapod-egg-3.png' },
                fluoroketone: {
                    name: 'fluoroketone',
                    results: [{ type: 'fluid', name: 'fluoroketone-hot', amount: 50 }],
                },
            },
            entities: {
                'straight-rail': { name: 'straight-rail', icon: 'entity/rail.png' },
            },
            tiles: {},
            spaceLocations: {
                nauvis: { type: 'planet', name: 'nauvis', icon: 'planet/nauvis.png' },
                'solar-system-edge': {
                    type: 'space-location',
                    name: 'solar-system-edge',
                    icon: 'location/edge.png',
                },
            },
            qualities: {
                rare: { type: 'quality', name: 'rare', icon: 'quality/rare.png' },
                legendary: { type: 'quality', name: 'legendary', icon: 'quality/legendary.png' },
            },
            inventoryLayout: [],
            utilitySprites: {},
            utilityConstants: {
                player_colors: [{ name: 'red', chat_color: [1, 0.166, 0.141] }],
            },
            guiStyle: {},
            defines: {},
        })
    )
    log.mockRestore()
})

describe('iconTagSource', () => {
    const icon = (...args: Parameters<typeof iconTagSource>) => iconTagSource(...args)?.icon

    it('looks a name up only in the collection its tag type names', () => {
        expect(icon('item', 'pentapod-egg')).toBe('pentapod-egg.png')
        expect(icon('recipe', 'pentapod-egg')).toBe('pentapod-egg-3.png')
        expect(icon('virtual-signal', 'signal-fuel')).toBe('signal/fuel.png')
        expect(icon('fluid', 'fluoroketone-hot')).toBe('fluid/hot.png')
    })

    it('draws an entity from the entity, with or without an item of its name', () => {
        expect(icon('entity', 'straight-rail')).toBe('entity/rail.png')
        expect(icon('item', 'straight-rail')).toBeUndefined()
        // An item is not an entity: no fallback across collections.
        expect(icon('entity', 'rail')).toBeUndefined()
        expect(icon('entity', 'character')).toBeUndefined()
    })

    it("gives a recipe with no icon of its own its product's", () => {
        expect(icon('recipe', 'fluoroketone')).toBe('fluid/hot.png')
        expect(icon('fluid', 'fluoroketone')).toBeUndefined()
    })

    it('draws a planet, a space location and a quality from their own collections (#652)', () => {
        expect(icon('planet', 'nauvis')).toBe('planet/nauvis.png')
        expect(icon('space-location', 'nauvis')).toBe('planet/nauvis.png')
        expect(icon('space-location', 'solar-system-edge')).toBe('location/edge.png')
        expect(icon('quality', 'rare')).toBe('quality/rare.png')
        expect(icon('quality', 'legendary')).toBe('quality/legendary.png')
        expect(icon('virtual-signal', 'signal-blue')).toBe('signal/blue.png')
    })

    it('does not cross collections, and a planet tag needs a planet', () => {
        expect(icon('planet', 'solar-system-edge')).toBeUndefined()
        expect(icon('quality', 'nauvis')).toBeUndefined()
        expect(icon('space-location', 'rare')).toBeUndefined()
        // Unknown names give no icon, so the caller writes its words.
        expect(icon('planet', 'no-such-planet')).toBeUndefined()
        expect(icon('quality', 'no-such-quality')).toBeUndefined()
    })
})

describe('nameAsWords', () => {
    it('reads as words', () => {
        expect(nameAsWords('no-such-quality')).toBe('No such quality')
        expect(nameAsWords('played_green')).toBe('Played green')
    })
})

describe('parseTagColor', () => {
    it.each([
        ['red', 0xff2a24],
        ['#ff9900', 0xff9900],
        ['#80ff9900', 0xff9900],
        ['1,0,0', 0xff0000],
        ['255, 128, 0', 0xff8000],
        ['no-such-color', undefined],
        ['1,2', undefined],
        ['1,,2', undefined],
        ['#ff99', undefined],
    ])('reads %s', (value, color) => {
        expect(parseTagColor(value)).toBe(color)
    })
})

describe('wrapRichText', () => {
    // Every character is 10 wide, and so every width below can be counted.
    const wrap = (text: string, maxWidth: number, iconWidth = 20) =>
        wrapRichText(splitRichTextIcons(text), maxWidth, iconWidth, t => t.length * 10).map(line =>
            line.map(r => (r.kind === 'icon' ? `<${r.name}>` : r.text))
        )

    it('leaves text that fits in one run', () => {
        expect(wrap('one two', 70)).toEqual([['one two']])
    })

    it('breaks at line breaks alone when there is no width', () => {
        expect(wrap('a long line\n\n[quality=rare] b', Infinity)).toEqual([
            ['a long line'],
            [],
            ['<rare>', ' b'],
        ])
    })

    it('breaks between words and before an icon, without the space at the break', () => {
        expect(wrap('one two [quality=rare] end', 70)).toEqual([['one two'], ['<rare>', ' end']])
        expect(wrap('one two[virtual-signal=signal-blue]', 80)).toEqual([
            ['one two'],
            ['<signal-blue>'],
        ])
    })

    it('breaks inside a word that is wider than a line', () => {
        expect(wrap('ab abcdefg', 30)).toEqual([['ab '], ['abc'], ['def'], ['g']])
    })

    it('never passes the width with a real message', () => {
        const message =
            'Limit on [quality=legendary] reached => [virtual-signal=signal-blue] upcycling paused\n(recycling and requesting disabled)'
        const lines = wrapRichText(splitRichTextIcons(message), 184, 16, t => t.length * 7)
        expect(lines.length).toBeGreaterThan(2)
        for (const line of lines) {
            const width = line.reduce(
                (sum, r) => sum + (r.kind === 'icon' ? 16 : r.text.length * 7),
                0
            )
            expect(width).toBeLessThanOrEqual(184)
        }
    })
})
