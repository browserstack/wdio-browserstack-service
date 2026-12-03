import * as FunnelTestEvent from '../../src/instrumentation/funnelInstrumentation.js'
import { sendFinish, sendStart } from '../../src/instrumentation/funnelInstrumentation.js'
import { BStackLogger } from '../../src/bstackLogger.js'
import fs from 'node:fs'
import got from 'got'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { FUNNEL_INSTRUMENTATION_URL } from '../../src/constants.js'
import { formatCreatedDay } from '../../src/instrumentation/createdDay.js'
import TestOpsConfig from '../../src/testOps/testOpsConfig.js'

vi.mock('got', () => ({
    default: {
        post: vi.fn()
    }
}))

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

const expectedEventData = {
    userName: '[REDACTED]',
    accessKey: '[REDACTED]',
    event_type: 'SDKTestAttempted',
    detectedFramework: 'WebdriverIO-framework',
    event_properties: {
        language_framework: 'WebdriverIO_framework',
        referrer: expect.stringContaining('WebdriverIO-'),
        language: 'WebdriverIO',
        languageVersion: process.version,
        buildName: config.buildName,
        buildIdentifier: config.buildIdentifier,
        os: expect.any(String),
        hostname: expect.any(String),
        productMap: {
            'observability': true,
            'accessibility': true,
            'percy': true,
            'automate': true,
            'app_automate': false
        },
        product: expect.arrayContaining(['observability', 'automate', 'percy', 'accessibility']),
        framework: 'framework',
        isCLIEnabled: false
    }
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

            expect(got.post).not.toHaveBeenCalled()
        })

        it('sendStart calls sends request with correct data', async () => {
            await sendStart(config as any)

            expect(got.post).toHaveBeenCalledWith(FUNNEL_INSTRUMENTATION_URL, expect.objectContaining({
                headers: expect.any(Object),
                username: config.userName,
                password: config.accessKey,
                json: expectedEventData }))
        })
    })

    describe('sendFinish', () => {
        it('sendFinish calls sends request with correct data', async () => {
            const finishConfig = {
                ...config,
                'accessibility': false,
                'percy': false,
            }

            const finishExpectedEventData = {
                ...expectedEventData,
                event_type: 'SDKTestSuccessful',
                event_properties: {
                    ...expectedEventData.event_properties,
                    productMap: {
                        'observability': true,
                        'accessibility': false,
                        'percy': false,
                        'automate': true,
                        'app_automate': false
                    },
                    product: expect.arrayContaining(['observability', 'automate']),
                    productUsage: expect.objectContaining({
                        testObservability: expect.any(Object)
                    }),
                    framework: 'framework',
                    isCLIEnabled: false
                },
            }

            await sendFinish(finishConfig as any)
            expect(got.post).toHaveBeenCalledWith(FUNNEL_INSTRUMENTATION_URL, expect.objectContaining({
                headers: expect.any(Object),
                username: finishConfig.userName,
                password: finishConfig.accessKey,
                json: finishExpectedEventData }))
        })

        it('includes isCLIEnabled=true in event_properties when explicitly passed', async () => {
            await sendFinish(config as any, true)
            expect(got.post).toHaveBeenCalledWith(FUNNEL_INSTRUMENTATION_URL, expect.objectContaining({
                json: expect.objectContaining({
                    event_properties: expect.objectContaining({
                        isCLIEnabled: true
                    })
                })
            }))
        })

        it('defaults isCLIEnabled to false in event_properties when not provided', async () => {
            await sendFinish(config as any)
            expect(got.post).toHaveBeenCalledWith(FUNNEL_INSTRUMENTATION_URL, expect.objectContaining({
                json: expect.objectContaining({
                    event_properties: expect.objectContaining({
                        isCLIEnabled: false
                    })
                })
            }))
        })
    })

    it('saveFunnelData writes data to file and returns file path', () => {
        BStackLogger.ensureLogsFolder = vi.fn()
        vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {})
        const filePath = FunnelTestEvent.saveFunnelData('SDKTestSuccessful', config as any)
        expect(fs.writeFileSync).toHaveBeenCalledWith(filePath, expect.any(String))
    })

    it('saveFunnelData writes isCLIEnabled=true when explicitly passed', () => {
        BStackLogger.ensureLogsFolder = vi.fn()
        vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {})
        const filePath = FunnelTestEvent.saveFunnelData('SDKTestSuccessful', config as any, true)
        const writtenData = JSON.parse((fs.writeFileSync as any).mock.calls[0][1])
        expect(writtenData.event_properties.isCLIEnabled).toBe(true)
        expect(fs.writeFileSync).toHaveBeenCalledWith(filePath, expect.any(String))
    })

    it('saveFunnelData defaults isCLIEnabled to false when not provided', () => {
        BStackLogger.ensureLogsFolder = vi.fn()
        vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => {})
        const filePath = FunnelTestEvent.saveFunnelData('SDKTestSuccessful', config as any)
        const writtenData = JSON.parse((fs.writeFileSync as any).mock.calls[0][1])
        expect(writtenData.event_properties.isCLIEnabled).toBe(false)
        expect(fs.writeFileSync).toHaveBeenCalledWith(filePath, expect.any(String))
    })

    it('fireFunnelRequest sends request with correct data', async () => {
        const data = { key: 'value', userName: '[REDACTED]', accessKey: '[REDACTED]' }
        await FunnelTestEvent.fireFunnelRequest(data)
        expect(got.post).toHaveBeenCalledWith(FUNNEL_INSTRUMENTATION_URL, expect.objectContaining({
            headers: expect.any(Object),
            username: data.userName,
            password: data.accessKey,
            json: data
        }))
    })
})

describe('DriverInitFailure', () => {
    beforeEach(() => {
        process.env.BROWSERSTACK_TESTHUB_UUID = 'testhub-uuid-1'
        process.env.WDIO_WORKER_ID = '2-1'
        vi.mocked(got.post).mockReset()
        vi.mocked(got.post).mockResolvedValue({ statusCode: 200 } as never)
    })

    afterEach(() => {
        delete process.env.BROWSERSTACK_TESTHUB_UUID
        delete process.env.WDIO_WORKER_ID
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

        const json = (vi.mocked(got.post).mock.calls[0] as unknown as [string, any])[1].json
        const body = JSON.stringify(json)
        const logged = debug.mock.calls.map(([line]) => String(line)).join('\n')
        for (const text of [body, logged]) {
            expect(text).not.toContain('placeholder-secret')
            expect(text).not.toContain('u:p@')
        }
        expect(JSON.stringify(json.data.event_json)).not.toContain('jane_doe1')
        expect(logged).not.toContain('jane_doe1')
        expect(json.data.event_json.errorMessage).toBe(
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
        const error = Object.assign(new Error('socket hang up'), { options: { headers: { authorization: 'Basic c2VjcmV0' } } })
        vi.mocked(got.post).mockRejectedValueOnce(error)
        await FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })

        expect(debug).toHaveBeenLastCalledWith('Failed to send EDS event DriverInitFailure: socket hang up')
        debug.mockRestore()
    })

    it('posts to the EDS send_sdk_events endpoint with basic auth and no got retries', async () => {
        await FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', framework: 'mocha', errorMessage: 'boom' })

        expect(got.post).toHaveBeenCalledTimes(1)
        const [url, options] = vi.mocked(got.post).mock.calls[0] as unknown as [string, any]
        expect(url).toBe('https://eds.browserstack.com/send_sdk_events')
        expect(options).toMatchObject({ username: 'user', password: 'key', retry: { limit: 0 }, throwHttpErrors: false })
        expect(options.json.data.event_name).toBe('DriverInitFailure')
    })

    it('sends nothing without credentials', async () => {
        await FunnelTestEvent.sendDriverInitFailure({ framework: 'mocha', errorMessage: 'boom' })

        expect(got.post).not.toHaveBeenCalled()
    })

    it('resends only while EDS sheds the request with 429/503', async () => {
        vi.useFakeTimers()
        vi.mocked(got.post)
            .mockResolvedValueOnce({ statusCode: 503 } as never)
            .mockResolvedValueOnce({ statusCode: 429 } as never)
            .mockResolvedValueOnce({ statusCode: 200 } as never)
        const sending = FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })
        await vi.runAllTimersAsync()
        await sending
        vi.useRealTimers()

        expect(got.post).toHaveBeenCalledTimes(3)
    })

    it('gives up after four attempts', async () => {
        vi.useFakeTimers()
        vi.mocked(got.post).mockResolvedValue({ statusCode: 503 } as never)
        const sending = FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })
        await vi.runAllTimersAsync()
        await sending
        vi.useRealTimers()

        expect(got.post).toHaveBeenCalledTimes(4)
    })

    describe('within the 10s deadline', () => {
        const shedAfter = (ms: number) => (_url: unknown, options: any) => new Promise((resolve, reject) => {
            const limit = options.timeout.request
            if (ms < limit) {
                setTimeout(() => resolve({ statusCode: 503 }), ms)
            } else {
                setTimeout(() => reject(new Error(`Timeout awaiting 'request' for ${limit}ms`)), limit)
            }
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
            vi.mocked(got.post).mockImplementation(shedAfter(4000) as never)

            const elapsed = await timeSend()

            expect(got.post).toHaveBeenCalledTimes(2)
            expect(elapsed).toBe(9500)
        })

        it('caps the last attempt at the time remaining', async () => {
            randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0)
            vi.mocked(got.post).mockImplementation(shedAfter(3000) as never)

            const elapsed = await timeSend()

            expect(got.post).toHaveBeenCalledTimes(3)
            expect((vi.mocked(got.post).mock.calls[2] as any)[1].timeout.request).toBe(2500)
            expect(elapsed).toBe(10000)
        })

        it('does not resend after an attempt times out', async () => {
            vi.mocked(got.post).mockImplementation(shedAfter(60000) as never)

            const elapsed = await timeSend()

            expect(got.post).toHaveBeenCalledTimes(1)
            expect(elapsed).toBe(5000)
        })

        it('never exceeds the deadline while EDS keeps shedding', async () => {
            for (const latency of [0, 1000, 2500, 4999]) {
                vi.mocked(got.post).mockReset().mockImplementation(shedAfter(latency) as never)
                expect(await timeSend()).toBeLessThanOrEqual(10000)
            }
        })
    })

    it('does not resend a request that may have landed', async () => {
        vi.mocked(got.post).mockResolvedValueOnce({ statusCode: 500 } as never)
        await FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })

        expect(got.post).toHaveBeenCalledTimes(1)
    })

    it('never throws when the request fails', async () => {
        vi.mocked(got.post).mockRejectedValue(new Error('network down'))

        await expect(FunnelTestEvent.sendDriverInitFailure({ userName: 'user', accessKey: 'key', errorMessage: 'boom' })).resolves.toBeUndefined()
    })
})
