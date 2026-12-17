import path from 'node:path'
import { describe, expect, it, vi, beforeEach } from 'vitest'

import TestReporter from '../src/reporter.js'
import * as bstackLogger from '../src/bstackLogger.js'
import { BrowserstackCLI } from '../src/cli/index.js'
import { TestFrameworkState } from '../src/cli/states/testFrameworkState.js'
import { HookState } from '../src/cli/states/hookState.js'
import { drainSkipReports, reportSkippedTest } from '../src/cli/skipReporter.js'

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
        // wdio 9 HookStats carries no `file`: the spec path can only come from the runner
        reporter['_runnerSpec'] = 'file:///tmp/a.spec.js'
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
        // the binary drops an event whose test has no file
        expect(trackEvent.mock.calls[0][2].test.file).toBe('/tmp/a.spec.js')

        // the hook's error is the test's result, on both calls that carry one
        const failed = { passed: false, status: 'failed', exception: 'root beforeEach failed' }
        const logReport = trackEvent.mock.calls.find(([state, hookState]) =>
            state === TestFrameworkState.LOG_REPORT && hookState === HookState.POST)!
        const finish = trackEvent.mock.calls.at(-1)!
        expect(logReport[2].result).toMatchObject(failed)
        expect(finish[2].result).toMatchObject(failed)
        expect(finish[2].result.error.message).toBe('root beforeEach failed')
        expect(finish[2].test.file).toBe('/tmp/a.spec.js')
    })

    it('reports nothing when the hook carries no currentTest', async () => {
        const reporter = reporterFor('mocha')
        await reporter.onHookEnd(hook('"before each" hook for "blocked two"'))
        await drainSkipReports()

        expect(trackEvent).not.toHaveBeenCalled()
    })

    // wdio 9 sets a hook's `parent` to the suite that DECLARES the hook. For a test in a nested
    // describe that is the outer suite, while the failed-hook cascade (service.afterHook ->
    // reportSuiteSkipped) reports the test under its own suite.
    describe('a hook declared in an outer describe, blocking a nested test', () => {
        function nestedReporter() {
            const reporter = reporterFor('mocha')
            reporter['_suites'] = [{ title: 'Outer' }, { title: 'Inner' }] as any
            return reporter
        }
        const outerHook = () => hook('"before each" hook for Outer', { parent: 'Outer', currentTest: 'nested one' })

        it('is not reported again after the cascade reported it under its own suite', async () => {
            const reporter = nestedReporter()
            const framework = BrowserstackCLI.getInstance().getTestFramework() as any
            const nested = { title: 'nested one', parent: 'Inner', file: '/tmp/a.spec.js' } as any
            await reportSkippedTest(framework, 'Inner - nested one', nested, 'Inner', { immediate: true })
            expect(trackEvent).toHaveBeenCalledTimes(4)

            await reporter.onHookEnd(outerHook())
            await drainSkipReports()

            expect(trackEvent).toHaveBeenCalledTimes(4)
        })

        it('is reported under its own suite when nothing else reported it', async () => {
            const reporter = nestedReporter()
            await reporter.onHookEnd(hook('"before each" hook for Outer', { parent: 'Outer', currentTest: 'nested two' }))
            await drainSkipReports()

            const test = trackEvent.mock.calls[0][2].test
            expect(test).toMatchObject({ title: 'nested two', parent: 'Inner', fullTitle: 'Inner nested two' })
            expect(trackEvent.mock.calls.at(-1)![2].suiteTitle).toBe('Inner')
        })
    })

    it.each([
        ['a passing hook', 'mocha', true, { title: '"before each" hook for "x1"', parent: 'suite', currentTest: 'x1' }],
        ['another hook type', 'mocha', true, { title: '"after each" hook for "x2"', parent: 'suite', currentTest: 'x2', error: new Error('boom') }],
        ['another framework', 'jasmine', true, { title: '"before each" hook for "x3"', parent: 'suite', currentTest: 'x3', error: new Error('boom') }],
        ['the CLI not running', 'mocha', false, { title: '"before each" hook for "x4"', parent: 'suite', currentTest: 'x4', error: new Error('boom') }]
    ])('reports nothing for %s', async (_name, framework, cliRunning, hookStats) => {
        const reporter = reporterFor(framework, cliRunning)
        await reporter.onHookEnd(hookStats as any)
        await drainSkipReports()

        expect(trackEvent).not.toHaveBeenCalled()
    })
})
