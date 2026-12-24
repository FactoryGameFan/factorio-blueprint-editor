/*
    Issue #503. Does pasting settings from one machine to another carry the
    quality of its recipe? `LuaEntity.copy_settings` is the same operation, as in
    probe-copy-settings.mjs, which did not look at recipes.

    Each case records the source, the target before, and the target after. The
    "normal onto ... rare" pair is the control: a copy that only ever raised a
    quality, or left the target's alone, would show there.

    Usage: node tools/oracle/probe-copy-recipe-quality.mjs [--write-fixture]
*/
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const DUMP = 'copy-recipe-quality.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', DUMP)
const binary = spawnSync(factorioBin, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0]

const { work, writeData, modDir, modPath } = prepareProbe({
    name: 'bp_copy_recipe_quality',
    version: '0.0.1',
    title: 'What a settings paste does to recipe quality',
    author: 'oracle',
    factorio_version: /Version: (\d+\.\d+)/.exec(binary)[1],
    dependencies: ['base', 'quality', 'space-age'],
})

writeFileSync(
    join(modPath, 'control.lua'),
    `
script.on_init(function()
  local s, f = game.surfaces[1], game.forces.player
  f.research_all_technologies()
  local out = {}
  local function mk(name, x, recipe, q)
    local e = s.create_entity{name = name, position = {x, 0.5}, force = f}
    if recipe then e.set_recipe(recipe, q) end
    return e
  end
  local function rd(e) local r, q = e.get_recipe(); return {recipe = r and r.name or "none", quality = q and q.name or "none"} end
  local function case(label, a, b)
    local before = rd(b); local from = rd(a)
    b.copy_settings(a)
    out[#out + 1] = {label = label, from = from, before = before, after = rd(b)}
    a.destroy() b.destroy()
  end
  local A = "assembling-machine-3"
  case("rare onto empty", mk(A, 0.5, "iron-gear-wheel", "rare"), mk(A, 10.5))
  case("rare onto other recipe normal", mk(A, 0.5, "iron-gear-wheel", "rare"), mk(A, 10.5, "copper-cable", "normal"))
  case("rare onto same recipe normal", mk(A, 0.5, "iron-gear-wheel", "rare"), mk(A, 10.5, "iron-gear-wheel", "normal"))
  case("normal onto same recipe rare", mk(A, 0.5, "iron-gear-wheel", "normal"), mk(A, 10.5, "iron-gear-wheel", "rare"))
  case("normal onto other recipe rare", mk(A, 0.5, "iron-gear-wheel", "normal"), mk(A, 10.5, "copper-cable", "rare"))
  case("empty onto rare", mk(A, 0.5), mk(A, 10.5, "copper-cable", "rare"))
  case("machine-3 rare onto machine-1", mk(A, 0.5, "iron-gear-wheel", "rare"), mk("assembling-machine-1", 10.5, "copper-cable", "epic"))
  local e = mk(A, 0.5, "iron-gear-wheel", "rare"); e.set_recipe("copper-cable")
  out[#out + 1] = {label = "api set_recipe with no quality after rare", after = rd(e)}
  helpers.write_file("${DUMP}", helpers.table_to_json(out))
  error("DUMPED-OK")
end)`
)
const { dumpPath } = runProbe({ bin: factorioBin, work, writeData, modDir, dump: DUMP })
const cases = JSON.parse(readFileSync(dumpPath, 'utf8'))
console.log(binary)
for (const c of cases) console.log(c.label.padEnd(42), JSON.stringify([c.from, c.before, c.after]))

if (process.argv.includes('--write-fixture')) {
    writeFileSync(FIXTURE, JSON.stringify({ issue: 503, binary, cases }, null, 4) + '\n')
    console.log(`wrote ${FIXTURE}`)
}
