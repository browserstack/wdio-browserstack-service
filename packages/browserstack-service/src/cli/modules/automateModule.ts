import BaseModule from './baseModule.js'
import { BrowserstackCLI } from '../index.js'
import { BStackLogger } from '../cliLogger.js'
import TestFramework from '../frameworks/testFramework.js'
import { TestFrameworkState } from '../states/testFrameworkState.js'
import { HookState } from '../states/hookState.js'
import type { Frameworks, Options } from '@wdio/types'
import AutomationFramework from '../frameworks/automationFramework.js'
import { AutomationFrameworkConstants } from '../frameworks/constants/automationFrameworkConstants.js'
import { isBrowserstackSession, isTrue } from '../../util.js'
import type TestFrameworkInstance from '../instances/testFrameworkInstance.js'
import { TestFrameworkConstants } from '../frameworks/constants/testFrameworkConstants.js'
import PerformanceTester from '../../instrumentation/performance/performance-tester.js'
import * as PERFORMANCE_SDK_EVENTS from '../../instrumentation/performance/constants.js'
import APIUtils from '../apiUtils.js'
import { AutomationFrameworkState } from '../states/automationFrameworkState.js'
import { _fetch as fetch } from '../../fetchWrapper.js'

import util from 'node:util'

interface TestResult {
    testName: string
    status: 'passed' | 'failed'
    reason?: string
}

/** What legacy `service.after()` computed the jasmine session verdict from, as the service tracked it. */
interface SessionVerdictInputs {
    result: number
    specsRan: boolean
    failReasons: string[]
    pureTestFailReasons: string[]
    hookFailReasons: string[]
}

interface SessionVerdict {
    status: 'passed' | 'failed'
    reason?: string
}

interface SessionData {
    lastTestName: string
    appliedName?: string // last name successfully PUT for this session, for de-duping
    testResults: Map<string, TestResult> // testName -> TestResult
    scenariosRan: number // non-skipped cucumber scenarios, for preferScenarioName
    hookFailures?: TestResult[] // failed mocha hooks; folded into the verdict in onAfterExecute
    ignoreHooksStatus?: boolean
    lastScenarioName?: string
    preferScenarioName?: boolean
}

export default class AutomateModule extends BaseModule {

    logger = BStackLogger
    browserStackConfig: Options.Testrunner
    private sessionMap: Map<string, SessionData> = new Map()
    // Worker-scoped like legacy `_specsRan`: never reset across reloadSession
    private mochaTestsRan = 0

    static readonly MODULE_NAME = 'AutomateModule'
    /**
     * Create a new AutomateModule
     */
    constructor(browserStackConfig: Options.Testrunner) {
        super()
        this.browserStackConfig = browserStackConfig
        this.logger.info('AutomateModule: Initializing Automate Module')
        TestFramework.registerObserver(TestFrameworkState.TEST, HookState.PRE, this.onBeforeTest.bind(this))
        TestFramework.registerObserver(TestFrameworkState.TEST, HookState.POST, this.onAfterTest.bind(this))
        TestFramework.registerObserver(AutomationFrameworkState.EXECUTE, HookState.POST, this.onAfterExecute.bind(this))
        // Build-level hooks carry no scenario result, so they reach the session verdict only
        // through their own state. See onBuildLevelHookEnd — cucumber-gated inside the handler.
        TestFramework.registerObserver(TestFrameworkState.BEFORE_ALL, HookState.POST, this.onBuildLevelHookEnd.bind(this, 'BEFORE_ALL'))
        TestFramework.registerObserver(TestFrameworkState.AFTER_ALL, HookState.POST, this.onBuildLevelHookEnd.bind(this, 'AFTER_ALL'))
        for (const hookKey of ['BEFORE_ALL', 'AFTER_ALL', 'BEFORE_EACH', 'AFTER_EACH'] as const) {
            TestFramework.registerObserver(TestFrameworkState[hookKey], HookState.POST, this.onMochaHookEnd.bind(this, hookKey))
        }
    }

    getModuleName(): string {
        return AutomateModule.MODULE_NAME
    }

    async onBeforeTest(args: Record<string, unknown>) {
        this.logger.info('onbeforeTest: inside automate module before test hook!')
        const instace = args.instance as TestFrameworkInstance
        const autoInstance = AutomationFramework.getTrackedInstance()
        const sessionId = AutomationFramework.getState(autoInstance, AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID)
        const browser = AutomationFramework.getDriver(autoInstance) as WebdriverIO.Browser
        const test = args.test as Frameworks.Test
        const testTitle = test.title as string
        const suiteTitle = args.suiteTitle as string
        const testContextOptions = this.config.testContextOptions as TestContextOptions

        if (!isBrowserstackSession(browser)) {
            return
        }

        // Legacy annotated from service.beforeTest, which never runs for cucumber or a skipped test
        if (!this.isCucumberInstance(instace) && args.skipReport !== true) {
            await this.annotate(browser, `Test: ${test.fullName ?? test.title}`)
        }

        // `setSessionName: false` suppresses the NAME, not the registration. The session still has
        // to enter sessionMap or onAfterExecute has nothing to status-mark, and legacy marks it
        // either way — its `after()` status block gates on setSessionStatus alone. Registering with
        // an empty lastTestName is safe: flushSessionName early-returns both on the flag and on an
        // empty name, so no name can be sent from here.
        if (testContextOptions.skipSessionName) {
            this.logger.info('Skipping session name update as per configuration')
            if (sessionId && !this.sessionMap.has(sessionId)) {
                this.sessionMap.set(sessionId, { lastTestName: '', testResults: new Map(), scenariosRan: 0 })
            }
            return
        }

        let name = suiteTitle
        const sessionNameFormat = this.sessionNameFormatFor(instace, testContextOptions)
        if (sessionNameFormat) {
            const caps = AutomationFramework.getState(autoInstance, AutomationFrameworkConstants.KEY_CAPABILITIES)
            name = sessionNameFormat(
                this.browserStackConfig,
                caps,
                suiteTitle,
                testTitle
            )
        } else if (test && !test.fullName) {
            // Mocha
            const pre = testContextOptions.sessionNamePrependTopLevelSuiteTitle ? `${suiteTitle} - ` : ''
            const post = !testContextOptions.sessionNameOmitTestTitle ? ` - ${testTitle}` : ''
            name = `${pre}${test.parent}${post}`
        }

        const existingSession = this.sessionMap.get(sessionId)
        if (!existingSession) {
            this.sessionMap.set(sessionId, {
                lastTestName: name,
                testResults: new Map(),
                scenariosRan: 0
            })
        } else {
            existingSession.lastTestName = name
            this.sessionMap.set(sessionId, existingSession)
        }

        TestFramework.setState(instace, TestFrameworkConstants.KEY_AUTOMATE_SESSION_NAME, name)

        // SDK-7270: name the session NOW, while it is still the live session, instead of
        // relying solely on the onAfterExecute sweep at worker teardown. Sessions are closed
        // as soon as the suite reloads them (`browser.reloadSession()` per test), and a worker
        // that never reaches `after()` — interrupted run, hard exit, crash — never fires
        // onAfterExecute at all, leaving every session on the creation-time `sessionName`
        // capability. Restores the pre-9.27 behaviour, where the rename was issued per test.
        await this.flushSessionName(sessionId)
    }

    /**
     * PUT the session's current name if it has not already been applied.
     * De-duped via `appliedName` so the onAfterExecute sweep does not re-send it.
     */
    private async flushSessionName(sessionId: string): Promise<void> {
        const testContextOptions = this.config.testContextOptions as TestContextOptions
        if (testContextOptions.skipSessionName) {
            return
        }

        if (!sessionId) {
            return
        }

        const sessionData = this.sessionMap.get(sessionId)
        if (!sessionData || !sessionData.lastTestName || sessionData.appliedName === sessionData.lastTestName) {
            return
        }

        const name = sessionData.lastTestName
        await this.markSessionName(sessionId, name, {
            user: this.config.userName as string,
            key: this.config.accessKey as string
        })
        sessionData.appliedName = name
        this.sessionMap.set(sessionId, sessionData)
    }

    async onAfterTest(args: Record<string, unknown>) {
        this.logger.debug('onAfterTest: inside automate module after test hook!')
        const instace = args.instance as TestFrameworkInstance
        const { error, passed, skipped } = args.result as { error: Error | null, passed: boolean, skipped?: boolean }
        const _failReasons: string[] = []

        if (!passed && !skipped) {
            _failReasons.push((error && error.message) || 'Unknown Error')
        }

        const status = passed || skipped ? 'passed' : 'failed'
        const reason = _failReasons.length > 0 ? _failReasons.join('\n') : undefined

        const autoInstance = AutomationFramework.getTrackedInstance()
        const sessionId = AutomationFramework.getState(autoInstance, AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID)
        const browser = AutomationFramework.getDriver(autoInstance) as WebdriverIO.Browser
        const test = args.test as Frameworks.Test
        const testTitle = test.title as string
        const suiteTitle = args.suiteTitle as string
        const testContextOptions = this.config.testContextOptions as TestContextOptions

        if (!isBrowserstackSession(browser)) {
            this.logger.info('Skipping session status update as per configuration')
            return
        }

        let name = suiteTitle
        const sessionNameFormat = this.sessionNameFormatFor(instace, testContextOptions)
        if (sessionNameFormat) {
            const caps = AutomationFramework.getState(autoInstance, AutomationFrameworkConstants.KEY_CAPABILITIES)
            name = sessionNameFormat(
                this.browserStackConfig,
                caps,
                suiteTitle,
                testTitle
            )
        } else if (test && !test.fullName) {
            // Mocha
            const pre = testContextOptions.sessionNamePrependTopLevelSuiteTitle ? `${suiteTitle} - ` : ''
            const post = !testContextOptions.sessionNameOmitTestTitle ? ` - ${testTitle}` : ''
            name = `${pre}${test.parent}${post}`
        }

        // SDK-7270 (residual): the session can be REPLACED mid-test. @wdio/mocha-framework binds
        // beforeTest to the test function itself (wrapGlobalTestMethod), so onBeforeTest is the one
        // and only per-test naming opportunity and it has already passed by the time the test body
        // calls browser.reloadSession(). The replacement session is therefore never registered in
        // sessionMap and keeps its creation-time `sessionName` capability. (A reload in a beforeEach
        // hook is fine — that runs before beforeTest.) Re-resolve the live session id here
        // (service.onReload has already pointed KEY_FRAMEWORK_SESSION_ID at it) and adopt it while
        // it is still open.
        //
        // Registration is independent of both opt-outs: `setSessionStatus: false` must still get the
        // name repair, and `setSessionName: false` must still be status-marked. The name is what the
        // flag suppresses, so a skipped-name session registers with an empty lastTestName.
        if (sessionId && !this.sessionMap.has(sessionId)) {
            const repairName = testContextOptions.skipSessionName ? '' : name
            this.sessionMap.set(sessionId, { lastTestName: repairName, testResults: new Map(), scenariosRan: 0 })
        }
        // No-op for the steady state: when no mid-test reload happened, onBeforeTest already
        // applied this exact name and `appliedName` de-dupes it away — no extra API call.
        await this.flushSessionName(sessionId)

        // Scenario bookkeeping feeds the session NAME, not its status, so it sits above the status
        // opt-out: `setSessionStatus: false` must still get the preferScenarioName rename.
        const isCucumber = this.isCucumberInstance(instace)
        if (!skipped && this.isMochaInstance(instace)) {
            this.mochaTestsRan++
        }
        if (!skipped && isCucumber) {
            const nameData = this.sessionMap.get(sessionId)
            if (nameData) {
                nameData.scenariosRan++
                nameData.lastScenarioName = testTitle
                nameData.preferScenarioName = isTrue(args.preferScenarioName)
            }
        }

        if (testContextOptions.skipSessionStatus) {
            this.logger.info('Skipping session status update as per configuration')
            return
        }

        const testResult: TestResult = {
            testName: name,
            status: status,
            reason: reason
        }

        const sessionData = this.sessionMap.get(sessionId)
        if (sessionData) {
            // Cucumber keys on the scenario's own uuid. The session NAME is the Feature title,
            // shared by every scenario; `fullName` is the raw pickle name, shared by every Examples
            // row of an outline whose title carries no placeholder. Either collapses rows
            // last-write-wins, so one failing row followed by a passing one reports it passed.
            const scenarioUuid = isCucumber
                ? TestFramework.getState(instace, TestFrameworkConstants.KEY_TEST_UUID)
                : undefined
            const resultKey = scenarioUuid
                ? String(scenarioUuid)
                : ((test && test.fullName) ? String(test.fullName) : name)
            sessionData.testResults.set(resultKey, testResult)
            this.sessionMap.set(sessionId, sessionData)
        }

        TestFramework.setState(instace, TestFrameworkConstants.KEY_AUTOMATE_SESSION_STATUS, status)
        TestFramework.setState(instace, TestFrameworkConstants.KEY_AUTOMATE_SESSION_REASON, reason)
    }

    /**
     * A `BeforeAll` / `AfterAll` failure produces no scenario result, so it can never enter the
     * per-test `testResults` map that onAfterExecute aggregates — a run whose BeforeAll blew up
     * reports its session as PASSED. Legacy pushed the hook error into `_failReasons` and
     * `after()` marked the session failed; that whole accumulation is gated
     * `setSessionStatus && !BrowserstackCLI.isRunning()`, so it is dead while the binary is up.
     *
     * Cucumber only — mocha hooks go through onMochaHookEnd.
     */
    async onBuildLevelHookEnd(hookKey: string, args: Record<string, unknown>) {
        try {
            const instance = (args?.instance as TestFrameworkInstance) || TestFramework.getTrackedInstance()
            if (!instance || !this.isCucumberInstance(instance)) {
                return
            }

            const result = args?.result as { passed?: boolean, error?: Error } | undefined
            if (!result || result.passed) {
                return
            }

            const testContextOptions = this.config.testContextOptions as TestContextOptions
            if (testContextOptions?.skipSessionStatus) {
                return
            }

            const autoInstance = AutomationFramework.getTrackedInstance()
            const sessionId = AutomationFramework.getState(autoInstance, AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID)
            if (!sessionId) {
                this.logger.debug(`onBuildLevelHookEnd: no session id resolved for ${hookKey}; nothing to mark`)
                return
            }

            const sessionData = this.sessionMap.get(sessionId)
            // Keyed on the absence of scenario results, never on the flag: legacy's
            // `ignoreHooksStatus && this._specsRan` arm needs BOTH, and with no scenario recorded it
            // falls through to marking `failed` regardless of the flag. The count is final here — a
            // `BeforeAll` failure aborts the run, and by `AfterAll` every scenario has been recorded.
            const specsRan = (sessionData?.testResults.size ?? 0) > 0
            if (specsRan && isTrue(args?.ignoreHooksStatus)) {
                this.logger.debug(`onBuildLevelHookEnd: ${hookKey} failed but ignoreHooksStatus is set; not failing the session`)
                return
            }

            if (!sessionData) {
                // A BeforeAll can fail before any scenario ran, so the session may not be
                // registered yet. `lastTestName` stays empty on purpose — flushSessionName
                // early-returns on it, so registering here cannot rename the session.
                this.sessionMap.set(sessionId, { lastTestName: '', testResults: new Map(), scenariosRan: 0 })
            }

            const name = this.resolveHookName(instance, hookKey)
            this.sessionMap.get(sessionId)!.testResults.set(name, {
                testName: name,
                status: 'failed',
                reason: (result.error && result.error.message) || 'Hook failed'
            })
            this.logger.info(`onBuildLevelHookEnd: recorded ${hookKey} failure against session ${sessionId}`)
        } catch (error) {
            this.logger.error(`Exception in automate onBuildLevelHookEnd: ${error}`)
        }
    }

    /**
     * The binary's config echo cannot carry a function, so `sessionNameFormat` arrives empty. Jasmine
     * takes it from the worker's own service options, as legacy did.
     */
    private sessionNameFormatFor(instance: TestFrameworkInstance, testContextOptions: TestContextOptions) {
        if (testContextOptions.sessionNameFormat) {
            return testContextOptions.sessionNameFormat
        }
        const frameworkName = String(TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_FRAMEWORK_NAME) || '')
        if (!frameworkName.toLowerCase().includes('jasmine')) {
            return undefined
        }
        const format = (BrowserstackCLI.getInstance().options as { sessionNameFormat?: unknown })?.sessionNameFormat
        return typeof format === 'function' ? format as TestContextOptions['sessionNameFormat'] : undefined
    }

    private async annotate(browser: WebdriverIO.Browser, data: string) {
        try {
            await browser.executeScript(`browserstack_executor: ${JSON.stringify({ action: 'annotate', arguments: { data, level: 'info' } })}`, [])
        } catch (error) {
            this.logger.error(`annotate: failed to annotate the session: ${util.format(error)}`)
        }
    }

    /**
     * A failed mocha hook produces no test result — the tests it aborts are reported skipped,
     * which counts as passed — so the session was marked PASSED even though the run failed.
     * Legacy fails the session on any hook error unless ignoreHooksStatus is set and a test ran;
     * `mochaTestsRan` is only final at teardown, so the verdict is decided in onAfterExecute.
     */
    async onMochaHookEnd(hookKey: string, args: Record<string, unknown>) {
        try {
            const instance = args.instance as TestFrameworkInstance
            if (!this.isMochaInstance(instance)) {
                return
            }

            const result = args.result as { passed?: boolean, skipped?: boolean, error?: Error } | undefined
            // this.skip() inside a hook is a deliberate skip, not a failure
            const skippedHook = result?.skipped || !!result?.error?.message?.includes('sync skip; aborting execution')
            if (!result || result.passed || skippedHook) {
                return
            }

            const testContextOptions = this.config.testContextOptions as TestContextOptions
            if (testContextOptions?.skipSessionStatus) {
                return
            }

            const autoInstance = AutomationFramework.getTrackedInstance()
            if (!isBrowserstackSession(AutomationFramework.getDriver(autoInstance) as WebdriverIO.Browser)) {
                return
            }
            const sessionId = AutomationFramework.getState(autoInstance, AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID)
            if (!sessionId) {
                this.logger.debug(`onMochaHookEnd: no session id resolved for ${hookKey}; nothing to mark`)
                return
            }

            if (!this.sessionMap.has(sessionId)) {
                // Empty lastTestName: flushSessionName early-returns on it, so this cannot rename.
                this.sessionMap.set(sessionId, { lastTestName: '', testResults: new Map(), scenariosRan: 0 })
            }
            const sessionData = this.sessionMap.get(sessionId)!
            const name = this.resolveHookName(instance, hookKey)
            sessionData.hookFailures = [...(sessionData.hookFailures ?? []), {
                testName: name,
                status: 'failed',
                reason: (result.error && result.error.message) || 'Hook failed'
            }]
            sessionData.ignoreHooksStatus = isTrue(args?.ignoreHooksStatus)
            this.logger.info(`onMochaHookEnd: recorded ${hookKey} failure against session ${sessionId}`)
        } catch (error) {
            this.logger.error(`Exception in automate onMochaHookEnd: ${error}`)
        }
    }

    private isMochaInstance(instance: TestFrameworkInstance): boolean {
        const frameworkName = String(TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_FRAMEWORK_NAME) || '')
        return frameworkName.toLowerCase().includes('mocha')
    }

    private isCucumberInstance(instance: TestFrameworkInstance): boolean {
        const frameworkName = String(TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_FRAMEWORK_NAME) || '')
        return frameworkName.toLowerCase().includes('cucumber')
    }

    /** The hook's reported name (`BEFORE_ALL for <feature>`), so the session reason names the hook. */
    private resolveHookName(instance: TestFrameworkInstance, hookKey: string): string {
        try {
            const finished = TestFramework.getState(instance, TestFrameworkConstants.KEY_HOOKS_FINISHED) as Map<string, Record<string, unknown>[]> | undefined
            const hooks = finished?.get(hookKey)
            const hookName = hooks?.length ? hooks[hooks.length - 1][TestFrameworkConstants.KEY_HOOK_NAME] : undefined
            return (hookName as string) || hookKey
        } catch {
            return hookKey
        }
    }

    async onAfterExecute(args: { sessionVerdictInputs?: SessionVerdictInputs } = {}) {
        this.logger.debug('onAfterExecute: inside automate module after execute hook!')

        const userName = this.config.userName as string
        const accessKey = this.config.accessKey as string
        const testContextOptions = this.config.testContextOptions as TestContextOptions

        if (args?.sessionVerdictInputs) {
            // The binary's config echo carries `testObservabilityOptions` empty, so read the worker's own service options
            const serviceOptions = BrowserstackCLI.getInstance().options as { testObservabilityOptions?: { ignoreHooksStatus?: boolean } }
            const ignoreHooksStatus = serviceOptions?.testObservabilityOptions?.ignoreHooksStatus === true
            await this.markJasmineSession(this.liveSessionId(), this.jasmineVerdict(args.sessionVerdictInputs, ignoreHooksStatus))
            this.sessionMap.clear()
            return
        }

        for (const [sessionId, sessionData] of this.sessionMap.entries()) {
            try {
                const failedTests = Array.from(sessionData.testResults.values()).filter(test => test.status === 'failed')
                // Legacy's `ignoreHooksStatus && _specsRan` arm: hook errors are ignored only once a
                // test actually ran in this worker; a run where every test was aborted still fails.
                if (sessionData.hookFailures?.length && !(sessionData.ignoreHooksStatus && this.mochaTestsRan > 0)) {
                    failedTests.push(...sessionData.hookFailures)
                }
                const hasFailures = failedTests.length > 0
                const sessionStatus = hasFailures ? 'failed' : 'passed'

                let failureReason: string | undefined
                if (hasFailures) {
                    if (failedTests.length === 1) {
                        failureReason = failedTests[0].reason || 'Test failed'
                    } else {
                        const reasonLines = failedTests.map(test =>
                            `${test.testName}: ${test.reason || 'Unknown Error'}`
                        )
                        failureReason = reasonLines.join(',\n')
                    }
                }

                // preferScenarioName: cucumber names the session after the FEATURE, but when
                // exactly one non-skipped scenario ran the user can ask for that scenario's name
                // instead. Only decidable here — "exactly one" is not knowable while tests are
                // still arriving. `skipSessionName` still wins, inside flushSessionName.
                if (sessionData.preferScenarioName && sessionData.scenariosRan === 1 && sessionData.lastScenarioName) {
                    sessionData.lastTestName = sessionData.lastScenarioName
                    this.sessionMap.set(sessionId, sessionData)
                }

                // Final sweep — a no-op for sessions already named per-test in onBeforeTest.
                await this.flushSessionName(sessionId)

                if (!testContextOptions.skipSessionStatus) {
                    await this.markSessionStatus(sessionId, sessionStatus, failureReason, { user: userName, key: accessKey })
                }
            } catch (error) {
                this.logger.error(`Failed to process session ${sessionId}: ${error}`)
            }
        }

        this.sessionMap.clear()
    }

    private liveSessionId(): string {
        const autoInstance = AutomationFramework.getTrackedInstance()
        return autoInstance ? String(AutomationFramework.getState(autoInstance, AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID) || '') : ''
    }

    /**
     * Legacy `service.after()`'s session status: passed only when the runner reported no failed spec, a spec
     * ran, and no test or hook failed, with `ignoreHooksStatus` handled as coded there.
     */
    private jasmineVerdict(inputs: SessionVerdictInputs, ignoreHooksStatus: boolean): SessionVerdict {
        const { result, specsRan, failReasons, pureTestFailReasons, hookFailReasons } = inputs
        const joined = (reasons: string[]) => reasons.length > 0 ? reasons.join('\n') : undefined

        if (result === 0 && specsRan) {
            const reasons = ignoreHooksStatus ? pureTestFailReasons : failReasons
            return reasons.length > 0 ? { status: 'failed', reason: joined(reasons) } : { status: 'passed' }
        }
        if (ignoreHooksStatus && specsRan) {
            const hasOnlyHookFailures = failReasons.length === 0 && hookFailReasons.length > 0
            if (hasOnlyHookFailures && pureTestFailReasons.length === 0) {
                return { status: 'passed' }
            }
            return { status: 'failed', reason: joined(pureTestFailReasons) }
        }
        return {
            status: 'failed',
            reason: ignoreHooksStatus && pureTestFailReasons.length > 0 ? joined(pureTestFailReasons) : joined(failReasons),
        }
    }

    /**
     * Jasmine: legacy `service.after()` marked only the live session, with the worker's status, the last
     * name and the test and hook failure reasons. A session nothing registered (a beforeAll failed before
     * any spec ran) is still marked; a reloaded one keeps the mark `onReload` already sent.
     */
    private async markJasmineSession(liveSessionId: string, verdict: SessionVerdict) {
        const testContextOptions = this.config.testContextOptions as TestContextOptions
        if (!liveSessionId || testContextOptions.skipSessionStatus) {
            return
        }
        const registered = this.sessionMap.get(liveSessionId)
        if (!registered && !isBrowserstackSession(AutomationFramework.getDriver(AutomationFramework.getTrackedInstance()) as WebdriverIO.Browser)) {
            return
        }
        const name = testContextOptions.skipSessionName ? undefined : registered?.lastTestName || undefined
        try {
            await this.markSessionStatus(liveSessionId, verdict.status, verdict.reason, { user: this.config.userName as string, key: this.config.accessKey as string }, name)
        } catch (error) {
            this.logger.error(`Failed to process session ${liveSessionId}: ${error}`)
        }
    }

    // An App Automate session is identified by the service-level app / skipAppOverride flag,
    // OR an app supplied only via the appium:app / appium:options.app capability — which the
    // service-level config (this.config) does not carry. Mirrors accessibilityModule.isAppAutomateSession.
    private isAppAutomate(): boolean {
        if (this.config.app || isTrue(this.config.skipAppOverride)) {
            return true
        }
        return this.hasAppCapInFrameworkState()
    }

    // The binary echoes the parsed `turboScale` flag back on the session config; the env var is
    // written unconditionally by the service constructor in this same worker process, so it stands
    // in when a config shape predates the flag.
    private isTurboScale(): boolean {
        return isTrue(this.config.turboScale) || isTrue(process.env.BROWSERSTACK_TURBOSCALE_INTERNAL)
    }

    /**
     * Resolve the REST endpoint a session marker must hit.
     *
     * Turboscale is not a variant of Automate here — it is a different API on a different path
     * with a different VERB (PATCH, not PUT). The legacy path expressed this through
     * `_sessionBaseUrl` + `_update()`, both gated `!BrowserstackCLI.isRunning()`, so neither
     * survives onto the CLI flow and nothing in the binary compensates.
     *
     * Precedence mirrors legacy's assignment order in `beforeSession()`: the turboscale base URL
     * is assigned AFTER the app-automate one, so a turboscale grid wins even with an app cap set.
     *
     * Single resolver for both markers deliberately: naming and status previously duplicated the
     * ternary, which is how the two can drift apart.
     */
    private resolveSessionApi(sessionId: string): { url: string, method: 'PUT' | 'PATCH', product: string } {
        if (this.isTurboScale()) {
            return {
                url: `${APIUtils.BROWSERSTACK_AUTOMATE_API_URL}/automate-turboscale/v1/sessions/${sessionId}.json`,
                method: 'PATCH',
                product: 'Automate TurboScale'
            }
        }
        if (this.isAppAutomate()) {
            return {
                url: `${APIUtils.BROWSERSTACK_AA_API_URL}/app-automate/sessions/${sessionId}.json`,
                method: 'PUT',
                product: 'App Automate'
            }
        }
        return {
            url: `${APIUtils.BROWSERSTACK_AUTOMATE_API_URL}/automate/sessions/${sessionId}.json`,
            method: 'PUT',
            product: 'Automate'
        }
    }

    async markSessionName(sessionId: string, sessionName: string, config: { user: string; key: string; }): Promise<void> {
        return await PerformanceTester.measureWrapper(
            PERFORMANCE_SDK_EVENTS.AUTOMATE_EVENTS.SESSION_NAME,
            async (sessionId: string, sessionName: string, config: { user: string; key: string; }) => {
                try {
                    const auth = Buffer.from(`${config.user}:${config.key}`).toString('base64')
                    const { url: sessionNameApiUrl, method, product } = this.resolveSessionApi(sessionId)
                    this.logger.info(`Marking session name for ${product}`)

                    const requestBody = {
                        name: sessionName
                    }

                    const options = {
                        method,
                        headers: {
                            Authorization: `Basic ${auth}`,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify(requestBody)
                    }

                    const response = await fetch(sessionNameApiUrl, options)
                    const responseData = await response.json()
                    this.logger.debug(`Session name updated: ${util.format(responseData)}. Done for sessionId ${sessionId}`)
                } catch (err) {
                    this.logger.error(`Failed to update session name on BrowserStack: ${err}`)
                }
            }
        )(sessionId, sessionName, config)
    }

    async markSessionStatus(sessionId: string, sessionStatus: 'passed' | 'failed', sessionErrorMessage: string | undefined, config: { user: string; key: string; }, sessionName?: string): Promise<void> {
        return await PerformanceTester.measureWrapper(
            PERFORMANCE_SDK_EVENTS.AUTOMATE_EVENTS.SESSION_STATUS,
            async (sessionId: string, sessionStatus: 'passed' | 'failed', sessionErrorMessage: string | undefined, config: { user: string; key: string; }, sessionName?: string) => {
                try {
                    const auth = Buffer.from(`${config.user}:${config.key}`).toString('base64')
                    const { url: sessionStatusApiUrl, method, product } = this.resolveSessionApi(sessionId)
                    this.logger.info(`Marking session status for ${product}`)

                    const body = {
                        status: sessionStatus,
                        ...(sessionName ? { name: sessionName } : {}),
                        ...(sessionErrorMessage ? { reason: sessionErrorMessage } : {})
                    }

                    const options = {
                        method,
                        headers: {
                            Authorization: `Basic ${auth}`,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify(body)
                    }

                    const response = await fetch(sessionStatusApiUrl, options)
                    const responseData = await response.json()
                    this.logger.debug(`Session status updated: ${util.format(responseData)}. Done for sessionId ${sessionId}`)
                } catch (err) {
                    this.logger.error(`Failed to update session status on BrowserStack: ${err}`)
                }
            }
        )(sessionId, sessionStatus, sessionErrorMessage, config, sessionName)
    }

}
