import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import TestHubModule from '../../../src/cli/modules/testHubModule.js'
import TestFramework from '../../../src/cli/frameworks/testFramework.js'
import AutomationFramework from '../../../src/cli/frameworks/automationFramework.js'
import { TestFrameworkState } from '../../../src/cli/states/testFrameworkState.js'
import { HookState } from '../../../src/cli/states/hookState.js'
import { GrpcClient } from '../../../src/cli/grpcClient.js'
import { TestFrameworkConstants } from '../../../src/cli/frameworks/constants/testFrameworkConstants.js'
import { AutomationFrameworkConstants } from '../../../src/cli/frameworks/constants/automationFrameworkConstants.js'

vi.mock('../../../src/cli/frameworks/testFramework.js', () => ({
    default: {
        registerObserver: vi.fn(),
        getTrackedInstance: vi.fn(),
        getState: vi.fn(),
        setState: vi.fn(),
        hasState: vi.fn()
    }
}))

vi.mock('../../../src/cli/frameworks/automationFramework.js', () => ({
    default: {
        getTrackedInstance: vi.fn(),
        getState: vi.fn(),
        getDriver: vi.fn()
    }
}))

vi.mock('../../../src/cli/grpcClient.js', () => ({
    GrpcClient: { getInstance: vi.fn() }
}))

vi.mock('../../../src/cli/frameworks/wdioMochaTestFramework.js', () => ({
    default: { getLogEntries: vi.fn(), clearLogs: vi.fn() }
}))

vi.mock('../../../src/cli/cliLogger.js', () => ({
    BStackLogger: { debug: vi.fn(), info: vi.fn(), error: vi.fn(), warn: vi.fn() }
}))

const makeTestInstance = (uuid: string) => ({
    uuid,
    getContext: () => ({ getId: () => 'ctx', getThreadId: () => 1, getProcessId: () => 2 }),
    getCurrentTestState: () => TestFrameworkState.TEST,
    getCurrentHookState: () => HookState.PRE
})

describe('TestHubModule session reload linking', () => {
    let testHubModule: TestHubModule
    let testSessionEvent: ReturnType<typeof vi.fn>
    let trackedTest: ReturnType<typeof makeTestInstance> | undefined
    let currentSessionId: string
    const autoInstance = { getRef: () => 'auto-ref', frameworkName: 'webdriverio', frameworkVersion: '9.0.0' }

    const sentSessions = () => testSessionEvent.mock.calls.map(([payload]) => ({
        testUuid: payload.testUuid,
        sessions: payload.automationSessions.map((s: { frameworkSessionId: string }) => s.frameworkSessionId)
    }))

    const startTest = async (uuid: string) => {
        trackedTest = makeTestInstance(uuid)
        testHubModule.onBeforeTest({ instance: trackedTest })
        await Promise.resolve()
    }

    const reload = async (newSessionId: string) => {
        const oldSessionId = currentSessionId
        currentSessionId = newSessionId
        await testHubModule.onSessionReload(oldSessionId, newSessionId)
    }

    beforeEach(() => {
        vi.clearAllMocks()
        process.env.WDIO_WORKER_ID = '0-1'
        testSessionEvent = vi.fn().mockResolvedValue({})
        vi.mocked(GrpcClient.getInstance).mockReturnValue({ testSessionEvent } as never)

        trackedTest = undefined
        currentSessionId = 'session-a'
        vi.mocked(TestFramework.getTrackedInstance).mockImplementation(() => trackedTest as never)
        vi.mocked(TestFramework.getState).mockImplementation((instance, key) => {
            if (key === TestFrameworkConstants.KEY_TEST_UUID) {
                return (instance as unknown as { uuid: string }).uuid
            }
            return 'mocha'
        })
        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue(autoInstance as never)
        vi.mocked(AutomationFramework.getState).mockImplementation((_instance, key) => {
            if (key === AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID) {
                return currentSessionId
            }
            return key === AutomationFrameworkConstants.KEY_IS_BROWSERSTACK_HUB
        })
        vi.mocked(AutomationFramework.getDriver).mockReturnValue({ capabilities: { browserName: 'chrome' } } as never)

        testHubModule = new TestHubModule({})
        Object.defineProperty(testHubModule, 'config', { value: { hubUrl: 'https://hub.browserstack.com' } })
    })

    afterEach(() => {
        delete process.env.WDIO_WORKER_ID
        delete process.env.BROWSERSTACK_LTS
    })

    it('sends the new session for the running test after a reload inside the test', async () => {
        await startTest('test-1')
        await reload('session-b')

        expect(sentSessions()).toEqual([
            { testUuid: 'test-1', sessions: ['session-a'] },
            { testUuid: 'test-1', sessions: ['session-b'] }
        ])
    })

    it('sends every session of a test that reloads more than once, and the next test starts on the last one', async () => {
        await startTest('test-1')
        await reload('session-b')
        await reload('session-c')
        await startTest('test-2')

        expect(sentSessions()).toEqual([
            { testUuid: 'test-1', sessions: ['session-a'] },
            { testUuid: 'test-1', sessions: ['session-b'] },
            { testUuid: 'test-1', sessions: ['session-c'] },
            { testUuid: 'test-2', sessions: ['session-c'] }
        ])
    })

    it('leaves a reload in the next test\'s before-hook to that test\'s own session event', async () => {
        await startTest('test-1')
        trackedTest = makeTestInstance('test-2')
        await reload('session-b')
        expect(sentSessions()).toEqual([{ testUuid: 'test-1', sessions: ['session-a'] }])

        await startTest('test-2')
        expect(sentSessions()).toEqual([
            { testUuid: 'test-1', sessions: ['session-a'] },
            { testUuid: 'test-2', sessions: ['session-b'] }
        ])
    })

    it('links the first session of the worker when it is reloaded away before any test', async () => {
        await reload('session-b')
        expect(testSessionEvent).not.toHaveBeenCalled()

        await startTest('test-1')
        expect(sentSessions()).toEqual([{ testUuid: 'test-1', sessions: ['session-a', 'session-b'] }])
    })

    it('holds the first session until the test starts when it is reloaded away in that test\'s before-hook', async () => {
        trackedTest = makeTestInstance('test-1')
        await reload('session-b')
        expect(testSessionEvent).not.toHaveBeenCalled()

        await startTest('test-1')
        await reload('session-c')
        expect(sentSessions()).toEqual([
            { testUuid: 'test-1', sessions: ['session-a', 'session-b'] },
            { testUuid: 'test-1', sessions: ['session-c'] }
        ])
    })

    it('does nothing on a load-testing session', async () => {
        process.env.BROWSERSTACK_LTS = 'true'
        await startTest('test-1')
        testSessionEvent.mockClear()
        await reload('session-b')
        expect(testSessionEvent).not.toHaveBeenCalled()
    })

    it('sends a session again with the next event when its own send failed', async () => {
        await startTest('test-1')
        testSessionEvent.mockRejectedValueOnce(new Error('binary restarting'))
        await reload('session-b')
        await reload('session-c')

        expect(sentSessions().slice(-1)).toEqual([{ testUuid: 'test-1', sessions: ['session-b', 'session-c'] }])
    })

    it('does not throw into the reloading test when the session event fails', async () => {
        await startTest('test-1')
        testSessionEvent.mockRejectedValueOnce(new Error('grpc down'))
        await expect(reload('session-b')).resolves.toBeUndefined()
    })
})
