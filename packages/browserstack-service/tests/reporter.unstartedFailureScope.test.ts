import path from 'node:path'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

import TestReporter from '../src/reporter.js'
import * as bstackLogger from '../src/bstackLogger.js'
import { BrowserstackCLI } from '../src/cli/index.js'
import { TestFrameworkState } from '../src/cli/states/testFrameworkState.js'
import { HookState } from '../src/cli/states/hookState.js'
import { drainSkipReports, setMochaGrep } from '../src/cli/skipReporter.js'
import { getMochaTestHierarchy } from '../src/util.js'

vi.mock('@wdio/reporter', () => import(path.join(process.cwd(), '__mocks__', '@wdio/reporter')))
vi.mock('@wdio/logger', () => import(path.join(process.cwd(), '__mocks__', '@wdio/logger')))

vi.spyOn(bstackLogger.BStackLogger, 'logToFile').mockImplementation(() => {})

/**
 * SDK-8256 — `onTestFail` holds a test mocha failed before wdio started it. For the tests a failed
 * hook blocks, mocha (`Runner#failAffectedTests`) emits the test events for a suite and its child
 * suites with no `suite:start` for the children, and after a failed root "before all" no describe
 * is opened at all. The scopes must then come from the test, not from the open-suite stack.
 */
describe('scopes of a test mocha failed before wdio started it (SDK-8256)', () => {
    let trackEvent: ReturnType<typeof vi.fn>

    function reporterWithOpenSuites(...titles: string[]) {
        trackEvent = vi.fn().mockResolvedValue(undefined)
        vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => ({ trackEvent, pinFailedAttempt: vi.fn() })
        } as unknown as BrowserstackCLI)
        const reporter = new TestReporter({})
        reporter['_config'] = { framework: 'mocha' } as any
        reporter['_suites'] = titles.map((title) => ({ title })) as any
        reporter['_runnerSpec'] = 'file:///tmp/a.spec.js'
        return reporter
    }

    /** a failed test as wdio's reporter sees it: `parent` is its own describe, `fullTitle` is dotted */
    function failed(title: string, ...describes: string[]) {
        return {
            title,
            parent: describes.at(-1) ?? '',
            fullTitle: [...describes, title].join('.'),
            error: new Error('root hook failed'),
            retries: 0
        } as any
    }

    /** the queued report's start (the only TEST/PRE: the finish sent from `fail` carries none) */
    async function reportedStart(reporter: InstanceType<typeof TestReporter>, stats: unknown) {
        await reporter.onTestFail(stats as any)
        await drainSkipReports()
        const start = trackEvent.mock.calls.findLast(([state, hookState]) =>
            state === TestFrameworkState.TEST && hookState === HookState.PRE)!
        return start[2] as { test: any, suiteTitle?: string }
    }

    beforeEach(() => {
        vi.restoreAllMocks()
        vi.spyOn(bstackLogger.BStackLogger, 'logToFile').mockImplementation(() => {})
    })

    it('uses the open suites for a test in the innermost open describe', async () => {
        const reporter = reporterWithOpenSuites('A')
        const { test, suiteTitle } = await reportedStart(reporter, failed('own suite open', 'A'))

        expect(getMochaTestHierarchy(test)).toEqual(['A'])
        expect(suiteTitle).toBe('A')
        expect(test.file).toBe('/tmp/a.spec.js')
    })

    it('adds the test\'s own describe when mocha never opened it', async () => {
        // rootHooks.beforeEach failed at `A > a1`; `A > A1 > x` is failed while only `A` is open
        const reporter = reporterWithOpenSuites('A')
        const { test, suiteTitle } = await reportedStart(reporter, failed('child suite not open', 'A', 'A1'))

        expect(getMochaTestHierarchy(test)).toEqual(['A', 'A1'])
        expect(suiteTitle).toBe('A1')
    })

    it('builds the scopes from the test alone when no suite is open', async () => {
        // rootHooks.beforeAll failed: every test in the file is failed with no describe opened
        const reporter = reporterWithOpenSuites()
        const top = await reportedStart(reporter, failed('no suite open, top level', 'A'))
        expect(getMochaTestHierarchy(top.test)).toEqual(['A'])
        expect(top.suiteTitle).toBe('A')

        const nested = await reportedStart(reporterWithOpenSuites(), failed('no suite open, nested', 'A', 'A1'))
        expect(getMochaTestHierarchy(nested.test)).toEqual(['A', 'A1'])
        expect(nested.suiteTitle).toBe('A1')
    })

    it('separates unopened describes whose titles earlier blocked tests gave', async () => {
        // rootHooks.beforeAll: mocha fails `A > a1`, then `A > A1 > x`, then `A > A1 > A2 > y`
        const reporter = reporterWithOpenSuites()
        await reportedStart(reporter, failed('seen first', 'A'))
        await reportedStart(reporter, failed('seen second', 'A', 'A1'))
        const { test } = await reportedStart(reporter, failed('three levels down', 'A', 'A1', 'A2'))

        expect(getMochaTestHierarchy(test)).toEqual(['A', 'A1', 'A2'])
    })

    it('separates on known titles that contain dots', async () => {
        const reporter = reporterWithOpenSuites()
        await reportedStart(reporter, failed('dotted seen first', 'v1.2 login'))
        const { test } = await reportedStart(reporter, failed('under a dotted title', 'v1.2 login', 'C'))

        expect(getMochaTestHierarchy(test)).toEqual(['v1.2 login', 'C'])
    })

    it('keeps describes it has not seen as one scope, without splitting titles on dots', async () => {
        const reporter = reporterWithOpenSuites('A')
        const { test } = await reportedStart(reporter, failed('two levels not open', 'A', 'v1.2 login', 'B', 'C'))

        expect(getMochaTestHierarchy(test)).toEqual(['A', 'v1.2 login.B', 'C'])
    })

    it('does not treat a same-named unopened child describe as the open one', async () => {
        const reporter = reporterWithOpenSuites('A')
        const { test } = await reportedStart(reporter, failed('same name child', 'A', 'A'))

        expect(getMochaTestHierarchy(test)).toEqual(['A', 'A'])
    })

    it('reports a test with no describe without scopes', async () => {
        const reporter = reporterWithOpenSuites()
        const { test, suiteTitle } = await reportedStart(reporter, failed('no describe at all'))

        expect(getMochaTestHierarchy(test)).toEqual([])
        expect(suiteTitle).toBeUndefined()
    })
})

/** mocha's `failAffectedTests` also emits `fail` for the tests `mochaOpts.grep` left out */
describe('tests left out by mocha grep behind a failed hook', () => {
    let trackEvent: ReturnType<typeof vi.fn>

    async function reportedStarts(openSuites: string[], tests: string[][]) {
        trackEvent = vi.fn().mockResolvedValue(undefined)
        vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => ({ trackEvent, pinFailedAttempt: vi.fn() })
        } as unknown as BrowserstackCLI)
        const reporter = new TestReporter({})
        reporter['_config'] = { framework: 'mocha' } as any
        reporter['_suites'] = openSuites.map((title) => ({ title })) as any
        for (const titles of tests) {
            await reporter.onTestFail({
                title: titles.at(-1),
                parent: titles.at(-2) ?? '',
                fullTitle: titles.join('.'),
                error: new Error('hook failed'),
                retries: 0
            } as any)
        }
        await drainSkipReports()
        return trackEvent.mock.calls
            .filter(([state, hookState]) => state === TestFrameworkState.TEST && hookState === HookState.PRE)
            .map(([, , args]) => args.test.title)
    }

    beforeEach(() => {
        vi.restoreAllMocks()
        vi.spyOn(bstackLogger.BStackLogger, 'logToFile').mockImplementation(() => {})
    })

    afterEach(() => {
        setMochaGrep(undefined)
    })

    it('are not reported, and the selected test still is', async () => {
        setMochaGrep({ grep: /^G1 picked$/ })
        expect(await reportedStarts(['G1'], [['G1', 'picked'], ['G1', 'left out']])).toEqual(['picked'])
    })

    it('are the only ones reported when the grep is inverted', async () => {
        setMochaGrep({ grep: /G2 picked/, invert: true })
        expect(await reportedStarts(['G2'], [['G2', 'picked'], ['G2', 'left out']])).toEqual(['left out'])
    })

    it('matches describes mocha never opened', async () => {
        setMochaGrep({ grep: /^G3 Child picked$/ })
        expect(await reportedStarts(['G3'], [['G3', 'Child', 'left out'], ['G3', 'Child', 'picked']])).toEqual(['picked'])
    })

    it('reports a selected test whose describes cannot be told apart', async () => {
        setMochaGrep({ grep: /^G4 Mid Inner Leaf picked$/ })
        expect(await reportedStarts(['G4'], [['G4', 'Mid', 'Inner', 'Leaf', 'picked'], ['G4', 'Mid', 'Inner', 'Leaf', 'left out']])).toEqual(['picked'])
    })

    it.each([
        ['the test title', ['G6'], ['G6', 'Mid', 'Inner', 'Leaf'], 'loads v1.2', /^G6 Mid Inner Leaf loads v1\.2$/],
        ['an open describe', ['G7 v1.2'], ['G7 v1.2', 'Mid', 'Inner', 'Leaf'], 'G7 picked', /^G7 v1\.2 Mid Inner Leaf G7 picked$/],
        ['a describe mocha never opened', ['G8'], ['G8', 'Mid v1.2', 'Inner', 'Leaf'], 'G8 picked', /^G8 Mid v1\.2 Inner Leaf G8 picked$/]
    ])('reports a selected test when %s contains a dot', async (_where, open, describes, title, grep) => {
        setMochaGrep({ grep })
        expect(await reportedStarts(open, [[...describes, title], [...describes, 'left out']])).toEqual([title])
    })

    it('reports a selected test when an unopened describe starts with the title of an earlier one', async () => {
        setMochaGrep({ grep: /^G9 (upload v1 one|upload v1\.2 Leaf G9 picked)$/ })
        expect(await reportedStarts(['G9'], [
            ['G9', 'upload v1', 'one'],
            ['G9', 'upload v1.2', 'Leaf', 'G9 picked'],
            ['G9', 'upload v1.2', 'Leaf', 'G9 left out']
        ])).toEqual(['one', 'G9 picked'])
    })

    it('reports a selected test when an unopened describe ends with a dot', async () => {
        setMochaGrep({ grep: /^G11 (Page\. one|Page\. Leaf G11 picked)$/ })
        expect(await reportedStarts(['G11'], [
            ['G11', 'Page.', 'one'],
            ['G11', 'Page.', 'Leaf', 'G11 picked'],
            ['G11', 'Page.', 'Leaf', 'G11 left out']
        ])).toEqual(['one', 'G11 picked'])
    })

    it('reports the test when unopened describes hold too many dots to tell apart', async () => {
        setMochaGrep({ grep: /nothing matches this/ })
        const dotted = Array.from({ length: 30 }, (_, i) => i).join('.')
        expect(await reportedStarts(['G10'], [['G10', dotted, 'Leaf', 'G10 many dots']])).toEqual(['G10 many dots'])
    })

    it('reports every blocked test without a grep', async () => {
        expect(await reportedStarts(['G5'], [['G5', 'one'], ['G5', 'two']])).toEqual(['one', 'two'])
    })
})
