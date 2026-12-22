/*
    Where the game lets a blueprint put rolling stock on its rail (#573).

    The editor used to snap a loaded wagon to the tile grid, which moved every
    cargo, fluid and artillery wagon half a tile in y. This asks what the game
    writes as a wagon's position, and what it builds when that position is
    half a tile off, along the rail and across it.

    The template of each case is the game's own export of a train it built, so
    the unmoved case is the control: if that does not build, nothing else here
    means anything. Rails are revived before the train, which needs them.

    Usage: node tools/oracle/probe-rolling-stock-position.mjs [--write-fixture]
*/
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const BIN = factorioBin
const MOD = 'bp_rolling_stock_position'
const DUMP = 'rolling-stock-position-dump.json'
const FIXTURE = join(
    dirname(fileURLToPath(import.meta.url)),
    'fixtures/rolling-stock-position.json'
)

const versionLine = (spawnSync(BIN, ['--version'], { encoding: 'utf8' }).stdout ?? '')
    .split('\n')[0]
    .trim()
const v = (versionLine.match(/(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1).map(Number)
if (v.length !== 3) {
    console.error(`Could not read a version out of ${BIN}: ${JSON.stringify(versionLine)}`)
    process.exit(1)
}
// Derived, not hardcoded: a mod declaring another major.minor is skipped in silence.
const MOD_FACTORIO_VERSION = `${v[0]}.${v[1]}`

const NAMES = ['locomotive', 'cargo-wagon', 'fluid-wagon', 'artillery-wagon']
const SHIFTS = ['none', 'half a tile along the rail', 'half a tile across the rail']

const { work, writeData, modDir, modPath } = prepareProbe({
    name: MOD,
    version: '0.0.1',
    title: 'Where a blueprint may put rolling stock on its rail',
    author: 'oracle',
    factorio_version: MOD_FACTORIO_VERSION,
    dependencies: ['base'],
})

writeFileSync(
    join(modPath, 'control.lua'),
    `
local NAMES = {${NAMES.map(n => `"${n}"`).join(', ')}}
local STOCK = {}
for _, n in ipairs(NAMES) do STOCK[n] = true end

script.on_init(function()
  local surface = game.surfaces[1]
  local force = game.forces.player
  surface.request_to_generate_chunks({0, 0}, 4)
  surface.force_generate_chunk_requests()
  local tiles = {}
  for x = -60, 60 do
    for y = -60, 60 do tiles[#tiles + 1] = {name = "grass-1", position = {x, y}} end
  end
  surface.set_tiles(tiles)

  local area = {{-60, -60}, {60, 60}}
  local function clear()
    for _, e in pairs(surface.find_entities_filtered{area = area}) do
      if e.valid then e.destroy() end
    end
  end

  local inv = game.create_inventory(2)
  local out = {}

  for _, name in ipairs(NAMES) do
    for _, axis in ipairs({"north-south", "east-west"}) do
      local ew = axis == "east-west"
      clear()
      for i = -10, 10, 2 do
        surface.create_entity{name = "straight-rail", position = ew and {i, 0} or {0, i},
          direction = ew and defines.direction.east or defines.direction.north, force = force}
      end
      surface.create_entity{name = name, position = {1, 1}, force = force,
        direction = ew and defines.direction.east or defines.direction.north}
      inv[1].set_stack{name = "blueprint"}
      inv[1].create_blueprint{surface = surface, force = force, area = area, include_trains = true}
      local exported = inv[1].export_stack()

      for shift = 0, 2 do
        local row = {name = name, axis = axis, shift = shift, errors = {}}
        local ok, err = pcall(function()
          local t = helpers.json_to_table(helpers.decode_string(string.sub(exported, 2)))
          for _, e in pairs(t.blueprint.entities) do
            if STOCK[e.name] then
              row.exported_position = {x = e.position.x, y = e.position.y}
              row.exported_orientation = e.orientation
              row.exported_direction = e.direction
              -- shift 1 goes along the rail, shift 2 across it
              if shift > 0 then
                local key = ((shift == 1) == ew) and "x" or "y"
                e.position[key] = e.position[key] + 0.5
              end
            elseif not row.rail_position then
              row.rail_position = {x = e.position.x, y = e.position.y}
            end
          end
          inv[2].set_stack{name = "blueprint"}
          row.import_code = inv[2].import_stack(
            "0" .. helpers.encode_string(helpers.table_to_json(t)))
          clear()
          local ghosts = inv[2].build_blueprint{surface = surface, force = force, position = {0, 0},
            build_mode = defines.build_mode.forced}
          row.stock_ghosts = 0
          for pass = 1, 2 do
            for _, g in pairs(ghosts) do
              if g.valid and (pass == 2) == (STOCK[g.ghost_name] == true) then
                if pass == 2 then row.stock_ghosts = row.stock_ghosts + 1 end
                g.revive()
              end
            end
          end
          row.rails_built = #surface.find_entities_filtered{area = area, name = "straight-rail"}
          row.stock_built = #surface.find_entities_filtered{area = area, name = name}
        end)
        if not ok then row.errors[#row.errors + 1] = tostring(err) end
        out[#out + 1] = row
      end
    end
  end

  helpers.write_file("${DUMP}", helpers.table_to_json({cases = out}))
  error("DUMPED-OK")
end)
`
)

const { text } = runProbe({ bin: BIN, work, writeData, modDir, dump: DUMP })
const cases = JSON.parse(text).cases.map(c => ({
    ...c,
    shift: SHIFTS[c.shift],
    // Lua's JSON writer turns an empty list into {}
    errors: Array.isArray(c.errors) ? c.errors : [],
}))

console.log(`=== binary: ${versionLine} (mod declared factorio_version ${MOD_FACTORIO_VERSION})\n`)
for (const c of cases) {
    const at = c.exported_position
    console.log(
        `${c.name.padEnd(16)}${c.axis.padEnd(12)}${c.shift.padEnd(29)}` +
            `exported (${at?.x}, ${at?.y}) o=${c.exported_orientation} d=${c.exported_direction}` +
            `  import ${c.import_code}  ghosts ${c.stock_ghosts}  built ${c.stock_built}` +
            `${c.errors.length ? `  ERROR ${c.errors.join('; ')}` : ''}`
    )
}
console.log(`\nraw: ${join(writeData, 'script-output', DUMP)}`)

/*
    A failed build is a legitimate answer for a moved wagon and never for an
    unmoved one, so the controls have to build before the fixture is touched.
*/
const problems = [
    cases.length !== NAMES.length * 2 * SHIFTS.length && `${cases.length} cases in the dump`,
    ...cases.map(c => {
        const bad =
            c.errors.length > 0 ||
            c.import_code !== 0 ||
            c.rails_built !== 11 ||
            (c.shift === 'none' && c.stock_built !== 1)
        return bad && `${c.name}, ${c.axis}, ${c.shift}`
    }),
].filter(Boolean)
if (problems.length) {
    console.error(`\nincomplete run, fixture left alone:\n  ${problems.join('\n  ')}`)
    process.exit(1)
}

if (process.argv.includes('--write-fixture')) {
    writeFileSync(FIXTURE, `${JSON.stringify({ captured_on: versionLine, cases }, null, 4)}\n`)
    console.log(`fixture written: ${FIXTURE}`)
}
