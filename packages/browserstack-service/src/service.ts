import got from 'got'
import type { OptionsOfJSONResponseBody } from 'got'
import type { Services, Capabilities, Options, Frameworks } from '@wdio/types'

import {
    getBrowserDescription,
    getBrowserCapabilities,
    isBrowserstackCapability,
    getParentSuiteName,
    isBrowserstackSession,
    patchConsoleLogs,
    isTrue,
    normalizeTestReportingConfig,
    normalizeTestReportingEnvVariables,
    getUniqueIdentifier,
    getHookType
} from './util.js'
import type { BrowserstackConfig, BrowserstackOptions, MultiRemoteAction, SessionResponse, TurboScaleSessionResponse } from './types.js'
import type { Pickle, Feature, ITestCaseHookParameter, CucumberHook } from './cucumber-types.js'
import InsightsHandler from './insights-handler.js'
import TestReporter from './reporter.js'
import { DEFAULT_OPTIONS, NOT_ALLOWED_KEYS_IN_CAPS, PERF_MEASUREMENT_ENV } from './constants.js'
import CrashReporter from './crash-reporter.js'
import AccessibilityHandler from './accessibility-handler.js'
import { BStackLogger } from './bstackLogger.js'
import PercyHandler from './Percy/Percy-Handler.js'
import Listener from './testOps/listener.js'
import { saveWorkerData } from './data-store.js'
import UsageStats from './testOps/usageStats.js'
import { shouldProcessEventForTesthub } from './testHub/utils.js'
import PerformanceTester from './instrumentation/performance/performance-tester.js'
import * as PERFORMANCE_SDK_EVENTS from './instrumentation/performance/constants.js'
import { EVENTS } from './instrumentation/performance/constants.js'
import { sendDriverInitFailure } from './instrumentation/funnelInstrumentation.js'
import { BrowserstackCLI } from './cli/index.js'
import { TestFrameworkState } from './cli/states/testFrameworkState.js'
import { HookState } from './cli/states/hookState.js'
import { markTestStarted, reportSuiteSkipped } from './cli/skipReporter.js'
import { AutomationFrameworkState } from './cli/states/automationFrameworkState.js'
import TestFramework from './cli/frameworks/testFramework.js'
import { TestFrameworkConstants } from './cli/frameworks/constants/testFrameworkConstants.js'
import { AutomationFrameworkConstants } from './cli/frameworks/constants/automationFrameworkConstants.js'
import AutomationFramework from './cli/frameworks/automationFramework.js'
import type AutomationFrameworkInstance from './cli/instances/automationFrameworkInstance.js'
import util from 'node:util'
import { fileURLToPath } from 'node:url'
import APIUtils from './cli/apiUtils.js'
import { CLIUtils } from './cli/cliUtils.js'
import WdioCucumberTestFramework from './cli/frameworks/wdioCucumberTestFramework.js'
import WdioMochaTestFramework from './cli/frameworks/wdioMochaTestFramework.js'
import type TestHubModule from './cli/modules/testHubModule.js'

const JASMINE_TOP_LEVEL_SUITE = 'Jasmine__TopLevel__Suite'

export default class BrowserstackService implements Services.ServiceInstance {
    private _sessionBaseUrl = `${APIUtils.BROWSERSTACK_AUTOMATE_API_URL}/automate/sessions`
    private _failReasons: string[] = []
    private _hookFailReasons: string[] = []
    private _pureTestFailReasons: string[] = []
    private _scenariosThatRan: string[] = []
    private _failureStatuses: string[] = ['failed', 'ambiguous', 'undefined', 'unknown']
    private _browser?: WebdriverIO.Browser
    private _suiteTitle?: string
    private _suiteFile?: string
    private _fullTitle?: string
    private _jasmineCurrentSpec?: { fullName?: string, description?: string }
    private _jasmineSpecTrackerRegistered = false
    private _options: BrowserstackConfig & BrowserstackOptions
    private _specsRan: boolean = false
    private _observability
    private _currentTest?: Frameworks.Test | ITestCaseHookParameter
    private _insightsHandler?: InsightsHandler
    private _accessibility
    private _accessibilityHandler?: AccessibilityHandler
    private _percy
    private _percyCaptureMode: string | undefined = undefined
    private _percyHandler?: PercyHandler
    private _turboScale
    private _sessionInitAttempted: boolean = false
    private _sessionCreated: boolean = false
    private _driverInitFailureReported: boolean = false

    constructor (
        options: BrowserstackConfig & Options.Testrunner,
        private _caps: Capabilities.RemoteCapability,
        private _config: Options.Testrunner
    ) {
        this._options = { ...DEFAULT_OPTIONS, ...options }
        // added to maintain backward compatibility with webdriverIO v5
        this._config || (this._config = this._options)

        normalizeTestReportingConfig(this._options)

        normalizeTestReportingEnvVariables()
        this._observability = this._options.testObservability
        this._accessibility = this._options.accessibility
        this._percy = isTrue(process.env.BROWSERSTACK_PERCY)
        this._percyCaptureMode = process.env.BROWSERSTACK_PERCY_CAPTURE_MODE
        this._turboScale = this._options.turboScale

        PerformanceTester.startMonitoring('performance-report-service.csv')
        if (shouldProcessEventForTesthub('')) {
            this._config.reporters?.push(TestReporter)
        }

        if (process.env.BROWSERSTACK_TURBOSCALE) {
            this._turboScale = process.env.BROWSERSTACK_TURBOSCALE === 'true'
        }
        process.env.BROWSERSTACK_TURBOSCALE_INTERNAL = String(this._turboScale)

        // Cucumber specific
        const strict = Boolean(this._config.cucumberOpts && this._config.cucumberOpts.strict)
        // See https://github.com/cucumber/cucumber-js/blob/master/src/runtime/index.ts#L136
        if (strict) {
            this._failureStatuses.push('pending')
        }

        if (process.env.WDIO_WORKER_ID === process.env.BEST_PLATFORM_CID) {
            process.env.PERCY_SNAPSHOT = 'true'
        }
    }

    _updateCaps (fn: (caps: WebdriverIO.Capabilities | Capabilities.DesiredCapabilities) => void) {
        const multiRemoteCap = this._caps as Capabilities.MultiRemoteCapabilities

        if (multiRemoteCap.capabilities) {
            return Object.entries(multiRemoteCap).forEach(([, caps]) => fn(caps.capabilities as WebdriverIO.Capabilities))
        }

        return fn(this._caps as WebdriverIO.Capabilities)
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'beforeSession' })
    async beforeSession (config: Omit<Options.Testrunner, 'capabilities'>, capabilities: WebdriverIO.Capabilities) {
        this._sessionInitAttempted = true
        PerformanceTester.start(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.INIT)

        // if no user and key is specified even though a browserstack service was
        // provided set user and key with values so that the session request
        // will fail
        const testObservabilityOptions = this._options.testObservabilityOptions
        if (!config.user && !(testObservabilityOptions && testObservabilityOptions.user)) {
            config.user = 'NotSetUser'
        }

        if (!config.key && !(testObservabilityOptions && testObservabilityOptions.key)) {
            config.key = 'NotSetKey'
        }
        this._config.user = config.user
        this._config.key = config.key

        try {
            // Detect if multi-remote and disable CLI for those sessions
            if (CLIUtils.checkCLISupportedFrameworks(this._config.framework) && process.env.BROWSERSTACK_IS_MULTIREMOTE !== 'true') {
                // Connect to Browserstack CLI from worker
                await BrowserstackCLI.getInstance().bootstrap(this._options, this._config)

                // Get the nearest hub and update it in config
                PerformanceTester.start(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_FIND_NEAREST_HUB)
                const hubUrl = BrowserstackCLI.getInstance().getConfig().hubUrl as string
                if (hubUrl) {
                    this._config.hostname = new URL(hubUrl).hostname
                    PerformanceTester.end(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_FIND_NEAREST_HUB)
                } else {
                    PerformanceTester.end(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_FIND_NEAREST_HUB, false, 'Hub URL not found')
                }
            }
            if (BrowserstackCLI.getInstance().isRunning()) {
                await BrowserstackCLI.getInstance().getAutomationFramework()!.trackEvent(AutomationFrameworkState.CREATE, HookState.PRE, { caps: capabilities })
                const instance = AutomationFramework.getTrackedInstance() as AutomationFrameworkInstance
                const caps = AutomationFramework.getState(instance, AutomationFrameworkConstants.KEY_CAPABILITIES)
                Object.assign(capabilities, caps)

                // Strip CLI-only options that BrowserStack hub doesn't accept
                const bstackOptions = (capabilities as Record<string, unknown>)['bstack:options'] as Record<string, unknown> | undefined
                if (bstackOptions && typeof bstackOptions === 'object') {
                    NOT_ALLOWED_KEYS_IN_CAPS.forEach(key => delete bstackOptions[key])
                }
                NOT_ALLOWED_KEYS_IN_CAPS.forEach(key => delete (capabilities as Record<string, unknown>)[`browserstack.${key}`])
            }
        } catch (err) {
            BStackLogger.error(`Error while connecting to Browserstack CLI: ${err}`)
            PerformanceTester.end(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.INIT, false, util.format(err))
            throw err
        }

        PerformanceTester.end(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.INIT)

        // Start tracking device allocation - this measures the gap between beforeSession end and before start
        // This captures the time WebDriverIO takes to create the remote session with BrowserStack
        PerformanceTester.start(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_DEVICE_ALLOCATION)
        BStackLogger.debug('Device allocation tracking started - waiting for WebDriverIO to create remote session')
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'before' })
    async before(caps: Capabilities.RemoteCapability, specs: string[], browser: WebdriverIO.Browser) {
        this._sessionCreated = true
        // End device allocation tracking - remote session is now created and browser object is available
        PerformanceTester.end(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_DEVICE_ALLOCATION, true, 'Device allocated and session created')
        BStackLogger.debug('Device allocation tracking ended - remote session created successfully')

        PerformanceTester.start(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.PRE_INITIALIZE)

        // added to maintain backward compatibility with webdriverIO v5
        this._browser = browser ? browser : globalThis.browser
        PerformanceTester.browser = this._browser

        // a root-level mocha `before` runs ahead of the first beforeSuite
        this._setCliSuiteFile(specs?.[0])

        if (this._config.framework === 'jasmine') {
            this._trackJasmineSpecs()
        }

        // Ensure capabilities are not null in case of multiremote

        if (this._isAppAutomate()) {
            this._sessionBaseUrl = `${APIUtils.BROWSERSTACK_AA_API_CLOUD_URL}/app-automate/sessions`
        }

        if (this._turboScale) {
            this._sessionBaseUrl = `${APIUtils.BROWSERSTACK_AUTOMATE_API_URL}/automate-turboscale/v1/sessions`
        }

        this._scenariosThatRan = []
        PerformanceTester.scenarioThatRan = [...(this._scenariosThatRan ?? [])]

        if (this._browser) {
            try {
                const sessionId = this._browser.sessionId
                try {
                    this._accessibilityHandler = new AccessibilityHandler(
                        this._browser,
                        this._caps,
                        this._options,
                        this._isAppAutomate(),
                        this._config,
                        this._config.framework,
                        this._accessibility,
                        this._turboScale,
                        this._options.accessibilityOptions
                    )
                    if (isBrowserstackSession(this._browser) && BrowserstackCLI.getInstance().isRunning()){
                        BStackLogger.info(`CLI is running, tracking accessibility event for before: ${sessionId}`)
                        // BrowserstackCLI.getInstance().getTestFramework()!.trackEvent(AutomationFrameworkState.CREATE, HookState.POST, { sessionId })
                    } else {
                        await this._accessibilityHandler.before(sessionId)
                    }
                    Listener.setAccessibilityOptions(this._options.accessibilityOptions)
                } catch (err) {
                    BStackLogger.error(`[Accessibility Test Run] Error in service class before function: ${err}`)
                }

                /**
                 * The driver, its session id and its capabilities reach the AutomationFramework
                 * instance ONLY through this state, and every cli/module resolves them from there.
                 * It used to be raised inside the `shouldProcessEventForTesthub` block, so an
                 * Automate-only run (every TestHub product off) registered no driver at all:
                 * automateModule's sessionMap stayed empty and the session was left unmarked,
                 * where legacy marked it. Session tracking does not depend on TestHub, so the
                 * raise is gated on the CLI being up and nothing else.
                 */
                if (BrowserstackCLI.getInstance().isRunning()) {
                    await BrowserstackCLI.getInstance().getAutomationFramework()!.trackEvent(AutomationFrameworkState.CREATE, HookState.POST, { browser: this._browser, hubUrl: this._config.hostname })
                }

                if (shouldProcessEventForTesthub('')) {
                    patchConsoleLogs()

                    this._insightsHandler = new InsightsHandler(
                        this._browser,
                        this._config.framework,
                        this._caps,
                        this._options
                    )
                    if (BrowserstackCLI.getInstance().isRunning()) {
                        this._insightsHandler.setGitConfigPath()
                        /**
                         * SDK-6277: register the command/result listeners in the CLI/binary flow too,
                         * so the user's saveScreenshot()/takeScreenshot() command result is captured and
                         * forwarded for screenshot-on-failure. Without this the screenshot is dropped in v8.
                         * (browserCommand routes the screenshot over gRPC in CLI mode — see insights-handler.)
                         */
                        // 'client:beforeCommand' only records the command synchronously — no await needed.
                        this._browser.on('command', (command) => {
                            if (shouldProcessEventForTesthub('')) {
                                this._insightsHandler?.browserCommand(
                                    'client:beforeCommand',
                                    Object.assign(command, { sessionId }),
                                    this._currentTest
                                )
                            }
                        })
                        this._browser.on('result', (result) => {
                            if (shouldProcessEventForTesthub('')) {
                                // 'client:afterCommand' is async in CLI mode (forwards the screenshot to the
                                // binary over gRPC). Handle the returned promise so a failed upload is logged
                                // rather than dropped. (o11yClassErrorHandler also routes method errors to
                                // processError; this .catch makes the call-site handling explicit.)
                                this._insightsHandler?.browserCommand(
                                    'client:afterCommand',
                                    Object.assign(result, { sessionId }),
                                    this._currentTest
                                )?.catch((err: unknown) => BStackLogger.debug(`Error forwarding afterCommand in CLI mode: ${err}`))
                            }
                        })
                        PerformanceTester.end(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.PRE_INITIALIZE)
                        return
                    }
                    await this._insightsHandler.before()
                }

                if (!BrowserstackCLI.getInstance().isRunning()) {
                    /**
                     * register command event
                     */
                    this._browser.on('command', async (command) => {
                        if (shouldProcessEventForTesthub('')) {
                            this._insightsHandler?.browserCommand(
                                'client:beforeCommand',
                                Object.assign(command, { sessionId }),
                                this._currentTest
                            )
                        }
                        await this._percyHandler?.browserBeforeCommand(
                            Object.assign(command, { sessionId }),
                        )
                    })

                    /**
                     * register result event
                     */
                    this._browser.on('result', (result) => {
                        if (shouldProcessEventForTesthub('')) {
                            this._insightsHandler?.browserCommand(
                                'client:afterCommand',
                                Object.assign(result, { sessionId }),
                                this._currentTest
                            )
                        }
                        this._percyHandler?.browserAfterCommand(
                            Object.assign(result, { sessionId }),
                        )
                    })
                }
            } catch (err) {
                BStackLogger.error(`Error in service class before function: ${err}`)
                if (shouldProcessEventForTesthub('')) {
                    CrashReporter.uploadCrashReport(`Error in service class before function: ${err}`, err && (err as any).stack)
                }
            }

            if (!BrowserstackCLI.getInstance().isRunning()) {
                if (this._percy) {
                    this._percyHandler = new PercyHandler(
                        this._percyCaptureMode,
                        this._browser,
                        this._caps,
                        this._isAppAutomate(),
                        this._config.framework
                    )
                    this._percyHandler.before()
                }
            }
        }

        PerformanceTester.end(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.PRE_INITIALIZE)
        PerformanceTester.start(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.POST_INITIALIZE)

        const result = await this._printSessionURL()

        PerformanceTester.end(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.POST_INITIALIZE)
        return result
    }

    /**
     * Set the default job name at the suite level to make sure we account
     * for the cases where there is a long running `before` function for a
     * suite or one that can fail.
     * Don't do this for Jasmine because `suite.title` is `Jasmine__TopLevel__Suite`
     * and `suite.fullTitle` is `undefined`, so no alternative to use for the job name.
     */
    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'beforeSuite' })
    async beforeSuite (suite: Frameworks.Suite) {
        this._suiteTitle = suite.title
        this._insightsHandler?.setSuiteFile(suite.file)
        this._accessibilityHandler?.setSuiteFile(suite.file)
        this._setCliSuiteFile(suite.file)

        if (suite.title && suite.title !== JASMINE_TOP_LEVEL_SUITE) {
            if (!BrowserstackCLI.getInstance().isRunning() || this._config.framework !== 'mocha'){
                await this._setSessionName(suite.title)
            }
        }
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'beforeHook' })
    async beforeHook (test: Frameworks.Test|CucumberHook, context: any) {
        if (this._config.framework !== 'cucumber') {
            this._currentTest = test as Frameworks.Test // not update currentTest when this is called for cucumber step
        }

        // CLI flow: route hook lifecycle to the binary via the TestFramework tracker (gRPC),
        // mirroring beforeTest/afterTest. Without this, hook events fall through to the legacy
        // Listener -> api/v1/batch path, which is not functional in the CLI pipeline, so
        // HookRunStarted/HookRunFinished never reach the dashboard.
        if (BrowserstackCLI.getInstance().isRunning()) {
            const framework = BrowserstackCLI.getInstance().getTestFramework()
            if (framework instanceof WdioCucumberTestFramework) {
                // A cucumber hook invocation carries no title and BeforeAll/AfterAll pass no hook
                // object at all, so getHookType — Mocha quoted-title matching — throws on the
                // property access here. The framework classifies from its own bookkeeping and
                // returns null for the step-scoped hooks that are deliberately never reported.
                const hookFrameworkState = framework.classifyHookState(test as CucumberHook|undefined)
                if (hookFrameworkState) {
                    await framework.trackEvent(hookFrameworkState, HookState.PRE, { test })
                }
            } else if (framework) {
                const hookFrameworkState = TestFrameworkState[getHookType((test as Frameworks.Test).title) as keyof typeof TestFrameworkState]
                if (hookFrameworkState) {
                    await framework.trackEvent(hookFrameworkState, HookState.PRE, { test })
                }
            }
            return
        }

        await this._insightsHandler?.beforeHook(test, context)
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'afterHook' })
    async afterHook(test: Frameworks.Test | CucumberHook, context: unknown, result: Frameworks.TestResult) {
        // Track hook failures separately
        if (result && !result.passed) {
            const hookError = (result.error && result.error.message) || 'Hook failed'
            this._hookFailReasons.push(hookError)

            // Still add to main failReasons for backward compatibility if ignoreHooksStatus is not enabled
            if (!this._options.testObservabilityOptions?.ignoreHooksStatus) {
                this._failReasons.push(hookError)
            }
        }

        // CLI flow: mirror beforeHook — close the hook via the TestFramework tracker (gRPC).
        if (BrowserstackCLI.getInstance().isRunning()) {
            const framework = BrowserstackCLI.getInstance().getTestFramework()
            if (framework instanceof WdioCucumberTestFramework) {
                // Cucumber's taxonomy, not Mocha's titles — see beforeHook.
                const hookFrameworkState = framework.classifyHookState(test as CucumberHook|undefined)
                if (hookFrameworkState) {
                    // ignoreHooksStatus travels with the event because automateModule's build-level
                    // hook observer is the only surviving authority on a hook-only session verdict
                    // — after()'s own three-way logic is gated off while the binary is up.
                    await framework.trackEvent(hookFrameworkState, HookState.POST, {
                        test,
                        result,
                        ignoreHooksStatus: this._options.testObservabilityOptions?.ignoreHooksStatus === true,
                    })
                }
                // The cascade fires on BEFORE_ALL only — never BEFORE_EACH or AFTER_EACH — and
                // not at all when the finish had no recorded start: legacy throws at that point
                // and loses the cascade along with the hook event. reportSuiteSkipped() is not
                // reachable from here; it walks a Mocha suite tree and drives a four-event
                // sequence whose INIT_TEST and LOG_REPORT states cucumber never emits.
                if (hookFrameworkState === TestFrameworkState.BEFORE_ALL && result && !result.passed
                    && framework.shouldCascadeSkippedScenarios()) {
                    await this._reportCucumberScenariosSkipped(framework)
                }
                return
            }
            if (framework) {
                const hookFrameworkState = TestFrameworkState[getHookType((test as Frameworks.Test).title) as keyof typeof TestFrameworkState]
                if (hookFrameworkState) {
                    await framework.trackEvent(hookFrameworkState, HookState.POST, { test, result })
                }
                // a failed (or skipping) before/each hook silently drops the suite's remaining
                // tests in mocha — report them as skipped so they surface on the dashboard and
                // attribute their Automate session (port of the legacy insights-handler cascade)
                const hookType = getHookType((test as Frameworks.Test).title)
                const suite = (test as Frameworks.Test).ctx?.test?.parent
                if (result && !result.passed && ['BEFORE_ALL', 'BEFORE_EACH', 'AFTER_EACH'].includes(hookType) && suite) {
                    await reportSuiteSkipped(framework, suite)
                }
            }
            return
        }

        await this._insightsHandler?.afterHook(test, result)
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'beforeTest' })
    async beforeTest (test: Frameworks.Test) {
        this._currentTest = test
        let suiteTitle = this._suiteTitle

        // jasmine-framework v8 hands an empty test to hooks on jasmine-core >= 5.10; fall back to the tracked spec
        const jasmineSpec = test.fullName ? undefined : this._jasmineCurrentSpec
        const fullName = test.fullName ?? jasmineSpec?.fullName
        const description = jasmineSpec ? jasmineSpec.description : test.description

        if (fullName) {
            // For Jasmine, `suite.title` is `Jasmine__TopLevel__Suite`.
            // This tweak allows us to set the real suite name.
            const testSuiteName = fullName.slice(0, fullName.indexOf(description || '') - 1)
            if (this._suiteTitle === JASMINE_TOP_LEVEL_SUITE) {
                suiteTitle = testSuiteName
            } else if (this._suiteTitle) {
                suiteTitle = getParentSuiteName(this._suiteTitle, testSuiteName)
            }
        }

        await this._setAnnotation(`Test: ${fullName ?? test.title}`)

        if (BrowserstackCLI.getInstance().isRunning()) {
            await BrowserstackCLI.getInstance().getTestFramework()!.trackEvent(TestFrameworkState.INIT_TEST, HookState.PRE, { test })
            const uuid = TestFramework.getState(TestFramework.getTrackedInstance(), TestFrameworkConstants.KEY_TEST_UUID)
            // this test reports its own finish (incl. runtime `this.skip()`), so the
            // skip reporter must never re-report it from onTestSkip
            markTestStarted(getUniqueIdentifier(test, this._config.framework))
            this._insightsHandler?.setTestData(test, uuid)
            await BrowserstackCLI.getInstance().getTestFramework()!.trackEvent(TestFrameworkState.TEST, HookState.PRE, { test, suiteTitle })
            return
        }
        await this._setSessionName(suiteTitle, test)
        await this._accessibilityHandler?.beforeTest(suiteTitle, test)
        await this._insightsHandler?.beforeTest(test)
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'afterTest' })
    async afterTest(test: Frameworks.Test, context: never, results: Frameworks.TestResult) {
        this._specsRan = true
        const { error, passed } = results
        if (!passed) {
            const testError = (error && error.message) || 'Unknown Error'
            this._failReasons.push(testError)

            // Track this as a pure test failure (not hook-related)
            this._pureTestFailReasons.push(testError)
        }

        if (BrowserstackCLI.getInstance().isRunning()) {
            await BrowserstackCLI.getInstance().getTestFramework()!.trackEvent(TestFrameworkState.LOG_REPORT, HookState.POST, { test, result: results })
            await BrowserstackCLI.getInstance().getTestFramework()!.trackEvent(TestFrameworkState.TEST, HookState.POST, { test, result: results, suiteTite: this._suiteTitle })
            return
        }
        await this._accessibilityHandler?.afterTest(this._suiteTitle, test)
        await this._insightsHandler?.afterTest(test, results)
        await this._percyHandler?.afterTest()
    }

    async after (result: number) {
        // wdio calls `after` without `before` only when the worker could not create its session
        if (this._sessionInitAttempted && !this._sessionCreated) {
            await this._reportDriverInitFailure()
        }
        PerformanceTester.start(PERFORMANCE_SDK_EVENTS.HOOK_EVENTS.AFTER)
        PerformanceTester.start(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.QUIT)

        try {
            if (BrowserstackCLI.getInstance().isRunning()) {
                await BrowserstackCLI.getInstance().getAutomationFramework()!.trackEvent(AutomationFrameworkState.EXECUTE, HookState.POST, {})
            }
            const { preferScenarioName, setSessionName, setSessionStatus } = this._options
            // For Cucumber: Checks scenarios that ran (i.e. not skipped) on the session
            // Only 1 Scenario ran and option enabled => Redefine session name to Scenario's name
            // CLI flow: automateModule owns this rename — it counts non-skipped scenarios itself
            // and applies it at EXECUTE/POST, where "exactly one" first becomes knowable. This
            // branch is the legacy path only.
            if (preferScenarioName && this._scenariosThatRan.length === 1){
                this._fullTitle = this._scenariosThatRan.pop()
            }

            await PerformanceTester.measureWrapper(PERFORMANCE_SDK_EVENTS.AUTOMATE_EVENTS.SESSION_STATUS, async () => {
                if (setSessionStatus && !BrowserstackCLI.getInstance().isRunning()) {
                    const ignoreHooksStatus = this._options.testObservabilityOptions?.ignoreHooksStatus === true
                    let sessionStatus: string
                    let failureReason: string | undefined

                    if (result === 0 && this._specsRan) {
                    // Test runner reported success and tests ran
                        if (ignoreHooksStatus) {
                        // Only consider pure test failures, ignore hook failures
                            const hasPureTestFailures = this._pureTestFailReasons.length > 0
                            sessionStatus = hasPureTestFailures ? 'failed' : 'passed'
                            failureReason = hasPureTestFailures ? this._pureTestFailReasons.join('\n') : undefined
                        } else {
                        // Default behavior: consider all failures including hooks
                            const hasReasons = this._failReasons.length > 0
                            sessionStatus = hasReasons ? 'failed' : 'passed'
                            failureReason = hasReasons ? this._failReasons.join('\n') : undefined
                        }
                    } else if (ignoreHooksStatus && this._specsRan) {
                    // Test runner reported failure but ignoreHooksStatus is enabled
                    // Check if we only have hook failures and no pure test failures
                        const hasPureTestFailures = this._pureTestFailReasons.length > 0
                        const hasOnlyHookFailures = this._failReasons.length === 0 && this._hookFailReasons.length > 0

                        if (hasOnlyHookFailures && !hasPureTestFailures) {
                        // Only hook failures exist - mark as passed when ignoreHooksStatus is true
                            sessionStatus = 'passed'
                            failureReason = undefined
                        } else {
                        // Pure test failures exist - mark as failed
                            sessionStatus = 'failed'
                            failureReason = hasPureTestFailures ? this._pureTestFailReasons.join('\n') : undefined
                        }
                    } else {
                    // Default behavior: mark as failed (test runner reported failure or no tests ran)
                        sessionStatus = 'failed'
                        if (ignoreHooksStatus && this._pureTestFailReasons.length > 0) {
                            failureReason = this._pureTestFailReasons.join('\n')
                        } else if (this._failReasons.length > 0) {
                            failureReason = this._failReasons.join('\n')
                        } else {
                            failureReason = undefined
                        }
                    }

                    BStackLogger.debug(`Setting session status to ${sessionStatus} for sessionId ${this._browser?.sessionId}, failure reason: ${failureReason}`)

                    await this._updateJob({
                        status: sessionStatus,
                        ...(setSessionName ? { name: this._fullTitle } : {}),
                        ...(failureReason ? { reason: failureReason } : {})
                    })
                }
            })()

            // Track Listener cleanup
            PerformanceTester.start(EVENTS.SDK_LISTENER_WORKER_END)
            await Listener.getInstance().onWorkerEnd()
            PerformanceTester.end(EVENTS.SDK_LISTENER_WORKER_END, true)

            // Track Percy teardown (only if CLI is not running)
            if (!BrowserstackCLI.getInstance().isRunning()) {
                PerformanceTester.start(EVENTS.SDK_PERCY_TEARDOWN)
                try {
                    await this._percyHandler?.teardown()
                    PerformanceTester.end(EVENTS.SDK_PERCY_TEARDOWN, true)
                } catch (error) {
                    PerformanceTester.end(EVENTS.SDK_PERCY_TEARDOWN, false, util.format(error))
                }
            }

            // Track worker data save
            PerformanceTester.start(EVENTS.SDK_WORKER_SAVE_DATA)
            this.saveWorkerData()
            PerformanceTester.end(EVENTS.SDK_WORKER_SAVE_DATA, true)

            PerformanceTester.end(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.QUIT)
            PerformanceTester.end(PERFORMANCE_SDK_EVENTS.HOOK_EVENTS.AFTER)

            // Give the performance observer time to process the last few events
            // before disconnecting in stopAndGenerate()
            // await new Promise(resolve => setTimeout(resolve, 100))

            // Track performance report generation (this is the big operation!)
            await PerformanceTester.stopAndGenerate('performance-service.html')
            if (process.env[PERF_MEASUREMENT_ENV]) {
                PerformanceTester.calculateTimes([
                    'onRunnerStart', 'onSuiteStart', 'onSuiteEnd',
                    'onTestStart', 'onTestEnd', 'onTestSkip', 'before',
                    'beforeHook', 'afterHook', 'beforeTest', 'afterTest',
                    'uploadPending', 'teardown', 'browserCommand'
                ])
            }
            // Override process exit when we have only hook failures and ignoreHooksStatus is true
            const ignoreHooksStatus = this._options.testObservabilityOptions?.ignoreHooksStatus === true
            const hasOnlyHookFailures = this._failReasons.length === 0 && this._hookFailReasons.length > 0
            const shouldOverrideResult = ignoreHooksStatus && this._specsRan && hasOnlyHookFailures

            if (shouldOverrideResult && result !== 0) {
                return
            }

        } catch (error) {
            BStackLogger.error(`Error in after hook: ${error}`)
            PerformanceTester.end(PERFORMANCE_SDK_EVENTS.DRIVER_EVENT.QUIT, false, util.format(error))
            PerformanceTester.end(PERFORMANCE_SDK_EVENTS.HOOK_EVENTS.AFTER, false, util.format(error))
            await PerformanceTester.stopAndGenerate('performance-service.html')
        }

    }

    /**
     * For CucumberJS
     */

    private _cliCucumberFramework(): WdioCucumberTestFramework|null {
        if (!BrowserstackCLI.getInstance().isRunning()) {
            return null
        }
        const framework = BrowserstackCLI.getInstance().getTestFramework()
        return framework instanceof WdioCucumberTestFramework ? framework : null
    }

    /**
     * A `Frameworks.Test`-shaped view of a scenario, for the cli/modules that read `args.test`.
     * automateModule.onBeforeTest is the first observer on TEST/PRE and dereferences `test.title`
     * unguarded, so an absent view takes down every later observer for that key — including the
     * one that emits the scenario event.
     *
     * `title` is left undefined and `fullName` populated deliberately. Legacy calls
     * `_setSessionName(feature.name)` with NO test argument, so `sessionNameFormat` receives
     * `undefined` as its fourth argument and the mocha arm (`test && !test.fullName`, which
     * activates sessionNamePrependTopLevelSuiteTitle / sessionNameOmitTestTitle) is never taken.
     * Both properties reproduce that.
     */
    private _cucumberTestView(world: ITestCaseHookParameter): Frameworks.Test {
        return {
            title: undefined,
            fullName: world.pickle?.name || this._suiteTitle || 'unknown scenario',
            parent: this._suiteTitle ?? '',
            file: world.gherkinDocument?.uri,
        } as unknown as Frameworks.Test
    }

    /**
     * A `Frameworks.TestResult`-shaped view of a scenario result, for automateModule's session
     * marking — which on the CLI flow is the only session-status authority, since `after()`'s
     * accumulation is gated off while the binary is up.
     *
     * Which statuses fail the SESSION is `_failureStatuses`, not the passed/failed collapse the
     * o11y result applies: UNDEFINED / AMBIGUOUS / UNKNOWN fail the session while reporting to
     * Observability as `skipped`, and PENDING joins them only under `cucumberOpts.strict`.
     */
    private _cucumberTestResult(world: ITestCaseHookParameter): Frameworks.TestResult {
        const status = world.result?.status?.toLowerCase()
        const ignoreHooksStatus = this._options.testObservabilityOptions?.ignoreHooksStatus === true
        const hasStepFailures = this._insightsHandler ? this._insightsHandler.hasTestStepFailures(world) : true
        const hookOnlyFailure = ignoreHooksStatus && status === 'failed' && !hasStepFailures

        const passed = status === 'passed' || hookOnlyFailure
        const failed = !passed && status !== undefined && this._failureStatuses.includes(status)

        // A status that fails only via `_failureStatuses` carries no `world.result.message`, so
        // the reason is synthesised exactly as afterScenario() does for `_failReasons`.
        let error: Error | undefined
        if (failed) {
            error = new Error(world.result?.message || (status === 'pending'
                ? `Some steps/hooks are pending for scenario "${world.pickle.name}"`
                : 'Unknown Error'))
        } else if (world.result?.message) {
            error = new Error(world.result.message)
        }

        return {
            passed,
            skipped: !passed && !failed,
            error,
            duration: 0,
            retries: { attempts: 0, limit: 0 },
        } as unknown as Frameworks.TestResult
    }

    /**
     * Cucumber abandons the whole feature when a `BeforeAll` fails, so every scenario it never
     * reached (Rule-nested included) is reported skipped rather than vanishing.
     *
     * Sent straight to TestHub rather than through `trackEvent()`: legacy called
     * `listener.testFinished()` directly, so driving the observers per row would rename the
     * Automate session, stop the accessibility scan and run a Percy teardown for each one. Both
     * halves are sent because TestHub's v2 pipeline creates the row from the START event.
     */
    private async _reportCucumberScenariosSkipped(framework: WdioCucumberTestFramework) {
        try {
            const testHubModule = BrowserstackCLI.getInstance().modules.TestHubModule as TestHubModule | undefined
            if (!testHubModule) {
                BStackLogger.debug('BEFORE_ALL cascade: TestHub module not loaded; skipped scenarios will not be reported')
                return
            }

            const instances = framework.buildSkippedScenarioInstances()
            for (const instance of instances) {
                instance.setCurrentTestState(TestFrameworkState.TEST)
                instance.setCurrentHookState(HookState.PRE)
                await testHubModule.sendTestFrameworkEvent({ instance })
                instance.setCurrentHookState(HookState.POST)
                await testHubModule.sendTestFrameworkEvent({ instance })
            }
            BStackLogger.debug(`BEFORE_ALL cascade: reported ${instances.length} scenario(s) as skipped`)
        } catch (error) {
            BStackLogger.debug(`Exception reporting the BEFORE_ALL skip cascade: ${util.format(error)}`)
        }
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'beforeFeature' })
    async beforeFeature(uri: string, feature: Feature) {
        this._suiteTitle = feature.name
        // Ordered ahead of the two awaits deliberately: onFeatureStart is local bookkeeping that
        // raises no wire event, but _setSessionName issues a session-update REST call. Sequenced
        // behind it, any rejection (a turboscale 401, or any 4xx/5xx) aborts the rest of the hook
        // and Observability silently loses the feature path for that feature.
        this._cliCucumberFramework()?.onFeatureStart(uri, feature)
        await this._setSessionName(feature.name)
        await this._setAnnotation(`Feature: ${feature.name}`)
        // The legacy InsightsHandler -> Listener -> api/v1/batch transport is gated only on
        // TESTOPS_BUILD_COMPLETED and BROWSERSTACK_TESTHUB_JWT, both of which the CLI flow itself
        // sets. Left unguarded it keeps POSTing scenario events under the binary-issued JWT on top
        // of whatever the tracker emits, reporting every scenario twice under two different uuids.
        if (!BrowserstackCLI.getInstance().isRunning()) {
            await this._insightsHandler?.beforeFeature(uri, feature)
        }
    }

    /**
     * Runs before a Cucumber Scenario.
     * @param world world object containing information on pickle and test step
     */
    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'beforeScenario' })
    async beforeScenario (world: ITestCaseHookParameter) {
        this._currentTest = world
        const scenarioName = world.pickle.name || 'unknown scenario'

        // The scenario IS the unit of work, so it raises TEST/PRE — the state every cli/modules
        // observer subscribes to. WDIO never calls beforeTest for cucumber, so there is no other
        // moment at which the modules could be driven.
        const cliFramework = this._cliCucumberFramework()
        if (cliFramework) {
            // accessibilityModule now owns the per-scenario scan on this flow (it observes the
            // TEST/PRE raised just below). Leaving the legacy handler live too would run
            // sendTestStopEvent twice per scenario against the same TEST_ANALYTICS_ID, and the
            // handler is half-initialised here anyway — service.before() skips its before(), so
            // its _sessionId is unset and its browser patching never happened.
            await cliFramework.trackEvent(TestFrameworkState.TEST, HookState.PRE, {
                world,
                test: this._cucumberTestView(world),
                suiteTitle: this._suiteTitle,
            })
            // Read AFTER the event: loadScenarioData mints this scenario's uuid on TEST/PRE, so
            // reading earlier would seed the previous scenario's. Mirrors what beforeTest does for
            // mocha off INIT_TEST, and is what lets browserCommand forward a screenshot (SDK-4177).
            // getState dereferences the instance, so an absent tracked instance would throw out of
            // the customer's hook rather than just losing the screenshot attribution.
            const trackedInstance = TestFramework.getTrackedInstance()
            const scenarioUuid = trackedInstance
                ? TestFramework.getState(trackedInstance, TestFrameworkConstants.KEY_TEST_UUID)
                : undefined
            if (scenarioUuid) {
                this._insightsHandler?.setTestData(world, scenarioUuid as string)
            }
            await this._setAnnotation(`Scenario: ${scenarioName}`)
            return
        }

        await this._accessibilityHandler?.beforeScenario(world)
        await this._insightsHandler?.beforeScenario(world)
        await this._setAnnotation(`Scenario: ${scenarioName}`)
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'afterScenario' })
    async afterScenario (world: ITestCaseHookParameter) {
        this._specsRan = true
        const status = world.result?.status.toLowerCase()
        if (status !== 'skipped') {
            this._scenariosThatRan.push(world.pickle.name || 'unknown pickle name')
        }

        if (status && this._failureStatuses.includes(status)) {
            const exception = (
                (world.result && world.result.message) ||
                (status === 'pending'
                    ? `Some steps/hooks are pending for scenario "${world.pickle.name}"`
                    : 'Unknown Error'
                )
            )

            // For Cucumber with ignoreHooksStatus, check if failure is due to test steps or hooks
            const ignoreHooksStatus = this._options.testObservabilityOptions?.ignoreHooksStatus === true
            if (ignoreHooksStatus && this._insightsHandler) {
                // Check if any test steps failed (excluding hook failures)
                const hasTestStepFailures = this._insightsHandler.hasTestStepFailures(world)
                if (hasTestStepFailures) {
                    // Test steps failed - this is a pure test failure, add to both arrays
                    this._failReasons.push(exception)
                    this._pureTestFailReasons.push(exception)
                }
                // If no test steps failed, this is likely a hook-only failure - don't add to main failure arrays
            } else {
                // Default behavior: treat all scenario failures as test failures
                this._failReasons.push(exception)
                this._pureTestFailReasons.push(exception)
            }
        }

        const cliFramework = this._cliCucumberFramework()
        if (cliFramework) {
            // hasStepFailures is read from the same step store this method's own
            // ignoreHooksStatus branch consults, so the o11y result and the session status cannot
            // disagree. percyModule.onAfterTest and accessibilityModule.onAfterTest observe the
            // TEST/POST raised here, which is why the legacy handlers are not also called.
            await cliFramework.trackEvent(TestFrameworkState.TEST, HookState.POST, {
                world,
                test: this._cucumberTestView(world),
                suiteTitle: this._suiteTitle,
                result: this._cucumberTestResult(world),
                ignoreHooksStatus: this._options.testObservabilityOptions?.ignoreHooksStatus === true,
                hasStepFailures: this._insightsHandler ? this._insightsHandler.hasTestStepFailures(world) : true,
                preferScenarioName: this._options.preferScenarioName === true,
            })
            return
        }

        // cliFramework being null subsumes the old !isRunning() guard on the Percy call: the CLI
        // branch returns above, so percyModule.onAfterTest and this teardown never both run. The
        // guard also skipped Percy when the binary ran but resolved a non-cucumber framework, which
        // raises no TEST/POST either — so the teardown was lost rather than duplicated.
        await this._accessibilityHandler?.afterScenario(world)
        await this._insightsHandler?.afterScenario(world)
        await this._percyHandler?.afterScenario()
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'beforeStep' })
    async beforeStep (step: Frameworks.PickleStep, scenario: Pickle) {
        // NOT CLI-guarded, unlike the scenario hooks: beforeStep/afterStep emit nothing, they only
        // build the step list that afterScenario reads back via hasTestStepFailures() to separate
        // step failures from hook failures. That read is not CLI-gated and feeds the process exit
        // code, so guarding these would make every step failure invisible under ignoreHooksStatus.
        await this._insightsHandler?.beforeStep(step, scenario)
        this._cliCucumberFramework()?.onStepStart(step)
        await this._setAnnotation(`Step: ${step.keyword}${step.text}`)
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'afterStep' })
    async afterStep (step: Frameworks.PickleStep, scenario: Pickle, result: Frameworks.PickleResult) {
        await this._insightsHandler?.afterStep(step, scenario, result)
        this._cliCucumberFramework()?.onStepEnd(step, result)
    }

    async _reportDriverInitFailure() {
        if (this._driverInitFailureReported) {
            return
        }
        this._driverInitFailureReported = true
        try {
            const { hostname, connectionRetryTimeout, connectionRetryCount } = this._config
            await sendDriverInitFailure({
                userName: this._config.user,
                accessKey: this._config.key,
                framework: this._config.framework,
                errorMessage: `WebdriverIO session could not be created (hostname=${hostname}, connectionRetryTimeout=${connectionRetryTimeout}ms, connectionRetryCount=${connectionRetryCount})`
            })
        } catch (err) {
            BStackLogger.debug(`Exception reporting driver init failure: ${util.format(err)}`)
        }
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.EVENTS.SDK_HOOK, { hookType: 'onReload' })
    async onReload(oldSessionId: string, newSessionId: string) {
        if (!this._browser) {
            return Promise.resolve()
        }

        const { setSessionName, setSessionStatus } = this._options
        const ignoreHooksStatus = this._options.testObservabilityOptions?.ignoreHooksStatus === true

        let sessionStatus: string
        let failureReason: string | undefined

        if (ignoreHooksStatus) {
            // Only consider pure test failures, ignore hook failures
            const hasPureTestFailures = this._pureTestFailReasons.length > 0
            sessionStatus = hasPureTestFailures ? 'failed' : 'passed'
            failureReason = hasPureTestFailures ? this._pureTestFailReasons.join('\n') : undefined
        } else {
            // Default behavior: consider all failures including hooks
            const hasReasons = this._failReasons.length > 0
            sessionStatus = hasReasons ? 'failed' : 'passed'
            failureReason = hasReasons ? this._failReasons.join('\n') : undefined
        }

        if (!this._browser.isMultiremote) {
            BStackLogger.info(`Update (reloaded) job with sessionId ${oldSessionId}, ${sessionStatus}`)
        } else {
            const browserName = (this._browser as any as WebdriverIO.MultiRemoteBrowser).instances.filter(
                (browserName: string) => this._browser && (this._browser as any as WebdriverIO.MultiRemoteBrowser).getInstance(browserName).sessionId === newSessionId)[0]
            BStackLogger.info(`Update (reloaded) multiremote job for browser "${browserName}" and sessionId ${oldSessionId}, ${sessionStatus}`)
        }

        if (BrowserstackCLI.getInstance().isRunning()) {
            const instance = AutomationFramework.getTrackedInstance() as AutomationFrameworkInstance
            if (instance) {
                AutomationFramework.setState(instance, AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID, newSessionId)
            }
        }

        if (setSessionStatus) {
            await this._update(oldSessionId, {
                status: sessionStatus,
                ...(setSessionName ? { name: this._fullTitle } : {}),
                ...(failureReason ? { reason: failureReason } : {})
            })
        }

        BStackLogger.warn(`Session Reloaded: Old Session Id: ${oldSessionId}, New Session Id: ${newSessionId}`)
        await this._insightsHandler?.sendCBTInfo()

        this._scenariosThatRan = []
        delete this._fullTitle
        delete this._suiteFile
        this._failReasons = []
        this._hookFailReasons = []
        this._pureTestFailReasons = []
        await this._printSessionURL()
    }
    _isAppAutomate(): boolean {
        // `skipAppOverride: true` is an App Automate run where the app cap may be supplied by the
        // user via the `appium:app` driver capability rather than an SDK-injected one. This worker-local
        // check has no access to BrowserStackConfig, so honor the option directly — otherwise the
        // session mis-routes to the Automate endpoint and a11y/insights misclassify.
        if (isTrue(this._options.skipAppOverride)) {
            return true
        }
        const browserDesiredCapabilities = (this._browser?.capabilities ?? {}) as Capabilities.DesiredCapabilities
        const desiredCapabilities = (this._caps ?? {})  as Capabilities.DesiredCapabilities
        return !!browserDesiredCapabilities['appium:app'] || !!desiredCapabilities['appium:app'] || !!(( desiredCapabilities as any)['appium:options']?.app)
    }

    _updateJob (requestBody: any) {
        return this._multiRemoteAction((sessionId: string, browserName: string) => {
            BStackLogger.info(browserName
                ? `Update multiremote job for browser "${browserName}" and sessionId ${sessionId}`
                : `Update job with sessionId ${sessionId}`
            )
            return this._update(sessionId, requestBody)
        })
    }

    _multiRemoteAction (action: MultiRemoteAction) {
        if (!this._browser) {
            return Promise.resolve()
        }

        if (!this._browser.isMultiremote) {
            return action(this._browser.sessionId)
        }

        const multiremotebrowser = this._browser as any as WebdriverIO.MultiRemoteBrowser
        return Promise.all(multiremotebrowser.instances
            .filter((browserName: string) => {
                const cap = getBrowserCapabilities(multiremotebrowser, (this._caps as Capabilities.MultiRemoteCapabilities), browserName)
                return isBrowserstackCapability(cap)
            })
            .map((browserName: string) => (
                action(multiremotebrowser.getInstance(browserName).sessionId, browserName)
            ))
        )
    }

    _update(sessionId: string, requestBody: any) {
        if (!isBrowserstackSession(this._browser)) {
            return Promise.resolve()
        }
        const sessionUrl = `${this._sessionBaseUrl}/${sessionId}.json`
        BStackLogger.debug(`Updating Browserstack session at ${sessionUrl} with request body: `, requestBody)
        // SDK-6948: an HTTP error reply (e.g. 401/404 from a named staging env's session REST host)
        // must not fail the calling hook. got rejects on non-2xx; main/v9 uses fetch, which resolves,
        // so only HTTP-status errors are swallowed here and network errors still propagate.
        const onHttpError = (err: { response?: { statusCode?: number } }) => {
            if (!err?.response) {
                throw err
            }
            BStackLogger.debug(`Could not update Browserstack session (${err.response.statusCode}) at ${sessionUrl}`)
        }
        if (this._turboScale) {
            return got.patch(sessionUrl, {
                json: requestBody,
                username: this._config.user,
                password: this._config.key
            }).catch(onHttpError)
        }
        return got.put(sessionUrl, {
            json: requestBody,
            username: this._config.user,
            password: this._config.key
        }).catch(onHttpError)
    }

    @PerformanceTester.Measure(PERFORMANCE_SDK_EVENTS.AUTOMATE_EVENTS.PRINT_BUILDLINK)
    async _printSessionURL() {
        if (!this._browser || !isBrowserstackSession(this._browser)) {
            return Promise.resolve()
        }
        await this._multiRemoteAction(async (sessionId, browserName) => {
            const sessionUrl = `${this._sessionBaseUrl}/${sessionId}.json`
            BStackLogger.debug(`Requesting Browserstack session URL at ${sessionUrl}`)

            let browserUrl
            const reqOpts: OptionsOfJSONResponseBody = {
                username: this._config.user,
                password: this._config.key,
                responseType: 'json'
            }

            try {
                if (this._turboScale) {
                    const response = await got<TurboScaleSessionResponse>(sessionUrl, reqOpts)
                    browserUrl = response.body.url
                } else {
                    const response = await got<SessionResponse>(sessionUrl, reqOpts)
                    const session = response.body?.automation_session
                    if (!session) {
                        BStackLogger.debug(`Could not fetch Browserstack session URL (${response.statusCode}) at ${sessionUrl}`)
                        return
                    }
                    browserUrl = session.browser_url
                }
            } catch (err) {
                // SDK-6948: on a named staging env the session REST host may not serve this session
                // (e.g. classic non-CLI flow). Printing the link is informational, so don't fail the hook.
                const status = (err as { response?: { statusCode?: number } })?.response?.statusCode ?? (err as Error)?.message
                BStackLogger.debug(`Could not fetch Browserstack session URL (${status}) at ${sessionUrl}`)
                return
            }

            if (!this._browser) {
                return
            }

            const capabilities = getBrowserCapabilities(this._browser, this._caps, browserName)
            const browserString = getBrowserDescription(capabilities)
            BStackLogger.info(`${browserString} session: ${browserUrl}`)
        })
    }

    /** The file the CLI mocha framework gives root-level hooks, which mocha leaves without one. */
    private _setCliSuiteFile(file?: string) {
        const cli = BrowserstackCLI.getInstance()
        const cliFramework = cli.isRunning() ? cli.getTestFramework() : null
        if (!file || !(cliFramework instanceof WdioMochaTestFramework)) {
            return
        }
        try {
            // a runner spec is a file URL; MochaAdapter converts it the same way for suite.file
            cliFramework.setSuiteFile(file.startsWith('file://') ? fileURLToPath(file) : file)
        } catch (err) {
            BStackLogger.debug(`Could not resolve the suite file from ${file}: ${err}`)
        }
    }

    /** jasmine-core 5.10 dropped the `Spec.prototype.execute` hook jasmine-framework v8 reads the running spec from; a reporter still sees it. */
    private _trackJasmineSpecs() {
        if (this._jasmineSpecTrackerRegistered) {
            return
        }
        try {
            const env = (globalThis as { jasmine?: { getEnv?: () => { addReporter?: (reporter: object) => void } } }).jasmine?.getEnv?.()
            env?.addReporter?.({
                specStarted: (result: { fullName?: string, description?: string }) => {
                    this._jasmineCurrentSpec = result
                },
                specDone: () => {
                    this._jasmineCurrentSpec = undefined
                }
            })
            this._jasmineSpecTrackerRegistered = Boolean(env?.addReporter)
        } catch (err) {
            BStackLogger.debug(`Could not register the Jasmine spec tracker: ${util.format(err)}`)
        }
    }

    private async _setSessionName(suiteTitle: string | undefined, test?: Frameworks.Test) {
        if (!this._options.setSessionName || !suiteTitle) {
            return
        }

        let name = suiteTitle
        if (this._options.sessionNameFormat) {
            name = this._options.sessionNameFormat(
                this._config,
                this._caps,
                suiteTitle,
                test?.title
            )
        } else if (test && !test.fullName && this._config.framework !== 'jasmine') {
            // Mocha
            const pre = this._options.sessionNamePrependTopLevelSuiteTitle ? `${suiteTitle} - ` : ''
            const post = !this._options.sessionNameOmitTestTitle ? ` - ${test.title}` : ''
            name = `${pre}${test.parent}${post}`
        } else if (this._config.framework === 'jasmine') {
            // A `sessionName` capability wins; otherwise name after the suite, never the top-level placeholder
            const capSessionName = (this._caps as any)?.['bstack:options']?.sessionName
            if (capSessionName) {
                name = capSessionName
            } else if (suiteTitle === JASMINE_TOP_LEVEL_SUITE) {
                return
            }
        }

        if (!BrowserstackCLI.getInstance().isRunning()) {
            this._percyHandler?._setSessionName(name)
        }

        if (name !== this._fullTitle) {
            this._fullTitle = name
            await this._updateJob({ name })
        }
    }

    private _setAnnotation(data: string) {
        return this._executeCommand('annotate', { data, level: 'info' })
    }

    private async _executeCommand<T = any>(
        action: string,
        args?: object,
    ) {
        if (!this._browser || !isBrowserstackSession(this._browser)) {
            return Promise.resolve()
        }

        const cmd = { action, ...(args ? { arguments: args } : {}) }
        const script = `browserstack_executor: ${JSON.stringify(cmd)}`

        if (this._browser.isMultiremote) {
            const multiRemoteBrowser = this._browser as any as WebdriverIO.MultiRemoteBrowser
            return Promise.all(Object.keys(this._caps).map(async (browserName) => {
                const browser = multiRemoteBrowser.getInstance(browserName)
                return (await browser.execute<T, []>(script))
            }))
        }

        return (await this._browser.execute<T, []>(script))
    }

    private saveWorkerData() {
        saveWorkerData({
            usageStats: UsageStats.getInstance().getDataToSave()
        })
    }
}
