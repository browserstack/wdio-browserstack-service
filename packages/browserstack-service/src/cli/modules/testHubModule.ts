import util from 'node:util'
import BaseModule from './baseModule.js'
import { BStackLogger } from '../cliLogger.js'
import TestFramework from '../frameworks/testFramework.js'
import { TestFrameworkState } from '../states/testFrameworkState.js'
import { HookState } from '../states/hookState.js'
import { CLIUtils } from '../cliUtils.js'
import { TestFrameworkConstants } from '../frameworks/constants/testFrameworkConstants.js'
import { GrpcClient } from '../grpcClient.js'
import type TestFrameworkInstance from '../instances/testFrameworkInstance.js'
// eslint-disable-next-line camelcase
import type { LogCreatedEventRequest, LogCreatedEventRequest_LogEntry, TestFrameworkEventRequest, TestSessionEventRequest, AutomationSession } from '../../grpc/index.js'
import type { Frameworks } from '@wdio/types'
import WdioMochaTestFramework from '../frameworks/wdioMochaTestFramework.js'
import type AutomationFrameworkInstance from '../instances/automationFrameworkInstance.js'
import AutomationFramework from '../frameworks/automationFramework.js'
import { AutomationFrameworkConstants } from '../frameworks/constants/automationFrameworkConstants.js'
import TestMetadata from '../../metadata.js'

/**
 * TestHub Module for BrowserStack
 */
export default class TestHubModule extends BaseModule {

    logger = BStackLogger
    testhubConfig: unknown
    name: string
    static MODULE_NAME = 'TestHubModule'

    /**
     * Session reload linking: a test owns every session it ran on, and TRA stores each
     * CBTSessionCreated sent for it. `unsentSessionIds` holds sessions that were reloaded away
     * before any session event carried them (e.g. the worker's first session, replaced in a
     * `before` hook); they go out with the next session event.
     */
    private sentTestUuids: Set<string> = new Set()
    private sentSessionIds: Set<string> = new Set()
    private unsentSessionIds: string[] = []

    /**
     * Create a new TestHubModule
     */
    constructor(testhubConfig: unknown) {
        super()
        this.name = 'TestHubModule'
        this.testhubConfig = testhubConfig

        TestFramework.registerObserver(TestFrameworkState.TEST, HookState.PRE, this.onBeforeTest.bind(this))

        Object.values(TestFrameworkState).forEach(state => {
            Object.values(HookState).forEach(hook => {
                TestFramework.registerObserver(state, hook, this.onAllTestEvents.bind(this))
            })
        })
    }

    /**
     * Get the module name
     * @returns {string} The module name
     */
    getModuleName() {
        return TestHubModule.MODULE_NAME
    }

    private getCurrentTestRunUuid(instance: TestFrameworkInstance): string | undefined {
        return (TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_UUID) as string | undefined) || instance.getRef()
    }

    /**
     * Awaited, not fire-and-forget: sendTestSessionEvent re-throws after logging, and an
     * un-awaited rejection escapes as an unhandled rejection that no caller can contain — on
     * cucumber it surfaces inside the user's own Before hook via WDIO's hook domain and fails the
     * scenario. Awaiting hands the rejection to eventDispatcher's per-observer boundary.
     */
    async onBeforeTest(args: Record<string, unknown>) {
        this.logger.debug('onBeforeTest: Called after test hook from cli configured module!!!')
        const instance = args.instance as TestFrameworkInstance
        try {
            const testUuid = this.getCurrentTestRunUuid(instance)
            TestMetadata.setCurrentTestRunUuid(testUuid)
        } catch (error) {
            this.logger.debug(`onBeforeTest: failed to track current test-run uuid: ${util.format(error)}`)
        }

        const autoInstace = AutomationFramework.getTrackedInstance() as AutomationFrameworkInstance
        const instances = [autoInstace]
        args.autoInstance = instances
        await this.sendTestSessionEvent(args, this.withUnsentSessions(autoInstace))
    }

    /**
     * Called from service.onReload once KEY_FRAMEWORK_SESSION_ID points at the new session.
     * Once the tracked test's own session event has gone out, sends the new session for that
     * test, together with any session that was reloaded away before an event carried it. Before
     * that (a reload in a before-hook), the coming TEST/PRE carries them.
     */
    async onSessionReload(oldSessionId: string, newSessionId: string) {
        if (oldSessionId && !this.sentSessionIds.has(oldSessionId) && !this.unsentSessionIds.includes(oldSessionId)) {
            this.unsentSessionIds.push(oldSessionId)
        }

        const instance = TestFramework.getTrackedInstance() as TestFrameworkInstance | undefined
        const autoInstance = AutomationFramework.getTrackedInstance() as AutomationFrameworkInstance | undefined
        const testUuid = instance ? TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_UUID) as string | undefined : undefined
        if (!instance || !autoInstance || !testUuid || !newSessionId || !this.sentTestUuids.has(testUuid)) {
            return
        }

        try {
            await this.sendTestSessionEvent({ instance, autoInstance: [autoInstance] }, [...this.unsentSessionIds, newSessionId])
        } catch (error) {
            this.logger.debug(`onSessionReload: failed to send reloaded session for test ${testUuid}: ${util.format(error)}`)
        }
    }

    onAllTestEvents(args: Record<string, unknown>) {
        this.logger.debug('onAllTestEvents: Called after all test events from cli configured module!!!')
        const instance = args.instance as TestFrameworkInstance
        const testState = instance.getCurrentTestState()
        const hookState = instance.getCurrentHookState()
        const keyTestDeferred = TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_DEFERRED)
        if (testState === TestFrameworkState.LOG) {
            this.logger.debug(`onAllTestEvents: TestFrameworkState.LOG - ${testState}`)
            const logEntries = WdioMochaTestFramework.getLogEntries(instance, testState, hookState)
            if (logEntries && logEntries.length > 0) {
                args.logEntries = logEntries
                this.sendLogCreatedEvent(args)
                WdioMochaTestFramework.clearLogs(instance, testState, hookState)
                // Handle LOG state if needed
            }
        } else if (
            testState === TestFrameworkState.TEST &&
            hookState === HookState.POST &&
            !TestFramework.hasState(instance, TestFrameworkConstants.KEY_TEST_RESULT_AT)
        ) {
            this.logger.info('onAllTestEvents: dropping due to lack of results')
            TestFramework.setState(instance, TestFrameworkConstants.KEY_TEST_DEFERRED, true)
        } else if (
            keyTestDeferred &&
            testState === TestFrameworkState.LOG_REPORT &&
            hookState === HookState.POST &&
            TestFramework.hasState(instance, TestFrameworkConstants.KEY_TEST_RESULT_AT)
        ) {
            // Create a modified args object with updated test framework state
            instance.setCurrentTestState(TestFrameworkState.TEST)
            this.onAllTestEvents(args)
        }

        if (testState === TestFrameworkState.TEST && hookState === HookState.POST && args.holdFinishUntilHooksEnd === true && !args.releaseHeldFinish) {
            // The framework stamps ended_at once every TEST/POST observer has run (the a11y
            // pre-save scan and save among them) and then releases this send.
            let released = false
            args.releaseHeldFinish = async () => {
                if (released) {
                    return
                }
                released = true
                await this.sendTestFrameworkEvent(args)
                this.resetMetadataAfterFinish(instance)
            }
            return
        }

        if (testState === TestFrameworkState.TEST || CLIUtils.matchHookRegex(testState.toString().split('.')[1])) {
            this.sendTestFrameworkEvent(args)
        }

        if (testState === TestFrameworkState.TEST && hookState === HookState.POST) {
            this.resetMetadataAfterFinish(instance)
        }
    }

    private resetMetadataAfterFinish(instance: TestFrameworkInstance) {
        if (TestFramework.hasState(instance, TestFrameworkConstants.KEY_TEST_RESULT_AT)) {
            TestMetadata.reset()
        }
    }

    async sendTestFrameworkEvent(args: Record<string, unknown>) {
        try {
            const testArgs = args as { test: Frameworks.Test, instance: TestFrameworkInstance }
            const instance = testArgs.instance as TestFrameworkInstance
            const trackedContext = instance.getContext()
            const testData = instance.getAllData()
            const testFrameworkName = testData.get(TestFrameworkConstants.KEY_TEST_FRAMEWORK_NAME) || ''
            const testFrameworkVersion = testData.get(TestFrameworkConstants.KEY_TEST_FRAMEWORK_VERSION) || ''
            const startedAt = testData.get(TestFrameworkConstants.KEY_TEST_STARTED_AT) || ''
            const endedAt = testData.get(TestFrameworkConstants.KEY_TEST_ENDED_AT) || ''
            const testFrameworkState = instance.getCurrentTestState().toString().split('.')[1]
            const testHookState = instance.getCurrentHookState().toString().split('.')[1]

            this.logger.debug(`sendTestFrameworkEvent for testState: ${testFrameworkState} hookState: ${testHookState}`)
            const platformIndex = process.env.WDIO_WORKER_ID ? parseInt(process.env.WDIO_WORKER_ID.split('-')[0]) : 0
            const uuid =  TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_UUID) || instance.getRef()
            const testDataObj = Object.fromEntries(testData)
            if (!testDataObj.app_lcnc) {
                const appLcncMeta = TestMetadata.get(uuid as string)
                if (appLcncMeta && Object.keys(appLcncMeta).length > 0) {
                    testDataObj.app_lcnc = appLcncMeta
                }
            }
            // Nested values such as test_hooks_started/test_hooks_finished are JS Maps, which
            // JSON.stringify would serialise to `{}` and strip the hook data. Convert any Map to
            // a plain object so the binary receives populated hook maps.
            const eventJson = Buffer.from(JSON.stringify(testDataObj, (_key, value) => value instanceof Map ? Object.fromEntries(value) : value))
            const executionContext = { hash: trackedContext.getId(), threadId: trackedContext.getThreadId().toString(), processId: trackedContext.getProcessId().toString() }
            const payload: Omit<TestFrameworkEventRequest, 'binSessionId'> = {
                platformIndex,
                testFrameworkName,
                testFrameworkVersion,
                testFrameworkState,
                testHookState,
                startedAt,
                endedAt,
                uuid,
                eventJson,
                executionContext
            }
            this.logger.debug(`sendTestFrameworkEvent payload: ${JSON.stringify(payload)}`)
            await GrpcClient.getInstance().testFrameworkEvent(payload)
            this.logger.debug(`sendTestFrameworkEvent complete for testState: ${testFrameworkState} hookState: ${testHookState}`)
        } catch (error) {
            this.logger.error(`Error in sendTestFrameworkEvent: ${util.format(error)}`)
        }
    }

    /**
     * Send test session event to the service
     * @param args containing test session data
     */
    async sendTestSessionEvent(args: Record<string, unknown>, sessionIds?: string[]): Promise<void> {
        this.logger.debug('sendTestSessionEvent: Called')
        try {
            const instance = args.instance as TestFrameworkInstance
            const autoInstances = (args.autoInstance as AutomationFrameworkInstance[]) || []
            const trackedContext = instance.getContext()
            const testFWName = TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_FRAMEWORK_NAME) as string
            const testFWVersion = TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_FRAMEWORK_VERSION) as string
            const testState = instance.getCurrentTestState().toString().split('.')[1]
            const hookState = instance.getCurrentHookState().toString().split('.')[1]
            this.logger.debug('sendTestSessionEvent: setup')

            const executionContext = {
                threadId: trackedContext.getThreadId().toString(),
                processId: trackedContext.getProcessId().toString()
            }

            const payload: Omit<TestSessionEventRequest, 'binSessionId'> = {
                testFrameworkName: testFWName,
                testFrameworkVersion: testFWVersion,
                testFrameworkState: testState.toString(),
                testHookState: hookState.toString(),
                testUuid: TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_UUID).toString(),
                executionContext,
                automationSessions: [],
                platformIndex: process.env.WDIO_WORKER_ID ? parseInt(process.env.WDIO_WORKER_ID.split('-')[0]) : 0,
                capabilities: new Uint8Array()
            }

            // Try to get capabilities from the first driver
            try {
                if (autoInstances.length > 0) {
                    const driver = AutomationFramework.getDriver(autoInstances[0]) as WebdriverIO.Browser // RemoteWebDriver equivalent
                    const userCaps = JSON.stringify(driver.capabilities)
                    if (userCaps) {
                        payload.capabilities = new TextEncoder().encode(userCaps)
                    }
                }
            } catch (error) {
                this.logger.debug(`Error while getting capabilities from driver: ${error}`)
            }

            this.logger.debug(`sendTestSessionEvent: instance iteration ${JSON.stringify(autoInstances)}`)
            // Process automation instances
            for (const autoInstance of autoInstances) {
                const sessionProvider = AutomationFramework.getState(autoInstance, AutomationFrameworkConstants.KEY_IS_BROWSERSTACK_HUB) as boolean
                    ? 'browserstack'
                    : 'unknown_grid'

                // eslint-disable-next-line camelcase
                const automationSession: AutomationSession = {
                    provider: sessionProvider,
                    ref: autoInstance.getRef(),
                    hubUrl: this.config.hubUrl as string,
                    frameworkSessionId: AutomationFramework.getState(
                        autoInstance,
                        AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID,
                    ).toString(),
                    frameworkName: autoInstance.frameworkName,
                    frameworkVersion: autoInstance.frameworkVersion
                }
                this.logger.debug(`sendTestSessionEvent: automationSession: ${JSON.stringify(automationSession)}`)

                payload.platformIndex = process.env.WDIO_WORKER_ID ? parseInt(process.env.WDIO_WORKER_ID.split('-')[0]) : 0
                for (const frameworkSessionId of sessionIds?.length ? sessionIds : [automationSession.frameworkSessionId]) {
                    payload.automationSessions.push({ ...automationSession, frameworkSessionId })
                }
            }

            this.logger.debug(`sendTestSessionEvent payload: ${JSON.stringify(payload)}`)
            this.sentTestUuids.add(payload.testUuid)
            await GrpcClient.getInstance().testSessionEvent(payload)
            this.markSessionsSent(payload)
            this.logger.debug(`sendTestSessionEvent complete for testState: ${testState} hookState: ${hookState}`)
        } catch (error) {
            this.logger.error(`sendTestSessionEvent: Error sending grpc call: event=${JSON.stringify(args)}, error=${error}`)
            throw new Error(`Failed to send test session event: ${error}`)
        }
    }

    private withUnsentSessions(autoInstance?: AutomationFrameworkInstance): string[] | undefined {
        if (!this.unsentSessionIds.length) {
            return undefined
        }
        const currentSessionId = autoInstance
            ? AutomationFramework.getState(autoInstance, AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID)?.toString()
            : undefined
        return currentSessionId ? [...this.unsentSessionIds, currentSessionId] : [...this.unsentSessionIds]
    }

    private markSessionsSent(payload: Omit<TestSessionEventRequest, 'binSessionId'>) {
        for (const { frameworkSessionId } of payload.automationSessions) {
            if (frameworkSessionId) {
                this.sentSessionIds.add(frameworkSessionId)
            }
        }
        this.unsentSessionIds = this.unsentSessionIds.filter(id => !this.sentSessionIds.has(id))
    }

    async sendLogCreatedEvent(args: Record<string, unknown>) {
        try {
            const testArgs = args as { test: Frameworks.Test, instance: TestFrameworkInstance }
            const logEntries = args.logEntries as Array<Record<string, unknown>>
            const instance = testArgs.instance as TestFrameworkInstance
            const trackedContext = instance.getContext()
            const testData = instance.getAllData()
            const testFrameworkName = testData.get(TestFrameworkConstants.KEY_TEST_FRAMEWORK_NAME) || ''
            const testFrameworkVersion = testData.get(TestFrameworkConstants.KEY_TEST_FRAMEWORK_VERSION) || ''
            const testFrameworkState = instance.getCurrentTestState().toString().split('.')[1]
            const testHookState = instance.getCurrentHookState().toString().split('.')[1]

            this.logger.debug(`sendLogCreatedEvent testId: testFrameworkState: ${testFrameworkState} testHookState: ${testHookState}`)
            const platformIndex = process.env.WDIO_WORKER_ID ? parseInt(process.env.WDIO_WORKER_ID.split('-')[0]) : 0
            const executionContext = { hash: trackedContext.getId(), threadId: trackedContext.getThreadId().toString(), processId: trackedContext.getProcessId().toString() }
            const payload: Omit<LogCreatedEventRequest, 'binSessionId'> = {
                platformIndex,
                logs: [],
                executionContext
            }
            for (const logEntry of logEntries) {
                // The uuid below may be a HOOK's, but the state is read at flush time and is
                // always LOG — and the binary picks hook_run_uuid vs test_run_uuid off exactly
                // this field (`^(BEFORE_|AFTER_)`), so a hook log would arrive labelled as a
                // test's. A framework that knows the hook state stamps it on the record.
                const entryHookState = logEntry[TestFrameworkConstants.KEY_HOOK_STATE] as string | undefined
                // eslint-disable-next-line camelcase
                const logData: LogCreatedEventRequest_LogEntry = {
                    testFrameworkName,
                    testFrameworkVersion,
                    testFrameworkState: entryHookState || testFrameworkState,
                    uuid: logEntry[TestFrameworkConstants.KEY_HOOK_ID] || TestFramework.getState(instance, TestFrameworkConstants.KEY_TEST_UUID),
                    kind: logEntry.kind as string,
                    message: logEntry.message as Uint8Array,
                    timestamp: logEntry.timestamp as string,
                    level: logEntry.level as string,
                }
                payload.logs.push(logData)
            }
            this.logger.debug(`sendLogCreatedEvent payload: ${JSON.stringify(payload)}`)
            await GrpcClient.getInstance().logCreatedEvent(payload)
            this.logger.debug(`sendLogCreatedEvent complete for testState: ${testFrameworkState} hookState: ${testHookState}`)
        } catch (error) {
            this.logger.error(`Error in sendLogCreatedEvent: ${util.format(error)}`)
        }
    }
}
