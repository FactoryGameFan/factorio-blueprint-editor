/*
    Which way does the game face rolling stock whose string has a `direction`
    and no `orientation` (#551)?

    The game writes only `orientation`. The editor writes only `direction` for a
    train it placed, and both for one it loaded, where the two can disagree.

    Each case starts from the game's own export of a train on a straight track
    and changes only those two fields. It is read back three ways: in the
    imported blueprint, in the string the game exports from it, and on the train
    that is built.

    Controls: the game's own export of each heading must hold the orientation of
    the live train, and a case with only an `orientation` must come back as it
    went in.

    Usage: node tools/oracle/probe-rolling-stock-direction.mjs [--write-fixture]
*/
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const BIN = factorioBin
const MOD = 'bp_rolling_stock_direction'
const DUMP = 'rolling-stock-direction-dump.json'
const FIXTURE = join(
    dirname(fileURLToPath(import.meta.url)),
    'fixtures/rolling-stock-direction.json'
)

const versionLine = (spawnSync(BIN, ['--version'], { encoding: 'utf8' }).stdout ?? '')
    .split('\n')[0]
    .trim()
const v = (versionLine.match(/(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1).map(Number)
if (v.length !== 3) {
    console.error(`Could not read a version out of ${BIN}: ${JSON.stringify(versionLine)}`)
    process.exit(1)
}

const NAMES = ['locomotive', 'cargo-wagon', 'fluid-wagon', 'artillery-wagon']
/** `heading` picks the track, so the train the case asks for has rails under it. */
const CASES = [
    { heading: 0 },
    { heading: 0, direction: 0 },
    { heading: 4, direction: 4 },
    { heading: 8, direction: 8 },
    { heading: 12, direction: 12 },
    { heading: 4, orientation: 0.25 },
    { heading: 8, orientation: 0.5 },
    { heading: 12, orientation: 0.75 },
    { heading: 12, direction: 0, orientation: 0.75 },
    { heading: 4, direction: 8, orientation: 0.25 },
    { heading: 12, direction: 4, orientation: 0.75 },
]

const { work, writeData, modDir, modPath } = prepareProbe({
    name: MOD,
    version: '0.0.1',
    title: 'Rolling stock direction against orientation',
    author: 'oracle',
    factorio_version: `${v[0]}.${v[1]}`,
    dependencies: ['base'],
})

const lua = value => (value === undefined ? 'nil' : value)
writeFileSync(
    join(modPath, 'control.lua'),
    `
local NAMES = {${NAMES.map(n => `"${n}"`).join(', ')}}
local CASES = {${CASES.map(
        c =>
            `{heading = ${c.heading}, direction = ${lua(c.direction)}, orientation = ${lua(c.orientation)}}`
    ).join(', ')}}

local function decode(s)
  return helpers.json_to_table(helpers.decode_string(string.sub(s, 2)))
end

script.on_init(function()
  local surface = game.surfaces[1]
  local force = game.forces.player
  surface.request_to_generate_chunks({0, 0}, 4)
  surface.force_generate_chunk_requests()
  local tiles = {}
  for x = -40, 40 do
    for y = -40, 40 do tiles[#tiles + 1] = {name = "grass-1", position = {x, y}} end
  end
  surface.set_tiles(tiles)
  local area = {{-40, -40}, {40, 40}}
  local function clear()
    for _, e in pairs(surface.find_entities_filtered{area = area}) do
      if e.valid then e.destroy() end
    end
  end

  local inv = game.create_inventory(2)
  local out = {exports = {}, cases = {}}
  for _, name in ipairs(NAMES) do
    local function stock(list)
      for _, e in pairs(list or {}) do
        if e.name == name then return {direction = e.direction, orientation = e.orientation} end
      end
    end

    local exported = {}
    for heading = 0, 12, 4 do
      local ew = heading % 8 == 4
      clear()
      for i = -10, 10, 2 do
        surface.create_entity{name = "straight-rail", position = ew and {i, 0} or {0, i},
          direction = ew and 4 or 0, force = force}
      end
      local train = surface.create_entity{name = name, position = {1, 1}, direction = heading, force = force}
      inv[1].set_stack{name = "blueprint"}
      inv[1].create_blueprint{surface = surface, force = force, area = area, include_trains = true}
      exported[heading] = inv[1].export_stack()
      out.exports[#out.exports + 1] = {name = name, heading = heading,
        live = train and train.orientation, string = stock(decode(exported[heading]).blueprint.entities)}
    end

    for i, c in ipairs(CASES) do
      local row = {name = name, case = i}
      local t = decode(exported[c.heading])
      for _, e in pairs(t.blueprint.entities) do
        if e.name == name then e.direction = c.direction; e.orientation = c.orientation end
      end
      inv[2].set_stack{name = "blueprint"}
      row.code = inv[2].import_stack("0" .. helpers.encode_string(helpers.table_to_json(t)))
      row.imported = stock(inv[2].get_blueprint_entities())
      row.reexported = stock(decode(inv[2].export_stack()).blueprint.entities)
      clear()
      local ghosts = inv[2].build_blueprint{surface = surface, force = force, position = {0, 0},
        build_mode = defines.build_mode.forced}
      -- rails first, so the train has something to stand on
      for pass = 1, 2 do
        for _, g in pairs(ghosts) do
          if g.valid and (pass == 2) == (g.ghost_name == name) then g.revive() end
        end
      end
      local built = surface.find_entities_filtered{area = area, name = name}
      row.built_count = #built
      row.built = built[1] and built[1].orientation
      out.cases[#out.cases + 1] = row
    end
  end
  helpers.write_file("${DUMP}", helpers.table_to_json(out))
  error("DUMPED-OK")
end)
`
)

const { text } = runProbe({ bin: BIN, work, writeData, modDir, dump: DUMP })
const dump = JSON.parse(text)
const cases = dump.cases.map(({ case: i, ...row }) => {
    const { direction, orientation } = CASES[i - 1]
    return { name: row.name, input: { direction, orientation }, ...row }
})

console.log(`=== binary: ${versionLine}\n`)
const show = e => `d=${e?.direction ?? '-'} o=${e?.orientation ?? '-'}`
for (const c of cases) {
    console.log(
        `${c.name.padEnd(16)} in ${show(c.input).padEnd(12)} imported ${show(c.imported).padEnd(12)}` +
            ` re-exported ${show(c.reexported).padEnd(12)} built o=${c.built}`
    )
}

const problems = [
    ...dump.exports
        .filter(e => e.live !== e.heading / 16 || e.string?.orientation !== e.live)
        .map(e => `the game's own ${e.name} at ${e.heading} did not export its heading`),
    ...cases
        .filter(c => c.code !== 0 || c.built_count !== 1)
        .map(c => `${c.name} ${show(c.input)} was refused or not built`),
    ...cases
        .filter(c => c.input.direction === undefined && c.built !== (c.input.orientation ?? 0))
        .map(c => `${c.name} ${show(c.input)} changed an orientation given alone`),
]
if (problems.length) {
    console.error(`\ncontrols failed, fixture left alone:\n  ${problems.join('\n  ')}`)
    process.exit(1)
}

if (process.argv.includes('--write-fixture')) {
    writeFileSync(
        FIXTURE,
        `${JSON.stringify({ captured_on: versionLine, exports: dump.exports, cases }, null, 4)}\n`
    )
    console.log(`\nfixture written: ${FIXTURE}`)
}
