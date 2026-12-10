import fs from 'node:fs'
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'

const { logToFile } = vi.hoisted(() => ({ logToFile: vi.fn() }))
vi.mock('../../src/cli/cliLogger.js', () => ({ BStackLogger: { logToFile } }))

import * as RunContext from '../../src/cli/runContext.js'
import type * as Constants from '../../src/constants.js'

const KEY = Symbol.for('browserstack.wdio.runContext.v1')
const PREFIX = '[run-context] '
const ON = { disableAutoCaptureLogs: false }
const ENV_KEYS = ['WDIO_WORKER_ID', 'BROWSERSTACK_DISABLE_AUTO_CAPTURE_LOGS', 'NODE_OPTIONS']

const lines = () => logToFile.mock.calls.map(([message]) => message as string)
const records = () => lines().filter((line) => line.startsWith(`${PREFIX}{`)).map((line) => JSON.parse(line.slice(PREFIX.length)))
const skips = () => lines().filter((line) => line.startsWith(`${PREFIX}skipped`))
const holder = () => process as unknown as Record<symbol, any>

describe('runContext', () => {
    const savedEnv: Record<string, string | undefined> = {}

    beforeEach(() => {
        delete holder()[KEY]
        logToFile.mockReset()
        ENV_KEYS.forEach((key) => {
            savedEnv[key] = process.env[key]
            delete process.env[key]
        })
    })

    afterEach(() => {
        vi.restoreAllMocks()
        delete holder()[KEY]
        ENV_KEYS.forEach((key) => {
            if (savedEnv[key] === undefined) {
                delete process.env[key]
            } else {
                process.env[key] = savedEnv[key]
            }
        })
    })

    describe('gate', () => {
        it('writes one process record for the launcher when capture is on', () => {
            RunContext.configure('launcher', ON, {}, { framework: 'mocha' })

            const [record] = records()
            expect(records()).toHaveLength(1)
            expect(record).toMatchObject({ v: 1, at: 'process', role: 'launcher', pid: process.pid, node: process.version.slice(1) })
            expect(record.packages['@wdio/browserstack-service'].found_at).toBe('self')
            expect(Object.keys(record.packages)).toEqual(
                ['@wdio/browserstack-service', 'webdriverio', '@wdio/cli', '@wdio/local-runner', '@wdio/mocha-framework'])
            expect(record.exec_argv).toHaveProperty('flags')
            expect(record.debugger).toMatchObject({ source: 'inspector' })
            expect(lines().every((line) => !line.includes('pending'))).toBe(true)
        })

        it('writes nothing when the resolved config has no disableAutoCaptureLogs key', () => {
            RunContext.configure('launcher', {}, {}, {})
            expect(lines()).toEqual([])
        })

        it.each([
            ['resolved config true', { disableAutoCaptureLogs: true }, {}, undefined],
            ['service option true', ON, { disableAutoCaptureLogs: true }, undefined],
            ['service option "true"', ON, { disableAutoCaptureLogs: 'true' }, undefined],
            ['env var true', ON, {}, 'true']
        ])('writes nothing when opted out via %s', (_, resolved, options, env) => {
            if (env) {
                process.env.BROWSERSTACK_DISABLE_AUTO_CAPTURE_LOGS = env
            }
            RunContext.configure('launcher', resolved, options, {})
            expect(lines()).toEqual([])
            expect(RunContext.endProperties()).toEqual({})
        })

        it('treats a service option of "false" as capture on', () => {
            RunContext.configure('launcher', ON, { disableAutoCaptureLogs: 'false' }, {})
            expect(records()).toHaveLength(1)
        })

        it('writes the process record once per process', () => {
            RunContext.configure('launcher', ON, {}, {})
            RunContext.configure('launcher', ON, {}, {})
            process.env.WDIO_WORKER_ID = '0-0'
            RunContext.configure('child', ON, {}, {})
            expect(records()).toHaveLength(1)
        })
    })

    describe('worker sampling', () => {
        it('writes per-process facts with the cid for a sampled worker', () => {
            process.env.WDIO_WORKER_ID = '0-3'
            RunContext.configure('child', ON, {}, {})

            const [record] = records()
            expect(record).toMatchObject({ at: 'process', role: 'child', cid: '0-3' })
            expect(record).not.toHaveProperty('packages')
            expect(record).not.toHaveProperty('node')
        })

        it.each([['1-10'], ['abc'], [undefined]])('writes nothing for worker id %s', (cid) => {
            if (cid) {
                process.env.WDIO_WORKER_ID = cid
            }
            RunContext.configure('child', ON, {}, {})
            expect(lines()).toEqual([])
        })
    })

    describe('runner settings', () => {
        it('normalises counts', () => {
            const settings = RunContext.runnerSettings(
                { maxInstances: 5, maxInstancesPerCapability: '2' },
                [{ 'wdio:maxInstances': 3 }, { maxInstances: 'x' }, {}])
            expect(settings).toEqual({
                max_instances: 5, per_capability: [3, 'unknown', 'unset'], capabilities: 3,
                per_capability_limit: 2, spec_file_retries: 'unset'
            })
        })

        it('keeps the first 20 capabilities but counts all of them', () => {
            const caps = Array.from({ length: 25 }, () => ({ 'wdio:maxInstances': 1 }))
            const settings = RunContext.runnerSettings({}, caps)!
            expect(settings.per_capability).toHaveLength(20)
            expect(settings.capabilities).toBe(25)
        })

        it('returns undefined for a non-object config', () => {
            expect(RunContext.runnerSettings(undefined, [])).toBeUndefined()
        })

        it('flags a worker count the server config changed', () => {
            const config: Record<string, unknown> = { maxInstances: 5, framework: 'mocha', specFileRetries: 1 }
            const caps = [{}]
            RunContext.configure('launcher', ON, {}, config)
            const requested = RunContext.runnerSettings(config, caps)
            config.maxInstances = 2
            RunContext.noteRunner(requested, config, caps)

            const workers = records().find((record) => record.at === 'workers')
            expect(workers).toMatchObject({
                framework: 'mocha',
                workers: { requested: 5, source: 'wdio_config', set: 2, override: 'server_config' },
                retries: { requested: 1, source: 'wdio_config', set: 1, framework: { requested: 0, source: 'default' } }
            })
        })

        it('reports no override and an unset source when nothing was requested', () => {
            const config = { framework: 'mocha' }
            RunContext.configure('launcher', ON, {}, config)
            RunContext.noteRunner(RunContext.runnerSettings(config, []), config, [])

            const workers = records().find((record) => record.at === 'workers')
            expect(workers.workers).toMatchObject({ requested: 'unset', source: 'unset', override: 'none' })
        })

        it.each([
            ['mocha', { mochaOpts: { retries: 2 } }, { requested: 2, source: 'mocha_opts' }, 'mocha'],
            ['cucumber', { cucumberOpts: { retry: 1 } }, { requested: 1, source: 'cucumber_opts' }, 'cucumber'],
            ['jasmine', {}, { requested: 'unknown', source: 'unknown' }, 'jasmine'],
            ['custom', {}, { requested: 'unknown', source: 'unknown' }, 'other']
        ])('reads framework retries for %s', (framework, extra, expected, reported) => {
            const config = { framework, ...extra }
            RunContext.configure('launcher', ON, {}, config)
            RunContext.noteRunner(RunContext.runnerSettings(config, []), config, [])

            const workers = records().find((record) => record.at === 'workers')
            expect(workers.framework).toBe(reported)
            expect(workers.retries.framework).toEqual(expected)
        })

        it('buffers a runner record until configure and then writes it after the process record', () => {
            const config = { framework: 'mocha', maxInstances: 1 }
            RunContext.noteRunner(RunContext.runnerSettings(config, []), config, [])
            expect(lines()).toEqual([])

            RunContext.configure('launcher', ON, {}, config)
            expect(records().map((record) => record.at)).toEqual(['process', 'workers'])
        })

        it('drops buffered records when capture turns out to be off', () => {
            const config = { framework: 'mocha' }
            RunContext.noteRunner(RunContext.runnerSettings(config, []), config, [])
            RunContext.configure('launcher', { disableAutoCaptureLogs: true }, {}, config)
            expect(lines()).toEqual([])
        })

        it('buffers at most 20 records', () => {
            const config = { framework: 'mocha' }
            for (let i = 0; i < 25; i++) {
                RunContext.noteRunner(RunContext.runnerSettings(config, []), config, [])
            }
            RunContext.configure('launcher', ON, {}, config)
            expect(records().filter((record) => record.at === 'workers')).toHaveLength(20)
        })
    })

    describe('end properties', () => {
        it('returns the launcher facts and runner for the finish event', () => {
            const config = { framework: 'mocha', maxInstances: 3 }
            RunContext.configure('launcher', ON, {}, config)
            RunContext.noteRunner(RunContext.runnerSettings(config, []), config, [])

            const { runContext } = RunContext.endProperties() as { runContext: Record<string, unknown> }
            expect(Object.keys(runContext).sort()).toEqual(
                ['debugger', 'exec_argv', 'framework', 'node_options', 'packages', 'retries', 'ts_runner', 'v', 'workers'])
        })

        it('returns nothing for a worker', () => {
            process.env.WDIO_WORKER_ID = '0-0'
            RunContext.configure('child', ON, {}, {})
            expect(RunContext.endProperties()).toEqual({})
        })

        it('returns nothing before configure', () => {
            expect(RunContext.endProperties()).toEqual({})
        })

        it('returns nothing when the env opt-out is set after configure', () => {
            RunContext.configure('launcher', ON, {}, {})
            process.env.BROWSERSTACK_DISABLE_AUTO_CAPTURE_LOGS = 'true'
            expect(RunContext.endProperties()).toEqual({})
        })
    })

    describe('start request fields', () => {
        it.each([['{"disableAutoCaptureLogs":false}'], ['{}']])('sends the Node version for %s', (sent) => {
            expect(RunContext.startRequestFields(sent)).toEqual({ languageVersion: process.version })
        })

        it.each([['{"disableAutoCaptureLogs":true}'], ['[1]'], [undefined], [42]])('sends nothing for %s', (sent) => {
            expect(RunContext.startRequestFields(sent)).toEqual({})
        })

        it('sends nothing when the env opt-out is set', () => {
            process.env.BROWSERSTACK_DISABLE_AUTO_CAPTURE_LOGS = 'true'
            expect(RunContext.startRequestFields('{}')).toEqual({})
        })

        it('skips an unparseable config and records the site once', () => {
            expect(RunContext.startRequestFields('{not json')).toEqual({})
            expect(RunContext.startRequestFields('{still not json')).toEqual({})
            RunContext.configure('launcher', ON, {}, {})
            expect(skips()).toEqual([`${PREFIX}skipped at=language_version reason=SyntaxError`])
        })
    })

    describe('process facts', () => {
        it('detects tsx from the NODE_OPTIONS import WDIO 10 adds for TypeScript configs', () => {
            process.env.NODE_OPTIONS = ' --import file:///project/node_modules/tsx/dist/loader.mjs'
            process.env.WDIO_WORKER_ID = '0-0'
            RunContext.configure('child', ON, {}, {})

            const [record] = records()
            expect(record.node_options).toEqual({ flags: ['--import'], other: 0 })
            expect(record.ts_runner).toBe('tsx')
        })

        it('names known flags and only counts unknown ones', () => {
            process.env.NODE_OPTIONS = '--max-old-space-size=4096 --secret-flag=/home/user/token'
            process.env.WDIO_WORKER_ID = '0-0'
            RunContext.configure('child', ON, {}, {})

            const [record] = records()
            expect(record.node_options).toEqual({ flags: ['--max-old-space-size'], other: 1 })
            expect(lines().join('\n')).not.toContain('/home/user/token')
        })

        it('stops the package walk when the start budget runs out', () => {
            let calls = 0
            vi.spyOn(Date, 'now').mockImplementation(() => (calls++ === 0 ? 1_000 : 1_000_000))
            RunContext.configure('launcher', ON, {}, {})

            const [record] = records()
            expect(record.budget_exceeded).toBe(true)
            expect(record).not.toHaveProperty('packages')
        })
    })

    describe('failure paths never reach the caller', () => {
        it('survives a logger that throws', () => {
            logToFile.mockImplementation(() => {
                throw new Error('disk full')
            })
            const config = { framework: 'mocha' }
            expect(() => RunContext.configure('launcher', ON, {}, config)).not.toThrow()
            expect(() => RunContext.noteRunner(RunContext.runnerSettings(config, []), config, [])).not.toThrow()
            expect(() => RunContext.startRequestFields('{bad')).not.toThrow()
            expect(() => RunContext.endProperties()).not.toThrow()
        })

        it('records a skip line when collection throws', () => {
            vi.spyOn(fs, 'existsSync').mockImplementation(() => {
                throw Object.assign(new Error('denied'), { code: 'EACCES' })
            })
            expect(() => RunContext.configure('launcher', ON, {}, {})).not.toThrow()
            expect(records()).toEqual([])
            expect(skips()).toEqual([`${PREFIX}skipped at=configure reason=EACCES`])
        })

        it('survives a config whose getters throw', () => {
            RunContext.configure('launcher', ON, {}, {})
            const config = {
                framework: 'mocha',
                get maxInstances(): number {
                    throw new TypeError('boom')
                }
            }
            expect(RunContext.runnerSettings(config, [])).toBeUndefined()
            expect(() => RunContext.noteRunner({ max_instances: 1 }, config, [])).not.toThrow()
            expect(skips()).toEqual([`${PREFIX}skipped at=workers reason=TypeError`])
        })

        it('returns no end properties when the stored facts throw', () => {
            RunContext.configure('launcher', ON, {}, {})
            holder()[KEY].launcherFacts = new Proxy({}, {
                get() {
                    throw new Error('corrupt')
                }
            })
            expect(RunContext.endProperties()).toEqual({})
        })

        it('survives a state holder that throws', () => {
            Object.defineProperty(process, KEY, {
                get() {
                    throw new Error('corrupt')
                },
                configurable: true
            })
            const config = { framework: 'mocha' }
            expect(() => RunContext.configure('launcher', ON, {}, config)).not.toThrow()
            expect(() => RunContext.noteRunner(RunContext.runnerSettings(config, []), config, [])).not.toThrow()
            expect(RunContext.endProperties()).toEqual({})
            expect(RunContext.startRequestFields('{}')).toEqual({ languageVersion: process.version })
            expect(lines()).toEqual([])
        })

        it('logs only a short error tag, never the error text', () => {
            vi.spyOn(fs, 'existsSync').mockImplementation(() => {
                throw Object.assign(new Error('/secret/path'), { code: 'not a tag' })
            })
            RunContext.configure('launcher', ON, {}, {})
            expect(skips()).toEqual([`${PREFIX}skipped at=configure reason=error`])
            expect(lines().join('\n')).not.toContain('/secret/path')
        })
    })

    // Real records stay far below 2048 bytes, so the limit is lowered to reach the trimming paths.
    describe('line limit', () => {
        const caps = Array.from({ length: 20 }, () => ({ 'wdio:maxInstances': 1000 }))
        const config = { framework: 'mocha', maxInstances: 1000 }

        const load = async (maxLineBytes: number) => {
            delete holder()[KEY]
            logToFile.mockReset()
            vi.resetModules()
            vi.doMock('../../src/constants.js', async (importOriginal) => {
                const actual = await importOriginal<typeof Constants>()
                return { ...actual, RUN_CONTEXT: { ...actual.RUN_CONTEXT, MAX_LINE_BYTES: maxLineBytes } }
            })
            return import('../../src/cli/runContext.js')
        }

        const workersLine = async (maxLineBytes: number) => {
            const limited = await load(maxLineBytes)
            limited.configure('launcher', ON, {}, config)
            limited.noteRunner(limited.runnerSettings(config, caps), config, caps)
            return lines().find((line) => line.includes('"at":"workers"')) as string
        }

        afterEach(() => {
            vi.doUnmock('../../src/constants.js')
            vi.resetModules()
        })

        it('halves lists and marks the record trimmed when a line is over the limit', async () => {
            const full = await workersLine(2048)
            expect(JSON.parse(full.slice(PREFIX.length)).workers.per_capability.requested).toHaveLength(20)

            const limit = Buffer.byteLength(full) - 40
            const line = await workersLine(limit)
            const record = JSON.parse(line.slice(PREFIX.length))
            expect(Buffer.byteLength(line)).toBeLessThanOrEqual(limit)
            expect(record.trimmed).toBe(true)
            expect(record.workers.per_capability.requested).toHaveLength(10)
            expect(record.workers.per_capability.set).toHaveLength(10)
        })

        it('falls back to a truncated marker when halving lists is not enough', async () => {
            const limited = await load(120)
            limited.configure('launcher', ON, {}, config)
            expect(lines()).toEqual([`${PREFIX}{"v":1,"at":"process","truncated":true}`])
        })

        it('applies the same limit to the end properties', async () => {
            const limited = await load(120)
            limited.configure('launcher', ON, {}, config)
            limited.noteRunner(limited.runnerSettings(config, caps), config, caps)
            expect(limited.endProperties()).toEqual({ runContext: { v: 1, truncated: true } })
        })
    })
})
