# Factorio oracle

Asks the real game what it does, so a behaviour this editor reimplements can be
checked against Factorio rather than against our own assumptions.

Method borrowed from the sibling project at
`/Users/ericjohnson/GitHub/FactorioMapWebUI/test/oracle/`, which uses it for the
map generator's noise functions. The subsystem differs - that one routes a
`noise-expression` and samples tile properties, this one imports a blueprint
string with `LuaItemStack.import_stack` and reads `get_blueprint_entities()` back

- but the shape is the same: write a throwaway mod, run the binary headless
  against an isolated config so it never touches the real install, have the mod
  dump JSON and `error()` out.

## Order of attack

This is the part that saves time, and it is not "open a disassembler":

1. **`factorio-data` first.** Most behaviour is Lua shipped in the clear at
   github.com/wube/factorio-data, one git tag per release. Grep for the
   **definition site** (`name *= *"<thing>"`), not a bare name, which matches
   every caller. Check out the tag matching what you target - this editor
   itself targets 2.0.45 to 2.0.73, but the corpus is wider than that: it
   spans 2.0.32 to 2.1.12, and two of its twelve files (`gleba-base-mall-all`,
   `vulcanus-starter-mk2`) declare 2.1.12. Grounding a rule against only the
   2.0.73 tag predates those two files; check whichever tag matches the
   blueprint the rule actually has to hold for.
2. **Then the oracle** - this directory. Use it for anything the Lua does not
   answer because it is engine behaviour: import rules, validation, numeric
   primitives.
3. **Only then the binary**, which ships unstripped, for the short list of
   genuinely compiled things. Nothing here has needed it yet.

## Scripts

| Script                               | What it asks                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------- |
| `probe-section-index.mjs`            | First pass at #91, all cases in one blueprint                                 |
| `probe-section-index-cases.mjs`      | The same, one blueprint per case so each import code is attributable          |
| `probe-editor-output.mjs`            | Imports a string from a file - used to feed the game this editor's own output |
| `probe-copy-settings.mjs`            | What `copy_settings` carries between two entities of one type (#94)           |
| `probe-copy-settings-cross-type.mjs` | The same across different types (#94)                                         |
| `probe-filter-count-cap.mjs`         | How many filters a logistic section takes before an import fails (#93)        |
| `probe-schedule-api.mjs`             | Which schedule API 2.x actually has - written to stop guessing at it (#115)   |
| `probe-copy-settings-schedule.mjs`   | Whether a settings copy carries a locomotive's schedule (#115)                |
| `probe-rail-placement.mjs`           | Where a signal and a gate may sit relative to every rail orientation (#95)    |
| `probe-rail-lattice.mjs`             | Which half of the 2-tile rail grid each rail sits on (#686)                   |
| `probe-elevated-rail-collision.mjs`  | What an elevated rail collides with, and what may sit under one (#133)        |
| `probe-turn-blueprint.mjs`           | What a whole-blueprint turn does to each entity and to a snapped grid         |
| `probe-rail-on-rail.mjs`             | Which rail may be laid across which, over 1444 ordered pairs (#133)           |
| `probe-rail-occupancy.mjs`           | Which tiles a rail really blocks, and whether one answer serves (#133)        |
| `probe-rail-signal-spots.mjs`        | Every legal signal position, and whether the #95 window clipped them (#133)   |
| `probe-signal-on-two-curves.mjs`     | Where a signal may go on tiles two overlapping curved rails share (#183)      |
| `probe-elevated-rail-support.mjs`    | What holds an elevated rail up, and whether a tile grid can express it (#141) |
| `probe-entity-tile-size.mjs`         | What `tile_width`/`tile_height` the game publishes for every entity (#142)    |
| `probe-zoom-limits.mjs`              | What zoom range and what per-notch step the game uses (#206, #211)            |
| `probe-blueprint-snapping.mjs`       | Which snapping mode carries `position-relative-to-grid` (#226, PR #222)       |
| `probe-blueprint-grid-position.mjs`  | Whether setting a grid position moves the entities (PR #222)                  |
| `probe-blueprint-snap-origin.mjs`    | Whether a blueprint's own origin matters to where it is built (#693)          |
| `probe-decider-else-outputs.mjs`     | How 2.1 serialises a decider's `else_outputs`, and whether it reimports       |
| `probe-underground-type.mjs`         | What an underground belt with no `type` becomes (#547)                        |
| `probe-pole-autoconnect.mjs`         | Which copper wires pasted poles make to poles already on the map (#343)       |
| `probe-pole-autoconnect-limit.mjs`   | How `auto_connect_up_to_n_wires` caps auto-wiring, and at which end (#343)    |
| `probe-pole-autoconnect-edges.mjs`   | Auto-wiring's tie order, power-switch copper, and mixed pole types (#343)     |
| `probe-wire-reach.mjs`               | How far apart two entities can be and still take a wire                       |
| `probe-mirroring.mjs`                | What `mirror` moves on an entity, what a flip does to it, and import (#612)   |
| `probe-infinity-chest-modes.mjs`     | How 2.1 stores an infinity chest's logistic mode and requests (#611)          |
| `probe-infinity-chest-switch.mjs`    | What switching that mode, or copying settings, does to its requests (#611)    |
| `probe-copy-recipe-quality.mjs`      | Whether a settings paste carries a recipe's quality (#503)                    |
| `probe-filter-quality.mjs`           | Quality on pasted requests and filters, and without a comparator (#503)       |
| `probe-request-quality.mjs`          | Which qualities a chest can request, and what robots bring (#503)             |
| `probe-replace-quality.mjs`          | What replacing or pasting over an entity does to its quality (#503)           |
| `probe-signal-quality.mjs`           | Which icons can carry a quality, and how it is written (#713)                 |
| `probe-rolling-stock-position.mjs`   | Whether a train half a tile off its place on the rail still builds (#573)     |
| `probe-rolling-stock-direction.mjs`  | Which way a train faces when its string gives a `direction` (#551)            |
| `probe-paste-onto-existing.mjs`      | Which wires a paste makes to an entity already where it lands                 |
| `probe-turret-pipes.mjs`             | Where a flamethrower turret's pipes connect at each direction (#187)          |

| `probe-cargo-bay-render.mjs` | What cargo bay arrangements actually look like in the game (#378) |

That last one is the only probe here that needs Factorio to **draw**. Every
other probe runs `--create`, which loads mods and runs `on_init` but never
renders, so `game.take_screenshot` silently produces nothing. It works around
that by creating the map in one run and re-opening it with `--load-game` in a
second, where the graphical client does render. That means it needs a GPU and a
windowed session, which is a stronger requirement than the rest of this
directory - and, like the rest, nothing in CI depends on it.

One script here is not a probe and asks the game nothing:

| Script                           | What it does                                                                               |
| -------------------------------- | ------------------------------------------------------------------------------------------ |
| `generate-rail-signal-spots.mjs` | Turns `fixtures/rail-signal-spots.json` into `packages/editor/src/core/railSignalSpots.ts` |

It exists because the editor cannot read a fixture at runtime - nothing under
`src/` or `tests/` may depend on `tools/oracle`, since CI stays offline - so the
152 measured numbers have to be copied into the bundle. Generating the copy is
what keeps it re-derivable rather than a transcription nobody dares touch. Re-run
it after any recapture of that fixture; the output is committed, and if a fresh
run disagrees with the committed file, the fixture moved and the table did not.

```sh
node tools/oracle/probe-section-index-cases.mjs
node tools/oracle/probe-editor-output.mjs /tmp/some-blueprint.txt

# probes that own a fixture recapture it behind a flag, never on every run -
# a probe that rewrote its own fixture would turn "the game changed" into
# "the fixture changed". vp's formatter collapses short arrays and
# JSON.stringify does not, so the --fix is part of the step, not optional.
node tools/oracle/probe-rail-placement.mjs --write-fixture && vp check --fix
```

Needs a local Factorio. Found via `FACTORIO_BIN`, else the macOS Steam default.
Nothing in `tests/` depends on these - the committed fixtures do the asserting,
so CI stays offline.

A Linux headless build is enough for any probe that only runs `--create`, which
is all of them except `probe-cargo-bay-render.mjs` and `probe-zoom-limits.mjs`,
the two that need the graphics client. Headless 2.0.x ships `base`,
`elevated-rails`, `quality` and `space-age`, and is a free download that needs
no login. Point `FACTORIO_BIN` at it, for example
`FACTORIO_BIN=~/factorio-headless-2.0.77/bin/x64/factorio`. Measured 2026-09-28
with `probe-entity-tile-size.mjs`: all 155 entities found, 146 agree and 9
disagree, the same as the committed conclusions. It is a 2.0.x binary, so a
probe that hardcodes `factorio_version: '2.1'` skips its mod in silence against
it - see the gotcha below.

`probe-rail-placement.mjs` needs one more thing: `packages/exporter/data/output/data.json`,
which it reads to work out tile footprints the way the editor does. That is a
deliberate choice rather than reading a bounding box back out of the game - the
question it asks is what `PositionGrid`'s integer tile grid sees, not what
collides in Factorio, so the footprint has to come from the same data
`getEntitySize` reads. Any probe comparing the game against the editor's own
model wants the same treatment.

## Gotchas, each of which cost a run

- **`helpers.write_file` / `helpers.table_to_json`**, not `game.*`. They moved in
  2.1 and the old names are gone.
- **`factorio_version` in the mod's `info.json` must match the binary's
  major.minor**, or the mod is silently skipped and no dump appears - the run
  ends on "No dump" and nothing in Factorio's output names the cause. Every
  probe up to #141 hardcodes `"2.1"`, which is correct only because the only
  Factorio on this machine was the 2.1.12 Steam install. `probe-entity-tile-size.mjs`
  **derives** it from `factorio --version` instead, which is what makes running
  against a 2.0.x binary - the range this editor actually targets - a matter of
  setting `FACTORIO_BIN` and nothing else. Copy that, not the hardcoded string.
- **`tile_width`/`tile_height` are a centring parity, not a footprint.** The
  runtime docs say so in as many words: "is used to decide, if the center should
  be in the center of the tile (odd tile size dimension) or on the tile border
  (even tile size dimension)". For 146 of the 155 entities this editor knows
  that coincides with the enclosing rectangle, which is exactly why reading it
  as a footprint looks right. For the other 9 - every curved rail and
  `rail-ramp` - the published rectangle does **not contain the entity's own
  collision box**: `curved-rail-b` is 2x2 against a box 4.88 tiles tall, and
  `rail-ramp` is 2x16 against a box 3.6 tiles wide. Measured in
  `fixtures/entity-tile-size.json`. A field whose name reads like a size is not
  therefore a size; check what the docs say it decides.
- **Embed the blueprint string in a Lua long bracket** (`[==[ ... ]==]`) so its
  base64 survives verbatim.
- **`error("DUMPED-OK")` makes Factorio exit non-zero.** That is success. Key off
  the dump file existing, never the exit code.
- **Blueprint import needs no `--map-gen-settings`.** The sibling's noise oracle
  does; this one does not, since nothing is being generated.
- **One case per blueprint string.** The first probe put four cases in one
  string and got a single `import_stack` code of -1 for the lot, which could not
  be attributed - and worse, entities _did_ come back, so -1 looked like it might
  mean something other than what it does. Splitting them made the answer obvious.
- **`help()` is gone in 2.1.** `LuaEntity`/`LuaTrain` have no such key, so the
  usual way of asking an object what it can do does not work. The install ships
  `doc-html/runtime-api.json`, which is the whole runtime API as data and is a
  better source than either `help()` or `strings` on the binary - it is what
  `probe-schedule-api.mjs` should have started with.
- **A control has to be able to fail while the hypothesis holds.** The rail-on-rail
  probe's second control was "a rail on an identical rail overlaps nowhere",
  which **failed** on every curved orientation - 4 overlapping spots per
  curved-rail-a orientation, 8 per legacy-curved-rail. Nothing was wrong: a
  curved rail's tile rectangle is mostly empty, so a second identical curved
  rail sits legally beside it with the rectangles overlapping and the curves
  not. That control was a restatement of the hypothesis, so it could only ever
  agree or announce the finding, never invalidate the apparatus. It was replaced
  with "the anchor's own position is never accepted", which is about the rig.
- **A sweep window is part of the answer too.** `probe-rail-placement.mjs` swept
  +/-3 tiles, which is ample for a 2x2 rail and not for a 4x8 one:
  `legacy-curved-rail`'s legal signal positions reach an offset of 3.5, so that
  fixture lost one or two of the four at every orientation and recorded 2 or 3.
  Nothing in the output looked wrong - the spots it did find were real. Sweep at
  **two** window sizes and make "the wider one finds nothing new" an explicit
  control, which is what `probe-rail-signal-spots.mjs` does; it caught 16 clipped
  sweeps of 76. Note the rule that had been built on the clipped number survived
  re-checking, so the cost here was a wrong count rather than wrong behaviour -
  but that is luck, and it is only knowable by re-measuring.
- **A probe entity is part of the question, not a neutral instrument.** "Which
  tiles does this rail occupy" sounds like a property of the rail. It is not:
  collision is continuous, so the answer depends on how big the box being asked
  about is. Measured with four 1x1 references, a `small-electric-pole` (0.3 x
  0.3) fits on cells a `wooden-chest` (0.7 x 0.7) is refused on, and a
  `transport-belt` (0.8 x 0.8) is refused on cells the chest is not - 28 and 24
  of 38 rail orientations respectively. Sweep more than one reference before
  concluding anything of the form "X occupies Y", and if they disagree, that is
  the finding.
- **Check a proposed rule against the rows before writing any code.** The same
  probe carries two transcriptions of the editor's arms, before and after, and
  reports what each would get wrong across every measured row. The first draft
  of the fix - "allow whenever the prototypes differ" - produced four
  corruption-class rows, which the re-run caught in eight seconds and no test
  would have suggested. Transcribe the rule into the probe, not only into the
  source.
- **A transcribed rule needs a coordinate control, not only a logic one.**
  `probe-entity-tile-size.mjs` compares two candidate footprints against
  `fixtures/rail-occupancy.json`, whose blocked cells are stored **relative to
  `floor(position)`** rather than in world coordinates. The first transcription
  keyed its rectangles absolutely, and both arms inflated together - 440/356
  against 435/399 - which preserved the verdict and looked entirely plausible.
  Nothing about the shape of the output said it was wrong. What says so is a row
  where the answer is known independently: a cardinal `straight-rail` is exact
  on both arms, so it must come back all zeros, and it is asserted.
- **Include a control that can invalidate the probe itself.** Not a control for
  the behaviour, one for the measurement. `probe-copy-settings-schedule.mjs` runs
  a case where `copy_settings` is never called, because `create_blueprint` groups
  a train's locomotives into one `schedules` entry on its own - without that case
  a merged entry would have looked like a successful copy. The filter-count probe
  learned the same lesson the expensive way, reading 50 as a cap when it was the
  game deduplicating 50 cycled item names.
- **`can_place_entity` answers a different question per `build_check_type`.**
  `blueprint_ghost` skips rail adjacency entirely - a rail signal ghost is legal
  on bare grass hundreds of tiles from any rail, 2704 of 2704 in the #95 probe's
  empty-ground control, against 0 for `manual`. Use `manual` for "may this be
  built here"; a probe that accepts either will read as "anything goes anywhere".
- **Ghosts are not a placement test.** Stamping a blueprint and reviving what it
  leaves looks like the most faithful way to ask whether the game accepts a
  layout. It is not: reviving one of two overlapping ghosts destroys the other
  whether or not the layout is legal, so a legal arrangement loses an entity
  exactly like an illegal one. #95 built and discarded that whole measurement.
  Lay the rest of the blueprint for real, then ask `can_place_entity`.
- **Ask for the whole answer, not the one value you happened to bring.** The same
  probe then asked whether a gate was placeable at one direction - the one its
  control had picked while standing in open ground - and got a false negative,
  because that direction was parallel to the rail. Sweeping all sixteen turned
  8-versus-0 into the finding. If a control fails, suspect the question first.
- **Ask the cheapest question that settles the thing.** `probe-rail-placement.mjs`
  skipped the elevated rails because placing one needs rail supports and it was
  asking a placement question. The question underneath was **collision**, and
  `LuaEntityPrototype.collision_mask` needs nothing placed at all - it is a read
  off the prototype table, and sweeping the whole table gives the complete set of
  things a layer collides with rather than a list written in advance. Before
  building a placement rig, check whether a prototype field answers it.
- **`create_entity` and `can_place_entity` disagree, and the gap is
  buildability, not collision.** `create_entity` will build an elevated rail on
  bare ground with no support beneath it; `can_place_entity` refuses one
  everywhere for exactly that reason. So the over-a-chest sweep came back 0
  accepted against a **0 of 8 empty-ground control** and voided its own section,
  while the entity `create_entity` had made was still standing and let the
  opposite direction be measured. Report a section its control voids as
  unmeasured; the zeros are not a finding.
- **A probe entity's own lattice is part of the question.** The #141 probe put a
  `rail-support` at the coordinates of the rail it was meant to hold, because
  both are `build_grid_size = 2` and it looked like one lattice. It is not: a
  north-south line of `elevated-straight-rail` sits on odd y and its supports on
  **even** y, between two rails, and which parity is legal depends on the
  support's orientation. A support on the wrong parity is created happily by
  `create_entity`, stands there, and holds nothing - so every profile came back
  byte-identical to having no support at all, across all 16 orientations and 16
  distances. That reads as "supports do not participate in buildability", which
  is a clean, confident, wrong finding. Sweeping both parities of both axes cost
  four lines. What caught it was not the probe: it was decoding a real export
  from the corpus and looking at where the game had actually put the supports.
  **When a probe says an entity does nothing, check a real example of it doing
  something before believing the probe.**
- **"How far apart" has two answers when the thing is built incrementally.** The
  same probe measured the maximum spacing between two rail supports twice. A
  hand walk outward from one support stops at **12** tiles, because each rail
  has to be legal at the moment it is placed and the walk only ever approaches
  from one side. A **finished** line - build it all, then knock out one rail and
  ask whether it may be rebuilt - is legal to **20**, because the far half of
  the span is reachable from the other support. A blueprint is a finished
  configuration, so 20 is the number that describes real exports, and the corpus
  confirms it: every export spaces its supports exactly 20 apart. Measuring only
  the walk would have produced a rule that refuses every real elevated bridge.
- **Some questions need a human, and that is a cost rather than a wall.**
  `probe-zoom-limits.mjs` is the first probe here that runs the **graphics
  client** rather than a headless `--create`, because zoom belongs to a
  `LuaPlayer` and a created map has nobody in it. It is also the first that does
  not `error("DUMPED-OK")` out: the automated half writes its dump and the mod
  keeps running while a human scrolls, appending every changed `player.zoom` to
  disk as it happens, so a quit at any moment loses nothing. #206's design had
  written the per-notch step off as unreachable - "an input-handling constant no
  headless probe can reach" - and proposed shipping a guessed 1.33 in its place.
  The real answer is `2^(1/7)`, three notches of the real ladder away from the
  guess, and getting it took one sitting. **"No headless probe can reach it" is
  not the same claim as "not worth measuring"**, and the first was allowed to
  stand in for the second.
- **Which hypotheses a probe value can separate is part of the question.** Three
  rules for what a zoom notch does from an off-ladder start agree on every
  sample taken from a rung, so only an off-rung start says anything - and _which
  pair_ it separates depends on where in the gap it sits. 0.83 sits below its
  gap's midpoint, so a notch **in** rules out "multiply where you are" and
  cannot tell "snap to the nearest rung then step" from "move to the next rung
  in the direction of travel": both say 0.905724, exactly. A notch **out** from
  the same value separates them (0.742997 against 0.820335) and settled it.
  Reading the first probe as a verdict would have adopted the wrong rule with a
  number that matched to nine digits. Evaluate every probe against every rule,
  and report the rules that survive **all** of them rather than the one that
  fits the last.
- **A script-set value is not a measured one**, and it enters the same stream.
  The command that sets an off-ladder zoom trips the live sampler on the same
  tick, so 0.83 arrives looking exactly like a rung the wheel stopped on - it
  would join the distinct set, sit between two real rungs, and break the
  constant-ratio check for a reason that has nothing to do with the game. Tag
  what the probe itself wrote, and exclude it by tag rather than by value.
- **Ask what a limit _is_ before comparing it to a number.** `zoom_limits` has
  three fields, not two, and they are not all the same kind of thing. `closest`
  is a zoom; `furthest` is a **rule** - at most `distance = 200` tiles across the
  window, capped at 500 - so comparing it to a readback answers "DISAGREE" for a
  limit that is perfectly correct. Transcribing the documented formula turned an
  incomparable field into a third instrument that agrees with the readback to
  1e-9. The third field, `furthest_game_view`, was not known to the design at
  all and is the one that matters to a viewer with no map view.
- **Entities snap, so a requested position is not a measured one.** A rail asked
  for at (-4,-4) lands at (-3,-3) on the 2-tile rail grid, and several accepted
  (position, direction) triples collapse to one real placement. Read offsets off
  the created entity, and build each accepted triple to count distinct spots -
  16 raw acceptances around a straight rail are 4 actual signal positions.

And what holds an elevated rail up (issue #141,
`fixtures/elevated-rail-support.json`), where the prototype answered half the
question for free and the measured half turned out not to be a geometry at all.
`RailSupportPrototype::support_range` is **11** and `RailRampPrototype::support_range`
is **9**, unchanged between the 2.0.73 and 2.1.12 tags - but the docs give no
units and no shape, and the rule that consumes the number is a **load path**
rather than a radius. One spot five tiles from one support, asked four times
with only the rails between them changing, answers refused / accepted / refused
/ accepted. A lone support permits exactly the rails resting on it - two
`elevated-straight-rail` at +/-1 tile and four `elevated-curved-rail-a` at +/-2 -
and everything beyond that has to be reached through rails that already exist.
So the editor's question, "may this rail go here", cannot be answered from the
tiles under it or from any neighbourhood of them.

And what footprint the game publishes for every entity (issue #142,
`fixtures/entity-tile-size.json`), which **refutes the change it was capturing
evidence for** and is the second measurement here to end in "do not implement".
The issue was "make the editor's footprints agree with the game's own
`tile_width`/`tile_height`". They already agree for 146 of 155 entities. The 9
that differ are the six curved rail types, their two `dummy-` variants and
`rail-ramp` - and for 8 of those 9 the game's rectangle does not contain the
entity's collision box, because `tile_width` is a centring parity rather than a
size (see the gotcha above). Transcribing the proposed rule and checking it
against `fixtures/rail-occupancy.json` before writing any code - the #133 item 5
lesson - says adopting the numbers makes agreement with measured occupancy worse
in **both** directions across the 38 measured orientations: occupied-but-not-keyed
180 -> 188, keyed-but-empty 96 -> 152. `curved-rail-a` improves by 2 cells of 11;
`curved-rail-b` drops from 10 keyed cells to 4 against 14 really blocked, and
`legacy-curved-rail` doubles to 32 keyed against 18. Since the footprint is also
what `getEntityAtPosition` reads, that is half of `rail-ramp` becoming
unclickable in exchange for agreeing with a number that does not mean what the
issue assumed.

This is also the first capture here taken on a **2.0.x** binary rather than on
2.1.12, and the cross-check paid for itself again: four entities move footprint
between 2.0.77 and 2.1.12 (`tree-plant` and the three demolisher corpses), none
of them among the 155 the editor knows.

And what zoom the game uses (issue #206, `fixtures/zoom-limits.json`), the first
measurement here that needed a human and the first to answer a question a design
had already given up on:

- The step is **`2^(1/7)`** - seven notches per doubling - on a ladder anchored
  at exactly 1.0. All 23 non-clamp values scrolled through are exact `2^(n/7)`,
  worst deviation in `n` of 4.2e-10 across four sessions.
- From a value on no rung, a notch **snaps to the nearest rung and then moves one
  index**. See the hypothesis-separation gotcha above for why that took two
  probes in opposite directions rather than one.
- A step that would overshoot a limit **lands on the limit exactly**, so the
  clamp value is reachable and is not itself a rung.
- The ceiling is **3**, which is already what the editor passes as `maxZoom`.
- The floor is a rule, not a number: at most **200 tiles across the window**,
  hard-capped at 500. That is 0.3 on a 16:9 window and 0.283889 on the
  3736x2044-at-scale-2 window measured, which the documented formula reproduces
  to 1e-9 - and only at **32 px per tile against the window in logical pixels**
  (`display_resolution / display_scale`), which is the same 32 the editor draws
  with. `furthest_game_view` is `distance 200` for the character, god and
  spectator controllers alike: the game never renders the world further out than
  that, and god and spectator's extra range (to 0.015625 and 0.00390625) is
  chart view.

The floor is also where the measurement **refused the change it was capturing
evidence for**, which is now the third time that has happened here. #206's stated
goal is the game's range, but 30 of the 367 corpus blueprints are wider than 200
tiles - the widest is 397, needing zoom 0.151 to fit at 1920px against a floor of
0.300 - so adopting the game's own floor makes 8% of real blueprints impossible
to view whole. The game's 200-tile limit exists to stop a player seeing
ungenerated chunks, a constraint an editor does not have. Its **map editor**
floor, 0.1, is the number that transfers.

### A blueprint's grid position does not move its entities (PR #222)

`probe-blueprint-grid-position.mjs`, measured on 2.0.77, and the fourth
measurement here to **refuse the change it was capturing evidence for**.

PR #222 added a second X/Y pair to the editor's alignment dialog on the premise
that the game's own "Grid position" writes no blueprint field and instead moves
every entity by the negation of what is typed. Measured over grid positions of
`{3, 5}` and `{10, -7}`: the entities do not move. Not in
`get_blueprint_entities()`, not in the exported string, not after a round trip.
The game writes `position-relative-to-grid` and leaves every coordinate alone.
So the field is metadata, and #226 had already measured everything there is to
know about it.

Two things worth keeping.

- **The positive control is what makes a null result mean anything.** Four of
  the seven cases here would report "the coordinates did not change" whether the
  probe was right or reading the same field twice. The `shifted-entities` case
  places the same two chests three tiles left and four up through
  `set_blueprint_entities`, touching no snapping property, and its exported
  coordinates have to differ from the baseline. Without a control that can fail
  while the hypothesis holds, "nothing moved" is not evidence of anything, which
  is the #133 item 4 lesson in its null-result form.
- **#226's setter trap runs in both directions.** That probe found that setting
  `blueprint_position_relative_to_grid` turns `blueprint_absolute_snapping` on.
  This one found the reverse: setting `blueprint_absolute_snapping = false`
  **clears the position**. So a relative-mode row holds no grid position by the
  time anything is read, and asking whether its grid position moved the entities
  is a question about a value that is not there. Those rows are recorded and
  excluded from the scoring rather than counted as "did not move", per #133
  item 4. It also independently confirms #226 from the other end: relative
  snapping cannot carry a position because the game takes it away.

## Fixture policy

Capture once, commit the JSON with its provenance, assert offline. Copied from
the sibling repo, and the reasons are theirs:

- **Never hand-edit a fixture to make a test pass.** A mismatch is a finding.
- **Version-stamp every capture.** Steam updates the binary without asking.

The version stamp stopped being theoretical with `elevated-rail-collision.json`.
`core/lualib/collision-mask-defaults.lua` gives the cargo bay the elevated rail
layer in 2.0 and not in 2.1, the one difference in its list. A fixture has to
say which side of a change like that it is on, so record the cross-check in a
`versionDifferences` field rather than only the binary it came from.

`fixtures/section-index.json` records what was asked, what came back, the exact
binary it came from, and - importantly - that the only Factorio on this machine
is **2.1.12 while this editor targets 2.0.45 to 2.0.73**. The behaviour is
assumed stable across that range and was not measured on a 2.0.x binary.
`factorio.com/download/archive/` has every release if that ever needs settling.

The corpus has since grown past that range - see the note under "Order of
attack" above, `test-blueprints/` now spans 2.0.32 to 2.1.12. Five committed
fixtures (`copy-settings-schedule.json`,
`rail-signal-spots.json`, `rail-occupancy.json`, `rail-on-rail.json`,
`rail-placement.json`) still carry a `versionCaveat` saying the corpus
"declares nothing outside" 2.0.45 to 2.0.73. That was true when each was
captured and is not any more - do not hand-edit them to correct it, a
fixture's `versionCaveat` is provenance for the moment it was captured, not a
live claim, and a mismatch like this one is itself a finding rather than
something to fix in place. The probe scripts that generate that caveat have
been corrected so a future recapture states the wider range correctly.

## Scope

Behavioural reverse-engineering for interoperability - understanding what the
game computes so this editor can agree with it. Not extracting or redistributing
game code or assets. Keep it that way.
