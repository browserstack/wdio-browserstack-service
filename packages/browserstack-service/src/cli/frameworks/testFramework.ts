import type { Frameworks } from '@wdio/types'

import { CLIUtils } from '../cliUtils.js'
import { eventDispatcher } from '../eventDispatcher.js'
import { BStackLogger as logger } from '../cliLogger.js'
import { TestFrameworkConstants } from './constants/testFrameworkConstants.js'
import type TrackedContext from '../instances/trackedContext.js'
import TrackedInstance from '../instances/trackedInstance.js'
import type TestFrameworkInstance from '../instances/testFrameworkInstance.js'

export default class TestFramework {
    static instances = new Map()
    testFrameworks: Array<string> = []
    testFrameworkVersions: Record<string, string> = {}
    binSessionId: string|null = null

    /**
   * Constructor for the TestFramework
   * @param {Array} testFrameworks - List of Test frameworks
   * @param {Map} testFrameworkVersions - Name of the Test frameworks
   * @param {string} binSessionId - BinSessionId
  */
    constructor(testFrameworks: Array<string>, testFrameworkVersions: Record<string, string>, binSessionId: string) {
        this.testFrameworks = testFrameworks
        this.testFrameworkVersions = testFrameworkVersions
        this.binSessionId = binSessionId
    }

    /**
   * get all instances
   * @return {Map} - return all instances Map
  */
    getInstances() {
        return TestFramework.instances
    }

    /**
   * set testFrameworkInstance
   * @param {TrackedContext} context
   * @param {TestFrameworkInstance} instance
  */
    setInstance(context: TrackedContext, instance: TestFrameworkInstance) {
        TestFramework.instances.set(context.getId, instance)
    }

    /**
   * Find instance and track any state for the test framework
   * @returns instance
  */
    static getTrackedInstance() {
        const ctx = TrackedInstance.createContext(CLIUtils.getCurrentInstanceName())
        return TestFramework.instances.get(ctx.getId())
    }

    /**
   * Set tracked instance
   * @returns {string} The name of the test framework
   */
    static setTrackedInstance(context: TrackedContext, instance: TestFrameworkInstance) {
        TestFramework.instances.set(context.getId(), instance)
    }

    /**
   * get all test framework versions
   * @returns {Map} - return all versions of framework available.
   */
    getTestFrameworksVersions() {
        return this.testFrameworkVersions
    }

    /**
   * get all test frameworks
   * @returns {Array} - return all test frameworks
   */
    getTestFrameworks() {
        return this.testFrameworks
    }

    /**
   * Track an event
   * @param {TestFrameworkState} testFrameworkState
   * @param {HookState} hookState
   * @param {*} args
   * @returns {void}
   */
    trackEvent(testFrameworkState: State, hookState: State, args: unknown = {}) {
        logger.info(`trackEvent: testFrameworkState=${testFrameworkState}; hookState=${hookState}; args=${args}`)
    }

    /**
   * Pin a test the reporter's `fail` is about to report to the test run it belongs to, before
   * that report is queued.
   * @param {Frameworks.Test} _test
   */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    pinFailedAttempt(_test: Frameworks.Test): void {}

    /**
   * Wait for test finishes that are still being reported. A module calls this before it reads the
   * final results of the run (session status, the last deferred test finish).
   * @returns {Promise<void>}
   */
    async settleTestFinishes(): Promise<void> {}

    /**
   * run test hooks
   * @param {TestFrameworkInstance} instance
   * @param {TestFrameworkState} testFrameworkState
   * @param {HookState} hookState
   * @param {*} args
   */
    async runHooks(instance: TestFrameworkInstance, testFrameworkState: State, hookState: State, args: unknown = {}) {
        logger.info(`runHooks: instance=${instance} automationFrameworkState=${testFrameworkState} hookState=${hookState}`)

        const hookRegistryKey = CLIUtils.getHookRegistryKey(testFrameworkState, hookState)
        await eventDispatcher.notifyObserver(hookRegistryKey, args)
    }

    /**
     * Runs the TEST/POST observers, then ends the test: ended_at is restamped once every observer
     * (the a11y pre-save scan and save among them) has run, and the TestRunFinished send that
     * TestHub held for it is released, even when an observer throws.
     */
    async runTestEndHooks(instance: TestFrameworkInstance, testFrameworkState: State, hookState: State, args: Record<string, unknown>) {
        args.holdFinishUntilHooksEnd = true
        try {
            await this.runHooks(instance, testFrameworkState, hookState, args)
        } finally {
            instance.updateMultipleEntries({
                [TestFrameworkConstants.KEY_TEST_ENDED_AT]: new Date().toISOString(),
            })
            const release = args.releaseHeldFinish as (() => Promise<void>) | undefined
            if (release) {
                try {
                    await release()
                } catch (error) {
                    logger.debug(`runTestEndHooks: releasing the held test finish failed: ${error}`)
                }
            }
        }
    }

    /**
   * Register an observer
   * @param {TestFrameworkState} testFrameworkState
   * @param {HookState} hookState
   * @param {*} callback
   * @returns {void}
   */
    static registerObserver(testFrameworkState: State, hookState: State, callback: Function) {
        eventDispatcher.registerObserver(CLIUtils.getHookRegistryKey(testFrameworkState, hookState), callback)
    }

    /**
   * Resolve instance for the test framework
   * @param {TestFrameworkInstance} testFrameworkInstance
   * @param {string} key
   * @returns {TestFrameworkInstance}
   */
    static getState(instance: TestFrameworkInstance, key: string) {
        return instance.getAllData().get(key)
    }

    static hasState(instance: TestFrameworkInstance, key: string) {
        return instance.hasData(key)
    }

    /**
   * Set the state
   * @param {TrackedInstance} instance - The instance
   * @param {string} key - The key
   * @param {*} value - The value
   * @returns
   */
    static setState(instance: TrackedInstance, key: string, value: unknown) {
        instance.getAllData().set(key, value)
    }

    updateInstanceState(instance: TestFrameworkInstance, testFrameworkState: State, hookState: State) {
        instance.setLastTestState(instance.getCurrentTestState())
        instance.setLastHookState(instance.getCurrentHookState())
        instance.setCurrentTestState(testFrameworkState)
        instance.setCurrentHookState(hookState)
    }

}
