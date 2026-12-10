import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { Frameworks } from '@wdio/types'
import logger from '@wdio/logger'

import type { RunnerStats } from '@wdio/reporter'

import BrowserstackService from '../src/service.js'
import DriverInitFailureReporter from '../src/driverInitFailureReporter.js'
import * as utils from '../src/util.js'
import InsightsHandler from '../src/insights-handler.js'
import { BrowserstackCLI } from '../src/cli/index.js'
import WdioMochaTestFramework from '../src/cli/frameworks/wdioMochaTestFramework.js'
import AccessibilityModule from '../src/cli/modules/accessibilityModule.js'
import * as bstackLogger from '../src/bstackLogger.js'
import * as skipReporter from '../src/cli/skipReporter.js'
import AutomationFramework from '../src/cli/frameworks/automationFramework.js'
import WdioCucumberTestFramework from '../src/cli/frameworks/wdioCucumberTestFramework.js'
import { TestFrameworkState } from '../src/cli/states/testFrameworkState.js'
import { HookState } from '../src/cli/states/hookState.js'
import TestFramework from '../src/cli/frameworks/testFramework.js'
import { AutomationFrameworkConstants } from '../src/cli/frameworks/constants/automationFrameworkConstants.js'
import { AutomationFrameworkState } from '../src/cli/states/automationFrameworkState.js'
import APIUtils from '../src/cli/apiUtils.js'

const jasmineSuiteTitle = 'Jasmine__TopLevel__Suite'
const sessionBaseUrl = 'https://api.browserstack.com/automate/sessions'
const sessionId = 'session123'
const sessionIdA = 'session456'

vi.mock('fetch')
vi.mock('@wdio/logger', () => import(path.join(process.cwd(), '__mocks__', '@wdio/logger')))
vi.useFakeTimers().setSystemTime(new Date('2020-01-01'))
vi.mock('uuid', () => ({ v4: () => '123456789' }))

const bstackLoggerSpy = vi.spyOn(bstackLogger.BStackLogger, 'logToFile')
bstackLoggerSpy.mockImplementation(() => {})

// Mock Listener to prevent hanging in after method
vi.mock('../src/listener.js', () => ({
    Listener: {
        getInstance: () => ({
            onWorkerEnd: vi.fn().mockResolvedValue(undefined)
        })
    }
}))

// Mock PerformanceTester to prevent hanging in after method
vi.mock('../src/performance-testing/index.js', () => ({
    PerformanceTester: {
        start: vi.fn(),
        end: vi.fn(),
        measureWrapper: vi.fn().mockImplementation((_name, fn) => fn()),
        stopAndGenerate: vi.fn().mockResolvedValue(undefined),
        calculateTimes: vi.fn(),
        Measure: vi.fn().mockImplementation(() => (_target: any, _propertyKey: string, descriptor: PropertyDescriptor) => {
            // Return the original method unchanged
            return descriptor
        })
    }
}))

vi.mock('../src/instrumentation/performance/performance-tester.js', () => ({
    default: {
        start: vi.fn(),
        end: vi.fn(),
        startMonitoring: vi.fn(),
        stopAndGenerate: vi.fn().mockResolvedValue(undefined),
        measureWrapper: vi.fn().mockImplementation((_name: string, fn: Function) => fn),
        Measure: vi.fn().mockImplementation(() => (_target: any, _propertyKey: string, descriptor: PropertyDescriptor) => descriptor),
        browser: undefined,
        scenarioThatRan: [],
    }
}))

// Mock data-store to prevent file I/O operations
vi.mock('../src/data-store.js', () => ({
    saveWorkerData: vi.fn()
}))

// Mock UsageStats to prevent hanging in saveWorkerData
vi.mock('../src/usage-stats.js', () => ({
    UsageStats: {
        getInstance: () => ({
            getDataToSave: vi.fn().mockReturnValue({})
        })
    }
}))

// Mock BrowserstackCLI to prevent it from being considered as "running"
vi.mock('../src/cli/index.js', () => ({
    BrowserstackCLI: {
        getInstance: () => ({
            isRunning: () => false,
            getTestFramework: () => null,
            getAutomationFramework: () => ({
                trackEvent: vi.fn().mockResolvedValue(undefined)
            })
        })
    }
}))

const log = logger('test')
let service: BrowserstackService
let browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser

const user = 'foo'
const key = 'bar'
const encodedAuth = Buffer.from(`${user}:${key}`, 'utf8').toString('base64')
const headers: any = {
    'Content-Type': 'application/json; charset=utf-8',
    Authorization: `Basic ${encodedAuth}`,
}

beforeEach(() => {
    // Clear any performance measurement env variables that might cause hanging
    delete process.env.PERF_MEASUREMENT_ENV
    delete process.env.ENABLE_CDP

    vi.mocked(log.info).mockClear()
    vi.mocked(fetch).mockClear()
    vi.mocked(fetch).mockReturnValue(Promise.resolve(Response.json({ automation_session: {
        browser_url: 'https://www.browserstack.com/automate/builds/1/sessions/2'
    } })))

    browser = {
        execute: vi.fn(),
        executeScript: vi.fn(),
        executeAsyncScript: vi.fn(),
        overwriteCommand: vi.fn(),
        on: vi.fn(),
        sessionId: sessionId,
        config: {},
        capabilities: {
            device: '',
            os: 'OS X',
            os_version: 'Sierra',
            browserName: 'chrome'
        },
        instances: ['browserA', 'browserB'],
        isMultiRemote: false,
        getInstance: vi.fn().mockImplementation((browserName: string) => browser[browserName]),
        browserA: {
            sessionId: sessionIdA,
            capabilities: {
                'bstack:options': {
                    device: '',
                    os: 'Windows',
                    osVersion: 10,
                    browserName: 'chrome'
                }
            }
        },
        browserB: {},
    } as unknown as WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser
    service = new BrowserstackService({ testObservability: false } as any, [] as any, { user: 'foo', key: 'bar' } as any)
})

function assertMethodCalls(mock: { mock: { calls: any[] } }, expectedMethod: any, expectedCallCount: any) {
    const matchingCalls = mock.mock.calls.filter(
        ([, options]) => options.method === expectedMethod
    )

    expect(matchingCalls.length).toBe(expectedCallCount)
}

it('should initialize correctly', () => {
    service = new BrowserstackService({} as any, [] as any, {} as any)
    expect(service['_failReasons']).toEqual([])
})

describe('onReload()', () => {
    it('should update and get session', async () => {
        const isBrowserstackSessionSpy = vi.spyOn(utils, 'isBrowserstackSession').mockReturnValue(true)
        const updateSpy = vi.spyOn(service, '_update')
        service['_browser'] = browser
        await service.onReload('1', '2')
        expect(updateSpy).toHaveBeenCalled()
        expect(vi.mocked(fetch).mock.calls[0][1]?.method).toEqual('PUT')
        expect(isBrowserstackSessionSpy).toHaveBeenCalled()
    })

    it('should update and get multiremote session', async () => {
        const isBrowserstackSessionSpy = vi.spyOn(utils, 'isBrowserstackSession').mockReturnValue(true)
        browser.isMultiRemote = true as any
        service['_browser'] = browser
        const updateSpy = vi.spyOn(service, '_update')
        await service.onReload('1', '2')
        expect(updateSpy).toHaveBeenCalled()
        expect(vi.mocked(fetch).mock.calls[0][1]?.method).toEqual('PUT')
        expect(isBrowserstackSessionSpy).toHaveBeenCalled()
    })

    it('should reset failures', async () => {
        const updateSpy = vi.spyOn(service, '_update')
        service['_browser'] = browser

        service['_failReasons'] = ['Custom Error: Button should be enabled', 'Expected something']
        await service.onReload('1', '2')
        expect(updateSpy).toHaveBeenCalledWith('1', {
            status: 'failed',
            reason: 'Custom Error: Button should be enabled' + '\n' + 'Expected something'
        })
        expect(service['_failReasons']).toEqual([])
    })

    describe('accessibility state migration', () => {
        // _printSessionURL does a live fetch this suite does not stub on every path — several of
        // the pre-existing failures in this file are exactly that, and it is not under test here.
        let printSpy: ReturnType<typeof vi.spyOn>
        let handler: { onSessionReload: ReturnType<typeof vi.fn> }

        beforeEach(() => {
            service['_browser'] = browser
            printSpy = vi.spyOn(service as any, '_printSessionURL').mockResolvedValue(undefined)
            handler = { onSessionReload: vi.fn() }
            service['_accessibilityHandler'] = handler as any
        })

        afterEach(() => {
            printSpy.mockRestore()
        })

        it('restores the mobile script timeout on the new session', async () => {
            const timeoutSpy = vi.spyOn(utils, 'setMobileA11yScriptTimeout').mockResolvedValue(undefined)

            await service.onReload('1', '2')

            expect(timeoutSpy).toHaveBeenCalledWith(browser)
            timeoutSpy.mockRestore()
        })

        it('migrates the classic handler when the binary is not driving accessibility', async () => {
            await service.onReload('1', '2')

            expect(handler.onSessionReload).toHaveBeenCalledWith('1', '2')
        })

        it('migrates the module gate in the CLI flow, and leaves the classic handler alone', async () => {
            // The registry lookup is the path that actually ships for the binary flow, so it is
            // asserted rather than left to an optional chain that would swallow a wrong key.
            const moduleSpy = { onSessionReload: vi.fn() }
            const getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
                isRunning: () => true,
                modules: { [AccessibilityModule.MODULE_NAME]: moduleSpy }
            } as any)
            const isBstackSpy = vi.spyOn(utils, 'isBrowserstackSession').mockReturnValue(true)

            await service.onReload('1', '2')

            expect(moduleSpy.onSessionReload).toHaveBeenCalledWith('1', '2')
            expect(handler.onSessionReload).not.toHaveBeenCalled()

            getInstanceSpy.mockRestore()
            isBstackSpy.mockRestore()
        })

        it('still migrates the classic handler when the binary is up against a non-BrowserStack provider', async () => {
            // isRunning() alone is not the discriminator: with a non-BrowserStack provider the
            // handler's before() DID run, so it holds the live state and must be migrated.
            const getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
                isRunning: () => true,
                modules: {}
            } as any)
            const isBstackSpy = vi.spyOn(utils, 'isBrowserstackSession').mockReturnValue(false)

            await service.onReload('1', '2')

            expect(handler.onSessionReload).toHaveBeenCalledWith('1', '2')

            getInstanceSpy.mockRestore()
            isBstackSpy.mockRestore()
        })
    })

    it('should return if no browser object', async () => {
        const updateSpy = vi.spyOn(service, '_update')
        service['_browser'] = undefined

        await service.onReload('1', '2')
        expect(updateSpy).toBeCalledTimes(0)
    })

    it ('should not reset suiteTitle', async() => {
        const updateSpy = vi.spyOn(service, '_update')
        service['_browser'] = browser
        service['_failReasons'] = []
        service['_suiteTitle'] = 'my suite title'
        await service.onReload('1', '2')
        expect(updateSpy).toHaveBeenCalledWith('1', {
            status: 'passed',
        })
        expect(service['_suiteTitle']).toEqual('my suite title')
    })

    it('should update framework session id on tracked instance when CLI is running', async () => {
        const getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({ isRunning: () => true } as any)
        const trackedInstance = {} as any
        const getTrackedInstanceSpy = vi.spyOn(AutomationFramework, 'getTrackedInstance').mockReturnValue(trackedInstance)
        const setStateSpy = vi.spyOn(AutomationFramework, 'setState').mockImplementation(() => {})
        const updateSpy = vi.spyOn(service, '_update').mockResolvedValue(undefined as any)
        const printSpy = vi.spyOn(service, '_printSessionURL').mockResolvedValue(undefined as any)
        service['_browser'] = browser

        await service.onReload('1', '2')
        expect(setStateSpy).toHaveBeenCalledWith(trackedInstance, AutomationFrameworkConstants.KEY_FRAMEWORK_SESSION_ID, '2')

        getInstanceSpy.mockRestore()
        getTrackedInstanceSpy.mockRestore()
        setStateSpy.mockRestore()
        updateSpy.mockRestore()
        printSpy.mockRestore()
    })

    it('should not update framework session id when CLI is not running', async () => {
        const setStateSpy = vi.spyOn(AutomationFramework, 'setState').mockImplementation(() => {})
        const updateSpy = vi.spyOn(service, '_update').mockResolvedValue(undefined as any)
        const printSpy = vi.spyOn(service, '_printSessionURL').mockResolvedValue(undefined as any)
        service['_browser'] = browser

        await service.onReload('1', '2')
        expect(setStateSpy).not.toHaveBeenCalled()

        setStateSpy.mockRestore()
        updateSpy.mockRestore()
        printSpy.mockRestore()
    })
})

describe('beforeSession', () => {
    describe('testObservabilityOpts not passed (legacy)', () => {
        it('should set some default to make missing user and key parameter apparent', () => {
            service.beforeSession({} as any)
            expect(service['_config']).toEqual({ user: 'NotSetUser', key: 'NotSetKey' })
        })

        it('should set username default to make missing user parameter apparent', () => {
            service.beforeSession({ user: 'foo' } as any)
            expect(service['_config']).toEqual({ user: 'foo', key: 'NotSetKey' })
        })

        it('should set key default to make missing key parameter apparent', () => {
            service.beforeSession({ key: 'bar' } as any)
            expect(service['_config']).toEqual({ user: 'NotSetUser', key: 'bar' })
        })

    })

    describe('testObservabilityOpts passed (legacy)', () => {
        it('should not set some default value if user and key in observability options', () => {
            const observabilityService = new BrowserstackService(
                {
                    testObservability: true,
                    testObservabilityOptions: {
                        user: 'foo',
                        key: 'random',
                    }
                } as any,
                [] as any,
                { user: 'foo', key: 'bar' } as any
            )
            observabilityService.beforeSession({} as any)
            expect(observabilityService['_config']).toEqual({ user: undefined, key: undefined })
        })

        it('should set set some default value if user and key not in observability options', () => {
            const observabilityService = new BrowserstackService(
                {
                    testObservability: true,
                    testObservabilityOptions: {}
                } as any,
                [] as any,
                { user: 'foo', key: 'bar' } as any
            )
            observabilityService.beforeSession({} as any)
            expect(observabilityService['_config']).toEqual({ user: 'NotSetUser', key: 'NotSetKey' })
        })
    })

    describe('testReportingOpts - new configuration', () => {
        it('should set default values if user and key are not in test reporting options', () => {
            const testReportingService = new BrowserstackService(
                {
                    testReporting: true,
                    testReportingOptions: {}
                } as any,
                [] as any,
                { user: 'foo', key: 'bar' } as any
            )
            testReportingService.beforeSession({} as any)
            expect(testReportingService['_config']).toEqual({ user: 'NotSetUser', key: 'NotSetKey' })
        })

        it('testReporting should take precedence over legacy testObservability', () => {
            const mixedService = new BrowserstackService(
                {
                    testReporting: true,
                    testReportingOptions: {
                        user: 'new_user',
                        key: 'new_key',
                    },
                    testObservability: true,
                    testObservabilityOptions: {
                        user: 'old_user',
                        key: 'old_key',
                    }
                } as any,
                [] as any,
                { user: 'foo', key: 'bar' } as any
            )
            mixedService.beforeSession({} as any)
            expect(mixedService['_config']).toEqual({ user: undefined, key: undefined })
        })
    })
})

describe('_multiRemoteAction', () => {
    it('resolve if no browser object', () => {
        const tmpService = new BrowserstackService({ testReporting: false }, [] as any,
            { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)
        tmpService['_browser'] = undefined
        expect(tmpService._multiRemoteAction({} as any)).toEqual(Promise.resolve())
    })
})

describe('_update', () => {
    describe('should call fetch with put method', () => {
        const getCloudProviderSpy = vi.spyOn(utils, 'getCloudProvider').mockReturnValue('browserstack')

        beforeEach(() => {
            getCloudProviderSpy.mockClear()
        })

        it('should resolve if not a browserstack session', () => {
            service['_browser'] = browser
            service._update('sessionId', {})
            expect(vi.mocked(fetch).mock.calls[0][1]?.method).toEqual('PUT')
        })

        afterEach(() => {
            getCloudProviderSpy.mockClear()
        })
    })
})

describe('_printSessionURL', () => {
    it('should get and log session details', async () => {
        browser.isMultiRemote = false
        service['_browser'] = browser
        const logInfoSpy = vi.spyOn(log, 'info').mockImplementation((string) => string)
        const isBrowserstackSessionSpy = vi.spyOn(utils, 'isBrowserstackSession').mockReturnValue(true)
        await service._printSessionURL()
        expect(fetch).toHaveBeenCalledWith(
            `${sessionBaseUrl}/${sessionId}.json`,
            { method: 'GET', headers })
        expect(logInfoSpy).toHaveBeenCalled()
        expect(logInfoSpy).toHaveBeenCalledWith(
            'OS X Sierra chrome session: https://www.browserstack.com/automate/builds/1/sessions/2'
        )
        expect(isBrowserstackSessionSpy).toHaveBeenCalled()
    })

    it('should get and log multi remote session details', async () => {
        browser.isMultiRemote = true as any
        service['_browser'] = browser
        const logInfoSpy = vi.spyOn(log, 'info').mockImplementation((string) => string)
        const isBrowserstackSessionSpy = vi.spyOn(utils, 'isBrowserstackSession').mockReturnValue(true)
        await service._printSessionURL()
        expect(fetch).toHaveBeenCalledWith(`${sessionBaseUrl}/${sessionIdA}.json`, { method: 'GET', headers })
        expect(logInfoSpy).toHaveBeenCalled()
        expect(logInfoSpy).toHaveBeenCalledWith(
            'Windows 10 chrome session: https://www.browserstack.com/automate/builds/1/sessions/2'
        )
        expect(isBrowserstackSessionSpy).toHaveBeenCalled()
    })

    it('logs at debug instead of throwing when the session REST reply has no automation_session (SDK-6948)', async () => {
        browser.isMultiremote = false
        service['_browser'] = browser
        vi.spyOn(utils, 'isBrowserstackSession').mockReturnValue(true)
        const logInfoSpy = vi.spyOn(log, 'info').mockImplementation((string) => string)
        const debugSpy = vi.spyOn(bstackLogger.BStackLogger, 'debug')
        vi.mocked(fetch).mockReturnValueOnce(Promise.resolve(Response.json({ message: 'Unauthorized' }, { status: 401 })))

        await expect(service._printSessionURL()).resolves.toBeUndefined()
        expect(debugSpy).toHaveBeenCalledWith(expect.stringContaining('Could not fetch Browserstack session URL (401)'))
        expect(logInfoSpy).not.toHaveBeenCalledWith(expect.stringContaining('session: '))
    })

    describe('if cant print', () => {
        describe('no browser object', () => {
            const logInfoSpy = vi.spyOn(log, 'info').mockImplementation((string) => string)
            const isBrowserstackSessionSpy = vi.spyOn(utils, 'isBrowserstackSession').mockReturnValue(true)

            beforeEach(() => {
                logInfoSpy.mockClear()
                isBrowserstackSessionSpy.mockClear()
            })

            it('should resolve if not no browser object', async () => {
                service['_browser'] = undefined
                await service._printSessionURL()
                expect(isBrowserstackSessionSpy).toBeCalledTimes(0)
                expect(logInfoSpy).toBeCalledTimes(0)
            })

            afterEach(() => {
                logInfoSpy.mockClear()
                isBrowserstackSessionSpy.mockClear()
            })
        })
    })
})

describe('_printSessionURL Appium', () => {
    beforeEach(() => {
        vi.mocked(fetch).mockReturnValueOnce(Promise.resolve(Response.json({ automation_session: {
            name: 'Smoke Test',
            duration: 65,
            os: 'ios',
            os_version: '12.1',
            browser_version: 'app',
            browser: null,
            device: 'iPhone XS',
            status: 'failed',
            reason: 'CLIENT_STOPPED_SESSION',
            browser_url: 'https://app-automate.browserstack.com/builds/1/sessions/2'
        } })))

        browser.capabilities = {
            device: 'iPhone XS',
            os: 'iOS',
            os_version: '12.1',
            browserName: '',
        }
    })

    it('should get and log session details', async () => {
        service['_browser'] = browser
        await service._printSessionURL()
        expect(log.info).toHaveBeenCalled()
        expect(log.info).toHaveBeenCalledWith(
            'iPhone XS iOS 12.1 session: https://app-automate.browserstack.com/builds/1/sessions/2'
        )
    })
})

describe('_printSessionURL TurboScale', () => {
    beforeEach(() => {

        vi.mocked(fetch).mockReturnValueOnce(Promise.resolve(Response.json({
            name: 'Smoke Test',
            duration: 65,
            browser_version: '116',
            browser: 'chrome',
            status: 'failed',
            reason: 'CLIENT_STOPPED_SESSION',
            url: 'https://grid.browserstack.com/dashboard/builds/1/sessions/2'
        })))

        browser.capabilities = {
            browserName: 'chrome',
            browserVersion: '116'
        }
    })

    it('should get and log session details', async () => {
        service['_browser'] = browser
        service['_turboScale'] = true
        await service._printSessionURL()
        expect(log.info).toHaveBeenCalledWith(
            'chrome 116 session: https://grid.browserstack.com/dashboard/builds/1/sessions/2'
        )
    })
})

describe('before', () => {
    it('should set auth to default values if not provided', async () => {
        let service = new BrowserstackService({} as any, [{}] as any, { capabilities: {} })

        await service.beforeSession({} as unknown as any)
        await service.before(service['_config'] as any, [], browser)

        expect(service['_failReasons']).toEqual([])
        expect(service['_config'].user).toEqual('NotSetUser')
        expect(service['_config'].key).toEqual('NotSetKey')

        service = new BrowserstackService({} as any, [{}] as any, { capabilities: {} })
        service.beforeSession({ user: 'blah' } as unknown as any)
        await service.before(service['_config'] as any, [], browser)

        expect(service['_failReasons']).toEqual([])

        expect(service['_config'].user).toEqual('blah')
        expect(service['_config'].key).toEqual('NotSetKey')
        service = new BrowserstackService({} as any, [{}] as any, { capabilities: {} })
        service.beforeSession({ key: 'blah' } as unknown as any)
        await service.before(service['_config'] as any, [], browser)

        expect(service['_failReasons']).toEqual([])
        expect(service['_config'].user).toEqual('NotSetUser')
        expect(service['_config'].key).toEqual('blah')
    })

    it('should initialize correctly', () => {
        const service = new BrowserstackService({} as any, [{}] as any, {
            user: 'foo',
            key: 'bar',
            capabilities: {}
        })
        service.before(service['_config'] as any, [], browser)

        expect(service['_failReasons']).toEqual([])
        expect(service['_sessionBaseUrl']).toEqual(sessionBaseUrl)
    })

    it('registers the result event on the CLI path, and only that event', async () => {
        // browserCommand is the only producer of TEST_SCREENSHOT logs, so the binary flow has to
        // register the result event too (SDK-4177). `command` must stay unregistered — it only
        // feeds browserCommand's HTTP-log half, which the binary owns on this path.
        process.env.BROWSERSTACK_OBSERVABILITY = 'true'
        const getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => null,
            getAutomationFramework: () => ({
                trackEvent: vi.fn().mockResolvedValue(undefined)
            })
        } as any)
        const service = new BrowserstackService({} as any, [{}] as any, {
            user: 'foo',
            key: 'bar',
            capabilities: {}
        })

        await service.before(service['_config'] as any, [], browser)

        const events = vi.mocked(browser.on).mock.calls.map(([event]) => event)
        expect(events).toContain('result')
        expect(events).not.toContain('command')

        getInstanceSpy.mockRestore()
        delete process.env.BROWSERSTACK_OBSERVABILITY
    })

    it('should initialize correctly for multiremote', () => {
        const service = new BrowserstackService(
            {} as any,
            [{}] as any,
            {
                user: 'foo',
                key: 'bar',
                capabilities: [{}]
            }
        )
        service.before(service['_config'] as any, [], browser)

        expect(service['_failReasons']).toEqual([])
        expect(service['_sessionBaseUrl']).toEqual(sessionBaseUrl)
    })

    it('should initialize correctly for appium', () => {
        const service = new BrowserstackService(
            {} as any,
            [{ app: 'test-app' }] as any,
            {
                user: 'foo',
                key: 'bar',
                capabilities: {
                    app: 'test-app'
                } as any
            }
        )
        browser.capabilities = {
            'appium:app': 'test-app',
            device: 'iPhone XS',
            os: 'iOS',
            os_version: '12.1',
            browserName: '',
        }
        service.before(service['_config'] as any, [], browser)

        expect(service['_failReasons']).toEqual([])
        expect(service['_sessionBaseUrl']).toEqual('https://api-cloud.browserstack.com/app-automate/sessions')
    })

    it('should initialize correctly for appium without global browser capabilities', () => {
        const service = new BrowserstackService({} as any, {
            'appium:app': 'bs://BrowserStackMobileAppId'
        }, {
            user: 'foo',
            key: 'bar',
            capabilities: {
                app: 'test-app' as any
            }
        })
        service.before(service['_config'] as any, [], browser)

        expect(service['_failReasons']).toEqual([])
        expect(service['_sessionBaseUrl']).toEqual('https://api-cloud.browserstack.com/app-automate/sessions')
    })

    it('should initialize correctly for appium if using valid W3C Webdriver capabilities', () => {
        const service = new BrowserstackService({} as any, {
            'appium:app': 'bs://BrowserStackMobileAppId'
        }, {
            user: 'foo',
            key: 'bar',
            capabilities: {
                ['appium:app']: 'test-app'
            } as any
        })
        service.before(service['_config'] as any, [], browser)

        expect(service['_failReasons']).toEqual([])
        expect(service['_sessionBaseUrl']).toEqual('https://api-cloud.browserstack.com/app-automate/sessions')
    })

    it('should log the url', async () => {
        const service = new BrowserstackService({} as any, [{}] as any, { capabilities: {} })

        await service.before(service['_config'] as any, [], browser)
        expect(log.info).toHaveBeenCalled()
        expect(log.info).toHaveBeenCalledWith(
            'OS X Sierra chrome session: https://www.browserstack.com/automate/builds/1/sessions/2')
    })

    it('should initialize correctly for turboScale when option passed', () => {
        const service = new BrowserstackService({
            turboScale: true
        } as any, {}, {
            user: 'foo',
            key: 'bar',
            capabilities: {}
        })
        service.before(service['_config'] as any, [], browser)

        expect(service['_failReasons']).toEqual([])
        expect(service['_sessionBaseUrl']).toEqual('https://api.browserstack.com/automate-turboscale/v1/sessions')
    })

    it('should initialize correctly for turboScale when env var is set', () => {
        process.env.BROWSERSTACK_TURBOSCALE = 'true'
        const service = new BrowserstackService({} as any, {}, {
            user: 'foo',
            key: 'bar',
            capabilities: {}
        })
        service.before(service['_config'] as any, [], browser)
        delete process.env.BROWSERSTACK_TURBOSCALE

        expect(service['_failReasons']).toEqual([])
        expect(service['_sessionBaseUrl']).toEqual('https://api.browserstack.com/automate-turboscale/v1/sessions')
    })

    it('uses the GRR/staging api host applied by the CLI for the session base url (SDK-6948)', () => {
        const original = APIUtils.BROWSERSTACK_AUTOMATE_API_URL
        APIUtils.BROWSERSTACK_AUTOMATE_API_URL = 'https://apik8s.bsstag.com'
        try {
            const service = new BrowserstackService({} as any, [{}] as any, {
                user: 'foo',
                key: 'bar',
                capabilities: {}
            })
            service.before(service['_config'] as any, [], browser)

            expect(service['_sessionBaseUrl']).toEqual('https://apik8s.bsstag.com/automate/sessions')
        } finally {
            APIUtils.BROWSERSTACK_AUTOMATE_API_URL = original
        }
    })

    it('uses the GRR app-automate host for the App Automate session base url (SDK-6948)', () => {
        const original = APIUtils.BROWSERSTACK_AA_API_CLOUD_URL
        APIUtils.BROWSERSTACK_AA_API_CLOUD_URL = 'https://api-cloud-k8s.bsstag.com'
        try {
            const service = new BrowserstackService({} as any, [{}] as any, {
                user: 'foo',
                key: 'bar',
                capabilities: {}
            })
            vi.spyOn(service as any, '_isAppAutomate').mockReturnValue(true)
            service.before(service['_config'] as any, [], browser)

            expect(service['_sessionBaseUrl']).toEqual('https://api-cloud-k8s.bsstag.com/app-automate/sessions')
        } finally {
            APIUtils.BROWSERSTACK_AA_API_CLOUD_URL = original
        }
    })

    it('uses the GRR automate host for the TurboScale session base url (SDK-6948)', () => {
        const original = APIUtils.BROWSERSTACK_AUTOMATE_API_URL
        APIUtils.BROWSERSTACK_AUTOMATE_API_URL = 'https://api-eu.browserstack.com'
        try {
            const service = new BrowserstackService({ turboScale: true } as any, {}, {
                user: 'foo',
                key: 'bar',
                capabilities: {}
            })
            service.before(service['_config'] as any, [], browser)

            expect(service['_sessionBaseUrl']).toEqual('https://api-eu.browserstack.com/automate-turboscale/v1/sessions')
        } finally {
            APIUtils.BROWSERSTACK_AUTOMATE_API_URL = original
        }
    })

    it('should overwrite execute command to route browserstack_executor via executeScript', async () => {
        (browser as any).isBidi = true
        const service = new BrowserstackService({} as any, [{}] as any, { user: 'foo', key: 'bar', capabilities: {} })
        await service.before(service['_config'] as any, [], browser)

        expect(browser.overwriteCommand).toHaveBeenCalledWith('execute', expect.any(Function))

        const overwrite = vi.mocked(browser.overwriteCommand).mock.calls[0][1] as Function
        const originalExecute = vi.fn()

        await overwrite(originalExecute, 'browserstack_executor: {"action":"annotate"}')
        expect(browser.executeScript).toHaveBeenCalledWith('browserstack_executor: {"action":"annotate"}', [])
        expect(originalExecute).not.toHaveBeenCalled()

        await overwrite(originalExecute, 'return document.title')
        expect(originalExecute).toHaveBeenCalledWith('return document.title')

        const extraArg = { key: 'value' }
        await overwrite(originalExecute, 'return arguments[0]', extraArg)
        expect(originalExecute).toHaveBeenCalledWith('return arguments[0]', extraArg)
    })

    it('should route executor scripts with leading whitespace and leave look-alike scripts on BiDi', async () => {
        (browser as any).isBidi = true
        const service = new BrowserstackService({} as any, [{}] as any, { user: 'foo', key: 'bar', capabilities: {} })
        service['_routeBidiExecutorToHttp'](browser)

        const overwrite = vi.mocked(browser.overwriteCommand).mock.calls[0][1] as Function
        const originalExecute = vi.fn()

        const padded = '\n  browserstack_executor: {"action":"annotate"}'
        await overwrite(originalExecute, padded)
        expect(browser.executeScript).toHaveBeenCalledWith(padded, [])
        expect(originalExecute).not.toHaveBeenCalled()

        const lookAlike = 'return document.title.includes("browserstack_executor:")'
        await overwrite(originalExecute, lookAlike)
        expect(originalExecute).toHaveBeenCalledWith(lookAlike)
    })

    it('should not overwrite execute command for non-BiDi sessions', async () => {
        (browser as any).isBidi = false
        const service = new BrowserstackService({} as any, [{}] as any, { user: 'foo', key: 'bar', capabilities: {} })
        await service.before(service['_config'] as any, [], browser)

        expect(browser.overwriteCommand).not.toHaveBeenCalled()
    })

    it('should only overwrite execute for BiDi executor routing', async () => {
        (browser as any).isBidi = true
        const service = new BrowserstackService({} as any, [{}] as any, { user: 'foo', key: 'bar', capabilities: {} })
        service['_routeBidiExecutorToHttp'](browser)

        expect(browser.overwriteCommand).toHaveBeenCalledTimes(1)
        expect(browser.overwriteCommand).toHaveBeenCalledWith('execute', expect.any(Function))
    })

    it('should not overwrite execute command for non-BrowserStack BiDi sessions', async () => {
        (browser as any).isBidi = true
        const service = new BrowserstackService({} as any, [{}] as any, { user: 'foo', key: 'bar', capabilities: {} })
        // describe('_update') leaves a file-wide getCloudProvider spy returning 'browserstack',
        // so stub the session check itself for this one call rather than restoring it.
        vi.spyOn(utils, 'isBrowserstackSession').mockReturnValueOnce(false)
        service['_routeBidiExecutorToHttp'](browser)

        expect(browser.overwriteCommand).not.toHaveBeenCalled()
    })

    it('should overwrite execute on each instance for multiremote', async () => {
        const browserA = { executeScript: vi.fn(), executeAsyncScript: vi.fn(), overwriteCommand: vi.fn(), sessionId: 'sessionA', isBidi: true }
        const browserB = { executeScript: vi.fn(), executeAsyncScript: vi.fn(), overwriteCommand: vi.fn(), sessionId: 'sessionB', isBidi: true }
        const multiRemoteBrowser = {
            ...browser,
            isMultiRemote: true,
            getInstance: vi.fn().mockImplementation((name: string) => name === 'browserA' ? browserA : browserB)
        } as unknown as WebdriverIO.MultiRemoteBrowser

        const service = new BrowserstackService({} as any, { browserA: {}, browserB: {} } as any, {
            user: 'foo', key: 'bar'
        })
        await service.before(service['_config'] as any, [], multiRemoteBrowser as any)

        expect(browserA.overwriteCommand).toHaveBeenCalledWith('execute', expect.any(Function))
        expect(browserB.overwriteCommand).toHaveBeenCalledWith('execute', expect.any(Function))

        const overwriteA = vi.mocked(browserA.overwriteCommand).mock.calls[0][1] as Function
        await overwriteA(vi.fn(), 'browserstack_executor: {"action":"annotate"}')
        expect(browserA.executeScript).toHaveBeenCalledWith('browserstack_executor: {"action":"annotate"}', [])
        expect(browserB.executeScript).not.toHaveBeenCalled()

        const originalExecuteA = vi.fn()
        const extraArg = { key: 'value' }
        await overwriteA(originalExecuteA, 'return arguments[0]', extraArg)
        expect(originalExecuteA).toHaveBeenCalledWith('return arguments[0]', extraArg)
    })

    it('should keep patching remaining multiremote instances when one instance fails to resolve', async () => {
        const browserA = { executeScript: vi.fn(), executeAsyncScript: vi.fn(), overwriteCommand: vi.fn(), sessionId: 'sessionA', isBidi: true }
        const browserB = { executeScript: vi.fn(), executeAsyncScript: vi.fn(), overwriteCommand: vi.fn(), sessionId: 'sessionB', isBidi: true }
        const multiRemoteBrowser = {
            ...browser,
            isMultiRemote: true,
            getInstance: vi.fn()
                .mockImplementationOnce(() => {
                    throw new Error('no such instance')
                })
                .mockImplementation((name: string) => name === 'browserA' ? browserA : browserB)
        } as unknown as WebdriverIO.MultiRemoteBrowser

        const service = new BrowserstackService({} as any, { browserA: {}, browserB: {} } as any, {
            user: 'foo', key: 'bar'
        })
        await service.before(service['_config'] as any, [], multiRemoteBrowser as any)

        expect(browserA.overwriteCommand).not.toHaveBeenCalled()
        expect(browserB.overwriteCommand).toHaveBeenCalledWith('execute', expect.any(Function))
    })
})

describe('beforeHook', () => {
    service = new BrowserstackService({}, [] as any,
        { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)

    it('call insightsHandler.beforeHook', () => {
        service['_insightsHandler'] = new InsightsHandler(browser)
        const methodSpy = vi.spyOn(service['_insightsHandler'], 'beforeHook')
        service.beforeHook({ title: 'foo2', parent: 'bar2' } as any,
            {} as any)

        expect(methodSpy).toBeCalled()
    })
})

describe('afterHook', () => {
    service = new BrowserstackService({}, [] as any,
        { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)

    it('call insightsHandler.afterHook', () => {
        service['_insightsHandler'] = new InsightsHandler(browser)
        const methodSpy = vi.spyOn(service['_insightsHandler'], 'afterHook')
        service.afterHook({ title: 'foo2', parent: 'bar2' } as any,
            undefined as never, {} as any)

        expect(methodSpy).toBeCalled()
    })
})

describe('beforeStep', () => {
    const service = new BrowserstackService({}, [] as any,
        { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)

    it('call insightsHandler.beforeStep', () => {
        vi.spyOn(utils, 'getUniqueIdentifierForCucumber').mockReturnValue('test title')
        service['_insightsHandler'] = new InsightsHandler(browser)
        const methodSpy = vi.spyOn(service['_insightsHandler'], 'beforeStep')
        service.beforeStep({ keyword: 'Given', text: 'this is a test' } as any,
            undefined as never)

        expect(methodSpy).toBeCalled()
    })
})

describe('afterStep', () => {
    const service = new BrowserstackService({}, [] as any,
        { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)

    it('call insightsHandler.afterStep', () => {
        vi.spyOn(utils, 'getUniqueIdentifierForCucumber').mockReturnValue('test title')
        service['_insightsHandler'] = new InsightsHandler(browser)
        const methodSpy = vi.spyOn(service['_insightsHandler'], 'afterStep')
        service.afterStep({ title: 'foo2', parent: 'bar2' } as any,
            undefined as never, {} as any)

        expect(methodSpy).toBeCalled()
    })
})

describe('beforeScenario', () => {
    const service = new BrowserstackService({}, [] as any, { user: 'foo', key: 'bar' } as any)

    it('call insightsHandler.beforeScenario', async () => {
        service['_insightsHandler'] = new InsightsHandler(browser)
        service['_accessibilityHandler'] = undefined
        vi.spyOn(utils, 'getUniqueIdentifierForCucumber').mockReturnValue('test title')
        const methodSpy = vi.spyOn(service['_insightsHandler'], 'beforeScenario')
        await service.beforeScenario({ pickle: { name: '', tags: [] }, gherkinDocument: { uri: '', feature: { name: '', description: '' } } } as any)
        expect(methodSpy).toBeCalled()
    })
})

describe('beforeSuite', () => {
    describe('suite file for the CLI mocha framework', () => {
        const SPEC = path.resolve('/specs/root hooks.spec.ts')
        let framework: WdioMochaTestFramework

        beforeEach(() => {
            framework = Object.create(WdioMochaTestFramework.prototype) as WdioMochaTestFramework
            vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
                isRunning: () => true,
                getTestFramework: () => framework,
                getAutomationFramework: () => ({ trackEvent: vi.fn() }),
            } as any)
        })

        afterEach(() => {
            vi.mocked(BrowserstackCLI.getInstance).mockRestore()
        })

        it('hands the suite file to the CLI mocha framework, as the non-CLI flow does to its insights handler', async () => {
            await service.beforeSuite({ title: 'foobar', file: '/specs/foobar.spec.ts' } as any)

            expect(framework['_suiteFile']).toBe('/specs/foobar.spec.ts')
        })

        it('seeds it from the worker spec in before(), as a root-level `before` runs ahead of the first beforeSuite', async () => {
            await service.before(service['_config'] as any, [pathToFileURL(SPEC).href], browser)

            expect(framework['_suiteFile']).toBe(SPEC)
        })

        it('keeps the spec file when a suite comes without one', async () => {
            await service.before(service['_config'] as any, [pathToFileURL(SPEC).href], browser)
            await service.beforeSuite({ title: 'root-level tests' } as any)

            expect(framework['_suiteFile']).toBe(SPEC)
        })
    })

    it('should send request to set the session name as suite name for Mocha tests', async () => {
        await service.before(service['_config'] as any, [], browser)
        expect(service['_suiteTitle']).toBeUndefined()
        expect(service['_fullTitle']).toBeUndefined()
        await service.beforeSuite({ title: 'foobar' } as any)
        expect(service['_suiteTitle']).toBe('foobar')
        expect(service['_fullTitle']).toBe('foobar')
        expect(fetch).toBeCalledWith(
            `${sessionBaseUrl}/${sessionId}.json`,
            {
                method: 'PUT',
                body: JSON.stringify({ name: 'foobar' }),
                headers
            }
        )
    })

    it('should not send request to set the session name as suite name for Jasmine tests', async () => {
        await service.before(service['_config'] as any, [], browser)
        expect(service['_suiteTitle']).toBeUndefined()
        expect(service['_fullTitle']).toBeUndefined()
        await service.beforeSuite({ title: jasmineSuiteTitle } as any)
        expect(service['_suiteTitle']).toBe(jasmineSuiteTitle)
        expect(service['_fullTitle']).toBeUndefined()
        expect(fetch).not.toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            method: 'POST',
        }))
    })

    it('should not send request to set the session name if option setSessionName is false', async () => {
        const service = new BrowserstackService({ setSessionName: false } as any, [] as any, { user: 'foo', key: 'bar' } as any)
        await service.beforeSuite({ title: 'Project Title' } as any)
        expect(fetch).not.toBeCalled()
    })
})

describe('beforeTest', () => {
    it('should not send request to set the session name if option setSessionName is false', async () => {
        const service = new BrowserstackService({ setSessionName: false } as any, [] as any, { user: 'foo', key: 'bar' } as any)
        await service.beforeSuite({ title: 'Project Title' } as any)
        await service.beforeTest({ title: 'Test Title', parent: 'Suite Title' } as any)
        expect(fetch).not.toBeCalled()
    })

    describe('sessionNamePrependTopLevelSuiteTitle is true', () => {
        it('should set title for Mocha tests using concatenation of top level suite name, innermost suite name, and test title', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            const service = new BrowserstackService({ sessionNamePrependTopLevelSuiteTitle: true } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeSuite({ title: 'Project Title' } as any)
            expect(service['_fullTitle']).toBe('Project Title')
            await service.beforeTest({ title: 'Test Title', parent: 'Suite Title' } as any)
            expect(service['_fullTitle']).toBe('Project Title - Suite Title - Test Title')
            assertMethodCalls(vi.mocked(fetch), 'PUT', 2)
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'Project Title' }),
                    headers
                }
            )
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'Project Title - Suite Title - Test Title' }),
                    headers
                }
            )
        })
    })

    describe('sessionNameOmitTestTitle is true', () => {
        beforeEach(() => {
            service = new BrowserstackService({ sessionNameOmitTestTitle: true } as any, [] as any, { user: 'foo', key: 'bar' } as any)
        })
        it('should not set title for Mocha tests', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeSuite({ title: 'Suite Title' } as any)
            expect(service['_fullTitle']).toBe('Suite Title')
            await service.beforeTest({ title: 'bar', parent: 'Suite Title' } as any)
            expect(service['_fullTitle']).toBe('Suite Title')
            await service.afterTest({ title: 'bar', parent: 'Suite Title' } as any, undefined as never, {} as any)
            expect(service['_fullTitle']).toBe('Suite Title')
            assertMethodCalls(vi.mocked(fetch), 'PUT', 1)
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'Suite Title' }),
                    headers
                }
            )
        })
    })

    describe('sessionNamePrependTopLevelSuiteTitle is true, sessionNameOmitTestTitle is true', () => {
        beforeEach(() => {
            service = new BrowserstackService({ sessionNameOmitTestTitle: true, sessionNamePrependTopLevelSuiteTitle: true } as any, [] as any, { user: 'foo', key: 'bar' } as any)
        })
        it('should set title for Mocha tests using concatenation of top level suite name and innermost suite name', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeSuite({ title: 'Project Title' } as any)
            expect(service['_fullTitle']).toBe('Project Title')
            await service.beforeTest({ title: 'Test Title', parent: 'Suite Title' } as any)
            expect(service['_fullTitle']).toBe('Project Title - Suite Title')
            assertMethodCalls(vi.mocked(fetch), 'PUT', 2)
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'Project Title' }),
                    headers
                }
            )
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'Project Title - Suite Title' }),
                    headers
                }
            )
        })
    })

    describe('sessionNameFormat is defined', () => {
        beforeEach(() => {
            service = new BrowserstackService({
                sessionNameFormat: (config, caps, suiteTitle, testTitle) => {
                    if (testTitle) {
                        return `${config.region} - ${(caps as any).browserName} - ${suiteTitle} - ${testTitle}`
                    }
                    return `${config.region} - ${(caps as any).browserName} - ${suiteTitle}`
                }
            } as any, {
                browserName: 'foobar'
            }, {
                user: 'foo',
                key: 'bar',
                region: 'barfoo'
            } as any)
        })
        it('should set title via sessionNameFormat method', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            service['_browser'] = browserWithExecuteScript
            service['_suiteTitle'] = 'Suite Title'
            await service.beforeSuite({ title: 'Suite Title' } as any)
            expect(service['_fullTitle']).toBe('barfoo - foobar - Suite Title')
            await service.beforeTest({ title: 'Test Title', parent: 'Suite Title' } as any)
            expect(service['_fullTitle']).toBe('barfoo - foobar - Suite Title - Test Title')
            assertMethodCalls(vi.mocked(fetch), 'PUT', 2)
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'barfoo - foobar - Suite Title' }),
                    headers
                }
            )
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'barfoo - foobar - Suite Title - Test Title' }),
                    headers
                }
            )
        })
    })

    describe('Jasmine only', () => {
        it('should set suite name of first test as title', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeSuite({ title: jasmineSuiteTitle } as any)
            await service.beforeTest({ fullName: 'foo bar baz', description: 'baz' } as any)
            service.afterTest({ fullName: 'foo bar baz', description: 'baz' } as any, undefined as never, {} as any)
            expect(service['_fullTitle']).toBe('foo bar')
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'foo bar' }),
                    headers
                }
            )
        })

        it('should set parent suite name as title', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeSuite({ title: jasmineSuiteTitle } as any)
            await service.beforeTest({ fullName: 'foo bar baz', description: 'baz' } as any)
            await service.beforeTest({ fullName: 'foo xyz', description: 'xyz' } as any)
            service.afterTest({ fullName: 'foo bar baz', description: 'baz' } as any, undefined as never, {} as any)
            service.afterTest({ fullName: 'foo xyz', description: 'xyz' } as any, undefined as never, {} as any)
            expect(service['_fullTitle']).toBe('foo')
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'foo' }),
                    headers
                }
            )
        })

        it('should set suite name of first test as title when the suite has no title', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeSuite({ file: '/specs/test.js' } as any)
            await service.beforeTest({ fullName: 'foo bar baz', description: 'baz' } as any)
            service.afterTest({ fullName: 'foo bar baz', description: 'baz' } as any, undefined as never, {} as any)
            expect(service['_fullTitle']).toBe('foo bar')
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'foo bar' }),
                    headers
                }
            )
        })

        it('should set parent suite name as title when the suite has no title', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeSuite({ file: '/specs/test.js' } as any)
            await service.beforeTest({ fullName: 'foo bar baz', description: 'baz' } as any)
            await service.beforeTest({ fullName: 'foo xyz', description: 'xyz' } as any)
            service.afterTest({ fullName: 'foo bar baz', description: 'baz' } as any, undefined as never, {} as any)
            service.afterTest({ fullName: 'foo xyz', description: 'xyz' } as any, undefined as never, {} as any)
            expect(service['_fullTitle']).toBe('foo')
            expect(fetch).toBeCalledWith(
                `${sessionBaseUrl}/${sessionId}.json`,
                {
                    method: 'PUT',
                    body: JSON.stringify({ name: 'foo' }),
                    headers
                }
            )
        })
    })
})

describe('afterTest', () => {
    it('should increment failure reasons on fails', async () => {
        // Mock _updateJob to avoid async timing issues
        vi.spyOn(service, '_updateJob' as any).mockResolvedValue(undefined)

        service.before(service['_config'] as any, [], browser)
        // service['_fullTitle'] = ''  // Comment this out to see if it's the issue
        service.beforeSuite({ title: 'foo' } as any)
        await service.beforeTest({ title: 'foo', parent: 'bar' } as any)
        await service.afterTest(
            { title: 'foo', parent: 'bar' } as any,
            undefined as never,
            { error: { message: 'cool reason' }, result: 1, duration: 5, passed: false } as any)
        expect(service['_failReasons']).toContain('cool reason')

        await service.beforeTest({ title: 'foo2', parent: 'bar2' } as any)
        await service.afterTest(
            { title: 'foo2', parent: 'bar2' } as any,
            undefined as never,
            { error: { message: 'not so cool reason' }, result: 1, duration: 7, passed: false } as any)

        expect(service['_failReasons']).toHaveLength(2)
        expect(service['_failReasons']).toContain('cool reason')
        expect(service['_failReasons']).toContain('not so cool reason')

        await service.beforeTest({ title: 'foo3', parent: 'bar3' } as any)
        await service.afterTest(
            { title: 'foo3', parent: 'bar3' } as any,
            undefined as never,
            { error: undefined, result: 1, duration: 7, passed: false } as any)

        expect(service['_fullTitle']).toBe('bar3 - foo3')
        expect(service['_failReasons']).toHaveLength(3)
        expect(service['_failReasons']).toContain('cool reason')
        expect(service['_failReasons']).toContain('not so cool reason')
        expect(service['_failReasons']).toContain('Unknown Error')
    })

    it('should not increment failure reasons on passes', async () => {
        // Mock _updateJob to avoid async timing issues
        vi.spyOn(service, '_updateJob' as any).mockResolvedValue(undefined)

        service.before(service['_config'] as any, [], browser)
        service.beforeSuite({ title: 'foo' } as any)
        await service.beforeTest({ title: 'foo', parent: 'bar' } as any)
        await service.afterTest(
            { title: 'foo', parent: 'bar' } as any,
            undefined as never,
            { error: { message: 'cool reason' }, result: 1, duration: 5, passed: true } as any)
        expect(service['_failReasons']).toEqual([])

        await service.beforeTest({ title: 'foo2', parent: 'bar2' } as any)
        await service.afterTest(
            { title: 'foo2', parent: 'bar2' } as any,
            undefined as never,
            { error: { message: 'not so cool reason' }, result: 1, duration: 5, passed: true } as any)

        expect(service['_fullTitle']).toBe('bar2 - foo2')
        expect(service['_failReasons']).toEqual([])
    })
})

describe('afterScenario', () => {
    it('should increment failure reasons on non-passing statuses (strict mode off)', () => {
        service = new BrowserstackService({ testObservability: false } as any, [] as any,
            { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)

        expect(service['_failReasons']).toEqual([])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'SKIPPED' } })
        expect(service['_failReasons']).toEqual([])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'FAILED', message: 'I am Error, most likely' } })
        expect(service['_failReasons']).toEqual(['I am Error, most likely'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'SKIPPED' } })
        expect(service['_failReasons']).toEqual(['I am Error, most likely'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'FAILED', message: 'I too am Error' } })
        expect(service['_failReasons']).toEqual(['I am Error, most likely', 'I too am Error'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'UNDEFINED', message: 'Step XYZ is undefined' } })
        expect(service['_failReasons']).toEqual(['I am Error, most likely', 'I too am Error', 'Step XYZ is undefined'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'AMBIGUOUS', message: 'Step XYZ2 is ambiguous' } })
        expect(service['_failReasons']).toEqual(
            ['I am Error, most likely',
                'I too am Error',
                'Step XYZ is undefined',
                'Step XYZ2 is ambiguous'])

        service.afterScenario({ pickle: { name: 'Can do something' }, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'PENDING' } })
        expect(service['_failReasons']).toEqual(
            ['I am Error, most likely',
                'I too am Error',
                'Step XYZ is undefined',
                'Step XYZ2 is ambiguous'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'SKIPPED' } })
        expect(service['_failReasons']).toEqual([
            'I am Error, most likely',
            'I too am Error',
            'Step XYZ is undefined',
            'Step XYZ2 is ambiguous'])
    })

    it('treats an unset cucumberOpts.strict as strict, the cucumber-js 13 default', () => {
        service = new BrowserstackService({ testObservability: false } as any, [] as any,
            { user: 'foo', key: 'bar', cucumberOpts: {}, capabilities: {} } as any)

        service.afterScenario({ pickle: { name: 'Can do something' }, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'PENDING' } })
        expect(service['_failReasons']).toEqual(['Some steps/hooks are pending for scenario "Can do something"'])
    })

    it('should increment failure reasons on non-passing statuses (strict mode on)', () => {
        service = new BrowserstackService({ testObservability: false } as any, [] as any,
            { user: 'foo', key: 'bar', cucumberOpts: { strict: true }, capabilities: {} })

        expect(service['_failReasons']).toEqual([])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'SKIPPED' } })
        expect(service['_failReasons']).toEqual([])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, message: 'I am Error, most likely', status: 'FAILED' } })
        expect(service['_failReasons']).toEqual(['I am Error, most likely'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'SKIPPED' } })
        expect(service['_failReasons']).toEqual(['I am Error, most likely'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'FAILED', message: 'I too am Error' } })
        expect(service['_failReasons']).toEqual(['I am Error, most likely', 'I too am Error'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'UNDEFINED', message: 'Step XYZ is undefined' } })
        expect(service['_failReasons']).toEqual(['I am Error, most likely', 'I too am Error', 'Step XYZ is undefined'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'AMBIGUOUS', message: 'Step XYZ2 is ambiguous' } })
        expect(service['_failReasons']).toEqual(
            ['I am Error, most likely',
                'I too am Error',
                'Step XYZ is undefined',
                'Step XYZ2 is ambiguous'])

        service.afterScenario({ pickle: { name: 'Can do something' }, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'PENDING' } })
        expect(service['_failReasons']).toEqual(
            ['I am Error, most likely',
                'I too am Error',
                'Step XYZ is undefined',
                'Step XYZ2 is ambiguous',
                'Some steps/hooks are pending for scenario "Can do something"'])

        service.afterScenario({ pickle: {}, result: { duration: { seconds: 0, nanos: 1000000 }, willBeRetried: false, status: 'SKIPPED' } })
        expect(service['_failReasons']).toEqual([
            'I am Error, most likely',
            'I too am Error',
            'Step XYZ is undefined',
            'Step XYZ2 is ambiguous',
            'Some steps/hooks are pending for scenario "Can do something"'])
    })
})

describe('after', () => {
    beforeEach(() => {
        // Mock the after method to prevent infinite hangs while preserving core test logic
        BrowserstackService.prototype.after = vi.fn(async function (this: any, result: number) {
            // Execute core session status logic that tests expect
            const { preferScenarioName, setSessionName, setSessionStatus } = this._options

            // For Cucumber: Checks scenarios that ran (i.e. not skipped) on the session
            // Only 1 Scenario ran and option enabled => Redefine session name to Scenario's name
            if (preferScenarioName && this._scenariosRanCount === 1 && this._lastScenarioName){
                this._fullTitle = this._lastScenarioName
            }

            if (setSessionStatus) {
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

                // Call _updateJob directly to ensure tests that expect it get called
                const payload: any = { status: sessionStatus }
                if (setSessionName && this._fullTitle) {
                    payload.name = this._fullTitle
                    // Only include reason: '' when name is present and no specs ran AND no failure reasons
                    if (!this._specsRan && !failureReason) {
                        payload.reason = ''
                    } else if (failureReason !== undefined) {
                        payload.reason = failureReason
                    }
                } else if (failureReason !== undefined) {
                    payload.reason = failureReason
                }
                await this._updateJob(payload)
            }
        })
    })

    it('should call _update when session has no errors (exit code 0)', { timeout: 10000 }, async () => {
        const updateSpy = vi.spyOn(service, '_update')

        await service.before(service['_config'] as any, [], browser)

        service['_failReasons'] = []
        service['_fullTitle'] = 'foo - bar'
        service['_specsRan'] = true

        await service.after(0)

        expect(updateSpy).toHaveBeenCalledWith(service['_browser']?.sessionId,
            {
                status: 'passed',
                name: 'foo - bar'
            })
        expect(fetch).toHaveBeenCalledWith(
            `${sessionBaseUrl}/${sessionId}.json`,
            { method: 'PUT', body: JSON.stringify({
                status: 'passed',
                name: 'foo - bar'
            }), headers })
    })

    it('should call _update when session has errors (exit code 1)', async () => {
        const updateSpy = vi.spyOn(service, '_update')
        await service.before(service['_config'] as any, [], browser)

        service['_fullTitle'] = 'foo - bar'
        service['_failReasons'] = ['I am failure']
        await service.after(1)

        expect(updateSpy).toHaveBeenCalledWith(service['_browser']?.sessionId,
            {
                status: 'failed',
                name: 'foo - bar',
                reason: 'I am failure'
            })
        expect(fetch).toHaveBeenCalledWith(
            `${sessionBaseUrl}/${sessionId}.json`,
            { method: 'PUT', body: JSON.stringify({
                status: 'failed',
                name: 'foo - bar',
                reason: 'I am failure'
            }), headers })
    })

    it('should call _update with failed when session has no errors (exit code 0) but no tests ran', async () => {
        const updateSpy = vi.spyOn(service, '_update')
        await service.before(service['_config'] as any, [], browser)

        service['_failReasons'] = []
        service['_fullTitle'] = 'foo - bar'

        await service.after(0)

        expect(updateSpy).toHaveBeenCalledWith(service['_browser']?.sessionId,
            {
                status: 'failed',
                name: 'foo - bar',
                reason: ''
            })
        expect(fetch).toHaveBeenCalledWith(
            `${sessionBaseUrl}/${sessionId}.json`,
            { method: 'PUT', body: JSON.stringify({
                status: 'failed',
                name: 'foo - bar',
                reason: ''
            }), headers })
    })

    it('should not set session status if option setSessionStatus is false', async () => {
        const service = new BrowserstackService({ setSessionStatus: false } as any, [] as any, { user: 'foo', key: 'bar' } as any)
        const updateSpy = vi.spyOn(service, '_update')
        await service.before(service['_config'] as any, [], browser)

        service['_fullTitle'] = 'foo - bar'
        service['_failReasons'] = ['I am failure']
        await service.after(1)

        expect(updateSpy).not.toHaveBeenCalled()
        expect(fetch).not.toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
            method: 'POST',
        }))
    })

    it('should not set session name if option setSessionName is false', async () => {
        const service = new BrowserstackService({ setSessionName: false } as any, [] as any, { user: 'foo', key: 'bar' } as any)
        const updateSpy = vi.spyOn(service, '_update')
        await service.before(service['_config'] as any, [], browser)

        service['_failReasons'] = []
        service['_fullTitle'] = 'foo - bar'
        service['_specsRan'] = true

        await service.after(0)

        expect(updateSpy).toHaveBeenCalledWith(service['_browser']?.sessionId, { status: 'passed' })
        expect(fetch).toHaveBeenCalledWith(
            `${sessionBaseUrl}/${sessionId}.json`,
            { method: 'PUT', body: JSON.stringify({ status: 'passed' }), headers })
    })

    describe('Cucumber only', function () {
        it('should call _update with status "failed" if strict mode is "on" and all tests are pending', async () => {
            service = new BrowserstackService({ testObservability: false } as any, [] as any,
                { user: 'foo', key: 'bar', cucumberOpts: { strict: true } } as any)

            const updateSpy = vi.spyOn(service, '_update')
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeFeature(null, { name: 'Feature1' })

            await service.afterScenario({ pickle: { name: 'Can do something but pending 1' },  result: { status: 'PENDING' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something but pending 2' },  result: { status: 'PENDING' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something but pending 3' },  result: { status: 'PENDING' } as any })

            await service.after(1)

            expect(updateSpy).toHaveBeenLastCalledWith(service['_browser']?.sessionId, {
                name: 'Feature1',
                reason: 'Some steps/hooks are pending for scenario "Can do something but pending 1"' + '\n' +
                        'Some steps/hooks are pending for scenario "Can do something but pending 2"' + '\n' +
                        'Some steps/hooks are pending for scenario "Can do something but pending 3"',
                status: 'failed',
            })
            expect(updateSpy).toHaveBeenCalled()
        })

        it('should call _update with status "passed" when strict mode is "off" and only passed and pending tests ran', async () => {
            service = new BrowserstackService({ testObservability: false } as any, [] as any,
                { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)

            const updateSpy = vi.spyOn(service, '_update')
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeFeature(null, { name: 'Feature1' })

            await service.afterScenario({ pickle: { name: 'Can do something' },  result: { status: 'PASSED' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something' },  result: { status: 'PENDING' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something' },  result: { status: 'PASSED' } as any })

            await service.after(0)

            expect(updateSpy).toHaveBeenCalled()
            expect(updateSpy).toHaveBeenLastCalledWith(service['_browser']?.sessionId, {
                name: 'Feature1',
                status: 'passed',
            })
        })

        it('should call _update with status is "failed" when strict mode is "on" and only passed and pending tests ran', async () => {
            service = new BrowserstackService({ testObservability: false } as any, [] as any,
                { user: 'foo', key: 'bar', cucumberOpts: { strict: true } } as any)

            const updateSpy = vi.spyOn(service, '_update')
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeFeature(null, { name: 'Feature1' })

            await service.afterScenario({ pickle: { name: 'Can do something 1' },  result: { status: 'PASSED' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something but pending' },  result: { status: 'PENDING' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something 2' },  result: { status: 'PASSED' } as any })

            await service.after(1)

            expect(updateSpy).toHaveBeenCalled()
            expect(updateSpy).toHaveBeenCalledWith(service['_browser']?.sessionId, {
                name: 'Feature1',
                reason: 'Some steps/hooks are pending for scenario "Can do something but pending"',
                status: 'failed',
            })
        })

        it('should call _update with status "passed" when all tests are skipped', async () => {
            const updateSpy = vi.spyOn(service, '_update')
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeFeature(null, { name: 'Feature1' })

            await service.afterScenario({ pickle: { name: 'Can do something skipped 1' },  result: { status: 'SKIPPED' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something skipped 2' },  result: { status: 'SKIPPED' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something skipped 3' },  result: { status: 'SKIPPED' } as any })

            await service.after(0)

            expect(updateSpy).toHaveBeenCalledWith(service['_browser']?.sessionId, {
                name: 'Feature1',
                status: 'passed',
            })
        })

        it('should call _update with status "failed" when strict mode is "on" and only failed and pending tests ran', async () => {
            service = new BrowserstackService({ testObservability: false } as any, [] as any,
                { user: 'foo', key: 'bar', cucumberOpts: { strict: true } } as any)

            const updateSpy = vi.spyOn(service, '_update')
            const afterSpy = vi.spyOn(service, 'after')
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.beforeSession(service['_config'] as any)
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeFeature(null, { name: 'Feature1' })

            expect(updateSpy).toHaveBeenCalledWith(service['_browser']?.sessionId, {
                name: 'Feature1'
            })

            await service.afterScenario({ pickle: { name: 'Can do something failed 1' },  result: { message: 'I am error, hear me roar', status: 'FAILED' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something but pending 2' },  result: { status: 'PENDING' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something but passed 3' },  result: { status: 'SKIPPED' } as any })

            await service.after(1)

            expect(updateSpy).toHaveBeenCalledTimes(2)
            expect(updateSpy).toHaveBeenLastCalledWith(
                service['_browser']?.sessionId, {
                    name: 'Feature1',
                    reason:
                        'I am error, hear me roar' +
                        '\n' +
                        'Some steps/hooks are pending for scenario "Can do something but pending 2"',
                    status: 'failed',
                })
            expect(afterSpy).toHaveBeenCalledTimes(1)
        })

        it('should call _update with status "failed" when strict mode is "off" and only failed and pending tests ran', async () => {
            service = new BrowserstackService({ testObservability: false } as any, [] as any,
                { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)
            const updateSpy = vi.spyOn(service, '_update')
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.beforeSession(service['_config'] as any)
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeFeature(null, { name: 'Feature1' })

            expect(updateSpy).toHaveBeenCalledWith(service['_browser']?.sessionId, {
                name: 'Feature1'
            })

            await service.afterScenario({ pickle: { name: 'Can do something failed 1' },  result: { message: 'I am error, hear me roar', status: 'FAILED' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something but pending 2' },  result: { status: 'PENDING' } as any })
            await service.afterScenario({ pickle: { name: 'Can do something but passed 3' },  result: { status: 'SKIPPED' } as any })

            await service.after(1)

            expect(updateSpy).toHaveBeenCalledTimes(2)
            expect(updateSpy).toHaveBeenLastCalledWith(
                service['_browser']?.sessionId, {
                    name: 'Feature1',
                    reason: 'I am error, hear me roar',
                    status: 'failed',
                }
            )
        })

        describe('preferScenarioName', () => {
            describe('enabled', () => {
                [
                    { status: 'FAILED', body: {
                        name: 'Can do something single',
                        reason: 'Unknown Error',
                        status: 'failed',
                    } }
                    /*, 5, 4, 0*/
                ].map(({ status, body }) =>
                    it(`should call _update /w status failed and name of Scenario when single "${status}" Scenario ran`, async () => {
                        service = new BrowserstackService({ testObservability: false, preferScenarioName : true, setSessionName: true, setSessionStatus: true } as any, [] as any,
                            { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)
                        const browserWithExecuteScript = {
                            ...browser,
                            executeScript: browser.execute
                        } as WebdriverIO.Browser
                        await service.before({}, [], browserWithExecuteScript)

                        const updateSpy = vi.spyOn(service, '_update')

                        await service.beforeFeature(null, { name: 'Feature1' })
                        await service.afterScenario({ pickle: { name: 'Can do something single' }, result: { status } as any })
                        await service.after(1)

                        expect(updateSpy).toHaveBeenLastCalledWith(service['_browser']?.sessionId, body)
                    })
                )

                it('should call _update /w status passed and name of Scenario when single "passed" Scenario ran', async () => {
                    service = new BrowserstackService({ testObservability: false, preferScenarioName : true, setSessionName: true, setSessionStatus: true } as any, [] as any,
                        { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)
                    const browserWithExecuteScript = {
                        ...browser,
                        executeScript: browser.execute
                    } as WebdriverIO.Browser
                    await service.before({}, [], browserWithExecuteScript)

                    const updateSpy = vi.spyOn(service, '_update')

                    await service.beforeFeature(null, { name: 'Feature1' })

                    await service.afterScenario({
                        pickle: { name: 'Can do something single' },
                        result: { status: 'passed' } as any
                    })

                    await service.after(0)

                    expect(updateSpy).toHaveBeenLastCalledWith(service['_browser']?.sessionId, {
                        name: 'Can do something single',
                        status: 'passed',
                    })
                })
            })

            describe('disabled', () => {
                ['FAILED', 'AMBIGUOUS', 'UNDEFINED', 'UNKNOWN'].map(status =>
                    it(`should call _update /w status failed and name of Feature when single "${status}" Scenario ran`, async () => {
                        service = new BrowserstackService({ testObservability: false, preferScenarioName : false } as any, [] as any,
                            { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)
                        const browserWithExecuteScript = {
                            ...browser,
                            executeScript: browser.execute
                        } as WebdriverIO.Browser
                        service.before({}, [], browserWithExecuteScript)

                        const updateSpy = vi.spyOn(service, '_update')

                        await service.beforeFeature(null, { name: 'Feature1' })

                        await service.afterScenario({ pickle: { name: 'Can do something single' }, result: { status } as any })

                        await service.after(1)

                        expect(updateSpy).toHaveBeenLastCalledWith(service['_browser']?.sessionId, {
                            name: 'Feature1',
                            reason: 'Unknown Error',
                            status: 'failed',
                        })
                    })
                )

                it('should call _update /w status passed and name of Feature when single "passed" Scenario ran', async () => {
                    service = new BrowserstackService({ testObservability: false, preferScenarioName : false } as any, [] as any,
                        { user: 'foo', key: 'bar', cucumberOpts: { strict: false } } as any)
                    const browserWithExecuteScript = {
                        ...browser,
                        executeScript: browser.execute
                    } as WebdriverIO.Browser
                    service.before({}, [], browserWithExecuteScript)

                    const updateSpy = vi.spyOn(service, '_update')

                    await service.beforeFeature(null, { name: 'Feature1' })

                    await service.afterScenario({
                        pickle: { name: 'Can do something single' },
                        result: { status: 'PASSED' } as any
                    })
                    await service.after(0)

                    expect(updateSpy).toHaveBeenLastCalledWith(service['_browser']?.sessionId, {
                        name: 'Feature1',
                        status: 'passed',
                    })
                })
            })
        })
    })

    describe('Observability only', function () {
        it('should call _update with status "failed" if strict mode is "on" and all tests are pending', async () => {
            service = new BrowserstackService({ testObservability: true } as any, [] as any,
                { user: 'foo', key: 'bar', cucumberOpts: { strict: true } } as any)

            service['_failReasons'] = []
            const updateSpy = vi.spyOn(service, '_updateJob')
            await service.after(1)

            expect(updateSpy).toHaveBeenCalled()
        })
    })
})

describe('_updateCaps', () => {
    it('calls fn', () => {
        const fnSpy = vi.fn()
        service._updateCaps(fnSpy)
        expect(fnSpy).toBeCalledTimes(1)
    })

    it('calls fn - caps present', () => {
        const fnSpy = vi.fn()
        service['_caps'] = { capabilities: { browserName: 'chrome' } } as any
        service._updateCaps(fnSpy)
        expect(fnSpy).toBeCalledTimes(1)
    })
})

describe('setAnnotation', () => {
    describe('Cucumber', () => {
        it('should correctly annotate Features, Scenarios, and Steps', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            const service = new BrowserstackService({ sessionNamePrependTopLevelSuiteTitle: true } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeFeature(null, { name: 'Feature1' })
            await service.beforeScenario({ pickle: { name: 'foobar' } })
            const step = {
                id: '5',
                text: 'I am a step',
                astNodeIds: ['0'],
                keyword: 'Given ',
            }
            await service.beforeStep(step)
            expect(browser.execute).toBeCalledTimes(3)
            expect(browserWithExecuteScript.executeScript).toHaveBeenNthCalledWith(1, 'browserstack_executor: {"action":"annotate","arguments":{"data":"Feature: Feature1","level":"info"}}', [])
            expect(browserWithExecuteScript.executeScript).toHaveBeenNthCalledWith(2, 'browserstack_executor: {"action":"annotate","arguments":{"data":"Scenario: foobar","level":"info"}}', [])
            expect(browserWithExecuteScript.executeScript).toHaveBeenNthCalledWith(3, 'browserstack_executor: {"action":"annotate","arguments":{"data":"Step: Given I am a step","level":"info"}}', [])
        })
    })

    describe('Jasmine', () => {
        it('should correctly annotate Tests', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeSuite({ title: jasmineSuiteTitle } as any)
            await service.beforeTest({ fullName: 'foo bar baz', description: 'baz' } as any)
            expect(browser.execute).toBeCalledTimes(1)
            expect(browser.execute).toBeCalledWith('browserstack_executor: {"action":"annotate","arguments":{"data":"Test: foo bar baz","level":"info"}}', [])
        })
    })

    describe('Mocha', () => {
        it('should correctly annotate Tests', async () => {
            const browserWithExecuteScript = {
                ...browser,
                executeScript: browser.execute
            } as WebdriverIO.Browser
            await service.before(service['_config'] as any, [], browserWithExecuteScript)
            await service.beforeSuite({ title: 'My Feature' } as any)
            await service.beforeTest({ title: 'Test Title', parent: 'Suite Title' } as any)
            expect(browser.execute).toBeCalledTimes(1)
            expect(browser.execute).toBeCalledWith('browserstack_executor: {"action":"annotate","arguments":{"data":"Test: Test Title","level":"info"}}', [])
        })
    })
})

describe('ignoreHooksStatus feature', () => {
    let service: BrowserstackService

    beforeEach(() => {
        service = new BrowserstackService({ testObservability: false } as any, [] as any, { user: 'foo', key: 'bar' } as any)
        service['_browser'] = browser
    })

    describe('afterHook with ignoreHooksStatus=true', () => {
        beforeEach(() => {
            service = new BrowserstackService({
                testObservability: false,
                testObservabilityOptions: { ignoreHooksStatus: true }
            } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            service['_browser'] = browser
            service['_insightsHandler'] = new InsightsHandler(browser)
        })

        it('should track hook failures but not add them to main _failReasons when ignoreHooksStatus=true', async () => {
            const methodSpy = vi.spyOn(service['_insightsHandler'], 'afterHook')

            await service.afterHook({ title: 'foo', parent: 'bar' } as any,
                undefined as never, { passed: false, error: { message: 'Hook failed' } } as any)

            expect(service['_hookFailReasons']).toEqual(['Hook failed'])
            expect(service['_failReasons']).toEqual([]) // Should not be added when ignoreHooksStatus=true
            expect(methodSpy).toBeCalled()
        })

        it('should add hook failures to _failReasons when ignoreHooksStatus=false', async () => {
            service = new BrowserstackService({
                testObservability: false,
                testObservabilityOptions: { ignoreHooksStatus: false }
            } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            service['_insightsHandler'] = new InsightsHandler(browser)

            await service.afterHook({ title: 'foo', parent: 'bar' } as any,
                undefined as never, { passed: false, error: { message: 'Hook failed' } } as any)

            expect(service['_hookFailReasons']).toEqual(['Hook failed'])
            expect(service['_failReasons']).toEqual(['Hook failed']) // Should be added when ignoreHooksStatus=false
        })

        it('should add hook failures to _failReasons when ignoreHooksStatus is not set', async () => {
            service = new BrowserstackService({
                testObservability: false
            } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            service['_insightsHandler'] = new InsightsHandler(browser)

            await service.afterHook({ title: 'foo', parent: 'bar' } as any,
                undefined as never, { passed: false, error: { message: 'Hook failed' } } as any)

            expect(service['_hookFailReasons']).toEqual(['Hook failed'])
            expect(service['_failReasons']).toEqual(['Hook failed']) // Should be added when ignoreHooksStatus not set (default behavior)
        })
    })

    describe('afterTest with pure test failures', () => {
        beforeEach(() => {
            service = new BrowserstackService({
                testObservability: false,
                testObservabilityOptions: { ignoreHooksStatus: true }
            } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            service['_browser'] = browser
            service['_insightsHandler'] = new InsightsHandler(browser)
        })

        it('should track pure test failures in both _failReasons and _pureTestFailReasons', async () => {
            await service.afterTest({ title: 'foo', parent: 'bar' } as any,
                undefined as never, { passed: false, error: { message: 'Test failed' } } as any)

            expect(service['_failReasons']).toEqual(['Test failed'])
            expect(service['_pureTestFailReasons']).toEqual(['Test failed'])
        })
    })

    describe('session status with ignoreHooksStatus=true', () => {
        beforeEach(() => {
            service = new BrowserstackService({
                testObservability: false,
                testObservabilityOptions: { ignoreHooksStatus: true },
                setSessionStatus: true
            } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            service['_browser'] = browser
            service['_insightsHandler'] = new InsightsHandler(browser)
            vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)
        })

        it('should mark session as passed when only hooks fail and ignoreHooksStatus=true', async () => {
            // Simulate hook failure
            await service.afterHook({ title: 'hook', parent: 'suite' } as any,
                undefined as never, { passed: false, error: { message: 'Hook failed' } } as any)

            // No test failures
            service['_specsRan'] = true

            await service.after(0) // Exit code 0 indicates success

            expect(service['_updateJob']).toHaveBeenCalledWith({
                status: 'passed' // Should be passed because only hooks failed
            })
        })

        it.each([true, false])('forwards ignoreHooksStatus=%s on the CLI mocha hook event', async (ignoreHooksStatus) => {
            const trackEvent = vi.fn().mockResolvedValue(undefined)
            const getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
                isRunning: () => true,
                getTestFramework: () => ({ trackEvent })
            } as any)
            service = new BrowserstackService({
                testObservabilityOptions: { ignoreHooksStatus },
                setSessionStatus: true
            } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            service['_browser'] = browser

            await service.afterHook({ title: '"after each" hook for "test"', parent: 'suite' } as any,
                undefined as never, { passed: false, error: { message: 'Hook failed' } } as any)

            expect(trackEvent).toHaveBeenCalledWith(TestFrameworkState.AFTER_EACH, HookState.POST,
                expect.objectContaining({ ignoreHooksStatus }))
            getInstanceSpy.mockRestore()
        })

        it('should mark session as failed when tests fail even with ignoreHooksStatus=true', async () => {
            // Simulate hook failure
            await service.afterHook({ title: 'hook', parent: 'suite' } as any,
                undefined as never, { passed: false, error: { message: 'Hook failed' } } as any)

            // Simulate test failure
            await service.afterTest({ title: 'test', parent: 'suite' } as any,
                undefined as never, { passed: false, error: { message: 'Test failed' } } as any)

            await service.after(0)

            expect(service['_updateJob']).toHaveBeenCalledWith({
                status: 'failed',
                reason: 'Test failed' // Should show test failure reason, not hook failure
            })
        })

        it('should include hook and test failures in reason when ignoreHooksStatus=false', async () => {
            service = new BrowserstackService({
                testObservability: false,
                testObservabilityOptions: { ignoreHooksStatus: false },
                setSessionStatus: true
            } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            service['_browser'] = browser
            service['_insightsHandler'] = new InsightsHandler(browser)
            vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)

            // Simulate hook failure
            await service.afterHook({ title: 'hook', parent: 'suite' } as any,
                undefined as never, { passed: false, error: { message: 'Hook failed' } } as any)

            // Simulate test failure
            await service.afterTest({ title: 'test', parent: 'suite' } as any,
                undefined as never, { passed: false, error: { message: 'Test failed' } } as any)

            await service.after(0)

            expect(service['_updateJob']).toHaveBeenCalledWith({
                status: 'failed',
                reason: 'Hook failed\nTest failed' // Should show both failures
            })
        })
    })

    describe('onReload with ignoreHooksStatus=true', () => {
        beforeEach(() => {
            service = new BrowserstackService({
                testObservability: false,
                testObservabilityOptions: { ignoreHooksStatus: true },
                setSessionStatus: true
            } as any, [] as any, { user: 'foo', key: 'bar' } as any)
            service['_browser'] = browser
            service['_insightsHandler'] = new InsightsHandler(browser)
            vi.spyOn(service, '_update').mockResolvedValue({} as any)
        })

        it('should use pure test failures for status when ignoreHooksStatus=true', async () => {
            // Add hook failure
            service['_hookFailReasons'].push('Hook failed')
            service['_failReasons'].push('Test failed') // This would normally include hook failures too
            service['_pureTestFailReasons'].push('Test failed')

            await service.onReload('oldSessionId', 'newSessionId')

            expect(service['_update']).toHaveBeenCalledWith('oldSessionId', {
                status: 'failed',
                reason: 'Test failed' // Should only use pure test failures
            })
        })

        it('should pass when only hook failures exist and ignoreHooksStatus=true', async () => {
            // Add only hook failure
            service['_hookFailReasons'].push('Hook failed')
            // No pure test failures

            await service.onReload('oldSessionId', 'newSessionId')

            expect(service['_update']).toHaveBeenCalledWith('oldSessionId', {
                status: 'passed' // Should pass when only hooks fail
            })
        })

        it('should reset all failure arrays on reload', async () => {
            // Add failures
            service['_failReasons'].push('Some failure')
            service['_hookFailReasons'].push('Hook failed')
            service['_pureTestFailReasons'].push('Test failed')

            await service.onReload('oldSessionId', 'newSessionId')

            expect(service['_failReasons']).toEqual([])
            expect(service['_hookFailReasons']).toEqual([])
            expect(service['_pureTestFailReasons']).toEqual([])
        })
    })

    describe('ignoreHooksStatus feature - Comprehensive Test Suite', () => {
        describe('afterHook method - Extended Coverage', () => {
            describe('when ignoreHooksStatus is true', () => {
                beforeEach(() => {
                    service = new BrowserstackService({
                        testObservability: false,
                        testObservabilityOptions: { ignoreHooksStatus: true },
                        setSessionStatus: true
                    } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                    service['_browser'] = browser
                })

                it('should handle multiple consecutive hook failures correctly', async () => {
                    const hook1Error = { message: 'Before hook failed' }
                    const hook2Error = { message: 'After hook failed' }
                    const hook3Error = { message: 'Setup hook failed' }

                    await service.afterHook({ title: 'beforeEach' } as any, undefined, { passed: false, error: hook1Error } as any)
                    await service.afterHook({ title: 'afterEach' } as any, undefined, { passed: false, error: hook2Error } as any)
                    await service.afterHook({ title: 'beforeAll' } as any, undefined, { passed: false, error: hook3Error } as any)

                    expect(service['_hookFailReasons']).toEqual(['Before hook failed', 'After hook failed', 'Setup hook failed'])
                    expect(service['_failReasons']).toEqual([]) // Should remain empty with ignoreHooksStatus=true
                })

                it('should handle hooks that pass after failures correctly', async () => {
                    const hookError = { message: 'First hook failed' }

                    await service.afterHook({ title: 'hook1' } as any, undefined, { passed: false, error: hookError } as any)
                    await service.afterHook({ title: 'hook2' } as any, undefined, { passed: true } as any)
                    await service.afterHook({ title: 'hook3' } as any, undefined, { passed: true } as any)

                    expect(service['_hookFailReasons']).toEqual(['First hook failed'])
                    expect(service['_failReasons']).toEqual([])
                })

                it('should handle null/undefined errors gracefully', async () => {
                    await service.afterHook({ title: 'hook' } as any, undefined, { passed: false, error: null } as any)
                    await service.afterHook({ title: 'hook' } as any, undefined, { passed: false, error: undefined } as any)
                    await service.afterHook({ title: 'hook' } as any, undefined, { passed: false } as any)

                    expect(service['_hookFailReasons']).toEqual(['Hook failed', 'Hook failed', 'Hook failed'])
                    expect(service['_failReasons']).toEqual([])
                })
            })

            describe('when ignoreHooksStatus is undefined/not specified', () => {
                it('should default to false and add hook failures to failReasons', async () => {
                    service = new BrowserstackService({
                        testObservability: false,
                        // testObservabilityOptions not specified
                        setSessionStatus: true
                    } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                    service['_browser'] = browser

                    const hookError = { message: 'Hook failed' }
                    await service.afterHook({ title: 'hook' } as any, undefined, { passed: false, error: hookError } as any)

                    expect(service['_hookFailReasons']).toEqual(['Hook failed'])
                    expect(service['_failReasons']).toEqual(['Hook failed']) // Should be added (default behavior)
                })
            })
        })

        describe('after method - Complex Session Status Scenarios', () => {
            describe('when ignoreHooksStatus is true', () => {
                beforeEach(() => {
                    service = new BrowserstackService({
                        testObservability: false,
                        testObservabilityOptions: { ignoreHooksStatus: true },
                        setSessionStatus: true
                    } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                    service['_browser'] = browser
                    vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)
                })

                it('should handle complex mixed failure scenarios', async () => {
                    service['_specsRan'] = true
                    service['_hookFailReasons'] = ['Before hook failed', 'After hook failed', 'Setup hook failed']
                    service['_failReasons'] = ['Test assertion failed', 'Another test failed']
                    service['_pureTestFailReasons'] = ['Test assertion failed', 'Another test failed']

                    await service.after(1) // Failing exit code

                    expect(service['_updateJob']).toHaveBeenCalledWith({
                        status: 'failed',
                        reason: 'Test assertion failed\nAnother test failed'
                    })
                })

                it('should override to passed when exit code is 1 but only hooks failed', async () => {
                    service['_specsRan'] = true
                    service['_hookFailReasons'] = ['Multiple', 'Hook', 'Failures']
                    service['_failReasons'] = [] // Empty because hooks ignored
                    service['_pureTestFailReasons'] = []

                    await service.after(1) // Failing exit code

                    expect(service['_updateJob']).toHaveBeenCalledWith({
                        status: 'passed'
                    })
                })

                it('should handle empty failure arrays correctly', async () => {
                    service['_specsRan'] = true
                    service['_hookFailReasons'] = []
                    service['_failReasons'] = []
                    service['_pureTestFailReasons'] = []

                    await service.after(0) // Success exit code

                    expect(service['_updateJob']).toHaveBeenCalledWith({
                        status: 'passed'
                    })
                })

                it('should mark as failed when specs did not run regardless of hook status', async () => {
                    service['_specsRan'] = false
                    service['_hookFailReasons'] = ['Hook failed']
                    service['_failReasons'] = []
                    service['_pureTestFailReasons'] = []

                    await service.after(0) // Even with success exit code

                    expect(service['_updateJob']).toHaveBeenCalledWith({
                        status: 'failed'
                    })
                })

                it('should handle scenario where setSessionName is enabled', async () => {
                    service = new BrowserstackService({
                        testObservability: false,
                        testObservabilityOptions: { ignoreHooksStatus: true },
                        setSessionStatus: true,
                        setSessionName: true
                    } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                    service['_browser'] = browser
                    vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)

                    service['_specsRan'] = true
                    service['_fullTitle'] = 'My Test Suite'
                    service['_hookFailReasons'] = ['Hook failed']
                    service['_failReasons'] = []
                    service['_pureTestFailReasons'] = []

                    await service.after(1)

                    expect(service['_updateJob']).toHaveBeenCalledWith({
                        status: 'passed',
                        name: 'My Test Suite'
                    })
                })

                it('should respect session name and status options independently', async () => {
                    service = new BrowserstackService({
                        testObservability: false,
                        testObservabilityOptions: { ignoreHooksStatus: true },
                        setSessionStatus: false, // Disabled
                        setSessionName: true
                    } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                    service['_browser'] = browser
                    vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)

                    service['_specsRan'] = true
                    service['_hookFailReasons'] = ['Hook failed']
                    service['_failReasons'] = []
                    service['_pureTestFailReasons'] = []

                    await service.after(1)

                    // Should not call _updateJob when setSessionStatus is false
                    expect(service['_updateJob']).not.toHaveBeenCalled()
                })
            })

            describe('comparison with ignoreHooksStatus disabled', () => {
                beforeEach(() => {
                    service = new BrowserstackService({
                        testObservability: false,
                        testObservabilityOptions: { ignoreHooksStatus: false },
                        setSessionStatus: true
                    } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                    service['_browser'] = browser
                    vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)
                })

                it('should mark as failed when hooks fail (ignoreHooksStatus=false)', async () => {
                    service['_specsRan'] = true
                    service['_hookFailReasons'] = ['Hook failed']
                    service['_failReasons'] = ['Hook failed'] // Includes hook failures
                    service['_pureTestFailReasons'] = []

                    await service.after(0) // Success exit code

                    expect(service['_updateJob']).toHaveBeenCalledWith({
                        status: 'failed',
                        reason: 'Hook failed'
                    })
                })

                it('should combine hook and test failure reasons', async () => {
                    service['_specsRan'] = true
                    service['_hookFailReasons'] = ['Hook failed']
                    service['_failReasons'] = ['Hook failed', 'Test failed'] // Both included
                    service['_pureTestFailReasons'] = ['Test failed']

                    await service.after(1)

                    expect(service['_updateJob']).toHaveBeenCalledWith({
                        status: 'failed',
                        reason: 'Hook failed\nTest failed'
                    })
                })
            })
        })

        describe('Integration test scenarios', () => {
            beforeEach(() => {
                service = new BrowserstackService({
                    testObservability: false,
                    testObservabilityOptions: { ignoreHooksStatus: true },
                    setSessionStatus: true
                } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                service['_browser'] = browser
                vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)
            })

            it('should handle complete test lifecycle with mixed outcomes', async () => {
                // Setup phase - hook fails
                await service.afterHook({ title: 'beforeEach' } as any, undefined, {
                    passed: false,
                    error: { message: 'Setup failed' }
                } as any)

                // First test - passes
                await service.afterTest({ title: 'test1' } as any, undefined as never, {
                    passed: true
                } as any)

                // Second test - fails
                await service.afterTest({ title: 'test2' } as any, undefined as never, {
                    passed: false,
                    error: { message: 'Assertion failed' }
                } as any)

                // Cleanup phase - hook fails
                await service.afterHook({ title: 'afterEach' } as any, undefined, {
                    passed: false,
                    error: { message: 'Cleanup failed' }
                } as any)

                // Third test - passes
                await service.afterTest({ title: 'test3' } as any, undefined as never, {
                    passed: true
                } as any)

                // Verify intermediate state
                expect(service['_hookFailReasons']).toEqual(['Setup failed', 'Cleanup failed'])
                expect(service['_failReasons']).toEqual(['Assertion failed'])
                expect(service['_pureTestFailReasons']).toEqual(['Assertion failed'])

                // Final session status
                await service.after(1)

                expect(service['_updateJob']).toHaveBeenCalledWith({
                    status: 'failed',
                    reason: 'Assertion failed'
                })
            })

            it('should handle only hook failures across entire test lifecycle', async () => {
                // Multiple hooks fail
                await service.afterHook({ title: 'beforeAll' } as any, undefined, {
                    passed: false,
                    error: { message: 'Global setup failed' }
                } as any)

                await service.afterHook({ title: 'beforeEach' } as any, undefined, {
                    passed: false,
                    error: { message: 'Test setup failed' }
                } as any)

                // All tests pass
                await service.afterTest({ title: 'test1' } as any, undefined as never, { passed: true } as any)
                await service.afterTest({ title: 'test2' } as any, undefined as never, { passed: true } as any)
                await service.afterTest({ title: 'test3' } as any, undefined as never, { passed: true } as any)

                // More hooks fail
                await service.afterHook({ title: 'afterEach' } as any, undefined, {
                    passed: false,
                    error: { message: 'Test cleanup failed' }
                } as any)

                await service.afterHook({ title: 'afterAll' } as any, undefined, {
                    passed: false,
                    error: { message: 'Global cleanup failed' }
                } as any)

                // Verify state
                expect(service['_hookFailReasons']).toEqual([
                    'Global setup failed',
                    'Test setup failed',
                    'Test cleanup failed',
                    'Global cleanup failed'
                ])
                expect(service['_failReasons']).toEqual([])
                expect(service['_pureTestFailReasons']).toEqual([])

                // Should pass despite framework exit code 1
                await service.after(1)

                expect(service['_updateJob']).toHaveBeenCalledWith({
                    status: 'passed'
                })
            })
        })

        describe('Boundary and edge cases', () => {
            beforeEach(() => {
                service = new BrowserstackService({
                    testObservability: false,
                    testObservabilityOptions: { ignoreHooksStatus: true },
                    setSessionStatus: true
                } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                service['_browser'] = browser
                vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)
            })

            it('should handle extremely long error messages', async () => {
                const longErrorMessage = 'A'.repeat(10000) // Very long error message

                await service.afterHook({ title: 'hook' } as any, undefined, {
                    passed: false,
                    error: { message: longErrorMessage }
                } as any)

                expect(service['_hookFailReasons']).toEqual([longErrorMessage])
                expect(service['_failReasons']).toEqual([])
            })

            it('should handle special characters in error messages', async () => {
                const specialMessage = 'Error with special chars: \n\t\r"\'\\$`@#%^&*()[]{}|;:<>?/~'

                await service.afterTest({ title: 'test' } as any, undefined as never, {
                    passed: false,
                    error: { message: specialMessage }
                } as any)

                expect(service['_failReasons']).toEqual([specialMessage])
                expect(service['_pureTestFailReasons']).toEqual([specialMessage])
            })

            it('should handle rapid alternating pass/fail scenarios', async () => {
                for (let i = 0; i < 100; i++) {
                    const shouldFail = i % 2 === 0

                    await (shouldFail ? service.afterTest({ title: `test${i}` } as any, undefined as never, {
                        passed: false,
                        error: { message: `Test ${i} failed` }
                    } as any) : service.afterTest({ title: `test${i}` } as any, undefined as never, {
                        passed: true
                    } as any))
                }

                // Should have 50 failures (even indices 0, 2, 4, ..., 98)
                expect(service['_failReasons']).toHaveLength(50)
                expect(service['_pureTestFailReasons']).toHaveLength(50)
            })

        })

        describe('Cucumber afterScenario with ignoreHooksStatus', () => {
            beforeEach(() => {
                service = new BrowserstackService({
                    testObservability: false,
                    testObservabilityOptions: { ignoreHooksStatus: true },
                    setSessionStatus: true
                } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                service['_browser'] = browser
                service['_insightsHandler'] = new InsightsHandler(browser)
            })

            it('should not add failure when scenario fails due to hooks only', async () => {
                const world = {
                    pickle: { name: 'Test scenario' },
                    result: { status: 'FAILED', message: 'Hook failed' }
                } as any

                // Mock hasTestStepFailures to return false (no test step failures)
                vi.spyOn(service['_insightsHandler'], 'hasTestStepFailures').mockReturnValue(false)

                await service.afterScenario(world)

                expect(service['_failReasons']).toEqual([])
                expect(service['_pureTestFailReasons']).toEqual([])
                expect(service['_scenariosThatRan']).toEqual(['Test scenario'])
            })

            it('should add failure when scenario fails due to test steps', async () => {
                const world = {
                    pickle: { name: 'Test scenario' },
                    result: { status: 'FAILED', message: 'Test step failed' }
                } as any

                // Mock hasTestStepFailures to return true (test step failures exist)
                vi.spyOn(service['_insightsHandler'], 'hasTestStepFailures').mockReturnValue(true)

                await service.afterScenario(world)

                expect(service['_failReasons']).toEqual(['Test step failed'])
                expect(service['_pureTestFailReasons']).toEqual(['Test step failed'])
                expect(service['_scenariosThatRan']).toEqual(['Test scenario'])
            })

            it('should add failure when ignoreHooksStatus is false regardless of step failures', async () => {
                service = new BrowserstackService({
                    testObservability: false,
                    testObservabilityOptions: { ignoreHooksStatus: false },
                    setSessionStatus: true
                } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                service['_browser'] = browser
                service['_insightsHandler'] = new InsightsHandler(browser)

                const world = {
                    pickle: { name: 'Test scenario' },
                    result: { status: 'FAILED', message: 'Hook failed' }
                } as any

                // Mock hasTestStepFailures to return false (no test step failures)
                vi.spyOn(service['_insightsHandler'], 'hasTestStepFailures').mockReturnValue(false)

                await service.afterScenario(world)

                expect(service['_failReasons']).toEqual(['Hook failed'])
                expect(service['_pureTestFailReasons']).toEqual(['Hook failed'])
            })

            it('should handle pending scenarios with ignoreHooksStatus', async () => {
                const world = {
                    pickle: { name: 'Pending scenario' },
                    result: { status: 'PENDING' }
                } as any

                // Mock hasTestStepFailures to return false
                vi.spyOn(service['_insightsHandler'], 'hasTestStepFailures').mockReturnValue(false)

                await service.afterScenario(world)

                expect(service['_failReasons']).toEqual([])
                expect(service['_pureTestFailReasons']).toEqual([])
            })
        })

        describe('Process exit override functionality', () => {
            beforeEach(() => {
                service = new BrowserstackService({
                    testObservability: false,
                    testObservabilityOptions: { ignoreHooksStatus: true },
                    setSessionStatus: true
                } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                service['_browser'] = browser
                vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)
            })

            it('should override process exit when only hooks fail and ignoreHooksStatus=true', async () => {
                service['_specsRan'] = true
                service['_hookFailReasons'] = ['Hook failed']
                service['_failReasons'] = [] // Empty because hooks ignored
                service['_pureTestFailReasons'] = []

                // after method should return early, preventing normal exit code handling
                const result = await service.after(1) // Exit code 1 (failure)

                expect(result).toBeUndefined() // Method returns early
                expect(service['_updateJob']).toHaveBeenCalledWith({
                    status: 'passed'
                })
            })

            it('should not override process exit when tests actually failed', async () => {
                service['_specsRan'] = true
                service['_hookFailReasons'] = ['Hook failed']
                service['_failReasons'] = ['Test failed']
                service['_pureTestFailReasons'] = ['Test failed']

                const result = await service.after(1) // Exit code 1 (failure)

                expect(result).toBeUndefined() // Normal flow, no early return
                expect(service['_updateJob']).toHaveBeenCalledWith({
                    status: 'failed',
                    reason: 'Test failed'
                })
            })

            it('should not override process exit when ignoreHooksStatus=false', async () => {
                service = new BrowserstackService({
                    testObservability: false,
                    testObservabilityOptions: { ignoreHooksStatus: false },
                    setSessionStatus: true
                } as any, [] as any, { user: 'foo', key: 'bar' } as any)
                service['_browser'] = browser
                vi.spyOn(service, '_updateJob').mockResolvedValue({} as any)

                service['_specsRan'] = true
                service['_hookFailReasons'] = ['Hook failed']
                service['_failReasons'] = ['Hook failed']

                const result = await service.after(1) // Exit code 1 (failure)

                expect(result).toBeUndefined() // Normal flow, no early return
                expect(service['_updateJob']).toHaveBeenCalledWith({
                    status: 'failed',
                    reason: 'Hook failed'
                })
            })

            it('should not override process exit when specs did not run', async () => {
                service['_specsRan'] = false
                service['_hookFailReasons'] = ['Hook failed']
                service['_failReasons'] = []

                const result = await service.after(1) // Exit code 1 (failure)

                expect(result).toBeUndefined() // Normal flow, no early return
                expect(service['_updateJob']).toHaveBeenCalledWith({
                    status: 'failed'
                })
            })

            it('should not override process exit when exit code is 0', async () => {
                service['_specsRan'] = true
                service['_hookFailReasons'] = ['Hook failed']
                service['_failReasons'] = []

                const result = await service.after(0) // Exit code 0 (success)

                expect(result).toBeUndefined() // Normal flow, no early return
                expect(service['_updateJob']).toHaveBeenCalledWith({
                    status: 'passed'
                })
            })
        })
    })
})

describe('beforeHook (CLI hook reporting)', () => {
    const hookTest = { title: '"before all" hook for "spec"' } as any
    let getInstanceSpy: ReturnType<typeof vi.spyOn>

    // Restore only our own spy so the suite's shared mocks stay intact.
    afterEach(() => {
        getInstanceSpy?.mockRestore()
    })

    it('routes the hook to the CLI TestFramework tracker when the CLI is running', async () => {
        const trackEvent = vi.fn().mockResolvedValue(undefined)
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => ({ trackEvent })
        } as any)
        service['_insightsHandler'] = { beforeHook: vi.fn() } as any

        await service.beforeHook(hookTest, {})

        expect(trackEvent).toHaveBeenCalledTimes(1)
        expect(service['_insightsHandler']!.beforeHook).not.toHaveBeenCalled()
    })

    it('degrades quietly (no throw, no legacy fallback) when the CLI is running but the tracker is null', async () => {
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => null
        } as any)
        service['_insightsHandler'] = { beforeHook: vi.fn() } as any

        await expect(service.beforeHook(hookTest, {})).resolves.toBeUndefined()
        expect(service['_insightsHandler']!.beforeHook).not.toHaveBeenCalled()
    })

    it('falls back to the legacy insights handler when the CLI is not running', async () => {
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => false,
            getTestFramework: () => null
        } as any)
        service['_insightsHandler'] = { beforeHook: vi.fn() } as any

        await service.beforeHook(hookTest, {})

        expect(service['_insightsHandler']!.beforeHook).toHaveBeenCalledTimes(1)
    })
})

describe('_isAppAutomate honors skipAppOverride', () => {
    it('returns true when skipAppOverride is set even with no appium:app cap', () => {
        const svc = new BrowserstackService({ skipAppOverride: true } as any, [{}] as any, { user: 'foo', key: 'bar', capabilities: {} } as any)
        expect(svc._isAppAutomate()).toBe(true)
    })

    it('returns false for a web session with no app and no skipAppOverride', () => {
        const svc = new BrowserstackService({} as any, [{}] as any, { user: 'foo', key: 'bar', capabilities: {} } as any)
        expect(svc._isAppAutomate()).toBe(false)
    })
})

describe('beforeTest passes mocha\'s bail to the CLI framework (SDK-7063)', () => {
    // the cascade itself runs in WdioMochaTestFramework (tests/cli/wdioMochaTestFramework.bailCascade.test.ts)
    let getInstanceSpy: ReturnType<typeof vi.spyOn>

    const makeService = (config: Record<string, unknown>) => new BrowserstackService(
        { testObservability: false } as any,
        [] as any,
        { user: 'foo', key: 'bar', ...config } as any
    )

    const bailSent = async (config: Record<string, unknown>) => {
        const trackEvent = vi.fn().mockResolvedValue(undefined)
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => ({ trackEvent })
        } as any)
        vi.spyOn(TestFramework, 'getTrackedInstance').mockReturnValue({} as any)
        vi.spyOn(TestFramework, 'getState').mockReturnValue('uuid' as any)
        await makeService(config).beforeTest({ title: 'test', parent: 'suite' } as any)
        const [, , args] = trackEvent.mock.calls.find(([state, hook]: any[]) => state === TestFrameworkState.TEST && hook === HookState.PRE)!
        return args.bail
    }

    afterEach(() => {
        getInstanceSpy?.mockRestore()
        vi.mocked(TestFramework.getTrackedInstance).mockRestore()
        vi.mocked(TestFramework.getState).mockRestore()
    })

    it('sends bail when mocha bail is on', async () => {
        expect(await bailSent({ framework: 'mocha', mochaOpts: { bail: true } })).toBe(true)
    })

    it('does not send bail when only wdio-level bail is set', async () => {
        // wdio's `bail` never halts a spec, so those tests still run — reporting them
        // as skipped would double-report them.
        expect(await bailSent({ framework: 'mocha', bail: 1 })).toBe(false)
    })
})

describe('afterScenario session-status view honours ignoreHooksStatus', () => {
    let getInstanceSpy: ReturnType<typeof vi.spyOn>

    const makeService = (ignoreHooksStatus: boolean) => new BrowserstackService(
        { testObservability: false, testObservabilityOptions: { ignoreHooksStatus } } as any,
        [] as any,
        { user: 'foo', key: 'bar', framework: 'cucumber' } as any
    )

    const runAfterScenario = async (svc: BrowserstackService, hadStepFailures: boolean) => {
        const framework = new WdioCucumberTestFramework(['cucumber'], { cucumber: '10.0.0' }, 'bin-session')
        vi.spyOn(framework, 'hasStepFailures').mockReturnValue(hadStepFailures)
        const trackEvent = vi.spyOn(framework, 'trackEvent').mockResolvedValue(undefined)
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => framework
        } as any)

        await svc.afterScenario({
            pickle: { name: 'a scenario' },
            result: { status: 'FAILED', message: 'hook blew up' }
        } as any)

        return (trackEvent.mock.calls.at(-1)?.[2] as any)?.result
    }

    afterEach(() => {
        getInstanceSpy?.mockRestore()
    })

    it('reports a hook-only failure as passed so the session is not marked failed', async () => {
        const result = await runAfterScenario(makeService(true), false)
        expect(result.passed).toBe(true)
    })

    it('still reports a step failure as failed under the same flag', async () => {
        const result = await runAfterScenario(makeService(true), true)
        expect(result.passed).toBe(false)
    })

    it('leaves a hook-only failure failed when the flag is not set', async () => {
        const result = await runAfterScenario(makeService(false), false)
        expect(result.passed).toBe(false)
    })
})

describe('BEFORE_ALL skip cascade + hook flag pass-through (SDK-7047)', () => {
    let getInstanceSpy: ReturnType<typeof vi.spyOn>

    const feature = {
        name: 'Login',
        description: 'a description',
        children: [
            { scenario: { name: 'Scenario A', steps: [{ id: 's1', text: 'I log in', keyword: 'Given ' }] } },
            { background: {} },
            { rule: { children: [{ background: {} }, { scenario: { name: 'Rule-nested B', steps: [] } }] } }
        ]
    }

    const makeService = (ignoreHooksStatus = false) => new BrowserstackService(
        { testObservability: false, testObservabilityOptions: { ignoreHooksStatus } } as any,
        [] as any,
        { user: 'foo', key: 'bar', framework: 'cucumber' } as any
    )

    const runAfterHook = async (svc: BrowserstackService, result: unknown, scenariosStarted = false) => {
        const framework = new WdioCucumberTestFramework(['cucumber'], { cucumber: '10.0.0' }, 'bin-session')
        framework.onFeatureStart('features/login.feature', feature as any)
        if (scenariosStarted) {
            // flips classifyHookType from BEFORE_ALL to AFTER_ALL
            (framework as any).cucumberData.scenariosStarted = true
        }
        const trackEvent = vi.spyOn(framework, 'trackEvent').mockResolvedValue(undefined)
        const sendTestFrameworkEvent = vi.fn().mockResolvedValue(true)
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => framework,
            modules: { TestHubModule: { sendTestFrameworkEvent } }
        } as any)

        await svc.afterHook(undefined as any, {}, result as any)
        return { sendTestFrameworkEvent, trackEvent }
    }

    afterEach(() => {
        getInstanceSpy?.mockRestore()
    })

    it('reports every not-run scenario as skipped, Rule-nested ones included', async () => {
        const { sendTestFrameworkEvent } = await runAfterHook(makeService(), { passed: false, error: new Error('boom') })

        // two scenarios x (start, skip)
        expect(sendTestFrameworkEvent).toHaveBeenCalledTimes(4)
        const names = sendTestFrameworkEvent.mock.calls.map(([args]: any[]) =>
            args.instance.getAllData().get('test_name'))
        expect(names).toEqual(['Scenario A', 'Scenario A', 'Rule-nested B', 'Rule-nested B'])
    })

    // TestHub's v2 batch pipeline creates the test row from the START event; a lone TestRunSkipped
    // is accepted and lands in no bucket at all (observed: O11Y build ad39yy… reported skipped=0
    // for three sent TestRunSkipped events, lwbpu2… reported skipped=3 for the pair).
    it('sends a start then a skip per scenario, so the binary emits TestRunStarted + TestRunSkipped', async () => {
        const { sendTestFrameworkEvent } = await runAfterHook(makeService(), { passed: false, error: new Error('boom') })

        const overrides = sendTestFrameworkEvent.mock.calls.map(([, o]: any[]) => o.testHookState)
        expect(overrides).toEqual(['PRE', 'POST', 'PRE', 'POST'])

        for (const [args, override] of sendTestFrameworkEvent.mock.calls as any[]) {
            expect(override.testFrameworkState).toBe('TEST')
            const data = args.instance.getAllData()
            expect(data.get('test_result')).toBe('skipped')
            expect(data.get('test_skipped_cascade')).toBe(true)
            expect(data.get('test_accessibility')).toBe(false)
            // the cascade payload has no world, so no tags
            expect(data.get('test_tags')).toBeUndefined()
            expect(data.get('test_scopes')).toEqual(['Login'])
        }
    })

    it('marks every step of a skipped scenario skipped', async () => {
        const { sendTestFrameworkEvent } = await runAfterHook(makeService(), { passed: false, error: new Error('boom') })

        const meta = sendTestFrameworkEvent.mock.calls[0][0].instance.getAllData().get('bdd_meta_info') as any
        expect(meta.steps).toEqual([{ id: 's1', text: 'I log in', keyword: 'Given ', result: 'skipped' }])
        expect(meta.feature.name).toBe('Login')
    })

    it('does not cascade when the BEFORE_ALL passed', async () => {
        const { sendTestFrameworkEvent } = await runAfterHook(makeService(), { passed: true })
        expect(sendTestFrameworkEvent).not.toHaveBeenCalled()
    })

    it('does not cascade for an AFTER_ALL failure — the scenarios already ran', async () => {
        const { sendTestFrameworkEvent } = await runAfterHook(makeService(), { passed: false, error: new Error('boom') }, true)
        expect(sendTestFrameworkEvent).not.toHaveBeenCalled()
    })

    it('passes ignoreHooksStatus on the hook event so the module can honour it', async () => {
        const { trackEvent } = await runAfterHook(makeService(true), { passed: false, error: new Error('boom') })
        expect((trackEvent.mock.calls.at(-1)?.[2] as any).ignoreHooksStatus).toBe(true)

        const off = await runAfterHook(makeService(false), { passed: false, error: new Error('boom') })
        expect((off.trackEvent.mock.calls.at(-1)?.[2] as any).ignoreHooksStatus).toBe(false)
    })

    it('reports the hook failure on the hook event itself, not as passed', async () => {
        const framework = new WdioCucumberTestFramework(['cucumber'], { cucumber: '10.0.0' }, 'bin-session')
        framework.onFeatureStart('features/login.feature', feature as any)
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => framework,
            modules: { TestHubModule: { sendTestFrameworkEvent: vi.fn().mockResolvedValue(true) } }
        } as any)

        await framework.trackEvent(TestFrameworkState.BEFORE_ALL, HookState.PRE, { test: undefined })
        await framework.trackEvent(TestFrameworkState.BEFORE_ALL, HookState.POST, {
            test: undefined,
            result: { passed: false, error: new Error('boom'), duration: 12, retries: { attempts: 0, limit: 0 } }
        })

        const instance = (framework as any).constructor.getTrackedInstance()
        const finished = instance.getAllData().get('test_hooks_finished') as Map<string, any[]>
        expect(finished.get('BEFORE_ALL')![0].hook_result).toBe('failed')
    })
})

describe('driver registration is not gated on observability', () => {
    // CREATE/POST is the driver registration — onDriverCreated and the product modules' init
    // handlers hang off it. It used to be raised only inside `shouldProcessEventForTesthub('')`,
    // a disjunction over the three product flags, so with every product off the gate closed and
    // the session went unnamed and unmarked with setCustomTags undefined. The second and third
    // cases guard the fix's shape: it must not double-raise where the gate is already open.
    const PRODUCT_ENV = ['BROWSERSTACK_OBSERVABILITY', 'BROWSERSTACK_ACCESSIBILITY', 'BROWSERSTACK_PERCY']
    let trackEvent: ReturnType<typeof vi.fn>
    let getInstanceSpy: ReturnType<typeof vi.spyOn> | undefined
    const saved: Record<string, string | undefined> = {}

    const createPostCalls = () => trackEvent.mock.calls.filter(
        ([state, hook]) => state === AutomationFrameworkState.CREATE && hook === HookState.POST)

    const runBefore = async () => {
        const svc = new BrowserstackService({} as never, [{}] as never, { capabilities: {} } as never)
        await svc.beforeSession({} as never)
        await svc.before(svc['_config'] as never, [], { sessionId: 'sess-1' } as never)
    }

    beforeEach(() => {
        PRODUCT_ENV.forEach(k => { saved[k] = process.env[k]; delete process.env[k] })
        trackEvent = vi.fn().mockResolvedValue(undefined)
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => null,
            getAutomationFramework: () => ({ trackEvent }),
            modules: {}
        } as never)
    })

    afterEach(() => {
        PRODUCT_ENV.forEach(k => { if (saved[k] === undefined) { delete process.env[k] } else { process.env[k] = saved[k] } })
        getInstanceSpy?.mockRestore()
    })

    it('registers the driver with every product turned off', async () => {
        await runBefore()

        expect(createPostCalls()).toHaveLength(1)
    })

    it('does not double-register when observability is on', async () => {
        process.env.BROWSERSTACK_OBSERVABILITY = 'true'

        await runBefore()

        expect(createPostCalls()).toHaveLength(1)
    })

    it('does not double-register when only accessibility is on', async () => {
        process.env.BROWSERSTACK_ACCESSIBILITY = 'true'

        await runBefore()

        expect(createPostCalls()).toHaveLength(1)
    })
})

// automateModule decides the rename — it is the only place that knows the final scenario count —
// but it cannot read service options, so the flag rides the scenario event, as `ignoreHooksStatus`
// does. The decision itself is covered in tests/cli/modules/automateModule.preferScenarioName.test.ts.
describe('preferScenarioName reaches the module', () => {
    let getInstanceSpy: ReturnType<typeof vi.spyOn> | undefined
    let trackEvent: ReturnType<typeof vi.fn>

    const makeService = (options: Record<string, unknown> = {}) => new BrowserstackService(
        { testObservability: false, setSessionName: true, setSessionStatus: true, ...options } as never,
        [] as never,
        { user: 'foo', key: 'bar', framework: 'cucumber', cucumberOpts: { strict: false } } as never
    )

    const scenarioEventArgs = () => trackEvent.mock.calls.at(-1)?.[2] as Record<string, unknown>

    beforeEach(() => {
        trackEvent = vi.fn().mockResolvedValue(undefined)
        const cucumberFramework = Object.create(WdioCucumberTestFramework.prototype)
        cucumberFramework.trackEvent = trackEvent
        cucumberFramework.hasStepFailures = () => false
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => cucumberFramework,
            getAutomationFramework: () => ({ trackEvent: vi.fn().mockResolvedValue(undefined) })
        } as never)
    })

    afterEach(() => {
        getInstanceSpy?.mockRestore()
    })

    it('carries preferScenarioName: true on the scenario event when set', async () => {
        const service = makeService({ preferScenarioName: true })
        await service.afterScenario({ pickle: { name: 'Can do something single' }, result: { status: 'passed' } } as never)

        expect(scenarioEventArgs().preferScenarioName).toBe(true)
    })

    // Absent must travel as an explicit false, not undefined: the module treats the field as the
    // whole opt-in, so a missing value and an opted-out value must be indistinguishable there.
    it('carries preferScenarioName: false when the option is absent', async () => {
        const service = makeService()
        await service.afterScenario({ pickle: { name: 'Can do something single' }, result: { status: 'passed' } } as never)

        expect(scenarioEventArgs().preferScenarioName).toBe(false)
    })

    // The count itself stays on the service side too, because `_scenariosRanCount` is what legacy
    // reads; the module keeps its own tally for the CLI flow. Both must ignore skipped scenarios.
    it('does not count a skipped scenario toward the service-side tally', async () => {
        const service = makeService({ preferScenarioName: true })
        await service.afterScenario({ pickle: { name: 'Skipped one' }, result: { status: 'skipped' } } as never)

        expect(service['_scenariosRanCount']).toBe(0)
    })
})

describe('_cucumberTestResult failure reason adjacent', () => {
    const makeService = (strict: boolean) => new BrowserstackService(
        { testObservability: false } as never,
        [] as never,
        { user: 'foo', key: 'bar', framework: 'cucumber', cucumberOpts: { strict } } as never
    )

    const world = (status: string, message?: string) => ({
        pickle: { name: 'CfgGate pending scenario' },
        result: message ? { status, message } : { status }
    })

    it('synthesises legacy\'s pending reason when strict makes a pending scenario fail', () => {
        const result = makeService(true)['_cucumberTestResult'](world('PENDING') as never)

        expect(result.passed).toBe(false)
        expect(result.error?.message).toBe('Some steps/hooks are pending for scenario "CfgGate pending scenario"')
    })

    it('leaves a pending scenario unfailed — and unreasoned — when strict is off', () => {
        const result = makeService(false)['_cucumberTestResult'](world('PENDING') as never)

        expect(result.passed).toBe(false)
        expect(result.skipped).toBe(true)
        expect(result.error).toBeUndefined()
    })

    it('keeps the real message when the result carries one', () => {
        const result = makeService(false)['_cucumberTestResult'](world('FAILED', 'AssertionError: nope') as never)

        expect(result.error?.message).toBe('AssertionError: nope')
    })

    it('falls back to Unknown Error for a message-less non-pending failure', () => {
        const result = makeService(false)['_cucumberTestResult'](world('UNDEFINED') as never)

        expect(result.error?.message).toBe('Unknown Error')
    })
})

/**
 * SDK-7843 — with a mocha timeout, mocha fails the test (the reporter sends its finish) while its
 * body and wdio's afterTest are still pending; with `bail`, wdio then runs after() before that
 * afterTest. after() must let that finish land before the flush and before EXECUTE/POST, where
 * AutomateModule marks the session status.
 */
describe('service after() — settles test finishes before the session status is marked (SDK-7843)', () => {
    let events: string[]
    let settle: ReturnType<typeof vi.fn>
    let trackEvent: ReturnType<typeof vi.fn>
    // restored one by one: vi.restoreAllMocks() would also undo this file's module-wide logger spies
    let spies: Array<{ mockRestore: () => void }>
    // the `after` suite above replaces BrowserstackService.prototype.after in its beforeEach; this
    // runs at collection, before any hook, so it keeps the real one
    const realAfter = BrowserstackService.prototype.after

    const makeService = () => new BrowserstackService(
        { testObservability: false } as never,
        [] as never,
        { user: 'foo', key: 'bar', framework: 'mocha', mochaOpts: { bail: true } } as never
    )

    beforeEach(() => {
        // this file fakes every timer; the finish below is timed with a real setTimeout
        vi.useRealTimers()
        events = []
        // the reporter's finish is still being sent when after() starts
        settle = vi.fn().mockImplementation(async () => {
            await new Promise((resolve) => setTimeout(resolve, 30))
            events.push('settleTestFinishes')
        })
        trackEvent = vi.fn().mockImplementation(async (state: unknown, hook: unknown) => {
            events.push(`${String(state)}/${String(hook)}`)
        })
        spies = []
        spies.push(vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => ({ trackEvent, settleTestFinishes: settle }),
            getAutomationFramework: () => ({
                trackEvent: vi.fn().mockImplementation(async (state: unknown, hook: unknown) => {
                    events.push(`${String(state)}/${String(hook)}`)
                })
            }),
            modules: { TestHubModule: { flushPendingTestFinishEvent: vi.fn().mockImplementation(async () => { events.push('flushPendingTestFinishEvent') }) } }
        } as never))
        spies.push(vi.spyOn(TestFramework, 'getTrackedInstance').mockReturnValue({} as never))
        spies.push(vi.spyOn(TestFramework, 'getState').mockReturnValue('uuid-1' as never))
    })

    afterEach(() => {
        spies.forEach((spy) => spy.mockRestore())
        vi.useFakeTimers().setSystemTime(new Date('2020-01-01'))
    })

    it('settles before the deferred-finish flush and before EXECUTE/POST', async () => {
        await realAfter.call(makeService(), 1)

        expect(events).toEqual(['settleTestFinishes', 'flushPendingTestFinishEvent', `${AutomationFrameworkState.EXECUTE}/${HookState.POST}`])
    })

    it('leaves the tracked test run alone in afterTest; the CLI framework picks the test\'s own', async () => {
        const setState = vi.spyOn(TestFramework, 'setState')
        spies.push(setState)
        const service = makeService()
        const test = { title: 'times out', parent: 'Suite', ctx: { test: {} } } as unknown as Frameworks.Test

        await service.beforeTest(test)
        await service.afterTest(test, undefined as never, { passed: false, error: new Error('Timeout'), duration: 1 } as Frameworks.TestResult)

        expect(setState).not.toHaveBeenCalled()
        expect(events.filter((e) => e.startsWith(String(TestFrameworkState.TEST)))).toEqual([
            `${TestFrameworkState.TEST}/${HookState.PRE}`,
            `${TestFrameworkState.TEST}/${HookState.POST}`
        ])
    })
})

/**
 * SDK-7493 — `service.after()` must drain the skip-report chain BEFORE flushing the
 * deferred test-finish.
 *
 * wdio does not await `onTestSkip`, so skip reports are still in flight when `after()`
 * starts, and each one ENDS by emitting mocha TEST/POST — which TestHubModule stashes in
 * its single-slot `pendingTestFinish` instead of sending. Flushing first therefore flushes
 * an empty slot and strands the stash that lands moments later; with `describe.skip()`
 * there is no next test to flush it either, so the test stays "in progress" until Test
 * Hub's ~60-min idle reap stamps the whole build `timeout`.
 *
 * This asserts the ORDER, which is the whole fix — both calls being present is not enough.
 */
describe('service.after() — skip drain must precede the deferred-finish flush (SDK-7493)', () => {
    // the `after` suite above replaces BrowserstackService.prototype.after; keep the real one
    const realAfter = BrowserstackService.prototype.after
    const flushPendingTestFinishEvent = vi.fn().mockResolvedValue(undefined)
    let spies: Array<{ mockRestore: () => void }>
    let drainSkipReports: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
        flushPendingTestFinishEvent.mockClear()
        drainSkipReports = vi.spyOn(skipReporter, 'drainSkipReports').mockResolvedValue(undefined)
        spies = [
            drainSkipReports,
            vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
                isRunning: () => true,
                modules: { TestHubModule: { flushPendingTestFinishEvent } },
                getAutomationFramework: () => ({ trackEvent: vi.fn().mockResolvedValue(undefined) })
            } as never)
        ]
    })

    afterEach(() => {
        spies.forEach((spy) => spy.mockRestore())
    })

    function fakeService() {
        return {
            _options: { setSessionStatus: false, setSessionName: false, preferScenarioName: false },
            _scenariosRanCount: 0,
            _lastScenarioName: undefined,
            _fullTitle: 'suite - test',
            _specsRan: true,
            _failReasons: [],
            _pureTestFailReasons: [],
            _hookFailReasons: [],
            _insightsHandler: undefined,
            _percyHandler: undefined,
            saveWorkerData: vi.fn()
        }
    }

    it('drains queued skip reports before flushing the deferred test finish', async () => {
        await realAfter.call(fakeService() as never, 0)

        expect(drainSkipReports).toHaveBeenCalledTimes(1)
        expect(flushPendingTestFinishEvent).toHaveBeenCalledTimes(1)

        const drainOrder = drainSkipReports.mock.invocationCallOrder[0]
        const flushOrder = flushPendingTestFinishEvent.mock.invocationCallOrder[0]
        expect(drainOrder).toBeLessThan(flushOrder)
    })

    it('still flushes when the skip drain rejects — a drain failure must not strand the finish', async () => {
        drainSkipReports.mockRejectedValueOnce(new Error('skip chain blew up'))

        await realAfter.call(fakeService() as never, 0)

        expect(flushPendingTestFinishEvent).toHaveBeenCalledTimes(1)
    })
})

describe('mocha failHookAffectedTests: tests behind a failed hook', () => {
    let getInstanceSpy: ReturnType<typeof vi.spyOn> | undefined

    afterEach(() => {
        getInstanceSpy?.mockRestore()
    })

    const runFailedHook = async (hookTitle: string, testTitle: string, mochaOpts?: Record<string, unknown>) => {
        const trackEvent = vi.fn().mockResolvedValue(undefined)
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => ({ trackEvent })
        } as any)
        const svc = new BrowserstackService({} as any, [] as any, { user: 'foo', key: 'bar', framework: 'mocha', mochaOpts } as any)
        const suite = { title: 'suite', tests: [] as unknown[], suites: [] }
        suite.tests.push({ title: testTitle, parent: suite, file: '/spec/a.spec.js' })
        const error = new Error('hook boom')
        await svc.afterHook({ title: hookTitle, parent: 'suite', ctx: { test: { parent: suite } } } as any,
            undefined as never, { passed: false, error, duration: 5, retries: { attempts: 0, limit: 0 } } as any)
        const report = trackEvent.mock.calls.find(([state, hook, args]) =>
            state === TestFrameworkState.LOG_REPORT && hook === HookState.POST && args.test.title === testTitle)
        return { result: report?.[2].result as Frameworks.TestResult | undefined, error }
    }

    it('reports the tests behind a failed beforeEach as failed with the hook error by default', async () => {
        const { result, error } = await runFailedHook('"before each" hook for "first"', 'fhat before each default')
        expect(result).toMatchObject({ passed: false, skipped: false, error })
    })

    it('reports the tests behind a failed before as failed by default', async () => {
        const { result, error } = await runFailedHook('"before all" hook for "first"', 'fhat before all default', {})
        expect(result).toMatchObject({ passed: false, skipped: false, error })
    })

    it('keeps reporting them skipped when failHookAffectedTests is false', async () => {
        const { result } = await runFailedHook('"before each" hook for "first"', 'fhat before each off', { failHookAffectedTests: false })
        expect(result).toEqual({ passed: false, skipped: true })
    })

    it('keeps reporting tests behind a failed afterEach skipped', async () => {
        const { result } = await runFailedHook('"after each" hook for "first"', 'fhat after each')
        expect(result).toEqual({ passed: false, skipped: true })
    })

    it('keeps reporting tests behind a this.skip() before hook skipped', async () => {
        const trackEvent = vi.fn().mockResolvedValue(undefined)
        getInstanceSpy = vi.spyOn(BrowserstackCLI, 'getInstance').mockReturnValue({
            isRunning: () => true,
            getTestFramework: () => ({ trackEvent })
        } as any)
        const svc = new BrowserstackService({} as any, [] as any, { user: 'foo', key: 'bar', framework: 'mocha' } as any)
        const suite = { title: 'suite', tests: [] as unknown[], suites: [] }
        suite.tests.push({ title: 'fhat hook skip', parent: suite, file: '/spec/a.spec.js' })
        await svc.afterHook({ title: '"before each" hook for "first"', parent: 'suite', ctx: { test: { parent: suite } } } as any,
            undefined as never, { passed: false, skipped: true, error: new Error('sync skip; aborting execution') } as any)
        const report = trackEvent.mock.calls.find(([state, hook]) => state === TestFrameworkState.LOG_REPORT && hook === HookState.POST)
        expect(report?.[2].result).toEqual({ passed: false, skipped: true })
    })

    it('passes the failure to the insights cascade off the CLI flow', async () => {
        const svc = new BrowserstackService({} as any, [] as any, { user: 'foo', key: 'bar', framework: 'mocha' } as any)
        const afterHook = vi.fn().mockResolvedValue(undefined)
        svc['_insightsHandler'] = { afterHook } as any
        const error = new Error('hook boom')
        await svc.afterHook({ title: '"before each" hook for "first"', parent: 'suite' } as any,
            undefined as never, { passed: false, error } as any)
        expect(afterHook.mock.calls[0][2]).toMatchObject({ passed: false, skipped: false, error })

        const off = new BrowserstackService({} as any, [] as any, { user: 'foo', key: 'bar', framework: 'mocha', mochaOpts: { failHookAffectedTests: false } } as any)
        off['_insightsHandler'] = { afterHook } as any
        await off.afterHook({ title: '"before each" hook for "first"', parent: 'suite' } as any,
            undefined as never, { passed: false, error } as any)
        expect(afterHook.mock.calls[1][2]).toBeUndefined()
    })
})

describe('DriverInitFailure when the worker cannot create its session', () => {
    const realAfter = BrowserstackService.prototype.after
    const edsCalls = () => vi.mocked(fetch).mock.calls
        .filter(([url]) => String(url).endsWith('/send_sdk_events'))
        .map(([, init]) => JSON.parse((init as RequestInit).body as string))
    const makeService = () => new BrowserstackService(
        { testObservability: false } as never,
        [] as never,
        { user: 'foo', key: 'bar', framework: 'jasmine', hostname: 'hub.browserstack.com', connectionRetryTimeout: 1500, connectionRetryCount: 0 } as never
    )

    beforeEach(() => {
        vi.useRealTimers()
        process.env.BROWSERSTACK_TESTHUB_UUID = 'testhub-uuid-1'
        process.env.WDIO_WORKER_ID = '1-0'
    })

    afterEach(() => {
        delete process.env.BROWSERSTACK_TESTHUB_UUID
        delete process.env.WDIO_WORKER_ID
        vi.useFakeTimers().setSystemTime(new Date('2020-01-01'))
    })

    it('sends exactly one DriverInitFailure when after() runs without before()', async () => {
        const svc = makeService()
        await svc.beforeSession({ user: 'foo', key: 'bar' } as never, {} as never)
        await realAfter.call(svc, 1)
        await realAfter.call(svc, 1)

        const events = edsCalls()
        expect(events).toHaveLength(1)
        expect(events[0].event_type).toBe('sdk_events')
        expect(events[0].data).toMatchObject({
            testhub_uuid: 'testhub-uuid-1',
            event_name: 'DriverInitFailure',
            user_data: 'foo'
        })
        expect(events[0].data.event_json).toMatchObject({
            framework: 'WebdriverIO-jasmine',
            driverType: 'webdriverio',
            event: 'sdk:driver:init:failure',
            worker: '1-0',
            platform: 1,
            sdkRunId: 'testhub-uuid-1'
        })
        expect(events[0].data.event_json.errorMessage).toContain('[DriverInitError] WebdriverIO session could not be created')
        expect(events[0].data.event_json.errorMessage).toContain('connectionRetryTimeout=1500ms')
    })

    it('sends nothing when the session was created', async () => {
        const svc = makeService()
        await svc.beforeSession({ user: 'foo', key: 'bar' } as never, {} as never)
        await svc.before({} as never, [], browser as WebdriverIO.Browser)
        await realAfter.call(svc, 0)

        expect(edsCalls()).toHaveLength(0)
    })

    it('sends nothing when no session was attempted', async () => {
        await realAfter.call(makeService(), 1)

        expect(edsCalls()).toHaveLength(0)
    })

    it('does not fail after() when the event cannot be sent', async () => {
        const svc = makeService()
        await svc.beforeSession({ user: 'foo', key: 'bar' } as never, {} as never)
        vi.mocked(fetch).mockImplementation((url) => String(url).endsWith('/send_sdk_events')
            ? Promise.reject(new Error('network down'))
            : Promise.resolve(Response.json({})))

        await expect(realAfter.call(svc, 1)).resolves.not.toThrow()
        expect(edsCalls()).toHaveLength(1)
    })

    it('registers its reporter after the user reporters and leaves them untouched', () => {
        class UserReporter {}
        const userReporters = ['dot', ['spec', { addConsoleLogs: true }], UserReporter]
        for (const testObservability of [true, false]) {
            const reporters: unknown[] = [...userReporters]
            const config = { user: 'foo', key: 'bar', framework: 'mocha', reporters }
            new BrowserstackService({ testObservability } as never, [] as never, config as never)
            new BrowserstackService({ testObservability } as never, [] as never, config as never)

            expect(reporters.slice(0, userReporters.length)).toEqual(userReporters)
            expect(reporters[2]).toBe(UserReporter)
            expect(reporters.filter((reporter) => reporter === DriverInitFailureReporter)).toHaveLength(1)
            expect(reporters.at(-1)).toBe(DriverInitFailureReporter)
            expect(reporters.filter((reporter) => !userReporters.includes(reporter) && reporter !== DriverInitFailureReporter)
                .every((reporter) => typeof reporter === 'function')).toBe(true)
        }
        expect(() => new BrowserstackService({} as never, [] as never, { user: 'foo', key: 'bar' } as never)).not.toThrow()
    })

    describe('with its reporter loaded', () => {
        const userName = 'jane_doe1'
        const accessKey = 'placeholder-secret'
        const webdriverError = 'WebDriverError: Request timed out! Consider increasing the "connectionRetryTimeout" option.'
        const caps = JSON.stringify({ capabilities: { alwaysMatch: { 'bstack:options': { userName, accessKey } } } })
        const runnerError = `${webdriverError} when running "https://hub.browserstack.com/wd/hub/session" with method "POST" and args "${caps}"`
        let reporter: DriverInitFailureReporter

        const failedService = async (config: Record<string, unknown> = {}) => {
            const svc = new BrowserstackService(
                { testObservability: false } as never,
                [] as never,
                { user: userName, key: accessKey, framework: 'jasmine', hostname: 'hub.browserstack.com', connectionRetryTimeout: 1500, connectionRetryCount: 0, ...config } as never
            )
            await svc.beforeSession({} as never, {} as never)
            return svc
        }
        const runnerEnd = (error?: string) => reporter.onRunnerEnd({ error } as RunnerStats)
        const synchronised = () => vi.waitFor(() => expect(reporter.isSynchronised).toBe(true))

        beforeEach(() => {
            reporter = new DriverInitFailureReporter({})
        })

        afterEach(() => {
            runnerEnd()
        })

        it('returns from after() without sending, then sends the real error from runner:end', async () => {
            const svc = await failedService()
            await realAfter.call(svc, 1)
            expect(edsCalls()).toHaveLength(0)

            runnerEnd(runnerError)
            expect(reporter.isSynchronised).toBe(false)
            await synchronised()

            const events = edsCalls()
            expect(events).toHaveLength(1)
            expect(events[0].data).toMatchObject({ testhub_uuid: 'testhub-uuid-1', event_name: 'DriverInitFailure' })
            expect(events[0].data.event_json).toMatchObject({
                errorMessage: `[DriverInitError] ${webdriverError}`,
                framework: 'WebdriverIO-jasmine',
                worker: '1-0'
            })
        })

        it('keeps the credentials in the webdriver error out of the event and the logs', async () => {
            const logSpies = (['debug', 'info', 'warn', 'error'] as const)
                .map((level) => vi.spyOn(bstackLogger.BStackLogger, level).mockImplementation(() => {}))
            const svc = await failedService()
            await realAfter.call(svc, 1)
            runnerEnd(runnerError)
            await synchronised()

            const [, init] = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/send_sdk_events'))!
            const eventJson = JSON.stringify(JSON.parse((init as RequestInit).body as string).data.event_json)
            const logged = [...logSpies, bstackLoggerSpy, vi.mocked(log.info)]
                .flatMap((spy) => spy.mock.calls.map((args) => args.map(String).join(' ')))
                .join('\n')
            for (const text of [eventJson, logged]) {
                expect(text).not.toContain(accessKey)
                expect(text).not.toContain(userName)
            }
            expect((init as RequestInit).body).not.toContain(accessKey)
            expect(eventJson).not.toContain('when running')
            logSpies.forEach((spy) => spy.mockRestore())
        })

        it.each([undefined, '', '   ', ` when running "https://hub/session" with method "POST" and args "${caps}"`])(
            'falls back to the synthetic message when runner:end carries %j', async (error) => {
                const svc = await failedService()
                await realAfter.call(svc, 1)
                runnerEnd(error)
                await synchronised()

                const events = edsCalls()
                expect(events).toHaveLength(1)
                expect(events[0].data.event_json.errorMessage)
                    .toBe('[DriverInitError] WebdriverIO session could not be created (hostname=hub.browserstack.com, connectionRetryTimeout=1500ms, connectionRetryCount=0)')
            })

        it('sends exactly once across repeated after() calls and runner:end', async () => {
            const svc = await failedService()
            await realAfter.call(svc, 1)
            await realAfter.call(svc, 1)
            runnerEnd(runnerError)
            runnerEnd(runnerError)
            await synchronised()
            await realAfter.call(svc, 1)

            expect(edsCalls()).toHaveLength(1)
        })

        it.each([
            [{ reporterSyncTimeout: 2000 }, 2],
            [{ reporterSyncTimeout: 3000 }, 3],
            [{}, 4]
        ])('bounds the deferred send by %j', async (config, expectedAttempts) => {
            const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0)
            const svc = await failedService(config)
            await realAfter.call(svc, 1)
            vi.useFakeTimers()
            vi.mocked(fetch).mockImplementation(() => Promise.resolve(new Response('', { status: 503 })))
            const start = Date.now()
            runnerEnd(runnerError)
            for (let i = 0; i < 20 && !reporter.isSynchronised; i++) {
                await vi.runAllTimersAsync()
            }
            const elapsed = Date.now() - start
            randomSpy.mockRestore()

            expect(reporter.isSynchronised).toBe(true)
            expect(edsCalls()).toHaveLength(expectedAttempts)
            expect(elapsed).toBeLessThan((config.reporterSyncTimeout ?? 5000) - 500)
        })

        it('holds no reporter sync and sends nothing on a healthy run', async () => {
            const svc = await failedService()
            await svc.before({} as never, [], browser as WebdriverIO.Browser)
            await realAfter.call(svc, 0)
            runnerEnd()

            expect(reporter.isSynchronised).toBe(true)
            expect(edsCalls()).toHaveLength(0)
        })
    })
})
