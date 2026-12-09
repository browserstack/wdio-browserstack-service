import { describe, it, expect, vi } from 'vitest'
import type { Frameworks } from '@wdio/types'

import {
    drainSkipReports,
    markTestStarted,
    queueUnstartedFailure,
    reportSkippedTest
} from '../../src/cli/skipReporter.js'
import type TestFramework from '../../src/cli/frameworks/testFramework.js'
import { TestFrameworkState } from '../../src/cli/states/testFrameworkState.js'
import { HookState } from '../../src/cli/states/hookState.js'

vi.mock('../../src/bstackLogger.js', () => ({
    BStackLogger: { debug: vi.fn(), info: vi.fn(), error: vi.fn(), warn: vi.fn() }
}))

/**
 * SDK-8256 — a `mochaOpts.rootHooks.beforeEach` that throws fails the test without wdio ever
 * calling `beforeTest`/`afterHook` for it. The reporter's `fail` then sent a finish with no
 * start, and the build reached Test Hub with no tests. Such a test is held and reported with
 * its start from drainSkipReports(), unless it was started or reported in the meantime.
 */
describe('unstarted failed tests are reported from the drain (SDK-8256)', () => {
    const failure = { passed: false, status: 'failed', exception: 'root beforeEach failed' } as unknown as Frameworks.TestResult

    function fakeFramework() {
        const trackEvent = vi.fn().mockResolvedValue(undefined)
        return { framework: { trackEvent } as unknown as TestFramework, trackEvent }
    }

    function testFor(title: string) {
        return { title, parent: 'suite', file: '/tmp/a.spec.js' } as unknown as Frameworks.Test
    }

    it('reports a failed test that never started, start first, with the failure as result', async () => {
        const { framework, trackEvent } = fakeFramework()
        const test = testFor('never started')

        queueUnstartedFailure(framework, 'suite - never started', test, failure, 'suite')
        expect(trackEvent).not.toHaveBeenCalled()

        await drainSkipReports()

        expect(trackEvent.mock.calls.map(([state, hook]) => `${state}:${hook}`)).toEqual([
            `${TestFrameworkState.INIT_TEST}:${HookState.PRE}`,
            `${TestFrameworkState.TEST}:${HookState.PRE}`,
            `${TestFrameworkState.LOG_REPORT}:${HookState.POST}`,
            `${TestFrameworkState.TEST}:${HookState.POST}`
        ])
        expect(trackEvent.mock.calls[3][2]).toMatchObject({ test, result: failure, suiteTitle: 'suite' })
    })

    it('does not report a test that beforeTest already started', async () => {
        const { framework, trackEvent } = fakeFramework()
        markTestStarted('suite - started before fail')

        queueUnstartedFailure(framework, 'suite - started before fail', testFor('started before fail'), failure, 'suite')
        await drainSkipReports()

        expect(trackEvent).not.toHaveBeenCalled()
    })

    it('does not report a test that a retry started after the failure was queued', async () => {
        const { framework, trackEvent } = fakeFramework()

        queueUnstartedFailure(framework, 'suite - started on retry', testFor('started on retry'), failure, 'suite')
        markTestStarted('suite - started on retry')
        await drainSkipReports()

        expect(trackEvent).not.toHaveBeenCalled()
    })

    it('does not report twice when the failed-hook cascade reported the test first', async () => {
        const { framework, trackEvent } = fakeFramework()
        const test = testFor('reported by cascade')

        queueUnstartedFailure(framework, 'suite - reported by cascade', test, failure, 'suite')
        await reportSkippedTest(framework, 'suite - reported by cascade', test, 'suite', { immediate: true, failure })
        expect(trackEvent).toHaveBeenCalledTimes(4)

        await drainSkipReports()
        expect(trackEvent).toHaveBeenCalledTimes(4)
    })

    it('queues the same test only once', async () => {
        const { framework, trackEvent } = fakeFramework()
        const test = testFor('failed twice')

        queueUnstartedFailure(framework, 'suite - failed twice', test, failure, 'suite')
        queueUnstartedFailure(framework, 'suite - failed twice', test, failure, 'suite')
        await drainSkipReports()

        expect(trackEvent).toHaveBeenCalledTimes(4)
    })
})
