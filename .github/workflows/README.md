# Why CI looks like this

`ci.yml` is the only workflow that gates merges and deploys. This file holds the
reasoning behind it: what was measured, what was tried and rejected, and which
parts look like they could be simplified but cannot.

The workflow itself keeps only short guards, placed where someone is about to
undo the thing the guard protects. Everything longer lives here.

**Every number below names how and when it was measured.** If you repeat one,
re-measure it first. Two figures in this repo went stale without anyone
noticing, and both were being quoted as settled fact.

## The job graph

```
changes ──┬── checks ─────────┐
          │                   ├── deploy
          ├── e2e (5 shards) ─┘
          └── rust

ci-result              (waits on changes, checks, e2e and rust)

code-scanning          (no dependencies, and nothing depends on it)
```

Every job runs on `ubuntu-latest`. There is no Windows or macOS runner here,
which is what makes moving the whole matrix into a Linux container possible.

`deploy` runs only on a push to `wormeyman-space-age-support` or a manual
dispatch with the deploy input set. It never runs on a pull request.

Merging to that branch ships to https://fbe.factorygamefan.com, so a merge is a
release.

## `changes`: skip the jobs that cannot see the change

Every pull request used to run all seven jobs. A Cargo.lock-only crate bump
spent about 23 minutes of runner time, 17 of it on four Playwright shards that
cannot observe a Rust change. Renovate makes that the common case rather than a
corner case: 14 of the 20 bot pull requests before 2026-09-01 were single Rust
crate bumps.

The job lists the files a pull request touches and sets two outputs. `checks`
and `e2e` wait on `web`. The `rust` job waits on `rust`.

Measured on PR #315, an exporter-only diff, 2026-09-02: 6.5 minutes of runner
time against about 23 before.

### Why a job-level `if:` and not `on.pull_request.paths`

A workflow-level path filter skips the whole run, so the pull request shows no
CI at all. That is indistinguishable from CI being broken, and it would block
any check that is ever marked required, because a skipped workflow never
reports.

A skipped job does report. `checks` and `rust` both appear greyed out rather
than missing.

**One exception, and it is why this section is longer than one line.** A skipped
matrix job never expands its matrix. Measured on PR #315: `e2e` reported as a
single check under the literal, uninterpolated name
`Playwright ${{ matrix.shard }}/${{ strategy.job-total }}`, and the names
`Playwright 1/4` through `4/4` (the suite had four shards then, five now) did
not appear on the pull request at all.

So never mark a shard as a required check. On a pull request that skips
Playwright its name would be missing rather than skipped, and the merge would
wait forever. Require `CI result` instead (next section).

### Two deliberate choices

It fails open. Any error listing the files leaves both outputs true and the run
does everything. A wasted run costs minutes. A gate that skips itself quietly
costs a bad merge.

`web` is the loose one. Anything outside `packages/exporter`, or inside its
`data/output` directory, turns it on. The generated JSON and textures are web
inputs, so a dataset-only PR must run Playwright too. A README-only change
outside the exporter still runs Playwright.

Anything that is not a pull request runs every job. `deploy` is gated on `checks`
and `e2e`, so narrowing either one on a push would change when the site ships.

Cost: `checks` and `e2e` now wait on this job. Measured 2026-09-02 over 5 runs,
median 3s, max 7s. It checks nothing out and makes one API call.

## `ci-result`: the one check to require

It runs after `changes`, `checks`, `e2e` and `rust`, whatever happened to them,
and reports one name, `CI result`. A job may be skipped only when `changes`
said it was not needed. If `changes` itself fails, everything behind it is
skipped, and this job goes red instead of passing on a run that tested nothing.

`code-scanning` is left out on purpose. It is red on every pull request while
the default branch has a severe alert, including the one that fixes it, so
requiring it would block the fix.

`scripts/ci-result.test.mjs` runs the job's own filter over each case.

## `checks`: format, lint, type check, unit tests

`vp check .` replaced separate oxfmt and oxlint steps. `lint.options.typeCheck`
is now true in `vite.config.ts`, which it could not be while `packages/website`
carried 15 unchecked type errors (issue #78).

Measured 2026-09-02 over 11 successful runs: median 37s, range 31s to 42s. An
earlier comment in `ci.yml` said 46s, which is above every sample in that set.

### The Worker gets its own type check (#518)

`vp check .` never looks at `packages/worker`. The root tsconfig excludes it and
the lint pass ignores it, because its types come from `worker-configuration.d.ts`,
a gitignored file that `wrangler types` writes. `deploy` bundles the Worker with
esbuild, which strips types without checking them, so before this step a type
error in the Worker would have shipped.

The step runs `wrangler types`, then `tsc` under the Worker's own tsconfig. Both
come from the lockfile. `npx --no` makes a missing one fail rather than fetch the
latest from npm. `wrangler types` needs no Cloudflare login and no network for
this config: measured 2026-09-25 on macOS with outbound network blocked and an
empty wrangler config directory, it wrote the file and exited 0. Linux arm64 in
the devcontainer image gave the same result.

It runs **before** `vp check .` on purpose. The generated file then sits in the
tree, as it does on any machine that has run `wrangler types`. That is the
state where #413's bug showed up. Measured with the file present: `vp check .` stays green, and
removing `packages/worker` from the root tsconfig's `exclude` turns it red with
the TS2345 on `document.body.append`. Run after it, CI could not see that
regression.

`wrangler types --check` is not needed. It asks whether a file already on disk
is up to date, and this step writes the file fresh on every run. It only makes
sense for a committed copy, which this repo keeps out of git on purpose.

### `vp test` now runs a production build

`tests/production-bundle.test.ts` (#322) calls Vite's `build()` in-process and
greps the emitted chunks, so `import.meta.env.DEV` stripping the Playwright test
API from executable JavaScript (#292) has coverage that a `vp dev`-only e2e suite
cannot give it. It is the cheaper of the two options in #322 - a build and a
string scan, no browser and no preview server - which is why it sits here rather
than as a Playwright spec or a new `deploy`-adjacent job. `deploy` already needs
`checks`, so a leak blocks the release.

The build is `packages/website` at its real `vite.config.js`, with the same
`define` substitution and tree-shaking as production. The test reads emitted
JavaScript and maps in memory (`write: false`), so it neither overwrites a local
`dist` nor runs the sprite-copy write hook. It verifies compilation, not whether
the canvas renders; the browser suite still covers the dev build.

Public source maps are intentional (#328). This editor's source is public, and
maps make production errors debuggable in browser devtools. They retain
`sourcesContent`, including the original test API code, and the executable chunks
link to them with `sourceMappingURL`. The Worker/static-assets service serves
those maps like other assets. The test asserts that source remains in the maps
while the API is absent from executable JavaScript. This is not a claim that the
test API's source text is secret or absent from all deployed bytes.

### The strict-ratchet recipe (the type-check gate is gone)

A `Type-check gate` step used to run alongside `vp check`. The two answered
different questions. `vp check` asks whether the code type-checks under the flags
that are currently on. The gate asked whether the error count had risen above a
committed baseline. Once `strict: true` landed (issue #77) the baseline was back
to 0, which left the gate redundant until the next flag flip, and #268 removed
the step, the script, its test and the baseline.

**Keep this recipe. It is the part that is expensive to rediscover.** It does not
depend on the gate still existing - it describes how to stand a counting job back
up for one flag flip and retire it again. To turn on a new strict flag without a
red build on every commit in between:

1. Turn the flag on in a **second** TypeScript project that nothing compiles
   with and only the counting job reads.
2. Start the baseline at whatever the current error count is.
3. Ratchet it down, keeping that job green the whole way.

Turning the flag on in the root config instead fails the `vp check` step on the
first commit and every one after, whatever the baseline says, because `vp check`
runs first and tolerates nothing.

Issue #77 ran it from 24 to 0 this way.

## `rust`: compile the exporter

`packages/exporter` is Rust. Nothing compiled it until this job existed, so a
broken crate bump or a breaking API change was invisible until somebody built it
by hand on macOS.

The job **compiles** the exporter. It cannot **run** it, and the difference
matters before anyone extends it. Running it needs a Factorio install to extract
from, and sprite encoding shells out to a `basisu` binary picked by
`basisu_for()` in `src/setup.rs`, one per platform. Compiling needs neither:
`basisu` is invoked through `Command::new` at run time, there is no `build.rs`,
and no dependency is platform-gated.

Extending this job to run the exporter would be a bigger change than it looks.
The Linux and macOS `basisu` builds encode the same PNG to different bytes, so a
run here would not reproduce the committed textures. CLAUDE.md has the numbers.

So a crate that changes runtime behaviour without breaking the build will pass.

`--locked` is load-bearing. It fails if `Cargo.lock` disagrees with `Cargo.toml`,
which is exactly the mistake a dependency pull request can make. Renovate updates
the lockfile itself, and this is what checks that it did.

It is a separate job rather than a step in `checks` so the two run in parallel
instead of adding to that job's wall clock.

### The cache was most of this job

Measured on run 35543940158, 2026-09-20. The Linux job took 90s, and 68s of that
was the cache: 49s to restore and 19s in the post step. The work it protects,
build plus test plus fmt plus clippy, was 13s. The cache itself was 1,884 MB.

Debug info was the bulk of it. Measured locally the same day, a clean build
directory for this crate is 1.7 GB, 1.2 GB of that in `target/debug/deps`, and
building with `CARGO_PROFILE_DEV_DEBUG=false` and `CARGO_INCREMENTAL=0` gives
506 MB instead. The build did not get slower, 15.6s against 20.3s on the same
machine. Nothing in this job opens a debugger, so the information was being
compressed, uploaded, downloaded and decompressed for nobody.

Both are set as job-level `env:` rather than in `Cargo.toml`, so a developer
building locally keeps backtraces with line numbers.

**The cache key had to change with them, and that is the part worth
remembering.** `actions/cache` does not re-save on a hit, so leaving the key
alone would have restored the old 1.9 GB cache for its lockfile forever and
never replaced it. The `v2` in `cargo-v2-...` exists for that, and any future
change to how these artifacts are produced needs the same bump.

Measured on a runner afterwards, same day, run 35545415494:

|                  | before   | after                          |
| ---------------- | -------- | ------------------------------ |
| cache size       | 1,884 MB | 251 MB                         |
| restore          | 49s      | 6s                             |
| save (post step) | 19s      | 0s on a hit, 4s when it writes |
| whole job, warm  | 90s      | **30s**                        |

The first run after the key changes has no cache to restore and pays a full
build: 100s, of which 68s is `Build` and 19s is `Clippy`. That is the shape to
expect from any future key bump, and it is not a regression.

### `-D warnings` on clippy

Plain `cargo clippy` exits 0 with warnings. Measured. Without `-D warnings` the
step would be green forever and report nothing, which is worse than having no
check at all, because it looks like coverage.

Format and clippy arrived non-blocking, with 4 fmt sites and 10 clippy findings.
The `continue-on-error` came off in the same pull request that cleared them,
deliberately: a check nobody has to fix is a check nobody reads.

### Clippy agrees on every host

`download()` in `src/setup.rs` chooses its extractor with a runtime `match` on
`std::env::consts::OS`, so every target compiles both arms and both `out_dir`
and `stream` are read everywhere. `cargo clippy -- -D warnings` reports 0 on
this job and 0 on a Mac. Measured 2026-09-20, either side of the commit that
made the change: before it the same command gave 2 errors on macOS and none
here.

Put a `#[cfg(target_os)]` back around either arm and the split returns, with
clippy proposing `_out_dir` and `_stream`. That autofix compiles on macOS and
breaks this job, where the other arm still reads the original names.

### Why there is no Windows runner

There was one, `rust-windows`, on `windows-latest`. The Linux job compiled the
linux cfg block of `src/setup.rs` and skipped the Windows one, so a chunk of
that file was checked by nothing. Not theoretical: `zip` had exactly one call
site in the whole crate, inside `#[cfg(target_os = "windows")]`, and the zip v2
to v8 pull request passed the Linux job green with its only consumer
uncompiled. Six majors, covered by nothing.

The runtime `match` closes that at the source. Both arms compile on every
target, so this job now type-checks the `zip` call site and the `tokio-tar` one
alike, and the Windows job covered no code it misses.

A cross-check is still unavailable, and the reason moved rather than went away.
`cargo check --target x86_64-pc-windows-msvc` runs build scripts, and any
`-sys` crate then builds C for a Windows target. Dropping `zip`'s default
features removed `zstd-sys`, the crate this section used to name, and
`liblzma-sys` took its place: `async-compression` needs it because the Linux
download really is a `.tar.xz`, confirmed against the published
`factorio-demo_linux_2.0.68.tar.xz`. Measured from macOS 2026-09-20, the check
stops at `'stdlib.h' file not found`, because no Mac or Linux host carries the
Windows SDK headers.

What is no longer covered is narrow and worth naming: nothing checks that the
exporter's dependency tree still builds on windows-msvc. A crate bump could
break `npm run start:exporter` for a Windows contributor while CI stays green.

macOS is not covered either. `download()` panics on the unsupported-OS arm
before it reaches an extractor at all.

## `e2e`: the Playwright suite

The suite ran nowhere but a maintainer's laptop until this job existed. That gap
was not theoretical. PR #222 arrived with every check green and a
`blueprint-round-trip.spec.ts` failure in it, dropping
`position-relative-to-grid` from every absolutely-snapped blueprint, 325 of the
corpus's 367. `vp check` and `vp test` cannot see any of that, because the whole
decode to model to serialize path needs `FD` loaded, which needs a browser and
the sprite server.

It needs no Factorio and no network beyond npm. The corpus is committed under
`test-blueprints/` and the sprite data under `packages/exporter/data/output`, so
this stays as offline as the rest of CI.

### Sharding is the lever, not `workers`

The first push run spent 708s of its 774 inside `Run Playwright specs`.
Everything else, checkout, `vp install`, the browser download on a cold cache and
both dev servers, came to 56s. The part that shards is essentially all of it, and
each added runner pays about a minute to take a quarter off the rest.

Raising `workers` is the other obvious knob and the wrong one.
`playwright.config.ts` pins `workers: 1` because the specs share ports 8080 and
8081 and a single editor instance, and that conflict is **within a machine**.
Giving each shard its own runner, and so its own pair of dev servers, sidesteps
it instead of solving it.

`fail-fast: false` because a red shard should not cancel the others. The point
of running the suite is to learn what broke, and cancelled shards answer that
much less well than finished ones.

### The spread is the point

Measured over this job's first three runs, the slowest leg came out at 213s, 225s
and 250s. Re-measured 2026-09-02 over 44 shard legs: median 226s, range 170s to
337s.

Do not collapse this into one figure. Each sample in turn looked precise enough
to quote, and each was contradicted by the next run of the same suite on the same
code. A shared runner's throughput is not a property of this repo. Do not treat a
slow run as a regression without at least a second sample.

Playwright splits shards by test count rather than by duration, and the specs
here are nowhere near uniform. The corpus-wide ones (`sprite-data`,
`entity-accessors`, `blueprint-round-trip`) dwarf the rest, so the honest
prediction was lopsided legs. Measured on 2026-09-02, they landed within 11% of
each other. Recorded because the prediction was wrong, and the next person
sizing a shard count should trust the numbers over the reasoning. That was true
then and stopped being true as the suite grew: see the next section.

### Balancing the Playwright shards by duration

`--shard=k/n` deals out spec files so each shard gets about the same number of
tests. By 2026-11-24 that had drifted far from equal work. Measured over nine
runs of the suite on 2026-11-24 and 2026-11-25 (36 shard jobs, the 535 tests that exist now, every
test's duration rescaled to a median runner), the four count-balanced shards
held 8.5, 10.4, 7.7 and 7.5 minutes of tests. Shard 2 owned the slow
canvas-heavy files, about 4.5 s per test against about 3 s on shards 3 and 4, so
it was the longest in every run. Its job ranged from 8.1 to 17.1 minutes across
those nine runs, on the same tests: a GitHub runner's speed varies by about
2.4x, and a runner 1.85x slower than the median would have hit the 20 minute
`timeout-minutes`. Moving to five shards by count alone does not fix it: the
same model predicted 7.7, 7.0, 8.6, 5.3 and 5.6 minutes.

So the job now picks its own files. `scripts/shard-specs.mjs` lists every spec
file, gives each one a duration from `tests/shard-durations.json`, and deals
them longest first onto whichever shard is lightest at that moment (the LPT
rule, within 4/3 of the best possible split and here almost exactly even). Every
shard job runs the same deterministic script on the same inputs, so they agree on
the split without sharing anything, and every file lands on exactly one shard.
The `Pick this shard's spec files` step prints the arguments it will pass to
Playwright, and the prediction.

Predicted on the committed durations (`node scripts/shard-specs.mjs --plan
--total 5`, a median runner, minutes of tests): 6.8 on every shard, over 18 to 21
files and 83 to 130 tests each. A job adds about 0.6 minutes of setup, so about
7.4 minutes on a median runner and about 11.5 on the slowest runner seen
(1.6x). Total runner time barely moves, about 37 minutes either way,
because it is the test minutes plus about 0.6 per runner and balancing does not
change the sum. The gain is the longest leg, 11.0 to 7.4 minutes on a median
runner, and the deploy gate that waits on it. These are predictions from
the model, not a measurement of the new CI. Re-measure after the first runs, and
refresh the durations if the legs are not within about 15% of each other.

**Where the file list comes from.** `playwright test --list --reporter=json`, so
the script sees exactly what Playwright would run through the same `testDir`,
`testMatch` and any `testIgnore`. A glob of its own would drift from
`playwright.config.ts` the first time someone changed one. It runs Playwright's
CLI with the node that runs the script, from the repository root, rather than
through `npx`, so it also works from another directory (`npx` stops with
`EBADDEVENGINES` there). Measured 2026-11-25 locally: 0.65 to 0.8 s per shard job, and
the step comes right after the install, before the browser download and the dev
servers, so a bad pick fails in seconds.

**Files the timing file does not know.** A new spec file is not in
`tests/shard-durations.json`, and it still gets a shard: it is assumed to cost
`fallback_seconds_per_test` for each test the listing reports. That figure is
3.8 s, the mean over all 535 timed tests (the median file is closer to 2.4 s per
test, but a new file's cost is unknown and the mean is what the suite as a whole
costs per test, so the total is not underestimated). A file in the JSON that no
longer exists is ignored. So an old timing file can unbalance the shards a
little but cannot drop or repeat a spec. Nothing forces a refresh when a spec
is added.

**An empty shard fails.** If the matrix has more shards than the suite has
files, the script exits 1 with `shard k/n has no spec files`, and the workflow
step fails a second time on an empty list file. It does not pass quietly,
because `npx playwright test` with no file arguments runs the entire suite, so
an empty list that fell through would make that shard run everything. Nothing
reaches that today (96 files, 5 shards). If it does, lower the matrix.

**Positional arguments are regular expressions.** Playwright does not read a
file argument as a path. It compiles it with `new RegExp(arg, 'gi')`, so
case-insensitive, and tests it against the file's absolute path. Passing the
plain path would work only by luck. Two ways it does not, both confirmed
2026-11-25 with temporary spec files: `a+b.spec.ts` and `e[1].spec.ts` match no
file at all, so Playwright ran nothing for them and the shard stayed green, and
`Foo.spec.ts` beside `foo.spec.ts` ran both files twice. So the script prints each
file as an escaped pattern anchored at the end (`tests/a\+b\.spec\.ts$`), and
before printing it compiles every pattern the way Playwright does and requires
that each one selects exactly one listed file, its own. It exits 1 otherwise. Two
spec paths that differ only in case therefore stop the run, because no argument
can pick one of them alone; rename one. `--paths` prints plain paths for people.
If Playwright changes how it reads arguments, the check to repeat is
`npx playwright test --list <the shard's arguments>`, whose test count must match
the plan.

**A committed `.only` fails CI.** `playwright.config.ts` sets
`forbidOnly: !!process.env.CI`. The picker's `--list` ignores `.only`, so without
it the shard that held the `.only` would run one test while the others ran
everything. Before the shards picked their own files, `--shard` applied a `.only`
to the whole suite. Locally `.only` still works.

**The shard count lives in one place**, the `shard:` list in the `e2e` matrix in
`ci.yml`. The job name and the picker read `strategy.job-total` from it, so
changing the list is the whole change (plus the figures in this document). The
job names become `Playwright 1/5` through `5/5`. No ruleset requires them (see
the `changes` section), and `deploy` needs the `e2e` job id, which did not
change.

**Refreshing the durations.** The numbers go stale as specs change. Download the
job logs of a few recent runs and refit:

```sh
gh run list --workflow CI --branch wormeyman-space-age-support --status success --limit 9 \
  --json databaseId --jq '.[].databaseId'
# for each run id, and each job whose name starts with "Playwright":
gh run view <run-id> --json jobs --jq '.jobs[] | select(.name | startswith("Playwright")) | .databaseId'
gh api --allow-escape-sequences repos/FactoryGameFan/factorio-blueprint-editor/actions/jobs/<job-id>/logs \
  > logs/<run-id>_<shard>.log
node scripts/shard-durations.mjs --logs logs \
  --source "9 CI runs of the e2e job on <dates>, run ids <first> to <last>"
node scripts/shard-specs.mjs --plan --total 5
```

The script keeps only tests that exist in the checkout it runs in (it lists them
with `--list`), so a test renamed since the logs were taken is not timed twice.
Run it from a checkout of the commit you are balancing. Use runs that finished
green (a failed test has no usable duration, and the parser keeps only passing
ones) and at least a handful of them, because the
fit's job is to cancel out which runners the logs landed on: with one or two
logs it cannot tell a slow runner from a slow test. The script prints the speed
factor range it found (0.57 to 1.60 on the committed set; 1.00 is the median
runner) as a sanity check. Commit the new JSON with the plan output in the
message.

The 20 minute timeout is a backstop against a hung suite, not an estimate. A
shard that has genuinely stopped making progress should be killed. One that is
merely slow should not.

### The browser cache is keyed on the resolved version

`@playwright/test` is a caret dependency, so the resolved version, and with it
the browser build the runner needs, can move without `package.json` changing.
Keying the cache on the resolved version makes a stale cache impossible. Keying
on `^1.62.0` would serve yesterday's browser to today's Playwright, which fails
as a missing `chrome-headless-shell` executable and reads as a suite-wide
regression rather than a cache miss.

This also means a `@playwright/test` bump reinstalls browsers by itself. CI needs
no manual `npx playwright install` step in the pull request.

### `playwright install-deps` was deleted, not retried

The ubuntu-24.04 image already carries every shared library the cached chromium
needs, so `playwright install-deps` had nothing to do on a cache hit, while being
by a wide margin the least reliable step in the workflow. Over 44 runs of it:
median 17s, a tail to 686s, and 2 that never finished and took the job timeout
and the deploy with them. The suite then passed on all four shards with it
removed entirely.

Why it hung, since the number alone does not say: apt stalls on the mirrorlist
fetch. **Wrapping it in `timeout` does not help and actively hurts.** `timeout`
kills its own child, `npx`, while the root-owned `apt-get` underneath survives
holding `/var/lib/apt/lists/lock`, so every retry after the first dies instantly
on the lock. That was measured too, on all four shards, and is why this is a
deletion rather than a retry.

What replaced it is an assertion, not an install: ask the linker whether anything
is actually missing. About a second, and it cannot hang. If a future runner image
drops a library, this fails naming the binary instead of surfacing as chromium
failing to launch inside an unrelated spec.

### The binary count is part of that assertion

`expected=2` is the more important half of the check. The first draft looked for
`headless_shell` when the file is `chrome-headless-shell`, so it silently probed
one binary rather than two and reported a clean result for a binary the specs do
not run. `headless: true` in `playwright.config.ts` means the headless shell is
what they use.

A missing-library count is only meaningful next to the number of things it looked
at.

### The dev servers

The job runs the same `npm run localpreview` a maintainer runs locally, rather
than a second copy of "how to start the two servers" that can drift from it. It
refuses to start if either port is taken and ties both lifetimes together, so a
half-started pair fails at that step instead of presenting as `/data` 502s inside
the specs.

`serve` is a declared devDependency rather than something `localpreview` fetches
fresh with `npx --yes`, which is what it did until this job existed. Unpinned was
tolerable while that command only ran on a laptop. As a CI dependency it is a
package resolved at run time that the lockfile has no opinion about, and the
whole point of `vp install --frozen-lockfile` is that nothing else in the run is.
It costs about 990 lines of lockfile for a dev-only static file server, and buys
a reproducible sprite server plus Renovate tracking the thing.

stdout is redirected to a file rather than inherited, which is not cosmetic: a
backgrounded process holding the step's stdout pipe open can stop that step from
ever completing. The log is uploaded with the report on failure, because "the
specs all failed" and "the sprite server never started" look identical from the
Playwright output alone.

`localpreview` exits non-zero on a port clash but otherwise never returns, so
readiness has to be polled rather than awaited. Both ports, since Vite comes up
first and the specs need the sprite server too.

## `code-scanning`: fail on open high or critical alerts

A CodeQL `js/polynomial-redos` alert (high) sat open on the default branch for a
month, from 2026-10-25. Alerts appear in the Security tab and nowhere else, and
a pull request's annotations cover only the lines it changes, so nothing in CI
or in a review ever showed it. This job turns an open, severe alert into a red
check. `scripts/code-scanning-gate.mjs` does the work and has unit tests
(`scripts/code-scanning-gate.test.mjs`, run by `vp test`).

### What it asks

`GET /repos/{repo}/code-scanning/alerts?state=open&ref=refs/heads/<default>`,
every page, then keeps alerts whose `rule.security_severity_level` is `high` or
`critical`.

- **`security_severity_level`, not `severity`.** Per the REST docs for listing
  code scanning alerts, `severity` is `none`/`note`/`warning`/`error`, and
  `security_severity_level` is `low`/`medium`/`high`/`critical` (null for a rule
  that is not a security rule). The alert this exists for is `severity: warning`
  and `security_severity_level: high`, so reading `severity` would have passed it.
- **The API's own `severity` query parameter is not used.** The docs describe
  one value. Measured 2026-11-24: `severity=critical,high` happened to return
  both open alerts, but `severity=critical&severity=high` returned only the
  last. Filtering on our side avoids depending on either.
- **The branch name is `github.event.repository.default_branch`**, so a rename
  of the default branch needs no edit here. An unknown ref is not an error to
  the API: `ref=refs/heads/nonexistent` answers `[]` with status 200. So when
  there are no alerts the script also asks `code-scanning/analyses` for that
  ref, and prints a `::warning::` if there is none. It is a warning, not a
  failure, so a repository whose first scan has not finished is not "broken".

### It judges the default branch, on every event

Pull requests are judged on the default branch's alerts too, not on their own
`refs/pull/N/merge`. CodeQL here is the **default setup** (measured 2026-11-24
with the `code-scanning/default-setup` endpoint: `configured`, `schedule:
weekly`, javascript-typescript among its languages), a separate run with no
ordering against `ci.yml`. A pull request's analysis may not exist when this job
starts, and a check that waited for it would be a polling loop with a timeout.
The default branch's alerts are always settled.

The price, stated plainly: **every pull request is red while the default branch
has a severe alert open, including the pull request that fixes it.** The fix
turns the check green only after it merges and CodeQL re-analyses the branch.
It is not part of `CI result` (see `ci-result`), so it does not block a merge. If that noise ever outweighs the signal, the one-line change is
`if: github.event_name != 'pull_request'` on the job, which leaves push and
manual runs red and pull requests silent.

It does not run behind `changes`. An alert has nothing to do with which files a
pull request touches.

A run happens only when something triggers `ci.yml`: a push, a pull request or a
dispatch. An alert that appears while the repository is quiet (CodeQL's weekly
scan finds it on unchanged code) goes red at the next trigger, not at once. A
`schedule:` trigger on `ci.yml` would run every job daily, `e2e` included, so
it is not here. Run `gh workflow run CI` for an on-demand check.

### Deploy is not gated on it

`deploy` needs `checks` and `e2e` only. A red `code-scanning` on a push to the
default branch shows as a red X on that commit but does not stop the release.
That was chosen on purpose: a pending alert is not a reason to hold back an
unrelated fix, and the thing that is, a broken build, is already held by the
other two jobs. To make it block, add `code-scanning` to `deploy`'s `needs`; the
cost is that a standing alert then blocks every deploy until it is fixed or
dismissed, including the deploy of its own fix.

### Permissions, and fork pull requests

The job declares `security-events: read` and `contents: read`; nothing writes.
GitHub's workflow syntax docs (`permissions`, "Changing the permissions in a
forked repository") say that for a `pull_request` from a fork "the permissions
are adjusted to change any write permissions to read only", and that the
`permissions` key can "add and remove read permissions for forked repositories".
So `security-events: read` should survive on a fork, and a fork PR should be
checked like any other. That is documentation, not a measurement: a fork run
cannot be tested from here. The script therefore keeps a safety net rather than
relying on it. On a `pull_request`, an error that says the token is not allowed
to read alerts (401 "Bad credentials", 403 "Resource not accessible by
integration" or "Advanced Security must be enabled", 404 "Not Found") prints a
`::notice::` and passes: the author cannot grant the permission, and the push
run on the default branch still gates.

Anything else fails, on every event. That includes a rate limit, which GitHub
sends as 403 or 429 ("API rate limit exceeded", "secondary rate limit"):
status alone cannot tell it from a missing permission, so the message is
checked too, and a rate limit is never mistaken for one. A 503 fails as well.
On push and dispatch even the permission errors fail, because a gate that skips
itself quietly is the failure this exists to end.

### API cost

A green run makes 2 calls: one page of alerts and one analyses lookup. The
analyses lookup must not paginate. `per_page=1` over `--paginate` follows every
next link, one per analysis ever uploaded, and measured 2026-11-24 this
repository had 685 of them: about 690 calls and 2 minutes 22 seconds per run,
against the 1,000 requests an hour a `GITHUB_TOKEN` gets. `alertsRequest` and
`analysesRequest` in the script build the two requests, and the tests pin that
one pages and the other does not.

### Output

The log lists each alert as `#number rule-id severity path:line html_url`, worst
first. The step summary holds the same as a table. Every field comes from the
API, so each goes through `oneLine` (the same flattening as
`scripts/triage-labels.mjs`) before it is printed, and so does the text of a
failure: a step's output is parsed for `::command::` workflow commands at the
start of a line, and every line here has a prefix. The only lines that start
with `::` are the script's own fixed messages. The runner also acts on the
legacy `##[command]` form anywhere in a line, so `oneLine` breaks up `##[` with
a zero-width space.

In the table, every character markdown acts on is backslash-escaped (`cell`), so
a `|`, a backtick or a bracket in a path cannot open a cell, span or link. The
alert number links to its URL only when the URL is plain `https://` with no
spaces, parentheses or brackets; any other value is shown as escaped text.

## `deploy`

Gated on both `checks` and `e2e`, not just `checks`. The class of bug this covers
is the one that motivated `e2e`: a change that type-checks, lints and passes
every unit test while breaking the editor in a browser. PR #222 dropping
`position-relative-to-grid` is the worked example, and `checks` was green on it.
Without `e2e` here, exactly that could reach fbe.factorygamefan.com.

`code-scanning` is not in that list on purpose. See its section above.

### The `production` environment

The job runs in the `production` environment, which holds the Cloudflare
secrets. A repository secret can be read by a workflow on any branch, so anyone
who can push a branch could print it. An environment secret is given only to a
job that names the environment, and the environment's deployment branch rule
allows only `wormeyman-space-age-support`.

Two settings on GitHub make that true, and neither is visible in this file: the
branch rule on the environment, and the absence of repository secrets with the
same names. Without the rule, any branch can name the environment and read them.

The price is the deploy's critical path growing by the length of the suite's
slowest shard, so a deploy that used to start after `checks` alone now waits
three to four minutes (the figure when the suite ran on four count-balanced
shards; the duration-balanced five should shorten it, unmeasured). It was
thirteen before the suite was sharded across four runners, which is most of why
it was sharded. If the wait ever stops being worth
paying, this gate is the thing to reconsider rather than the job.

## Known flake

`tests/quick-actions.spec.ts:611` can fail with `Expected: 2, Received: 3`. The
mechanism is documented in that spec's own header: `page.waitForTimeout(200)` has
no upper bound, so under shard CPU contention the 500ms debounce fires before the
undo lands. It is the shard, not your change. Do not paper over it.
