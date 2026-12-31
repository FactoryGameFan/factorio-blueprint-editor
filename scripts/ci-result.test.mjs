import { expect, test } from 'vite-plus/test'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/*
    `CI result` is the check meant to gate merges, so a wrong answer there lets
    an untested change in. The filter is lifted out of ci.yml rather than copied,
    for the reason given in ci-changes.test.mjs.
*/
const workflow = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    '.github',
    'workflows',
    'ci.yml'
)
const filter = /jq --exit-status '([^']+)'/.exec(readFileSync(workflow, 'utf8'))?.[1]

const passes = ({ web = 'true', rust = 'true', ...results }) => {
    const job = name => ({ result: results[name] ?? 'success', outputs: {} })
    const needs = {
        changes: { ...job('changes'), outputs: { web, rust } },
        checks: job('checks'),
        e2e: job('e2e'),
        rust: job('rustJob'),
    }
    const run = spawnSync('jq', ['--exit-status', filter], { input: JSON.stringify(needs) })
    // 0 is true and 1 is false. Anything else means that jq itself failed.
    expect([0, 1]).toContain(run.status)
    return run.status === 0
}

test('passes when every job passed', () => {
    expect(passes({})).toBe(true)
})

test('passes when a job was skipped because the change cannot affect it', () => {
    expect(passes({ web: 'false', checks: 'skipped', e2e: 'skipped' })).toBe(true)
    expect(passes({ rust: 'false', rustJob: 'skipped' })).toBe(true)
})

test.each(['checks', 'e2e', 'rustJob'])('fails when %s did not pass', job => {
    for (const result of ['failure', 'cancelled', 'skipped']) {
        expect(passes({ [job]: result }), result).toBe(false)
    }
})

test('fails when the job that decides what to run failed', () => {
    const skipped = { checks: 'skipped', e2e: 'skipped', rustJob: 'skipped' }
    expect(passes({ changes: 'failure', web: '', rust: '', ...skipped })).toBe(false)
})
