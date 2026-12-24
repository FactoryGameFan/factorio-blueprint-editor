/*
    Which half of the 2-tile rail grid does each rail sit on, and what does the
    game do with a blueprint whose rails are on the other half (#686)?

    The editor centres an export, then moves it by a tile where that would put
    the rails on the wrong half. It has to know the right half for whichever
    rail it looks at, and that depends on the rail's type and direction.

    1. Every rail and the train stop, in every direction, is put down at the
       four tiles of one grid cell. The game snaps it, so the position it
       reports is the answer. Control: all four must report the same half.
    2. A diagonal track with a locomotive on it is exported by the game, moved
       by whole tiles, and built. Control: the unmoved string builds everything.

    Usage: node tools/oracle/probe-rail-lattice.mjs [--write-fixture]
*/
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const BIN = factorioBin
const MOD = 'rail_lattice'
const DUMP = 'rail-lattice-dump.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/rail-lattice.json')

const versionLine = (spawnSync(BIN, ['--version'], { encoding: 'utf8' }).stdout ?? '')
    .split('\n')[0]
    .trim()
const v = (versionLine.match(/(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1).map(Number)
if (v.length !== 3) {
    console.error(`Could not read a version out of ${BIN}: ${JSON.stringify(versionLine)}`)
    process.exit(1)
}

const { work, writeData, modDir, modPath } = prepareProbe({
    name: MOD,
    version: '0.0.1',
    title: 'Which half of the rail grid each rail sits on',
    author: 'oracle',
    factorio_version: `${v[0]}.${v[1]}`,
    dependencies: ['base', 'elevated-rails'],
})

writeFileSync(
    join(modPath, 'control.lua'),
    `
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

  local out = {rails = {}, moved = {}}
  local TYPES = {"straight-rail", "half-diagonal-rail", "curved-rail-a", "curved-rail-b",
    "legacy-straight-rail", "legacy-curved-rail", "rail-ramp", "elevated-straight-rail",
    "elevated-half-diagonal-rail", "elevated-curved-rail-a", "elevated-curved-rail-b", "train-stop"}
  for name, p in pairs(prototypes.get_entity_filtered{{filter = "type", type = TYPES}}) do
    for direction = 0, 15 do
      local row = {name = name, type = p.type, direction = direction, at = {}}
      for x = 0, 1 do
        for y = 0, 1 do
          clear()
          local e = surface.create_entity{name = name, position = {x, y}, direction = direction, force = force}
          if e then
            row.actual = e.direction
            row.at[#row.at + 1] = {e.position.x % 2, e.position.y % 2}
          end
        end
      end
      out.rails[#out.rails + 1] = row
    end
  end

  clear()
  for i = -6, 6 do
    surface.create_entity{name = "straight-rail", position = {2 * i, 2 * i}, direction = 6, force = force}
  end
  surface.create_entity{name = "locomotive", position = {0, 0}, direction = defines.direction.southeast, force = force}
  local inv = game.create_inventory(2)
  inv[1].set_stack{name = "blueprint"}
  inv[1].create_blueprint{surface = surface, force = force, area = area, include_trains = true}
  local exported = inv[1].export_stack()
  for x = 0, 1 do
    for y = 0, 1 do
      local t = helpers.json_to_table(helpers.decode_string(string.sub(exported, 2)))
      for _, e in pairs(t.blueprint.entities) do
        e.position.x = e.position.x + x
        e.position.y = e.position.y + y
      end
      inv[2].set_stack{name = "blueprint"}
      local row = {move = {x, y}, asked = #t.blueprint.entities}
      row.code = inv[2].import_stack("0" .. helpers.encode_string(helpers.table_to_json(t)))
      row.imported = #(inv[2].get_blueprint_entities() or {})
      clear()
      local ghosts = inv[2].build_blueprint{surface = surface, force = force, position = {0, 0},
        build_mode = defines.build_mode.forced}
      row.ghosts = #ghosts
      for pass = 1, 2 do
        for _, g in pairs(ghosts) do
          if g.valid and (pass == 2) == (g.ghost_name == "locomotive") then g.revive() end
        end
      end
      row.rails = #surface.find_entities_filtered{area = area, name = "straight-rail"}
      row.locomotives = #surface.find_entities_filtered{area = area, name = "locomotive"}
      out.moved[#out.moved + 1] = row
    end
  end
  helpers.write_file("${DUMP}", helpers.table_to_json(out))
  error("DUMPED-OK")
end)
`
)

const { text } = runProbe({ bin: BIN, work, writeData, modDir, dump: DUMP })
const { rails, moved } = JSON.parse(text)
console.log(`=== binary: ${versionLine}\n`)
const halves = r => [...new Set((Array.isArray(r.at) ? r.at : []).map(String))]
for (const r of rails)
    console.log(
        `${r.name.padEnd(28)}${String(r.direction).padEnd(4)}-> ${String(r.actual ?? '-').padEnd(4)}${halves(r).join(' ') || 'not placed'}`
    )
for (const m of moved) console.log(JSON.stringify(m))

const problems = [
    ...rails
        .filter(r => halves(r).length > 1)
        .map(r => `${r.name} ${r.direction} sits on more than one half`),
    !(moved[0].rails === moved[0].asked - 1 && moved[0].locomotives === 1) &&
        'the unmoved diagonal track did not build',
].filter(Boolean)
if (problems.length) {
    console.error(`\ncontrols failed, fixture left alone:\n  ${problems.join('\n  ')}`)
    process.exit(1)
}

if (process.argv.includes('--write-fixture')) {
    const placed = rails
        .filter(r => halves(r).length === 1 && r.actual === r.direction)
        .map(r => ({ name: r.name, type: r.type, direction: r.direction, half: r.at[0] }))
    writeFileSync(
        FIXTURE,
        `${JSON.stringify({ captured_on: versionLine, rails: placed, moved }, null, 4)}\n`
    )
    console.log(`\nfixture written: ${FIXTURE}`)
}
