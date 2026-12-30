import { afterEach, test } from 'vite-plus/test'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createServer } from 'vite-plus'
import { dataProxy } from '../packages/website/dataProxy'

/*
    Runs the dev server's real `/data` proxy options against a stand-in sprite
    server (#514). When a reply stops early, stock Vite leaves the browser's
    response open for good; the `configure` hook in dataProxy.ts ends it.
*/
const BODY = 'x'.repeat(100_000)

const cleanups: (() => unknown)[] = []
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** A dev server whose `/data` goes to `handler`, and the URL to reach it at. */
async function startProxy(handler: http.RequestListener): Promise<string> {
    const upstream = http.createServer(handler)
    await new Promise<void>(done => upstream.listen(0, '127.0.0.1', done))
    cleanups.push(() => upstream.close())

    const target = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
    const vite = await createServer({
        configFile: false,
        logLevel: 'silent',
        optimizeDeps: { noDiscovery: true },
        server: {
            host: '127.0.0.1',
            port: 0,
            ws: false,
            watch: null,
            proxy: { '/data': { ...dataProxy, target } },
        },
    })
    cleanups.push(() => vite.close())
    await vite.listen()
    const url = vite.resolvedUrls?.local[0]
    assert.ok(url, 'the dev server is not listening')
    return url
}

test('a complete reply comes through the /data proxy whole, with /data removed', async () => {
    const paths: (string | undefined)[] = []
    const base = await startProxy((req, res) => {
        paths.push(req.url)
        res.end(BODY)
    })
    const reply = await fetch(`${base}data/data.json`)
    assert.equal(await reply.text(), BODY)
    assert.deepEqual(paths, ['/data.json'])
})

test('a reply that stops early fails instead of hanging', async () => {
    const base = await startProxy((_req, res) => {
        res.writeHead(200, { 'content-length': BODY.length * 2 })
        res.write(BODY)
        setTimeout(() => res.destroy(), 20)
    })
    const reply = await fetch(`${base}data/data.json`, { signal: AbortSignal.timeout(3_000) })
    assert.equal(reply.status, 200)
    // A hang ends in a TimeoutError from the signal; a cut connection is a TypeError.
    await assert.rejects(reply.text(), { name: 'TypeError' })
})
