import path from 'node:path'
import { describe, expect, it, vi, beforeEach } from 'vitest'

import TestReporter from '../src/reporter.js'
import * as bstackLogger from '../src/bstackLogger.js'
import { BrowserstackCLI } from '../src/cli/index.js'
import { TestFrameworkState } from '../src/cli/states/testFrameworkState.js'
import { HookState } from '../src/cli/states/hookState.js'
import { drainSkipReports } from '../src/cli/skipReporter.js'

vi.mock('@wdio/reporter', () => import(path.join(process.cwd(), '__mocks__', '@wdio/reporter')))
vi.mock('@wdio/logger', () => import(path.join(process.cwd(), '__mocks__', '@wdio/logger')))

vi.spyOn(bstackLogger.BStackLogger, 'logToFile').mockImplementation(() => {})

/**
 * SDK-8256 — on this wdio line a failed mocha "before each" hook reaches reporters only as
 * `hook:end`. For a `mochaOpts.rootHooks.beforeEach` wdio never calls beforeTest/afterTest, so
 * the test it blocked was not reported and the build reached Test Hub with no tests.
 */
describe('a failed "before each" hook reports the test it blocked (SDK-8256)', () => {
    let trackEvent: ReturnType<typeof vi.fn>

    function reporterFor(framework: string, cliRunning = true) {
        trackEvent = vi.fn().mockResolvedValue(undefined)
        vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => cliRunning,
            getTestFramework: () => ({ trackEvent })
        } as unknown as BrowserstackCLI)
        const reporter = new TestReporter({})
        reporter['_config'] = { framework } as any
        reporter['_suites'] = [{ title: 'suite' }] as any
        vi.spyOn(reporter, 'needToSendData').mockReturnValue(false)
        return reporter
    }

    function hook(title: string, extra: Record<string, unknown> = {}) {
        return { title, parent: 'suite', error: new Error('root beforeEach failed'), ...extra } as any
    }

    beforeEach(() => {
        vi.restoreAllMocks()
        vi.spyOn(bstackLogger.BStackLogger, 'logToFile').mockImplementation(() => {})
    })

    it('reports the blocked test as failed, start first', async () => {
        const reporter = reporterFor('mocha')
        await reporter.onHookEnd(hook('"before each" hook: beforeEach for "blocked one"', { currentTest: 'blocked one' }))
        await drainSkipReports()

        const calls = trackEvent.mock.calls.map(([state, hookState]) => `${state}/${hookState}`)
        expect(calls[0]).toBe(`${TestFrameworkState.INIT_TEST}/${HookState.PRE}`)
        expect(calls).toContain(`${TestFrameworkState.TEST}/${HookState.PRE}`)
        expect(calls.at(-1)).toBe(`${TestFrameworkState.TEST}/${HookState.POST}`)
        expect(trackEvent.mock.calls[0][2].test.title).toBe('blocked one')
    })

    it('takes the test title from the hook title when currentTest is missing', async () => {
        const reporter = reporterFor('mocha')
        await reporter.onHookEnd(hook('"before each" hook for "blocked two"'))
        await drainSkipReports()

        expect(trackEvent.mock.calls[0][2].test.title).toBe('blocked two')
    })

    it.each([
        ['a passing hook', 'mocha', true, { title: '"before each" hook for "x1"', parent: 'suite' }],
        ['another hook type', 'mocha', true, { title: '"after each" hook for "x2"', parent: 'suite', error: new Error('boom') }],
        ['another framework', 'jasmine', true, { title: '"before each" hook for "x3"', parent: 'suite', error: new Error('boom') }],
        ['the CLI not running', 'mocha', false, { title: '"before each" hook for "x4"', parent: 'suite', error: new Error('boom') }]
    ])('reports nothing for %s', async (_name, framework, cliRunning, hookStats) => {
        const reporter = reporterFor(framework, cliRunning)
        await reporter.onHookEnd(hookStats as any)
        await drainSkipReports()

        expect(trackEvent).not.toHaveBeenCalled()
    })
})
