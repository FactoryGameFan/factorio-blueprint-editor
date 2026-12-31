// How far apart two entities can be and still take a wire. A row of the answer
// is one dy. Each character is one dx: 1 reaches, 0 does not, and a dot means
// that the second entity did not fit.

// Usage: FACTORIO_BIN=... node tools/oracle/probe-wire-reach.mjs [--write-fixture]

import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const DUMP = 'wire-reach-dump.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/wire-reach.json')
// The game skips a mod made for another major.minor without saying so.
const reported = spawnSync(factorioBin, ['--version'], { encoding: 'utf8' }).stdout ?? ''
const found = /(\d+)\.(\d+)\.(\d+)/.exec(reported.split('\n')[0])
if (!found) throw new Error(`Could not read a version out of ${factorioBin}`)

const lamp = { name: 'small-lamp' }
const pole = { name: 'medium-electric-pole' }
const legendary = e => ({ ...e, quality: 'legendary' })
const COPPER = 'pole_copper'
const PAIRS = [
    [lamp, lamp],
    [legendary(lamp), legendary(lamp)],
    [{ name: 'inserter' }, lamp],
    [{ name: 'inserter', direction: 4 }, lamp],
    [{ name: 'storage-tank' }, { name: 'inserter' }],
    [{ name: 'decider-combinator', wire: 'combinator_input_red' }, lamp],
    [{ name: 'decider-combinator', wire: 'combinator_input_red', direction: 4 }, lamp],
    [{ name: 'assembling-machine-3' }, { name: 'transport-belt' }],
    [pole, lamp],
    [legendary(pole), lamp],
    [{ name: 'big-electric-pole' }, { name: 'storage-tank' }],
    [pole, pole],
    ...[
        [legendary(pole), legendary(pole)],
        [{ name: 'small-electric-pole' }, { name: 'small-electric-pole' }],
        [{ name: 'substation' }, { name: 'substation' }],
        [{ name: 'substation' }, legendary(pole)],
        [{ name: 'big-electric-pole' }, { name: 'big-electric-pole' }],
        [{ name: 'power-switch', wire: 'power_switch_left_copper' }, pole],
        [
            { ...legendary({ name: 'power-switch' }), wire: 'power_switch_left_copper' },
            legendary(pole),
        ],
    ].map(pair => pair.map(e => ({ wire: COPPER, ...e }))),
]
const NAMES = [
    'small-electric-pole',
    'medium-electric-pole',
    'substation',
    'big-electric-pole',
    'power-switch',
    'small-lamp',
]
const lua = ({ name, wire = 'circuit_red', quality = 'normal', direction = 0 }) =>
    `{name='${name}',wire='${wire}',quality='${quality}',direction=${direction}}`

const { work, writeData, modDir, modPath } = prepareProbe({
    name: 'wire_reach',
    title: 'How far a wire reaches',
    factorio_version: `${found[1]}.${found[2]}`,
    dependencies: ['base', 'quality'],
})
writeFileSync(
    join(modPath, 'control.lua'),
    `
local PAIRS = {${PAIRS.map(([a, b]) => `{${lua(a)},${lua(b)}}`).join(',\n')}}
local NAMES = {${NAMES.map(n => `'${n}'`).join(',')}}
script.on_init(function()
  local s, W = game.surfaces[1], defines.wire_connector_id
  s.request_to_generate_chunks({20,20},4) s.force_generate_chunk_requests()
  local tiles = {}
  for x=-20,70 do for y=-20,70 do tiles[#tiles+1]={name='grass-1',position={x,y}} end end
  s.set_tiles(tiles)
  for _,e in pairs(s.find_entities()) do e.destroy() end
  local function make(e, x, y)
    return s.create_entity{name=e.name, quality=e.quality, direction=e.direction, position={x,y}, force='player'}
  end
  local out = {version=script.active_mods.base, reach={}, pairs={}}
  for _,n in ipairs(NAMES) do
    out.reach[n] = {}
    for _,q in ipairs({'normal','uncommon','rare','epic','legendary'}) do
      local p = prototypes.entity[n]
      out.reach[n][q] = math.max(p.get_max_wire_distance(q), p.get_max_circuit_wire_distance(q))
    end
  end
  for _,c in ipairs(PAIRS) do
    local a, offset, rows = make(c[1], 0, 0), nil, {}
    for dy=0,34 do
      local row = ''
      for dx=0,34 do
        local b = s.can_place_entity{name=c[2].name, direction=c[2].direction, position={dx,dy}, force='player'} and make(c[2], dx, dy)
        if b then
          local x, y = b.position.x - a.position.x - dx, b.position.y - a.position.y - dy
          offset = offset or {x, y}
          if offset[1] ~= x or offset[2] ~= y then error('the offset moved') end
          row = row..(a.get_wire_connector(W[c[1].wire], true).can_wire_reach(b.get_wire_connector(W[c[2].wire], true)) and '1' or '0')
          b.destroy()
        else row = row..'.' end
      end
      rows[#rows+1] = row
    end
    a.destroy()
    out.pairs[#out.pairs+1] = {a=c[1], b=c[2], offset=offset, rows=rows}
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
