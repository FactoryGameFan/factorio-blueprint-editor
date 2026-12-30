// Which wires a paste makes to an entity already on the map. Each case is a
// blueprint of two wired entities 4 tiles apart. The first one lands on the
// entity on the map, and the second one on open ground.

// Usage: FACTORIO_BIN=... node tools/oracle/probe-paste-onto-existing.mjs [--write-fixture]

import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const DUMP = 'paste-onto-existing-dump.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/paste-onto-existing.json')
// The game skips a mod made for another major.minor without saying so.
const reported = spawnSync(factorioBin, ['--version'], { encoding: 'utf8' }).stdout ?? ''
const found = /(\d+)\.(\d+)\.(\d+)/.exec(reported.split('\n')[0])
if (!found) throw new Error(`Could not read a version out of ${factorioBin}`)
const [major, minor, patch] = found.slice(1).map(Number)

const RED = 1
const COPPER = 5
const CASES = [
    { label: 'nothing there', name: 'small-lamp' },
    { label: 'identical lamp', name: 'small-lamp', there: {} },
    { label: 'lamp of another quality', name: 'small-lamp', there: { quality: 'rare' } },
    { label: 'identical inserter', name: 'inserter', there: {} },
    { label: 'inserter facing another way', name: 'inserter', there: { direction: 4 } },
    { label: 'another inserter', name: 'inserter', there: { name: 'fast-inserter' } },
    { label: 'identical pole, red', name: 'medium-electric-pole', there: {} },
    { label: 'identical pole, copper', name: 'medium-electric-pole', there: {}, wire: COPPER },
    { label: 'identical pole, red, to the south', name: 'medium-electric-pole', there: {}, dy: 4 },
    { label: 'identical pole, no wire', name: 'medium-electric-pole', there: {}, wire: null },
].map(({ wire = RED, dy = 0, ...c }) => ({
    ...c,
    bp: `0${deflateSync(
        JSON.stringify({
            blueprint: {
                item: 'blueprint',
                version: major * 2 ** 48 + minor * 2 ** 32 + patch * 2 ** 16,
                entities: [0, 1].map(i => ({
                    entity_number: i + 1,
                    name: c.name,
                    position: { x: 0.5 + (dy ? 0 : 4 * i), y: 0.5 + dy * i },
                })),
                wires: wire ? [[1, wire, 2, wire]] : [],
            },
        })
    ).toString('base64')}`,
}))
const lua = c =>
    `{label='${c.label}',bp='${c.bp}'${
        c.there
            ? `,there={name='${c.there.name ?? c.name}',quality='${c.there.quality ?? 'normal'}',direction=${c.there.direction ?? 0}}`
            : ''
    }}`

const { work, writeData, modDir, modPath } = prepareProbe({
    name: 'paste_onto_existing',
    title: 'Paste onto an existing entity',
    factorio_version: `${major}.${minor}`,
    dependencies: ['base', 'quality'],
})
writeFileSync(
    join(modPath, 'control.lua'),
    `
local CASES = {${CASES.map(lua).join(',\n')}}
local AREA = {{-30,-30},{30,30}}
script.on_init(function()
  local s = game.surfaces[1]
  s.request_to_generate_chunks({0,0},4) s.force_generate_chunk_requests()
  local tiles = {}
  for x=-30,30 do for y=-30,30 do tiles[#tiles+1]={name='grass-1',position={x,y}} end end
  s.set_tiles(tiles)
  local function clear() for _,e in pairs(s.find_entities_filtered{area=AREA}) do e.destroy() end end
  local inv = game.create_inventory(1)
  local function build(bp)
    inv[1].set_stack{name='blueprint'} inv[1].import_stack(bp)
    return inv[1].build_blueprint{surface=s, force='player', position={0,0}, build_mode=defines.build_mode.normal}
  end
  local out = {version=script.active_mods.base, cases={}}
  for _,c in ipairs(CASES) do
    -- A first build on open ground finds where the first entity lands.
    clear()
    local at
    for _,g in pairs(build(c.bp)) do
      if not at or g.position.x + g.position.y < at.x + at.y then at = g.position end
    end
    clear()
    if c.there then
      local e = s.create_entity{name=c.there.name, quality=c.there.quality, direction=c.there.direction, position=at, force='player'}
      if not e then error('not created: '..c.label) end
    end
    local built, wires = #build(c.bp), {}
    for _,e in pairs(s.find_entities_filtered{area=AREA, force='player'}) do
      if e.position.x == at.x and e.position.y == at.y then
        for id,k in pairs(e.get_wire_connectors(false)) do
          for _,w in pairs(k.connections) do
            wires[#wires+1] = {from=id, to=w.target.wire_connector_id, dx=w.target.owner.position.x - at.x, dy=w.target.owner.position.y - at.y}
          end
        end
      end
    end
    out.cases[#out.cases+1] = {label=c.label, built=built, wires=wires}
  end
  helpers.write_file('${DUMP}', helpers.table_to_json(out))
  error('DUMPED-OK')
end)
`
)
const out = JSON.parse(runProbe({ work, writeData, modDir, dump: DUMP }).text)
if (process.argv.includes('--write-fixture'))
    writeFileSync(FIXTURE, `${JSON.stringify(out, null, 1)}\n`)
else console.log(JSON.stringify(out))
