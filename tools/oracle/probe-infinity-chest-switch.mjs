/*
    What switching an infinity chest's logistic mode does to its requests, and
    what copying settings carries between chests (#611).

    probe-infinity-chest-modes.mjs measured how each mode is stored. This asks
    what happens between them:

    1. Switch. A chest in each mode is filled as far as that mode allows, then
       switched to each other mode, blueprinted, switched back and blueprinted
       again. A few chains of three modes follow, among them a storage filter,
       which only a copy from a storage chest can set.
    2. Copy. `copy_settings` from a chest in each mode onto a chest in each
       mode that holds a request of its own, and between infinity chests and
       the ordinary logistic chests, and from an assembling machine.

    Needs Factorio 2.1.

    Usage: node tools/oracle/probe-infinity-chest-switch.mjs
           node tools/oracle/probe-infinity-chest-switch.mjs --write-fixture && vp check --fix
*/
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareProbe, runProbe } from './factorio-probe.mjs'

const probe = prepareProbe({
    name: 'fbe-infinity-switch',
    title: 'FBE infinity chest switch',
    factorio_version: '2.1',
    dependencies: ['base'],
})
writeFileSync(
    join(probe.modPath, 'control.lua'),
    `
local MODES = {"none", "active_provider", "passive_provider", "storage", "requester", "buffer"}
local CHESTS = {"requester-chest", "buffer-chest", "storage-chest", "passive-provider-chest"}
script.on_init(function()
  local surface, force = game.surfaces[1], "player"
  surface.request_to_generate_chunks({0, 0}, 3)
  surface.force_generate_chunk_requests()
  for _, e in pairs(surface.find_entities()) do
    if e.valid and e.type ~= "character" then e.destroy() end
  end
  local tiles = {}
  for x = -10, 20 do for y = -5, 5 do tiles[#tiles + 1] = {name = "concrete", position = {x, y}} end end
  surface.set_tiles(tiles)
  local inv = game.create_inventory(1)

  local function set_mode(e, mode)
    e.override_logistic_mode = mode ~= "none" and defines.logistic_mode[mode] or nil
  end
  local function fill(e, item)
    local s = e.get_logistic_sections()
    if s then
      local a = s.sections_count > 0 and s.get_section(1) or s.add_section()
      a.set_slot(1, {value = {type = "item", name = item, quality = "normal"}, min = 10})
    end
    pcall(function() e.request_from_buffers = true end)
    pcall(function() e.storage_filter = item end)
  end
  local function make(name, mode, x, item)
    local e = surface.create_entity{name = name, position = {x + 0.5, 0.5}, force = force}
    if name == "infinity-chest" then
      e.set_infinity_container_filter(1, {name = item, count = 50, mode = "at-least"})
      set_mode(e, mode)
    end
    fill(e, item)
    return e
  end
  local function read(e)
    local p = e.position
    inv[1].set_stack{name = "blueprint"}
    inv[1].create_blueprint{surface = surface, force = force, area = {{p.x - 0.4, p.y - 0.4}, {p.x + 0.4, p.y + 0.4}}}
    local b = inv[1].get_blueprint_entities()[1]
    b.entity_number, b.position, b.name = nil, nil, nil
    return b
  end

  local out = {switches = {}, copies = {}}
  for _, from in ipairs(MODES) do for _, to in ipairs(MODES) do if from ~= to then
    local e = make("infinity-chest", from, 0, "iron-plate")
    local row = {from = from, to = to, before = read(e)}
    set_mode(e, to)
    row.after = read(e)
    set_mode(e, from)
    row.back = read(e)
    e.destroy()
    out.switches[#out.switches + 1] = row
  end end end

  out.chains = {}
  local function chain(e, modes)
    local row = {modes = modes, steps = {read(e)}}
    for i = 2, #modes do
      set_mode(e, modes[i])
      row.steps[i] = read(e)
    end
    e.destroy()
    out.chains[#out.chains + 1] = row
  end
  for _, modes in ipairs({
    {"requester", "none", "buffer", "requester"},
    {"requester", "buffer", "none", "requester"},
    {"requester", "storage", "buffer", "storage"},
    {"buffer", "none", "requester", "none"},
  }) do
    chain(make("infinity-chest", modes[1], 0, "iron-plate"), modes)
  end
  for _, modes in ipairs({{"storage", "none", "storage"}, {"storage", "requester", "storage"}}) do
    local a, b = make("storage-chest", nil, 4, "iron-plate"), make("infinity-chest", "storage", 0, "coal")
    b.copy_settings(a)
    a.destroy()
    chain(b, modes)
  end

  local function copy(a, b, from, to)
    local row = {from = from, to = to, source = read(a), before = read(b)}
    local ok, err = pcall(function() b.copy_settings(a) end)
    row.error = not ok and tostring(err) or nil
    row.after = read(b)
    a.destroy() b.destroy()
    out.copies[#out.copies + 1] = row
  end
  for _, from in ipairs(MODES) do for _, to in ipairs(MODES) do
    copy(make("infinity-chest", from, 0, "iron-plate"), make("infinity-chest", to, 4, "coal"), from, to)
  end end
  for _, chest in ipairs(CHESTS) do for _, mode in ipairs(MODES) do
    copy(make(chest, nil, 0, "iron-plate"), make("infinity-chest", mode, 4, "coal"), chest, mode)
    copy(make("infinity-chest", mode, 0, "iron-plate"), make(chest, nil, 4, "coal"), mode, chest)
  end end
  for _, mode in ipairs(MODES) do
    local a = surface.create_entity{name = "assembling-machine-1", position = {-3.5, 0.5}, force = force}
    a.set_recipe("iron-gear-wheel")
    copy(a, make("infinity-chest", mode, 4, "coal"), "assembling-machine-1", mode)
  end

  helpers.write_file("infinity-chest-switch.json", helpers.table_to_json(out))
  error("DUMPED-OK")
end)
`
)

const { result, text } = runProbe({ ...probe, dump: 'infinity-chest-switch.json' })
const dump = JSON.parse(text)
const requests = r =>
    (Array.isArray(r?.sections) ? r.sections : [])
        .map(s => (Array.isArray(s.filters) ? s.filters.map(f => f.name).join('+') : '-'))
        .join('|') + (r?.request_from_buffers ? ' rfb' : '')
const brief = e =>
    [
        e.override_logistic_mode ?? 'none',
        `inf:${e.infinity_settings?.filters?.[0]?.name}`,
        e.request_filters && `req[${requests(e.request_filters)}]`,
        e.saved_request_filters && `saved[${requests(e.saved_request_filters)}]`,
        e.saved_storage_filters && `savedStorage[${requests(e.saved_storage_filters)}]`,
        e.saved_request_from_buffers !== undefined && `savedRfb:${e.saved_request_from_buffers}`,
    ]
        .filter(Boolean)
        .join(' ')
for (const s of dump.switches) {
    console.log(
        `switch ${s.from} -> ${s.to}\n   ${brief(s.before)}\n   ${brief(s.after)}\n   ${brief(s.back)}`
    )
}
for (const c of dump.chains) {
    console.log(`chain ${c.modes.join(' -> ')}\n   ${c.steps.map(brief).join('\n   ')}`)
}
for (const c of dump.copies) {
    console.log(`copy ${c.from} onto ${c.to}: ${c.error ?? ''}\n   ${brief(c.after)}`)
}

if (process.argv.includes('--write-fixture')) {
    const path = join(
        dirname(fileURLToPath(import.meta.url)),
        'fixtures',
        'infinity-chest-switch.json'
    )
    const fixture = {
        question:
            'What does switching the logistic mode of an infinity chest, or copying settings onto it, do to its requests?',
        issue: 611,
        probe: 'tools/oracle/probe-infinity-chest-switch.mjs',
        binary: /Factorio \d.*/.exec(result.stdout ?? '')?.[0],
        ...dump,
    }
    writeFileSync(path, `${JSON.stringify(fixture, null, 4)}\n`)
    console.log(`wrote ${path}`)
}
