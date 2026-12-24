import path from 'node:path'
import type { LaunchResponse } from '../src/types.js'

import { describe, expect, it, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest'
import gitRepoInfo from 'git-repo-info'
import CrashReporter from '../src/crash-reporter.js'
import logger from '@wdio/logger'
import * as utils from '../src/util.js'
import logPatcher from '../src/logPatcher.js'
import AccessibilityScripts from '../src/scripts/accessibility-scripts.js'
import {
    getBrowserDescription,
    getBrowserCapabilities,
    isBrowserstackCapability,
    getParentSuiteName,
    getCiInfo,
    getCloudProvider,
    isBrowserstackSession,
    getUniqueIdentifier,
    getUniqueIdentifierForCucumber,
    removeAnsiColors,
    getScenarioExamples,
    stopBuildUpstream,
    launchTestSession,
    getGitMetaData,
    getLogTag,
    getHookType,
    isScreenshotCommand,
    getObservabilityUser,
    getObservabilityKey,
    getObservabilityBuild,
    getObservabilityProject,
    getObservabilityBuildTags,
    o11yErrorHandler,
    frameworkSupportsHook,
    getFailureObject,
    validateCapsWithAppA11y,
    validateCapsWithA11y,
    validateCapsWithNonBstackA11y,
    shouldScanTestForAccessibility,
    isAccessibilityAutomationSession,
    isAppAccessibilityAutomationSession,
    isTrue,
    uploadLogs,
    getObservabilityProduct,
    getCredentialMismatchWarning,
    isUndefined,
    processTestObservabilityResponse,
    processAccessibilityResponse,
    processLaunchBuildResponse,
    jsonifyAccessibilityArray,
    formatString,
    _getParamsForAppAccessibility,
    performA11yScan,
    getAppA11yResults,
    isMultiRemoteCaps,
    getTestPlanId,
    describeErrorWithCause,
} from '../src/util.js'
import * as bstackLogger from '../src/bstackLogger.js'
import PerformanceTester from '../src/instrumentation/performance/performance-tester.js'
import * as PERFORMANCE_SDK_EVENTS from '../src/instrumentation/performance/constants.js'
import { BROWSERSTACK_OBSERVABILITY, TESTOPS_BUILD_COMPLETED_ENV, BROWSERSTACK_TESTHUB_JWT, BROWSERSTACK_ACCESSIBILITY, BROWSERSTACK_TEST_PLAN_ID, STOP_BUILD_MAX_ATTEMPTS } from '../src/constants.js'
import * as testHubUtils from '../src/testHub/utils.js'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import type { Options } from '@wdio/types'

const log = logger('test')

vi.mock('fetch')
vi.mock('git-repo-info')
// Fake only Date (not `performance`): these tests need a deterministic system
// clock but never advance timers. Faking `performance` too makes performance.now()
// negative under the 2020 system time, which Node 18's perf_hooks rejects with
// ERR_PERFORMANCE_INVALID_TIMESTAMP (Node 20+ tolerates it). Mirrors reporter.test.ts.
vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2020-01-01'))
vi.mock('@wdio/logger', () => import(path.join(process.cwd(), '__mocks__', '@wdio/logger')))

// Mock testHub utilities
vi.mock('../src/testHub/utils.js', () => ({
    handleErrorForObservability: vi.fn(),
    handleErrorForAccessibility: vi.fn(),
    logBuildError: vi.fn(),
    getProductMapForBuildStartCall: vi.fn(),
    getProductMap: vi.fn(),
    shouldProcessEventForTesthub: vi.fn()
}))

vi.mock('fs', () => ({
    default: {
        createReadStream: vi.fn().mockImplementation(() => {return { pipe: vi.fn().mockReturnThis() }}),
        createWriteStream: vi.fn().mockReturnValue({ pipe: vi.fn() }),
        stat: vi.fn().mockReturnValue(Promise.resolve({ size: 123 })),
        existsSync: vi.fn(),
        mkdirSync: vi.fn(),
        writeFileSync: vi.fn(),
    }
}))

vi.mock('./fileStream')

// Mock AccessibilityScripts completely to avoid readonly property issues
vi.mock('./scripts/accessibility-scripts', () => ({
    default: {
        checkAndGetInstance: vi.fn(() => ({
            performScan: null,
            getResults: null,
            getResultsSummary: null,
            saveTestResults: null,
            commandsToWrap: null,
            ChromeExtension: {},
            browserstackFolderPath: '',
            commandsPath: '',
            update: vi.fn(),
            store: vi.fn(),
            readFromExistingFile: vi.fn(),
            getWritableDir: vi.fn(() => '/tmp')
        })),
        update: vi.fn(),
        store: vi.fn(),
        performScan: null,
        getResults: null,
        getResultsSummary: null,
        saveTestResults: null
    }
}))

vi.mock('fs', async (importOriginal) => {
    const actual = await importOriginal()
    return {
        ...actual,
        promises: {
            readFile: vi.fn().mockImplementation((path) =>
                fs.readFile(path))
        }
    }
})

const bstackLoggerSpy = vi.spyOn(bstackLogger.BStackLogger, 'logToFile')
bstackLoggerSpy.mockImplementation(() => {})

describe('getBrowserCapabilities', () => {
    it('should get default browser capabilities', () => {
        const browser = {
            capabilities: {
                browser: 'browser'
            }
        } as WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser
        expect(getBrowserCapabilities(browser))
            .toEqual(browser.capabilities as any)
    })

    it('should get multiremote browser capabilities', () => {
        const browser = {
            isMultiRemote: true,
            getInstance: vi.fn().mockImplementation((browserName: string) => browser[browserName]),
            browserA: {
                capabilities: {
                    browser: 'browser'
                }
            }
        } as unknown as WebdriverIO.MultiRemoteBrowser
        expect(getBrowserCapabilities(browser, {}, 'browserA'))
            .toEqual(browser.browserA.capabilities as any)
    })

    it('should handle null multiremote browser capabilities', () => {
        const browser = {
            isMultiRemote: true,
            getInstance: vi.fn().mockImplementation((browserName: string) => browser[browserName]),
            browserA: {}
        } as unknown as WebdriverIO.MultiRemoteBrowser
        expect(getBrowserCapabilities(browser, {}, 'browserB')).toEqual({})
    })

    it('should merge service capabilities and browser capabilities', () => {
        const browser = {
            capabilities: {
                browser: 'browser',
                os: 'OS X',
            }
        } as unknown as WebdriverIO.Browser
        expect(getBrowserCapabilities(browser, { os: 'Windows' }))
            .toEqual({ os:'Windows', browser: 'browser' } as any)
    })

    it('should merge multiremote service capabilities and browser capabilities', () => {
        const browser = {
            isMultiRemote: true,
            getInstance: vi.fn().mockImplementation((browserName: string) => browser[browserName]),
            browserA: {
                capabilities: {
                    browser: 'browser',
                    os: 'OS X',
                }
            }
        } as unknown as WebdriverIO.MultiRemoteBrowser
        expect(getBrowserCapabilities(browser, {
            browserA: { capabilities: { os: 'Windows' } } }, 'browserA'))
            .toEqual({ os:'Windows', browser: 'browser' } as any)
    })

    it('should handle null multiremote browser capabilities', () => {
        const browser = {
            isMultiRemote: true,
            getInstance: vi.fn().mockImplementation((browserName: string) => browser[browserName]),
            browserA: {}
        } as unknown as WebdriverIO.MultiRemoteBrowser
        expect(getBrowserCapabilities(browser, {}, 'browserB'))
            .toEqual({})
    })

    it('should handle null multiremote browser capabilities', () => {
        const browser = {
            isMultiRemote: true,
            getInstance: vi.fn().mockImplementation((browserName: string) => browser[browserName]),
            browserA: {}
        } as unknown as WebdriverIO.MultiRemoteBrowser
        expect(getBrowserCapabilities(browser, { browserB: {} } as any, 'browserB'))
            .toEqual({})
    })
})

describe('getBrowserDescription', () => {
    const defaultCap = {
        'device': 'device',
        'os': 'os',
        'osVersion': 'osVersion',
        'browserName': 'browserName',
        'browser': 'browser',
        'browserVersion': 'browserVersion',
    }
    const defaultDesc = 'device os osVersion browserName browser browserVersion'
    const legacyCap = {
        'os_version': 'os_version',
        'browser_version': 'browser_version'
    }

    it('should get correct description for default capabilities', () => {
        expect(getBrowserDescription(defaultCap)).toEqual(defaultDesc)
    })

    it('should get correct description for legacy capabilities', () => {
        expect(getBrowserDescription(legacyCap)).toEqual('os_version browser_version')
    })

    it('should get correct description for W3C capabilities', () => {
        expect(getBrowserDescription({ 'bstack:options': defaultCap })).toEqual(defaultDesc)
    })

    it('should merge W3C and lecacy capabilities', () => {
        expect(getBrowserDescription({ 'bstack:options': defaultCap })).toEqual(defaultDesc)
    })

    it('should not crash when capabilities is null or undefined', () => {
        // @ts-expect-error test invalid params
        expect(getBrowserDescription(undefined)).toEqual('')
        // @ts-expect-error test invalid params
        expect(getBrowserDescription(null)).toEqual('')
    })
})

describe('isBrowserstackCapability', () => {
    it('should return false if browserstack W3C capabilities is absent or not valid', () => {
        expect(isBrowserstackCapability({})).toBe(false)
        expect(isBrowserstackCapability()).toBe(false)
        // @ts-expect-error test invalid params
        expect(isBrowserstackCapability({ 'bstack:options': null })).toBe(false)
    })

    it('should return false if only key in browserstack W3C capabilities is wdioService', () => {
        expect(isBrowserstackCapability({ 'bstack:options': { wdioService: 'version' } })).toBe(false)
    })

    it('should detect browserstack W3C capabilities', () => {
        expect(isBrowserstackCapability({ 'bstack:options': { os: 'some os' } })).toBe(true)
    })
})

describe('isMultiRemoteCaps', () => {
    it('should return true for regular multiremote capabilities (object)', () => {
        const multiremoteCaps = {
            browserA: {
                capabilities: {
                    browserName: 'chrome'
                }
            },
            browserB: {
                capabilities: {
                    browserName: 'firefox'
                }
            }
        }
        expect(isMultiRemoteCaps(multiremoteCaps as any)).toBe(true)
    })

    it('should return true for parallel multiremote capabilities (array with nested structure)', () => {
        const parallelMultiremoteCaps = [
            {
                browserA: {
                    capabilities: {
                        browserName: 'chrome'
                    }
                },
                browserB: {
                    capabilities: {
                        browserName: 'firefox'
                    }
                }
            }
        ]
        expect(isMultiRemoteCaps(parallelMultiremoteCaps as any)).toBe(true)
    })

    it('should return false for regular capabilities array', () => {
        const regularCaps = [
            {
                browserName: 'chrome',
                'bstack:options': {
                    os: 'Windows'
                }
            }
        ]
        expect(isMultiRemoteCaps(regularCaps as any)).toBe(false)
    })

    it('should return true for empty array', () => {
        expect(isMultiRemoteCaps([] as any)).toBe(false)
    })

    it('should return false for array with mixed structure', () => {
        const mixedCaps = [
            {
                browserA: {
                    capabilities: {
                        browserName: 'chrome'
                    }
                }
            },
            {
                browserName: 'firefox' // This is not multiremote structure
            }
        ]
        expect(isMultiRemoteCaps(mixedCaps as any)).toBe(false)
    })

    it('should return false for array with empty objects', () => {
        const emptyCaps = [{}]
        expect(isMultiRemoteCaps(emptyCaps as any)).toBe(false)
    })

    it('should handle array with objects containing non-capabilities properties', () => {
        const invalidCaps = [
            {
                browserA: {
                    somethingElse: 'value' // Missing capabilities property
                }
            }
        ]
        expect(isMultiRemoteCaps(invalidCaps as any)).toBe(false)
    })

    it('should return false for array with null values in nested structure', () => {
        const capsWithNull = [
            {
                browserA: null
            }
        ]
        expect(isMultiRemoteCaps(capsWithNull as any)).toBe(false)
    })
})

describe('getParentSuiteName', () => {
    it('should return the parent suite name', () => {
        expect(getParentSuiteName('foo bar', 'foo')).toBe('foo')
        expect(getParentSuiteName('foo', 'foo bar')).toBe('foo')
        expect(getParentSuiteName('foo bar', 'foo baz')).toBe('foo')
        expect(getParentSuiteName('foo bar', 'foo bar')).toBe('foo bar')
    })

    it('should return empty string if no common parent', () => {
        expect(getParentSuiteName('foo bar', 'baz bar')).toBe('')
    })

    it('should handle empty values', () => {
        expect(getParentSuiteName('', 'foo')).toBe('')
        expect(getParentSuiteName('foo', '')).toBe('')
    })
})

describe('getCiInfo', () => {
    describe('should handle if running on CI', () => {
        beforeEach(() => {
            process.env.CI = 'true'
        })

        afterEach(() => {
            delete process.env.CI
        })

        it('should return object if any CI being used - codeship', () => {
            process.env.CI_NAME = 'codeship'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.CI_NAME
        })

        it('should return object if any CI being used - JENKINS', () => {
            process.env.JENKINS_URL = 'url'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.JENKINS_URL
        })

        it('should return object if any CI being used - TRAVIS', () => {
            process.env.TRAVIS = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.TRAVIS
        })

        it('should return object if any CI being used - CIRCLECI', () => {
            process.env.CIRCLECI = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.CIRCLECI
        })

        it('should return object if any CI being used - BITBUCKET', () => {
            process.env.BITBUCKET_BRANCH = 'true'
            process.env.BITBUCKET_COMMIT = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.BITBUCKET_COMMIT
            delete process.env.BITBUCKET_BRANCH
        })

        it('should return object if any CI being used - DRONE', () => {
            process.env.DRONE = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.DRONE
        })

        it('should return object if any CI being used - SEMAPHORE', () => {
            process.env.SEMAPHORE = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.SEMAPHORE
        })

        it('should return object if any CI being used - GITLAB_CI', () => {
            process.env.GITLAB_CI = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.GITLAB_CI
        })

        it('should return object if any CI being used - BUILDKITE', () => {
            process.env.BUILDKITE = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.BUILDKITE
        })

        it('should return object if any CI being used - TF_BUILD', () => {
            process.env.TF_BUILD = 'True'
            process.env.TF_BUILD_BUILDNUMBER = '123'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.TF_BUILD
            delete process.env.TF_BUILD_BUILDNUMBER
        })

        it('should return object if any CI being used - Appveyor', () => {
            process.env.APPVEYOR = 'True'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.APPVEYOR
        })

        it('should return object if any CI being used - CodeBuild', () => {
            process.env.CODEBUILD_BUILD_ID = '1211'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.CODEBUILD_BUILD_ID
        })

        it('should return object if any CI being used - Bamboo', () => {
            process.env.bamboo_buildNumber = '123'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.APviwPVEYOR
            delete process.env.bamboo_buildNumber
        })

        it('should return object if any CI being used - Wercker', () => {
            process.env.WERCKER = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.WERCKER
        })

        it('should return object if any CI being used - GCP', () => {
            process.env.GCP_PROJECT = 'True'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.GCP_PROJECT
        })

        it('should return object if any CI being used - Shippable', () => {
            process.env.SHIPPABLE = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.SHIPPABLE
        })

        it('should return object if any CI being used - Netlify', () => {
            process.env.NETLIFY = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.NETLIFY
        })

        it('should return object if any CI being used - Github Actions', () => {
            process.env.GITHUB_ACTIONS = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.GITHUB_ACTIONS
        })
        it('should return object if any CI being used - Vercel', () => {
            process.env.VERCEL = '1'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.VERCEL
        })

        it('should return object if any CI being used - Teamcity', () => {
            process.env.TEAMCITY_VERSION = '3.4'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.TEAMCITY_VERSION
        })

        it('should return object if any CI being used - Concourse', () => {
            process.env.CONCOURSE = 'true'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.CONCOURSE
        })

        it('should return object if any CI being used - GoCD', () => {
            process.env.GO_JOB_NAME = 'job'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.GO_JOB_NAME
        })

        it('should return object if any CI being used - CodeFresh', () => {
            process.env.CF_BUILD_ID = 'True'
            expect(getCiInfo()).toBeInstanceOf(Object)
            delete process.env.CF_BUILD_ID
        })
    })

    it('should return null if no CI being used', () => {
        expect(getCiInfo()).toBeNull()
    })
})

describe('getCloudProvider', () => {
    it('return unknown_grid if test not on browserstack', () => {
        expect(getCloudProvider({})).toEqual('unknown_grid')
    })
    it('return Browserstack if test being run on browserstack', () => {
        expect(getCloudProvider({ options: { hostname: 'hub.browserstack.com' } })).toEqual('browserstack')
    })
    it('return Browserstack if test being run on browserstack with multiremote', () => {
        const browser = {
            isMultiRemote: true,
            instances: ['browserA'],
            getInstance: (name: string) => ({ browserA: { options: { hostname: 'hub.browserstack.com' } } } as any)[name]
        } as unknown as WebdriverIO.MultiRemoteBrowser
        expect(getCloudProvider(browser)).toEqual('browserstack')
    })
})

describe('SDK-6948 BROWSERSTACK_STAGING_ENV bsstag host recognition', () => {
    const originalStagingEnv = process.env.BROWSERSTACK_STAGING_ENV
    const originalBrowserstackEnv = process.env.BROWSERSTACK_ENV

    beforeEach(() => {
        delete process.env.BROWSERSTACK_ENV
    })
    const stagingConfig = { user: 'foo', key: 'a'.repeat(20), hostname: 'hub-k8s.bsstag.com' } as any

    afterEach(() => {
        if (originalStagingEnv === undefined) {
            delete process.env.BROWSERSTACK_STAGING_ENV
        } else {
            process.env.BROWSERSTACK_STAGING_ENV = originalStagingEnv
        }
        if (originalBrowserstackEnv === undefined) {
            delete process.env.BROWSERSTACK_ENV
        } else {
            process.env.BROWSERSTACK_ENV = originalBrowserstackEnv
        }
    })

    it('treats *.bsstag.com hosts as browserstack for a named staging env', () => {
        process.env.BROWSERSTACK_STAGING_ENV = 'k8s'
        expect(utils.isStagingEnvBsstagHost('hub-k8s.bsstag.com')).toBe(true)
        expect(getCloudProvider({ options: { hostname: 'hub-k8s.bsstag.com' } } as any)).toEqual('browserstack')
        const multiremote: any = {
            isMultiremote: true,
            instances: ['browserA'],
            browserA: { options: { hostname: 'hub-k8s.bsstag.com' } },
            getInstance: (name: string) => multiremote[name]
        }
        expect(getCloudProvider(multiremote as WebdriverIO.MultiRemoteBrowser)).toEqual('browserstack')
        expect(utils.isBrowserstackInfra(stagingConfig)).toBe(true)
    })

    it('leaves prod behaviour unchanged when BROWSERSTACK_STAGING_ENV is unset', () => {
        delete process.env.BROWSERSTACK_STAGING_ENV
        expect(utils.isStagingEnvBsstagHost('hub-k8s.bsstag.com')).toBe(false)
        expect(getCloudProvider({ options: { hostname: 'hub-k8s.bsstag.com' } } as any)).toEqual('unknown_grid')
        expect(getCloudProvider({ options: { hostname: 'hub.browserstack.com' } } as any)).toEqual('browserstack')
        expect(utils.isBrowserstackInfra(stagingConfig)).toBe(false)
    })

    it('ignores a dotted (full host) BROWSERSTACK_STAGING_ENV value', () => {
        process.env.BROWSERSTACK_STAGING_ENV = 'sdk-k8s.bsstag.com'
        expect(utils.isStagingEnvBsstagHost('hub-k8s.bsstag.com')).toBe(false)
        expect(getCloudProvider({ options: { hostname: 'hub-k8s.bsstag.com' } } as any)).toEqual('unknown_grid')
        expect(utils.isBrowserstackInfra(stagingConfig)).toBe(false)
    })

    it('does not treat non-bsstag hosts as browserstack for a named staging env', () => {
        process.env.BROWSERSTACK_STAGING_ENV = 'k8s'
        expect(utils.isStagingEnvBsstagHost('hub.bsstag.com.evil.example')).toBe(false)
        expect(utils.isStagingEnvBsstagHost('bsstag.com.attacker.io')).toBe(false)
        expect(utils.isStagingEnvBsstagHost('evilbsstag.com')).toBe(false)
        expect(utils.isStagingEnvBsstagHost('bsstag.com')).toBe(true)
        expect(getCloudProvider({ options: { hostname: 'evilbsstag.com' } } as any)).toEqual('unknown_grid')
    })

    it('trims BROWSERSTACK_STAGING_ENV and matches the host case-insensitively', () => {
        process.env.BROWSERSTACK_STAGING_ENV = ' k8s '
        expect(utils.isStagingEnvBsstagHost('HUB-K8S.BSSTAG.COM')).toBe(true)
        expect(getCloudProvider({ options: { hostname: 'Hub-K8s.BsStag.com' } } as any)).toEqual('browserstack')
    })

    it.each(['staging', 'stag', 'preprod', 'pre-prod', ' PreProd '])('treats bsstag hosts as browserstack for BROWSERSTACK_ENV=%j', (env) => {
        delete process.env.BROWSERSTACK_STAGING_ENV
        process.env.BROWSERSTACK_ENV = env
        expect(utils.isStagingEnvBsstagHost('hub-preprod.bsstag.com')).toBe(true)
        expect(getCloudProvider({ options: { hostname: 'hub-preprod.bsstag.com' } } as any)).toEqual('browserstack')
        expect(utils.isBrowserstackInfra({ ...stagingConfig, hostname: 'hub-preprod.bsstag.com' })).toBe(true)
    })

    it.each(['production', 'prod', ''])('keeps prod behaviour for BROWSERSTACK_ENV=%j', (env) => {
        delete process.env.BROWSERSTACK_STAGING_ENV
        process.env.BROWSERSTACK_ENV = env
        expect(utils.isStagingEnvBsstagHost('hub-preprod.bsstag.com')).toBe(false)
        expect(getCloudProvider({ options: { hostname: 'hub-preprod.bsstag.com' } } as any)).toEqual('unknown_grid')
    })

    it('rejects look-alike hosts for BROWSERSTACK_ENV=staging', () => {
        delete process.env.BROWSERSTACK_STAGING_ENV
        process.env.BROWSERSTACK_ENV = 'staging'
        expect(utils.isStagingEnvBsstagHost('evilbsstag.com')).toBe(false)
        expect(utils.isStagingEnvBsstagHost('hub.bsstag.com.attacker.io')).toBe(false)
    })

    it('treats a blank BROWSERSTACK_STAGING_ENV as unset', () => {
        process.env.BROWSERSTACK_STAGING_ENV = '   '
        expect(utils.isStagingEnvBsstagHost('hub-k8s.bsstag.com')).toBe(false)
        expect(getCloudProvider({ options: { hostname: 'hub-k8s.bsstag.com' } } as any)).toEqual('unknown_grid')
    })
})

describe('isBrowserstackSession', () => {
    it('return false if run locally', () => {
        expect(isBrowserstackSession({})).toEqual(false)
    })
    it('return false if run on any other cloud service', () => {
        expect(isBrowserstackSession({ options: { hostname: 'anything-saucelabs.com' } })).toEqual(false)
    })
    it('return true if run on Browserstack', () => {
        expect(isBrowserstackSession({ options: { hostname: 'hub.browserstack.com' } })).toEqual(true)
    })
})

describe('getUniqueIdentifier', () => {
    it('return unique identifier for mocha tests', () => {
        const test = {
            parent: 'root-level',
            title: 'title',
            fullName: '',
            ctx: '',
            type: '',
            fullTitle: '',
            pending: false,
            file: ''
        }
        expect(getUniqueIdentifier(test)).toEqual('root-level - title')
    })

    it('return unique identifier for jasmine tests', () => {
        const test = {
            description: 'title',
            fullName: 'root-level title',
            pending: false
        }
        expect(getUniqueIdentifier(test as any, 'jasmine')).toEqual('root-level title')
    })
})

describe('getUniqueIdentifierForCucumber', () => {
    it('return unique identifier for cucumber tests', () => {
        const test = {
            pickle: {
                uri: 'uri',
                astNodeIds: ['1', '2']
            }
        }
        expect(getUniqueIdentifierForCucumber(test)).toEqual('uri_1,2')
    })
})

describe('removeAnsiColors', () => {
    it('remove color encoding', () => {
        expect(removeAnsiColors('\x1b[F\x1b[31;1mHello, there!\x1b[m\x1b[E')).toEqual('Hello, there!')
    })
})

describe('getScenarioExamples', () => {
    it('return undefined if no nesting is there', () => {
        const test = {
            pickle: {
                name: 'name',
                astNodeIds: ['1']
            }
        }
        expect(getScenarioExamples(test)).toEqual(undefined)
    })

    it('return undefined if astNodeIds not present', () => {
        const test = {
            pickle: {
                name: 'name'
            }
        }
        expect(getScenarioExamples(test)).toEqual(undefined)
    })

    it('return examples array', () => {
        const test = {
            gherkinDocument: {
                feature: {
                    children: [
                        {
                            background: {
                                id: '1',
                                name: '',
                            }
                        },
                        {
                            scenario: {
                                id: '8',
                                steps: [
                                    {
                                        id: '2',
                                        keyword: 'Given ',
                                        text: 'the title is <title>',
                                    },
                                    {
                                        id: '3',
                                        keyword: 'Then ',
                                        text: 'I expect that element "h1" contains the same text as element ".subtitle"',
                                    }
                                ],
                                examples: [
                                    {
                                        id: '7',
                                        tags: [],
                                        location: { line: 12, column: 9 },
                                        keyword: 'Examples',
                                        name: '',
                                        description: '',
                                        tableHeader: {
                                            id: '4',
                                            location: { line: 13, column: 13 },
                                            cells: [
                                                {
                                                    location: { line: 13, column: 15 },
                                                    value: 'title'
                                                }
                                            ]
                                        },
                                        tableBody: [
                                            {
                                                id: '5',
                                                location: { line: 14, column: 13 },
                                                cells: [
                                                    {
                                                        location: { line: 14, column: 15 },
                                                        value: 'value1'
                                                    }
                                                ]
                                            },
                                            {
                                                id: '6',
                                                location: { line: 15, column: 13 },
                                                cells: [
                                                    {
                                                        location: { line: 15, column: 15 },
                                                        value: 'value2'
                                                    }
                                                ]
                                            }
                                        ]
                                    }
                                ]
                            }
                        }
                    ]
                },
            },
            pickle: {
                name: 'name',
                astNodeIds: ['8', '5']
            }
        }
        expect(getScenarioExamples(test)).toEqual(['value1'])
    })

    it('return array with passed examples if rule present', () => {
        const test = {
            gherkinDocument: {
                feature: {
                    children: [
                        {
                            background: {
                                id: '1',
                                name: '',
                            }
                        },
                        {
                            rule: {
                                children: [
                                    {
                                        scenario: {
                                            id: '8',
                                            steps: [
                                                {
                                                    id: '2',
                                                    keyword: 'Given ',
                                                    text: 'the title is <title>',
                                                },
                                                {
                                                    id: '3',
                                                    keyword: 'Then ',
                                                    text: 'I expect that element "h1" contains the same text as element ".subtitle"',
                                                }
                                            ],
                                            examples: [
                                                {
                                                    id: '7',
                                                    tags: [],
                                                    location: { line: 12, column: 9 },
                                                    keyword: 'Examples',
                                                    name: '',
                                                    description: '',
                                                    tableHeader: {
                                                        id: '4',
                                                        location: { line: 13, column: 13 },
                                                        cells: [
                                                            {
                                                                location: { line: 13, column: 15 },
                                                                value: 'title'
                                                            }
                                                        ]
                                                    },
                                                    tableBody: [
                                                        {
                                                            id: '5',
                                                            location: { line: 14, column: 13 },
                                                            cells: [
                                                                {
                                                                    location: { line: 14, column: 15 },
                                                                    value: 'value1'
                                                                }
                                                            ]
                                                        },
                                                        {
                                                            id: '6',
                                                            location: { line: 15, column: 13 },
                                                            cells: [
                                                                {
                                                                    location: { line: 15, column: 15 },
                                                                    value: 'value2'
                                                                }
                                                            ]
                                                        }
                                                    ]
                                                }
                                            ]
                                        }
                                    }
                                ]
                            }
                        }
                    ]
                },
            },
            pickle: {
                name: 'name',
                astNodeIds: ['8', '5']
            }
        }
        expect(getScenarioExamples(test)).toEqual(['value1'])
    })

    it('return undefined if no examples present', () => {
        const test = {
            gherkinDocument: {
                feature: {
                    children: []
                },
            },
            pickle: {
                name: 'name',
                astNodeIds: ['8', '5']
            }
        }
        expect(getScenarioExamples(test)).toEqual(undefined)
    })
})

describe('describeErrorWithCause', () => {
    it('unwraps the cause chain that native fetch hides behind "fetch failed"', () => {
        // SDK-7229: this exact shape — an opaque TypeError wrapping the real DNS failure —
        // is what a corporate-network build stop produces. Interpolating the error alone
        // yields only "TypeError: fetch failed", which is not actionable.
        const cause = Object.assign(new Error('getaddrinfo ENOTFOUND collector-observability.browserstack.com'), {
            code: 'ENOTFOUND', syscall: 'getaddrinfo'
        })
        const error = Object.assign(new TypeError('fetch failed'), { cause })

        expect(describeErrorWithCause(error)).toEqual(
            'TypeError: fetch failed <- caused by Error: getaddrinfo ENOTFOUND collector-observability.browserstack.com'
        )
    })

    it('returns a plain error unchanged when there is no cause', () => {
        expect(describeErrorWithCause(new Error('HTTP 502 Bad Gateway'))).toEqual('Error: HTTP 502 Bad Gateway')
    })

    it('handles non-error values and stops at the depth limit', () => {
        expect(describeErrorWithCause('boom')).toEqual('boom')
        expect(describeErrorWithCause(undefined)).toEqual('undefined')

        const deep = Object.assign(new Error('a'), {
            cause: Object.assign(new Error('b'), { cause: new Error('c') })
        })
        expect(describeErrorWithCause(deep, 2)).toEqual('Error: a <- caused by Error: b')
    })
})

describe('stopBuildUpstream', () => {
    // Fake setTimeout (in addition to the module-level Date) so the SDK-7061 retry
    // backoff can be advanced deterministically without real wall-clock delay.
    // performance is intentionally NOT faked (negative perf.now() under the 2020
    // system clock breaks perf_hooks on Node 18) — mirrors the module-level config.
    // useRealTimers() first is required: re-calling useFakeTimers over an already-active
    // fake clock does NOT widen `toFake`, so setTimeout would otherwise stay real.
    const useBackoffTimers = () => {
        vi.useRealTimers()
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }).setSystemTime(new Date('2020-01-01'))
    }

    it('return error if completed but jwt token not present', async () => {
        process.env[TESTOPS_BUILD_COMPLETED_ENV] = 'true'
        delete process.env[BROWSERSTACK_TESTHUB_JWT]

        const result: any = await stopBuildUpstream()

        delete process.env[TESTOPS_BUILD_COMPLETED_ENV]
        expect(result.status).toEqual('error')
        expect(result.message).toEqual('Token/buildID is undefined, build creation might have failed')
    })

    it('return success if completed', async () => {
        process.env[TESTOPS_BUILD_COMPLETED_ENV] = 'true'
        process.env[BROWSERSTACK_TESTHUB_JWT] = 'jwt'

        // SDK-7061: the stop path now checks response.ok and reads response.text(),
        // so the mock must yield an ok (2xx) response with a readable body.
        vi.mocked(fetch).mockReturnValueOnce(Promise.resolve(Response.json({})))

        const result: any = await stopBuildUpstream()
        expect(vi.mocked(fetch).mock.calls[0][1]?.method).toEqual('PUT')
        expect(vi.mocked(fetch).mock.calls.length).toEqual(1)
        expect(result.status).toEqual('success')
    })

    it('return error if failed', async () => {
        process.env[TESTOPS_BUILD_COMPLETED_ENV] = 'true'
        process.env[BROWSERSTACK_TESTHUB_JWT] = 'jwt'

        // SDK-7061 / SDK-7229: the stop PUT is retried up to STOP_BUILD_MAX_ATTEMPTS times
        // with an exponential backoff. Reject every attempt so the loop exhausts and returns
        // an error. Fake timers keep the cumulative backoff out of wall-clock time.
        useBackoffTimers()
        vi.mocked(fetch)
            .mockImplementationOnce(() => Promise.reject(new Error('network')))
            .mockImplementationOnce(() => Promise.reject(new Error('network')))
            .mockImplementationOnce(() => Promise.reject(new Error('network')))
            .mockImplementationOnce(() => Promise.reject(new Error('network')))

        const promise = stopBuildUpstream()
        await vi.advanceTimersByTimeAsync(60000)
        const result: any = await promise

        expect(vi.mocked(fetch).mock.calls[0][1]?.method).toEqual('PUT')
        expect(vi.mocked(fetch).mock.calls.length).toEqual(STOP_BUILD_MAX_ATTEMPTS)
        expect(result.status).toEqual('error')
    })

    it('passes an abort signal so a hung stop request cannot stall shutdown', async () => {
        process.env[TESTOPS_BUILD_COMPLETED_ENV] = 'true'
        process.env[BROWSERSTACK_TESTHUB_JWT] = 'jwt'

        vi.mocked(fetch).mockReturnValueOnce(Promise.resolve(Response.json({})))

        await stopBuildUpstream()

        // SDK-7229: previously the stop PUT carried no signal at all, so a connection that
        // never settled blocked onComplete indefinitely.
        expect((vi.mocked(fetch).mock.calls[0][1] as RequestInit)?.signal).toBeInstanceOf(AbortSignal)
    })

    it('times out a hung attempt and gives up within the total budget', async () => {
        process.env[TESTOPS_BUILD_COMPLETED_ENV] = 'true'
        process.env[BROWSERSTACK_TESTHUB_JWT] = 'jwt'

        // SDK-7229: a request that never settles must be aborted per attempt, and the loop
        // as a whole must stop at STOP_BUILD_TOTAL_BUDGET_MS rather than run the full
        // attempt count. Capture/restore the shared default implementation so the persistent
        // mockImplementation below cannot leak into later suites (afterEach only clears).
        useBackoffTimers()
        const defaultImpl = vi.mocked(fetch).getMockImplementation()
        vi.mocked(fetch).mockImplementation(((_url: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('The operation was aborted')))
        })) as unknown as typeof fetch)

        try {
            const promise = stopBuildUpstream()
            await vi.advanceTimersByTimeAsync(120000)
            const result: any = await promise

            expect(result.status).toEqual('error')
            expect(result.message).toContain('timed out')
            // Budget-bound, so strictly fewer than the full attempt allowance.
            expect(vi.mocked(fetch).mock.calls.length).toBeLessThan(STOP_BUILD_MAX_ATTEMPTS)
            expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1)
        } finally {
            vi.mocked(fetch).mockImplementation(defaultImpl as typeof fetch)
        }
    })

    it('retries on a non-2xx response and returns error when all attempts fail', async () => {
        process.env[TESTOPS_BUILD_COMPLETED_ENV] = 'true'
        process.env[BROWSERSTACK_TESTHUB_JWT] = 'jwt'

        // SDK-7061: a non-2xx response is a failure and must be retried (previously a
        // best-effort PUT logged any response as success).
        useBackoffTimers()
        vi.mocked(fetch)
            .mockReturnValueOnce(Promise.resolve(Response.json({}, { status: 500, statusText: 'Server Error' })))
            .mockReturnValueOnce(Promise.resolve(Response.json({}, { status: 502, statusText: 'Bad Gateway' })))
            .mockReturnValueOnce(Promise.resolve(Response.json({}, { status: 503, statusText: 'Service Unavailable' })))
            .mockReturnValueOnce(Promise.resolve(Response.json({}, { status: 503, statusText: 'Service Unavailable' })))

        const promise = stopBuildUpstream()
        await vi.advanceTimersByTimeAsync(60000)
        const result: any = await promise

        expect(vi.mocked(fetch).mock.calls.length).toEqual(STOP_BUILD_MAX_ATTEMPTS)
        expect(result.status).toEqual('error')
    })

    it('returns success when a later retry attempt succeeds', async () => {
        process.env[TESTOPS_BUILD_COMPLETED_ENV] = 'true'
        process.env[BROWSERSTACK_TESTHUB_JWT] = 'jwt'

        // SDK-7061: a transient failure followed by a 2xx must resolve to success without
        // exhausting all attempts.
        useBackoffTimers()
        vi.mocked(fetch)
            .mockReturnValueOnce(Promise.resolve(Response.json({}, { status: 500, statusText: 'Server Error' })))
            .mockReturnValueOnce(Promise.resolve(Response.json({})))

        const promise = stopBuildUpstream()
        await vi.advanceTimersByTimeAsync(60000)
        const result: any = await promise

        expect(vi.mocked(fetch).mock.calls.length).toEqual(2)
        expect(result.status).toEqual('success')
    })

    afterEach(() => {
        // mockClear (not mockReset) so the shared global fetch mock keeps its default
        // implementation for the rest of the file; the *Once queues above are fully
        // consumed within each test, so nothing leaks.
        vi.mocked(fetch).mockClear()
        // Restore the module-level clock config (only Date faked) so later suites in this
        // file are unaffected by the setTimeout faking these retry tests turn on.
        vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2020-01-01'))
    })
})

describe('launchTestSession', () => {
    vi.mocked(gitRepoInfo).mockReturnValue({} as any)
    vi.spyOn(testHubUtils, 'getProductMap').mockReturnValue({} as any)

    it('returns launch response when build is started successfully', async () => {
        const mockResponse = { build_hashed_id: 'build_id', jwt: 'jwt' }
        const fetchMock = vi.fn().mockResolvedValue({
            json: vi.fn().mockResolvedValue(mockResponse)
        })
        vi.mocked(fetch).mockImplementation(fetchMock)

        vi.spyOn(testHubUtils, 'getProductMapForBuildStartCall').mockReturnValue({
            key1: false,
            key2: true
        })

        const result: any = await launchTestSession({ framework: 'framework' } as any, {}, {}, {})
        expect(fetchMock).toHaveBeenCalledTimes(1)
        const [, options] = fetchMock.mock.calls[0]
        expect(options.method).toBe('POST')
        expect(result).toEqual(mockResponse)
    })

    it('does not announce the build when the user has no test reporting access', async () => {
        const mockResponse = {
            observability: { success: false, code: 403, errors: [{ key: '', message: 'You do not have access to Test Reporting & Analytics' }] },
            build_hashed_id: 'build_id'
        }
        vi.mocked(fetch).mockImplementation(vi.fn().mockResolvedValue({ json: vi.fn().mockResolvedValue(mockResponse) }))
        vi.spyOn(testHubUtils, 'getProductMapForBuildStartCall').mockReturnValue({})
        vi.spyOn(testHubUtils, 'handleErrorForObservability').mockImplementation(() => {
            process.env[BROWSERSTACK_OBSERVABILITY] = 'false'
        })
        const infoSpy = vi.spyOn(bstackLogger.BStackLogger, 'info')

        await launchTestSession({ framework: 'framework', testObservability: true } as any, {}, {}, {})
        expect(testHubUtils.handleErrorForObservability).toHaveBeenCalledWith(mockResponse.observability)
        expect(infoSpy).not.toHaveBeenCalledWith(expect.stringContaining('Testhub started with id'))
        delete process.env[BROWSERSTACK_OBSERVABILITY]
    })

    it('announces the build when test reporting is granted', async () => {
        const mockResponse = { observability: { success: true, options: {} }, build_hashed_id: 'build_id', jwt: 'jwt' }
        vi.mocked(fetch).mockImplementation(vi.fn().mockResolvedValue({ json: vi.fn().mockResolvedValue(mockResponse) }))
        vi.spyOn(testHubUtils, 'getProductMapForBuildStartCall').mockReturnValue({})
        const infoSpy = vi.spyOn(bstackLogger.BStackLogger, 'info')

        await launchTestSession({ framework: 'framework', testObservability: true } as any, {}, {}, {})
        expect(infoSpy).toHaveBeenCalledWith('Testhub started with id: build_id')
        delete process.env[BROWSERSTACK_OBSERVABILITY]
    })

    it('includes test_management with testPlanId from options in build start payload', async () => {
        const mockResponse = { build_hashed_id: 'build_id', jwt: 'jwt' }
        const fetchMock = vi.fn().mockResolvedValue({
            json: vi.fn().mockResolvedValue(mockResponse)
        })
        vi.mocked(fetch).mockImplementation(fetchMock)
        vi.spyOn(testHubUtils, 'getProductMapForBuildStartCall').mockReturnValue({})

        await launchTestSession({ framework: 'framework', testManagementOptions: { testPlanId: 'tp-123' } } as any, {}, {}, {})
        const [, reqOptions] = fetchMock.mock.calls[0]
        const body = JSON.parse(reqOptions.body)
        expect(body.test_management).toEqual({ test_plan_id: 'tp-123' })
    })

    it('includes test_management with testPlanId from env var in build start payload', async () => {
        process.env[BROWSERSTACK_TEST_PLAN_ID] = 'tp-env-456'
        const mockResponse = { build_hashed_id: 'build_id', jwt: 'jwt' }
        const fetchMock = vi.fn().mockResolvedValue({
            json: vi.fn().mockResolvedValue(mockResponse)
        })
        vi.mocked(fetch).mockImplementation(fetchMock)
        vi.spyOn(testHubUtils, 'getProductMapForBuildStartCall').mockReturnValue({})

        await launchTestSession({ framework: 'framework' } as any, {}, {}, {})
        const [, reqOptions] = fetchMock.mock.calls[0]
        const body = JSON.parse(reqOptions.body)
        expect(body.test_management).toEqual({ test_plan_id: 'tp-env-456' })
        delete process.env[BROWSERSTACK_TEST_PLAN_ID]
    })

    it('includes test_management with undefined testPlanId when not set', async () => {
        const mockResponse = { build_hashed_id: 'build_id', jwt: 'jwt' }
        const fetchMock = vi.fn().mockResolvedValue({
            json: vi.fn().mockResolvedValue(mockResponse)
        })
        vi.mocked(fetch).mockImplementation(fetchMock)
        vi.spyOn(testHubUtils, 'getProductMapForBuildStartCall').mockReturnValue({})

        await launchTestSession({ framework: 'framework' } as any, {}, {}, {})
        const [, reqOptions] = fetchMock.mock.calls[0]
        const body = JSON.parse(reqOptions.body)
        expect(body.test_management).toEqual({ test_plan_id: undefined })
    })
})

describe('fetchBuildStartWithRetry', () => {
    const url = 'https://collector.example/api/v2/builds'
    const init = { method: 'POST', body: '{}' }
    let warnSpy: ReturnType<typeof vi.spyOn>
    let callTimes: number[]

    const fetchFails = (cause: Record<string, unknown>) => {
        const reason = Object.assign(new Error(String(cause.message ?? cause.code)), cause)
        return Promise.reject(new TypeError('fetch failed', { cause: reason }))
    }
    const mockFetch = (...results: Array<() => Promise<Response>>) => {
        callTimes = []
        const fetchMock = vi.mocked(fetch)
        fetchMock.mockReset()
        fetchMock.mockImplementation((() => {
            callTimes.push(Date.now())
            const next = results.length > 1 ? results.shift()! : results[0]
            return next()
        }) as unknown as typeof fetch)
    }
    const status = (code: number, headers: Record<string, string> = {}, body = '{}') => () => Promise.resolve(new Response(body, { status: code, headers }))
    const run = async (promise: Promise<unknown>) => {
        const settled = promise.then((value) => ({ value }), (error) => ({ error }))
        await vi.runAllTimersAsync()
        return settled as Promise<{ value?: Response, error?: unknown }>
    }

    beforeEach(() => {
        vi.useRealTimers()
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }).setSystemTime(new Date('2020-01-01'))
        vi.spyOn(Math, 'random').mockReturnValue(0.5)
        warnSpy = vi.spyOn(bstackLogger.BStackLogger, 'warn')
    })

    afterEach(() => {
        vi.mocked(Math.random).mockRestore()
        warnSpy.mockRestore()
        vi.mocked(fetch).mockReset()
        vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2020-01-01'))
    })

    it('makes a single request when the first attempt succeeds', async () => {
        mockFetch(status(200))
        const { value } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(value?.status).toBe(200)
        expect(callTimes).toHaveLength(1)
        expect(vi.mocked(fetch).mock.calls[0]).toEqual([url, init])
        expect(warnSpy).not.toHaveBeenCalled()
    })

    it('retries a 503 and returns the next success', async () => {
        mockFetch(status(503), status(200, {}, '{"jwt":"jwt"}'))
        const { value } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(await value?.json()).toEqual({ jwt: 'jwt' })
        expect(callTimes).toEqual([0, 2000].map((ms) => new Date('2020-01-01').getTime() + ms))
        expect(warnSpy).toHaveBeenCalledWith('[Start_Build] Attempt 1 failed with HTTP 503, retrying in 2000ms')
    })

    it.each([429, 503, 521, 522])('retries HTTP %i', async (code) => {
        mockFetch(status(code), status(200))
        const { value } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(value?.status).toBe(200)
        expect(callTimes).toHaveLength(2)
    })

    it.each([500, 502, 504, 524])('does not retry HTTP %i, which can follow a created build', async (code) => {
        mockFetch(status(code), status(200))
        const { value } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(value?.status).toBe(code)
        expect(callTimes).toHaveLength(1)
        expect(warnSpy).not.toHaveBeenCalled()
    })

    it('waits for Retry-After seconds instead of the backoff on an HTML 503', async () => {
        mockFetch(status(503, { 'Retry-After': '3', 'Content-Type': 'text/html' }, '<html>503 Service Unavailable</html>'), status(200))
        const promise = utils.fetchBuildStartWithRetry(url, init)
        await vi.advanceTimersByTimeAsync(2999)
        expect(callTimes).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(callTimes).toHaveLength(2)
        expect((await promise).status).toBe(200)
        expect(warnSpy).toHaveBeenCalledWith('[Start_Build] Attempt 1 failed with HTTP 503, retrying in 3000ms')
    })

    it('waits until a Retry-After HTTP date', async () => {
        const retryAt = new Date(new Date('2020-01-01').getTime() + 4000).toUTCString()
        mockFetch(status(503, { 'Retry-After': retryAt }), status(200))
        await run(utils.fetchBuildStartWithRetry(url, init))
        expect(callTimes[1] - callTimes[0]).toBe(4000)
    })

    it.each(['1.5', '-1'])('uses the backoff when Retry-After is %s (neither seconds nor a date)', async (retryAfter) => {
        mockFetch(status(503, { 'Retry-After': retryAfter }), status(200))
        await run(utils.fetchBuildStartWithRetry(url, init))
        expect(callTimes[1] - callTimes[0]).toBe(2000)
    })

    it('does not retry when Retry-After does not fit in the budget', async () => {
        mockFetch(status(503, { 'Retry-After': '30' }))
        const { value } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(value?.status).toBe(503)
        expect(callTimes).toHaveLength(1)
        expect(warnSpy).not.toHaveBeenCalled()
    })

    it('makes at most 3 attempts, waiting 2000 and 4000ms, and returns the last response', async () => {
        mockFetch(status(503, {}, '{"attempt":1}'), status(503, {}, '{"attempt":2}'), status(503, {}, '{"attempt":3}'))
        const { value } = await run(utils.fetchBuildStartWithRetry(url, init))
        const start = new Date('2020-01-01').getTime()
        expect(callTimes).toEqual([start, start + 2000, start + 6000])
        expect(value?.status).toBe(503)
        expect(await value?.json()).toEqual({ attempt: 3 })
        expect(warnSpy.mock.calls.map(([message]) => message)).toEqual([
            '[Start_Build] Attempt 1 failed with HTTP 503, retrying in 2000ms',
            '[Start_Build] Attempt 2 failed with HTTP 503, retrying in 4000ms'
        ])
    })

    it.each([[0, 1600], [1, 2400]])('varies the wait by up to 20%% (random %f gives %ims)', async (random, expectedWait) => {
        vi.mocked(Math.random).mockReturnValue(random)
        mockFetch(status(503), status(200))
        await run(utils.fetchBuildStartWithRetry(url, init))
        expect(callTimes[1] - callTimes[0]).toBe(expectedWait)
    })

    it('stops retrying once the next attempt would end past 12s from the first', async () => {
        mockFetch(() => new Promise((resolve) => setTimeout(() => resolve(new Response('{}', { status: 503 })), 3000)))
        const { value } = await run(utils.fetchBuildStartWithRetry(url, init))
        // Attempts start at 0 and 5s; a third would start at 8s + 4s = 12s and, with the 1s
        // margin for the request, pass the budget.
        expect(callTimes.map((time) => time - callTimes[0])).toEqual([0, 5000])
        expect(value?.status).toBe(503)
    })

    it.each([400, 401, 403, 404, 409, 422, 501, 505])('does not retry HTTP %i', async (code) => {
        mockFetch(status(code))
        const { value } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(value?.status).toBe(code)
        expect(callTimes).toHaveLength(1)
    })

    it.each([
        ['a timeout', () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))],
        ['an abort', () => Promise.reject(new DOMException('This operation was aborted', 'AbortError'))],
        ['an undici headers timeout', () => fetchFails({ code: 'UND_ERR_HEADERS_TIMEOUT' })],
        ['a connection reset', () => fetchFails({ code: 'ECONNRESET', message: 'read ECONNRESET' })],
        ['a socket closed by the server', () => fetchFails({ code: 'UND_ERR_SOCKET', name: 'SocketError', message: 'other side closed' })],
        ['a broken pipe', () => fetchFails({ code: 'EPIPE' })],
        ['an error without a code', () => Promise.reject(new Error('boom'))]
    ])('does not retry %s', async (_label, result) => {
        mockFetch(result as () => Promise<Response>)
        const { error } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(error).toBeDefined()
        expect(callTimes).toHaveLength(1)
        expect(warnSpy).not.toHaveBeenCalled()
    })

    it.each([
        'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'
    ])('retries a request that was never sent (%s)', async (code) => {
        mockFetch(() => fetchFails({ code }), status(200))
        const { value } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(value?.status).toBe(200)
        expect(callTimes).toHaveLength(2)
        expect(warnSpy).toHaveBeenCalledWith(`[Start_Build] Attempt 1 failed with ${code}, retrying in 2000ms`)
    })

    it.each([
        'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED'
    ])('does not retry a certificate failure (%s)', async (code) => {
        mockFetch(() => fetchFails({ code }), status(200))
        const { error } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(error).toBeInstanceOf(TypeError)
        expect(((error as Error).cause as { code?: string }).code).toBe(code)
        expect(callTimes).toHaveLength(1)
        expect(warnSpy).not.toHaveBeenCalled()
    })

    it('finds the code on an AggregateError from a dual-stack connect', async () => {
        const refused = Object.assign(new AggregateError([
            Object.assign(new Error('connect ECONNREFUSED ::1:443'), { code: 'ECONNREFUSED' }),
            Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' })
        ]), { code: 'ECONNREFUSED' })
        mockFetch(() => Promise.reject(new TypeError('fetch failed', { cause: refused })), status(200))
        await run(utils.fetchBuildStartWithRetry(url, init))
        expect(callTimes).toHaveLength(2)
    })

    it('throws the last error once a never-sent request has used all attempts', async () => {
        let attempt = 0
        mockFetch(() => fetchFails({ code: 'ENOTFOUND', message: `getaddrinfo ENOTFOUND attempt ${++attempt}` }))
        const { error } = await run(utils.fetchBuildStartWithRetry(url, init))
        expect(callTimes).toHaveLength(3)
        expect(error).toBeInstanceOf(TypeError)
        expect(((error as Error).cause as Error).message).toBe('getaddrinfo ENOTFOUND attempt 3')
    })

    describe('through launchTestSession', () => {
        beforeEach(() => {
            vi.mocked(gitRepoInfo).mockReturnValue({} as any)
            vi.spyOn(testHubUtils, 'getProductMapForBuildStartCall').mockReturnValue({})
        })

        const launch = () => run(launchTestSession({ framework: 'framework' } as any, {}, {}, {}) as Promise<any>) as Promise<{ value?: any }>

        it('gives the caller the same result after exhausted retries as after a single failed attempt', async () => {
            const errorBody = '{"error":"Internal Server Error"}'
            mockFetch(status(400, {}, errorBody))
            const single = await launch()
            expect(callTimes).toHaveLength(1)

            mockFetch(status(503, {}, errorBody))
            const retried = await launch()
            expect(callTimes).toHaveLength(3)
            expect(retried).toEqual(single)
        })

        it('returns null as before when every attempt gets an HTML error page', async () => {
            mockFetch(status(503, { 'Retry-After': '0', 'Content-Type': 'text/html' }, '<html>503</html>'))
            const { value } = await launch()
            expect(callTimes).toHaveLength(3)
            expect(value).toBeNull()
        })

        it('returns the build once a retry succeeds', async () => {
            mockFetch(status(503), status(200, {}, '{"build_hashed_id":"build_id","jwt":"jwt"}'))
            const { value } = await launch()
            expect(value).toEqual({ build_hashed_id: 'build_id', jwt: 'jwt' })
        })
    })
})

describe('getLogTag', () => {

    it('return correct tag', () => {
        expect(getLogTag('TestRunStarted')).toEqual('Test_Upload')
        expect(getLogTag('TestRunFinished')).toEqual('Test_Upload')
        expect(getLogTag('HookRunStarted')).toEqual('Hook_Upload')
        expect(getLogTag('HookRunFinished')).toEqual('Hook_Upload')
        expect(getLogTag('LogCreated')).toEqual('Log_Upload')
    })
})

describe('getGitMetaData', () => {

    it('return undefined', async () => {
        vi.mocked(gitRepoInfo).mockReturnValue({} as any)
        const result: any = await getGitMetaData()
        expect(result).toEqual(undefined)
    })

    it('return non empty object', async () => {
        vi.mocked(gitRepoInfo).mockReturnValue({ commonGitDir: '/tmp', worktreeGitDir: '/tmp' } as any)
        try {
            const result: any = await getGitMetaData()
            expect(result).toEqual({})
        } catch (e) {
            //
        }
    })
})

describe('getHookType', () => {
    it('get hook type as string', () => {
        expect(getHookType('"before each" hook for test 1')).toEqual('BEFORE_EACH')
        expect(getHookType('"after each" hook for test 1')).toEqual('AFTER_EACH')
        expect(getHookType('"before all" hook for test 1')).toEqual('BEFORE_ALL')
        expect(getHookType('"after all" hook for test 1')).toEqual('AFTER_ALL')
        expect(getHookType('no hook test')).toEqual('unknown')
    })
})

describe('isScreenshotCommand', () => {
    it('get true if screenshot command', () => {
        expect(isScreenshotCommand({ endpoint: 'session/:sessionId/screenshot' })).toEqual(true)
    })
    it('get false if not a screenshot command', () => {
        expect(isScreenshotCommand({ endpoint: 'session/:sessionId/element/text' })).toEqual(false)
    })
})

describe('getObservabilityUser', () => {
    it('get env var', () => {
        process.env.BROWSERSTACK_USERNAME = 'try'
        expect(getObservabilityUser({}, {})).toEqual('try')
        delete process.env.BROWSERSTACK_USERNAME
    })

    it('get user passed in testObservabilityOptions', () => {
        delete process.env.BROWSERSTACK_USERNAME
        expect(getObservabilityUser({ testObservabilityOptions: { user: 'user' } } as any, {})).toEqual('user')
    })

    it('get user passed at root level', () => {
        delete process.env.BROWSERSTACK_USERNAME
        expect(getObservabilityUser({ testObservabilityOptions: { } } as any, { user: 'user-root' })).toEqual('user-root')
    })

    it('get undefined', () => {
        delete process.env.BROWSERSTACK_USERNAME
        expect(getObservabilityUser({}, {})).toEqual(undefined)
    })
})

describe('getCredentialMismatchWarning', () => {
    const envVars = ['BROWSERSTACK_USERNAME', 'BROWSERSTACK_USER_NAME']
    beforeEach(() => envVars.forEach((v) => delete process.env[v]))
    afterEach(() => envVars.forEach((v) => delete process.env[v]))

    it('warns when BROWSERSTACK_USERNAME differs from config.user', () => {
        process.env.BROWSERSTACK_USERNAME = 'other-account'
        const warning = getCredentialMismatchWarning({} as any, { user: 'hub-account' })
        expect(warning).toContain('BROWSERSTACK_USERNAME environment variable')
        expect(warning).not.toContain('hub-account')
        expect(warning).not.toContain('other-account')
    })

    it('warns when BROWSERSTACK_USER_NAME differs from config.user', () => {
        process.env.BROWSERSTACK_USER_NAME = 'other-account'
        expect(getCredentialMismatchWarning({} as any, { user: 'hub-account' })).toContain('BROWSERSTACK_USER_NAME environment variable')
    })

    it('warns when testObservabilityOptions.user differs from config.user', () => {
        const warning = getCredentialMismatchWarning({ testObservabilityOptions: { user: 'other-account' } } as any, { user: 'hub-account' })
        expect(warning).toContain('testObservabilityOptions.user')
    })

    it('names the env var when it takes precedence over testObservabilityOptions.user', () => {
        process.env.BROWSERSTACK_USERNAME = 'other-account'
        const warning = getCredentialMismatchWarning({ testObservabilityOptions: { user: 'hub-account' } } as any, { user: 'hub-account' })
        expect(warning).toContain('BROWSERSTACK_USERNAME environment variable')
    })

    it('does not warn when the env var matches config.user', () => {
        process.env.BROWSERSTACK_USERNAME = 'hub-account'
        expect(getCredentialMismatchWarning({ testObservabilityOptions: { user: 'other-account' } } as any, { user: 'hub-account' })).toBeUndefined()
    })

    it('does not warn when no alternative credential source is set', () => {
        expect(getCredentialMismatchWarning({} as any, { user: 'hub-account' })).toBeUndefined()
    })

    it('does not warn when config.user is not set', () => {
        process.env.BROWSERSTACK_USERNAME = 'other-account'
        expect(getCredentialMismatchWarning({} as any, {})).toBeUndefined()
    })
})

describe('getObservabilityKey', () => {
    it('get env var', () => {
        process.env.BROWSERSTACK_ACCESS_KEY = 'try'
        expect(getObservabilityKey({}, {})).toEqual('try')
        delete process.env.BROWSERSTACK_ACCESS_KEY
    })

    it('get key passed in testObservabilityOptions', () => {
        delete process.env.BROWSERSTACK_ACCESS_KEY
        expect(getObservabilityKey({ testObservabilityOptions: { key: 'user-key' } } as any, {})).toEqual('user-key')
    })

    it('get key passed at root level', () => {
        delete process.env.BROWSERSTACK_ACCESS_KEY
        expect(getObservabilityKey({ testObservabilityOptions: { } } as any, { key: 'key-root' })).toEqual('key-root')
    })

    it('get undefined', () => {
        delete process.env.BROWSERSTACK_ACCESS_KEY
        expect(getObservabilityKey({}, {})).toEqual(undefined)
    })
})

describe('getObservabilityBuild', () => {
    it('get env var', () => {
        process.env.TEST_OBSERVABILITY_BUILD_NAME = 'try'
        expect(getObservabilityBuild({})).toEqual('try')
        delete process.env.TEST_OBSERVABILITY_BUILD_NAME
    })

    it('get name passed in testObservabilityOptions', () => {
        delete process.env.TEST_OBSERVABILITY_BUILD_NAME
        expect(getObservabilityBuild({ testObservabilityOptions: { buildName: 'build' } } as any)).toEqual('build')
    })

    it('get name passed at root level', () => {
        delete process.env.TEST_OBSERVABILITY_BUILD_NAME
        expect(getObservabilityBuild({ key: 'key-root', testObservabilityOptions: { } } as any, 'build-name')).toEqual('build-name')
    })

    it('get default', () => {
        delete process.env.TEST_OBSERVABILITY_BUILD_NAME
        expect(getObservabilityBuild({})).toEqual(path.basename(path.resolve(process.cwd())))
    })
})

describe('getObservabilityProject', () => {
    it('get env var', () => {
        process.env.TEST_OBSERVABILITY_PROJECT_NAME = 'try'
        expect(getObservabilityProject({})).toEqual('try')
        delete process.env.TEST_OBSERVABILITY_PROJECT_NAME
    })

    it('get name passed in testObservabilityOptions', () => {
        delete process.env.TEST_OBSERVABILITY_PROJECT_NAME
        expect(getObservabilityProject({ testObservabilityOptions: { projectName: 'project' } } as any)).toEqual('project')
    })

    it('get name passed at root level', () => {
        delete process.env.TEST_OBSERVABILITY_PROJECT_NAME
        expect(getObservabilityProject({ key: 'key-root', testObservabilityOptions: { } } as any, 'project-name')).toEqual('project-name')
    })

    it('get undefined', () => {
        delete process.env.TEST_OBSERVABILITY_PROJECT_NAME
        expect(getObservabilityProject({})).toEqual(undefined)
    })
})

describe('getObservabilityBuildTags', () => {
    it('get array from env var', () => {
        process.env.TEST_OBSERVABILITY_BUILD_TAG = 'try,qa'
        expect(getObservabilityBuildTags({})).toEqual(['try', 'qa'])
        delete process.env.TEST_OBSERVABILITY_BUILD_TAG
    })

    it('get tags passed in testObservabilityOptions', () => {
        delete process.env.TEST_OBSERVABILITY_BUILD_TAG
        expect(getObservabilityBuildTags({ testObservabilityOptions: { buildTag: ['qa', 'test'] } } as any)).toEqual(['qa', 'test'])
    })

    it('get name passed at root level', () => {
        delete process.env.TEST_OBSERVABILITY_BUILD_TAG
        expect(getObservabilityBuildTags({ key: 'key-root', testObservabilityOptions: { } } as any, 'qa')).toEqual(['qa'])
    })

    it('get empty array', () => {
        delete process.env.TEST_OBSERVABILITY_BUILD_TAG
        expect(getObservabilityBuildTags({})).toEqual([])
    })
})

describe('getTestPlanId', () => {
    const CLI_ARG = '--browserstack.testManagementOptions.testPlanId'

    afterEach(() => {
        delete process.env[BROWSERSTACK_TEST_PLAN_ID]
        // restore argv to original state
        process.argv = process.argv.filter((arg) => !arg.startsWith(CLI_ARG))
    })

    it('returns testPlanId from env var', () => {
        process.env[BROWSERSTACK_TEST_PLAN_ID] = 'tp-env-123'
        expect(getTestPlanId({} as any)).toEqual('tp-env-123')
    })

    it('env var takes priority over CLI arg and options', () => {
        process.env[BROWSERSTACK_TEST_PLAN_ID] = 'tp-env-123'
        process.argv.push(CLI_ARG, 'tp-cli-789')
        expect(getTestPlanId({ testManagementOptions: { testPlanId: 'tp-opts-456' } } as any)).toEqual('tp-env-123')
    })

    it('returns testPlanId from CLI arg (space-separated)', () => {
        process.argv.push(CLI_ARG, 'tp-cli-789')
        expect(getTestPlanId({} as any)).toEqual('tp-cli-789')
    })

    it('returns testPlanId from CLI arg (equals-separated)', () => {
        process.argv.push(`${CLI_ARG}=tp-cli-equals`)
        expect(getTestPlanId({} as any)).toEqual('tp-cli-equals')
    })

    it('CLI arg takes priority over options', () => {
        process.argv.push(CLI_ARG, 'tp-cli-789')
        expect(getTestPlanId({ testManagementOptions: { testPlanId: 'tp-opts-456' } } as any)).toEqual('tp-cli-789')
    })

    it('returns testPlanId from testManagementOptions when env var and CLI arg are not set', () => {
        expect(getTestPlanId({ testManagementOptions: { testPlanId: 'tp-opts-456' } } as any)).toEqual('tp-opts-456')
    })

    it('trims whitespace from testManagementOptions testPlanId', () => {
        expect(getTestPlanId({ testManagementOptions: { testPlanId: '  tp-opts-456  ' } } as any)).toEqual('tp-opts-456')
    })

    it('returns undefined when testPlanId is empty string', () => {
        expect(getTestPlanId({ testManagementOptions: { testPlanId: '   ' } } as any)).toBeUndefined()
    })

    it('returns undefined when testManagementOptions is not set', () => {
        expect(getTestPlanId({} as any)).toBeUndefined()
    })

    it('returns undefined when testManagementOptions.testPlanId is not a string', () => {
        expect(getTestPlanId({ testManagementOptions: { testPlanId: 123 } } as any)).toBeUndefined()
    })
})

describe('o11yErrorHandler', () => {
    let spy: any
    beforeEach(() => {
        spy = vi.spyOn(CrashReporter, 'uploadCrashReport')
        spy.mockImplementation(() => {})
    })

    afterEach(() => {
        spy.mockClear()
        spy.mockReset()
    })

    describe('synchronous function', () => {
        const func = (a: number, b: number) => {
            if (a === 0 && b === 0) {
                throw 'zero error'
            }
            return a + b
        }

        it ('should pass the arguments and return value correctly', () => {
            const newFunc = o11yErrorHandler(func)
            expect(() => {
                expect(newFunc(1, 2)).toEqual(3)
            }).not.toThrow()
            expect(spy).toBeCalledTimes(0)
        })

        it('should catch error thrown from function', () => {
            const newFunc = o11yErrorHandler(func)
            expect(() => {
                newFunc(0, 0)
            }).not.toThrow()
            expect(spy).toBeCalledTimes(1)
        })
    })

    describe('asynchronous function', () => {
        const func = async (a: number, b: number) => {
            const val = await new Promise(resolve => {
                if (a === 0 && b === 0) {
                    throw 'zero error'
                }
                resolve(a * b)
            })
            return val
        }

        it('should return values correctly from async function', async () => {
            const newFunc = o11yErrorHandler(func)
            const val = await newFunc(1, 2)
            expect(val).toEqual(2)
            expect(spy).toBeCalledTimes(0)
        })

        it('should catch error from async function', async () => {
            const newFunc = o11yErrorHandler(func)
            await newFunc(0, 0)
            expect(spy).toBeCalledTimes(1)
        })
    })
})

describe('validateCapsWithAppA11y', () => {
    let logInfoMock: any
    beforeEach(() => {
        logInfoMock = vi.spyOn(log, 'warn')
    })

    it('returns false if platform version is lesser than 11', async () => {
        const platformMeta = {
            platform_name: 'android',
            platform_version: '10.0'
        }

        expect(validateCapsWithAppA11y(platformMeta)).toEqual(false)
        expect(logInfoMock.mock.calls[0][0])
            .toContain('App Accessibility Automation tests are supported on OS version 11 and above for Android devices.')
    })

    it('returns true if validation done', async () => {
        const platformMeta = {
            'platform_name': 'android',
            'platform_version': '13.0'
        }

        expect(validateCapsWithAppA11y(undefined, platformMeta)).toEqual(true)
    })
})

describe('isFirstNavigation', () => {
    it('is true only for the first url command of each session', () => {
        expect(utils.isFirstNavigation('s1', 'click')).toEqual(false)
        expect(utils.isFirstNavigation('s1', 'url')).toEqual(true)
        expect(utils.isFirstNavigation('s1', 'url')).toEqual(false)
        expect(utils.isFirstNavigation('s2', 'url')).toEqual(true)
        expect(utils.isFirstNavigation(undefined, 'url')).toEqual(false)
    })
})

describe('validateCapsWithA11y', () => {
    let logInfoMock: any
    beforeEach(() => {
        logInfoMock = vi.spyOn(log, 'warn')
    })

    describe('mobile browsers', () => {
        afterEach(() => {
            delete process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP
            delete process.env.TEST_ANALYTICS_ID
            validateCapsWithA11y(undefined, { browser_name: 'chrome' })
        })

        it('returns false for a device that is not Chrome on Android or Safari on iPhone', async () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            expect(validateCapsWithA11y('Samsung S22', { browser_name: 'samsung', platform_name: 'android' })).toEqual(false)
            expect(logInfoMock.mock.calls[0][0])
                .toContain('Accessibility Automation will run only on Desktop browsers, Chrome on Android or Safari on iPhone with iOS 18 or later.')
        })

        it('returns false for Chrome on Android when the group has no mobile scanning', async () => {
            expect(validateCapsWithA11y('Google Pixel 7', { browser_name: 'chrome', platform_name: 'android' })).toEqual(false)
            expect(logInfoMock.mock.calls[0][0]).toContain('Mobile Accessibility Automation is not enabled for your account')
            expect(utils.getMobileA11yScriptArgs()).toEqual({})
        })

        it('returns true for Chrome on Android and adds the mobile script args', async () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            process.env.TEST_ANALYTICS_ID = 'test-run-uuid'
            // Appium-backed sessions can report the host OS as platformName
            expect(validateCapsWithA11y('Google Pixel 7', { browser_name: 'chrome', platform_name: 'LINUX' })).toEqual(true)
            expect(utils.getMobileA11yScriptArgs()).toEqual({ is_mobile_session: true, thTestRunUuid: 'test-run-uuid' })
            expect(utils.getMobileResultsArg()).toEqual({ is_mobile_session: true, thTestRunUuid: 'test-run-uuid' })
        })

        it('skips automatic scans on a mobile session until its first navigation', async () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            expect(validateCapsWithA11y('iPhone 17', { browser_name: 'safari', platform_name: 'ios', platform_version: '26' })).toEqual(true)
            expect(utils.isBeforeFirstMobileNavigation()).toEqual(true)
            expect(utils.isBeforeFirstMobileNavigation('findElement')).toEqual(true)
            expect(utils.isBeforeFirstMobileNavigation('url')).toEqual(true)
            expect(utils.isBeforeFirstMobileNavigation('click')).toEqual(false)
            expect(utils.isBeforeFirstMobileNavigation()).toEqual(false)

            expect(validateCapsWithA11y('Google Pixel 7', { browser_name: 'chrome', platform_name: 'android' })).toEqual(true)
            expect(utils.isBeforeFirstMobileNavigation('navigateTo')).toEqual(true)
            expect(utils.isBeforeFirstMobileNavigation('click')).toEqual(false)
        })

        it('never skips scans on a desktop session', async () => {
            validateCapsWithA11y(undefined, { browser_name: 'chrome' })
            expect(utils.isBeforeFirstMobileNavigation('url')).toEqual(false)
            expect(utils.isBeforeFirstMobileNavigation()).toEqual(false)
        })

        it('rejects iPhones before iOS 18 from the session or the requested version', async () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            expect(validateCapsWithA11y('iPhone 15', { browser_name: 'safari', platform_name: 'ios', platform_version: '17.5' })).toEqual(false)
            expect(logInfoMock.mock.calls[0][0]).toContain('Safari on iPhone with iOS 18 or later.')
            expect(validateCapsWithA11y('iPhone 15', { browser_name: 'safari', platform_name: 'ios', os_version: '17' })).toEqual(false)
            expect(validateCapsWithA11y('iPhone 16', { browser_name: 'safari', platform_name: 'ios', os_version: '18' })).toEqual(true)
            expect(validateCapsWithA11y('Google Pixel 7', { browser_name: 'chrome', platform_name: 'android', platform_version: '13.0' })).toEqual(true)
        })

        it('adds no-op accessibility commands without replacing existing ones', async () => {
            const summary = vi.fn()
            const browser: any = { getAccessibilityResultsSummary: summary }
            utils.addNoopAccessibilityCommands(browser)
            expect(browser.getAccessibilityResultsSummary).toBe(summary)
            expect(await browser.getAccessibilityResults()).toEqual([])
            expect(await browser.performScan()).toBeUndefined()
            await browser.startA11yScanning()
            await browser.stopA11yScanning()
        })

        it('reads the requested mobile platform from a capability', async () => {
            expect(utils.getRequestedMobileA11yPlatform({ browserName: 'chrome', 'bstack:options': { os: 'Windows' } })).toBeUndefined()
            expect(utils.getRequestedMobileA11yPlatform({ browserName: 'safari', 'bstack:options': { deviceName: 'iPhone 15', osVersion: '17' } })?.supported).toEqual(false)
            expect(utils.getRequestedMobileA11yPlatform({ 'bstack:options': { deviceName: 'iPhone 17', osVersion: '26' } })?.supported).toEqual(true)
            expect(utils.getRequestedMobileA11yPlatform({ browserName: 'safari', 'bstack:options': { deviceName: 'iPad Pro 13 2024' } })?.supported).toEqual(false)
            expect(utils.getRequestedMobileA11yPlatform({ platformName: 'android', 'appium:deviceName': 'Google Pixel 8', 'appium:platformVersion': '14.0' })?.supported).toEqual(true)
            expect(utils.getRequestedMobileA11yPlatform({ browserName: 'samsung', 'bstack:options': { deviceName: 'Samsung Galaxy S23' } })?.supported).toEqual(false)
            expect(utils.getRequestedMobileA11yPlatform({ browserName: 'safari', 'bstack:options': { device: 'iPhone 15', osVersion: '17' } })?.supported).toEqual(false)
        })

        it('reads the iOS major from any version string and allows 18 and later', async () => {
            expect(utils.isMobileA11yPlatformPair('ios', 'safari', 'iPhone 15', 'iOS 17')).toEqual(false)
            expect(utils.isMobileA11yPlatformPair('ios', 'safari', 'iPhone 15', 17)).toEqual(false)
            expect(utils.isMobileA11yPlatformPair('ios', 'safari', 'iPhone 16', '18.0')).toEqual(true)
            expect(utils.isMobileA11yPlatformPair('ios', 'safari', 'iPhone 17', 'iOS 26.1')).toEqual(true)
            expect(utils.isMobileA11yPlatformPair('ios', 'safari', 'iPhone 17', 26)).toEqual(true)
            // not sent at all: allowed, as in the Node SDK
            expect(utils.isMobileA11yPlatformPair('ios', 'safari', 'iPhone 17', '')).toEqual(true)
            expect(utils.isMobileA11yPlatformPair('ios', 'safari', 'iPhone 17', 'latest')).toEqual(true)
        })

        it('leaves the test run uuid out of a global-hook scan', async () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            process.env.TEST_ANALYTICS_ID = 'test-run-uuid'
            expect(validateCapsWithA11y('Google Pixel 7', { browser_name: 'chrome', platform_name: 'android' })).toEqual(true)
            expect(utils.getMobileA11yScriptArgs(true)).toEqual({ is_mobile_session: true, thTestRunUuid: undefined })
            expect(utils.getMobileA11yScriptArgs(false)).toEqual({ is_mobile_session: true, thTestRunUuid: 'test-run-uuid' })
        })

        it('matches the Node SDK platform pairs', async () => {
            expect(utils.isMobileA11yPlatformPair('android', 'chromium')).toEqual(true)
            expect(utils.isMobileA11yPlatformPair('ios', 'playwright-webkit', 'iPhone 17', '26')).toEqual(true)
            expect(utils.isMobileA11yPlatformPair('ios', 'iphone', 'iPhone 17')).toEqual(true)
            expect(utils.isMobileA11yPlatformPair('ios', 'safari', 'iPhone 14', '16')).toEqual(false)
            expect(utils.isMobileA11yPlatformPair('ios', 'chrome', 'iPhone 17', '26')).toEqual(false)
        })

        it('passes the mobile args to the scan, results and summary scripts', async () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            process.env.TEST_ANALYTICS_ID = 'test-run-uuid'
            process.env.BSTACK_A11Y_JWT = 'abc'
            const spies = [
                vi.spyOn(AccessibilityScripts, 'performScan', 'get').mockReturnValue('scanScript'),
                vi.spyOn(AccessibilityScripts, 'getResults', 'get').mockReturnValue('resultsScript'),
                vi.spyOn(AccessibilityScripts, 'getResultsSummary', 'get').mockReturnValue('summaryScript')
            ]
            try {
                const browser = { isIOS: true, execute: vi.fn().mockResolvedValue({}), executeAsyncScript: vi.fn().mockResolvedValue({}) } as unknown as WebdriverIO.Browser
                const mobileArgs = { is_mobile_session: true, thTestRunUuid: 'test-run-uuid' }
                validateCapsWithA11y('iPhone 17', { browser_name: 'safari', platform_name: 'ios' })

                await utils.performA11yScan(false, browser, true, true, 'click')
                await utils.getA11yResults(false, browser, true, true)
                await utils.getA11yResultsSummary(false, browser, true, true)

                expect(browser.execute).not.toHaveBeenCalled()
                expect(browser.executeAsyncScript).toHaveBeenCalledWith('scanScript', [{ method: 'click', ...mobileArgs }])
                expect(browser.executeAsyncScript).toHaveBeenCalledWith('resultsScript', [mobileArgs])
                expect(browser.executeAsyncScript).toHaveBeenCalledWith('summaryScript', [mobileArgs])
            } finally {
                spies.forEach((spy) => spy.mockRestore())
                delete process.env.BSTACK_A11Y_JWT
            }
        })

        it('logs a rejected save only for a mobile session', async () => {
            const errorSpy = vi.spyOn(log, 'error')
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            validateCapsWithA11y('iPhone 17', { browser_name: 'safari', platform_name: 'ios' })
            utils.logRejectedMobileSave({ success: false, msg: 'No intermediate results' })
            expect(errorSpy).toHaveBeenCalledTimes(1)
            expect(errorSpy.mock.calls[0][0]).toContain('No intermediate results')
            utils.logRejectedMobileSave({ success: true })
            utils.logRejectedMobileSave(undefined)
            validateCapsWithA11y(undefined, { browser_name: 'chrome' })
            utils.logRejectedMobileSave({ success: false, msg: 'desktop' })
            expect(errorSpy).toHaveBeenCalledTimes(1)
            errorSpy.mockRestore()
        })

        it('allows Safari on iPhone, and never on iPad', async () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            expect(validateCapsWithA11y('iPhone 17', { browser_name: 'safari', platform_name: 'ios' })).toEqual(true)
            expect(validateCapsWithA11y('iPhone 17', { browser_name: 'safari' })).toEqual(true)
            expect(validateCapsWithA11y('iPad Pro 13 2024', { browser_name: 'safari', platform_name: 'ios' })).toEqual(false)
        })

        it('sets the backend scanner timeout as the script timeout only for a mobile session', async () => {
            const browser = { setTimeout: vi.fn(), getTimeouts: vi.fn().mockResolvedValue({ script: 0 }) } as unknown as WebdriverIO.Browser
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            validateCapsWithA11y('iPhone 17', { browser_name: 'safari', platform_name: 'ios' })
            await utils.setMobileA11yScriptTimeout(browser)
            expect(browser.setTimeout).toHaveBeenCalledWith({ script: 30000 })
            process.env.BSTACK_A11Y_SCANNER_PROCESSING_TIMEOUT = '45'
            await utils.setMobileA11yScriptTimeout(browser)
            expect(browser.setTimeout).toHaveBeenLastCalledWith({ script: 45000 })
            delete process.env.BSTACK_A11Y_SCANNER_PROCESSING_TIMEOUT
            vi.mocked(browser.setTimeout).mockClear()
            validateCapsWithA11y(undefined, { browser_name: 'chrome' })
            await utils.setMobileA11yScriptTimeout(browser)
            expect(browser.setTimeout).not.toHaveBeenCalled()
        })

        it('keeps a higher user script timeout and still sets one when it cannot be read', async () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            validateCapsWithA11y('iPhone 17', { browser_name: 'safari', platform_name: 'ios' })
            const higher = { setTimeout: vi.fn(), getTimeouts: vi.fn().mockResolvedValue({ script: 120000 }) } as unknown as WebdriverIO.Browser
            await utils.setMobileA11yScriptTimeout(higher)
            expect(higher.setTimeout).not.toHaveBeenCalled()
            const unreadable = { setTimeout: vi.fn(), getTimeouts: vi.fn().mockRejectedValue(new Error('unsupported')) } as unknown as WebdriverIO.Browser
            await utils.setMobileA11yScriptTimeout(unreadable)
            expect(unreadable.setTimeout).toHaveBeenCalledWith({ script: 30000 })
        })

        it('clears the mobile script args for a desktop session', async () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            validateCapsWithA11y('Google Pixel 7', { browser_name: 'chrome', platform_name: 'android' })
            expect(validateCapsWithA11y(undefined, { browser_name: 'chrome' })).toEqual(true)
            expect(utils.getMobileA11yScriptArgs()).toEqual({})
            expect(utils.getMobileResultsArg()).toBeUndefined()
        })
    })

    it('returns false if browser is not chrome, edge or safari', async () => {
        const platformMeta = {
            'browser_name': 'firefox'
        }

        expect(validateCapsWithA11y(undefined, platformMeta)).toEqual(false)
        expect(logInfoMock.mock.calls[0][0])
            .toContain('Accessibility Automation will run only on Chrome, Edge and Safari browsers.')
    })

    it('returns true for desktop Safari 18.4 or greater, and false below 18.4', async () => {
        expect(validateCapsWithA11y(undefined, { browser_name: 'safari' })).toEqual(true)
        expect(validateCapsWithA11y(undefined, { browser_name: 'Safari', browser_version: 'latest' })).toEqual(true)
        expect(validateCapsWithA11y(undefined, { browser_name: 'safari', browser_version: '26.0' })).toEqual(true)
        expect(validateCapsWithA11y(undefined, { browser_name: 'safari', browser_version: '18.4' })).toEqual(true)
        expect(validateCapsWithA11y(undefined, { browser_name: 'safari', browser_version: '18.3' })).toEqual(false)
        expect(logInfoMock.mock.calls[0][0]).toContain('Safari browser version 18.4 or greater')
        expect(validateCapsWithA11y(undefined, { browser_name: 'safari', browser_version: '17' })).toEqual(false)
        expect(utils.getMobileA11yScriptArgs()).toEqual({})
    })

    it('returns true for Edge 100 or greater, and false below 100 or in legacy headless mode', async () => {
        expect(validateCapsWithA11y(undefined, { browser_name: 'MicrosoftEdge', browser_version: '100' })).toEqual(true)
        expect(validateCapsWithA11y(undefined, { browser_name: 'edge', browser_version: 'latest' })).toEqual(true)
        expect(validateCapsWithA11y(undefined, { browser_name: 'msedge', browser_version: '99' })).toEqual(false)
        expect(logInfoMock.mock.calls[0][0]).toContain('Edge browser version 100 or greater')
        expect(validateCapsWithA11y(undefined, { browser_name: 'MicrosoftEdge' }, { args: ['--headless'] })).toEqual(false)
    })

    it('returns false if browser version is lesser than 94', async () => {
        const platformMeta = {
            'browser_name': 'chrome',
            'browser_version': '90'
        }

        expect(validateCapsWithA11y(undefined, platformMeta)).toEqual(false)
        expect(logInfoMock.mock.calls[0][0])
            .toContain('Accessibility Automation will run only on Chrome browser version greater than 94.')
    })

    it('returns false if browser version is lesser than 94', async () => {
        const platformMeta = {
            'browser_name': 'chrome',
            'browser_version': 'latest'
        }
        const chromeOptions = {
            args: ['--headless']
        }

        expect(validateCapsWithA11y(undefined, platformMeta, chromeOptions)).toEqual(false)
        expect(logInfoMock.mock.calls[0][0])
            .toContain('Accessibility Automation will not run on legacy headless mode. Switch to new headless mode or avoid using headless mode.')
    })

    it('returns true if validation done', async () => {
        const platformMeta = {
            'browser_name': 'chrome',
            'browser_version': 'latest'
        }
        const chromeOptions = {}

        expect(validateCapsWithA11y(undefined, platformMeta, chromeOptions)).toEqual(true)
    })
})

describe('validateCapsWithNonBstackA11y', () => {
    let logInfoMock: any
    beforeEach(() => {
        logInfoMock = vi.spyOn(log, 'warn')
    })

    it('returns false if browser is not chrome', async () => {

        const browserName = 'safari'
        const browserVersion = 'latest'

        expect(validateCapsWithNonBstackA11y(browserName, browserVersion)).toEqual(false)
        expect(logInfoMock.mock.calls[0][0])
            .toContain('Accessibility Automation will run only on Chrome browsers.')
    })

    it('returns false if browser version is lesser than 100', async () => {

        const browserName = 'chrome'
        const browserVersion = '98'

        expect(validateCapsWithNonBstackA11y(browserName, browserVersion)).toEqual(false)
        expect(logInfoMock.mock.calls[0][0])
            .toContain('Accessibility Automation will run only on Chrome browser version greater than 100.')
    })

    it('returns true if validation done', async () => {
        const browserName = 'chrome'
        const browserVersion = 'latest'

        expect(validateCapsWithNonBstackA11y(browserName, browserVersion)).toEqual(true)
    })

})

describe('shouldScanTestForAccessibility', () => {
    const cucumberWorldObj = {
        pickle: {
            tags: [
                {
                    name: 'someTag'
                }
            ]
        }
    }
    it('returns true if full test name contains includeTags', async () => {
        expect(shouldScanTestForAccessibility('suite title', 'test title', { includeTagsInTestingScope: 'title' })).toEqual(true)
    })

    it('returns false if full test name contains excludeTags', async () => {
        expect(shouldScanTestForAccessibility('suite title', 'test title', { excludeTagsInTestingScope: 'title' })).toEqual(true)
    })

    it('returns true if cucumber tags contain includeTags', async () => {
        expect(shouldScanTestForAccessibility('suite title', 'test title', { includeTagsInTestingScope: 'someTag' }, cucumberWorldObj, true )).toEqual(true)
    })

    it('returns false if cucumber tags contain excludeTags', async () => {
        expect(shouldScanTestForAccessibility('suite title', 'test title', { excludeTagsInTestingScope: 'someTag' }, cucumberWorldObj, true)).toEqual(true)
    })
})

describe('isAccessibilityAutomationSession', () => {
    it('returns true if accessibility is true and ally token is present', async () => {
        process.env.BSTACK_A11Y_JWT = 'someToken'
        expect(isAccessibilityAutomationSession(true)).toEqual(true)
    })

    it('returns true if accessibility is true and ally token is present', async () => {
        process.env.BSTACK_A11Y_JWT = ''
        expect(isAccessibilityAutomationSession(true)).toEqual(false)
    })
})

describe('isAppAccessibilityAutomationSession', () => {
    it('returns true if accessibility and app automate are true and app ally token is present', async () => {
        process.env.BSTACK_A11Y_JWT = 'someToken'
        expect(isAppAccessibilityAutomationSession(true, true)).toEqual(true)
    })

    it('returns true if accessibility and app automate are true and app ally token is present', async () => {
        process.env.BSTACK_A11Y_JWT = ''
        expect(isAppAccessibilityAutomationSession(true, true)).toEqual(false)
    })
})

describe('getA11yResults', () => {
    const browser = {
        sessionId: 'session123',
        config: {},
        capabilities: {
            device: '',
            os: 'OS X',
            os_version: 'Catalina',
            browserName: 'chrome'
        },
        instances: ['browserA', 'browserB'],
        isMultiRemote: false,
        browserA: {
            sessionId: 'session456',
            capabilities: { 'bstack:options': {
                device: '',
                os: 'Windows',
                osVersion: 10,
                browserName: 'chrome'
            } }
        },
        getInstance: vi.fn().mockImplementation((browserName: string) => browser[browserName]),
        browserB: {},
        execute: vi.fn(),
        executeAsync: vi.fn(),
        on: vi.fn(),
    } as unknown as WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser

    it('return success object if ally token defined and no error in response data', async () => {
        vi.spyOn(utils, 'isAccessibilityAutomationSession').mockReturnValue(false)
        const result: any = await utils.getA11yResults((browser as WebdriverIO.Browser), true, false)
        expect(result).toEqual([])
    })

    it('should call executeAccessibilityScript if bstack and accessibility session are enabled', async () => {
        process.env.BSTACK_A11Y_JWT = 'abc'
        vi.spyOn(utils, 'isAccessibilityAutomationSession').mockReturnValue(true)
        const executeAccessibilityScriptSpy = vi
            .spyOn(utils, 'executeAccessibilityScript')
            .mockResolvedValue(undefined)
        vi.spyOn(AccessibilityScripts, 'getResults', 'get').mockReturnValue('mocked_results_script')
        const results = await utils.getA11yResults(false, browser as WebdriverIO.Browser, true, true)
        expect(results).toEqual(undefined)
        executeAccessibilityScriptSpy.mockRestore()
        delete process.env.BSTACK_A11Y_JWT
    })
})

describe('getA11yResultsSummary', () => {
    const browser = {
        sessionId: 'session123',
        config: {},
        capabilities: {
            device: '',
            os: 'OS X',
            os_version: 'Catalina',
            browserName: 'chrome'
        },
        instances: ['browserA', 'browserB'],
        isMultiRemote: false,
        browserA: {
            sessionId: 'session456',
            capabilities: { 'bstack:options': {
                device: '',
                os: 'Windows',
                osVersion: 10,
                browserName: 'chrome'
            } }
        },
        getInstance: vi.fn().mockImplementation((browserName: string) => browser[browserName]),
        browserB: {},
        execute: vi.fn(),
        executeAsync: vi.fn(),
        on: vi.fn(),
    } as unknown as WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser

    it('return success object if ally token defined and no error in response data', async () => {
        vi.spyOn(utils, 'isAccessibilityAutomationSession').mockReturnValue(false)
        const result: any = await utils.getA11yResultsSummary((browser as WebdriverIO.Browser), true, false)
        expect(result).toEqual({})
    })

    it('returns results object for an accessibility session', async () => {
        process.env.BSTACK_A11Y_JWT = 'abc'
        AccessibilityScripts.getResultsSummary = 'mockScript'
        vi.spyOn(utils, 'isAccessibilityAutomationSession').mockReturnValue(true)
        vi
            .spyOn(utils, 'executeAccessibilityScript')
            .mockResolvedValue({ })
        const result = await utils.getA11yResultsSummary(false, {} as WebdriverIO.Browser, true, true)
        delete process.env.BSTACK_A11Y_JWT
        expect(result).toEqual({ })
    })
})

describe('isTrue', () => {
    it('returns true if value is `true`', async () => {
        expect(isTrue('true')).toEqual(true)
    })

    it('returns false if value is `false`', async () => {
        expect(isTrue('false')).toEqual(false)
    })

    it('returns false if value is undefined', async () => {
        expect(isTrue(undefined)).toEqual(false)
    })
})

describe('getBrowserStackUser', function () {
    afterEach(() => {
        delete process.env.BROWSERSTACK_USERNAME
    })

    it('should return userName from config if not present as env variable', function () {
        expect(utils.getBrowserStackUser({
            user: 'config_user_name',
            key: 'config_user_key',
            capabilities: {}
        })).toEqual('config_user_name')
    })

    it('should return userName if present as env variable', function () {
        process.env.BROWSERSTACK_USERNAME = 'user_name'
        expect(utils.getBrowserStackUser({
            user: 'config_user_name',
            key: 'config_user_key',
            capabilities: {}
        })).toEqual('user_name')
    })

})

describe('getBrowserStackKey', function () {
    afterEach(() => {
        delete process.env.BROWSERSTACK_ACCESS_KEY
    })

    it('should return accessKey from config if not present as env variable', function () {
        expect(utils.getBrowserStackKey({
            user: 'config_user_name',
            key: 'config_user_key',
            capabilities: {}
        })).toEqual('config_user_key')
    })

    it('should return accessKey if present as env variable', function () {
        process.env.BROWSERSTACK_ACCESS_KEY = 'user_key'
        expect(utils.getBrowserStackKey({
            user: 'config_user_name',
            key: 'config_user_key',
            capabilities: {}
        })).toEqual('user_key')
    })
})

describe('frameworkSupportsHook', function () {
    describe('mocha', function () {
        it('should return true for beforeHook', function () {
            expect(frameworkSupportsHook('before', 'mocha')).toBe(true)
        })
    })

    describe('cucumber', function () {
        it('should return true for cucumber', function () {
            expect(frameworkSupportsHook('before', 'cucumber')).toBe(true)
        })
    })

    it('should return false for any other framework', function () {
        expect(frameworkSupportsHook('before', 'jasmine')).toBe(false)
    })
})

describe('uploadLogs', function () {
    let tempLogFile: string
    let originalLogFilePath: string
    let endSpy: ReturnType<typeof vi.spyOn>

    beforeAll(() => {
        tempLogFile = path.join(os.tmpdir(), 'test-logs.txt')
        // Store original log file path
        originalLogFilePath = bstackLogger.BStackLogger.logFilePath
        bstackLogger.BStackLogger.logFilePath = tempLogFile
    })

    beforeEach(async () => {
        // uploadLogs's cleanup unlinks the copied file from tmpdir; that path
        // is the same as tempLogFile, so re-create it before every test.
        await fs.writeFile(tempLogFile, 'mock log content')
        vi.mocked(fetch).mockClear()
        vi.mocked(fetch).mockResolvedValue(Response.json({ status: 'success', message: 'Logs uploaded Successfully' }))
        endSpy = vi.spyOn(PerformanceTester, 'end')
    })

    afterEach(() => {
        endSpy.mockRestore()
    })

    it('should return if user is undefined', async function () {
        await uploadLogs(undefined, 'some_key', 'some_uuid')
        expect(fetch).not.toHaveBeenCalled()
        expect(endSpy).toHaveBeenCalledWith(
            PERFORMANCE_SDK_EVENTS.EVENTS.SDK_UPLOAD_LOGS,
            false,
            'skipped: missing_credentials'
        )
    })

    it('should return if key is undefined', async function () {
        await uploadLogs('some_user', undefined, 'some_uuid')
        expect(fetch).not.toHaveBeenCalled()
        expect(endSpy).toHaveBeenCalledWith(
            PERFORMANCE_SDK_EVENTS.EVENTS.SDK_UPLOAD_LOGS,
            false,
            'skipped: missing_credentials'
        )
    })

    it('should upload the logs', async function () {
        await uploadLogs('some_user', 'some_key', 'some_uuid')
        expect(fetch).toHaveBeenCalled()
        // The suite runs with no resolvable wdio config, so config capture records the soft
        // `config_not_found` warning. `success` staying true is the contract that matters:
        // a missing config must never read as a failed log upload.
        expect(endSpy).toHaveBeenCalledWith(
            PERFORMANCE_SDK_EVENTS.EVENTS.SDK_UPLOAD_LOGS,
            true,
            'config_capture: config_not_found'
        )
    })

    it('should send FormData with a Blob (native, not formdata-node)', async function () {
        await uploadLogs('some_user', 'some_key', 'some_uuid')
        expect(fetch).toHaveBeenCalled()
        // The body passed to fetch should be a FormData with a `data` field containing
        // a Blob/File so undici (native fetch) recognizes it as a file part. Sending
        // formdata-node's FormData here causes undici to serialize the file as a
        // string field and the server returns "File not attached".
        const fetchCall = vi.mocked(fetch).mock.calls[0]
        const opts: any = fetchCall[1]
        expect(opts.body).toBeInstanceOf(FormData)
        const dataField = (opts.body as FormData).get('data')
        // In Node 18+, FormData.get for a file-like part returns a File/Blob.
        // Either type is acceptable as long as it's a Blob (File extends Blob).
        expect(dataField).toBeInstanceOf(Blob)
        expect((opts.body as FormData).get('clientBuildUuid')).toBe('some_uuid')
    })

    it('should record upload_status when server rejects with non-success response', async function () {
        vi.mocked(fetch).mockResolvedValueOnce(
            Response.json({ status: 'failed', message: 'File not attached.' })
        )
        await uploadLogs('some_user', 'some_key', 'some_uuid')
        expect(endSpy).toHaveBeenCalledWith(
            PERFORMANCE_SDK_EVENTS.EVENTS.SDK_UPLOAD_LOGS,
            false,
            expect.stringContaining('upload_status: failed')
        )
        // The failure string should also surface the server message for diagnostics
        expect(endSpy.mock.calls[0][2]).toContain('File not attached.')
    })

    it('should record upload_no_response when nodeRequest swallows the error and returns undefined', async function () {
        // nodeRequest returns undefined for the log-upload path on AbortError / network failure;
        // simulate that via a fetch reject — the inner catch in nodeRequest swallows it and returns undefined.
        vi.mocked(fetch).mockRejectedValueOnce(new Error('socket hang up'))
        await uploadLogs('some_user', 'some_key', 'some_uuid')
        expect(endSpy).toHaveBeenCalledWith(
            PERFORMANCE_SDK_EVENTS.EVENTS.SDK_UPLOAD_LOGS,
            false,
            'upload_no_response'
        )
    })

    afterAll(async () => {
        try {
            await fs.unlink(tempLogFile)
        } catch (err) {
            // Ignore if file doesn't exist
        }
        // Restore original log file path
        bstackLogger.BStackLogger.logFilePath = originalLogFilePath
        vi.mocked(fetch).mockClear()
        vi.restoreAllMocks()
    })
})

describe('getFailureObject', function () {
    it('should return parsed failure object for string error', function () {
        const error = 'some error'
        expect(getFailureObject(error)).toEqual({
            failure: [{ backtrace: [''] }],
            failure_reason: 'some error',
            failure_type: 'UnhandledError'
        })
    })

    it('should parse for assertion error', function () {
        const error = new Error('AssertionError: 2 is not equal to 4')
        expect(getFailureObject(error)).toMatchObject({
            failure_reason: 'AssertionError: 2 is not equal to 4',
            failure_type: 'AssertionError'
        })
    })

    it ('should get stacktrace for error object', function () {
        const error = new Error('some error')
        expect(getFailureObject(error)).toMatchObject({
            failure: [{ backtrace: [error.stack.toString()] }]
        })
    })
})

describe('getObservabilityProduct', () => {
    it ('should return app automate', function () {
        expect(getObservabilityProduct(undefined, true)).toEqual('app-automate')
    })
})

describe('isUndefined', () => {
    it ('should return true for empty string', function () {
        expect(isUndefined('')).toEqual(true)
    })
})

describe('processTestReportingResponse (and legacy processTestObservabilityResponse)', () => {
    let response: LaunchResponse, handleErrorForObservabilitySpy
    beforeAll(() => {
        response = {
            jwt: 'abc',
            build_hashed_id: 'abc',
            observability: {
                success: true,
                options: {},
                errors: undefined
            },
            accessibility: {
                success: true,
                options: {
                    status: 'true',
                    commandsToWrap: {
                        scriptsToRun: [],
                        commands: []
                    },
                    scripts: [{
                        name: 'abc',
                        command: 'abc'
                    }],
                    capabilities: [{
                        name: 'abc',
                        value: 'abc'
                    }]
                },
                errors: undefined
            }
        }
    })

    // Legacy tests for backward compatibility
    it ('processTestObservabilityResponse should not log an error (legacy)', function () {
        processTestObservabilityResponse(response)
        expect(process.env[BROWSERSTACK_OBSERVABILITY]).toEqual('true')
    })
    it ('processTestObservabilityResponse should log error if observability success is false (legacy)', function () {
        handleErrorForObservabilitySpy = vi.spyOn(testHubUtils, 'handleErrorForObservability').mockReturnValue({} as any)
        const res = response
        res.observability!.success = false
        processTestObservabilityResponse(res)
        expect(handleErrorForObservabilitySpy).toBeCalled()
    })
    it ('processTestObservabilityResponse should log error if observability field not found (legacy)', function () {
        handleErrorForObservabilitySpy = vi.spyOn(testHubUtils, 'handleErrorForObservability').mockReturnValue({} as any)
        const res = response
        res.observability = undefined
        processTestObservabilityResponse(res)
        expect(handleErrorForObservabilitySpy).toBeCalled()
    })
    afterEach(() => {
        handleErrorForObservabilitySpy?.mockClear()
    })
})

describe('processAccessibilityResponse', () => {
    let response: LaunchResponse, handleErrorForAccessibilitySpy
    let options: BrowserstackConfig & Options.Testrunner
    beforeAll(() => {
        response = {
            jwt: 'abc',
            build_hashed_id: 'abc',
            observability: {
                success: true,
                options: {},
                errors: undefined
            },
            accessibility: {
                success: true,
                options: {
                    status: 'true',
                    commandsToWrap: {
                        scriptsToRun: [],
                        commands: []
                    },
                    scripts: [{
                        name: 'abc',
                        command: 'abc'
                    }],
                    capabilities: [
                        {
                            name: 'accessibilityToken',
                            value: 'abc'
                        },
                        {
                            name: 'scannerVersion',
                            value: 'abc'
                        }
                    ]
                },
                errors: undefined
            }
        }
        options = {}
    })
    it ('processAccessibilityResponse should not log an error', function () {
        const optionsWithAccessibilityTrue = options
        optionsWithAccessibilityTrue.accessibility = true
        processAccessibilityResponse(response, optionsWithAccessibilityTrue)
        expect(process.env[BROWSERSTACK_ACCESSIBILITY]).toEqual('true')
    })
    it ('processAccessibilityResponse should log error if accessibility success is false', function () {
        handleErrorForAccessibilitySpy = vi.spyOn(testHubUtils, 'handleErrorForAccessibility').mockReturnValue({} as any)
        const res = response
        res.accessibility!.success = false
        const optionsWithAccessibilityTrue = options
        optionsWithAccessibilityTrue.accessibility = true
        processAccessibilityResponse(res, optionsWithAccessibilityTrue)
        expect(handleErrorForAccessibilitySpy).toBeCalled()
    })
    it ('processAccessibilityResponse should log error if accessibility field not found', function () {
        handleErrorForAccessibilitySpy = vi.spyOn(testHubUtils, 'handleErrorForAccessibility').mockReturnValue({} as any)
        const res = response
        res.accessibility = undefined
        const optionsWithAccessibilityTrue = options
        optionsWithAccessibilityTrue.accessibility = true
        processAccessibilityResponse(res, optionsWithAccessibilityTrue)
        expect(handleErrorForAccessibilitySpy).toBeCalled()
    })
    it ('processAccessibilityResponse should not log error if accessibility field not found & accessibility not found in options', function () {
        handleErrorForAccessibilitySpy = vi.spyOn(testHubUtils, 'handleErrorForAccessibility').mockReturnValue({} as any)
        const res = response
        res.accessibility = undefined
        const optionsWithAccessibilityNull = options
        optionsWithAccessibilityNull.accessibility = null
        processAccessibilityResponse(res, optionsWithAccessibilityNull)
        expect(handleErrorForAccessibilitySpy).toBeCalledTimes(0)
    })
    describe('mobile group entitlements', () => {
        const ENV_KEYS = ['BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP', 'BSTACK_A11Y_SCANNER_PROCESSING_TIMEOUT']
        const withCaps = (capabilities: Array<{ name: string, value: unknown }>) => ({
            accessibility: { success: true, options: { capabilities, scripts: [], commandsToWrap: { commands: [] } } }
        }) as unknown as LaunchResponse

        beforeEach(() => ENV_KEYS.forEach((k) => delete process.env[k]))
        afterEach(() => ENV_KEYS.forEach((k) => delete process.env[k]))

        it('keeps the inherited mobile flag when the response omits it', () => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            processAccessibilityResponse(withCaps([{ name: 'accessibilityToken', value: 'abc' }]), {} as any)
            expect(process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP).toEqual('true')
        })

        it.each([[true, 'true'], ['true', 'true'], [false, 'false']])('maps mobile flag %s to %s', (value, expected) => {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = 'true'
            processAccessibilityResponse(withCaps([{ name: 'isMobileScanningEnabledForGroup', value }]), {} as any)
            expect(process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP).toEqual(expected)
        })

        it('sets the scanner timeout from the response', () => {
            processAccessibilityResponse(withCaps([{ name: 'scannerProcessingTimeout', value: '45' }]), {} as any)
            expect(process.env.BSTACK_A11Y_SCANNER_PROCESSING_TIMEOUT).toEqual('45')
        })
    })
    afterEach(() => {
        handleErrorForAccessibilitySpy?.mockClear()
    })
})

describe('processLaunchBuildResponse', () => {
    let response: LaunchResponse, observabilitySpy, accessibilitySpy
    beforeAll(() => {
        response = {
            jwt: 'abc',
            build_hashed_id: 'abc',
            observability: {
                success: true,
                options: {},
                errors: undefined
            },
            accessibility: {
                success: true,
                options: {
                    status: 'true',
                    commandsToWrap: {
                        scriptsToRun: [],
                        commands: []
                    },
                    scripts: [{
                        name: 'abc',
                        command: 'abc'
                    }],
                    capabilities: [{
                        name: 'accessibilityToken',
                        value: 'abc'
                    }]
                },
                errors: undefined
            }
        }
    })
    beforeEach(() => {
        observabilitySpy = vi.spyOn(utils, 'processTestObservabilityResponse').mockImplementation(() => {})
        accessibilitySpy = vi.spyOn(utils, 'processAccessibilityResponse').mockImplementation(() => {})
    })
    it ('processTestObservabilityResponse should be called', function () {
        processLaunchBuildResponse(response, { testObservability: true, accessibility: true, capabilities: {} })
        expect(process.env[BROWSERSTACK_OBSERVABILITY]).toEqual('true')
    })
    it ('processAccessibilityResponse should be called', function () {
        processLaunchBuildResponse(response, { testObservability: true, accessibility: true, capabilities: {} })
        expect(process.env[BROWSERSTACK_ACCESSIBILITY]).toEqual('true')
    })
    afterEach(() => {
        observabilitySpy?.mockClear()
        accessibilitySpy?.mockClear()
    })
})

describe('jsonifyAccessibilityArray', () => {
    const array = [{
        name: 'accessibilityToken',
        value: 'abc'
    }]
    it('jsonifyAccessibilityArray', () => {
        expect(jsonifyAccessibilityArray(array, 'name', 'value')).toEqual({ 'accessibilityToken': 'abc' })
    })
})

describe('logPatcher', () => {
    let emitSpy: jest.SpyInstance
    beforeEach(() => {
        emitSpy = vi.spyOn(process, 'emit') as unknown as vi.SpyInstance
    })
    afterEach(() => {
        emitSpy.mockRestore()
    })
    it('logPatcher methods should emit data', () => {
        const BSTestOpsPatcher = new logPatcher({})
        BSTestOpsPatcher.info('abc')
        BSTestOpsPatcher.error('abc')
        BSTestOpsPatcher.warn('abc')
        BSTestOpsPatcher.trace('abc')
        BSTestOpsPatcher.debug('abc')
        BSTestOpsPatcher.log('abc')
        expect(emitSpy).toHaveBeenCalled()
    })
})

describe('formatString', () => {
    it('should replace %s placeholders with provided values in order', () => {
        const template = 'Hello %s, your score is %s'
        const values = ['John', '100']

        expect(formatString(template, ...values)).toBe('Hello John, your score is 100')
    })

    it('should handle null values in array', () => {
        const template = 'Name: %s, Score: %s'
        const values = ['John', null]

        expect(formatString(template, ...values)).toBe('Name: John, Score: ')
    })

    it('should handle null template', () => {
        const template = null
        const values = ['John', '100']

        expect(formatString(template, ...values)).toBe('')
    })

    it('should handle undefined values', () => {
        const template = 'Value: %s'
        const values = [undefined]

        expect(formatString(template, ...values)).toBe('Value: ')
    })

    it('should handle template without placeholders', () => {
        const template = 'Hello World'
        const values = ['John', null]

        expect(formatString(template, ...values)).toBe('Hello World')
    })

    it('should handle empty template string', () => {
        const template = ''
        const values = ['John', null]

        expect(formatString(template, ...values)).toBe('')
    })
})

describe('_getParamsForAppAccessibility', () => {
    const originalEnv = process.env

    beforeEach(() => {
        process.env = {
            TEST_ANALYTICS_ID: 'test-123',
            BROWSERSTACK_TESTHUB_UUID: 'build-456',
            BROWSERSTACK_TESTHUB_JWT: 'jwt-789',
            BSTACK_A11Y_JWT: 'auth-abc'
        }
    })

    afterEach(() => {
        process.env = originalEnv
    })

    it('should return params object with command name when provided', () => {
        const result = _getParamsForAppAccessibility('clickElement')

        expect(result).toEqual({
            thTestRunUuid: 'test-123',
            thBuildUuid: 'build-456',
            thJwtToken: 'jwt-789',
            authHeader: 'auth-abc',
            scanTimestamp: Date.now(),
            method: 'clickElement'
        })
    })

    it('should return params object with undefined method when no command name provided', () => {
        const result = _getParamsForAppAccessibility()

        expect(result).toEqual({
            thTestRunUuid: 'test-123',
            thBuildUuid: 'build-456',
            thJwtToken: 'jwt-789',
            authHeader: 'auth-abc',
            scanTimestamp: Date.now(),
            method: undefined
        })
    })

    it('omits the test run uuid for a global-hook scan, keeping the hook uuid', () => {
        const result = _getParamsForAppAccessibility('click', undefined, 'hook-uuid-1', true)

        expect(result.thTestRunUuid).toBeUndefined()
        expect(result.thHookRunUuid).toBe('hook-uuid-1')
        expect(result.thBuildUuid).toBe('build-456')
    })

    it('sends the test run uuid when the scan is not from a global hook', () => {
        expect(_getParamsForAppAccessibility('click', undefined, null, false).thTestRunUuid).toBe('test-123')
        expect(_getParamsForAppAccessibility('click').thTestRunUuid).toBe('test-123')
    })

    it('should handle missing environment variables', () => {
        process.env = {}

        const result = _getParamsForAppAccessibility('test')

        expect(result).toEqual({
            thTestRunUuid: undefined,
            thBuildUuid: undefined,
            thJwtToken: undefined,
            authHeader: undefined,
            scanTimestamp: Date.now(),
            method: 'test'
        })
    })

    it('should handle partial environment variables', () => {
        process.env = {
            TEST_ANALYTICS_ID: 'test-123',
            BROWSERSTACK_TESTHUB_UUID: 'build-456'
        }

        const result = _getParamsForAppAccessibility('test')

        expect(result).toEqual({
            thTestRunUuid: 'test-123',
            thBuildUuid: 'build-456',
            thJwtToken: undefined,
            authHeader: undefined,
            scanTimestamp: Date.now(),
            method: 'test'
        })
    })
})

describe('performA11yScan', () => {
    let browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser
    let logInfoMock: any

    beforeEach(() => {
        logInfoMock = vi.spyOn(log, 'warn')
    })

    it('should return early if not an Accessibility Automation session', async () => {
        browser = {
            execute: async () => ({ success: true }),
            executeAsync: async () => ({ success: true }),
        } as unknown as WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser

        const result = await performA11yScan(false, browser, true, false)
        expect(result).toBeUndefined()
        expect(logInfoMock.mock.calls[0][0])
            .toContain('Not an Accessibility Automation session, cannot perform Accessibility scan.')
    })

    it('should perform app accessibility scan when isAppAutomate is true', async () => {
        const mockResults = { success: true }

        const mockScanScript = 'scan script with param: %s'
        vi.spyOn(AccessibilityScripts, 'performScan', 'get').mockReturnValue(mockScanScript)

        const browser = {
            execute: vi.fn().mockResolvedValue(mockResults),
            executeAsync: vi.fn().mockResolvedValue(mockResults),
            capabilities: {}
        } as unknown as WebdriverIO.Browser

        process.env.TEST_ANALYTICS_ID = 'test-123'
        process.env.BROWSERSTACK_TESTHUB_UUID = 'build-456'
        process.env.BROWSERSTACK_TESTHUB_JWT = 'jwt-789'
        process.env.BSTACK_A11Y_JWT = 'auth-abc'

        vi.spyOn(utils, 'isAccessibilityAutomationSession').mockReturnValue(true)
        vi.spyOn(utils, 'isAppAccessibilityAutomationSession').mockReturnValue(true)

        const result = await performA11yScan(true, browser, true, true, 'clickElement')

        expect(result).toEqual(mockResults)
        expect(browser.execute).toHaveBeenCalledWith(
            expect.stringContaining('scan script with param:'),
            {}
        )

        delete process.env.TEST_ANALYTICS_ID
        delete process.env.BROWSERSTACK_TESTHUB_UUID
        delete process.env.BROWSERSTACK_TESTHUB_JWT
        delete process.env.BSTACK_A11Y_JWT
    })

    it('should perform web accessibility scan when isAppAutomate is false', async () => {
        const mockResults = { success: true }

        const browser = {
            execute: vi.fn().mockResolvedValue(mockResults),
            executeAsync: vi.fn().mockResolvedValue(mockResults),
            capabilities: {}
        } as unknown as WebdriverIO.Browser

        process.env.TEST_ANALYTICS_ID = 'test-123'
        process.env.BROWSERSTACK_TESTHUB_UUID = 'build-456'
        process.env.BROWSERSTACK_TESTHUB_JWT = 'jwt-789'
        process.env.BSTACK_A11Y_JWT = 'auth-abc'

        vi.spyOn(utils, 'isAccessibilityAutomationSession').mockReturnValue(true)
        vi.spyOn(utils, 'isAppAccessibilityAutomationSession').mockReturnValue(false)
        vi.spyOn(AccessibilityScripts, 'performScan', 'get').mockReturnValue('scan_script_for_web')

        const result = await performA11yScan(false, browser, true, true, 'clickElement')

        expect(result).toEqual(mockResults)
        expect(browser.execute).toHaveBeenCalledWith(
            expect.stringContaining('scan_script_for_web'),
        )
        delete process.env.TEST_ANALYTICS_ID
        delete process.env.BROWSERSTACK_TESTHUB_UUID
        delete process.env.BROWSERSTACK_TESTHUB_JWT
        delete process.env.BSTACK_A11Y_JWT
    })
})

describe('getAppA11yResults', () => {
    let browser: WebdriverIO.Browser
    let logInfoMock: any

    beforeEach(() => {
        logInfoMock = vi.spyOn(log, 'warn')
        const result = {
            data: {
                issues: [{ 'issueName': 'Readable Text Spacing' }],
            },
        }
        vi.mocked(fetch).mockClear()
        vi.mocked(fetch).mockResolvedValue({
            json: async () => (result),
            headers: new Headers(),
            ok: true,
            status: 200,
        } as Response)
        logInfoMock = vi.spyOn(log, 'warn')
    })

    it('should return empty array if not a BrowserStack session', async () => {
        browser = {
            execute: async () => ({ success: true }),
            executeAsync: async () => ({ success: true }),
            capabilities: {}
        } as unknown as WebdriverIO.Browser

        const result = await getAppA11yResults(true, browser, 'testName', false, true)
        expect(result).toEqual([])
    })

    it('should return empty array if not an App Accessibility Automation session', async () => {
        browser = {
            execute: async () => ({ success: true }),
            executeAsync: async () => ({ success: true }),
            capabilities: {}
        } as unknown as WebdriverIO.Browser

        const result = await getAppA11yResults(true, browser, 'testName', true, false)
        expect(result).toEqual([])
        expect(logInfoMock.mock.calls[0][0])
            .toContain('Not an Accessibility Automation session, cannot retrieve Accessibility results summary.')
    })

    it('should return results for valid app accessibility session', async () => {
        const mockResults = [{ 'issueName': 'Readable Text Spacing' }]

        const browser = {
            execute: vi.fn().mockResolvedValue(mockResults),
            executeAsync: vi.fn().mockResolvedValue(mockResults),
            capabilities: {},
        } as unknown as WebdriverIO.Browser

        process.env.BSTACK_A11Y_POLLING_TIMEOUT = '30'
        process.env.TEST_ANALYTICS_ID = 'test-123'
        process.env.BSTACK_A11Y_JWT = 'abc'

        vi.spyOn(utils, 'isAppAccessibilityAutomationSession').mockReturnValue(true)
        vi.spyOn(utils, 'performA11yScan').mockResolvedValue(undefined)

        const result = await getAppA11yResults(true, browser, 'testName', true, true, 'session123')

        expect(result).toEqual(mockResults)

        delete process.env.BSTACK_A11Y_POLLING_TIMEOUT
        delete process.env.TEST_ANALYTICS_ID
        delete process.env.BSTACK_A11Y_JWT
    })

    it('should return empty array if error occurs during fetch', async () => {
        browser = {
            execute: async () => { throw new Error('Test error') },
            executeAsync: async () => ({ success: true }),
            capabilities: {}
        } as unknown as WebdriverIO.Browser

        const result = await getAppA11yResults(true, browser, 'testName', true, true, 'session123')
        expect(result).toEqual([])
    })
})

describe('getAppA11yResultsSummary', () => {
    const browser = {
        sessionId: 'session123',
        config: {},
        capabilities: {
            device: '',
            os: 'OS X',
            os_version: 'Catalina',
            browserName: 'chrome'
        },
        instances: ['browserA', 'browserB'],
        isMultiRemote: false,
        browserA: {
            sessionId: 'session456',
            capabilities: { 'bstack:options': {
                device: '',
                os: 'Windows',
                osVersion: 10,
                browserName: 'chrome'
            } }
        },
        getInstance: vi.fn().mockImplementation((browserName: string) => browser[browserName]),
        browserB: {},
        execute: vi.fn(),
        executeAsync: vi.fn(),
        on: vi.fn(),
    } as unknown as WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser

    it('return success object if ally token defined and no error in response data', async () => {
        vi.spyOn(utils, 'isAccessibilityAutomationSession').mockReturnValue(false)
        const result: any = await utils.getA11yResultsSummary((browser as WebdriverIO.Browser), true, false)
        expect(result).toEqual({})
    })

    it('returns results object for an accessibility session', async () => {
        process.env.BSTACK_A11Y_JWT = 'abc'
        AccessibilityScripts.getResultsSummary = 'mockScript'
        vi.spyOn(utils, 'isAccessibilityAutomationSession').mockReturnValue(true)
        vi
            .spyOn(utils, 'executeAccessibilityScript')
            .mockResolvedValue({ })
        const result = await utils.getA11yResultsSummary(false, {} as WebdriverIO.Browser, true, true)
        delete process.env.BSTACK_A11Y_JWT
        expect(result).toEqual({ })
    })
})

describe('coerceStringBooleans (SDK-3737)', () => {
    it("coerces exact 'true'/'false' strings (any case) to booleans", () => {
        expect(utils.coerceStringBooleans({ autoScanning: 'false' })).toEqual({ autoScanning: false })
        expect(utils.coerceStringBooleans({ autoScanning: 'true', other: 'TRUE' })).toEqual({ autoScanning: true, other: true })
    })
    it('leaves non-boolean strings, real booleans and numbers untouched', () => {
        expect(utils.coerceStringBooleans({ wcagVersion: 'wcag21a', autoScanning: true, n: 5 }))
            .toEqual({ wcagVersion: 'wcag21a', autoScanning: true, n: 5 })
    })
    it('is safe with empty input', () => {
        expect(utils.coerceStringBooleans({})).toEqual({})
    })
})

describe('getTestTags', () => {
    const tagsFor = (title: string, scopes: string[] = []) =>
        utils.getTestTags({ title } as any, scopes)

    it('picks up a tag in the test title', () => {
        expect(tagsFor('logs in @smoke')).toEqual(['@smoke'])
    })

    it('picks up a tag from the describe scope', () => {
        expect(tagsFor('logs in', ['auth @regression'])).toEqual(['@regression'])
    })

    it('merges scope and title tags, deduped', () => {
        expect(tagsFor('logs in @smoke', ['auth @smoke', 'nested @regression']))
            .toEqual(['@smoke', '@regression'])
    })

    it('returns an empty array when nothing is tagged', () => {
        expect(tagsFor('logs in', ['auth'])).toEqual([])
    })

    it('picks up multiple tags from one title', () => {
        expect(tagsFor('logs in @smoke @p1')).toEqual(['@smoke', '@p1'])
    })

    it('keeps hyphens in a tag', () => {
        expect(tagsFor('logs in @smoke-test')).toEqual(['@smoke-test'])
    })

    it('falls back to the Jasmine description when there is no title', () => {
        expect(utils.getTestTags({ description: 'logs in @jasmine' } as any, [])).toEqual(['@jasmine'])
    })

    it('ignores an @ embedded in a larger token', () => {
        expect(tagsFor('sends the invite to user@example.com')).toEqual([])
        expect(tagsFor('installs pkg@1.2.3')).toEqual([])
    })

    it('derives scopes from the mocha hierarchy when none are supplied', () => {
        const test = {
            title: 'logs in @smoke',
            ctx: { test: {} },
            parent: { title: 'auth @regression', parent: { title: '' } }
        }
        expect(utils.getTestTags(test as any)).toEqual(['@regression', '@smoke'])
    })

    it('derives scopes from the jasmine hierarchy when none are supplied', () => {
        const test = { description: 'logs in @smoke', fullName: 'auth @regression logs in @smoke' }
        expect(utils.getTestTags(test as any)).toEqual(['@regression', '@smoke'])
    })
})

describe('overwriteScanCommand', () => {
    const fn = vi.fn()
    const elementProbe = { click: vi.fn() }

    it('registers an element override for a command elements have', () => {
        const browser = { overwriteCommand: vi.fn() } as any
        utils.overwriteScanCommand(browser, 'click', fn, true, elementProbe)
        expect(browser.overwriteCommand).toHaveBeenCalledTimes(1)
        expect(browser.overwriteCommand).toHaveBeenCalledWith('click', fn, { attachToElement: true })
    })

    it('throws without registering an element override for a command elements lack', () => {
        const browser = { overwriteCommand: vi.fn() } as any
        expect(() => utils.overwriteScanCommand(browser, 'touchAction', fn, true, elementProbe)).toThrow('no command to be overwritten: touchAction')
        expect(browser.overwriteCommand).not.toHaveBeenCalled()
    })

    it('registers no element override when there is no element to check against', () => {
        const browser = { overwriteCommand: vi.fn() } as any
        expect(() => utils.overwriteScanCommand(browser, 'click', fn, true)).toThrow('no command to be overwritten: click')
        expect(browser.overwriteCommand).not.toHaveBeenCalled()
    })

    it('passes a non-element override through', () => {
        const browser = { overwriteCommand: vi.fn() } as any
        utils.overwriteScanCommand(browser, 'touchAction', fn, false)
        expect(browser.overwriteCommand).toHaveBeenCalledWith('touchAction', fn, { attachToElement: false })
    })
})

describe('getElementCommandProbe', () => {
    const ref = { 'element-6066-11e4-a52e-4f735466cecf': 'bstack-command-probe' }

    it('builds an element from a local reference', async () => {
        const probe = { click: vi.fn() }
        const browser = { isMultiRemote: false, $: vi.fn().mockResolvedValue(probe) } as any
        expect(await utils.getElementCommandProbe(browser)).toBe(probe)
        expect(browser.$).toHaveBeenCalledWith(ref)
    })

    it('uses the first instance of a multiremote browser', async () => {
        const probe = { click: vi.fn() }
        const instance = { $: vi.fn().mockResolvedValue(probe) }
        const browser = { isMultiRemote: true, instances: ['a', 'b'], getInstance: vi.fn().mockReturnValue(instance) } as any
        expect(await utils.getElementCommandProbe(browser)).toBe(probe)
        expect(browser.getInstance).toHaveBeenCalledWith('a')
    })

    it('returns undefined when the element cannot be built', async () => {
        const browser = { isMultiRemote: false, $: vi.fn().mockRejectedValue(new Error('boom')) } as any
        expect(await utils.getElementCommandProbe(browser)).toBeUndefined()
    })
})

describe('executeAccessibilityScript', () => {
    beforeEach(() => {
        vi.restoreAllMocks()
    })

    it('sends the script through the async endpoint on iOS', async () => {
        const browser = { isIOS: true, execute: vi.fn(), executeAsyncScript: vi.fn().mockResolvedValue({ success: true }) }
        const result = await utils.executeAccessibilityScript(browser, 'arguments[1]({ success: true })', { method: 'click' })
        expect(result).toEqual({ success: true })
        expect(browser.executeAsyncScript).toHaveBeenCalledWith('arguments[1]({ success: true })', [{ method: 'click' }])
        expect(browser.execute).not.toHaveBeenCalled()
    })

    it('passes no arguments on iOS when none are given', async () => {
        const browser = { isIOS: true, execute: vi.fn(), executeAsyncScript: vi.fn() }
        await utils.executeAccessibilityScript(browser, 'arguments[0]()')
        expect(browser.executeAsyncScript).toHaveBeenCalledWith('arguments[0]()', [])
    })

    it('wraps the script in a Promise for execute elsewhere', async () => {
        const browser = { isIOS: false, execute: vi.fn().mockResolvedValue({ success: true }), executeAsyncScript: vi.fn() }
        await utils.executeAccessibilityScript(browser, 'arguments[1]({})', { method: 'click' })
        expect(browser.executeAsyncScript).not.toHaveBeenCalled()
        expect(browser.execute.mock.calls[0][0]).toContain('bstackSdkArgs[1]({})')
        expect(browser.execute.mock.calls[0][0]).toContain('{"method":"click"}')
    })
})
