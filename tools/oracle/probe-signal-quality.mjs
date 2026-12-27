/*
    Issue #713. Which icons can carry a quality, and how is it written?

    One blueprint for each signal and quality, which has the signal as its own
    icon and as the icon of a display panel. The game imports it, builds the panel
    and exports both again. A second import has a comparator on the icon, which a
    filter with a quality needs and an icon may not.

    Usage: node tools/oracle/probe-signal-quality.mjs [--write-fixture]
*/
import { readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync, inflateSync } from 'node:zlib'
import { factorioBin, prepareProbe, runProbe } from './factorio-probe.mjs'

const DUMP = 'signal-quality.json'
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', DUMP)
const binary = spawnSync(factorioBin, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0]
const [major, minor] = /Version: (\d+)\.(\d+)/.exec(binary).slice(1)

const SIGNALS = [
    { name: 'iron-plate' },
    { name: 'assembling-machine-3' },
    { name: 'water', type: 'fluid' },
    { name: 'signal-A', type: 'virtual' },
    { name: 'assembling-machine-3', type: 'entity' },
    { name: 'electronic-circuit', type: 'recipe' },
    { name: 'nauvis', type: 'space-location' },
    { name: 'epic', type: 'quality' },
]
const QUALITIES = [{}, { quality: 'normal' }, { quality: 'rare' }]
const cases = SIGNALS.flatMap(signal => [
    ...QUALITIES.map(quality => ({ ...signal, ...quality })),
    { ...signal, quality: 'rare', comparator: '=' },
])

const encode = blueprint =>
    '0' + deflateSync(Buffer.from(JSON.stringify({ blueprint }))).toString('base64')
const decode = string =>
    JSON.parse(inflateSync(Buffer.from(string.slice(1), 'base64')).toString()).blueprint
const strings = cases.map(signal =>
    encode({
        item: 'blueprint',
        version: 562949958402048,
        icons: [{ index: 1, signal }],
        entities: [
            { entity_number: 1, name: 'display-panel', position: { x: 0.5, y: 0.5 }, icon: signal },
        ],
    })
)

const { work, writeData, modDir, modPath } = prepareProbe({
    name: 'bp_signal_quality',
    version: '0.0.1',
    title: 'Which icons can carry a quality',
    author: 'oracle',
    factorio_version: `${major}.${minor}`,
    dependencies: ['base', 'quality', 'space-age'],
})
writeFileSync(
    join(modPath, 'control.lua'),
    `
script.on_init(function()
  local s, f = game.surfaces[1], game.forces.player
  local out = {}
  local inv = game.create_inventory(1)
  for i, text in ipairs({${strings.map(s => `"${s}"`).join(',\n')}}) do
    inv[1].clear()
    local result = {status = inv[1].import_stack(text)}
    if inv[1].valid_for_read then
      result.imported = inv[1].export_stack()
      for _, e in pairs(s.find_entities({{-10, -10}, {10, 10}})) do e.destroy() end
      for _, ghost in pairs(inv[1].build_blueprint{surface = s, force = f, position = {0.5, 0.5}}) do ghost.revive() end
      inv[1].set_stack{name = "blueprint"}
      inv[1].create_blueprint{surface = s, force = f, area = {{-5, -5}, {5, 5}}}
      result.built = inv[1].get_blueprint_entities()
    end
    out[i] = result
  end
  helpers.write_file("${DUMP}", helpers.table_to_json(out))
  error("DUMPED-OK")
end)`
)
const { dumpPath } = runProbe({ bin: factorioBin, work, writeData, modDir, dump: DUMP })
const results = JSON.parse(readFileSync(dumpPath, 'utf8')).map((result, i) => {
    const blueprint = result.imported && decode(result.imported)
    return {
        signal: cases[i],
        status: result.status,
        blueprintIcon: blueprint?.icons?.[0]?.signal,
        panelIcon: blueprint?.entities?.[0]?.icon,
        builtPanelIcon: result.built?.[0]?.icon,
    }
})
console.log(binary)
for (const r of results) console.log(...Object.values(r).map(v => JSON.stringify(v)))

if (process.argv.includes('--write-fixture')) {
    writeFileSync(FIXTURE, JSON.stringify({ issue: 713, binary, results }, null, 4) + '\n')
    console.log(`wrote ${FIXTURE}`)
}
