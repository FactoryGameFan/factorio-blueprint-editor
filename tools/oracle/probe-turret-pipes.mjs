/*
    Where a flamethrower turret's pipes connect at each of its eight directions
    (#187). The prototype gives a cardinal and an `alt_` pair of positions and
    does not say how the second pair turns, so this places the turret at every
    direction and reads the connections back.

    Needs Factorio 2.1: 2.0's turret has four directions, and 2.0 has no
    `get_fluid_box_pipe_connections`.

    Usage: node tools/oracle/probe-turret-pipes.mjs
           node tools/oracle/probe-turret-pipes.mjs --write-fixture && vp check --fix
*/
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareProbe, runProbe } from './factorio-probe.mjs'

const probe = prepareProbe({
    name: 'fbe-turret-pipes',
    title: 'FBE turret pipes',
    factorio_version: '2.1',
    dependencies: ['base'],
})
writeFileSync(
    join(probe.modPath, 'control.lua'),
    `
script.on_init(function()
  local surface = game.surfaces[1]
  surface.request_to_generate_chunks({0, 0}, 4)
  surface.force_generate_chunk_requests()
  for _, e in pairs(surface.find_entities()) do
    if e.valid and e.type ~= "character" then e.destroy() end
  end
  local tiles = {}
  for x = -80, 80 do for y = -10, 10 do
    tiles[#tiles + 1] = {name = "concrete", position = {x, y}}
  end end
  surface.set_tiles(tiles)
  local facings = {}
  for asked = 0, 15 do
    local turret = surface.create_entity{
      name = "flamethrower-turret", position = {asked * 8 - 60, 0}, direction = asked, force = "player"
    }
    local origin = turret.position
    local connections = {}
    for _, c in pairs(turret.get_fluid_box_pipe_connections(1)) do
      connections[#connections + 1] = {
        position = {c.position.x - origin.x, c.position.y - origin.y},
        target = {c.target_position.x - origin.x, c.target_position.y - origin.y},
      }
    end
    facings[#facings + 1] = {asked = asked, direction = turret.direction, connections = connections}
  end
  helpers.write_file("turret-pipes.json", helpers.table_to_json(facings))
  error("DUMPED-OK")
end)
`
)

const { result, text } = runProbe({ ...probe, dump: 'turret-pipes.json' })
const facings = JSON.parse(text)
for (const { asked, direction, connections } of facings) {
    console.log(
        `asked ${asked} got ${direction}:`,
        connections.map(c => `(${c.position}) -> (${c.target})`).join('  ')
    )
}

if (process.argv.includes('--write-fixture')) {
    const path = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'turret-pipes.json')
    const fixture = {
        question: "Where do a flamethrower turret's pipes connect at each direction?",
        issue: 187,
        probe: 'tools/oracle/probe-turret-pipes.mjs',
        binary: /Version: .*|Factorio \d.*/.exec(result.stdout ?? '')?.[0],
        notes: "Tiles from the turret's own position. target is the tile the pipe on the other side has to be on.",
        facings,
    }
    writeFileSync(path, `${JSON.stringify(fixture, null, 4)}\n`)
    console.log(`wrote ${path}`)
}
