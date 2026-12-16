import { describe, expect, it, vi, beforeEach } from 'vitest'
import AutomateModule from '../../../src/cli/modules/automateModule.js'
import TestFramework from '../../../src/cli/frameworks/testFramework.js'
import AutomationFramework from '../../../src/cli/frameworks/automationFramework.js'
import { AutomationFrameworkConstants } from '../../../src/cli/frameworks/constants/automationFrameworkConstants.js'
import { isBrowserstackSession } from '../../../src/util.js'
import type { Options } from '@wdio/types'

vi.mock('../../../src/cli/frameworks/testFramework.js', () => ({
    default: {
        registerObserver: vi.fn(),
        setState: vi.fn(),
        getState: vi.fn(),
        getTrackedInstance: vi.fn()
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
    BStackLogger: { info: vi.fn(), debug: vi.fn(), error: vi.fn() }
}))

vi.mock('../../../src/util.js', () => ({
    isBrowserstackSession: vi.fn(() => true),
    isTrue: vi.fn((value) => (value + '').toLowerCase() === 'true'),
    hasAppCap: vi.fn(() => false)
}))

vi.mock('../../../src/instrumentation/performance/performance-tester.js', () => ({
    default: { measureWrapper: vi.fn((event, fn) => fn) }
}))

vi.mock('../../../src/fetchWrapper.js', () => ({
    _fetch: vi.fn()
}))

type TestInstance = { data: Map<string, unknown> }

describe('AutomateModule session reload naming', () => {
    let automateModule: AutomateModule
    let trackedTest: TestInstance | undefined
    let currentSessionId: string
    let names: Array<[string, string]>
    let statuses: Array<[string, string]>
    let swept: boolean

    const startTest = async (title: string) => {
        trackedTest = { data: new Map() }
        await automateModule.onBeforeTest({ instance: trackedTest, test: { title, parent: 'suite' }, suiteTitle: 'suite' })
    }

    const reload = async (newSessionId: string) => {
        const oldSessionId = currentSessionId
        currentSessionId = newSessionId
        automateModule.onSessionReload(oldSessionId, newSessionId)
    }

    // v8 applies session names in the end-of-worker sweep
    const nameOf = async (sessionId: string) => {
        if (!swept) {
            await automateModule.onAfterExecute()
            swept = true
        }
        return names.filter(([id]) => id === sessionId).map(([, name]) => name).pop()
    }

    beforeEach(() => {
        vi.clearAllMocks()
        trackedTest = undefined
        currentSessionId = 'session-a'
        names = []
        statuses = []
        swept = false

        vi.mocked(AutomationFramework.getTrackedInstance).mockReturnValue({} as never)
        vi.mocked(AutomationFramework.getDriver).mockReturnValue({} as never)
        vi.mocked(AutomationFramework.getState).mockImplementation((_instance, key) =>
            key === AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID ? currentSessionId : undefined)
        vi.mocked(TestFramework.getTrackedInstance).mockImplementation(() => trackedTest as never)
        vi.mocked(TestFramework.setState).mockImplementation((instance, key, value) => {
            (instance as unknown as TestInstance).data.set(key, value)
        })
        vi.mocked(TestFramework.getState).mockImplementation((instance, key) => (instance as unknown as TestInstance).data.get(key))
        vi.mocked(isBrowserstackSession).mockReturnValue(true)

        automateModule = new AutomateModule({} as Options.Testrunner)
        automateModule.config = {
            testContextOptions: { skipSessionName: false, skipSessionStatus: false },
            userName: 'user',
            accessKey: 'key'
        } as never
        vi.spyOn(automateModule, 'markSessionName').mockImplementation(async (sessionId, name) => {
            names.push([sessionId, name])
        })
        vi.spyOn(automateModule, 'markSessionStatus').mockImplementation(async (sessionId, status) => {
            statuses.push([sessionId, status])
        })
    })

    it('names the session between two reloads inside a test', async () => {
        await startTest('reloads twice')
        await reload('session-b')
        await reload('session-c')

        expect(await nameOf('session-a')).toBe('suite - reloads twice')
        expect(await nameOf('session-b')).toBe('suite - reloads twice')
        expect(await nameOf('session-c')).toBe('suite - reloads twice')
    })

    it('names and status-marks a session created by a reload in an after hook', async () => {
        await startTest('last test')
        await reload('session-b')
        await automateModule.onAfterExecute()

        expect(await nameOf('session-b')).toBe('suite - last test')
        expect(statuses).toContainEqual(['session-b', 'passed'])
    })

    it('names a session reloaded away before any test after the next test', async () => {
        trackedTest = { data: new Map() }
        await reload('session-b')

        await startTest('first test')
        expect(await nameOf('session-a')).toBe('suite - first test')
        expect(await nameOf('session-b')).toBe('suite - first test')
    })

    it('sends no name with setSessionName: false but still status-marks the new session', async () => {
        automateModule.config = {
            testContextOptions: { skipSessionName: true, skipSessionStatus: false },
            userName: 'user',
            accessKey: 'key'
        } as never
        await startTest('unnamed run')
        await reload('session-b')
        await automateModule.onAfterExecute()

        expect(names).toEqual([])
        expect(statuses).toContainEqual(['session-b', 'passed'])
    })

    it('does nothing for a session that is not on BrowserStack', async () => {
        await startTest('local grid')
        vi.mocked(isBrowserstackSession).mockReturnValue(false)
        await reload('session-b')

        expect(await nameOf('session-b')).toBeUndefined()
    })

    it('does not throw into the reloading test when the tracked instance cannot be read', async () => {
        await startTest('broken state')
        vi.mocked(TestFramework.getState).mockImplementationOnce(() => {
            throw new Error('no state')
        })
        await expect(reload('session-b')).resolves.toBeUndefined()
    })
})
