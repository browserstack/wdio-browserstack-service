import path from 'node:path'

import type { SuiteStats, TestStats, RunnerStats, HookStats } from '@wdio/reporter'
import WDIOReporter from '@wdio/reporter'
import type { Options, Frameworks } from '@wdio/types'
import { BrowserstackCLI } from './cli/index.js'
import { enqueueReport, isExcludedByGrep, queueUnstartedFailure, reportSkippedTest, resolveSpecFile } from './cli/skipReporter.js'
import { TestFrameworkState } from './cli/states/testFrameworkState.js'
import { HookState } from './cli/states/hookState.js'
import * as url from 'node:url'

import { v4 as uuidv4 } from 'uuid'
import type { CurrentRunInfo, StdLog } from './types.js'

import type { BrowserstackConfig, TestData, TestMeta } from './types.js'
import {
    getCloudProvider,
    isLoadTestingSession,
    getLtsSessionId,
    o11yClassErrorHandler,
    getGitMetaData,
    removeAnsiColors,
    getHookType,
    getPlatformVersion,
    getResolvedDeviceName,
    isObjectEmpty,
    generateHashCodeFromFields,
    getTestTags
} from './util.js'
import { BStackLogger } from './bstackLogger.js'
import type { Capabilities } from '@wdio/types'
import Listener from './testOps/listener.js'

/** the readings double with every dot */
const MAX_AMBIGUOUS_DOTS = 10

class _TestReporter extends WDIOReporter {
    private _capabilities: WebdriverIO.Capabilities = {}
    private _config?: BrowserstackConfig & Options.Testrunner
    private _observability = true
    private _sessionId?: string
    private _suiteName?: string
    private _suites: SuiteStats[] = []
    /** SDK-8256: describe titles seen so far, to tell them apart inside a dotted fullTitle */
    private _knownSuiteTitles = new Set<string>()
    private static _tests: Record<string, TestMeta> = {}
    private _gitConfigPath?: string
    private _gitConfigured: boolean = false
    private _currentHook: CurrentRunInfo = {}
    public static currentTest: CurrentRunInfo = {}
    private _userCaps?: Capabilities.ResolvedTestrunnerCapabilities = {}
    private listener = Listener.getInstance()
    private _runnerSpec?: string
    public static hashCodeToHandleTestSkip: Record<string, string> = {}

    async onRunnerStart (runnerStats: RunnerStats) {
        this._capabilities = runnerStats.capabilities as WebdriverIO.Capabilities
        this._runnerSpec = runnerStats.specs?.[0]
        this._userCaps = this.getUserCaps(runnerStats)
        this._config = runnerStats.config as BrowserstackConfig & Options.Testrunner
        this._sessionId = runnerStats.sessionId
        if (typeof this._config.testObservability !== 'undefined') {
            this._observability = this._config.testObservability
        }
        await this.configureGit()
        this.registerListeners()
    }

    private getUserCaps(runnerStats: RunnerStats) {
        return runnerStats.capabilities
    }

    registerListeners () {
        if (this._config?.framework !== 'jasmine') {
            return
        }
        process.removeAllListeners(`bs:addLog:${process.pid}`)
        process.on(`bs:addLog:${process.pid}`, this.appendTestItemLog.bind(this))
    }

    public async appendTestItemLog(stdLog: StdLog) {
        if (this._currentHook.uuid && !this._currentHook.finished) {
            stdLog.hook_run_uuid = this._currentHook.uuid
        } else if (_TestReporter.currentTest.uuid) {
            stdLog.test_run_uuid = _TestReporter.currentTest.uuid
        }
        if (stdLog.hook_run_uuid || stdLog.test_run_uuid) {
            this.listener.logCreated([stdLog])
        }
    }

    setCurrentHook(hookDetails: CurrentRunInfo) {
        if (hookDetails.finished) {
            if (this._currentHook.uuid === hookDetails.uuid) {
                this._currentHook.finished = true
            }
            return
        }
        this._currentHook = {
            uuid: hookDetails.uuid,
            finished: false
        }
    }

    async configureGit() {
        if (this._gitConfigured) {
            return
        }
        const gitMeta = await getGitMetaData()
        if (gitMeta) {
            this._gitConfigPath = gitMeta.root
        }
        this._gitConfigured = true
    }

    static getTests() {
        return _TestReporter._tests
    }

    onSuiteStart (suiteStats: SuiteStats) {
        let filename = suiteStats.file
        if (this._config?.framework === 'jasmine') {
            try {
                if (suiteStats.file.startsWith('file://')) {
                    filename = url.fileURLToPath(suiteStats.file)
                }

                if (filename === 'unknown spec file') {
                    // Sometimes in cases where a file has two suites. Then the file name be unknown for second suite, so getting the filename from first suite
                    filename = this._suiteName || suiteStats.file
                }
            } catch {
                BStackLogger.debug('Error in decoding file name of suite')
            }
        }
        this._suiteName = filename
        this._suites.push(suiteStats)
        this._knownSuiteTitles.add(suiteStats.title)
    }

    onSuiteEnd() {
        this._suites.pop()
    }

    needToSendData(testType?: string, event?: string) {
        if (!this._observability) {return false}

        switch (this._config?.framework) {
        case 'mocha':
            return event === 'skip'
        case 'cucumber':
            return false
        case 'jasmine':
            return event !== 'skip'
        default:
            return false
        }
    }

    /**
     * SDK-7843: mocha emits `fail` for a timed-out test while its body and wdio's `afterTest` are
     * still pending, and with `bail` (or on the worker's last test) `after()` runs before that
     * `afterTest`. On the CLI flow, send the test's finish now, with mocha's own result, so it is
     * recorded before the session status is marked. The CLI framework reports each test once, so
     * this is dropped for a normal failure, which afterTest has already reported.
     */
    async onTestFail(testStats: TestStats) {
        if (this._config?.framework !== 'mocha' || !BrowserstackCLI.getInstance().isRunning()) {
            return
        }
        const framework = BrowserstackCLI.getInstance().getTestFramework()
        if (!framework) {
            return
        }
        // `retries` is this test's retry count so far, i.e. the attempt mocha just failed
        const attempts = testStats.retries ?? 0
        const stats = testStats as TestStats & { parent?: string, file?: string }
        const test = { title: stats.title, parent: stats.parent, fullTitle: stats.fullTitle, file: stats.file, _currentRetry: attempts } as unknown as Frameworks.Test
        const result: Frameworks.TestResult = {
            passed: false,
            error: testStats.error,
            duration: testStats._duration,
            retries: { attempts, limit: attempts },
            exception: testStats.error?.message ?? '',
            status: 'failed'
        }
        // SDK-8256: if wdio never ran beforeTest for this test (a mochaOpts.rootHooks.beforeEach
        // failed first), nothing has started it and the finish below has nothing to attach to.
        // Hold it; service.after() reports it with a start unless it was started or reported by then.
        let parentChain: { title: string, parent: unknown } | null = null
        const suiteTitles = this.suiteTitlesOfBlockedTest(stats)
        for (const title of suiteTitles) {
            parentChain = { title, parent: parentChain }
        }
        const unstarted = {
            title: stats.title,
            parent: stats.parent,
            fullTitle: stats.fullTitle,
            body: '',
            file: resolveSpecFile(stats.file, this._runnerSpec),
            ...(parentChain ? { ctx: { test: { parent: parentChain } } } : {})
        } as unknown as Frameworks.Test
        if (!this.isBlockedTestExcludedByGrep(suiteTitles, stats)) {
            queueUnstartedFailure(framework, `${stats.parent} - ${stats.title}`, unstarted, result, stats.parent || this._suites.at(-1)?.title)
        }

        // pin now, in mocha's `fail` event: the queued report can run after mocha starts the next test
        framework.pinFailedAttempt(test)
        // wdio does not await reporter callbacks: queue it on the skip-report chain, which after() drains
        await enqueueReport(async () => {
            await framework.trackEvent(TestFrameworkState.LOG_REPORT, HookState.POST, { test, result, fromMochaFail: true })
            await framework.trackEvent(TestFrameworkState.TEST, HookState.POST, { test, result, fromMochaFail: true })
        }, `failed test '${stats.title}'`)
    }

    async onTestEnd(testStats: TestStats) {
        if (!this.needToSendData('test', 'end')) {
            return
        }
        if (testStats.fullTitle === '<unknown test>') {
            return
        }

        testStats.end ||= new Date()
        this.listener.testFinished(await this.getRunData(testStats, 'TestRunFinished'))
    }

    async onTestStart(testStats: TestStats) {
        if (!this.needToSendData('test', 'start')) {
            return
        }
        if (testStats.fullTitle === '<unknown test>') {
            return
        }
        const uuid = uuidv4()
        _TestReporter.currentTest.uuid = uuid

        _TestReporter._tests[testStats.fullTitle] = {
            uuid: uuid,
        }
        this.listener.testStarted(await this.getRunData(testStats, 'TestRunStarted'))
    }

    async onHookStart(hookStats: HookStats) {
        if (!this.needToSendData('hook', 'start')) {
            return
        }

        const identifier = this.getHookIdentifier(hookStats)
        const hookId = uuidv4()
        this.setCurrentHook({ uuid: hookId })
        _TestReporter._tests[identifier] = {
            uuid: hookId,
            startedAt: (new Date()).toISOString()
        }
        this.listener.hookStarted(await this.getRunData(hookStats, 'HookRunStarted'))
    }

    async onHookEnd(hookStats: HookStats) {
        if (!this.needToSendData('hook', 'end')) {
            return
        }
        const identifier = this.getHookIdentifier(hookStats)
        if (_TestReporter._tests[identifier]) {
            _TestReporter._tests[identifier].finishedAt = (new Date()).toISOString()
        } else {
            _TestReporter._tests[identifier] = {
                finishedAt: (new Date()).toISOString()
            }
        }
        this.setCurrentHook({ uuid: _TestReporter._tests[identifier].uuid, finished: true })

        if (!hookStats.state && !hookStats.error) {
            hookStats.state = 'passed'
        }
        this.listener.hookFinished(await this.getRunData(hookStats, 'HookRunFinished'))
    }

    /**
     * SDK-8256: the describe titles above a test mocha failed for a hook failure, outermost first.
     *
     * The open-suite stack is not enough. For the tests a failed hook blocks, mocha
     * (`Runner#failAffectedTests`) emits the test events for a suite AND its child suites without
     * a `suite:start` for the children, and after a failed root "before all" no describe is opened
     * at all. The describes that were never opened are taken from the test itself: its `parent`
     * is its own describe, and `fullTitle` is every describe title and the test title joined by
     * dots. A title may itself contain a dot, so what lies between the open suites and `parent`
     * is only split into describes whose titles were already seen (an opened suite, or the
     * `parent` of an earlier blocked test: mocha fails a suite's own tests before its children's).
     * Whatever cannot be told apart is kept as one entry.
     */
    private suiteTitlesOfBlockedTest(stats: { title: string, parent?: string, fullTitle?: string }): string[] {
        const open = this._suites.map((s) => s.title)
        const parent = stats.parent
        const fullTitle = stats.fullTitle || ''
        if (!parent || fullTitle === [...open, stats.title].join('.')) {
            return open
        }
        if (!fullTitle && open.at(-1) === parent) {
            return open
        }
        const between = this.splitIntoKnownSuiteTitles(this.dottedTitlesAbove(parent, stats))
        this._knownSuiteTitles.add(parent)
        return [...open, ...between, parent]
    }

    /** the titles between the open suites and `parent`, still joined by dots */
    private dottedTitlesAbove(parent: string, stats: { title: string, fullTitle?: string }): string {
        const fullTitle = stats.fullTitle || ''
        const prefix = this._suites.map((s) => `${s.title}.`).join('')
        const tail = `${parent}.${stats.title}`
        if (!fullTitle.startsWith(prefix) || !fullTitle.endsWith(tail) || fullTitle.length < prefix.length + tail.length) {
            return ''
        }
        return fullTitle.slice(prefix.length, fullTitle.length - tail.length).replace(/\.$/, '')
    }

    /**
     * mocha also fails the tests `mochaOpts.grep` left out. It matches grep on titles joined by spaces.
     * The open suites, the test's own describe and its title are exact; the describes between them come
     * from a dot-joined string, where a dot may also belong to a title. Try every reading of those dots
     * and exclude only when none is selected: a selected test must never go unreported.
     */
    private isBlockedTestExcludedByGrep(suiteTitles: string[], stats: { title: string, fullTitle?: string }): boolean {
        const open = suiteTitles.slice(0, this._suites.length)
        const own = suiteTitles.slice(this._suites.length).slice(-1)
        const [first, ...rest] = (own.length > 0 ? this.dottedTitlesAbove(own[0], stats) : '').split('.')
        if (rest.length > MAX_AMBIGUOUS_DOTS) {
            return false
        }
        let readings = [first]
        for (const part of rest) {
            readings = readings.flatMap((reading) => [`${reading}.${part}`, `${reading} ${part}`])
        }
        return readings.every((reading) => {
            const fullTitle = [...open, ...(reading ? [reading] : []), ...own, stats.title].join(' ')
            return isExcludedByGrep({ fullTitle: () => fullTitle })
        })
    }

    private splitIntoKnownSuiteTitles(dotted: string): string[] {
        const titles: string[] = []
        let rest = dotted
        while (rest) {
            let known = ''
            for (const title of this._knownSuiteTitles) {
                if (title.length > known.length && (rest === title || rest.startsWith(`${title}.`))) {
                    known = title
                }
            }
            if (!known) {
                titles.push(rest)
                break
            }
            titles.push(known)
            rest = rest.slice(known.length + 1)
        }
        return titles
    }

    getHookIdentifier(hookStats: HookStats) {
        return `${hookStats.title} for ${this._suites.at(-1)?.title}`
    }

    async onTestSkip (testStats: TestStats) {
        // cucumber steps call this method. We don't want step skipped state so skip for cucumber
        if (!this.needToSendData('test', 'skip')) {
            return
        }

        // CLI flow: the legacy Listener -> api/v1/batch path below is dead here, so route the
        // skipped test through the gRPC tracker instead (static `it.skip` and hook-level skips
        // never reach beforeTest/afterTest; without this they are invisible on the dashboard
        // and their session is never linked to the build)
        if (BrowserstackCLI.getInstance().isRunning()) {
            const framework = BrowserstackCLI.getInstance().getTestFramework()
            if (framework) {
                const stats = testStats as TestStats & { parent?: string, file?: string, body?: string, ctx?: unknown }
                const identifier = `${stats.parent} - ${stats.title}`
                stats.file = resolveSpecFile(stats.file, this._runnerSpec)
                // hierarchy travels via ctx (getMochaTestHierarchy); `parent` stays a string —
                // the Automate session name interpolates it directly
                let parentChain: { title: string, parent: unknown } | null = null
                for (const s of this._suites) {
                    parentChain = { title: s.title, parent: parentChain }
                }
                if (parentChain) {
                    stats.ctx = { test: { parent: parentChain } }
                }
                await reportSkippedTest(framework, identifier, stats as unknown as Frameworks.Test, this._suites.at(-1)?.title)
            }
            return
        }

        testStats.start ||= new Date()
        testStats.end ||= new Date()
        const testData = await this.getRunData(testStats, 'TestRunSkipped')
        const testFinishHashCode = generateHashCodeFromFields(
            [
                testData.integrations?.browserstack?.browser ?? '',
                testData.integrations?.browserstack?.browser_version ?? '',
                testData.integrations?.browserstack?.platform ?? '',
                testData.integrations?.browserstack?.session_id ?? '',
                testData.integrations?.capabilities ?? {},
                testData.file_name ?? '',
                testData.scopes ?? [],
                testData.name ?? ''
            ]
        )
        if (_TestReporter.hashCodeToHandleTestSkip !== null && !isObjectEmpty(_TestReporter.hashCodeToHandleTestSkip) && testFinishHashCode in _TestReporter.hashCodeToHandleTestSkip) {
            if (_TestReporter.hashCodeToHandleTestSkip[testFinishHashCode] !== '') {
                testData.uuid = _TestReporter.hashCodeToHandleTestSkip[testFinishHashCode]
            }
        }

        this.listener.testFinished(testData)
    }

    async getRunData(testStats: TestStats | HookStats, eventType: string) {
        const framework = this._config?.framework
        const scopes = this._suites.map(s => s.title)
        const identifier = testStats.type === 'test' ? (testStats as TestStats).fullTitle : this.getHookIdentifier(testStats as HookStats)
        const testMetaData: TestMeta = _TestReporter._tests[identifier]
        const scope = testStats.type === 'test' ? (testStats as TestStats).fullTitle : `${this._suites[0].title} - ${testStats.title}`

        // If no describe block present, onSuiteStart doesn't get called. Use specs list for filename
        const suiteFileName = this._suiteName || (this.specs?.length > 0 ? this.specs[this.specs.length - 1]?.replace('file:', '') : undefined)

        if (eventType === 'TestRunStarted') {
            _TestReporter.currentTest.name = testStats.title
        }

        await this.configureGit()
        const testData: TestData = {
            uuid: testMetaData ? testMetaData.uuid : uuidv4(),
            type: testStats.type,
            name: testStats.title,
            body: {
                lang: 'webdriverio',
                code: null
            },
            scope: scope,
            scopes: scopes,
            tags: getTestTags(testStats as unknown as Frameworks.Test, scopes),
            identifier: identifier,
            file_name: suiteFileName ? path.relative(process.cwd(), suiteFileName) : undefined,
            location: suiteFileName ? path.relative(process.cwd(), suiteFileName) : undefined,
            vc_filepath: (this._gitConfigPath && suiteFileName) ? path.relative(this._gitConfigPath, suiteFileName) : undefined,
            started_at: testStats.start && testStats.start.toISOString(),
            finished_at: testStats.end && testStats.end.toISOString(),
            framework: framework,
            duration_in_ms: testStats._duration,
            result: testStats.state,
        }

        if (testStats.type === 'test') {
            testData.retries = { limit: (testStats as TestStats).retries || 0, attempts: (testStats as TestStats).retries || 0 }
        }

        if (eventType.startsWith('TestRun') || eventType === 'HookRunStarted') {
            // LTS pod-iterations run against a local Selenium hub, so the
            // hostname-based check in getCloudProvider would resolve to
            // 'unknown_grid' and TestHub's o11y classifier would land the row
            // with origin=UnknownGrid. Force 'browserstack' here ONLY in the
            // reporter path — getCloudProvider stays untouched so Automate
            // guards (markSessionName/Status, KEY_IS_BROWSERSTACK_HUB) keep
            // their original semantics under LTS.
            const ltsActive = isLoadTestingSession()
            const ltsSessionId = ltsActive ? getLtsSessionId() : ''
            /* istanbul ignore next */
            const cloudProvider = ltsActive
                ? 'browserstack'
                : getCloudProvider({ options: { hostname: this._config?.hostname } } as WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser)
            testData.integrations = {}
            // For Appium / App-Automate, server-resolved fields like `deviceModel`
            // live on the live driver session. The user-requested input caps —
            // including the `bstack:options.deviceName` regex — live on
            // `this._userCaps`. Pass live caps first (resolved) and userCaps
            // second (regex/input-cap fallback) so the resolver never has to
            // fall back to `this._capabilities` (negotiated runner caps,
            // which may omit bstack:options).
            const liveBrowserCaps = (globalThis as unknown as {
                browser?: { capabilities?: WebdriverIO.Capabilities }
            })?.browser?.capabilities
            /* istanbul ignore next */
            testData.integrations[cloudProvider] = {
                capabilities: this._capabilities,
                session_id: (ltsActive && ltsSessionId) ? ltsSessionId : this._sessionId,
                browser: this._capabilities?.browserName,
                browser_version: this._capabilities?.browserVersion,
                platform: this._capabilities?.platformName,
                platform_version: getPlatformVersion(this._capabilities, this._userCaps as WebdriverIO.Capabilities),
                device: getResolvedDeviceName(liveBrowserCaps, this._userCaps as WebdriverIO.Capabilities),
                ...(ltsActive ? { product: 'loadTesting' } : {})
            }
        }

        if (eventType === 'TestRunFinished' || eventType === 'HookRunFinished') {
            const { error } = testStats
            const failed = testStats.state === 'failed'
            if (failed) {
                testData.result = (error && error.message && error.message.includes('sync skip; aborting execution')) ? 'ignore' : 'failed'
                if (error && testData.result !== 'skipped') {
                    testData.failure = [{ backtrace: [removeAnsiColors(error.message), removeAnsiColors(error.stack || '')] }] // add all errors here
                    testData.failure_reason = removeAnsiColors(error.message)
                    testData.failure_type = error.message === null ? null : error.message.toString().match(/AssertionError/) ? 'AssertionError' : 'UnhandledError' //verify if this is working
                }
            }
        }

        if (eventType === 'TestRunSkipped') {
            eventType = 'TestRunFinished'
        }

        if (eventType.match(/HookRun/)) {
            testData.hook_type = testData.name?.toLowerCase() ? getHookType(testData.name.toLowerCase()) : 'undefined'
        }

        return testData
    }
}
// https://github.com/microsoft/TypeScript/issues/6543
const TestReporter: typeof _TestReporter = o11yClassErrorHandler(_TestReporter)
type TestReporter = _TestReporter
export default TestReporter
