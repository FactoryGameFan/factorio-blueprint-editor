/*
    Issue #183. `PositionGrid.isAreaAvailable` refuses a signal on a rail's own
    tiles unless the rail can hold one there. Straight and half-diagonal rails
    were asked with `.some()`, but only the last curved rail found was asked at
    all, so where a `legacy-curved-rail` (which never holds a signal on its own
    tiles) overlaps a `curved-rail-a` or `-b` (which can), the answer depended
    on the order the grid gave them in. No earlier probe stands two rails up at
    once, so none could say which answer is right.

    For every orientation of both rails, and every spot where the game lets the
    second overlap the first, this asks where a rail signal may go among the
    tiles both rectangles cover. The rectangles are the editor's.

      - any signal accepted: the editor has to allow it, as it does everywhere
        its grid cannot tell the legal tile from the rest ("any rail can")
      - none at all: the legacy rail settles it, and the editor should refuse

    Controls:
      1. the legacy rail alone accepts no signal on its own tiles, which is what
         rail-signal-spots.json measured. A hit would mean a wrong rectangle or
         a rail left over from the pair before.
      2. the other rail alone does accept some. Zero would mean the sweep cannot
         see a legal signal at all.

    Usage: node tools/oracle/probe-signal-on-two-curves.mjs [--write-fixture]
*/
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = join(HERE, 'fixtures', 'signal-on-two-curves.json')
const MOD = 'bp_signal_on_two_curves'
const DUMP = 'signal-on-two-curves.json'

const FD = JSON.parse(
    readFileSync(join(HERE, '../../packages/exporter/data/output/data.json'), 'utf8')
)
// Width and height at direction 0, as getEntitySize reads them.
const size = name => {
    const e = FD.entities[name]
    const [a, b] = e.collision_box
    return [
        e.tile_width || Math.ceil(Math.abs(a[0]) + Math.abs(b[0])),
        e.tile_height || Math.ceil(Math.abs(a[1]) + Math.abs(b[1])),
    ]
}
const LEGACY = 'legacy-curved-rail'
const OTHERS = ['curved-rail-a', 'curved-rail-b']
const sizes = [LEGACY, ...OTHERS].map(n => `["${n}"] = {${size(n).join(', ')}}`).join(', ')

const binary = spawnSync(factorioBin, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0]
const { work, writeData, modDir, modPath } = prepareProbe({
    name: MOD,
    version: '0.0.1',
    title: 'Signals where two curved rails overlap',
    author: 'oracle',
    factorio_version: /Version: (\d+\.\d+)/.exec(binary)[1],
    dependencies: ['base'],
})

writeFileSync(
    join(modPath, 'control.lua'),
    `
local SIZE = {${sizes}}
local out = {rows = {}, legacy_alone = 0, other_alone = 0}

-- getEntitySize's swap, then PositionGrid.processArea's rounding (Math.round).
local function rect(e)
  local w, h = SIZE[e.name][1], SIZE[e.name][2]
  local d
  if e.name == "${LEGACY}" then d = (math.floor(e.direction / 4 + 0.5) * 4) % 16
  else d = math.floor((e.direction % 8) / 4) * 4 end
  if d == 4 or d == 12 then w, h = h, w end
  local x = math.floor(e.position.x - w / 2 + 0.5)
  local y = math.floor(e.position.y - h / 2 + 0.5)
  return {x, y, x + w, y + h}
end

script.on_init(function()
  local surface, force = game.surfaces[1], game.forces.player
  surface.request_to_generate_chunks({0, 0}, 3)
  surface.force_generate_chunk_requests()
  local tiles = {}
  for x = -40, 40 do for y = -40, 40 do tiles[#tiles + 1] = {name = "grass-1", position = {x, y}} end end
  surface.set_tiles(tiles)
  for _, e in pairs(surface.find_entities_filtered{area = {{-40, -40}, {40, 40}}}) do
    if e.type ~= "character" then e.destroy() end
  end

  local function can(name, pos, dir)
    return surface.can_place_entity{name = name, position = pos, direction = dir, force = force,
      build_check_type = defines.build_check_type.manual}
  end
  local function signals(r)
    local n = 0
    for x = r[1], r[3] - 1 do for y = r[2], r[4] - 1 do for d = 0, 15 do
      if can("rail-signal", {x + 0.5, y + 0.5}, d) then n = n + 1 end
    end end end
    return n
  end

  for ad = 0, 14, 2 do
    local a = surface.create_entity{name = "${LEGACY}", position = {0, 0}, direction = ad, force = force}
    local ra = rect(a)
    out.legacy_alone = out.legacy_alone + signals(ra)
    for _, other in ipairs({${OTHERS.map(n => `"${n}"`).join(', ')}}) do
      for bd = 0, 14, 2 do
        local row = {legacy_dir = a.direction, other = other, other_dir = bd, overlaps = 0, with_signal = 0, signals = 0}
        local seen = {}
        for dx = -8, 8 do for dy = -8, 8 do
          local pos = {a.position.x + dx, a.position.y + dy}
          if can(other, pos, bd) then
            local b = surface.create_entity{name = other, position = pos, direction = bd, force = force}
            local key = b.position.x .. "," .. b.position.y
            local rb = rect(b)
            local r = {math.max(ra[1], rb[1]), math.max(ra[2], rb[2]), math.min(ra[3], rb[3]), math.min(ra[4], rb[4])}
            if not seen[key] and r[1] < r[3] and r[2] < r[4] then
              seen[key] = true
              row.overlaps = row.overlaps + 1
              local n = signals(r)
              row.signals = row.signals + n
              if n > 0 then
                row.with_signal = row.with_signal + 1
                row.example = row.example or {dx = b.position.x - a.position.x, dy = b.position.y - a.position.y}
              end
            end
            b.destroy()
          end
        end end
        out.rows[#out.rows + 1] = row
      end
    end
    a.destroy()
  end
  for _, other in ipairs({${OTHERS.map(n => `"${n}"`).join(', ')}}) do
    local b = surface.create_entity{name = other, position = {0, 0}, direction = 0, force = force}
    out.other_alone = out.other_alone + signals(rect(b))
    b.destroy()
  end
  helpers.write_file("${DUMP}", helpers.table_to_json(out))
  error("DUMPED-OK")
end)
`
)

console.log(`running ${binary}...`)
const { dumpPath } = runProbe({ bin: factorioBin, work, writeData, modDir, dump: DUMP })
const dump = JSON.parse(readFileSync(dumpPath, 'utf8'))

const sum = key => dump.rows.reduce((n, row) => n + row[key], 0)
const controls = [
    {
        control: 'the legacy rail alone accepts no signal on its own tiles',
        holds: dump.legacy_alone === 0,
        got: dump.legacy_alone,
    },
    {
        control: 'the other rails alone accept some',
        holds: dump.other_alone > 0,
        got: dump.other_alone,
    },
]
const totals = {
    overlaps: sum('overlaps'),
    overlapsAcceptingASignal: sum('with_signal'),
    signalPlacements: sum('signals'),
}
console.log(controls, totals)
if (controls.some(c => !c.holds)) throw new Error('a control failed, the run is void')

if (process.argv.includes('--write-fixture')) {
    writeFileSync(
        FIXTURE,
        JSON.stringify({ issue: 183, binary, controls, totals, rows: dump.rows }, null, 4) + '\n'
    )
    console.log(`wrote ${FIXTURE}`)
}
