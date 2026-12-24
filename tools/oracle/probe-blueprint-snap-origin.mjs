/*
    Does a blueprint's own origin matter to where the game builds it (#693)?

    The editor's export moved everything so the middle of the blueprint sat at
    the origin. This builds the same two chests from strings that differ only
    by such a move, under each snapping mode, at several cursor positions.

    The question is "same tiles or not", so each row records the tiles. Two
    controls: with no snapping an unmoved string must follow the cursor, and
    under absolute snapping a move of one whole grid cell must land on the same
    places in the grid. If either fails the build is not measuring snapping.

    Usage: node tools/oracle/probe-blueprint-snap-origin.mjs [--write-fixture]
*/
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const BIN = factorioBin
const MOD = 'bp_snap_origin'
const DUMP = 'blueprint-snap-origin-dump.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/blueprint-snap-origin.json')
const GRID = 16

const versionLine = (spawnSync(BIN, ['--version'], { encoding: 'utf8' }).stdout ?? '')
    .split('\n')[0]
    .trim()
const v = (versionLine.match(/(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1).map(Number)
if (v.length !== 3) {
    console.error(`Could not read a version out of ${BIN}: ${JSON.stringify(versionLine)}`)
    process.exit(1)
}

const MODES = {
    none: {},
    relative: { 'snap-to-grid': { x: GRID, y: GRID } },
    absolute: { 'snap-to-grid': { x: GRID, y: GRID }, 'absolute-snapping': true },
    'absolute with an offset': {
        'snap-to-grid': { x: GRID, y: GRID },
        'absolute-snapping': true,
        'position-relative-to-grid': { x: 3, y: 5 },
    },
}
// The second is the move the editor's re-centring made to these two chests.
const MOVES = { none: [0, 0], recentred: [-4, -3], 'one cell': [GRID, 0] }
const CURSORS = [
    [0, 0],
    [5, 7],
    [20, -3],
]

const encode = bp =>
    `0${deflateSync(JSON.stringify({ blueprint: bp }), { level: 9 }).toString('base64')}`
const cases = Object.entries(MODES).flatMap(([mode, fields]) =>
    Object.entries(MOVES).map(([move, [dx, dy]]) => ({
        mode,
        move,
        string: encode({
            item: 'blueprint',
            version: v[0] * 2 ** 48 + v[1] * 2 ** 32 + v[2] * 2 ** 16,
            ...fields,
            entities: [2.5, 5.5].map((x, i) => ({
                entity_number: i + 1,
                name: 'wooden-chest',
                position: { x: x + dx, y: 2.5 + dy },
            })),
        }),
    }))
)

const { work, writeData, modDir, modPath } = prepareProbe({
    name: MOD,
    version: '0.0.1',
    title: 'Does a blueprint origin matter under each snapping mode',
    author: 'oracle',
    factorio_version: `${v[0]}.${v[1]}`,
    dependencies: ['base'],
})

writeFileSync(
    join(modPath, 'control.lua'),
    `
local STRINGS = {${cases.map(c => `"${c.string}"`).join(',\n')}}
local CURSORS = {${CURSORS.map(([x, y]) => `{${x}, ${y}}`).join(', ')}}

script.on_init(function()
  local surface = game.surfaces[1]
  local force = game.forces.player
  surface.request_to_generate_chunks({0, 0}, 4)
  surface.force_generate_chunk_requests()
  local tiles = {}
  for x = -80, 80 do
    for y = -80, 80 do tiles[#tiles + 1] = {name = "grass-1", position = {x, y}} end
  end
  surface.set_tiles(tiles)

  local area = {{-80, -80}, {80, 80}}
  local inv = game.create_inventory(1)
  local out = {}
  for i, s in ipairs(STRINGS) do
    for j, cursor in ipairs(CURSORS) do
      for _, e in pairs(surface.find_entities_filtered{area = area}) do
        if e.valid then e.destroy() end
      end
      inv[1].set_stack{name = "blueprint"}
      local row = {case = i, cursor = j, code = inv[1].import_stack(s), at = {}}
      for _, g in pairs(inv[1].build_blueprint{surface = surface, force = force,
          position = cursor, build_mode = defines.build_mode.forced}) do
        row.at[#row.at + 1] = {g.position.x, g.position.y}
      end
      table.sort(row.at, function(a, b) return a[1] < b[1] end)
      out[#out + 1] = row
    end
  end
  helpers.write_file("${DUMP}", helpers.table_to_json({rows = out}))
  error("DUMPED-OK")
end)
`
)

const { text } = runProbe({ bin: BIN, work, writeData, modDir, dump: DUMP })
const rows = JSON.parse(text).rows
const results = cases.map(({ mode, move }, i) => ({
    mode,
    move,
    built: rows
        .filter(r => r.case === i + 1)
        .map(r => ({ cursor: CURSORS[r.cursor - 1], code: r.code, at: r.at })),
}))

console.log(`=== binary: ${versionLine}\n`)
for (const r of results) {
    console.log(
        `${r.mode.padEnd(25)}${r.move.padEnd(11)}` +
            r.built.map(b => `[${b.cursor}] ${b.at.map(p => `(${p})`).join(' ')}`).join('   ')
    )
}

/** Where in the grid cell each chest landed, which is what absolute snapping fixes. */
const inCell = r =>
    JSON.stringify(r.built.map(b => b.at.map(p => p.map(n => ((n % GRID) + GRID) % GRID))))
const find = (mode, move) => results.find(r => r.mode === mode && r.move === move)
const problems = [
    results.some(r => r.built.some(b => b.code !== 0 || b.at.length !== 2)) &&
        'a string was refused or did not build both chests',
    new Set(find('none', 'none').built.map(b => JSON.stringify(b.at))).size !== CURSORS.length &&
        'an unsnapped blueprint did not follow the cursor',
    inCell(find('absolute', 'none')) !== inCell(find('absolute', 'one cell')) &&
        'a whole-cell move changed the place in the cell',
].filter(Boolean)
if (problems.length) {
    console.error(`\ncontrols failed, fixture left alone:\n  ${problems.join('\n  ')}`)
    process.exit(1)
}

if (process.argv.includes('--write-fixture')) {
    writeFileSync(
        FIXTURE,
        `${JSON.stringify({ captured_on: versionLine, grid: GRID, results }, null, 4)}\n`
    )
    console.log(`\nfixture written: ${FIXTURE}`)
}
