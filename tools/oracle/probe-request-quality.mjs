/*
    Issue #503. Which qualities can a chest request? A filter with a name and no
    quality, or with a comparator other than `=`, imports without complaint. This
    asks what the built chest then requests and what robots bring it, which
    decides what the editor should offer on a chest.

    One network per case: a roboport, robots, a passive provider holding 10 each of
    normal, rare and legendary iron plates, and a requester asking for 30. The
    request comes from an imported blueprint, since that is what the editor
    writes. `= normal` and `= rare` are the controls: one quality each, 10 plates.

    The last two cases ask for the same item in two slots (#710): at two
    qualities, then twice at one.

    `on_tick` needs a running game, so this creates a save and benchmarks it.

    Usage: node tools/oracle/probe-request-quality.mjs [--write-fixture]
*/
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { factorioBin, factorioReadData, prepareProbe } from './factorio-probe.mjs'

const DUMP = 'request-quality.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', DUMP)
const binary = spawnSync(factorioBin, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0]
const [major, minor, patch] = /Version: (\d+)\.(\d+)\.(\d+)/.exec(binary).slice(1).map(Number)
const TICKS = 3600

const NORMAL = { quality: 'normal', comparator: '=' }
const RARE = { quality: 'rare', comparator: '=' }
const CASES = {
    bare: [{}],
    '= normal': [NORMAL],
    '= rare': [RARE],
    '≥ rare': [{ quality: 'rare', comparator: '≥' }],
    '≠ normal': [{ quality: 'normal', comparator: '≠' }],
    '= normal and = rare': [NORMAL, RARE],
    '= rare twice': [RARE, RARE],
}
const encode = slots =>
    '0' +
    deflateSync(
        JSON.stringify({
            blueprint: {
                item: 'blueprint',
                version: major * 2 ** 48 + minor * 2 ** 32 + patch * 2 ** 16,
                entities: [
                    {
                        entity_number: 1,
                        name: 'requester-chest',
                        position: { x: 0.5, y: 0.5 },
                        request_filters: {
                            sections: [
                                {
                                    index: 1,
                                    filters: slots.map((fields, i) => ({
                                        index: i + 1,
                                        name: 'iron-plate',
                                        count: 30,
                                        ...fields,
                                    })),
                                },
                            ],
                        },
                    },
                ],
            },
        })
    ).toString('base64')

const { work, writeData, modDir, modPath } = prepareProbe({
    name: 'bp_request_quality',
    version: '0.0.1',
    title: 'Which qualities a chest can request',
    author: 'oracle',
    factorio_version: `${major}.${minor}`,
    dependencies: ['base', 'quality', 'space-age'],
})
writeFileSync(
    join(modPath, 'control.lua'),
    `
local CASES = {${Object.entries(CASES)
        .map(
            ([label, f]) => `{${JSON.stringify(label)}, ${JSON.stringify(encode(f))}, ${f.length}}`
        )
        .join(',')}}
local function slot_of(e, n)
  local v = e.get_logistic_sections().get_section(1).get_slot(n or 1)
  return {value = v.value, min = v.min}
end
script.on_init(function()
  local s, f = game.surfaces[1], game.forces.player
  f.research_all_technologies()
  s.request_to_generate_chunks({600, 0}, 21)
  s.force_generate_chunk_requests()
  storage.cases = {}
  local inv = game.create_inventory(1)
  for i, c in ipairs(CASES) do
    -- Far enough apart that no two roboports share a network.
    local x = (i - 1) * 200
    for _, e in pairs(s.find_entities({{x - 20, -20}, {x + 20, 20}})) do e.destroy() end
    local tiles = {}
    for tx = x - 20, x + 20 do for ty = -20, 20 do tiles[#tiles + 1] = {name = "grass-1", position = {tx, ty}} end end
    s.set_tiles(tiles)
    local power = s.create_entity{name = "electric-energy-interface", position = {x - 8, -8}, force = f}
    power.power_production, power.electric_buffer_size, power.energy = 1e9, 1e10, 1e10
    s.create_entity{name = "substation", position = {x - 5, -5}, force = f}
    local port = s.create_entity{name = "roboport", position = {x, 0}, force = f}
    port.insert{name = "logistic-robot", count = 20}
    local from = s.create_entity{name = "passive-provider-chest", position = {x + 6.5, 0.5}, force = f}
    for _, q in pairs({"normal", "rare", "legendary"}) do from.insert{name = "iron-plate", count = 10, quality = q} end
    inv[1].set_stack{name = "blueprint"}
    local code = inv[1].import_stack(c[2])
    local ghost = inv[1].build_blueprint{surface = s, force = f, position = {x + 10.5, 0.5}, build_mode = defines.build_mode.forced}[1]
    local _, to = ghost.revive()
    local built = slot_of(to)
    local case = {label = c[1], code = code, built = built, to = to, port = port}
    if c[3] == 2 then
      case.second = slot_of(to, 2)
    else
      -- Asked for by script as well, because the engine says why it refuses.
      local slot = slot_of(to)
      slot.min = 30
      local ok, err = pcall(function() to.get_logistic_sections().get_section(1).set_slot(1, slot) end)
      case.set, case.request = ok and "ok" or tostring(err), slot_of(to)
    end
    storage.cases[i] = case
  end
end)
script.on_event(defines.events.on_tick, function(ev)
  if ev.tick ~= ${TICKS} then return end
  local out = {}
  for i, c in ipairs(storage.cases) do
    local got = {}
    for _, item in pairs(c.to.get_inventory(defines.inventory.chest).get_contents()) do got[item.quality] = item.count end
    out[i] = {label = c.label, code = c.code, built = c.built, second = c.second, set = c.set, request = c.request, powered = c.port.energy > 0, delivered = got}
  end
  helpers.write_file("${DUMP}", helpers.table_to_json(out))
end)`
)

const config = join(work, 'config.ini')
writeFileSync(
    config,
    `[path]\nread-data=${factorioReadData(factorioBin)}\nwrite-data=${writeData}\n`
)
const save = join(work, 'probe.zip')
const common = ['--mod-directory', modDir, '--config', config]
let log = ''
for (const args of [
    ['--create', save],
    ['--benchmark', save, '--benchmark-ticks', String(TICKS + 10)],
]) {
    const run = spawnSync(factorioBin, [...args, ...common], { encoding: 'utf8', timeout: 90_000 })
    log += run.stdout + run.stderr
}
const dumpPath = join(writeData, 'script-output', DUMP)
if (!existsSync(dumpPath)) throw new Error(`no dump:\n${log.slice(-3000)}`)
const cases = JSON.parse(readFileSync(dumpPath, 'utf8'))
console.log(binary)
for (const c of cases) console.log(JSON.stringify(c))

if (process.argv.includes('--write-fixture')) {
    writeFileSync(FIXTURE, JSON.stringify({ issue: 503, binary, cases }, null, 4) + '\n')
    console.log(`wrote ${FIXTURE}`)
}
