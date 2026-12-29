/*
    What the game does to each entity when a whole blueprint is turned.

    Each case is one entity beside a reference, built plain, turned a quarter
    clockwise, and flipped on each axis. The offset from the reference shows
    how the position moves, whatever tile the game centres the build on.

    The flips need 2.1, since 2.0 has no LuaEntity.flip.

    Usage: FACTORIO_BIN=... node tools/oracle/probe-turn-blueprint.mjs [--write-fixture]
*/
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const DUMP = 'turn-dump.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/turn-blueprint.json')
// The game skips a mod made for another major.minor without saying so.
const reported = spawnSync(factorioBin, ['--version'], { encoding: 'utf8' }).stdout ?? ''
const found = /(\d+)\.(\d+)\.(\d+)/.exec(reported.split('\n')[0])
if (!found) throw new Error(`Could not read a version out of ${factorioBin}`)
const [major, minor, patch] = found.slice(1).map(Number)
const VERSION = major * 2 ** 48 + minor * 2 ** 32 + patch * 2 ** 16
const encode = extra =>
    `0${deflateSync(
        Buffer.from(
            JSON.stringify({ blueprint: { item: 'blueprint', version: VERSION, ...extra } })
        )
    ).toString('base64')}`

const eight = [0, 2, 4, 6, 8, 10, 12, 14]
const four = [0, 4, 8, 12]
const sixteen = Array.from({ length: 16 }, (_, i) => i)
// Each rail's own half of the 2-tile grid, from probe-rail-lattice.
const rail = (name, half) => eight.map(d => ({ name, direction: d, at: half(d) }))
const TYPES = [
    ...rail('straight-rail', d => (d % 4 === 2 ? [20, 20] : [21, 21])),
    ...rail('curved-rail-a', d => (d % 8 < 4 ? [21, 20] : [20, 21])),
    ...rail('curved-rail-b', () => [21, 21]),
    ...rail('half-diagonal-rail', () => [21, 21]),
    ...rail('legacy-curved-rail', () => [20, 20]),
    ...rail('legacy-straight-rail', () => [21, 21]),
    ...rail('rail-ramp', d => (d % 8 < 4 ? [21, 20] : [20, 21])).filter(c => c.direction % 4 === 0),
    ...sixteen.map(d => ({ name: 'rail-support', direction: d, at: [21, 21] })),
    ...sixteen.map(d => ({ name: 'rail-signal', direction: d, at: [20.5, 20.5] })),
    ...four.map(d => ({ name: 'train-stop', direction: d, at: [21, 21] })),
    ...eight.map(d => ({ name: 'railgun-turret', direction: d, at: [20.5, 20.5] })),
    ...[
        'transport-belt',
        'underground-belt',
        'splitter',
        'inserter',
        'pipe-to-ground',
        'pump',
        'storage-tank',
        'gate',
        'boiler',
        'steam-engine',
        'assembling-machine-2',
        'oil-refinery',
        'chemical-plant',
        'foundry',
        'recycler',
        'big-mining-drill',
        'flamethrower-turret',
        'arithmetic-combinator',
        'constant-combinator',
        'selector-combinator',
        'heat-exchanger',
        'fusion-reactor',
        'fusion-generator',
        'agricultural-tower',
        'lightning-collector',
        'offshore-pump',
        'display-panel',
        'thruster',
        'asteroid-collector',
        'cargo-bay',
        'radar',
        'artillery-turret',
        'nuclear-reactor',
        'rocket-silo',
        'power-switch',
    ].flatMap(name => four.map(d => ({ name, direction: d, at: [20.5, 20.5], other: true }))),
]
const CASES = TYPES.map(({ name, direction, at, other }) => ({
    label: `${name} ${direction}`,
    name,
    at,
    direction,
    ref: other ? 'wooden-chest' : 'straight-rail',
    bp: encode({
        entities: [
            {
                entity_number: 1,
                name: other ? 'wooden-chest' : 'straight-rail',
                position: other ? { x: 0.5, y: 0.5 } : { x: 1, y: 1 },
            },
            {
                entity_number: 2,
                name,
                direction,
                position: { x: at[0], y: at[1] },
                ...(name === 'splitter' && { input_priority: 'left' }),
                ...(name === 'oil-refinery' && { recipe: 'advanced-oil-processing' }),
                ...(name === 'chemical-plant' && { recipe: 'sulfuric-acid' }),
                ...(name === 'foundry' && { recipe: 'molten-iron' }),
            },
        ],
    }),
}))
const loose = (x, y, cx) => ({
    label: `relative ${x}x${y} chest ${cx}`,
    bp: encode({
        'snap-to-grid': { x, y },
        entities: [{ entity_number: 1, name: 'wooden-chest', position: { x: cx, y: 0.5 } }],
    }),
})
const grid = (x, y, rx, ry) => ({
    label: `grid ${x}x${y} at ${rx},${ry}`,
    bp: encode({
        'snap-to-grid': { x, y },
        'absolute-snapping': true,
        'position-relative-to-grid': { x: rx, y: ry },
        entities: [{ entity_number: 1, name: 'wooden-chest', position: { x: 0.5, y: 0.5 } }],
    }),
})
const GRIDS = [
    grid(10, 16, 0, 0),
    grid(10, 16, 3, 5),
    grid(32, 32, 16, -16),
    grid(7, 12, 2, 3),
    loose(10, 16, 0.5),
    loose(10, 16, 3.5),
]
const lua = s => `[==[${s}]==]`

const { work, writeData, modDir, modPath } = prepareProbe({
    name: 'bp_turn',
    title: 'Turn a blueprint',
    factorio_version: `${major}.${minor}`,
    dependencies: ['base', 'elevated-rails', 'quality', 'space-age', '? recycler'],
})
writeFileSync(
    join(modPath, 'control.lua'),
    `
local CASES = {${CASES.map(c => `{label=${lua(c.label)},name=${lua(c.name)},x=${c.at[0]},y=${c.at[1]},direction=${c.direction},ref=${lua(c.ref)},bp=${lua(c.bp)}}`).join(',\n')}}
local GRIDS = {${GRIDS.map(c => `{label=${lua(c.label)},bp=${lua(c.bp)}}`).join(',\n')}}
local AREA = {{-60,-60},{60,60}}
local OPS = {
  {op='plain'}, {op='cw', direction=4}, {op='ccw', direction=12},
}
script.on_init(function()
  local s, force = game.surfaces[1], game.forces.player
  s.request_to_generate_chunks({0,0},4) s.force_generate_chunk_requests()
  local tiles = {}
  for x=-60,60 do for y=-60,60 do tiles[#tiles+1]={name='grass-1',position={x,y}} end end
  s.set_tiles(tiles)
  local function clear() for _,e in pairs(s.find_entities_filtered{area=AREA}) do if e.valid then e.destroy() end end end
  local function read()
    local r = {}
    for _,e in pairs(s.find_entities_filtered{area=AREA}) do
      local ghost = e.type=='entity-ghost'
      local row = {name=ghost and e.ghost_name or e.name, direction=e.direction, x=e.position.x, y=e.position.y}
      pcall(function() row.mirroring = e.mirroring end)
      pcall(function() row.input = e.splitter_input_priority end)
      r[#r+1]=row
    end
    return r
  end
  local inv = game.create_inventory(1)
  local out = {cases={}, grids={}, protos={}}
  for _,c in ipairs(CASES) do
    if prototypes.entity[c.name] then
      local row = {label=c.label, name=c.name, ref=c.ref, ops={}}
      for _,o in ipairs(OPS) do
        clear()
        local built, flips = nil, {}
        local ok, err = pcall(function()
          inv[1].set_stack{name='blueprint'} inv[1].import_stack(c.bp)
          built = #inv[1].build_blueprint{surface=s, force=force, position={0,0},
            direction=o.direction, build_mode=defines.build_mode.forced}
        end)
        local got = read()
        if o.op == 'plain' then
          for _,e in pairs(s.find_entities_filtered{area=AREA}) do
            local _, real = nil, nil
            if e.type == 'entity-ghost' and e.ghost_name == c.name then
              pcall(function() _, real = e.revive() end)
              if real and real.valid then
                row.ends = {}
                for _,w in pairs({'front','back'}) do pcall(function()
                  local l = real.get_rail_end(defines.rail_direction[w]).location
                  row.ends[#row.ends+1] = {l.position.x-real.position.x, l.position.y-real.position.y, l.direction}
                end) end
              end
            end
          end
        end
        row.ops[o.op] = {ok=ok, err=tostring(err), built=built, got=got}
      end
      row.flips = {}
      for _,axis in pairs({'horizontal','vertical'}) do
        clear()
        local ok, res = pcall(function()
          local e = s.create_entity{name=c.name, position={c.x,c.y}, direction=c.direction, force=force}
          if not e then return 'not created' end
          local done, why = e.flip{horizontal = axis == 'horizontal'}
          return {done=done, why=why, direction=e.direction, mirroring=e.mirroring}
        end)
        row.flips[axis] = res
      end
      out.cases[#out.cases+1]=row
    else out.missing = (out.missing or '')..c.name..' ' end
  end
  for _,c in ipairs(GRIDS) do
    local row = {label=c.label, ops={}}
    for _,d in ipairs({0,4,8,12}) do
      clear()
      inv[1].set_stack{name='blueprint'} inv[1].import_stack(c.bp)
      local ok, err = pcall(function() inv[1].build_blueprint{surface=s,force=force,position={0.5,0.5},direction=d,build_mode=defines.build_mode.forced} end)
      row.ops[tostring(d)] = {ok=ok, err=tostring(err), got=read()}
    end
    out.grids[#out.grids+1]=row
  end
  for n,p in pairs(prototypes.entity) do
    local sd; pcall(function() sd = p.supports_direction end)
    if p.has_flag('player-creation') then out.protos[n] = {type=p.type, supports=sd, fixed=p.has_flag('not-rotatable')} end
  end
  helpers.write_file('${DUMP}', helpers.table_to_json(out))
  error('DUMPED-OK')
end)
`
)
const { text } = runProbe({ work, writeData, modDir, dump: DUMP, maxBuffer: 1 << 28 })
const out = JSON.parse(text)
if (process.argv.includes('--write-fixture'))
    writeFileSync(FIXTURE, `${JSON.stringify(out, null, 1)}\n`)
else console.log(JSON.stringify(out))
