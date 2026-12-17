import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi, beforeAll, beforeEach, afterEach } from 'vitest'

import { fetchBuildStartWithRetry } from '../src/util.js'
import { BStackLogger } from '../src/bstackLogger.js'

// Real fetch against a local server: the setup file stubs the global fetch, so restore it.
beforeAll(() => {
    vi.unstubAllGlobals()
})

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void

describe('fetchBuildStartWithRetry against a real server', () => {
    let server: http.Server | undefined
    let requests: Array<{ method?: string, body: string, authorization?: string }>

    const listen = async (handlers: Handler[], port = 0) => {
        server = http.createServer((req, res) => {
            let body = ''
            req.on('data', (chunk) => body += chunk)
            req.on('end', () => {
                requests.push({ method: req.method, body, authorization: req.headers.authorization })
                handlers[Math.min(requests.length, handlers.length) - 1](req, res, body)
            })
        })
        await new Promise<void>((resolve) => server!.listen(port, '127.0.0.1', resolve))
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v2/builds`
    }
    const init = { method: 'POST', headers: { Authorization: 'Basic dXNlcjprZXk=', 'Content-Type': 'application/json' }, body: '{"name":"build"}' }

    beforeEach(() => {
        requests = []
        vi.spyOn(Math, 'random').mockReturnValue(0.5)
        vi.spyOn(BStackLogger, 'warn').mockImplementation(() => {})
    })

    afterEach(async () => {
        vi.restoreAllMocks()
        if (server) {
            server.closeAllConnections()
            await new Promise((resolve) => server!.close(resolve))
            server = undefined
        }
    })

    it('resends the same request after an HTML 503 and waits for Retry-After', async () => {
        const url = await listen([
            (_req, res) => {
                res.writeHead(503, { 'Content-Type': 'text/html', 'Retry-After': '0' })
                res.end('<html><body>503 Service Unavailable</body></html>')
            },
            (_req, res) => {
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end('{"build_hashed_id":"build_id","jwt":"jwt"}')
            }
        ])
        const response = await fetchBuildStartWithRetry(url, init)
        expect(await response.json()).toEqual({ build_hashed_id: 'build_id', jwt: 'jwt' })
        expect(requests).toHaveLength(2)
        expect(requests[1]).toEqual(requests[0])
        expect(requests[0]).toEqual({ method: 'POST', body: '{"name":"build"}', authorization: 'Basic dXNlcjprZXk=' })
        expect(BStackLogger.warn).toHaveBeenCalledWith('[Start_Build] Attempt 1 failed with HTTP 503, retrying in 0ms')
    })

    it('backs off about two seconds after a 503 without Retry-After', async () => {
        const url = await listen([
            (_req, res) => res.writeHead(503).end('{}'),
            (_req, res) => res.writeHead(200).end('{}')
        ])
        const startedAt = Date.now()
        const response = await fetchBuildStartWithRetry(url, init)
        expect(response.status).toBe(200)
        expect(requests).toHaveLength(2)
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1990)
    })

    it('does not resend after the server drops the connection', async () => {
        const url = await listen([(req) => req.socket.destroy()])
        await expect(fetchBuildStartWithRetry(url, init)).rejects.toThrow('fetch failed')
        await new Promise((resolve) => setTimeout(resolve, 2500))
        expect(requests).toHaveLength(1)
        expect(BStackLogger.warn).not.toHaveBeenCalled()
    })

    it.each([401, 500])('does not resend a %i', async (code) => {
        const url = await listen([(_req, res) => res.writeHead(code).end('{"message":"error"}')])
        const response = await fetchBuildStartWithRetry(url, init)
        expect(response.status).toBe(code)
        expect(requests).toHaveLength(1)
    })

    it('retries a refused connection until the server is up', async () => {
        const probe = http.createServer()
        await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
        const port = (probe.address() as AddressInfo).port
        await new Promise((resolve) => probe.close(resolve))

        let serverUp: Promise<string> | undefined
        vi.mocked(BStackLogger.warn).mockImplementation(() => {
            serverUp ??= listen([(_req, res) => res.writeHead(200).end('{}')], port)
        })
        const response = await fetchBuildStartWithRetry(`http://127.0.0.1:${port}/api/v2/builds`, init)
        await serverUp
        expect(response.status).toBe(200)
        expect(requests).toHaveLength(1)
        expect(BStackLogger.warn).toHaveBeenCalledWith('[Start_Build] Attempt 1 failed with ECONNREFUSED, retrying in 2000ms')
    })
})
