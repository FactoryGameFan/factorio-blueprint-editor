/*
    Issue #503. What does putting an entity over another do to the quality?

    `replace`: `create_entity` with `fast_replace`, which is what a hand does. The
    old entity holds a recipe, module, filter or request, so what the new one
    keeps shows in the blueprint made of it.

    `paste`: `build_blueprint` over an entity of the same name at another quality,
    in each build mode. An entity that is to change is marked for upgrade.

    That a player's hand and paste act like these calls is inferred. The headless
    build has no player.

    Usage: node tools/oracle/probe-replace-quality.mjs [--write-fixture]
*/
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const DUMP = 'replace-quality.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', DUMP)
const binary = spawnSync(factorioBin, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0]
const [major, minor] = /Version: (\d+)\.(\d+)/.exec(binary).slice(1)

const { work, writeData, modDir, modPath } = prepareProbe({
    name: 'bp_replace_quality',
    version: '0.0.1',
    title: 'What replacing an entity does to its quality',
    author: 'oracle',
    factorio_version: `${major}.${minor}`,
    dependencies: ['base', 'quality', 'space-age'],
})
writeFileSync(
    join(modPath, 'control.lua'),
    `
script.on_init(function()
  local s, f = game.surfaces[1], game.forces.player
  f.research_all_technologies()
  local out = {replace = {}, paste = {}}
  local inv = game.create_inventory(1)
  local function clear()
    for _, e in pairs(s.find_entities({{-10, -10}, {10, 10}})) do e.destroy() end
  end
  local function place(name, quality)
    return s.create_entity{name = name, quality = quality, position = {0.5, 0.5}, force = f}
  end
  local function capture()
    inv[1].set_stack{name = "blueprint"}
    inv[1].create_blueprint{surface = s, force = f, area = {{-5, -5}, {5, 5}}}
    return inv[1].get_blueprint_entities()
  end
  for _, c in pairs({
    {"assembling-machine-3", "rare", "assembling-machine-3", "normal", 0},
    {"assembling-machine-3", "normal", "assembling-machine-3", "rare", 0},
    {"assembling-machine-2", "rare", "assembling-machine-3", "normal", 0},
    {"assembling-machine-2", "rare", "assembling-machine-3", "epic", 0},
    {"fast-inserter", "normal", "fast-inserter", "epic", 0},
    {"fast-inserter", "normal", "fast-inserter", "epic", 4},
    {"requester-chest", "normal", "requester-chest", "epic", 0},
    {"transport-belt", "rare", "fast-transport-belt", "normal", 4},
    {"straight-rail", "normal", "straight-rail", "rare", 0},
    {"medium-electric-pole", "normal", "medium-electric-pole", "rare", 0},
  }) do
    clear()
    local a = place(c[1], c[2])
    local held = {name = "coal", quality = "rare", comparator = "="}
    if a.type == "assembling-machine" then
      a.set_recipe("electronic-circuit", "epic")
      a.get_module_inventory().insert{name = "speed-module", count = 1, quality = "rare"}
    elseif a.type == "inserter" then
      a.use_filters = true
      a.set_filter(1, held)
    elseif a.type == "logistic-container" then
      a.get_logistic_sections().get_section(1).set_slot(1, {value = held, min = 7})
    end
    s.create_entity{name = c[3], quality = c[4], position = a.position, direction = c[5], force = f, fast_replace = true, spill = false}
    local entities = capture()
    for _, e in pairs(entities) do e.position = nil end
    out.replace[#out.replace + 1] = {from = c[1], from_quality = c[2], to = c[3], to_quality = c[4], direction = c[5], entities = entities}
  end
  for _, mode in pairs({"normal", "forced", "superforced"}) do
    for _, c in pairs({{"normal", "rare"}, {"rare", "normal"}, {"rare", "rare"}}) do
      clear()
      place("assembling-machine-3", c[2])
      capture()
      clear()
      local a = place("assembling-machine-3", c[1])
      inv[1].build_blueprint{surface = s, force = f, position = {0.5, 0.5}, build_mode = defines.build_mode[mode]}
      local target, quality
      if a.valid and a.to_be_upgraded() then target, quality = a.get_upgrade_target() end
      out.paste[#out.paste + 1] = {mode = mode, over = c[1], pasted = c[2], stays = a.valid,
        ghosts = s.count_entities_filtered{name = "entity-ghost"}, becomes = quality and quality.name or nil}
    end
  end
  helpers.write_file("${DUMP}", helpers.table_to_json(out))
  error("DUMPED-OK")
end)`
)
const { dumpPath } = runProbe({ bin: factorioBin, work, writeData, modDir, dump: DUMP })
const { replace, paste } = JSON.parse(readFileSync(dumpPath, 'utf8'))
console.log(binary)
for (const c of replace)
    console.log(c.from, c.from_quality, '->', c.to, c.to_quality, JSON.stringify(c.entities))
for (const c of paste) console.log(JSON.stringify(c))

if (process.argv.includes('--write-fixture')) {
    writeFileSync(FIXTURE, JSON.stringify({ issue: 503, binary, replace, paste }, null, 4) + '\n')
    console.log(`wrote ${FIXTURE}`)
}
