import type { ProxyOptions } from 'vite-plus'

/*
    The dev server's `/data` proxy to the sprite server on 8081.

    In a file of its own so tests/data-proxy.test.ts can run the real options
    without loading the rest of vite.config.js.
*/
export const dataProxy: ProxyOptions = {
    target: 'http://127.0.0.1:8081',
    rewrite: path => path.replace(/^\/data/, ''),
    /*
        Vite passes the body on with a bare `pipe`, which neither ends nor resets
        the browser's response when the sprite server's reply stops early. The
        page then waits forever on a request that has already failed. VS Code
        forwarding 8081 from the devcontainer is where that shows up (#514).
    */
    configure: proxy => {
        proxy.on('proxyRes', (proxyRes, _req, res) => {
            proxyRes.on('close', () => {
                if (!proxyRes.complete) res.destroy()
            })
        })
    },
}
