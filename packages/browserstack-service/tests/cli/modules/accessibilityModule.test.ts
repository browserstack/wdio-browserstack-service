import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'

vi.mock('../../../src/cli/frameworks/testFramework.js', () => ({
    default: class MockTestFramework {
        static registerObserver = vi.fn()
        static getTrackedInstance = vi.fn()
        static getState = vi.fn()
        static setState = vi.fn()
    }
}))

vi.mock('../../../src/cli/frameworks/automationFramework.js', () => ({
    default: class MockAutomationFramework {
        static registerObserver = vi.fn()
        static getTrackedInstance = vi.fn()
        static getDriver = vi.fn()
        static getState = vi.fn()
    }
}))

vi.mock('../../../src/scripts/accessibility-scripts.js', () => ({
    default: {
        commandsToWrap: [],
        performScan: 'mock-perform-scan-script',
        getResults: 'mock-get-results-script',
        getResultsSummary: 'mock-get-results-summary-script',
        saveTestResults: 'mock-save-test-results-script'
    }
}))

vi.mock('../../../src/util.js', () => ({
    validateCapsWithA11y: vi.fn().mockReturnValue(true),
    validateCapsWithAppA11y: vi.fn().mockReturnValue(true),
    validateCapsWithNonBstackA11y: vi.fn().mockReturnValue(true),
    shouldScanTestForAccessibility: vi.fn().mockReturnValue(true),
    getAppA11yResults: vi.fn().mockResolvedValue([]),
    getAppA11yResultsSummary: vi.fn().mockResolvedValue({}),
    _getParamsForAppAccessibility: vi.fn().mockReturnValue('{}'),
    formatString: vi.fn().mockReturnValue('formatted-script'),
    o11yClassErrorHandler: vi.fn().mockImplementation((cls) => cls),
    isBrowserstackSession: vi.fn().mockReturnValue(true),
    executeAccessibilityScript: vi.fn().mockResolvedValue([]),
    getElementCommandProbe: vi.fn().mockResolvedValue(undefined),
    overwriteScanCommand: vi.fn((browser, name, fn, attachToElement) => browser.overwriteCommand(name, fn, { attachToElement })),
    getMobileA11yScriptArgs: vi.fn().mockReturnValue({}),
    getMobileResultsArg: vi.fn().mockReturnValue(undefined),
    logRejectedMobileSave: vi.fn(),
    setMobileA11yScriptTimeout: vi.fn(),
    isBeforeFirstMobileNavigation: vi.fn().mockReturnValue(false),
    isFirstNavigation: vi.fn().mockReturnValue(false)
}))

vi.mock('../../../src/cli/grpcClient.js', () => ({
    GrpcClient: {
        getInstance: vi.fn().mockReturnValue({
            fetchDriverExecuteParamsEvent: vi.fn().mockResolvedValue({
                success: true,
                accessibilityExecuteParams: Buffer.from('{}').toString('base64')
            })
        })
    }
}))

import AccessibilityModule from '../../../src/cli/modules/accessibilityModule.js'
import { validateCapsWithA11y, validateCapsWithAppA11y, validateCapsWithNonBstackA11y, _getParamsForAppAccessibility, shouldScanTestForAccessibility, isFirstNavigation, getMobileA11yScriptArgs, getMobileResultsArg, logRejectedMobileSave, setMobileA11yScriptTimeout, isBeforeFirstMobileNavigation } from '../../../src/util.js'
import accessibilityScripts from '../../../src/scripts/accessibility-scripts.js'
import TestFramework from '../../../src/cli/frameworks/testFramework.js'
import AutomationFramework from '../../../src/cli/frameworks/automationFramework.js'
import { AutomationFrameworkState } from '../../../src/cli/states/automationFrameworkState.js'
import { HookState } from '../../../src/cli/states/hookState.js'
import { TestFrameworkState } from '../../../src/cli/states/testFrameworkState.js'
import { executeAccessibilityScript } from '../../../src/util.js'

describe('AccessibilityModule', () => {
    let accessibilityModule: AccessibilityModule
    let mockAccessibilityConfig: any
    let mockBrowser: any
    let mockAutoInstance: any
    let mockTestInstance: any

    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(executeAccessibilityScript).mockResolvedValue([])

        mockAccessibilityConfig = {
            isAppAccessibility: false,
            success: true,
            errors: []
        }

        mockBrowser = {
            // a live session: the wrapper skips scanning when the driver has no sessionId
            sessionId: 'session-w',
            execute: vi.fn().mockResolvedValue({}),
            overwriteCommand: vi.fn()
        }

        mockAutoInstance = {
            getId: vi.fn().mockReturnValue(1)
        }

        mockTestInstance = {
            getContext: vi.fn().mockReturnValue({ getId: vi.fn().mockReturnValue(1) }),
            getData: vi.fn(),
            setData: vi.fn()
        }

        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue(mockAutoInstance)
        vi.mocked(AutomationFramework.getDriver).mockReturnValue(mockBrowser)
        vi.mocked(AutomationFramework.getState).mockImplementation((instance, key) => {
            if (key.includes('SESSION_ID')) {
                return 12345
            }
            return {}
        })

        vi.mocked(TestFramework.getTrackedInstance).mockReturnValue(mockTestInstance)

        accessibilityModule = new AccessibilityModule(mockAccessibilityConfig, false)

        accessibilityModule.config = { accessibilityOptions: {} }
    })

    afterEach(() => {
        vi.resetAllMocks()
    })

    describe('constructor', () => {
        it('should register observers for both automation and test frameworks', () => {
            expect(AutomationFramework.registerObserver).toHaveBeenCalledWith(
                AutomationFrameworkState.CREATE,
                HookState.POST,
                expect.any(Function)
            )
            expect(TestFramework.registerObserver).toHaveBeenCalledWith(
                TestFrameworkState.TEST,
                HookState.PRE,
                expect.any(Function)
            )
            expect(TestFramework.registerObserver).toHaveBeenCalledWith(
                TestFrameworkState.TEST,
                HookState.POST,
                expect.any(Function)
            )
        })

        it('should initialize with correct properties', () => {
            expect(accessibilityModule.name).toBe('AccessibilityModule')
            expect(accessibilityModule.accessibility).toBe(true)
            expect(accessibilityModule.isAppAccessibility).toBe(false)
            expect(accessibilityModule.isNonBstackA11y).toBe(false)
            expect(accessibilityModule.accessibilityConfig).toBe(mockAccessibilityConfig)
            expect(accessibilityModule.accessibilityMap).toBeInstanceOf(Map)
            expect(accessibilityModule.LOG_DISABLED_SHOWN).toBeInstanceOf(Map)
        })

        it('should set isAppAccessibility from config', () => {
            const appConfig = { isAppAccessibility: true, success: true, errors: [] }
            const module = new AccessibilityModule(appConfig, false)
            expect(module.isAppAccessibility).toBe(true)
            expect(module.isNonBstackA11y).toBe(false)
        })

        it('should set isNonBstackA11y from constructor parameter', () => {
            const config = { isAppAccessibility: false, success: true, errors: [] }
            const module = new AccessibilityModule(config, true)
            expect(module.isNonBstackA11y).toBe(true)
        })
    })

    describe('getModuleName', () => {
        it('should return the correct module name', () => {
            expect(accessibilityModule.getModuleName()).toBe('BaseModule') // AccessibilityModule doesn't override getModuleName
            expect(AccessibilityModule.MODULE_NAME).toBe('AccessibilityModule')
        })
    })

    describe('scan gate ahead of the first test', () => {
        // afterEach's vi.resetAllMocks() drops the factory's mockReturnValue, so the caps
        // validators return undefined and onBeforeExecute bails before the gate. Re-arm them.
        const withA11yCaps = () => {
            vi.mocked(validateCapsWithA11y).mockReturnValue(true)
            vi.mocked(validateCapsWithAppA11y).mockReturnValue(true)
            return vi.mocked(AutomationFramework.getState).mockImplementation((instance, key) => {
                if (key.includes('INPUT_CAPABILITIES')) {
                    return {}
                }
                if (key.includes('CAPABILITIES')) {
                    return { browserName: 'chrome' }
                }
                return 'session-w'
            })
        }

        const fireWrappedCommand = async () => {
            const orig = vi.fn().mockResolvedValue('ok')
            await (accessibilityModule as any).commandWrapper({ name: 'click', class: 'Element' }, orig, 'arg')
        }

        it('opens the scan gate at driver creation, before any test exists', async () => {
            withA11yCaps()

            await accessibilityModule.onBeforeExecute()

            expect(accessibilityModule.accessibilityMap.get('session-w')).toBe(true)
        })

        it('respects autoScanning — the one validation the window still owns', async () => {
            withA11yCaps()
            accessibilityModule.autoScanning = false

            await accessibilityModule.onBeforeExecute()

            expect(accessibilityModule.accessibilityMap.get('session-w')).toBeUndefined()
        })

        // The rule is stateless: a scan is parentless only when no framework hook run and no test
        // can own it. These drive the REAL call site (commandWrapper), so they pin the wiring.
        it('sends no test run uuid for a scan with no hook run and no test', async () => {
            withA11yCaps()
            accessibilityModule.isAppAccessibility = true
            await accessibilityModule.onBeforeExecute()

            await fireWrappedCommand()

            expect(_getParamsForAppAccessibility).toHaveBeenCalledWith('click', undefined, null, true)
        })

        it('marks a web scan with no hook run and no test as a global-hook scan', async () => {
            withA11yCaps()
            accessibilityModule.isAppAccessibility = false
            await accessibilityModule.onBeforeExecute()

            await fireWrappedCommand()

            expect(getMobileA11yScriptArgs).toHaveBeenCalledWith(true)
        })

        it('keeps the test run uuid once a framework hook is running', async () => {
            withA11yCaps()
            accessibilityModule.isAppAccessibility = true
            await accessibilityModule.onBeforeExecute()
            vi.mocked(TestFramework.getState).mockReturnValue('hook-uuid-1')
            await accessibilityModule.onHookStart({ instance: mockTestInstance })

            await fireWrappedCommand()

            const call = vi.mocked(_getParamsForAppAccessibility).mock.calls.at(-1)
            expect(call?.[2]).toBe('hook-uuid-1')
            expect(call?.[3]).toBe(false)
        })

        it('scans before the first url of an app session', async () => {
            withA11yCaps()
            accessibilityModule.isAppAccessibility = true
            await accessibilityModule.onBeforeExecute()
            vi.mocked(isFirstNavigation).mockReturnValueOnce(true)
            const orig = vi.fn().mockResolvedValue('ok')

            await (accessibilityModule as any).commandWrapper({ name: 'url', class: 'Browser' }, orig, 'myapp://home')

            expect(isFirstNavigation).not.toHaveBeenCalled()
            expect(orig).toHaveBeenCalled()
            expect(_getParamsForAppAccessibility).toHaveBeenCalledWith('url', undefined, null, true)
        })

        it('records the first url even while scanning is off, and scans a later url', async () => {
            withA11yCaps()
            await accessibilityModule.onBeforeExecute()
            const fireUrl = () => (accessibilityModule as any).commandWrapper({ name: 'url', class: 'Browser' }, vi.fn().mockResolvedValue('ok'), 'https://example.com')

            accessibilityModule.accessibilityMap.set('session-w', false)
            await fireUrl()
            expect(isFirstNavigation).toHaveBeenCalledWith('session-w', 'url')
            expect(executeAccessibilityScript).not.toHaveBeenCalled()

            accessibilityModule.accessibilityMap.set('session-w', true)
            await fireUrl()
            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, expect.anything(), { method: 'url' })
        })

        it('skips the first url and scans a later one on desktop web', async () => {
            withA11yCaps()
            await accessibilityModule.onBeforeExecute()
            const fireUrl = () => (accessibilityModule as any).commandWrapper({ name: 'url', class: 'Browser' }, vi.fn().mockResolvedValue('ok'), 'https://example.com')

            vi.mocked(isFirstNavigation).mockReturnValueOnce(true)
            await fireUrl()
            expect(executeAccessibilityScript).not.toHaveBeenCalled()

            await fireUrl()
            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, expect.anything(), { method: 'url' })
        })

        it('records a mobile session\'s first url even when the first-navigation skip applies', async () => {
            withA11yCaps()
            await accessibilityModule.onBeforeExecute()
            vi.mocked(isFirstNavigation).mockReturnValueOnce(true)

            await (accessibilityModule as any).commandWrapper({ name: 'url', class: 'Browser' }, vi.fn().mockResolvedValue('ok'), 'https://example.com')

            expect(isBeforeFirstMobileNavigation).toHaveBeenCalledWith('url')
            expect(executeAccessibilityScript).not.toHaveBeenCalled()
        })

        it('passes ms:edgeOptions to the caps check when goog:chromeOptions is absent', async () => {
            const edgeOptions = { args: ['--headless=new'] }
            withA11yCaps().mockImplementation((instance, key) => {
                if (key === 'input_capabilities') {
                    return { browserName: 'MicrosoftEdge', 'ms:edgeOptions': edgeOptions }
                }
                if (key === 'capabilities') {
                    return { browserName: 'MicrosoftEdge' }
                }
                return 'session-w'
            })

            await accessibilityModule.onBeforeExecute()

            expect(validateCapsWithA11y).toHaveBeenCalledWith(undefined, expect.objectContaining({ browser_name: 'MicrosoftEdge' }), edgeOptions)
        })

        it('uses the non-BrowserStack caps check off BrowserStack, so Edge stays off', async () => {
            withA11yCaps().mockImplementation((instance, key) => key === 'capabilities' ? { browserName: 'MicrosoftEdge' } : 'session-w')
            vi.mocked(validateCapsWithNonBstackA11y).mockReturnValue(false)
            accessibilityModule.isNonBstackA11y = true

            await accessibilityModule.onBeforeExecute()

            expect(validateCapsWithNonBstackA11y).toHaveBeenCalledWith('MicrosoftEdge', 'latest')
            expect(validateCapsWithA11y).not.toHaveBeenCalled()
            expect(accessibilityModule.accessibility).toBe(false)
        })

        it('skips the scan once the session is gone, instead of logging a failure', async () => {
            withA11yCaps()
            await accessibilityModule.onBeforeExecute()
            const orig = vi.fn().mockResolvedValue('ok')
            mockBrowser.sessionId = undefined

            await (accessibilityModule as any).commandWrapper({ name: 'click', class: 'Element' }, orig, 'arg')

            // the command still runs; only the scan is skipped
            expect(orig).toHaveBeenCalled()
            expect(_getParamsForAppAccessibility).not.toHaveBeenCalled()
        })

        it('runs a failing command once and passes its error to the test', async () => {
            withA11yCaps()
            await accessibilityModule.onBeforeExecute()
            const failure = new Error('element click intercepted')
            const orig = vi.fn().mockRejectedValue(failure)

            await expect((accessibilityModule as any).commandWrapper({ name: 'click', class: 'Element' }, orig, 'arg')).rejects.toBe(failure)

            expect(orig).toHaveBeenCalledTimes(1)
        })

        it('runs a failing command once after the session is gone', async () => {
            withA11yCaps()
            await accessibilityModule.onBeforeExecute()
            const failure = new Error('A sessionId is required for this command')
            const orig = vi.fn().mockRejectedValue(failure)
            mockBrowser.sessionId = undefined

            await expect((accessibilityModule as any).commandWrapper({ name: 'click', class: 'Element' }, orig, 'arg')).rejects.toBe(failure)

            expect(orig).toHaveBeenCalledTimes(1)
        })

        it('still runs the command once when the accessibility part throws', async () => {
            withA11yCaps()
            await accessibilityModule.onBeforeExecute()
            vi.mocked(AutomationFramework.getState).mockImplementation(() => {
                throw new Error('no tracked instance')
            })
            const orig = vi.fn().mockResolvedValue('ok')

            await expect((accessibilityModule as any).commandWrapper({ name: 'click', class: 'Element' }, orig, 'arg')).resolves.toBe('ok')

            expect(orig).toHaveBeenCalledTimes(1)
            expect(orig).toHaveBeenCalledWith('arg')
        })

        it('skips the scan before a mobile session first navigates, but still runs the command', async () => {
            withA11yCaps()
            accessibilityModule.isAppAccessibility = true
            await accessibilityModule.onBeforeExecute()
            vi.mocked(isBeforeFirstMobileNavigation).mockReturnValue(true)
            const orig = vi.fn().mockResolvedValue('ok')

            await (accessibilityModule as any).commandWrapper({ name: 'url', class: 'Browser' }, orig, 'https://example.com')

            expect(isBeforeFirstMobileNavigation).toHaveBeenCalledWith('url')
            expect(orig).toHaveBeenCalledWith('https://example.com')
            expect(_getParamsForAppAccessibility).not.toHaveBeenCalled()
        })

        it('leaves the gate open after a test, so afterSuite/after still scan', async () => {
            withA11yCaps()
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            await accessibilityModule.onBeforeExecute()
            await accessibilityModule.onBeforeTest({ suiteTitle: 'suite', test: { title: 'a test' } })
            expect(accessibilityModule.accessibilityMap.get('session-w')).toBe(true)

            // drive onAfterTest all the way to the end: its guards, and then the stop-event
            // internals, which throw against these mocks and would swallow the line under test
            vi.mocked(mockTestInstance.getData).mockReturnValue({
                accessibilityScanStarted: true,
                scanTestForAccessibility: true
            })
            vi.spyOn(accessibilityModule as any, 'getDriverExecuteParams').mockResolvedValue({})
            vi.spyOn(accessibilityModule as any, 'sendTestStopEvent').mockResolvedValue(undefined)
            await accessibilityModule.onAfterTest()

            // deleting it here used to silence every scan between tests and after the last one
            expect(accessibilityModule.accessibilityMap.get('session-w')).toBe(true)
        })

        it('neither scans nor saves for a test that never ran', async () => {
            withA11yCaps()
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            await accessibilityModule.onBeforeExecute()
            const state: Record<string, unknown> = {}
            vi.mocked(TestFramework.setState).mockImplementation((_instance: unknown, key: string, value: unknown) => {
                state[key] = value
            })
            mockTestInstance.getData.mockImplementation((key: string) => state[key])
            vi.spyOn(accessibilityModule as any, 'getDriverExecuteParams').mockResolvedValue({})
            const sendTestStopEvent = vi.spyOn(accessibilityModule as any, 'sendTestStopEvent').mockResolvedValue(undefined)

            await accessibilityModule.onBeforeTest({ suiteTitle: 'suite', test: { title: 'a test' } })
            await accessibilityModule.onAfterTest()
            expect(sendTestStopEvent).toHaveBeenCalledTimes(1)

            await accessibilityModule.onBeforeTest({ suiteTitle: 'suite', test: { title: 'a skipped test' }, neverRan: true })
            await accessibilityModule.onAfterTest()
            expect(sendTestStopEvent).toHaveBeenCalledTimes(1)
        })

        it.each([true, false])('leaves the scan gate at %s for a test that never ran', async (gate) => {
            withA11yCaps()
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(!gate)
            accessibilityModule.accessibilityMap.set('session-w', gate)

            await accessibilityModule.onBeforeTest({ suiteTitle: 'suite', test: { title: 'a skipped test' }, neverRan: true })

            expect(accessibilityModule.accessibilityMap.get('session-w')).toBe(gate)
            expect(accessibilityModule.testContextSeen).toBe(false)
        })

        it('keeps the test run uuid once a test is running', async () => {
            withA11yCaps()
            accessibilityModule.isAppAccessibility = true
            await accessibilityModule.onBeforeExecute()
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            await accessibilityModule.onBeforeTest({ suiteTitle: 'suite', test: { title: 'a test' } })

            await fireWrappedCommand()

            expect(_getParamsForAppAccessibility).toHaveBeenCalledWith('click', 'a test', null, false)
        })
    })

    describe('onBeforeExecute', () => {
        it('should patch browser methods when automation instance exists', async () => {
            vi.mocked(AutomationFramework.getState).mockImplementation((instance, key) => {
                if (key.includes('CAPABILITIES')) {
                    return { browserName: 'chrome' }
                }
                if (key.includes('INPUT_CAPABILITIES')) {
                    return {}
                }
                return 12345
            })

            await accessibilityModule.onBeforeExecute()

            // Verify that onBeforeExecute completes without error
            // The actual browser patching happens on the object returned by AutomationFramework.getDriver
            expect(vi.mocked(AutomationFramework.getDriver)).toHaveBeenCalled()
        })

        it('sets the mobile script timeout after validating caps', async () => {
            await accessibilityModule.onBeforeExecute()

            expect(validateCapsWithA11y).toHaveBeenCalled()
            expect(setMobileA11yScriptTimeout).toHaveBeenCalledWith(mockBrowser)
        })

        it('should return early when no automation instance found', async () => {
            vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue(null)

            await accessibilityModule.onBeforeExecute()

            expect(mockBrowser.getAccessibilityResultsSummary).toBeUndefined()
            expect(mockBrowser.getAccessibilityResults).toBeUndefined()
            expect(mockBrowser.performScan).toBeUndefined()
        })

        it('should return early when no browser instance found', async () => {
            vi.mocked(AutomationFramework.getDriver).mockReturnValue(null)

            await accessibilityModule.onBeforeExecute()

            expect(mockBrowser.getAccessibilityResultsSummary).toBeUndefined()
        })
    })

    describe('onSessionReload', () => {
        it('carries the scan gate over to the new session id', () => {
            accessibilityModule.accessibilityMap.set('old', true)

            accessibilityModule.onSessionReload('old', 'new')

            expect(accessibilityModule.accessibilityMap.get('new')).toBe(true)
            expect(accessibilityModule.accessibilityMap.has('old')).toBe(false)
        })

        it('preserves a gate the user had closed with stopA11yScanning', () => {
            accessibilityModule.accessibilityMap.set('old', false)

            accessibilityModule.onSessionReload('old', 'new')

            expect(accessibilityModule.accessibilityMap.get('new')).toBe(false)
        })

        it('does nothing when the old session was never registered', () => {
            accessibilityModule.onSessionReload('old', 'new')

            expect(accessibilityModule.accessibilityMap.has('new')).toBe(false)
        })

        it('ignores a no-op reload and missing ids', () => {
            accessibilityModule.accessibilityMap.set('same', true)

            accessibilityModule.onSessionReload('same', 'same')
            accessibilityModule.onSessionReload(undefined, 'new')
            accessibilityModule.onSessionReload('old', undefined)

            expect(accessibilityModule.accessibilityMap.get('same')).toBe(true)
            expect(accessibilityModule.accessibilityMap.has('new')).toBe(false)
        })
    })

    describe('scanning toggles after a reload', () => {
        it('writes the LIVE session id, not the one captured when the test started', async () => {
            // The gate is read per command from framework state, so a toggle that wrote the
            // captured id would set the dead key: stopA11yScanning() after a reload would leave
            // scanning on, and startA11yScanning() would be a silent no-op.
            vi.mocked(validateCapsWithA11y).mockReturnValue(true)
            // resetAllMocks in afterEach strips module-level implementations, so the per-test gate
            // has to be re-stated or shouldScanTest comes out undefined
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            let liveSessionId = 'session-before-reload'
            vi.mocked(AutomationFramework.getState).mockImplementation((instance, key) => {
                if (key.includes('CAPABILITIES')) {
                    return { browserName: 'chrome' }
                }
                return liveSessionId
            })

            await accessibilityModule.onBeforeTest({ suiteTitle: 'S', test: { title: 't' } })
            expect(accessibilityModule.accessibilityMap.get('session-before-reload')).toBe(true)

            // reload: framework state moves on, and onReload migrates the gate
            liveSessionId = 'session-after-reload'
            accessibilityModule.onSessionReload('session-before-reload', 'session-after-reload')

            await (mockBrowser as { stopA11yScanning: () => Promise<void> }).stopA11yScanning()

            expect(accessibilityModule.accessibilityMap.get('session-after-reload')).toBe(false)
            expect(accessibilityModule.accessibilityMap.has('session-before-reload')).toBe(false)
        })
    })

    describe('setTestAccessibility', () => {
        const world = { pickle: { tags: [{ name: '@accessibility' }] } }

        beforeEach(() => {
            accessibilityModule.accessibility = true
            accessibilityModule.autoScanning = true
        })

        it('should be prepended to TEST/PRE so TestRunStarted carries the verdict', () => {
            expect(TestFramework.registerObserver).toHaveBeenCalledWith(
                TestFrameworkState.TEST,
                HookState.PRE,
                expect.any(Function),
                true
            )
        })

        it('should mark an in-scope test as an accessibility test', () => {
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            accessibilityModule.setTestAccessibility({ instance: mockTestInstance, test: { title: 'Homepage' }, suiteTitle: 'Feature', world })

            expect(shouldScanTestForAccessibility).toHaveBeenCalledWith('Feature', 'Homepage', {}, world, true)
            expect(TestFramework.setState).toHaveBeenCalledWith(mockTestInstance, 'test_accessibility', true)
        })

        it('should mark a test that never ran as not an accessibility test, even in scope', () => {
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            accessibilityModule.setTestAccessibility({ instance: mockTestInstance, test: { title: 'logs in' }, suiteTitle: 'Login', neverRan: true })

            expect(TestFramework.setState).toHaveBeenCalledWith(mockTestInstance, 'test_accessibility', false)
        })

        it('should mark an out-of-scope test as not an accessibility test', () => {
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(false)
            accessibilityModule.setTestAccessibility({ instance: mockTestInstance, test: { title: 'Basket' }, suiteTitle: 'Feature', world })

            expect(TestFramework.setState).toHaveBeenCalledWith(mockTestInstance, 'test_accessibility', false)
        })

        it('should keep an in-scope test as an accessibility test when auto-scanning is off', () => {
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            accessibilityModule.autoScanning = false
            accessibilityModule.setTestAccessibility({ instance: mockTestInstance, test: { title: 'Homepage' } })

            expect(TestFramework.setState).toHaveBeenCalledWith(mockTestInstance, 'test_accessibility', true)
        })

        it('should mark no test when the platform does not support accessibility', () => {
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            accessibilityModule.accessibility = false
            accessibilityModule.setTestAccessibility({ instance: mockTestInstance, test: { title: 'Homepage' } })

            expect(TestFramework.setState).toHaveBeenCalledWith(mockTestInstance, 'test_accessibility', false)
        })

        it('should use the 3-arg title match for mocha', () => {
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            accessibilityModule.setTestAccessibility({ instance: mockTestInstance, test: { title: 'logs in' }, suiteTitle: 'Login' })

            expect(shouldScanTestForAccessibility).toHaveBeenCalledWith('Login', 'logs in', {}, undefined, false)
        })
    })

    describe('onBeforeTest', () => {
        it('should set up accessibility metadata for test', async () => {
            const mockArgs = {
                suiteTitle: 'Test Suite',
                test: { title: 'Test Case' }
            }

            await accessibilityModule.onBeforeTest(mockArgs)

            expect(TestFramework.setState).toHaveBeenCalled()
        })

        // The 6-arg form is what lets cucumber filter scans by gherkin tag. `args.world` is the
        // only discriminator, so these pin that mocha/jasmine keep the exact 3-arg behaviour —
        // if `world` ever started arriving on those paths, the tag branch would silently engage.
        it('passes the world through so cucumber can filter scans by tag', async () => {
            const world = { pickle: { tags: [{ name: '@a11y' }] } }

            await accessibilityModule.onBeforeTest({ suiteTitle: 'Feature', test: { title: 'Scenario' }, world })

            expect(shouldScanTestForAccessibility).toHaveBeenCalledWith(
                'Feature', 'Scenario', expect.anything(), world, true
            )
        })

        it('leaves the tag branch untaken when no world is supplied', async () => {
            await accessibilityModule.onBeforeTest({ suiteTitle: 'Suite', test: { title: 'Test' } })

            expect(shouldScanTestForAccessibility).toHaveBeenCalledWith(
                'Suite', 'Test', expect.anything(), undefined, false
            )
        })

        it('should handle missing test arguments gracefully', async () => {
            await accessibilityModule.onBeforeTest({})

            expect(TestFramework.setState).toHaveBeenCalled()
        })
    })

    describe('onAfterTest', () => {
        it('should handle missing test metadata gracefully', async () => {
            vi.mocked(mockTestInstance.getData).mockReturnValue(null)

            await accessibilityModule.onAfterTest()

            expect(executeAccessibilityScript).not.toHaveBeenCalled()
        })

        it('should return early when accessibility scan was not started', async () => {
            vi.mocked(mockTestInstance.getData).mockReturnValue({
                accessibilityScanStarted: false,
                scanTestForAccessibility: false
            })

            await accessibilityModule.onAfterTest()

            expect(executeAccessibilityScript).not.toHaveBeenCalled()
        })
    })

    describe('performScanCli', () => {
        it('should return early when accessibility is disabled', async () => {
            accessibilityModule.accessibility = false

            const result = await (accessibilityModule as any).performScanCli(mockBrowser)

            expect(result).toBeUndefined()
            expect(mockBrowser.execute).not.toHaveBeenCalled()
            expect(executeAccessibilityScript).not.toHaveBeenCalled()
        })

        it('should call execute for app accessibility', async () => {
            accessibilityModule.accessibility = true
            accessibilityModule.isAppAccessibility = true
            mockBrowser.execute.mockResolvedValue({ success: true })

            const result = await (accessibilityModule as any).performScanCli(mockBrowser)

            expect(mockBrowser.execute).toHaveBeenCalled()
            expect(result).toEqual({ success: true })
        })

        it('should run the scan script for web accessibility', async () => {
            accessibilityModule.accessibility = true
            accessibilityModule.isAppAccessibility = false
            vi.mocked(executeAccessibilityScript).mockResolvedValue({ violations: [] })

            const result = await (accessibilityModule as any).performScanCli(mockBrowser)

            expect(executeAccessibilityScript).toHaveBeenCalled()
            expect(result).toEqual({ violations: [] })
        })

        it('should handle errors gracefully', async () => {
            accessibilityModule.accessibility = true
            accessibilityModule.isAppAccessibility = false
            vi.mocked(executeAccessibilityScript).mockRejectedValue(new Error('Scan failed'))

            const result = await (accessibilityModule as any).performScanCli(mockBrowser)

            expect(result).toBeUndefined()
        })

        it('should pass command name to the scan script for web accessibility', async () => {
            accessibilityModule.accessibility = true
            accessibilityModule.isAppAccessibility = false
            const commandName = 'click'
            vi.mocked(executeAccessibilityScript).mockResolvedValue({})

            await (accessibilityModule as any).performScanCli(mockBrowser, commandName)

            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, 'mock-perform-scan-script',
                { method: commandName }
            )
        })
    })

    describe('mobile sessions', () => {
        const mobileArgs = { is_mobile_session: true, thTestRunUuid: 'run-uuid' }

        beforeEach(() => {
            accessibilityModule.accessibility = true
            accessibilityModule.isAppAccessibility = false
            vi.mocked(getMobileA11yScriptArgs).mockReturnValue(mobileArgs)
            vi.mocked(getMobileResultsArg).mockReturnValue(mobileArgs)
        })

        it('passes the mobile args to the scan script', async () => {
            await (accessibilityModule as any).performScanCli(mockBrowser, 'click')

            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, 'mock-perform-scan-script', { method: 'click', ...mobileArgs })
        })

        it('passes the mobile args to the results and summary scripts', async () => {
            await accessibilityModule.getA11yResults(mockBrowser)
            await accessibilityModule.getA11yResultsSummary(mockBrowser)

            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, 'mock-get-results-script', mobileArgs)
            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, 'mock-get-results-summary-script', mobileArgs)
        })

        it('saves with the mobile args and checks the save result', async () => {
            const saveResult = { success: false, msg: 'No intermediate results found for mobile session' }
            vi.mocked(executeAccessibilityScript).mockResolvedValue(saveResult)

            await (accessibilityModule as any).sendTestStopEvent(mockBrowser, { thTestRunUuid: 'run-uuid' })

            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, 'mock-save-test-results-script', expect.objectContaining(mobileArgs))
            expect(logRejectedMobileSave).toHaveBeenCalledWith(saveResult)
        })
    })

    describe('getA11yResults', () => {
        it('should return undefined when accessibility is disabled', async () => {
            accessibilityModule.accessibility = false

            const result = await accessibilityModule.getA11yResults(mockBrowser)

            expect(result).toBeUndefined()
            expect(executeAccessibilityScript).not.toHaveBeenCalled()
        })

        it('should return accessibility results when accessibility is enabled', async () => {
            accessibilityModule.accessibility = true
            const mockResults = [
                { id: 'test-1', impact: 'serious', description: 'Test violation' },
                { id: 'test-2', impact: 'moderate', description: 'Another violation' }
            ]
            vi.mocked(executeAccessibilityScript).mockResolvedValue(mockResults)

            const result = await accessibilityModule.getA11yResults(mockBrowser)

            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, 'mock-perform-scan-script', { method: '' })
            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, 'mock-get-results-script', undefined)
            expect(result).toEqual(mockResults)
        })

        it('should handle errors gracefully and return empty array', async () => {
            accessibilityModule.accessibility = true
            vi.mocked(executeAccessibilityScript).mockRejectedValue(new Error('Script execution failed'))

            const result = await accessibilityModule.getA11yResults(mockBrowser)

            expect(result).toEqual([])
        })
    })

    describe('getA11yResultsSummary', () => {
        it('should return undefined when accessibility is disabled', async () => {
            accessibilityModule.accessibility = false

            const result = await accessibilityModule.getA11yResultsSummary(mockBrowser)

            expect(result).toBeUndefined()
            expect(executeAccessibilityScript).not.toHaveBeenCalled()
        })

        it('should return accessibility results summary when accessibility is enabled', async () => {
            accessibilityModule.accessibility = true
            const mockSummary = {
                totalViolations: 5,
                criticalViolations: 2,
                moderateViolations: 3,
                url: 'https://example.com'
            }
            vi.mocked(executeAccessibilityScript).mockResolvedValue(mockSummary)

            const result = await accessibilityModule.getA11yResultsSummary(mockBrowser)

            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, 'mock-perform-scan-script', { method: '' })
            expect(executeAccessibilityScript).toHaveBeenCalledWith(mockBrowser, 'mock-get-results-summary-script', undefined)
            expect(result).toEqual(mockSummary)
        })

        it('should handle errors gracefully and return empty object', async () => {
            accessibilityModule.accessibility = true
            vi.mocked(executeAccessibilityScript).mockRejectedValue(new Error('Script execution failed'))

            const result = await accessibilityModule.getA11yResultsSummary(mockBrowser)

            expect(result).toEqual({})
        })
    })

    // SDK-3813 (+ follow-up APPA11Y-5542): App Automate + App Accessibility sessions are detected
    // from caps (like the classic flow) and take the app validation/scan path (not the Chrome-only
    // web gate). Unlike the original SDK-3813 fix, per-command wrapping is NOT skipped for app: it is
    // applied with each overwriteCommand individually guarded, so the commands appium DOES register
    // (click, setValue, ...) auto-scan, while a command the driver doesn't register is skipped
    // instead of aborting onBeforeExecute. This restores per-command app auto-scanning.
    describe('onBeforeExecute - App Automate (SDK-3813)', () => {
        const appGetState = (instance: any, key: string) => {
            if (key.includes('input_capabilities')) {
                return { 'appium:app': 'bs://BrowserStackMobileAppId' }
            }
            if (key.includes('capabilities')) {
                return { platformName: 'android', platformVersion: '13' }
            }
            if (key.includes('session_id')) {
                return 12345
            }
            return {}
        }

        afterEach(() => {
            accessibilityScripts.commandsToWrap = []
        })

        it('detects app session from caps and wraps commands for per-command auto-scan', async () => {
            // binary flag is false; caps say app -> module must still take app path
            vi.mocked(validateCapsWithAppA11y).mockReturnValue(true)
            vi.mocked(validateCapsWithA11y).mockReturnValue(true)
            accessibilityScripts.commandsToWrap = [
                { name: 'click', class: 'Browser' },
                { name: 'startA11yScanning', class: 'Browser' }
            ]
            vi.mocked(AutomationFramework.getState).mockImplementation(appGetState as any)

            await accessibilityModule.onBeforeExecute()

            expect(accessibilityModule.isAppAccessibility).toBe(true)
            // App sessions wrap commands too, so DOM commands (click, ...) auto-scan per-command.
            expect(mockBrowser.overwriteCommand).toHaveBeenCalled()
            // Chrome-only web gate never consulted; app validation used
            expect(validateCapsWithAppA11y).toHaveBeenCalled()
            expect(validateCapsWithA11y).not.toHaveBeenCalled()
        })

        it('engages the app performScan path (execute, not the web scan script)', async () => {
            vi.mocked(validateCapsWithAppA11y).mockReturnValue(true)
            vi.mocked(validateCapsWithA11y).mockReturnValue(true)
            vi.mocked(AutomationFramework.getState).mockImplementation(appGetState as any)
            mockBrowser.execute.mockResolvedValue({ scanned: true })

            await accessibilityModule.onBeforeExecute()
            const result = await mockBrowser.performScan()

            expect(mockBrowser.execute).toHaveBeenCalled()
            expect(executeAccessibilityScript).not.toHaveBeenCalled()
            expect(result).toEqual({ scanned: true })
        })

        it('does not abort onBeforeExecute when an individual command wrap throws', async () => {
            vi.mocked(validateCapsWithAppA11y).mockReturnValue(true)
            vi.mocked(validateCapsWithA11y).mockReturnValue(true)
            accessibilityScripts.commandsToWrap = [{ name: 'startA11yScanning', class: 'Browser' }]
            mockBrowser.overwriteCommand = vi.fn(() => {
                throw new Error('overwriteCommand: no command to be overwritten: startA11yScanning')
            })
            const errorSpy = vi.spyOn(accessibilityModule.logger, 'error')
            vi.mocked(AutomationFramework.getState).mockImplementation(appGetState as any)

            await accessibilityModule.onBeforeExecute()

            // The wrap IS attempted (and throws for this unregistered command), but the per-command
            // try/catch swallows it so the wrap loop and onBeforeExecute complete without hitting the
            // outer error handler.
            expect(mockBrowser.overwriteCommand).toHaveBeenCalled()
            expect(errorSpy).not.toHaveBeenCalledWith(
                expect.stringContaining('Error in onBeforeExecute')
            )
        })
    })

    // APPA11Y-5542: scans fired inside test hooks must carry the hook's run uuid
    // (thHookRunUuid) so the backend (SeleniumHub appAllyScan -> hook_run_uuid) can
    // reconcile them onto the wrapping test. onHookStart captures the uuid + opens the
    // scan gate for the hook window; onHookEnd clears it so test-body scans are unstamped.
    describe('onHookStart / onHookEnd (hook scans)', () => {
        it('registers hook observers for every hook lifecycle state (PRE + POST)', () => {
            for (const state of [
                TestFrameworkState.BEFORE_ALL,
                TestFrameworkState.BEFORE_EACH,
                TestFrameworkState.AFTER_EACH,
                TestFrameworkState.AFTER_ALL
            ]) {
                expect(TestFramework.registerObserver).toHaveBeenCalledWith(state, HookState.PRE, expect.any(Function))
                expect(TestFramework.registerObserver).toHaveBeenCalledWith(state, HookState.POST, expect.any(Function))
            }
        })

        // The gate write is Mocha-only, exactly as legacy gates it. Keyed rather than blanket
        // mock: the handler now reads the framework name off the instance too.
        const mockInstanceState = (frameworkName: string) => {
            vi.mocked(TestFramework.getState).mockImplementation((_i: any, key: string) =>
                (key === 'test_framework_name' ? frameworkName : 'hook-uuid-123') as any)
            vi.mocked(AutomationFramework.getState).mockImplementation((instance: any, key: string) =>
                (key.includes('session_id') ? 12345 : {}) as any)
        }

        it('captures the hook run uuid and opens the scan gate at hook start', async () => {
            mockInstanceState('WebdriverIO-mocha')
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)

            await accessibilityModule.onHookStart({ instance: mockTestInstance } as any)

            expect(accessibilityModule.currentHookRunUuid).toBe('hook-uuid-123')
            expect(accessibilityModule.accessibilityMap.get(12345)).toBe(true)
        })

        // 8-C. Discriminating: identical call, opposite answers. Mocha's beforeEach precedes
        // beforeTest so the re-open is harmless; cucumber's scenario boundary precedes its Before
        // hooks, so the same write would permanently force the gate open and defeat the
        // includeTagsInTestingScope / excludeTagsInTestingScope filtering.
        it('does NOT re-open the scan gate for cucumber — the per-test gate stands', async () => {
            mockInstanceState('WebdriverIO-cucumber')
            accessibilityModule.accessibilityMap.set(12345, false)

            await accessibilityModule.onHookStart({ instance: mockTestInstance } as any)

            expect(accessibilityModule.currentHookRunUuid).toBe('hook-uuid-123')
            expect(accessibilityModule.accessibilityMap.get(12345)).toBe(false)
        })

        it('re-opens a closed gate for mocha — the opposite answer on the same input', async () => {
            mockInstanceState('WebdriverIO-mocha')
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)
            accessibilityModule.accessibilityMap.set(12345, false)

            await accessibilityModule.onHookStart({ instance: mockTestInstance } as any)

            expect(accessibilityModule.accessibilityMap.get(12345)).toBe(true)
        })

        // SDK-8295: a hook's scans are attributed to the test it wraps, so a hook wrapping an
        // out-of-scope test must not re-open the gate onBeforeTest closed.
        it.each([
            ['before each', 'should search'],
            ['before all', 'should search'],
            ['after each', 'should search'],
            ['after all', 'should search']
        ])('keeps the gate closed in a "%s" hook wrapping an out-of-scope test', async (kind, testTitle) => {
            mockInstanceState('WebdriverIO-mocha')
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(false)
            accessibilityModule.accessibilityMap.set(12345, false)
            const options = { includeTagsInTestingScope: ['a11y'], excludeTagsInTestingScope: ['search'] }
            accessibilityModule.config = { accessibilityOptions: options }
            const hook = {
                title: `"${kind}" hook: wrappedHook for "${testTitle}"`,
                parent: 'Hook Suite',
                ctx: { currentTest: { title: testTitle, parent: { title: 'Wrapping Suite @a11y' } } }
            }

            await accessibilityModule.onHookStart({ instance: mockTestInstance, test: hook } as any)

            expect(shouldScanTestForAccessibility).toHaveBeenCalledWith('Wrapping Suite @a11y', testTitle, options)
            expect(accessibilityModule.accessibilityMap.get(12345)).toBe(false)
        })

        it('matches on the suite title alone when the hook wraps no test', async () => {
            mockInstanceState('WebdriverIO-mocha')
            vi.mocked(shouldScanTestForAccessibility).mockReturnValue(true)

            await accessibilityModule.onHookStart({ instance: mockTestInstance, test: { title: '"before all" hook', parent: 'Outer @a11y' } } as any)

            expect(shouldScanTestForAccessibility).toHaveBeenCalledWith('Outer @a11y', '', {})
            expect(accessibilityModule.accessibilityMap.get(12345)).toBe(true)
        })

        it('still captures the hook run uuid for cucumber (app-a11y hook-scan stamping)', async () => {
            mockInstanceState('WebdriverIO-cucumber')

            await accessibilityModule.onHookStart({ instance: mockTestInstance } as any)

            expect(accessibilityModule.currentHookRunUuid).toBe('hook-uuid-123')
        })

        it('does not open the scan gate when accessibility is disabled', async () => {
            accessibilityModule.accessibility = false
            mockInstanceState('WebdriverIO-mocha')

            await accessibilityModule.onHookStart({ instance: mockTestInstance } as any)

            expect(accessibilityModule.currentHookRunUuid).toBe('hook-uuid-123')
            expect(accessibilityModule.accessibilityMap.get(12345)).toBeUndefined()
        })

        it('clears the hook run uuid at hook end so later test-body scans are unstamped', async () => {
            accessibilityModule.currentHookRunUuid = 'hook-uuid-123'

            await accessibilityModule.onHookEnd()

            expect(accessibilityModule.currentHookRunUuid).toBeNull()
        })

        it('threads the hook run uuid into the app scan payload (thHookRunUuid)', async () => {
            accessibilityModule.accessibility = true
            accessibilityModule.isAppAccessibility = true
            mockBrowser.execute.mockResolvedValue({ scanned: true })

            await (accessibilityModule as any).performScanCli(mockBrowser, 'click', 'hook-uuid-99')

            expect(_getParamsForAppAccessibility).toHaveBeenCalledWith('click', undefined, 'hook-uuid-99', undefined)
        })

        it('passes no hook uuid for an ordinary (non-hook) app scan', async () => {
            accessibilityModule.accessibility = true
            accessibilityModule.isAppAccessibility = true
            mockBrowser.execute.mockResolvedValue({ scanned: true })

            await (accessibilityModule as any).performScanCli(mockBrowser, 'click')

            expect(_getParamsForAppAccessibility).toHaveBeenCalledWith('click', undefined, undefined, undefined)
        })
    })
})
