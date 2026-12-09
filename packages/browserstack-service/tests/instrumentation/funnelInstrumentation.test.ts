import * as FunnelTestEvent from '../../src/instrumentation/funnelInstrumentation.js'
import { sendFinish, sendStart } from '../../src/instrumentation/funnelInstrumentation.js'
import { BStackLogger } from '../../src/bstackLogger.js'
import fs from 'node:fs'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { FUNNEL_INSTRUMENTATION_URL } from '../../src/constants.js'
import { formatCreatedDay } from '../../src/instrumentation/createdDay.js'
import TestOpsConfig from '../../src/testOps/testOpsConfig.js'

vi.mock('fetch')
const mockedFetch = vi.mocked(fetch)

const config = {
    userName: 'your-username',
    accessKey: 'your-access-key',
    testObservability: { enabled: true },
    framework: 'framework',
    buildName: 'build-name',
    buildIdentifier: 'your-build-identifier',
    accessibility: true,
    percy: true,
    automate: true,
    appAutomate: false,
}

describe('funnelInstrumentation', () => {
    let originalCwd: { (): string; (): string }

    beforeEach(() => {
        originalCwd = process.cwd
        process.cwd = () => '/path/to/project'
        vi.spyOn(BStackLogger, 'warn').mockImplementation(() => {})
    })

    afterEach(() => {
        process.cwd = originalCwd
        vi.restoreAllMocks()
        vi.resetAllMocks()
        vi.clearAllMocks()
    })

    describe('sendStart', () => {
        it('does nothing if userName or accessKey is missing in config', async () => {
            const config = { userName: '', accessKey: '' }
            await FunnelTestEvent.sendStart(config as any)

            expect(fetch).not.toHaveBeenCalled()
        })

        it('sendStart calls sends request with correct data', async () => {
            await sendStart(config as any)

            expect(fetch).toHaveBeenCalledWith(FUNNEL_INSTRUMENTATION_URL, expect.objectContaining({
                method: 'POST',
                headers: expect.any(Object),
                body: expect.any(String) // TODO: find a way to match exact
            }))
        })
    })

    describe('sendFinish', () => {
        it('sendFinish calls sends request with correct data', async () => {
            const finishConfig = {
                ...config,
                'accessibility': false,
                'percy': false,
            }

            await sendFinish(finishConfig as any)
            expect(fetch).toHaveBeenCalledWith(FUNNEL_INSTRUMENTATION_URL, expect.objectContaining({
                method: 'POST',
                headers: expect.any(Object),
                body: expect.any(String) // TODO: find a way to match exact
            }))
        })

        it('includes isCLIEnabled=true in event_properties when explicitly passed', async () => {
            mockedFetch.mockReturnValueOnce(Promise.resolve(Response.json({})))
            await sendFinish(config as any, true)
            const [[, { body }]] = mockedFetch.mock.calls
            const parsedBody = JSON.parse(body as string)
            expect(parsedBody.event_properties.isCLIEnabled).toBe(true)
        })

        it('defaults isCLIEnabled to false in event_properties when not provided', async () => {
            mockedFetch.mockReturnValueOnce(Promise.resolve(Response.json({})))
            await sendFinish(config as any)
            const [[, { body }]] = mockedFetch.mock.calls
            const parsedBody = JSON.parse(body as string)
            expect(parsedBody.event_properties.isCLIEnabled).toBe(false)
        })
    })

    it('saveFunnelData writes data to file and returns file path', () => {
        BStackLogger.ensureLogsFolder = vi.fn()
        vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {})
        const filePath = FunnelTestEvent.saveFunnelData('SDKTestSuccessful', config as any)
        expect(fs.writeFileSync).toHaveBeenCalledWith(filePath, expect.any(String))
    })

    it('saveFunnelData writes isCLIEnabled=true in event_properties when explicitly passed', () => {
        BStackLogger.ensureLogsFolder = vi.fn()
        let writtenData = ''
        vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((_path, data) => { writtenData = data as string })
        FunnelTestEvent.saveFunnelData('SDKTestSuccessful', config as any, true)
        const parsed = JSON.parse(writtenData)
        expect(parsed.event_properties.isCLIEnabled).toBe(true)
    })

    it('saveFunnelData defaults isCLIEnabled to false in event_properties when not provided', () => {
        BStackLogger.ensureLogsFolder = vi.fn()
        let writtenData = ''
        vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((_path, data) => { writtenData = data as string })
        FunnelTestEvent.saveFunnelData('SDKTestSuccessful', config as any)
        const parsed = JSON.parse(writtenData)
        expect(parsed.event_properties.isCLIEnabled).toBe(false)
    })

    it('fireFunnelRequest sends request with correct data', async () => {
        const data = { key: 'value', userName: '[REDACTED]', accessKey: '[REDACTED]' }
        mockedFetch.mockReturnValueOnce(Promise.resolve(Response.json({})))
        await FunnelTestEvent.fireFunnelRequest(data)
        expect(fetch).toHaveBeenCalledWith(FUNNEL_INSTRUMENTATION_URL, expect.objectContaining({
            method: 'POST',
            headers: expect.any(Object),
            body: JSON.stringify(data)
        }))
    })
})

describe('DriverInitFailure', () => {
    beforeEach(() => {
        process.env.BROWSERSTACK_TESTHUB_UUID = 'testhub-uuid-1'
        process.env.WDIO_WORKER_ID = '2-1'
        vi.mocked(fetch).mockReturnValue(Promise.resolve(Response.json({})))
    })

    afterEach(() => {
        delete process.env.BROWSERSTACK_TESTHUB_UUID
        delete process.env.WDIO_WORKER_ID
        vi.mocked(fetch).mockReset()
    })

    it('builds the sdk_events payload keyed by the TestHub build uuid', () => {
        const payload = FunnelTestEvent.buildDriverInitFailurePayload({ userName: 'user', accessKey: 'key', framework: 'mocha', errorMessage: 'boom' })

        expect(payload.event_type).toBe('sdk_events')
        expect(Object.keys(payload.data)).toEqual(['testhub_uuid', 'created_day', 'event_name', 'user_data', 'host_info', 'event_json'])
        expect(payload.data).toMatchObject({ testhub_uuid: 'testhub-uuid-1', event_name: 'DriverInitFailure', user_data: 'user' })
        expect(payload.data.created_day).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6} UTC$/)
        expect(Object.keys(payload.data.host_info)).toEqual(['hostname', 'platform', 'type', 'version', 'arch'])
        expect(payload.data.event_json).toEqual({
            errorMessage: '[DriverInitError] boom',
            framework: 'WebdriverIO-mocha',
            driverType: 'webdriverio',
            event: 'sdk:driver:init:failure',
            timestamp: expect.any(Number),
            worker: '2-1',
            platform: 2,
            sdkRunId: 'testhub-uuid-1'
        })
    })

    it('formats created_day as UTC ISO with microseconds and a UTC suffix', () => {
        expect(formatCreatedDay(new Date('2026-12-01T09:41:04.106Z'))).toBe('2026-12-01T09:41:04.106000 UTC')
        expect(formatCreatedDay(new Date('2026-03-25T23:59:59.007Z'))).toBe('2026-03-25T23:59:59.007000 UTC')
        expect(formatCreatedDay(new Date('2026-12-01T23:30:00.000-05:00'))).toBe('2026-12-02T04:30:00.000000 UTC')
    })

    it('sends null testhub_uuid when the build uuid is not known', () => {
        delete process.env.BROWSERSTACK_TESTHUB_UUID
        const payload = FunnelTestEvent.buildDriverInitFailurePayload({ errorMessage: 'boom' })

        expect(payload.data.testhub_uuid).toBeNull()
        expect(payload.data.event_json.framework).toBe('unknown')
    })

    describe('testhub_uuid resolution', () => {
        const testOpsConfig = TestOpsConfig.getInstance()
        let savedBuildHashedId: string | undefined

        beforeEach(() => {
            savedBuildHashedId = testOpsConfig.buildHashedId
            testOpsConfig.buildHashedId = undefined
        })

        afterEach(() => {
            testOpsConfig.buildHashedId = savedBuildHashedId
        })

        it('prefers the build hashed id the process owns', () => {
            testOpsConfig.buildHashedId = 'owned-build-uuid'
            const payload = FunnelTestEvent.buildDriverInitFailurePayload({ errorMessage: 'boom' })

            expect(payload.data.testhub_uuid).toBe('owned-build-uuid')
            expect(payload.data.event_json.sdkRunId).toBe('owned-build-uuid')
        })

        it('falls back to the inherited env var in a worker', () => {
            expect(FunnelTestEvent.buildDriverInitFailurePayload({ errorMessage: 'boom' }).data.testhub_uuid).toBe('testhub-uuid-1')
        })

        it.each(['undefined', 'null', ''])('treats an env value of %j as unknown', (value) => {
            process.env.BROWSERSTACK_TESTHUB_UUID = value
            const payload = FunnelTestEvent.buildDriverInitFailurePayload({ errorMessage: 'boom' })

            expect(payload.data.testhub_uuid).toBeNull()
            expect(payload.data.event_json.sdkRunId).toBeNull()
        })
    })

    it('caps the error message at 8000 bytes', () => {
        const payload = FunnelTestEvent.buildDriverInitFailurePayload({ errorMessage: 'é'.repeat(10000) })

        expect(Buffer.byteLength(payload.data.event_json.errorMessage, 'utf8')).toBeLessThanOrEqual(8000)
    })

    it.each([
        ['3-byte', 0, '€'],
        ['3-byte', 1, '€'],
        ['3-byte', 2, '€'],
        ['4-byte', 0, '😀'],
        ['4-byte', 1, '😀'],
        ['4-byte', 2, '😀'],
        ['4-byte', 3, '😀']
    ])('cuts a %s character after %i leading bytes back to a whole code point within 8000 bytes', (_width, pad, char) => {
        const payload = FunnelTestEvent.buildDriverInitFailurePayload({ errorMessage: 'a'.repeat(pad) + char.repeat(5000) })
        const message = payload.data.event_json.errorMessage

        expect(Buffer.byteLength(message, 'utf8')).toBeLessThanOrEqual(8000)
        expect(Buffer.byteLength(message, 'utf8')).toBeGreaterThan(8000 - Buffer.byteLength(char, 'utf8'))
        expect(message).not.toContain('\uFFFD')
        expect(message.endsWith(char)).toBe(true)
    })

    it('keeps credentials out of the request body and the debug log', async () => {
        const debug = vi.spyOn(BStackLogger, 'debug').mockImplementation(() => {})
        await FunnelTestEvent.sendDriverInitFailure({
            userName: 'jane_doe1',
            accessKey: 'placeholder-secret',
            framework: 'mocha',
            errorMessage: 'Failed to create session at https://jane_doe1:placeholder-secret@hub.example.com/wd/hub; rejected placeholder-secret for jane_doe1, proxy http://u:p@proxy.local:8080'
        })

        const body = vi.mocked(fetch).mock.calls[0][1]!.body as string
        const logged = debug.mock.calls.map(([line]) => String(line)).join('\n')
        for (const text of [body, logged]) {
            expect(text).not.toContain('placeholder-secret')
            expect(text).not.toContain('u:p@')
        }
        expect(JSON.stringify(JSON.parse(body).data.event_json)).not.toContain('jane_doe1')
        expect(logged).not.toContain('jane_doe1')
        expect(JSON.parse(body).data.event_json.errorMessage).toBe(
            '[DriverInitError] Failed to create session at https://***@hub.example.com/wd/hub; rejected *** for ***, proxy http://***@proxy.local:8080'
        )
        debug.mockRestore()
    })

    it('leaves a message without credentials unchanged', () => {
        const errorMessage = 'Failed to create a session on hub-cloud.browserstack.com after 3 retries (connectionRetryTimeout 1500ms): fetch failed'
        const payload = FunnelTestEvent.buildDriverInitFailurePayload({ userName: 'user', accessKey: 'key', errorMessage })

        expect(payload.data.event_json.errorMessage).toBe(`[DriverInitError] ${errorMessage}`)
    })

    const scrubbed = (errorMessage: string, userName = 'jane_doe1', accessKey = 'placeholder-secret') =>
        FunnelTestEvent.buildDriverInitFailurePayload({ userName, accessKey, errorMessage }).data.event_json.errorMessage

    it('scrubs a 100KB run of scheme characters in linear time', () => {
        const errorMessage = 'a1+.-'.repeat(20000)
        const start = performance.now()
        const message = scrubbed(errorMessage)
        const elapsed = performance.now() - start

        expect(elapsed).toBeLessThan(200)
        expect(Buffer.byteLength(message, 'utf8')).toBeLessThanOrEqual(8000)
    })

    it('masks Basic and Bearer credentials', () => {
        expect(scrubbed('header Authorization: Basic dXNlcjpwYXNzd29yZA== rejected'))
            .toBe('[DriverInitError] header Authorization: Basic *** rejected')
        expect(scrubbed('header Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.e30.sig rejected'))
            .toBe('[DriverInitError] header Authorization: Bearer *** rejected')
    })

    it('masks the base64 of userName:accessKey wherever it appears', () => {
        const encoded = Buffer.from('jane_doe1:placeholder-secret').toString('base64')
        expect(scrubbed(`auth blob ${encoded} rejected`)).toBe('[DriverInitError] auth blob *** rejected')
    })

    it('masks the URL-encoded access key', () => {
        const accessKey = 'p@ss/k+y=1'
        expect(scrubbed(`GET /status?k=${encodeURIComponent(accessKey)} and raw ${accessKey}`, 'jane_doe1', accessKey))
            .toBe('[DriverInitError] GET /status?k=*** and raw ***')
    })

    it.each([
        ['access_key=abc123', 'access_key=***'],
        ['accessKey=abc123', 'accessKey=***'],
        ['key=abc123', 'key=***'],
        ['token=abc123', 'token=***'],
        ['password=abc123', 'password=***'],
        ['"accessKey":"abc123"', '"accessKey":"***"'],
        ['password = \'abc123\'', 'password = \'***\'']
    ])('masks the value of %s', (input, expected) => {
        expect(scrubbed(`https://api.example.com/app?x=1&${input}&y=2`))
            .toBe(`[DriverInitError] https://api.example.com/app?x=1&${expected}&y=2`)
    })

    it('does not alter hostnames for a short userName', () => {
        expect(scrubbed('Could not reach hub.browserstack.com for ab', 'ab'))
            .toBe('[DriverInitError] Could not reach hub.browserstack.com for ab')
    })

    it('masks a userName only as a whole token', () => {
        expect(scrubbed('user jane rejected; janet, jane_x and xjane kept', 'jane'))
            .toBe('[DriverInitError] user *** rejected; janet, jane_x and xjane kept')
    })

    it('masks a whole-token userName that overlaps a rejected match', () => {
        expect(scrubbed('abab-ab ababa abab', 'abab'))
            .toBe('[DriverInitError] ***-ab ababa ***')
    })

    it('treats regex metacharacters in a userName literally', () => {
        expect(scrubbed('user a.b+c(1) rejected; axb+c(1) kept; a.b+c(1)', 'a.b+c(1)'))
            .toBe('[DriverInitError] user *** rejected; axb+c(1) kept; ***')
    })

    it('masks every occurrence of a whole-token userName', () => {
        expect(scrubbed('jane jane,jane;(jane)', 'jane'))
            .toBe('[DriverInitError] *** ***,***;(***)')
    })

    it('logs only the error message when the send throws', async () => {
        const debug = vi.spyOn(BStackLogger, 'debug').mockImplementation(() => {})
        const error = Object.assign(new Error('socket hang up'), { options: { headers: { Authorization: 'Basic c2VjcmV0' } } })
        vi.mocked(fetch).mockReturnValueOnce(Promise.reject(error))
        await FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })

        expect(debug).toHaveBeenLastCalledWith('Failed to send EDS event DriverInitFailure: socket hang up')
        debug.mockRestore()
    })

    it('posts to the EDS send_sdk_events endpoint with basic auth', async () => {
        await FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', framework: 'mocha', errorMessage: 'boom' })

        expect(fetch).toHaveBeenCalledTimes(1)
        const [url, init] = vi.mocked(fetch).mock.calls[0]
        expect(url).toBe('https://eds.browserstack.com/send_sdk_events')
        expect(init).toMatchObject({
            method: 'POST',
            headers: { 'content-type': 'application/json', Authorization: `Basic ${Buffer.from('user:key').toString('base64')}` }
        })
        expect(JSON.parse(init!.body as string).data.event_name).toBe('DriverInitFailure')
    })

    it('sends nothing without credentials', async () => {
        await FunnelTestEvent.sendDriverInitFailure({ framework: 'mocha', errorMessage: 'boom' })

        expect(fetch).not.toHaveBeenCalled()
    })

    it('resends only while EDS sheds the request with 429/503', async () => {
        vi.useFakeTimers()
        vi.mocked(fetch)
            .mockReturnValueOnce(Promise.resolve(new Response('', { status: 503 })))
            .mockReturnValueOnce(Promise.resolve(new Response('', { status: 429 })))
            .mockReturnValueOnce(Promise.resolve(Response.json({})))
        const sending = FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })
        await vi.runAllTimersAsync()
        await sending
        vi.useRealTimers()

        expect(fetch).toHaveBeenCalledTimes(3)
    })

    it('gives up after four attempts', async () => {
        vi.useFakeTimers()
        vi.mocked(fetch).mockImplementation(() => Promise.resolve(new Response('', { status: 503 })))
        const sending = FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })
        await vi.runAllTimersAsync()
        await sending
        vi.useRealTimers()

        expect(fetch).toHaveBeenCalledTimes(4)
    })

    describe('within the 10s deadline', () => {
        const shedAfter = (ms: number) => (_url: unknown, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(() => resolve(new Response('', { status: 503 })), ms)
            init!.signal!.addEventListener('abort', () => {
                clearTimeout(timer)
                reject(new DOMException('aborted', 'AbortError'))
            })
        })

        const timeSend = async () => {
            const start = Date.now()
            const sending = FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })
            await vi.runAllTimersAsync()
            await sending
            return Date.now() - start
        }

        let randomSpy: ReturnType<typeof vi.spyOn> | undefined

        beforeEach(() => {
            vi.useFakeTimers()
        })

        afterEach(() => {
            randomSpy?.mockRestore()
            randomSpy = undefined
            vi.useRealTimers()
        })

        it('skips a backoff that would overrun the deadline', async () => {
            randomSpy = vi.spyOn(Math, 'random').mockReturnValue(1)
            vi.mocked(fetch).mockImplementation(shedAfter(4000))

            const elapsed = await timeSend()

            expect(fetch).toHaveBeenCalledTimes(2)
            expect(elapsed).toBe(9500)
        })

        it('caps the last attempt at the time remaining', async () => {
            randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0)
            vi.mocked(fetch).mockImplementation(shedAfter(3000))

            const elapsed = await timeSend()

            expect(fetch).toHaveBeenCalledTimes(3)
            expect(vi.mocked(fetch).mock.calls[2][1]!.signal!.aborted).toBe(true)
            expect(elapsed).toBe(10000)
        })

        it('does not resend after an attempt times out', async () => {
            vi.mocked(fetch).mockImplementation(shedAfter(60000))

            const elapsed = await timeSend()

            expect(fetch).toHaveBeenCalledTimes(1)
            expect(elapsed).toBe(5000)
        })

        it('never exceeds the deadline while EDS keeps shedding', async () => {
            for (const latency of [0, 1000, 2500, 4999]) {
                vi.mocked(fetch).mockReset().mockImplementation(shedAfter(latency))
                expect(await timeSend()).toBeLessThanOrEqual(10000)
            }
        })
    })

    it('does not resend a request that may have landed', async () => {
        vi.mocked(fetch).mockReturnValueOnce(Promise.resolve(new Response('', { status: 500 })))
        await FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })

        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('never throws when the request fails', async () => {
        vi.mocked(fetch).mockReturnValue(Promise.reject(new Error('network down')))

        await expect(FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })).resolves.toBeUndefined()
    })
})

describe('DriverInitFailure with the newSession error', () => {
    const userName = 'jane_doe1'
    const accessKey = 'placeholder-secret'
    const caps = JSON.stringify({
        capabilities: { alwaysMatch: { browserName: 'chrome', 'bstack:options': { userName, accessKey, buildName: 'nightly' } } }
    })
    const webdriverError = 'WebDriverError: Request timed out! Consider increasing the "connectionRetryTimeout" option.'
    const runnerError = `${webdriverError} when running "https://hub.browserstack.com/wd/hub/session" with method "POST" and args "${caps}"`

    beforeEach(() => {
        process.env.BROWSERSTACK_TESTHUB_UUID = 'testhub-uuid-1'
        vi.mocked(fetch).mockReturnValue(Promise.resolve(Response.json({})))
    })

    afterEach(() => {
        delete process.env.BROWSERSTACK_TESTHUB_UUID
        vi.mocked(fetch).mockReset()
    })

    it('cuts the request webdriver appends to its error', () => {
        expect(FunnelTestEvent.stripWebDriverRequestDetails(runnerError)).toBe(webdriverError)
        expect(FunnelTestEvent.stripWebDriverRequestDetails(webdriverError)).toBe(webdriverError)
        expect(FunnelTestEvent.stripWebDriverRequestDetails('a when running "x" b when running "y"')).toBe('a')
    })

    it('keeps the capabilities credentials out of the request body and the debug log', async () => {
        const debug = vi.spyOn(BStackLogger, 'debug').mockImplementation(() => {})
        await FunnelTestEvent.sendDriverInitFailure({ userName, accessKey, framework: 'mocha', errorMessage: runnerError })

        const body = vi.mocked(fetch).mock.calls[0][1]!.body as string
        const logged = debug.mock.calls.map(([line]) => String(line)).join('\n')
        for (const text of [JSON.stringify(JSON.parse(body).data.event_json), logged]) {
            expect(text).not.toContain(accessKey)
            expect(text).not.toContain(userName)
            expect(text).not.toContain('bstack:options')
        }
        expect(body).not.toContain(accessKey)
        expect(JSON.parse(body).data.event_json.errorMessage).toBe(`[DriverInitError] ${webdriverError}`)
        debug.mockRestore()
    })

    it('still scrubs credentials left in front of the cut', () => {
        const errorMessage = `proxy https://${userName}:${accessKey}@proxy.local rejected ${accessKey} when running "https://hub/session" with method "POST" and args "${caps}"`
        const sent = FunnelTestEvent.buildDriverInitFailurePayload({ userName, accessKey, errorMessage }).data.event_json.errorMessage

        expect(sent).toBe('[DriverInitError] proxy https://***@proxy.local rejected ***')
    })

    it.each([
        [undefined, 4500],
        [5000, 4500],
        [3000, 2500],
        [1200, 1000],
        [0, 1000],
        [60000, 10000],
        [Number.NaN, 4500],
        ['3000', 4500]
    ])('derives the send deadline from reporterSyncTimeout %j as %i ms', (reporterSyncTimeout, expected) => {
        expect(FunnelTestEvent.getDriverInitFailureDeadlineMs(reporterSyncTimeout)).toBe(expected)
    })

    it('stops resending once the given deadline is reached', async () => {
        vi.useFakeTimers()
        const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0)
        vi.mocked(fetch).mockImplementation(() => Promise.resolve(new Response('', { status: 503 })))
        const start = Date.now()
        const sending = FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom', deadlineMs: 1500 })
        await vi.runAllTimersAsync()
        await sending
        const elapsed = Date.now() - start
        randomSpy.mockRestore()
        vi.useRealTimers()

        expect(fetch).toHaveBeenCalledTimes(2)
        expect(elapsed).toBeLessThanOrEqual(1500)
    })

    it('never extends the deadline beyond 10s', async () => {
        vi.useFakeTimers()
        const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(1)
        vi.mocked(fetch).mockImplementation(() => new Promise<Response>((resolve) => setTimeout(() => resolve(new Response('', { status: 503 })), 4000)))
        const start = Date.now()
        const sending = FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom', deadlineMs: 60000 })
        await vi.runAllTimersAsync()
        await sending
        const elapsed = Date.now() - start
        randomSpy.mockRestore()
        vi.useRealTimers()

        expect(fetch).toHaveBeenCalledTimes(2)
        expect(elapsed).toBe(9500)
    })
})
