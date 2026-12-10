import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import AutomateModule from '../../../src/cli/modules/automateModule.js'
import TestFramework from '../../../src/cli/frameworks/testFramework.js'
import AutomationFramework from '../../../src/cli/frameworks/automationFramework.js'
import { TestFrameworkState } from '../../../src/cli/states/testFrameworkState.js'
import { AutomationFrameworkState } from '../../../src/cli/states/automationFrameworkState.js'
import { HookState } from '../../../src/cli/states/hookState.js'
import { TestFrameworkConstants } from '../../../src/cli/frameworks/constants/testFrameworkConstants.js'
import { BStackLogger } from '../../../src/cli/cliLogger.js'
import { isBrowserstackSession } from '../../../src/util.js'
import PerformanceTester from '../../../src/instrumentation/performance/performance-tester.js'
import { _fetch as fetch } from '../../../src/fetchWrapper.js'
import { BrowserstackCLI } from '../../../src/cli/index.js'
import type { Options } from '@wdio/types'

// Mock dependencies
vi.mock('../../../src/cli/frameworks/testFramework.js', () => ({
    default: {
        registerObserver: vi.fn(),
        setState: vi.fn(),
        getState: vi.fn(),
        getTrackedInstance: vi.fn()
    }
}))

vi.mock('../../../src/cli/index.js', () => ({
    BrowserstackCLI: {
        getInstance: vi.fn(() => ({ options: {} }))
    }
}))

vi.mock('../../../src/cli/frameworks/automationFramework.js', () => ({
    default: {
        getTrackedInstance: vi.fn(),
        getState: vi.fn(),
        getDriver: vi.fn()
    }
}))

vi.mock('../../../src/cli/cliLogger.js', () => ({
    BStackLogger: {
        info: vi.fn(),
        debug: vi.fn(),
        error: vi.fn()
    }
}))

vi.mock('../../../src/util.js', () => ({
    isBrowserstackSession: vi.fn(() => true),
    isTrue: vi.fn((value) => (value + '').toLowerCase() === 'true'),
    hasAppCap: vi.fn(() => false)
}))

vi.mock('../../../src/instrumentation/performance/performance-tester.js', () => ({
    default: {
        measureWrapper: vi.fn((event, fn) => fn)
    }
}))

vi.mock('../../../src/fetchWrapper.js', () => ({
    _fetch: vi.fn()
}))

describe('AutomateModule', () => {
    let automateModule: AutomateModule
    let mockConfig: Options.Testrunner
    let mockAutoInstance: any
    let mockBrowser: any
    let mockTestInstance: any

    beforeEach(() => {
        vi.clearAllMocks()

        mockConfig = {
            user: 'testuser',
            key: 'testkey'
        } as Options.Testrunner

        mockAutoInstance = {
            getId: vi.fn().mockReturnValue(1)
        }

        mockBrowser = {
            sessionId: 'test-session-id'
        }

        mockTestInstance = {
            getId: vi.fn().mockReturnValue(1)
        }

        // Setup AutomationFramework mocks
        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue(mockAutoInstance)
        vi.mocked(AutomationFramework.getDriver).mockReturnValue(mockBrowser)
        vi.mocked(AutomationFramework.getState).mockImplementation((instance, key) => {
            if (key === 'framework_session_id') {return 'test-session-id'}
            if (key.includes('CAPABILITIES')) {return { browserName: 'chrome' }}
            return {}
        })

        // Reset isBrowserstackSession to default
        vi.mocked(isBrowserstackSession).mockReturnValue(true)

        automateModule = new AutomateModule(mockConfig)
        // Mock the config property
        automateModule.config = {
            testContextOptions: {
                skipSessionName: false,
                skipSessionStatus: false
            },
            userName: 'testuser',
            accessKey: 'testkey'
        } as any
    })

    it('should create an instance with correct module name', () => {
        expect(automateModule).toBeInstanceOf(AutomateModule)
        expect(automateModule.getModuleName()).toBe('AutomateModule')
    })

    it('should register observers during construction', () => {
        // Clear previous calls from construction in beforeEach
        vi.mocked(TestFramework.registerObserver).mockClear()

        // Create new instance to test observer registration (constructor registers the observers)
        new AutomateModule(mockConfig)

        expect(TestFramework.registerObserver).toHaveBeenCalledTimes(9)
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
        expect(TestFramework.registerObserver).toHaveBeenCalledWith(
            AutomationFrameworkState.EXECUTE,
            HookState.POST,
            expect.any(Function)
        )
        expect(TestFramework.registerObserver).toHaveBeenCalledWith(
            TestFrameworkState.BEFORE_ALL,
            HookState.POST,
            expect.any(Function)
        )
        expect(TestFramework.registerObserver).toHaveBeenCalledWith(
            TestFrameworkState.AFTER_ALL,
            HookState.POST,
            expect.any(Function)
        )
        expect(TestFramework.registerObserver).toHaveBeenCalledWith(
            TestFrameworkState.BEFORE_EACH,
            HookState.POST,
            expect.any(Function)
        )
        expect(TestFramework.registerObserver).toHaveBeenCalledWith(
            TestFrameworkState.AFTER_EACH,
            HookState.POST,
            expect.any(Function)
        )
    })

    it('should have correct static MODULE_NAME', () => {
        expect(AutomateModule.MODULE_NAME).toBe('AutomateModule')
    })

    it('should initialize with browserStackConfig', () => {
        expect(automateModule.browserStackConfig).toBe(mockConfig)
    })

    it('should have logger property', () => {
        expect(automateModule.logger).toBeDefined()
    })

    it('should have onBeforeTest method', () => {
        expect(typeof automateModule.onBeforeTest).toBe('function')
    })

    it('should have onAfterTest method', () => {
        expect(typeof automateModule.onAfterTest).toBe('function')
    })

    it('should have onAfterExecute method', () => {
        expect(typeof automateModule.onAfterExecute).toBe('function')
    })

    it('should have markSessionName method', () => {
        expect(typeof automateModule.markSessionName).toBe('function')
    })

    it('should handle onBeforeTest with basic args', async () => {
        const mockArgs = {
            instance: mockTestInstance,
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onBeforeTest(mockArgs)

        expect(TestFramework.setState).toHaveBeenCalled()
    })

    it('should skip session name update when skipSessionName is true', async () => {
        (automateModule.config as any).testContextOptions.skipSessionName = true
        const mockArgs = {
            instance: mockTestInstance,
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onBeforeTest(mockArgs)

        expect(TestFramework.setState).not.toHaveBeenCalled()
    })

    it('should skip session name update when not a BrowserStack session', async () => {
        vi.mocked(isBrowserstackSession).mockReturnValue(false)
        const mockArgs = {
            instance: mockTestInstance,
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onBeforeTest(mockArgs)

        expect(TestFramework.setState).not.toHaveBeenCalled()
    })

    it('should handle onAfterTest with basic args', async () => {
        const mockArgs = {
            instance: mockTestInstance,
            result: { error: null, passed: true },
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onAfterTest(mockArgs)

        expect(TestFramework.setState).toHaveBeenCalledTimes(2) // status and reason
    })

    it('names the session created by a mid-test reload (SDK-7270)', async () => {
        // browser.reloadSession() from the test body runs AFTER mocha's EVENT_TEST_BEGIN, so
        // onBeforeTest named the old session and the replacement was never registered.
        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        const mockArgs = {
            instance: mockTestInstance,
            result: { error: null, passed: true },
            test: { title: 'test title', parent: 'suite title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onBeforeTest(mockArgs)

        // service.onReload repoints KEY_FRAMEWORK_SESSION_ID at the replacement session.
        vi.mocked(AutomationFramework.getState).mockImplementation((instance, key) => {
            if (key === 'framework_session_id') {return 'reloaded-session-id'}
            if (key.includes('CAPABILITIES')) {return { browserName: 'chrome' }}
            return {}
        })
        vi.mocked(fetch).mockClear()

        await automateModule.onAfterTest(mockArgs)

        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('sessions/reloaded-session-id.json'),
            expect.objectContaining({ method: 'PUT', body: JSON.stringify({ name: 'suite title - test title' }) })
        )
    })

    it('issues no extra name call when the session is unchanged across the test (SDK-7270 de-dupe)', async () => {
        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        const mockArgs = {
            instance: mockTestInstance,
            result: { error: null, passed: true },
            test: { title: 'test title', parent: 'suite title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onBeforeTest(mockArgs)
        vi.mocked(fetch).mockClear()

        await automateModule.onAfterTest(mockArgs)

        // appliedName de-dupes — steady state must cost zero additional API calls.
        expect(fetch).not.toHaveBeenCalled()
    })

    it('still names a mid-test-reload session when skipSessionStatus is true (SDK-7270 guard independence)', async () => {
        // Naming and status are independent options; a status flag must not gate the name repair.
        (automateModule.config as any).testContextOptions.skipSessionStatus = true
        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        const mockArgs = {
            instance: mockTestInstance,
            result: { error: null, passed: true },
            test: { title: 'test title', parent: 'suite title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onBeforeTest(mockArgs)

        vi.mocked(AutomationFramework.getState).mockImplementation((instance, key) => {
            if (key === 'framework_session_id') {return 'reloaded-session-id'}
            if (key.includes('CAPABILITIES')) {return { browserName: 'chrome' }}
            return {}
        })
        vi.mocked(fetch).mockClear()

        await automateModule.onAfterTest(mockArgs)

        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('sessions/reloaded-session-id.json'),
            expect.objectContaining({ method: 'PUT', body: JSON.stringify({ name: 'suite title - test title' }) })
        )
    })

    it('still status-marks a skipSessionName session, and sends no name', async () => {
        // `setSessionName: false` suppresses the NAME only. Legacy gates its `after()` status block
        // on setSessionStatus alone, and marks `passed` with an empty name — measured on BOTH
        // frameworks' legacy arms. This test previously asserted the opposite (no traffic at all),
        // which encoded the CLI's own behaviour rather than parity with legacy, and left every
        // CLI-flow session unmarked whenever a user opted out of naming.
        (automateModule.config as any).testContextOptions.skipSessionName = true
        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        const mockArgs = {
            instance: mockTestInstance,
            result: { error: null, passed: true },
            test: { title: 'test title', parent: 'suite title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onBeforeTest(mockArgs)
        await automateModule.onAfterTest(mockArgs)
        vi.mocked(fetch).mockClear()

        await automateModule.onAfterExecute()

        const bodies = vi.mocked(fetch).mock.calls.map(([, init]) => (init as { body: string }).body)
        // exactly one call, and it is the status mark — no name field anywhere
        expect(bodies).toHaveLength(1)
        expect(JSON.parse(bodies[0])).not.toHaveProperty('name')
        expect(JSON.parse(bodies[0]).status).toBe('passed')
    })

    it('should skip session status update when skipSessionStatus is true', async () => {
        (automateModule.config as any).testContextOptions.skipSessionStatus = true
        const mockArgs = {
            instance: mockTestInstance,
            result: { error: null, passed: true },
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onAfterTest(mockArgs)

        expect(TestFramework.setState).not.toHaveBeenCalled()
    })

    it('should skip session status update when not a BrowserStack session', async () => {
        vi.mocked(isBrowserstackSession).mockReturnValue(false)
        const mockArgs = {
            instance: mockTestInstance,
            result: { error: null, passed: true },
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onAfterTest(mockArgs)

        expect(TestFramework.setState).not.toHaveBeenCalled()
    })

    it('should handle failed test result correctly', async () => {
        const mockArgs = {
            instance: mockTestInstance,
            result: { error: new Error('Test failed'), passed: false },
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await automateModule.onAfterTest(mockArgs)

        expect(TestFramework.setState).toHaveBeenCalledWith(
            mockTestInstance,
            'automate_session_status',
            'failed'
        )
        expect(TestFramework.setState).toHaveBeenCalledWith(
            mockTestInstance,
            'automate_session_reason',
            'Test failed'
        )
    })

    it('should handle onAfterExecute', async () => {
        // Setup session data by calling onBeforeTest and onAfterTest
        const testArgs = {
            instance: mockTestInstance,
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        const resultArgs = {
            instance: mockTestInstance,
            result: { error: null, passed: true },
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        // Simulate test lifecycle to populate sessionMap
        await automateModule.onBeforeTest(testArgs)
        await automateModule.onAfterTest(resultArgs)

        await automateModule.onAfterExecute()

        // onAfterExecute should complete without error
        expect(true).toBe(true)
    })

    it('should handle onAfterExecute with failed tests', async () => {
        const testArgs = {
            instance: mockTestInstance,
            test: { title: 'failed test' },
            suiteTitle: 'failed suite'
        }

        const resultArgs = {
            instance: mockTestInstance,
            result: { error: new Error('Test failed'), passed: false },
            test: { title: 'failed test' },
            suiteTitle: 'failed suite'
        }

        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        await automateModule.onBeforeTest(testArgs)
        await automateModule.onAfterTest(resultArgs)

        await automateModule.onAfterExecute()

        // onAfterExecute should complete without error
        expect(true).toBe(true)
    })

    it('should handle markSessionName with basic params', async () => {
        const sessionId = 'test-session-id'
        const sessionName = 'test-session-name'
        const config = { user: 'testuser', key: 'testkey' }

        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        await automateModule.markSessionName(sessionId, sessionName, config)

        expect(PerformanceTester.measureWrapper).toHaveBeenCalled()
        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('automate/sessions'),
            expect.objectContaining({
                method: 'PUT',
                headers: expect.objectContaining({
                    Authorization: expect.stringContaining('Basic'),
                    'Content-Type': 'application/json'
                }),
                body: JSON.stringify({ name: sessionName })
            })
        )
    })

    it('should handle markSessionName for App Automate', async () => {
        (automateModule.config as any).app = 'test-app'
        const sessionId = 'test-session-id'
        const sessionName = 'test-session-name'
        const config = { user: 'testuser', key: 'testkey' }

        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        await automateModule.markSessionName(sessionId, sessionName, config)

        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('app-automate/sessions'),
            expect.any(Object)
        )
    })

    it('should handle markSessionStatus with basic params', async () => {
        const sessionId = 'test-session-id'
        const sessionStatus = 'passed' as const
        const config = { user: 'testuser', key: 'testkey' }

        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        await automateModule.markSessionStatus(sessionId, sessionStatus, undefined, config)

        expect(PerformanceTester.measureWrapper).toHaveBeenCalled()
        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('automate/sessions'),
            expect.objectContaining({
                method: 'PUT',
                body: JSON.stringify({ status: sessionStatus })
            })
        )
    })

    it('should handle markSessionStatus with error message', async () => {
        const sessionId = 'test-session-id'
        const sessionStatus = 'failed' as const
        const errorMessage = 'Test failed with error'
        const config = { user: 'testuser', key: 'testkey' }

        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        await automateModule.markSessionStatus(sessionId, sessionStatus, errorMessage, config)

        expect(fetch).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({
                body: JSON.stringify({
                    status: sessionStatus,
                    reason: errorMessage
                })
            })
        )
    })

    it('routes markSessionName to the App Automate endpoint when skipAppOverride is true and no app is set', async () => {
        (automateModule.config as any).app = undefined
        ;(automateModule.config as any).skipAppOverride = true

        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        await automateModule.markSessionName('test-session-id', 'test-session-name', { user: 'testuser', key: 'testkey' })

        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('app-automate/sessions'),
            expect.any(Object)
        )
    })

    it('routes markSessionStatus to the App Automate endpoint when skipAppOverride is true and no app is set', async () => {
        (automateModule.config as any).app = undefined
        ;(automateModule.config as any).skipAppOverride = true

        vi.mocked(fetch).mockResolvedValue({
            json: vi.fn().mockResolvedValue({ success: true })
        } as any)

        await automateModule.markSessionStatus('test-session-id', 'passed', undefined, { user: 'testuser', key: 'testkey' })

        expect(fetch).toHaveBeenCalledWith(
            expect.stringContaining('app-automate/sessions'),
            expect.objectContaining({ method: 'PUT' })
        )
    })

    it('should handle onBeforeTest with skipSessionName enabled', async () => {
        const configWithSkip = {
            ...mockConfig,
            testContextOptions: { skipSessionName: true }
        }
        const moduleWithSkip = new AutomateModule(configWithSkip)
        moduleWithSkip.config = configWithSkip

        const mockArgs = {
            instance: mockTestInstance,
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await moduleWithSkip.onBeforeTest(mockArgs)

        expect(TestFramework.setState).not.toHaveBeenCalled()
    })

    it('should handle onAfterTest with skipSessionStatus enabled', async () => {
        const configWithSkip = {
            ...mockConfig,
            testContextOptions: { skipSessionStatus: true }
        }
        const moduleWithSkip = new AutomateModule(configWithSkip)
        moduleWithSkip.config = configWithSkip

        const mockArgs = {
            instance: mockTestInstance,
            result: { error: null, passed: true },
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await moduleWithSkip.onAfterTest(mockArgs)

        expect(TestFramework.setState).not.toHaveBeenCalled()
    })

    it('should handle onAfterTest with failed test result', async () => {
        const mockArgs = {
            instance: {},
            result: { error: new Error('Test failed'), passed: false },
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await expect(automateModule.onAfterTest(mockArgs)).resolves.toBeUndefined()
    })

    it('should handle onBeforeTest with missing test title', async () => {
        const mockArgs = {
            instance: {},
            test: {},
            suiteTitle: 'suite title'
        }

        await expect(automateModule.onBeforeTest(mockArgs)).resolves.toBeUndefined()
    })

    it('should handle onAfterTest with missing result', async () => {
        const mockArgs = {
            instance: {},
            result: { error: null, passed: true }, // Provide basic result structure
            test: { title: 'test title' },
            suiteTitle: 'suite title'
        }

        await expect(automateModule.onAfterTest(mockArgs)).resolves.toBeUndefined()
    })

    it('should handle error scenarios gracefully', async () => {
        // Test with empty sessionId
        await expect(automateModule.markSessionName('', 'test-name', { user: 'test', key: 'test' })).resolves.toBeUndefined()

        // Test with null sessionName
        await expect(automateModule.markSessionName('test-id', null as any, { user: 'test', key: 'test' })).resolves.toBeUndefined()

        // Test with undefined config
        await expect(automateModule.markSessionName('test-id', 'test-name', undefined as any)).resolves.toBeUndefined()
    })

    it('should handle creation without browserStackConfig', () => {
        const moduleWithoutConfig = new AutomateModule(undefined as any)
        expect(moduleWithoutConfig).toBeInstanceOf(AutomateModule)
        expect(moduleWithoutConfig.getModuleName()).toBe('AutomateModule')
    })
})

describe('AutomateModule testResults keying (SDK-7414)', () => {
    let automateModule: AutomateModule
    let mockTestInstance: any

    const FEATURE = 'A cucumber feature'

    // A cucumber test view carries fullName (the scenario); a mocha one never does.
    const cucumberTest = (scenario: string) => ({ title: scenario, fullName: scenario, parent: FEATURE })
    const mochaTest = (title: string) => ({ title, parent: FEATURE })

    const afterTest = (test: any, passed: boolean) => ({
        instance: mockTestInstance,
        result: { error: passed ? null : new Error(`${test.title} failed`), passed },
        test,
        suiteTitle: FEATURE
    })

    const sessionData = () => (automateModule as any).sessionMap.get('test-session-id')

    beforeEach(() => {
        vi.clearAllMocks()

        const mockAutoInstance = { getId: vi.fn().mockReturnValue(1) }
        mockTestInstance = { getId: vi.fn().mockReturnValue(1) }

        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue(mockAutoInstance)
        vi.mocked(AutomationFramework.getDriver).mockReturnValue({ sessionId: 'test-session-id' })
        vi.mocked(AutomationFramework.getState).mockImplementation((instance, key) => {
            if (key === 'framework_session_id') {return 'test-session-id'}
            if (key.includes('CAPABILITIES')) {return { browserName: 'chrome' }}
            return {}
        })
        vi.mocked(isBrowserstackSession).mockReturnValue(true)
        vi.mocked(fetch).mockResolvedValue({ json: vi.fn().mockResolvedValue({ success: true }) } as any)

        automateModule = new AutomateModule({ user: 'testuser', key: 'testkey' } as Options.Testrunner)
        automateModule.config = {
            testContextOptions: { skipSessionName: false, skipSessionStatus: false },
            userName: 'testuser',
            accessKey: 'testkey'
        } as any
    })

    // The defect: every scenario in a feature shares the session name, so keying testResults on it
    // collapsed N scenarios into one last-write-wins entry and a trailing pass hid earlier failures.
    it('keeps one entry per scenario for cucumber, so a trailing pass cannot mask an earlier failure', async () => {
        await automateModule.onAfterTest(afterTest(cucumberTest('scenario one fails'), false))
        await automateModule.onAfterTest(afterTest(cucumberTest('scenario two passes'), true))

        const results = sessionData().testResults
        expect([...results.keys()]).toEqual(['scenario one fails', 'scenario two passes'])
        expect(results.size).toBe(2)
        expect([...results.values()].map((r: any) => r.status)).toEqual(['failed', 'passed'])
        // the session NAME stays the feature title even though the keys do not.
        expect(sessionData().lastTestName).toBe(FEATURE)
    })

    // The discriminating pair: identical input shape, opposite answers through the resultKey branch.
    it('keys on the scenario for cucumber and leaves the key unchanged for mocha', async () => {
        await automateModule.onAfterTest(afterTest(cucumberTest('a scenario'), true))
        const cucumberKey = [...sessionData().testResults.keys()][0]
        const cucumberName = sessionData().lastTestName

        vi.clearAllMocks()
        vi.mocked(AutomationFramework.getDriver).mockReturnValue({ sessionId: 'test-session-id' })
        vi.mocked(AutomationFramework.getState).mockImplementation((instance, key) => {
            if (key === 'framework_session_id') {return 'test-session-id'}
            if (key.includes('CAPABILITIES')) {return { browserName: 'chrome' }}
            return {}
        })
        vi.mocked(isBrowserstackSession).mockReturnValue(true)
        vi.mocked(fetch).mockResolvedValue({ json: vi.fn().mockResolvedValue({ success: true }) } as any)
        ;(automateModule as any).sessionMap = new Map()

        await automateModule.onAfterTest(afterTest(mochaTest('a test'), true))
        const mochaKey = [...sessionData().testResults.keys()][0]
        const mochaName = sessionData().lastTestName

        expect(cucumberKey).toBe('a scenario')
        expect(cucumberKey).not.toBe(cucumberName)
        expect(mochaKey).toBe(mochaName)
        expect(mochaKey).toBe(`${FEATURE} - a test`)
    })
})

const cucumberInstance = { framework: 'WebdriverIO-cucumber' }
const mochaInstance = { framework: 'WebdriverIO-mocha' }

function stateFor(instance: unknown, key: string) {
    if (key === TestFrameworkConstants.KEY_TEST_FRAMEWORK_NAME) {
        return (instance as { framework: string }).framework
    }
    if (key === TestFrameworkConstants.KEY_HOOKS_FINISHED) {
        return new Map([['BEFORE_ALL', [{ [TestFrameworkConstants.KEY_HOOK_NAME]: 'BEFORE_ALL for Login' }]]])
    }
    return undefined
}

function newModule(config: Record<string, unknown> = {}) {
    const mod = new AutomateModule({ user: 'u', key: 'k' } as Options.Testrunner)
    mod.config = {
        testContextOptions: { skipSessionName: false, skipSessionStatus: false },
        userName: 'testuser',
        accessKey: 'testkey',
        ...config
    } as never

    return mod
}

describe('AutomateModule — session marking', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue({} as never)
        vi.mocked(AutomationFramework.getState).mockImplementation((_i, key) =>
            key === 'framework_session_id' ? 'sess-1' : ({} as never))
        vi.mocked(TestFramework.getState).mockImplementation((instance, key) => stateFor(instance, key))
        vi.mocked(fetch).mockResolvedValue({ json: async () => ({ ok: true }) } as never)
        delete process.env.BROWSERSTACK_TURBOSCALE_INTERNAL
    })

    afterEach(() => {
        delete process.env.BROWSERSTACK_TURBOSCALE_INTERNAL
    })

    // Discriminating: the same call yields opposite verbs and different hosts on the flag alone.
    describe('turboscale routes to its own API with PATCH', () => {
        it('PATCHes the turboscale endpoint when turboScale is configured', async () => {
            const mod = newModule({ turboScale: true })
            await mod.markSessionStatus('sess-1', 'passed', undefined, { user: 'u', key: 'k' })

            const [url, options] = vi.mocked(fetch).mock.calls[0]
            expect(url).toBe('https://api.browserstack.com/automate-turboscale/v1/sessions/sess-1.json')
            expect((options as { method: string }).method).toBe('PATCH')
        })

        it('PUTs the automate endpoint when turboScale is not configured', async () => {
            const mod = newModule()
            await mod.markSessionStatus('sess-1', 'passed', undefined, { user: 'u', key: 'k' })

            const [url, options] = vi.mocked(fetch).mock.calls[0]
            expect(url).toBe('https://api.browserstack.com/automate/sessions/sess-1.json')
            expect((options as { method: string }).method).toBe('PUT')
        })

        it('takes precedence over app-automate, mirroring legacy assignment order', async () => {
            const mod = newModule({ turboScale: true, app: 'bs://app' })
            await mod.markSessionStatus('sess-1', 'failed', 'boom', { user: 'u', key: 'k' })

            expect(vi.mocked(fetch).mock.calls[0][0]).toContain('/automate-turboscale/v1/sessions/')
        })
    })

    // A build-level hook has no test tied to it, so its failure reaches the verdict only here.
    // Discriminating: the same failing hook fails cucumber and leaves mocha untouched.
    describe('build-level hook failures reach the session verdict', () => {
        const failing = { passed: false, error: new Error('BeforeAll blew up') }

        const runScenario = (mod: AutomateModule, passed: boolean) => mod.onAfterTest({
            instance: cucumberInstance,
            result: { error: passed ? null : new Error('step failed'), passed },
            test: { title: 'a scenario', fullName: 'Feature: a scenario' },
            suiteTitle: 'Feature'
        })

        const statusBody = () => {
            const call = vi.mocked(fetch).mock.calls.find(([, o]) =>
                JSON.parse((o as { body: string }).body).status !== undefined)

            return call ? JSON.parse((call[1] as { body: string }).body) : undefined
        }

        // Every Examples row of an outline whose title carries no placeholder shares one pickle
        // name, so keying the results map on the name drops the failing row.
        it('keeps both rows of a Scenario Outline that share a name', async () => {
            const mod = newModule()
            let row = 0
            vi.mocked(TestFramework.getState).mockImplementation((instance, key) =>
                key === TestFrameworkConstants.KEY_TEST_UUID ? `row-${++row}` : stateFor(instance, key))

            await runScenario(mod, false)
            await runScenario(mod, true)
            await mod.onAfterExecute()

            expect(statusBody().status).toBe('failed')
        })

        it('marks the session failed for cucumber when a BeforeAll fails', async () => {
            const mod = newModule()
            await mod.onBuildLevelHookEnd('BEFORE_ALL', { instance: cucumberInstance, result: failing })
            await mod.onAfterExecute()

            expect(statusBody().status).toBe('failed')
            expect(statusBody().reason).toBe('BeforeAll blew up')
        })

        it('names the hook in the failure reason when several fail', async () => {
            const mod = newModule()
            await mod.onBuildLevelHookEnd('BEFORE_ALL', { instance: cucumberInstance, result: failing })
            await mod.onBuildLevelHookEnd('AFTER_ALL', { instance: cucumberInstance, result: { passed: false, error: new Error('teardown') } })
            await mod.onAfterExecute()

            expect(statusBody().reason).toContain('BEFORE_ALL for Login')
        })

        it('does not record a mocha hook — mocha goes through onMochaHookEnd', async () => {
            const mod = newModule()
            await mod.onBuildLevelHookEnd('BEFORE_ALL', { instance: mochaInstance, result: failing })
            await mod.onAfterExecute()

            expect(fetch).not.toHaveBeenCalled()
        })

        it('records nothing when the hook passed', async () => {
            const mod = newModule()
            await mod.onBuildLevelHookEnd('BEFORE_ALL', { instance: cucumberInstance, result: { passed: true } })
            await mod.onAfterExecute()

            expect(fetch).not.toHaveBeenCalled()
        })

        it('keeps the session PASSED under ignoreHooksStatus once a scenario has run', async () => {
            const mod = newModule()
            await runScenario(mod, true)
            await mod.onBuildLevelHookEnd('AFTER_ALL', { instance: cucumberInstance, result: failing, ignoreHooksStatus: true })
            await mod.onAfterExecute()

            expect(statusBody()).toEqual({ status: 'passed' })
        })

        // Zero scenarios is legacy's `!_specsRan` arm, which marks failed regardless of the flag.
        // Discriminating against the case above: same hook, same flag, opposite verdicts.
        it('marks the session FAILED under ignoreHooksStatus when no scenario ran', async () => {
            const mod = newModule()
            await mod.onBuildLevelHookEnd('BEFORE_ALL', { instance: cucumberInstance, result: failing, ignoreHooksStatus: true })
            await mod.onAfterExecute()

            expect(statusBody().status).toBe('failed')
        })

        it('respects skipSessionStatus', async () => {
            const mod = newModule({ testContextOptions: { skipSessionName: false, skipSessionStatus: true } })
            await mod.onBuildLevelHookEnd('BEFORE_ALL', { instance: cucumberInstance, result: failing })
            await mod.onAfterExecute()

            expect(fetch).not.toHaveBeenCalled()
        })
    })
})

describe('AutomateModule — mocha hook failures reach the session verdict', () => {
    const failing = { passed: false, error: new Error('before hook boom') }

    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue({} as never)
        vi.mocked(AutomationFramework.getState).mockImplementation((_i, key) =>
            key === 'framework_session_id' ? 'sess-1' : ({} as never))
        vi.mocked(TestFramework.getState).mockImplementation((instance, key) => stateFor(instance, key))
        vi.mocked(isBrowserstackSession).mockReturnValue(true)
        vi.mocked(fetch).mockResolvedValue({ json: async () => ({ ok: true }) } as never)
    })

    const runTest = (mod: AutomateModule, result: Record<string, unknown>) => mod.onAfterTest({
        instance: mochaInstance,
        result,
        test: { title: 'a test', parent: 'Suite' },
        suiteTitle: 'Suite'
    })

    const statusBody = () => {
        const call = vi.mocked(fetch).mock.calls.find(([, o]) =>
            JSON.parse((o as { body: string }).body).status !== undefined)

        return call ? JSON.parse((call[1] as { body: string }).body) : undefined
    }

    // The aborted tests arrive as skipped, which onAfterTest counts as passed.
    it('marks the session failed when a before-all hook fails and its tests are skipped', async () => {
        const mod = newModule()
        await mod.onMochaHookEnd('BEFORE_ALL', { instance: mochaInstance, result: failing })
        await runTest(mod, { passed: false, skipped: true })
        await runTest(mod, { passed: false, skipped: true })
        await mod.onAfterExecute()

        expect(statusBody().status).toBe('failed')
        expect(statusBody().reason).toBe('before hook boom')
    })

    it.each(['BEFORE_EACH', 'AFTER_EACH', 'AFTER_ALL'])('marks the session failed when a %s hook fails after a passing test', async (hookKey) => {
        const mod = newModule()
        await runTest(mod, { passed: true })
        await mod.onMochaHookEnd(hookKey, { instance: mochaInstance, result: failing })
        await mod.onAfterExecute()

        expect(statusBody().status).toBe('failed')
    })

    it('does not fail the session for a this.skip() hook', async () => {
        const mod = newModule()
        await runTest(mod, { passed: true })
        await mod.onMochaHookEnd('BEFORE_EACH', { instance: mochaInstance, result: { passed: false, skipped: true } })
        await mod.onMochaHookEnd('BEFORE_EACH', { instance: mochaInstance, result: { passed: false, error: new Error('sync skip; aborting execution') } })
        await mod.onAfterExecute()

        expect(statusBody()).toEqual({ status: 'passed' })
    })

    it('records nothing when the hook passed', async () => {
        const mod = newModule()
        await runTest(mod, { passed: true })
        await mod.onMochaHookEnd('BEFORE_ALL', { instance: mochaInstance, result: { passed: true } })
        await mod.onAfterExecute()

        expect(statusBody()).toEqual({ status: 'passed' })
    })

    it('ignores cucumber hooks — those go through onBuildLevelHookEnd', async () => {
        const mod = newModule()
        await mod.onMochaHookEnd('BEFORE_ALL', { instance: cucumberInstance, result: failing })
        await mod.onAfterExecute()

        expect(fetch).not.toHaveBeenCalled()
    })

    it('keeps the session PASSED under ignoreHooksStatus once a test has run', async () => {
        const mod = newModule()
        await runTest(mod, { passed: true })
        await mod.onMochaHookEnd('AFTER_EACH', { instance: mochaInstance, result: failing, ignoreHooksStatus: true })
        await mod.onAfterExecute()

        expect(statusBody()).toEqual({ status: 'passed' })
    })

    // Skipped tests are not "ran" — same flag as above, opposite verdict.
    it('marks the session FAILED under ignoreHooksStatus when every test was aborted', async () => {
        const mod = newModule()
        await mod.onMochaHookEnd('BEFORE_ALL', { instance: mochaInstance, result: failing, ignoreHooksStatus: true })
        await runTest(mod, { passed: false, skipped: true })
        await mod.onAfterExecute()

        expect(statusBody().status).toBe('failed')
    })

    it('still fails a test failure under ignoreHooksStatus', async () => {
        const mod = newModule()
        await runTest(mod, { passed: false, error: new Error('assertion') })
        await mod.onMochaHookEnd('AFTER_EACH', { instance: mochaInstance, result: failing, ignoreHooksStatus: true })
        await mod.onAfterExecute()

        expect(statusBody().status).toBe('failed')
        expect(statusBody().reason).toBe('assertion')
    })

    it('respects skipSessionStatus', async () => {
        const mod = newModule({ testContextOptions: { skipSessionName: false, skipSessionStatus: true } })
        await mod.onMochaHookEnd('BEFORE_ALL', { instance: mochaInstance, result: failing })
        await mod.onAfterExecute()

        expect(fetch).not.toHaveBeenCalled()
    })

    it('does not mark a non-BrowserStack session', async () => {
        vi.mocked(isBrowserstackSession).mockReturnValue(false)
        const mod = newModule()
        await mod.onMochaHookEnd('BEFORE_ALL', { instance: mochaInstance, result: failing })
        await mod.onAfterExecute()

        expect(fetch).not.toHaveBeenCalled()
    })

    // Legacy `_specsRan` is worker-scoped and survives reloadSession.
    it('keeps a post-reload session PASSED under ignoreHooksStatus when a test ran on an earlier session', async () => {
        const mod = newModule()
        await runTest(mod, { passed: true })
        vi.mocked(AutomationFramework.getState).mockImplementation((_i, key) =>
            key === 'framework_session_id' ? 'sess-2' : ({} as never))
        await mod.onMochaHookEnd('AFTER_ALL', { instance: mochaInstance, result: failing, ignoreHooksStatus: true })
        await mod.onAfterExecute()

        const bodies = vi.mocked(fetch).mock.calls
            .filter(([url]) => String(url).includes('sess-2'))
            .map(([, o]) => JSON.parse((o as { body: string }).body))
            .filter(b => b.status !== undefined)
        expect(bodies).toEqual([{ status: 'passed' }])
    })
})

describe('AutomateModule preferScenarioName', () => {
    const register = (mod: AutomateModule, lastTestName: string, seed: Record<string, unknown> = {}) => {
        (mod['sessionMap'] as Map<string, Record<string, unknown>>)
            .set('sess-1', { lastTestName, testResults: new Map(), scenariosRan: 0, ...seed })
    }

    const namesPUT = () => vi.mocked(fetch).mock.calls.map(([, init]) => {
        try {
            return JSON.parse((init as { body: string }).body).name
        } catch {
            return undefined
        }
    })

    const runScenario = (mod: AutomateModule, result: Record<string, unknown> = {}) => mod.onAfterTest({
        instance: cucumberInstance,
        result: { error: null, passed: true, ...result },
        test: { title: 'Can log in', fullName: 'Can log in' },
        suiteTitle: 'Login Feature',
        preferScenarioName: true
    })

    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(isBrowserstackSession).mockReturnValue(true)
        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue({} as never)
        vi.mocked(AutomationFramework.getState).mockImplementation((_i, key) =>
            key === 'framework_session_id' ? 'sess-1' : ({} as never))
        vi.mocked(TestFramework.getState).mockImplementation((instance, key) => stateFor(instance, key))
        vi.mocked(fetch).mockResolvedValue({ json: async () => ({ ok: true }) } as never)
    })

    it('renames to the scenario name when exactly one scenario ran', async () => {
        const mod = newModule()
        register(mod, 'Login Feature', { scenariosRan: 1, lastScenarioName: 'Can log in', preferScenarioName: true })

        await mod.onAfterExecute()

        expect(namesPUT()).toContain('Can log in')
    })

    // The `=== 1` exactness legacy applies — a `>= 1` here renames every multi-scenario feature.
    it('keeps the feature name when two scenarios ran', async () => {
        const mod = newModule()
        register(mod, 'Login Feature', { scenariosRan: 2, lastScenarioName: 'Second scenario', preferScenarioName: true })

        await mod.onAfterExecute()

        expect(namesPUT()).not.toContain('Second scenario')
        expect(namesPUT()).toContain('Login Feature')
    })

    it('keeps the feature name when the flag is absent', async () => {
        const mod = newModule()
        register(mod, 'Login Feature', { scenariosRan: 1, lastScenarioName: 'Can log in' })

        await mod.onAfterExecute()

        expect(namesPUT()).not.toContain('Can log in')
    })

    it('honours setSessionName: false and issues no rename', async () => {
        const mod = newModule({ testContextOptions: { skipSessionName: true, skipSessionStatus: false } })
        register(mod, 'Login Feature', { scenariosRan: 1, lastScenarioName: 'Can log in', preferScenarioName: true })

        await mod.onAfterExecute()

        expect(namesPUT()).not.toContain('Can log in')
    })

    // A skipped scenario is not a scenario that ran; legacy's counter is gated the same way.
    // Paired with the next test, which is what makes this one able to fail.
    it('does not count a skipped scenario', async () => {
        const mod = newModule()
        register(mod, 'Login Feature')

        await runScenario(mod, { skipped: true })
        await mod.onAfterExecute()

        expect(namesPUT()).not.toContain('Can log in')
    })

    it('counts a scenario that actually ran', async () => {
        const mod = newModule()
        register(mod, 'Login Feature')

        await runScenario(mod)
        await mod.onAfterExecute()

        expect(namesPUT()).toContain('Can log in')
    })

    // The rename is a NAME decision, so opting out of session status must not disable it.
    it('renames even when setSessionStatus is false', async () => {
        const mod = newModule({ testContextOptions: { skipSessionName: false, skipSessionStatus: true } })
        register(mod, 'Login Feature')

        await runScenario(mod)
        await mod.onAfterExecute()

        expect(namesPUT()).toContain('Can log in')
    })
})

describe('AutomateModule — jasmine session verdict', () => {
    let automateModule: AutomateModule
    const putBodies = () => vi.mocked(fetch).mock.calls.map(([url, opts]) => [String(url).split('/sessions/')[1], JSON.parse((opts as { body: string }).body)])
    const inputs = (overrides: Record<string, unknown> = {}) => ({
        result: 0, specsRan: true, failReasons: [], pureTestFailReasons: [], hookFailReasons: [], ...overrides
    })
    const verdict = (overrides: Record<string, unknown>, ignoreHooksStatus: boolean) =>
        (automateModule as any).jasmineVerdict(inputs(overrides), ignoreHooksStatus)

    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue({} as any)
        vi.mocked(AutomationFramework.getDriver).mockReturnValue({ sessionId: 'live' } as any)
        vi.mocked(AutomationFramework.getState).mockImplementation((_i, key) => key === 'framework_session_id' ? 'live' : {})
        vi.mocked(isBrowserstackSession).mockReturnValue(true)
        vi.mocked(fetch).mockResolvedValue({ json: async () => ({}) } as any)
        automateModule = new AutomateModule({} as Options.Testrunner)
        automateModule.config = {
            testContextOptions: { skipSessionName: false, skipSessionStatus: false },
            userName: 'u',
            accessKey: 'k'
        } as any
    })

    describe('jasmineVerdict (legacy service.after())', () => {
        it('passes a clean run with no reason, whatever ignoreHooksStatus says', () => {
            expect(verdict({}, false)).toEqual({ status: 'passed' })
            expect(verdict({}, true)).toEqual({ status: 'passed' })
        })

        it('fails a runner-clean run on any recorded reason, joined in order', () => {
            expect(verdict({ failReasons: ['beforeAll hook failure', 'boom'], pureTestFailReasons: ['boom'], hookFailReasons: ['beforeAll hook failure'] }, false))
                .toEqual({ status: 'failed', reason: 'beforeAll hook failure\nboom' })
        })

        it('under ignoreHooksStatus judges a runner-clean run on its pure test failures only', () => {
            expect(verdict({ hookFailReasons: ['afterAll hook failure'] }, true)).toEqual({ status: 'passed' })
            expect(verdict({ failReasons: ['boom'], pureTestFailReasons: ['boom'], hookFailReasons: ['afterAll hook failure'] }, true))
                .toEqual({ status: 'failed', reason: 'boom' })
        })

        it('under ignoreHooksStatus passes a runner-failed run whose only failures are hooks', () => {
            expect(verdict({ result: 2, hookFailReasons: ['beforeEach hook failure'] }, true)).toEqual({ status: 'passed' })
        })

        it('under ignoreHooksStatus fails a runner-failed run with pure failures, on those reasons', () => {
            expect(verdict({ result: 1, failReasons: ['boom'], pureTestFailReasons: ['boom'], hookFailReasons: ['hook'] }, true))
                .toEqual({ status: 'failed', reason: 'boom' })
        })

        it('under ignoreHooksStatus fails a runner-failed run with no recorded failure, with no reason', () => {
            expect(verdict({ result: 1 }, true)).toEqual({ status: 'failed', reason: undefined })
        })

        it('fails a runner-failed run with every recorded reason when hooks count', () => {
            expect(verdict({ result: 1, failReasons: ['beforeEach hook failure', 'boom'], pureTestFailReasons: ['boom'], hookFailReasons: ['beforeEach hook failure'] }, false))
                .toEqual({ status: 'failed', reason: 'beforeEach hook failure\nboom' })
            expect(verdict({ result: 1 }, false)).toEqual({ status: 'failed', reason: undefined })
        })

        it('fails a worker where no spec ran, preferring pure reasons under ignoreHooksStatus', () => {
            expect(verdict({ specsRan: false }, false)).toEqual({ status: 'failed', reason: undefined })
            expect(verdict({ specsRan: false, failReasons: ['beforeAll hook failure'], hookFailReasons: ['beforeAll hook failure'] }, false))
                .toEqual({ status: 'failed', reason: 'beforeAll hook failure' })
            expect(verdict({ specsRan: false, hookFailReasons: ['beforeAll hook failure'] }, true)).toEqual({ status: 'failed', reason: undefined })
            expect(verdict({ specsRan: false, failReasons: ['boom'], pureTestFailReasons: ['boom'] }, true)).toEqual({ status: 'failed', reason: 'boom' })
        })

        it('reproduces the CP0 hookfail verdict: failed, every hook failure in the order it happened', () => {
            const hookFailures = ['beforeAll hook failure', 'beforeEach hook failure', 'beforeEach hook failure', 'afterEach hook failure', 'afterEach hook failure']
            expect(verdict({ result: 6, failReasons: hookFailures, hookFailReasons: hookFailures }, false))
                .toEqual({ status: 'failed', reason: hookFailures.join('\n') })
        })
    })

    it('marks the live session with the verdict, the last name and the joined reasons', async () => {
        (automateModule as any).sessionMap.set('live', { lastTestName: 'Hookfail afterEach suite', appliedName: 'Hookfail afterEach suite', testResults: new Map(), scenariosRan: 0 })

        await automateModule.onAfterExecute({ sessionVerdictInputs: inputs({ result: 1, failReasons: ['beforeAll hook failure', 'afterEach hook failure'] }) })

        expect(putBodies()).toEqual([
            ['live.json', { status: 'failed', name: 'Hookfail afterEach suite', reason: 'beforeAll hook failure\nafterEach hook failure' }]
        ])
    })

    it('marks a live session no spec registered, without a name', async () => {
        await automateModule.onAfterExecute({ sessionVerdictInputs: inputs({ result: 1, specsRan: false, failReasons: ['beforeAll hook failure'] }) })

        expect(putBodies()).toEqual([['live.json', { status: 'failed', reason: 'beforeAll hook failure' }]])
    })

    it('marks only the live session, leaving a reloaded one to its onReload mark', async () => {
        (automateModule as any).sessionMap.set('old', { lastTestName: 'Suite A', appliedName: 'Suite A', testResults: new Map(), scenariosRan: 0 })

        await automateModule.onAfterExecute({ sessionVerdictInputs: inputs() })

        expect(putBodies()).toEqual([['live.json', { status: 'passed' }]])
    })

    it('marks nothing when no session is live', async () => {
        vi.mocked(AutomationFramework.getState).mockReturnValue('' as any)
        ;(automateModule as any).sessionMap.set('old', { lastTestName: 'Suite A', appliedName: 'Suite A', testResults: new Map(), scenariosRan: 0 })

        await automateModule.onAfterExecute({ sessionVerdictInputs: inputs({ result: 1 }) })

        expect(fetch).not.toHaveBeenCalled()
    })

    it('checks the driver only for an unregistered live session', async () => {
        vi.mocked(isBrowserstackSession).mockReturnValue(false)

        await automateModule.onAfterExecute({ sessionVerdictInputs: inputs() })
        expect(fetch).not.toHaveBeenCalled()

        ;(automateModule as any).sessionMap.set('live', { lastTestName: 'Suite', appliedName: 'Suite', testResults: new Map(), scenariosRan: 0 })
        await automateModule.onAfterExecute({ sessionVerdictInputs: inputs() })
        expect(putBodies()).toEqual([['live.json', { status: 'passed', name: 'Suite' }]])
    })

    it('reads ignoreHooksStatus from the worker\'s service options', async () => {
        vi.mocked(BrowserstackCLI.getInstance).mockReturnValueOnce({ options: { testObservabilityOptions: { ignoreHooksStatus: true } } } as any)

        await automateModule.onAfterExecute({ sessionVerdictInputs: inputs({ result: 1, hookFailReasons: ['beforeEach hook failure'] }) })

        expect(putBodies()).toEqual([['live.json', { status: 'passed' }]])
    })

    it('honours skipSessionStatus and skipSessionName', async () => {
        (automateModule as any).sessionMap.set('live', { lastTestName: 'Suite', testResults: new Map(), scenariosRan: 0 })
        ;(automateModule.config as any).testContextOptions = { skipSessionName: true, skipSessionStatus: true }

        await automateModule.onAfterExecute({ sessionVerdictInputs: inputs({ result: 1, failReasons: ['x'] }) })

        expect(fetch).not.toHaveBeenCalled()
    })

    it('keeps the existing per-test aggregation when no verdict inputs arrive (mocha, cucumber)', async () => {
        (automateModule as any).sessionMap.set('live', {
            lastTestName: 'Suite', appliedName: 'Suite', scenariosRan: 0,
            testResults: new Map([['t', { testName: 'Suite', status: 'failed', reason: 'boom' }]])
        })

        await automateModule.onAfterExecute({})

        expect(putBodies()).toEqual([['live.json', { status: 'failed', reason: 'boom' }]])
    })
})

describe('AutomateModule — per-test annotation', () => {
    let automateModule: AutomateModule
    let executeScript: ReturnType<typeof vi.fn>
    const annotation = (data: string) => `browserstack_executor: ${JSON.stringify({ action: 'annotate', arguments: { data, level: 'info' } })}`

    const runBeforeTest = (frameworkName: string, test: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
        vi.mocked(TestFramework.getState).mockImplementation((_i, key) => key === TestFrameworkConstants.KEY_TEST_FRAMEWORK_NAME ? frameworkName : undefined)
        return automateModule.onBeforeTest({ instance: {}, test, suiteTitle: 'Suite', ...extra })
    }

    beforeEach(() => {
        vi.clearAllMocks()
        executeScript = vi.fn().mockResolvedValue(undefined)
        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue({} as any)
        vi.mocked(AutomationFramework.getDriver).mockReturnValue({ sessionId: 's1', executeScript } as any)
        vi.mocked(AutomationFramework.getState).mockImplementation((_i, key) => key === 'framework_session_id' ? 's1' : {})
        vi.mocked(isBrowserstackSession).mockReturnValue(true)
        vi.mocked(fetch).mockResolvedValue({ json: async () => ({}) } as any)
        automateModule = new AutomateModule({} as Options.Testrunner)
        automateModule.config = {
            testContextOptions: { skipSessionName: false, skipSessionStatus: false },
            userName: 'u',
            accessKey: 'k'
        } as any
    })

    it('annotates a mocha test with its title, as legacy beforeTest did', async () => {
        await runBeforeTest('WebdriverIO-mocha', { title: 't', parent: 'Suite' })
        expect(executeScript).toHaveBeenCalledExactlyOnceWith(annotation('Test: t'), [])
    })

    it('annotates a jasmine spec with its full name', async () => {
        await runBeforeTest('WebdriverIO-jasmine', { description: 'outer passing test', fullName: 'Nested outer outer passing test' })
        expect(executeScript).toHaveBeenCalledExactlyOnceWith(annotation('Test: Nested outer outer passing test'), [])
    })

    it('annotates even when the session name is skipped', async () => {
        (automateModule.config as any).testContextOptions.skipSessionName = true
        await runBeforeTest('WebdriverIO-mocha', { title: 't', parent: 'Suite' })
        expect(executeScript).toHaveBeenCalledExactlyOnceWith(annotation('Test: t'), [])
    })

    it('never annotates cucumber, a skip report, or a non-BrowserStack session', async () => {
        await runBeforeTest('WebdriverIO-cucumber', { title: 'Scenario', parent: 'Feature' })
        await runBeforeTest('WebdriverIO-mocha', { title: 't', parent: 'Suite' }, { skipReport: true })
        vi.mocked(isBrowserstackSession).mockReturnValue(false)
        await runBeforeTest('WebdriverIO-mocha', { title: 't', parent: 'Suite' })
        expect(executeScript).not.toHaveBeenCalled()
    })

    it('logs a failed annotate and still names the session', async () => {
        executeScript.mockRejectedValue(new Error('annotate blew up'))
        await expect(runBeforeTest('WebdriverIO-mocha', { title: 't', parent: 'Suite' })).resolves.toBeUndefined()
        expect(BStackLogger.error).toHaveBeenCalledWith(expect.stringContaining('annotate blew up'))
        expect((automateModule as any).sessionMap.get('s1')?.lastTestName).toBe('Suite - t')
    })
})

describe('AutomateModule — jasmine sessionNameFormat', () => {
    let automateModule: AutomateModule
    const format = vi.fn((_config: unknown, _caps: unknown, suiteTitle: string, testTitle?: string) => `fmt[${suiteTitle}][${String(testTitle)}]`)
    const names = () => vi.mocked(fetch).mock.calls.map(([, opts]) => JSON.parse((opts as { body: string }).body).name)

    const runBeforeTest = (frameworkName: string, test: Record<string, unknown>) => {
        vi.mocked(TestFramework.getState).mockImplementation((_i, key) => key === TestFrameworkConstants.KEY_TEST_FRAMEWORK_NAME ? frameworkName : undefined)
        return automateModule.onBeforeTest({ instance: {}, test, suiteTitle: 'Nested outer' })
    }

    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue({} as any)
        vi.mocked(AutomationFramework.getDriver).mockReturnValue({ sessionId: 's1' } as any)
        vi.mocked(AutomationFramework.getState).mockImplementation((_i, key) => key === 'framework_session_id' ? 's1' : {})
        vi.mocked(isBrowserstackSession).mockReturnValue(true)
        vi.mocked(fetch).mockResolvedValue({ json: async () => ({}) } as any)
        vi.mocked(BrowserstackCLI.getInstance).mockReturnValue({ options: { sessionNameFormat: format } } as any)
        automateModule = new AutomateModule({} as Options.Testrunner)
        automateModule.config = {
            testContextOptions: { skipSessionName: false, skipSessionStatus: false, sessionNameFormat: '' },
            userName: 'u',
            accessKey: 'k'
        } as any
    })

    afterEach(() => {
        vi.mocked(BrowserstackCLI.getInstance).mockReset().mockReturnValue({ options: {} } as any)
    })

    it('applies the service-option format for jasmine, with no test title (legacy call shape)', async () => {
        await runBeforeTest('WebdriverIO-jasmine', { description: 'outer passing test', fullName: 'Nested outer outer passing test' })
        expect(names()).toEqual(['fmt[Nested outer][undefined]'])
    })

    it('leaves mocha on the binary config (format absent there)', async () => {
        await runBeforeTest('WebdriverIO-mocha', { title: 't', parent: 'Suite' })
        expect(format).not.toHaveBeenCalled()
        expect(names()).toEqual(['Suite - t'])
    })
})
