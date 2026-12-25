/*
    Issue #503. Two questions about quality on a filter or a request.

    `paste`: when a machine's settings are pasted onto a chest or an inserter,
    what quality and comparator do the requests or filters get? Read back as the
    blueprint would store them. Each target starts out holding something else, so
    a paste that did nothing would show.

    `chests`: what a storage chest gives and takes in a paste (#707). It is a
    logistic chest like the others, but holds one filter and requests nothing.
    A chest source also has its inventory limited, which a blueprint writes as bar 4.

    `imports`: does the game take a blueprint whose filter has a quality and no
    comparator? #497 measured item filters. This covers splitter filters,
    requests and constant combinator signals. Each shape also goes in complete and
    with neither field; those two are the controls that must import.

    Usage: node tools/oracle/probe-filter-quality.mjs [--write-fixture]
*/
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const DUMP = 'filter-quality.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', DUMP)
const binary = spawnSync(factorioBin, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0]
const [major, minor, patch] = /Version: (\d+)\.(\d+)\.(\d+)/.exec(binary).slice(1).map(Number)

const SHAPES = {
    splitter: f => ({ name: 'splitter', position: { x: 1, y: 0.5 }, filter: f }),
    inserter: f => ({
        name: 'fast-inserter',
        position: { x: 0.5, y: 0.5 },
        use_filters: true,
        filters: [{ index: 1, ...f }],
    }),
    request: f => ({
        name: 'requester-chest',
        position: { x: 0.5, y: 0.5 },
        request_filters: { sections: [{ index: 1, filters: [{ index: 1, count: 10, ...f }] }] },
    }),
    signal: f => ({
        name: 'constant-combinator',
        position: { x: 0.5, y: 0.5 },
        control_behavior: {
            sections: { sections: [{ index: 1, filters: [{ index: 1, count: 5, ...f }] }] },
        },
    }),
}
const FIELDS = {
    bare: {},
    complete: { quality: 'rare', comparator: '=' },
    'no comparator': { quality: 'rare' },
}
const imports = Object.entries(SHAPES).flatMap(([shape, entity]) =>
    Object.entries(FIELDS).map(([fields, extra]) => ({
        shape,
        fields,
        entity: { entity_number: 1, ...entity({ name: 'iron-plate', ...extra }) },
    }))
)
const encode = entity =>
    '0' +
    deflateSync(
        JSON.stringify({
            blueprint: {
                item: 'blueprint',
                version: major * 2 ** 48 + minor * 2 ** 32 + patch * 2 ** 16,
                entities: [entity],
            },
        })
    ).toString('base64')

const { work, writeData, modDir, modPath } = prepareProbe({
    name: 'bp_filter_quality',
    version: '0.0.1',
    title: 'Quality on filters and requests',
    author: 'oracle',
    factorio_version: `${major}.${minor}`,
    dependencies: ['base', 'quality', 'space-age'],
})

writeFileSync(
    join(modPath, 'control.lua'),
    `
local IMPORTS = {${imports.map(c => JSON.stringify(encode(c.entity))).join(',')}}
script.on_init(function()
  local s, f = game.surfaces[1], game.forces.player
  f.research_all_technologies()
  local inv = game.create_inventory(1)
  local out = {paste = {}, chests = {}, codes = {}}
  for _, target in pairs({"requester-chest", "buffer-chest", "storage-chest", "fast-inserter"}) do
    for _, quality in pairs({"normal", "rare", "legendary"}) do
      local a = s.create_entity{name = "assembling-machine-3", position = {0.5, 0.5}, force = f}
      a.set_recipe("electronic-circuit", quality)
      local b = s.create_entity{name = target, position = {10.5, 0.5}, force = f}
      local held = {name = "coal", quality = "epic", comparator = "="}
      if target == "fast-inserter" then b.set_filter(1, held)
      elseif target == "storage-chest" then b.set_filter(1, held)
      else b.get_logistic_sections().get_section(1).set_slot(1, {value = held, min = 7}) end
      b.copy_settings(a)
      inv[1].set_stack{name = "blueprint"}
      inv[1].create_blueprint{surface = s, force = f, area = {{10, 0}, {11, 1}}}
      local e = inv[1].get_blueprint_entities()[1]
      out.paste[#out.paste + 1] = {target = target, quality = quality,
        filters = e.filters or (e.request_filters and e.request_filters.sections[1].filters)}
      a.destroy() b.destroy()
    end
  end
  local function hold(e, name)
    local held = {name = name, quality = "epic", comparator = "="}
    if e.name == "passive-provider-chest" then return end
    if e.name == "storage-chest" then e.set_filter(1, held)
    else e.get_logistic_sections().get_section(1).set_slot(1, {value = held, min = 7}) end
  end
  for _, pair in pairs({
    {"assembling-machine-3", "storage-chest"}, {"assembling-machine-3", "requester-chest"},
    {"requester-chest", "storage-chest"}, {"buffer-chest", "storage-chest"},
    {"storage-chest", "requester-chest"}, {"storage-chest", "buffer-chest"},
    {"storage-chest", "storage-chest"}, {"requester-chest", "buffer-chest"},
    {"passive-provider-chest", "storage-chest"}, {"passive-provider-chest", "requester-chest"},
  }) do
    for _, empty in pairs({false, true}) do
      local a = s.create_entity{name = pair[1], position = {0.5, 0.5}, force = f}
      local b = s.create_entity{name = pair[2], position = {10.5, 0.5}, force = f}
      if not empty then
        if pair[1] == "assembling-machine-3" then a.set_recipe("electronic-circuit", "rare") else hold(a, "stone") end
      end
      if pair[1] ~= "assembling-machine-3" then a.get_inventory(defines.inventory.chest).set_bar(5) end
      hold(b, "coal")
      b.copy_settings(a)
      inv[1].set_stack{name = "blueprint"}
      inv[1].create_blueprint{surface = s, force = f, area = {{10, 0}, {11, 1}}}
      local e = inv[1].get_blueprint_entities()[1]
      out.chests[#out.chests + 1] = {source = pair[1], empty = empty, target = pair[2], bar = e.bar,
        filters = e.request_filters and e.request_filters.sections and e.request_filters.sections[1].filters or "none"}
      a.destroy() b.destroy()
    end
  end
  for i, str in ipairs(IMPORTS) do
    inv[1].set_stack{name = "blueprint"}
    out.codes[i] = inv[1].import_stack(str)
  end
  helpers.write_file("${DUMP}", helpers.table_to_json(out))
  error("DUMPED-OK")
end)`
)
const { dumpPath } = runProbe({ bin: factorioBin, work, writeData, modDir, dump: DUMP })
const { paste, chests, codes } = JSON.parse(readFileSync(dumpPath, 'utf8'))
const measured = imports.map((c, i) => ({ ...c, code: codes[i] }))
console.log(binary)
for (const p of paste)
    console.log(p.target.padEnd(16), p.quality.padEnd(10), JSON.stringify(p.filters))
for (const c of chests)
    console.log(
        c.source,
        c.empty ? '(empty)' : '',
        '->',
        c.target,
        'bar',
        c.bar,
        JSON.stringify(c.filters)
    )
for (const c of measured) console.log(c.shape.padEnd(10), c.fields.padEnd(14), c.code)

if (process.argv.includes('--write-fixture')) {
    writeFileSync(
        FIXTURE,
        JSON.stringify({ issue: 503, binary, paste, chests, imports: measured }, null, 4) + '\n'
    )
    console.log(`wrote ${FIXTURE}`)
}
