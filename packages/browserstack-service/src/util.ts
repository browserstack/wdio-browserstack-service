import { hostname, platform, type, version, arch, tmpdir } from 'node:os'
import crypto from 'node:crypto'
import fs from 'node:fs'
import zlib from 'node:zlib'
import { format, promisify } from 'node:util'
import path from 'node:path'
import util from 'node:util'

import type { Capabilities, Frameworks, Options } from '@wdio/types'
import type { BeforeCommandArgs, AfterCommandArgs } from '@wdio/reporter'
import { ELEMENT_KEY } from 'webdriver'

import type { GitRepoInfo } from 'git-repo-info'
import gitRepoInfo from 'git-repo-info'
import gitconfig from 'gitconfiglocal'
import type { ColorName } from 'chalk'
import { performance } from 'node:perf_hooks'
import logPatcher from './logPatcher.js'
import PerformanceTester from './instrumentation/performance/performance-tester.js'
import * as PERFORMANCE_SDK_EVENTS from './instrumentation/performance/constants.js'
import { logBuildError, handleErrorForObservability, handleErrorForAccessibility, getProductMapForBuildStartCall } from './testHub/utils.js'
import type BrowserStackConfig from './config.js'
import { OrchestrationUtils } from './testorchestration/testorcherstrationutils.js'
import type { Errors } from './testHub/utils.js'
import type { UserConfig, UploadType, BrowserstackConfig, BrowserstackOptions, LaunchResponse } from './types.js'
import type { ITestCaseHookParameter } from './cucumber-types.js'
import {
    BROWSER_DESCRIPTION,
    UPLOAD_LOGS_ENDPOINT,
    consoleHolder,
    TESTOPS_BUILD_COMPLETED_ENV,
    BROWSERSTACK_TESTHUB_JWT,
    BROWSERSTACK_OBSERVABILITY,
    BROWSERSTACK_ACCESSIBILITY,
    BROWSERSTACK_LTS,
    BROWSERSTACK_LTS_SESSION_ID,
    TESTOPS_SCREENSHOT_ENV,
    BROWSERSTACK_TESTHUB_UUID,
    BROWSERSTACK_KILL_SIGNAL,
    PERF_MEASUREMENT_ENV,
    RERUN_ENV,
    BROWSERSTACK_TEST_PLAN_ID,
    MAX_GIT_META_DATA_SIZE_IN_BYTES,
    GIT_META_DATA_TRUNCATED,
    APP_ALLY_ISSUES_SUMMARY_ENDPOINT,
    APP_ALLY_ISSUES_ENDPOINT,
    CLI_DEBUG_LOGS_FILE,
    WDIO_NAMING_PREFIX,
    STOP_BUILD_MAX_ATTEMPTS,
    STOP_BUILD_ATTEMPT_TIMEOUT_MS,
    STOP_BUILD_TOTAL_BUDGET_MS,
    STOP_BUILD_BACKOFF_BASE_MS
} from './constants.js'
import CrashReporter from './crash-reporter.js'
import { BStackLogger } from './bstackLogger.js'
import { collectConfigFilesForUpload, dedupeEntryName, findPackageJsonForUpload, isAutoCaptureLogsDisabled, redactSensitiveContent, relativeDirToCwd } from './configCapture.js'
import UsageStats from './testOps/usageStats.js'
import TestOpsConfig from './testOps/testOpsConfig.js'
import type { StartBinSessionResponse } from './grpc/index.js'
import APIUtils from './cli/apiUtils.js'
import { create } from 'tar'

import AccessibilityScripts from './scripts/accessibility-scripts.js'

import { _fetch as fetch } from './fetchWrapper.js'

const pGitconfig = promisify(gitconfig)

export type GitMetaData = {
    name: string;
    sha: string;
    short_sha: string;
    branch: string;
    tag: string | null;
    committer: string;
    committer_date: string;
    author: string;
    author_date: string;
    commit_message: string;
    root: string;
    common_git_dir: string;
    worktree_git_dir: string;
    last_tag: string | null;
    commits_since_last_tag: number;
    remotes: Array<{ name: string; url: string }>;
}

export const DEFAULT_REQUEST_CONFIG = {
    headers: {
        'Content-Type': 'application/json',
        'X-BSTACK-OBS': 'true'
    },
}

export const COLORS: Record<string, ColorName> = {
    error: 'red',
    warn: 'yellow',
    info: 'cyanBright',
    debug: 'green',
    trace: 'cyan',
    progress: 'magenta'
}

/**
 * get browser description for Browserstack service
 * @param cap browser capablities
 */
export function getBrowserDescription(cap: WebdriverIO.Capabilities) {
    cap = cap || {}
    if (cap['bstack:options']) {
        cap = { ...cap, ...cap['bstack:options'] } as WebdriverIO.Capabilities
    }

    /**
     * These keys describe the browser the test was run on
     */
    return BROWSER_DESCRIPTION
        .map((k) => (cap)[k as keyof typeof cap])
        .filter(Boolean)
        .join(' ')
}

/**
 * get correct browser capabilities object in both multiremote and normal setups
 * @param browser browser object
 * @param caps browser capbilities object. In case of multiremote, the object itself should have a property named 'capabilities'
 * @param browserName browser name in case of multiremote
 */
export function getBrowserCapabilities(browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser, caps?: Capabilities.ResolvedTestrunnerCapabilities, browserName?: string) {
    if (!browser.isMultiRemote) {
        return { ...browser.capabilities, ...caps } as WebdriverIO.Capabilities
    }

    const multiCaps = caps as Capabilities.RequestedMultiRemoteCapabilities
    const globalCap = browserName && browser.getInstance(browserName) ? browser.getInstance(browserName).capabilities : {}
    const cap = browserName && multiCaps[browserName] ? multiCaps[browserName].capabilities : {}
    return { ...globalCap, ...cap } as WebdriverIO.Capabilities
}

/**
 * check for browserstack W3C capabilities. Does not support legacy capabilities
 * @param cap browser capabilities
 */
export function isBrowserstackCapability(cap?: WebdriverIO.Capabilities) {
    return Boolean(
        cap &&
            cap['bstack:options'] &&
            // return false if the only cap in bstack:options is wdioService,
            // as that is added by the service and not present in user passed caps
            !(
                Object.keys(cap['bstack:options']).length === 1 &&
                cap['bstack:options'].wdioService
            )
    )
}

export function getParentSuiteName(fullTitle: string, testSuiteTitle: string): string {
    const fullTitleWords = fullTitle.split(' ')
    const testSuiteTitleWords = testSuiteTitle.split(' ')
    const shortestLength = Math.min(fullTitleWords.length, testSuiteTitleWords.length)
    let c = 0
    let parentSuiteName = ''
    while (c < shortestLength && fullTitleWords[c] === testSuiteTitleWords[c]) {
        parentSuiteName += fullTitleWords[c++] + ' '
    }
    return parentSuiteName.trim()
}

function processError(error: Error, fn: Function, args: unknown[]) {
    BStackLogger.error(`Error in executing ${fn.name} with args ${args}: ${error}`)
    let argsString: string
    try {
        argsString = JSON.stringify(args)
    } catch {
        argsString = util.inspect(args, { depth: 2 })
    }
    CrashReporter.uploadCrashReport(`Error in executing ${fn.name} with args ${argsString} : ${error}`, error && error.stack || 'unknown error')
}

export function o11yErrorHandler(fn: Function) {
    return function (...args: unknown[]) {
        try {
            let functionToHandle = fn
            if (process.env[PERF_MEASUREMENT_ENV]) {
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                functionToHandle = performance.timerify(functionToHandle as any)
            }
            const result = functionToHandle(...args)
            if (result instanceof Promise) {
                return result.catch(error => processError(error, fn, args))
            }
            return result
        } catch (error) {
            processError(error as Error, fn, args)
        }
    }
}

export function errorHandler(fn: Function) {
    return function (...args: unknown[]) {
        try {
            const functionToHandle = fn
            const result = functionToHandle(...args)
            if (result instanceof Promise) {
                return result.catch(error => BStackLogger.error(`Error in executing ${fn.name} with args ${args}: ${error}`))
            }
            return result
        } catch (error) {
            BStackLogger.error(`Error in executing ${fn.name} with args ${args}: ${error}`)
        }
    }
}

export async function nodeRequest(requestType: string, apiEndpoint: string, options: RequestInit, apiUrl: string, timeout: number = 120000) {
    try {

        const controller = new AbortController()
        const timeoutId = setTimeout(() => controller.abort(), timeout)

        const response = await fetch(`${apiUrl}/${apiEndpoint}`, {
            method: requestType,
            signal: controller.signal,
            ...options
        })

        // Clear the timeout as the request completed successfully
        clearTimeout(timeoutId)

        return await response.json()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
        BStackLogger.debug(`Error in firing request ${apiUrl}/${apiEndpoint}: ${format(error)}`)
        const isLogUpload = apiEndpoint === UPLOAD_LOGS_ENDPOINT
        if (error && error.response) {
            const errorMessageJson = error.response.body ? JSON.parse(error.response.body.toString()) : null
            const errorMessage = errorMessageJson ? errorMessageJson.message : null
            if (errorMessage) {
                const message = `${errorMessage} - ${error.stack}`
                if (isLogUpload) {
                    BStackLogger.debug(message)
                } else {
                    BStackLogger.error(message)
                }
            }

            if (isLogUpload) {
                return
            }
            throw error
        } else {
            if (isLogUpload) {
                BStackLogger.debug(`Failed to fire api request due to ${error} - ${error.stack}`)
                return
            }
            BStackLogger.debug(`Failed to fire api request due to ${error} - ${error.stack}`)
            throw error
        }
    }
}

// https://tugayilik.medium.com/error-handling-via-try-catch-proxy-in-javascript-54116dbf783f
/*
    A class wrapper for error handling. The wrapper wraps all the methods of the class with a error handler function.
    If any exception occurs in any of the class method, that will get caught in the wrapper which logs and reports the error.
 */
type ClassType = { new(...args: unknown[]): unknown; } // A generic type for a class
export function o11yClassErrorHandler<T extends ClassType>(errorClass: T): T {
    const prototype = errorClass.prototype

    if (Object.getOwnPropertyNames(prototype).length < 2) {
        return errorClass
    }

    Object.getOwnPropertyNames(prototype).forEach((methodName) => {
        const method = prototype[methodName]
        if (typeof method === 'function' && methodName !== 'constructor' && methodName !== 'commandWrapper') {
            // In order to preserve this context, need to define like this
            Object.defineProperty(prototype, methodName, {
                writable: true,
                value: function(...args: unknown[]) {
                    try {
                        const result = (process.env[PERF_MEASUREMENT_ENV] ? performance.timerify(method) : method).call(this, ...args)
                        if (result instanceof Promise) {
                            return result.catch(error => processError(error, method, args))
                        }
                        return result

                    } catch (err) {
                        processError(err as Error, method, args)
                    }
                }
            })
        }
    })

    return errorClass
}

export const processTestObservabilityResponse = (response: LaunchResponse) => {
    if (!response.observability) {
        handleErrorForObservability(null)
        return
    }
    if (!response.observability.success) {
        handleErrorForObservability(response.observability as Errors)
        return
    }
    process.env[BROWSERSTACK_OBSERVABILITY] = 'true'
    if (response.observability.options.allow_screenshots) {
        process.env[TESTOPS_SCREENSHOT_ENV] = response.observability.options.allow_screenshots.toString()
    }
}

interface DataElement {
    [key: string]: unknown
}

export const jsonifyAccessibilityArray = (
    dataArray: DataElement[],
    keyName: keyof DataElement,
    valueName: keyof DataElement
): Record<string, unknown> => {
    const result: Record<string, unknown> = {}
    dataArray.forEach((element: Record<string, unknown>) => {
        result[element[keyName] as string] = element[valueName]
    })
    return result
}

export const processAccessibilityResponse = (response: LaunchResponse | StartBinSessionResponse, options: BrowserstackConfig & Options.Testrunner) => {
    if (!response.accessibility) {
        if (options.accessibility === true) {
            handleErrorForAccessibility(null)
        }
        return
    }
    if (!response.accessibility.success) {
        handleErrorForAccessibility(response.accessibility as Errors)
        return
    }

    if (response.accessibility.options) {
        const { accessibilityToken, pollingTimeout, scannerVersion, scannerProcessingTimeout, isMobileScanningEnabledForGroup } = jsonifyAccessibilityArray(response.accessibility.options.capabilities as Array<Record<string, unknown>>, 'name', 'value')
        const result = jsonifyAccessibilityArray(response.accessibility.options.capabilities as Array<Record<string, unknown>>, 'name', 'value')
        const scriptsJson = {
            'scripts': jsonifyAccessibilityArray(response.accessibility.options.scripts as Array<Record<string, unknown>>, 'name', 'command'),
            'commands': response.accessibility.options.commandsToWrap?.commands ?? [],
            'nonBStackInfraA11yChromeOptions': result['goog:chromeOptions']
        }
        if (scannerVersion) {
            process.env.BSTACK_A11Y_SCANNER_VERSION = scannerVersion as string
            BStackLogger.debug(`Accessibility scannerVersion ${scannerVersion}`)
        }
        if (accessibilityToken) {
            process.env.BSTACK_A11Y_JWT = accessibilityToken as string
            process.env[BROWSERSTACK_ACCESSIBILITY] = 'true'
        }
        if (pollingTimeout) {
            process.env.BSTACK_A11Y_POLLING_TIMEOUT = pollingTimeout as string
        }
        if (scannerProcessingTimeout) {
            process.env.BSTACK_A11Y_SCANNER_PROCESSING_TIMEOUT = scannerProcessingTimeout as string
        }
        // Group entitlements for mobile web a11y; set in the launcher, so workers inherit them.
        if (isMobileScanningEnabledForGroup !== undefined) {
            process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP = String(isTrue(isMobileScanningEnabledForGroup))
        }
        if (scriptsJson) {
            // @ts-expect-error fix type
            AccessibilityScripts.update(scriptsJson)
            AccessibilityScripts.store()
        }
    }
}

export const processLaunchBuildResponse = (response: LaunchResponse, options: BrowserstackConfig & Options.Testrunner) => {
    if (options.testObservability) {
        processTestObservabilityResponse(response)
    }
    processAccessibilityResponse(response, options)
}

export const launchTestSession = PerformanceTester.measureWrapper(PERFORMANCE_SDK_EVENTS.TESTHUB_EVENTS.START, o11yErrorHandler(async function launchTestSession(options: BrowserstackConfig & Options.Testrunner, config: Options.Testrunner, bsConfig: UserConfig, bStackConfig: BrowserStackConfig, accessibilityAutomation?: boolean) {
    const launchBuildUsage = UsageStats.getInstance().launchBuildUsage
    launchBuildUsage.triggered()

    const data = {
        format: 'json',
        project_name: getObservabilityProject(options, bsConfig.projectName),
        name: getObservabilityBuild(options, bsConfig.buildName),
        build_identifier: bsConfig.buildIdentifier,
        started_at: (new Date()).toISOString(),
        tags: getObservabilityBuildTags(options, bsConfig.buildTag),
        host_info: {
            hostname: hostname(),
            platform: platform(),
            type: type(),
            version: version(),
            arch: arch()
        },
        ci_info: getCiInfo(),
        build_run_identifier: process.env.BROWSERSTACK_BUILD_RUN_IDENTIFIER,
        failed_tests_rerun: process.env[RERUN_ENV] || false,
        version_control: await getGitMetaData(),
        accessibility: {
            settings: options.accessibilityOptions
        },
        browserstackAutomation: shouldAddServiceVersion(config, options.testObservability),
        framework_details: {
            frameworkName: WDIO_NAMING_PREFIX + config.framework,
            frameworkVersion: bsConfig.bstackServiceVersion,
            sdkVersion: bsConfig.bstackServiceVersion,
            language: 'ECMAScript',
            testFramework: {
                name: 'WebdriverIO',
                version: bsConfig.bstackServiceVersion
            }
        },
        product_map: getProductMapForBuildStartCall(bStackConfig, accessibilityAutomation),
        config: {},
        test_orchestration: OrchestrationUtils.getInstance(config)?.getBuildStartData() || {},
        test_management: {
            test_plan_id: getTestPlanId(options)
        }
    }

    if (accessibilityAutomation && (isTurboScale(options) || data.browserstackAutomation === false)){
        data.accessibility.settings ??= {}
        data.accessibility.settings.includeEncodedExtension = true
    }

    try {
        if (Object.keys(CrashReporter.userConfigForReporting).length === 0) {
            CrashReporter.userConfigForReporting = process.env.USER_CONFIG_FOR_REPORTING !== undefined ? JSON.parse(process.env.USER_CONFIG_FOR_REPORTING) : {}
        }
    } catch (error) {
        return BStackLogger.error(`[Crash_Report_Upload] Failed to parse user config while sending build start event due to ${error}`)
    }
    data.config = CrashReporter.userConfigForReporting

    try {
        const url = `${APIUtils.DATA_ENDPOINT}/api/v2/builds`
        const encodedAuth = Buffer.from(`${getObservabilityUser(options, config)}:${getObservabilityKey(options, config)}`, 'utf8').toString('base64')
        const headers: Record<string, string> = {
            ...DEFAULT_REQUEST_CONFIG.headers,
            Authorization: `Basic ${encodedAuth}`,
        }
        const response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(data)
        })
        const jsonResponse: LaunchResponse = await response.json()
        delete data?.accessibility?.settings?.includeEncodedExtension
        BStackLogger.debug(`[Start_Build] Success response: ${JSON.stringify(jsonResponse)}`)
        BStackLogger.debug(`Test Plan Id sent in request: ${getTestPlanId(options)}`)
        process.env[TESTOPS_BUILD_COMPLETED_ENV] = 'true'
        if (jsonResponse.jwt) {
            process.env[BROWSERSTACK_TESTHUB_JWT] = jsonResponse.jwt
        }
        if (jsonResponse.build_hashed_id) {
            process.env[BROWSERSTACK_TESTHUB_UUID] = jsonResponse.build_hashed_id
            TestOpsConfig.getInstance().buildHashedId = jsonResponse.build_hashed_id
            BStackLogger.info(`Testhub started with id: ${TestOpsConfig.getInstance()?.buildHashedId}`)
        }
        processLaunchBuildResponse(jsonResponse, options)
        launchBuildUsage.success()
        return jsonResponse
    } catch (error: unknown) {
        BStackLogger.debug(`TestHub build start failed: ${format(error)}`)
        if (!(error as Error & { success: boolean }).success) {
            launchBuildUsage.failed(error)
            logBuildError(error as Errors)
            return null
        }
    }
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const validateCapsWithAppA11y = (platformMeta?: { [key: string]: any; }) => {
    /* Check if the current driver platform is eligible for AppAccessibility scan */
    if (
        (platformMeta?.platform_name && String(platformMeta?.platform_name).toLowerCase() === 'android') &&
        (platformMeta?.platform_version && parseInt(platformMeta?.platform_version?.toString()) < 11)
    ) {
        BStackLogger.warn('App Accessibility Automation tests are supported on OS version 11 and above for Android devices.')
        return false
    }
    return true
}

export const MOBILE_PLATFORM_UNSUPPORTED_WARNING = 'Accessibility Automation will run only on Desktop browsers, Chrome on Android or Safari on iPhone with iOS 18 or later.'

export const MOBILE_SCANNING_DISABLED_WARNING = 'Mobile Accessibility Automation is not enabled for your account. Accessibility scans will be skipped on mobile sessions. Contact BrowserStack to enable mobile accessibility scanning.'

export const MOBILE_ADVANCED_RULES_WARNING = 'Advanced accessibility rules are not supported on mobile browsers. Mobile sessions run the standard rules only.'

export const ACCESSIBILITY_BUILD_START_FAILED_WARNING = 'Accessibility Automation could not be started for this build. Accessibility scans will be skipped.'

/* Platform requested in a capability, or undefined for a desktop one. A browser that isn't named defaults to the device's own. */
export const getRequestedMobileA11yPlatform = (capability: Record<string, any>) => {
    const bstackOptions = capability?.['bstack:options'] || {}
    const deviceName = bstackOptions.deviceName ?? bstackOptions.device ?? capability?.['appium:deviceName'] ?? capability?.deviceName ?? capability?.device
    if (!deviceName) {
        return undefined
    }
    const platformName = String(capability.platformName || bstackOptions.os || '').toLowerCase()
    const platform = /iphone|ipad/i.test(String(deviceName)) || platformName === 'ios' ? 'ios' : 'android'
    const browserName = capability.browserName || bstackOptions.browserName || (platform === 'ios' ? 'safari' : 'chrome')
    const osVersion = bstackOptions.osVersion ?? capability['appium:platformVersion'] ?? capability.platformVersion ?? capability.os_version
    return { platform, browserName, deviceName, osVersion, supported: isMobileA11yPlatformPair(platform, browserName, deviceName, osVersion) }
}

/* The CLI flow adds the accessibility commands only when the build started accessibility; without them, a test calling one would throw. The classic flow always adds them. */
export const addNoopAccessibilityCommands = (browser: WebdriverIO.Browser) => {
    const noops: Record<string, () => Promise<unknown>> = {
        getAccessibilityResultsSummary: async () => ({}),
        getAccessibilityResults: async () => [],
        performScan: async () => undefined,
        startA11yScanning: async () => undefined,
        stopA11yScanning: async () => undefined
    }
    for (const [name, noop] of Object.entries(noops)) {
        if (typeof (browser as unknown as Record<string, unknown>)[name] !== 'function') {
            (browser as unknown as Record<string, unknown>)[name] = noop
        }
    }
}

export const isMobileScanningEnabledForGroup = () => process.env.BROWSERSTACK_A11Y_MOBILE_SCANNING_ENABLED_FOR_GROUP === 'true'

// The scanner fails inside Safari before iOS 18, so older iPhones are rejected when the version is known.
export const MIN_IOS_MAJOR_VERSION = 18

/* Mobile browsers accessibility scans in-page: Chrome on Android, and Safari on iPhone (not iPad), as in the Node SDK. */
export const isMobileA11yPlatformPair = (platformName?: string, browserName?: string, deviceName?: string, osVersion?: string | number) => {
    const platform = String(platformName || '').toLowerCase()
    const browser = String(browserName || '').toLowerCase()
    if (platform === 'android') {
        return browser.includes('chrom')
    }
    // Read the major from strings like "iOS 17" too; a version that isn't sent stays allowed, as in the Node SDK.
    const iosMajor = parseInt((String(osVersion ?? '').match(/\d+/) || [''])[0], 10)
    if (iosMajor < MIN_IOS_MAJOR_VERSION) {
        return false
    }
    return platform === 'ios' && /safari|iphone|webkit/.test(browser) && !/ipad/i.test(String(deviceName || ''))
}

// One driver session per worker process, so the worker's mobile state is module-level.
let mobileA11ySession = false
let mobileA11yNavigated = false

/* A mobile session opens on the device's own start page (Appium's docs on iPhone, a blank page on Android), so automatic scans wait for the test's first navigation, as in the Node SDK. */
export const isBeforeFirstMobileNavigation = (commandName?: string) => {
    if (!mobileA11ySession || mobileA11yNavigated) {
        return false
    }
    if (commandName === 'url' || commandName === 'navigateTo') {
        mobileA11yNavigated = true
    }
    return true
}

/* Mobile scans post results from the page, so the scan, results and save scripts need the session flag and run uuid. A global-hook scan belongs to no test, as in _getParamsForAppAccessibility. */
export const getMobileA11yScriptArgs = (isGlobalHook?: boolean): Record<string, unknown> => (mobileA11ySession
    ? { 'is_mobile_session': true, 'thTestRunUuid': isGlobalHook ? undefined : process.env.TEST_ANALYTICS_ID }
    : {})

/* The mobile save reports failure in its result instead of throwing, so surface it. */
export const logRejectedMobileSave = (results: unknown) => {
    if (mobileA11ySession && (results as { success?: unknown } | undefined)?.success === false) {
        BStackLogger.error(`Accessibility results could not be saved for this mobile session: ${(results as { msg?: string }).msg}`)
    }
}

/* Desktop result scripts take no argument; mobile ones need the session flag and run uuid. */
export const getMobileResultsArg = () => (mobileA11ySession ? getMobileA11yScriptArgs() : undefined)

/* The backend's scannerProcessingTimeout (seconds) from build start; 30s when it isn't sent, as in the Node SDK. */
export const getMobileA11yScriptTimeoutMs = () => (parseInt(process.env.BSTACK_A11Y_SCANNER_PROCESSING_TIMEOUT || '', 10) || 30) * 1000

/* Appium XCUITest starts iOS sessions with a ~0 ms async script timeout, so every scan script times out until one is set. */
export const setMobileA11yScriptTimeout = async (browser: WebdriverIO.Browser) => {
    if (!mobileA11ySession) {
        return
    }
    const timeout = getMobileA11yScriptTimeoutMs()
    try {
        const current = await browser.getTimeouts().then((t) => t.script, () => undefined)
        if (typeof current === 'number' && current >= timeout) {
            return
        }
        await browser.setTimeout({ script: timeout })
    } catch (error) {
        BStackLogger.debug(`Could not set the script timeout for the mobile accessibility session: ${error}`)
    }
}

const EDGE_BROWSER_NAMES = ['edge', 'microsoftedge', 'msedge']

const navigatedSessions = new Set<string>()

/* Until a session's first url command the browser sits on its start page (data:, or Edge's https new tab, where the extension can't load), so there is nothing to scan. */
export const isFirstNavigation = (sessionId: string | null | undefined, commandName: string) => {
    if (commandName !== 'url' || !sessionId || navigatedSessions.has(sessionId)) {
        return false
    }
    navigatedSessions.add(sessionId)
    return true
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const validateCapsWithA11y = (deviceName?: any, platformMeta?: { [key: string]: any; }, chromeOptions?: any) => {
    /* Check if the current driver platform is eligible for Accessibility scan */
    mobileA11ySession = false
    mobileA11yNavigated = false
    try {
        if (deviceName) {
            // Session caps can report the Appium host OS (e.g. LINUX) as platformName; the device name tells iOS apart.
            const reportedPlatform = String(platformMeta?.platform_name || '').toLowerCase()
            const platform = ['android', 'ios'].includes(reportedPlatform) ? reportedPlatform : (/iphone|ipad/i.test(String(deviceName)) ? 'ios' : 'android')
            // iOS session caps may not carry the OS version; os_version is the requested one.
            const osVersion = platformMeta?.platform_version || platformMeta?.os_version
            if (!isMobileA11yPlatformPair(platform, platformMeta?.browser_name, deviceName, osVersion)) {
                BStackLogger.warn(MOBILE_PLATFORM_UNSUPPORTED_WARNING)
                return false
            }
            if (!isMobileScanningEnabledForGroup()) {
                BStackLogger.warn(MOBILE_SCANNING_DISABLED_WARNING)
                return false
            }
            BStackLogger.info(`Accessibility Automation is enabled for mobile browser (${platform}, ${platformMeta?.browser_name}).`)
            mobileA11ySession = true
            return true
        }

        const browserName = platformMeta?.browser_name?.toLowerCase()
        const isEdge = EDGE_BROWSER_NAMES.includes(browserName)
        if (browserName !== 'chrome' && !isEdge) {
            BStackLogger.warn('Accessibility Automation will run only on Chrome and Edge browsers.')
            return false
        }
        const browserVersion = platformMeta?.browser_version
        if (isEdge) {
            if (!isUndefined(browserVersion) && !(browserVersion === 'latest' || parseFloat(browserVersion + '') >= 100)) {
                BStackLogger.warn('Accessibility Automation will run only on Edge browser version 100 or greater.')
                return false
            }
        } else if ( !isUndefined(browserVersion) && !(browserVersion === 'latest' || parseFloat(browserVersion + '') > 94)) {
            BStackLogger.warn('Accessibility Automation will run only on Chrome browser version greater than 94.')
            return false
        }

        if (chromeOptions?.args?.includes('--headless')) {
            BStackLogger.warn('Accessibility Automation will not run on legacy headless mode. Switch to new headless mode or avoid using headless mode.')
            return false
        }
        return true
    } catch (error) {
        BStackLogger.debug(`Exception in checking capabilities compatibility with Accessibility. Error: ${error}`)
    }
    return false
}

export const validateCapsWithNonBstackA11y = (browserName?: string | undefined, browserVersion?:string | undefined )  => {

    if (browserName?.toLowerCase() !== 'chrome') {
        BStackLogger.warn('Accessibility Automation will run only on Chrome browsers.')
        return false
    }
    if (!isUndefined(browserVersion) && !(browserVersion === 'latest' || parseFloat(browserVersion + '') > 100)) {
        BStackLogger.warn('Accessibility Automation will run only on Chrome browser version greater than 100.')
        return false
    }
    return true

}

export const shouldScanTestForAccessibility = (suiteTitle: string | undefined, testTitle: string, accessibilityOptions?: { [key: string]: string; }, world?: { [key: string]: unknown; }, isCucumber?: boolean ) => {
    try {
        const includeTags = Array.isArray(accessibilityOptions?.includeTagsInTestingScope) ? accessibilityOptions?.includeTagsInTestingScope : []
        const excludeTags = Array.isArray(accessibilityOptions?.excludeTagsInTestingScope) ? accessibilityOptions?.excludeTagsInTestingScope : []

        if (isCucumber) {
            const tagsList: string[] = []
            ;(world?.pickle as { tags: { name: string }[] })?.tags.map((tag: { [key: string]: string; }) => tagsList.push(tag.name))
            const excluded = excludeTags?.some((exclude) => tagsList.includes(exclude))
            const included = includeTags?.length === 0 || includeTags?.some((include) => tagsList.includes(include))

            return !excluded && included
        }

        const fullTestName = suiteTitle + ' ' + testTitle
        const excluded = excludeTags?.some((exclude) => fullTestName.includes(exclude))
        const included = includeTags?.length === 0 || includeTags?.some((include) => fullTestName.includes(include))

        return !excluded && included
    } catch (error) {
        BStackLogger.debug(`Error while validating test case for accessibility before scanning. Error : ${error}`)
    }
    return false
}

export const isAccessibilityAutomationSession = (accessibilityFlag?: boolean | string | null) => {
    try {
        const hasA11yJwtToken = typeof process.env.BSTACK_A11Y_JWT === 'string' && process.env.BSTACK_A11Y_JWT.length > 0 && process.env.BSTACK_A11Y_JWT !== 'null' && process.env.BSTACK_A11Y_JWT !== 'undefined'
        return accessibilityFlag && hasA11yJwtToken
    } catch (error) {
        BStackLogger.debug(`Exception in verifying the Accessibility session with error : ${error}`)
    }
    return false
}

export const APP_AUTOMATE_CAP_KEYS = ['appium:app', 'appium:bundleId', 'appium:appPackage', 'appium:appActivity'] as const

// An App Automate session is identified by an app capability on the driver caps
// (appium:app / appium:bundleId / appium:appPackage / appium:appActivity / appium:options.app).
// Shared by config-time detection and the CLI Automate/Percy modules so App-Automate
// endpoint routing stays consistent across every place that resolves it from capabilities.
export function hasAppCap(cap?: WebdriverIO.Capabilities): boolean {
    if (!cap || typeof cap !== 'object') {
        return false
    }
    const record = cap as Record<string, unknown>
    if (APP_AUTOMATE_CAP_KEYS.some(key => !isUndefined(record[key]))) {
        return true
    }
    const appiumOptions = record['appium:options'] as Record<string, unknown> | undefined
    return !!(appiumOptions && !isUndefined(appiumOptions.app))
}

export const isAppAccessibilityAutomationSession = (accessibilityFlag?: boolean | string, isAppAutomate?: boolean) => {
    const accessibilityAutomation = isAccessibilityAutomationSession(accessibilityFlag)
    return accessibilityAutomation && isAppAutomate
}

export const formatString = (template: (string | null), ...values: (string | null)[]): string => {
    let i = 0
    if (template === null) {
        return ''
    }
    return template.replace(/%s/g, () => {
        const value = values[i++]
        return value !== null && value !== undefined ? value : ''
    })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const _getParamsForAppAccessibility = ( commandName?: string, testName?: string, hookRunUuid?: string | null, isGlobalHook?: boolean ): { thTestRunUuid: any, thHookRunUuid: any, thBuildUuid: any, thJwtToken: any, authHeader: any, scanTimestamp: number, method: string | undefined, testName: string | undefined  } => {
    return {
        // A scan from a WDIO config-level hook belongs to no test. TEST_ANALYTICS_ID in that
        // window holds a uuid the framework minted at instance creation — a test that has not
        // started — so sending it would attribute the scan to a test it did not come from.
        'thTestRunUuid': isGlobalHook ? undefined : process.env.TEST_ANALYTICS_ID,
        // Present only when the scan fires inside a hook (dropped by JSON.stringify when undefined,
        // so in-test scans are unchanged). SeleniumHub appAllyHandler relays this as `hook_run_uuid`.
        'thHookRunUuid': hookRunUuid || undefined,
        'thBuildUuid': process.env.BROWSERSTACK_TESTHUB_UUID,
        'thJwtToken': process.env.BROWSERSTACK_TESTHUB_JWT,
        'authHeader': process.env.BSTACK_A11Y_JWT,
        'scanTimestamp': Date.now(),
        'method': commandName,
        'testName': testName
    }
}

/* eslint-disable  @typescript-eslint/no-explicit-any */
export const performA11yScan = async (isAppAutomate: boolean, browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser, isBrowserStackSession?: boolean, isAccessibility?: boolean | string,  commandName?: string, testName?: string, hookRunUuid?: string | null, isGlobalHook?: boolean,) : Promise<{ [key: string]: any; } | undefined> => {

    if (!isAccessibilityAutomationSession(isAccessibility)) {
        BStackLogger.warn('Not an Accessibility Automation session, cannot perform Accessibility scan.')
        return
    }

    try {
        if (isAppAccessibilityAutomationSession(isAccessibility, isAppAutomate)) {
            const results: unknown = await (browser as WebdriverIO.Browser).execute(formatString(AccessibilityScripts.performScan, JSON.stringify(_getParamsForAppAccessibility(commandName, testName, hookRunUuid, isGlobalHook))) as string, {})
            BStackLogger.debug(util.format(results as string))
            return ( results as { [key: string]: any; } | undefined )
        }
        if (AccessibilityScripts.performScan) {
            const results = await executeAccessibilityScript(browser, AccessibilityScripts.performScan, { method: commandName || '', ...getMobileA11yScriptArgs(isGlobalHook) })
            return ( results as { [key: string]: unknown; } | undefined )
        }
        BStackLogger.error('AccessibilityScripts.performScan is null')
        return
    } catch (err) {
        BStackLogger.error('Accessibility Scan could not be performed : ' + err)
        return
    }
}

export const getA11yResults = PerformanceTester.measureWrapper(PERFORMANCE_SDK_EVENTS.A11Y_EVENTS.GET_RESULTS, async (isAppAutomate: boolean, browser: WebdriverIO.Browser, isBrowserStackSession?: boolean, isAccessibility?: boolean | string) : Promise<Array<{ [key: string]: any; }>> => {

    if (!isAccessibilityAutomationSession(isAccessibility)) {
        BStackLogger.warn('Not an Accessibility Automation session, cannot retrieve Accessibility results.')
        return []
    }

    try {
        BStackLogger.debug('Performing scan before getting results')
        await performA11yScan(isAppAutomate, browser, isBrowserStackSession, isAccessibility)
        if (AccessibilityScripts.getResults) {
            const results: Array<{ [key: string]: unknown }> = await executeAccessibilityScript(browser, AccessibilityScripts.getResults, getMobileResultsArg())
            return results
        }
        BStackLogger.error('AccessibilityScripts.getResults is null')
        return []
    } catch (error: any) {
        BStackLogger.error('No accessibility results were found.')
        BStackLogger.debug(`getA11yResults Failed. Error: ${error}`)
        return []
    }
})

export const getAppA11yResults = PerformanceTester.measureWrapper(PERFORMANCE_SDK_EVENTS.A11Y_EVENTS.GET_RESULTS, async (isAppAutomate: boolean, browser: WebdriverIO.Browser,  testName: string, isBrowserStackSession?: boolean, isAccessibility?: boolean | string, sessionId?: string | null) : Promise<Array<{ [key: string]: any; }>> => {
    if (!isBrowserStackSession) {
        return [] // since we are running only on Automate as of now
    }

    if (!isAppAccessibilityAutomationSession(isAccessibility, isAppAutomate)) {
        BStackLogger.warn('Not an Accessibility Automation session, cannot retrieve Accessibility results summary.')
        return []
    }

    try {
        const apiUrl = `${APIUtils.APP_ALLY_ENDPOINT}/${APP_ALLY_ISSUES_ENDPOINT}`
        const apiRespone = await getAppA11yResultResponse(apiUrl, isAppAutomate, browser, testName, isBrowserStackSession, isAccessibility, sessionId)
        const result = apiRespone?.data?.data?.issues
        BStackLogger.debug(`Polling Result: ${JSON.stringify(result)}`)
        return result
    } catch (error: any)  {
        BStackLogger.error('No accessibility summary was found.')
        BStackLogger.debug(`getAppA11yResults Failed. Error: ${error}`)
        return []
    }
})

export const getAppA11yResultsSummary = PerformanceTester.measureWrapper(PERFORMANCE_SDK_EVENTS.A11Y_EVENTS.GET_RESULTS_SUMMARY, async (isAppAutomate: boolean, browser: WebdriverIO.Browser, testName: string, isBrowserStackSession?: boolean, isAccessibility?: boolean | string, sessionId?: string | null) : Promise<{ [key: string]: any; }> => {
    if (!isBrowserStackSession) {
        return {} // since we are running only on Automate as of now
    }

    if (!isAppAccessibilityAutomationSession(isAccessibility, isAppAutomate)) {
        BStackLogger.warn('Not an Accessibility Automation session, cannot retrieve Accessibility results summary.')
        return {}
    }

    try {
        const apiUrl = `${APIUtils.APP_ALLY_ENDPOINT}/${APP_ALLY_ISSUES_SUMMARY_ENDPOINT}`
        const apiRespone = await getAppA11yResultResponse(apiUrl, isAppAutomate, browser, testName, isBrowserStackSession, isAccessibility, sessionId)
        const result = apiRespone?.data?.data?.summary
        BStackLogger.debug(`Polling Result: ${JSON.stringify(result)}`)
        return result
    } catch {
        BStackLogger.error('No accessibility summary was found.')
        return {}
    }
})

const getAppA11yResultResponse = async (apiUrl: string, isAppAutomate: boolean, browser: WebdriverIO.Browser, testName: string, isBrowserStackSession?: boolean, isAccessibility?: boolean | string, sessionId?: string | null) : Promise<PollingResult> => {
    BStackLogger.debug('Performing scan before getting results summary')
    await performA11yScan(isAppAutomate, browser, isBrowserStackSession, isAccessibility, undefined, testName)
    const upperTimeLimit = process.env.BSTACK_A11Y_POLLING_TIMEOUT ? Date.now() + parseInt(process.env.BSTACK_A11Y_POLLING_TIMEOUT) * 1000 : Date.now() + 30000
    const params = { test_run_uuid: process.env.TEST_ANALYTICS_ID, session_id: sessionId, timestamp: Date.now() } // Query params to pass
    const header = { Authorization: `Bearer ${process.env.BSTACK_A11Y_JWT}` }
    const apiRespone = await pollApi(apiUrl, params, header, upperTimeLimit)
    BStackLogger.debug(`Polling Result: ${JSON.stringify(apiRespone)}`)
    return apiRespone
}

export const getA11yResultsSummary = PerformanceTester.measureWrapper(PERFORMANCE_SDK_EVENTS.A11Y_EVENTS.GET_RESULTS_SUMMARY, async (isAppAutomate: boolean, browser: WebdriverIO.Browser, isBrowserStackSession?: boolean, isAccessibility?: boolean | string) : Promise<{ [key: string]: any; }> => {

    if (!isAccessibilityAutomationSession(isAccessibility)) {
        BStackLogger.warn('Not an Accessibility Automation session, cannot retrieve Accessibility results summary.')
        return {}
    }

    try {
        BStackLogger.debug('Performing scan before getting results summary')
        await performA11yScan(isAppAutomate, browser, isBrowserStackSession, isAccessibility)
        if (AccessibilityScripts.getResultsSummary) {
            const summaryResults: { [key: string]: unknown; } = await executeAccessibilityScript(browser, AccessibilityScripts.getResultsSummary, getMobileResultsArg())
            return summaryResults
        }
        BStackLogger.error('AccessibilityScripts.getResultsSummary is null')
        return {}
    } catch {
        BStackLogger.error('No accessibility summary was found.')
        return {}
    }
})

/**
 * Render an error together with its `cause` chain.
 *
 * Node's native fetch reports every transport failure as the same opaque
 * `TypeError: fetch failed`; the actionable detail (ENOTFOUND, ECONNRESET, a proxy
 * refusal) only lives on `error.cause`, which plain interpolation drops. Without this
 * a failed build-stop is indistinguishable from any other network fault in the logs.
 */
export const describeErrorWithCause = (error: unknown, depth = 3): string => {
    if (error === null || error === undefined) {
        return String(error)
    }
    const described = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    const cause = (error as { cause?: unknown }).cause
    if (cause === null || cause === undefined || depth <= 1) {
        return described
    }
    return `${described} <- caused by ${describeErrorWithCause(cause, depth - 1)}`
}

export const stopBuildUpstream = PerformanceTester.measureWrapper(PERFORMANCE_SDK_EVENTS.TESTHUB_EVENTS.STOP, o11yErrorHandler(async function stopBuildUpstream() {
    const stopBuildUsage = UsageStats.getInstance().stopBuildUsage
    stopBuildUsage.triggered()
    if (!process.env[TESTOPS_BUILD_COMPLETED_ENV]) {
        stopBuildUsage.failed('Build is not completed yet')
        return {
            status: 'error',
            message: 'Build is not completed yet'
        }
    }

    if (!process.env[BROWSERSTACK_TESTHUB_JWT]) {
        stopBuildUsage.failed('Token/buildID is undefined, build creation might have failed')
        BStackLogger.debug('[STOP_BUILD] Missing Authentication Token/ Build ID')
        return {
            status: 'error',
            message: 'Token/buildID is undefined, build creation might have failed'
        }
    }
    const data: Record<string, unknown> = {
        'stop_time': (new Date()).toISOString()
    }
    // Stamp the kill reason onto the build record so terminated runs are
    // identifiable server-side, not only via the analytics funnel.
    const killSignal = process.env[BROWSERSTACK_KILL_SIGNAL]
    if (killSignal) {
        data.finished_metadata = [{ reason: 'user_killed', signal: killSignal }]
    }

    const url = `${APIUtils.DATA_ENDPOINT}/api/v1/builds/${process.env[BROWSERSTACK_TESTHUB_UUID]}/stop`
    // SDK-7061: the build-stop PUT is the signal that closes the TRA build. A single
    // best-effort request means a transient failure/timeout leaves the build running
    // until the ~60-min server-side inactivity timeout. Retry with backoff and treat a
    // non-2xx response as a failure so the build reliably reaches a terminal state.
    // SDK-7229: a corporate DNS/proxy blip routinely outlasts a sub-second retry window,
    // and the request had no timeout at all, so a hung connection could stall shutdown
    // indefinitely. Each attempt is now individually bounded, and the retry loop as a
    // whole is capped by a wall-clock deadline (this runs during shutdown).
    const deadline = Date.now() + STOP_BUILD_TOTAL_BUDGET_MS
    let lastError: unknown
    let attempts = 0
    for (let attempt = 1; attempt <= STOP_BUILD_MAX_ATTEMPTS; attempt++) {
        const budgetLeft = deadline - Date.now()
        if (budgetLeft <= 0) {
            break
        }
        attempts = attempt
        const controller = new AbortController()
        const timeoutId = setTimeout(() => controller.abort(), Math.min(STOP_BUILD_ATTEMPT_TIMEOUT_MS, budgetLeft))
        try {
            const response = await fetch(url, {
                method: 'PUT',
                headers: {
                    ...DEFAULT_REQUEST_CONFIG.headers,
                    'Authorization': `Bearer ${process.env[BROWSERSTACK_TESTHUB_JWT]}`
                },
                body: JSON.stringify(data),
                signal: controller.signal
            })
            if (!response.ok) {
                throw new Error(`HTTP ${response.status} ${response.statusText}`)
            }
            BStackLogger.debug(`[STOP_BUILD] Success response: ${await response.text()}`)
            stopBuildUsage.success()
            return {
                status: 'success',
                message: ''
            }
        } catch (error: unknown) {
            // An aborted attempt surfaces as a generic AbortError; name the real reason so
            // a slow endpoint is not mistaken for an outright transport failure.
            lastError = controller.signal.aborted
                ? new Error(`build stop request timed out after ${Math.min(STOP_BUILD_ATTEMPT_TIMEOUT_MS, budgetLeft)}ms`)
                : error
            BStackLogger.debug(`[STOP_BUILD] Attempt ${attempt}/${STOP_BUILD_MAX_ATTEMPTS} failed. Error: ${describeErrorWithCause(lastError)}`)
            const backoff = STOP_BUILD_BACKOFF_BASE_MS * Math.pow(2, attempt - 1)
            if (attempt >= STOP_BUILD_MAX_ATTEMPTS || Date.now() + backoff >= deadline) {
                break
            }
            await new Promise((resolve) => setTimeout(resolve, backoff))
        } finally {
            clearTimeout(timeoutId)
        }
    }
    stopBuildUsage.failed(lastError)
    BStackLogger.debug(`[STOP_BUILD] Failed after ${attempts} attempt(s). Error: ${describeErrorWithCause(lastError)}`)
    return {
        status: 'error',
        message: (lastError as Error)?.message ?? 'stop build failed'
    }
}))

export function getCiInfo () {
    const env = process.env
    // Jenkins
    if ((typeof env.JENKINS_URL === 'string' && env.JENKINS_URL.length > 0) || (typeof env.JENKINS_HOME === 'string' && env.JENKINS_HOME.length > 0)) {
        return {
            name: 'Jenkins',
            build_url: env.BUILD_URL,
            job_name: env.JOB_NAME,
            build_number: env.BUILD_NUMBER
        }
    }
    // CircleCI
    if (isTrue(env.CI) && isTrue(env.CIRCLECI)) {
        return {
            name: 'CircleCI',
            build_url: env.CIRCLE_BUILD_URL,
            job_name: env.CIRCLE_JOB,
            build_number: env.CIRCLE_BUILD_NUM
        }
    }
    // Travis CI
    if (isTrue(env.CI) && isTrue(env.TRAVIS)) {
        return {
            name: 'Travis CI',
            build_url: env.TRAVIS_BUILD_WEB_URL,
            job_name: env.TRAVIS_JOB_NAME,
            build_number: env.TRAVIS_BUILD_NUMBER
        }
    }
    // Codeship
    if (isTrue(env.CI) && env.CI_NAME === 'codeship') {
        return {
            name: 'Codeship',
            build_url: null,
            job_name: null,
            build_number: null
        }
    }
    // Bitbucket
    if (env.BITBUCKET_BRANCH && env.BITBUCKET_COMMIT) {
        return {
            name: 'Bitbucket',
            build_url: env.BITBUCKET_GIT_HTTP_ORIGIN,
            job_name: null,
            build_number: env.BITBUCKET_BUILD_NUMBER
        }
    }
    // Drone
    if (isTrue(env.CI) && isTrue(env.DRONE)) {
        return {
            name: 'Drone',
            build_url: env.DRONE_BUILD_LINK,
            job_name: null,
            build_number: env.DRONE_BUILD_NUMBER
        }
    }
    // Semaphore
    if (isTrue(env.CI) && isTrue(env.SEMAPHORE)) {
        return {
            name: 'Semaphore',
            build_url: env.SEMAPHORE_ORGANIZATION_URL,
            job_name: env.SEMAPHORE_JOB_NAME,
            build_number: env.SEMAPHORE_JOB_ID
        }
    }
    // GitLab
    if (isTrue(env.CI) && isTrue(env.GITLAB_CI)) {
        return {
            name: 'GitLab',
            build_url: env.CI_JOB_URL,
            job_name: env.CI_JOB_NAME,
            build_number: env.CI_JOB_ID
        }
    }
    // Buildkite
    if (isTrue(env.CI) && isTrue(env.BUILDKITE)) {
        return {
            name: 'Buildkite',
            build_url: env.BUILDKITE_BUILD_URL,
            job_name: env.BUILDKITE_LABEL || env.BUILDKITE_PIPELINE_NAME,
            build_number: env.BUILDKITE_BUILD_NUMBER
        }
    }
    // Visual Studio Team Services
    if (isTrue(env.TF_BUILD) && env.TF_BUILD_BUILDNUMBER) {
        return {
            name: 'Visual Studio Team Services',
            build_url: `${env.SYSTEM_TEAMFOUNDATIONSERVERURI}${env.SYSTEM_TEAMPROJECTID}`,
            job_name: env.SYSTEM_DEFINITIONID,
            build_number: env.BUILD_BUILDID
        }
    }
    // Appveyor
    if (isTrue(env.APPVEYOR)) {
        return {
            name: 'Appveyor',
            build_url: `${env.APPVEYOR_URL}/project/${env.APPVEYOR_ACCOUNT_NAME}/${env.APPVEYOR_PROJECT_SLUG}/builds/${env.APPVEYOR_BUILD_ID}`,
            job_name: env.APPVEYOR_JOB_NAME,
            build_number: env.APPVEYOR_BUILD_NUMBER
        }
    }
    // Azure CI
    if (env.AZURE_HTTP_USER_AGENT && env.TF_BUILD) {
        return {
            name: 'Azure CI',
            build_url: `${env.SYSTEM_TEAMFOUNDATIONSERVERURI}${env.SYSTEM_TEAMPROJECTID}`,
            job_name: env.BUILD_BUILDID,
            build_number: env.BUILD_BUILDID
        }
    }
    // AWS CodeBuild
    if (env.CODEBUILD_BUILD_ID || env.CODEBUILD_RESOLVED_SOURCE_VERSION || env.CODEBUILD_SOURCE_VERSION) {
        return {
            name: 'AWS CodeBuild',
            build_url: env.CODEBUILD_PUBLIC_BUILD_URL,
            job_name: env.CODEBUILD_BUILD_ID,
            build_number: env.CODEBUILD_BUILD_ID
        }
    }
    // Bamboo
    if (env.bamboo_buildNumber) {
        return {
            name: 'Bamboo',
            build_url: env.bamboo_buildResultsUrl,
            job_name: env.bamboo_shortJobName,
            build_number: env.bamboo_buildNumber
        }
    }
    // Wercker
    if (env.WERCKER || env.WERCKER_MAIN_PIPELINE_STARTED) {
        return {
            name: 'Wercker',
            build_url: env.WERCKER_BUILD_URL,
            job_name: env.WERCKER_MAIN_PIPELINE_STARTED ? 'Main Pipeline' : null,
            build_number: env.WERCKER_GIT_COMMIT
        }
    }
    // Google Cloud
    if (env.GCP_PROJECT || env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT) {
        return {
            name: 'Google Cloud',
            build_url: null,
            job_name: env.PROJECT_ID,
            build_number: env.BUILD_ID,
        }
    }
    // Shippable
    if (env.SHIPPABLE) {
        return {
            name: 'Shippable',
            build_url: env.SHIPPABLE_BUILD_URL,
            job_name: env.SHIPPABLE_JOB_ID ? `Job #${env.SHIPPABLE_JOB_ID}` : null,
            build_number: env.SHIPPABLE_BUILD_NUMBER
        }
    }
    // Netlify
    if (isTrue(env.NETLIFY)) {
        return {
            name: 'Netlify',
            build_url: env.DEPLOY_URL,
            job_name: env.SITE_NAME,
            build_number: env.BUILD_ID
        }
    }
    // Github Actions
    if (isTrue(env.GITHUB_ACTIONS)) {
        return {
            name: 'GitHub Actions',
            build_url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
            job_name: env.GITHUB_WORKFLOW,
            build_number: env.GITHUB_RUN_ID,
        }
    }
    // Vercel
    if (isTrue(env.CI) && env.VERCEL === '1') {
        return {
            name: 'Vercel',
            build_url: `http://${env.VERCEL_URL}`,
            job_name: null,
            build_number: null,
        }
    }
    // Teamcity
    if (env.TEAMCITY_VERSION) {
        return {
            name: 'Teamcity',
            build_url: null,
            job_name: null,
            build_number: env.BUILD_NUMBER,
        }
    }
    // Concourse
    if (env.CONCOURSE || env.CONCOURSE_URL || env.CONCOURSE_USERNAME || env.CONCOURSE_TEAM) {
        return {
            name: 'Concourse',
            build_url: null,
            job_name: env.BUILD_JOB_NAME || null,
            build_number: env.BUILD_ID || null,
        }
    }
    // GoCD
    if (env.GO_JOB_NAME) {
        return {
            name: 'GoCD',
            build_url: null,
            job_name: env.GO_JOB_NAME,
            build_number: env.GO_PIPELINE_COUNTER,
        }
    }
    // CodeFresh
    if (env.CF_BUILD_ID) {
        return {
            name: 'CodeFresh',
            build_url: env.CF_BUILD_URL,
            job_name: env.CF_PIPELINE_NAME,
            build_number: env.CF_BUILD_ID,
        }
    }
    // if no matches, return null
    return null
}

// Reject anything a git ref can't legally be OR that is unsafe to propagate:
// whitespace/control chars, the git-forbidden set (~ ^ : ? * [ \), and `..`.
// This is a denylist (git ref names are otherwise permissive — `#`, `+`, `/`,
// `-`, `_`, `.` are all valid), so a legal branch name is never dropped.
// eslint-disable-next-line no-control-regex -- control chars (\x00-\x1f) are exactly what we reject
const UNSAFE_BRANCH_PATTERN = /[\x00-\x20~^:?*[\\]/

// CI-specific, namespaced branch env vars in priority order. These are unique
// to their CI provider, so reading them unconditionally is safe. Values from a
// recognised CI's own variable are trusted even when getCiInfo() can't classify
// the run (some providers set the branch var but not the marker getCiInfo keys on).
const CI_SPECIFIC_BRANCH_ENV = [
    'GITHUB_HEAD_REF',              // GitHub Actions (PR — source branch)
    'GITHUB_REF_NAME',              // GitHub Actions (push)
    'CI_COMMIT_BRANCH',             // GitLab (branch pipelines only — empty on tag pipelines)
    'CI_COMMIT_REF_NAME',           // GitLab (also set to the tag name on tag pipelines)
    'CIRCLE_BRANCH',                // CircleCI
    'TRAVIS_PULL_REQUEST_BRANCH',   // Travis (PR)
    'TRAVIS_BRANCH',                // Travis
    'BITBUCKET_BRANCH',             // Bitbucket
    'DRONE_COMMIT_BRANCH',          // Drone
    'DRONE_BRANCH',                 // Drone
    'SEMAPHORE_GIT_BRANCH',         // Semaphore
    'BUILDKITE_BRANCH',             // Buildkite
    'BUILD_SOURCEBRANCHNAME',       // Azure DevOps / VSTS (clean name)
    'BUILD_SOURCEBRANCH',           // Azure DevOps / VSTS (refs/heads/...)
    'APPVEYOR_REPO_BRANCH',         // Appveyor
    'CODEBUILD_WEBHOOK_HEAD_REF',   // AWS CodeBuild
    'bamboo_planRepository_branchName', // Bamboo
    'bamboo_repository_branch_name',    // Bamboo
    'WERCKER_GIT_BRANCH',           // Wercker
    'VERCEL_GIT_COMMIT_REF',        // Vercel
    'CF_BRANCH',                    // CodeFresh
]

// Generic, non-namespaced branch env vars. These collide with unrelated
// variables a developer might have exported locally, so they are only trusted
// when getCiInfo() confirms we are actually inside a recognised CI run.
const CI_GENERIC_BRANCH_ENV = [
    'GIT_LOCAL_BRANCH',             // Jenkins git plugin (clean)
    'BRANCH_NAME',                  // Jenkins multibranch
    'GIT_BRANCH',                   // Jenkins (often origin/<name>)
    'BRANCH',                       // Netlify / generic
]

// Strip a leading refs/heads|tags/ or origin/ prefix (Jenkins GIT_BRANCH is
// `origin/<name>`), reject HEAD and anything that isn't a legal/safe ref.
function normalizeBranchName (raw?: string | null): string | undefined {
    if (!raw) {
        return undefined
    }
    const branch = raw.trim()
        .replace(/^refs\/(heads|tags)\//, '')
        .replace(/^origin\//, '')
    if (!branch || branch.length > 256 || branch === 'HEAD' || branch.includes('..') || UNSAFE_BRANCH_PATTERN.test(branch)) {
        return undefined
    }
    return branch
}

function getBranchFromCIEnv (): string | undefined {
    for (const key of CI_SPECIFIC_BRANCH_ENV) {
        const val = normalizeBranchName(process.env[key])
        if (val) {
            return val
        }
    }
    // Generic names are only trusted inside a recognised CI — otherwise a stray
    // local `BRANCH`/`GIT_BRANCH` export would be misreported as the git branch.
    if (getCiInfo() !== null) {
        for (const key of CI_GENERIC_BRANCH_ENV) {
            const val = normalizeBranchName(process.env[key])
            if (val) {
                return val
            }
        }
    }
    return undefined
}

// Async (non-blocking) — a synchronous subprocess on getGitMetaData's hot path
// would stall the event loop. execFile takes an argv array (no shell), so the
// ref args cannot be interpreted by a shell. child_process is imported lazily
// (inside the try) so module load never touches it — keeps every test that
// partial-mocks node:child_process working, and degrades to [] if it's absent.
async function gitForEachRef (args: string[]): Promise<string[]> {
    try {
        const { execFile } = await import('node:child_process')
        // No explicit cwd → runs in process.cwd(), the actual checkout the SDK
        // is instrumenting. (git-repo-info's `.root` can point at the main repo
        // dir under a git worktree, which would resolve the wrong branch.)
        const { stdout } = await promisify(execFile)('git', ['for-each-ref', '--points-at', 'HEAD', ...args], {
            encoding: 'utf-8', timeout: 3000
        })
        return stdout.split('\n').map(s => s.trim()).filter(Boolean)
    } catch {
        // best-effort — degrade silently (git missing, not a repo, timeout, …)
        return []
    }
}

const pickBranch = (lines: string[]): string | undefined => {
    for (const line of lines) {
        if (line === 'HEAD') {
            continue    // refs/remotes/<remote>/HEAD → skip the symbolic pointer
        }
        const branch = normalizeBranchName(line)
        if (branch) {
            return branch
        }
    }
    return undefined
}

// Best-effort CI-agnostic fallback: the branch whose tip is the checked-out
// commit. Resolves detached-HEAD checkouts where the commit is a branch tip
// (the common merge-to-master → CI-builds-master case). Never throws.
// Local heads are queried (and returned) before remotes; each format strips the
// ref prefix via lstrip so the value is a bare branch name for ANY remote, not
// just `origin`. Lazy — the remotes query only runs if no local head matched.
async function getBranchFromGit (): Promise<string | undefined> {
    const fromHeads = pickBranch(await gitForEachRef(['--format=%(refname:lstrip=2)', 'refs/heads']))
    if (fromHeads) {
        return fromHeads
    }
    return pickBranch(await gitForEachRef(['--format=%(refname:lstrip=3)', 'refs/remotes']))
}

export async function getGitMetaData () {
    const info: GitRepoInfo = gitRepoInfo()
    if (!info.commonGitDir) {
        return
    }
    const { remote } = await pGitconfig(info.commonGitDir)
    const remotes = remote ? Object.keys(remote).map(remoteName =>  ({ name: remoteName, url: remote[remoteName].url })) : []

    // git-repo-info reads branch from .git/HEAD; on a detached HEAD (the default
    // for most CI checkouts, e.g. `git checkout <sha>`) it returns no branch.
    // Precedence: explicit BROWSERSTACK_GIT_BRANCH override (wins even over a
    // git-repo-info-resolved branch, so it can correct a mis-resolved one) →
    // git-repo-info → CI branch env vars → branch whose tip is HEAD. Keeps builds
    // in branch-based dashboards/filters. Ref: SDK-7009.
    let branch = normalizeBranchName(process.env.BROWSERSTACK_GIT_BRANCH) || info.branch
    if (!branch) {
        branch = getBranchFromCIEnv() ?? (await getBranchFromGit()) ?? info.branch
    }

    let gitMetaData : GitMetaData = {
        name: 'git',
        sha: info.sha,
        short_sha: info.abbreviatedSha,
        branch: branch,
        tag: info.tag,
        committer: info.committer,
        committer_date: info.committerDate,
        author: info.author,
        author_date: info.authorDate,
        commit_message: info.commitMessage,
        root: info.root,
        common_git_dir: info.commonGitDir,
        worktree_git_dir: info.worktreeGitDir,
        last_tag: info.lastTag,
        commits_since_last_tag: info.commitsSinceLastTag,
        remotes: remotes
    }

    gitMetaData = checkAndTruncateVCSInfo(gitMetaData)

    return gitMetaData
}

export function getUniqueIdentifier(test: Frameworks.Test, framework?: string): string {
    if (framework === 'jasmine') {
        return test.fullName
    }

    let parentTitle = test.parent
    // Sometimes parent will be an object instead of a string
    if (typeof parentTitle === 'object') {
        parentTitle = (parentTitle as { title: string }).title
    }
    return `${parentTitle} - ${test.title}`
}

export function getUniqueIdentifierForCucumber(world: ITestCaseHookParameter): string {
    return world.pickle.uri + '_' + world.pickle.astNodeIds.join(',')
}

// Load Testing Service (LTS) gating helpers — mirror of bstack_utils/helper.py
// is_load_testing_session() / get_lts_session_id() in browserstack-python-sdk
// (branch LTS-tra-python-support). LTS pod-iterations export
// BROWSERSTACK_LTS_SESSION_ID before invoking the test runner; presence of
// that env var is the single source of truth for "this run is an LTS pod
// iteration". Optional BROWSERSTACK_LTS=true|1 lets the runner opt-in without
// supplying a session id (useful for local repro).
export function isLoadTestingSession(): boolean {
    if (process.env[BROWSERSTACK_LTS_SESSION_ID]) {
        return true
    }
    const flag = process.env[BROWSERSTACK_LTS]
    return flag === 'true' || flag === '1'
}

export function getLtsSessionId(): string {
    return process.env[BROWSERSTACK_LTS_SESSION_ID] || ''
}

export function getCloudProvider(browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser): string {
    // NOTE: do NOT branch on isLoadTestingSession() here. getCloudProvider is
    // shared with Automate-side guards (automateModule onBefore/onAfterTest,
    // webdriverIOModule KEY_IS_BROWSERSTACK_HUB, accessibility-handler,
    // service.ts) — flipping it to 'browserstack' under LTS would make
    // isBrowserstackSession() return true for local-Selenium pod sessions,
    // causing markSessionName / markSessionStatus to PUT against Automate
    // REST APIs with session ids that don't exist there. TestHub-reporting
    // callers that need 'browserstack' under LTS derive it locally with
    // `isLoadTestingSession() ? 'browserstack' : getCloudProvider(browser)`
    // (see reporter.ts, insights-handler.ts).
    if (browser && 'instances' in browser) {
        // Loop through all instances
        for (const instanceName of browser.instances) {
            const instance = (browser as WebdriverIO.MultiRemoteBrowser).getInstance(instanceName)
            if (instance.options && instance.options.hostname && instance.options.hostname.includes('browserstack')) {
                return 'browserstack'
            }
        }
    } else if (browser.options && browser.options.hostname && browser.options.hostname.includes('browserstack')) { // Single browser instance
        return 'browserstack'
    }
    return 'unknown_grid'
}

export function isBrowserstackSession(browser?: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser) {
    return browser && getCloudProvider(browser).toLowerCase() === 'browserstack'
}

export function getScenarioExamples(world: ITestCaseHookParameter) {
    const scenario = world.pickle

    // no examples present
    if ((scenario.astNodeIds && scenario.astNodeIds.length <= 1) || scenario.astNodeIds === undefined) {
        return
    }

    const pickleId: string = scenario.astNodeIds[0]
    const examplesId: string = scenario.astNodeIds[1]
    const gherkinDocumentChildren = world.gherkinDocument.feature?.children

    let examples: string[] = []

    gherkinDocumentChildren?.forEach(child => {
        if (child.rule) {
            // handle if rule is present
            child.rule.children.forEach(childLevel2 => {
                if (childLevel2.scenario && childLevel2.scenario.id === pickleId && childLevel2.scenario.examples) {
                    const passedExamples = childLevel2.scenario.examples.flatMap((val) => (val.tableBody)).find((item) => item.id === examplesId)?.cells.map((val) => (val.value))
                    if (passedExamples) {
                        examples = passedExamples
                    }
                }
            })
        } else if (child.scenario && child.scenario.id === pickleId && child.scenario.examples) {
            // handle if scenario outside rule
            const passedExamples = child.scenario.examples.flatMap((val) => (val.tableBody)).find((item) => item.id === examplesId)?.cells.map((val) => (val.value))
            if (passedExamples) {
                examples = passedExamples
            }
        }
    })

    if (examples.length) {
        return examples
    }
    return
}

export function removeAnsiColors(message: string): string {
    if (!message) {
        return ''
    }
    // https://stackoverflow.com/a/29497680
    // eslint-disable-next-line no-control-regex
    return message.replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '')
}

export function getLogTag(eventType: string): string {
    if (eventType === 'TestRunStarted' || eventType === 'TestRunFinished') {
        return 'Test_Upload'
    } else if (eventType === 'HookRunStarted' || eventType === 'HookRunFinished') {
        return 'Hook_Upload'
    } else if (eventType === 'ScreenshotCreated') {
        return 'Screenshot_Upload'
    } else if (eventType === 'LogCreated') {
        return 'Log_Upload'
    }
    return 'undefined'
}

// get hierarchy for a particular test (called by reporter for skipped tests)
export function getHierarchy(fullTitle?: string) {
    if (!fullTitle) {
        return []
    }
    return fullTitle.split('.').slice(0, -1)
}

export function getHookType (hookName: string): string {
    if (hookName.startsWith('"before each"')) {
        return 'BEFORE_EACH'
    } else if (hookName.startsWith('"before all"')) {
        return 'BEFORE_ALL'
    } else if (hookName.startsWith('"after each"')) {
        return 'AFTER_EACH'
    } else if (hookName.startsWith('"after all"')) {
        return 'AFTER_ALL'
    }
    return 'unknown'
}

export function isScreenshotCommand (args: BeforeCommandArgs | AfterCommandArgs) {
    return args.endpoint && args.endpoint.includes('/screenshot')
}

export function isBStackSession(config: Options.Testrunner) {
    if (typeof config.user === 'string' && typeof config.key === 'string' && config.key.length === 20) {
        return true
    }
    return false
}

export function isBrowserstackInfra(config: BrowserstackConfig & Options.Testrunner, caps?: Capabilities.BrowserStackCapabilities): boolean {
    // this is a utility function to check if the basic session or multi remote session is running on Browserstack, mainly by checking the hostname parameter in the given config
    // In case hostname is not present anywhere in the config, it returns true by default as hostname is not a mandatory parameter in the config

    const isBrowserstack = (str: string ): boolean => {
        return str === 'browserstack.com' || str.endsWith('.browserstack.com')
    }

    if ((config.hostname) && !isBrowserstack(config.hostname)) {
        return false
    }

    if (caps && typeof caps === 'object') {
        if (Array.isArray(caps)) {
            for (const capability of caps) {
                if (((capability as Options.Testrunner).hostname) && !isBrowserstack((capability as Options.Testrunner).hostname as string)) {
                    return false
                }
            }
        } else {
            for (const key in caps) {
                const capability = caps[key as keyof Capabilities.BrowserStackCapabilities]
                if (((capability as Options.Testrunner).hostname) && !isBrowserstack((capability as Options.Testrunner).hostname as string)) {
                    return false
                }
            }
        }
    }

    if (!isBStackSession(config)) {
        return false
    }

    return true
}

export function shouldAddServiceVersion(config: Options.Testrunner, testObservability?: boolean, caps?: Capabilities.BrowserStackCapabilities): boolean {
    if ((config.services && config.services.toString().includes('chromedriver') && testObservability !== false) || !isBrowserstackInfra(config, caps)) {
        return false
    }
    return true
}

export async function batchAndPostEvents (eventUrl: string, kind: string, data: UploadType[]) {
    if (!process.env[TESTOPS_BUILD_COMPLETED_ENV]) {
        throw new Error('Build not completed yet')
    }

    const jwtToken = process.env[BROWSERSTACK_TESTHUB_JWT]
    if (!jwtToken) {
        throw new Error('Missing authentication Token')
    }

    try {
        const url = `${APIUtils.DATA_ENDPOINT}/${eventUrl}`
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                ...DEFAULT_REQUEST_CONFIG.headers,
                'Authorization': `Bearer ${jwtToken}`
            },
            body: JSON.stringify(data)
        })
        // read as text first: error responses (401/5xx) and empty bodies are not JSON, and a blind
        // response.json() surfaced them as a misleading "Unexpected end of JSON input"
        const responseBody = await response.text()
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} ${response.statusText}${responseBody ? ` — ${responseBody.slice(0, 300)}` : ' (empty body)'}`)
        }
        BStackLogger.debug(`[${kind}] Success response: ${responseBody}`)
    } catch (error) {
        BStackLogger.debug(`[${kind}] EXCEPTION IN ${kind} REQUEST TO TEST REPORTING AND ANALYTICS : ${error}`)
        throw new Error('Exception in request ' + error)
    }
}

export function getObservabilityUser(options: BrowserstackConfig & Options.Testrunner, config: Options.Testrunner) {
    if (process.env.BROWSERSTACK_USERNAME) {
        return process.env.BROWSERSTACK_USERNAME
    }
    if (options.testObservabilityOptions && options.testObservabilityOptions.user) {
        return options.testObservabilityOptions.user
    }
    return config.user
}

export function getObservabilityKey(options: BrowserstackConfig & Options.Testrunner, config: Options.Testrunner) {
    if (process.env.BROWSERSTACK_ACCESS_KEY) {
        return process.env.BROWSERSTACK_ACCESS_KEY
    }
    if (options.testObservabilityOptions && options.testObservabilityOptions.key) {
        return options.testObservabilityOptions.key
    }
    return config.key
}

export function getObservabilityProject(options: BrowserstackConfig & Options.Testrunner, bstackProjectName?: string) {
    if (process.env.TEST_OBSERVABILITY_PROJECT_NAME) {
        return process.env.TEST_OBSERVABILITY_PROJECT_NAME
    }
    if (options.testObservabilityOptions && options.testObservabilityOptions.projectName) {
        return options.testObservabilityOptions.projectName
    }
    return bstackProjectName
}

export function getObservabilityBuild(options: BrowserstackConfig & Options.Testrunner, bstackBuildName?: string) {
    if (process.env.TEST_OBSERVABILITY_BUILD_NAME) {
        return process.env.TEST_OBSERVABILITY_BUILD_NAME
    }
    if (options.testObservabilityOptions && options.testObservabilityOptions.buildName) {
        return options.testObservabilityOptions.buildName
    }
    return bstackBuildName || path.basename(path.resolve(process.cwd()))
}

export function getObservabilityBuildTags(options: BrowserstackConfig & Options.Testrunner, bstackBuildTag?: string): string[] {
    if (process.env.TEST_OBSERVABILITY_BUILD_TAG) {
        return process.env.TEST_OBSERVABILITY_BUILD_TAG.split(',')
    }
    if (options.testObservabilityOptions && options.testObservabilityOptions.buildTag) {
        return options.testObservabilityOptions.buildTag
    }
    if (bstackBuildTag) {
        return [bstackBuildTag]
    }
    return []
}

export function getTestPlanId(options: BrowserstackConfig & Options.Testrunner): string | undefined {
    if (process.env[BROWSERSTACK_TEST_PLAN_ID]) {
        return process.env[BROWSERSTACK_TEST_PLAN_ID]
    }
    const CLI_ARG = '--browserstack.testManagementOptions.testPlanId'
    const argIndex = process.argv.indexOf(CLI_ARG)
    if (argIndex !== -1 && process.argv[argIndex + 1]) {
        return process.argv[argIndex + 1]
    }
    const argWithEquals = process.argv.find((arg) => arg.startsWith(`${CLI_ARG}=`))
    if (argWithEquals) {
        return argWithEquals.split('=')[1]
    }
    const testPlanId = options.testManagementOptions?.testPlanId
    if (typeof testPlanId === 'string' && testPlanId.trim().length > 0) {
        return testPlanId.trim()
    }
    return undefined
}

export function getBrowserStackUser(config: Options.Testrunner) {
    if (process.env.BROWSERSTACK_USERNAME) {
        return process.env.BROWSERSTACK_USERNAME as string
    }
    return config.user as string
}

export function getBrowserStackKey(config: Options.Testrunner) {
    if (process.env.BROWSERSTACK_ACCESS_KEY) {
        return process.env.BROWSERSTACK_ACCESS_KEY
    }
    return config.key
}

// Sessions authenticate with config.user, but the CLI / Test Reporting build prefers the
// env credentials, then testObservabilityOptions.user — a mismatch splits one run across two accounts.
export function getCredentialMismatchWarning(options: BrowserstackConfig & Options.Testrunner, config: Options.Testrunner): string | undefined {
    const hubUser = config.user
    if (typeof hubUser !== 'string' || hubUser.length === 0) {
        return undefined
    }

    let source: string | undefined
    let reportingUser: string | undefined
    for (const envVar of ['BROWSERSTACK_USERNAME', 'BROWSERSTACK_USER_NAME']) {
        if (process.env[envVar]) {
            source = `the ${envVar} environment variable`
            reportingUser = process.env[envVar]
            break
        }
    }
    if (!source && options.testObservabilityOptions?.user) {
        source = 'testObservabilityOptions.user'
        reportingUser = options.testObservabilityOptions.user
    }

    if (!source || reportingUser === hubUser) {
        return undefined
    }

    return `BrowserStack credential mismatch: the \`user\` in your WebdriverIO config and ${source} point to different BrowserStack accounts. ` +
        `Test sessions are created with the config \`user\`, but Test Reporting & Analytics builds are created with ${source}, ` +
        'so this run\'s test results will not appear under the same account as its sessions. ' +
        `Use the same BrowserStack credentials in both places (or remove ${source}) to see them together.`
}

export function isUndefined(value: unknown) {
    let res = (value === undefined || value === null)
    if (typeof value === 'string') {
        res = res || value === ''
    }
    return res
}

export function isTrue(value?: unknown) {
    return (value + '').toLowerCase() === 'true'
}

export function isFalse(value?: unknown) {
    return (value + '').toLowerCase() === 'false'
}

/**
 * skipAppOverride validation chokepoint — ported from the Node SDK's
 * validateSkipAppOverride (helper.js) / Java BrowserStackJavaAgent.processAppOptions.
 * Called ONCE from the launcher (main process, pre-session). Emits the fixed warning,
 * handles the three edge cases, and clears the app on conflict so it is neither uploaded
 * nor injected. There is NO Tier-2 branch: every WebdriverIO test framework
 * (mocha/jasmine/cucumber) supports App Automate.
 *
 * The standard warning and the edge-2 error are verbatim with the other BrowserStack SDKs
 * (BrowserStackJavaAgent#processAppOptions). The edge-1 conflict warning is INTENTIONALLY adapted for
 * WebdriverIO — it says "browserstack service options" (where WDIO reads `app`), not "browserstack.yml" —
 * so please do NOT "fix" it back to the yml wording to match the other SDKs.
 * Graceful: never throws except the deliberate edge-2 config error (explicit false + no app),
 * which fires pre-session so the run aborts cleanly.
 *
 * Mutates `options.app` (edge-1). 3-state via isTrue/isFalse — never `!options.skipAppOverride`.
 */
export function validateSkipAppOverride(options?: BrowserstackConfig & BrowserstackOptions) {
    if (isUndefined(options)) {
        return
    }

    const skipAppOverride = (options as BrowserstackConfig).skipAppOverride
    const alreadyWarned = isTrue(process.env.BROWSERSTACK_SKIP_APP_OVERRIDE_WARNED)

    // Standard warning — fires whenever skipAppOverride is true, before any edge return.
    if (isTrue(skipAppOverride) && !alreadyWarned) {
        BStackLogger.warn('[BrowserStack] \'skipAppOverride: true\' is set. The SDK will treat this session as App Automate and will NOT manage app upload or inject app capabilities. If you intended to run an Automate (browser/website) session, remove \'skipAppOverride\' — leaving it set will cause Automate sessions to behave incorrectly.')
        process.env.BROWSERSTACK_SKIP_APP_OVERRIDE_WARNED = 'true'
    }

    // Edge 1: app specified + skipAppOverride:true → warn, clear the app so it is not
    // uploaded/injected, proceed App Automate.
    if (isTrue(skipAppOverride) && !isUndefined((options as BrowserstackConfig).app)) {
        BStackLogger.warn('Conflict detected. skipAppOverride: true is active; ignoring the app provided in the browserstack service options.')
        ;(options as BrowserstackConfig).app = undefined
        return
    }

    // Edge 2: app not specified + skipAppOverride explicitly false → pre-session config error.
    if (isFalse(skipAppOverride) && isUndefined((options as BrowserstackConfig).app)) {
        throw new Error('App capability is missing. When skipAppOverride is set to \'false\', a valid app capability (hash/shareable id/path/custom_id) must be provided.')
    }

    // Edge 3 (and default): unset + no app → unchanged behavior (no-op).
}

export function frameworkSupportsHook(hook: string, framework?: string) {
    if (framework === 'mocha' && (hook === 'before' || hook === 'after' || hook === 'beforeEach' || hook === 'afterEach')) {
        return true
    }

    if (framework === 'cucumber') {
        return true
    }

    return false
}

export const patchConsoleLogs = o11yErrorHandler(() => {
    const BSTestOpsPatcher = new logPatcher({})

    Object.keys(consoleHolder).forEach((method: keyof typeof console) => {
        if (!(method in console) || method === 'Console' || typeof console[method] !== 'function') {
            BStackLogger.debug(`Skipping method: ${method}, exists: ${method in console}, type: ${typeof console[method]}`)
            return
        }
        const origMethod: Function = console[method].bind(console)

        console[method] = (...args: unknown[]) => {
            try {
                if (!Object.keys(BSTestOpsPatcher).includes(method)) {
                    origMethod(...args)
                } else {
                    origMethod(...args);
                    (BSTestOpsPatcher as any)[method](...args)
                }
            } catch (error) {
                BStackLogger.debug(`Error while patching console logs : ${error}`)
                origMethod(...args)
            }
        }
    })
})

export function getFailureObject(error: string|Error) {
    const stack = (error as Error).stack
    const message = typeof error === 'string' ? error : error.message
    const backtrace = stack ? removeAnsiColors(stack.toString()) : ''

    return {
        failure: [{ backtrace: [backtrace] }],
        failure_reason: removeAnsiColors(message.toString()),
        failure_type: message ? (message.toString().match(/AssertionError/) ? 'AssertionError' : 'UnhandledError') : null
    }
}

export const sleep = (ms = 100) => new Promise((resolve) => setTimeout(resolve, ms))

export interface UploadLogsOptions {
    /* opt-out, mirroring the Node SDK's `disableAutoCaptureLogs` */
    disableAutoCaptureLogs?: boolean
    /* parsed wdio config, used to locate the user's config file */
    config?: Options.Testrunner
}

export async function uploadLogs(user: string | undefined, key: string | undefined, clientBuildUuid: string, options: UploadLogsOptions = {}) {
    // Manual instrumentation: tag every return path on the SDK_UPLOAD_LOGS event so
    // the metric identifies the specific reason logs were not uploaded (no creds,
    // per-file copy failure, upload no-response, exception). measureWrapper would
    // otherwise mark all non-throwing paths as success.
    const eventName = PERFORMANCE_SDK_EVENTS.EVENTS.SDK_UPLOAD_LOGS
    let success = true
    let failure: string | undefined
    // Staging dir for the archive. Created per run: the previous fixed `tmpdir()/logs.tar`
    // names meant two concurrent wdio runs on one CI host clobbered and unlinked each
    // other's archives, and a source file that already lived in tmpdir was copied onto
    // itself and then deleted by cleanup.
    let stagingDir: string | undefined
    PerformanceTester.start(eventName)

    try {
        // isAutoCaptureLogsDisabled (not options.disableAutoCaptureLogs) so the detached
        // cleanup process — which calls this with no options — still honours the opt-out
        // via the env var the launcher publishes.
        if (isAutoCaptureLogsDisabled(options)) {
            success = false
            failure = 'skipped: disableAutoCaptureLogs=true'
            BStackLogger.debug('Skipping log upload, auto-capture is disabled')
            return
        }

        if (!user || !key) {
            success = false
            failure = 'skipped: missing_credentials'
            BStackLogger.debug('Uploading logs failed due to no credentials')
            return
        }

        stagingDir = fs.mkdtempSync(path.join(tmpdir(), 'bstack-wdio-logs-'))
        const tmpDir = stagingDir
        const tarPath = path.join(tmpDir, 'logs.tar')
        const tarGzPath = path.join(tmpDir, 'logs.tar.gz')

        // Archive entries are keyed by basename, so two sources sharing one basename would
        // silently overwrite each other — reachable now that user-supplied config paths
        // (e.g. configs/wdio.conf.ts + shared/wdio.conf.ts) join the archive.
        // Same helper collectConfigFilesForUpload uses, so the two cannot disagree.
        const takenNames = new Set<string>(['logs.tar', 'logs.tar.gz'])
        const copiedFileNames: string[] = []
        const archiveAddFailures: string[] = []
        const uniqueName = (filePath: string): string => dedupeEntryName(filePath, takenNames)

        // SDK-7250: the user's wdio config (and the local files it imports), credential-scrubbed.
        // Soft-failure by design — a config we cannot read or locate must never stop the
        // log upload; the reason is recorded on the event instead.
        const { files: configFiles, failures: configFailures, strategy } = collectConfigFilesForUpload(options.config)

        // package.json gives triage the framework/service versions, which the archive carried
        // before this change. It goes through the same redaction as the configs rather than
        // being copied verbatim: `scripts` routinely embed tokens (`--token=ghp_...`), and the
        // walk-up can select a monorepo-root manifest broader than the test project. Ordinary
        // dependency/version lines are unaffected by the scrub.
        // snapshot before package.json joins the list, so counts and names stay honest
        const capturedConfigNames = configFiles.map(f => f.name)

        const packageJsonPath = findPackageJsonForUpload()
        if (packageJsonPath) {
            try {
                configFiles.push({
                    name: path.basename(packageJsonPath),
                    sourcePath: packageJsonPath,
                    content: redactSensitiveContent(fs.readFileSync(packageJsonPath, 'utf8'))
                })
            } catch (pkgErr) {
                configFailures.push(`package.json: ${(pkgErr as Error)?.message || String(pkgErr)}`)
            }
        }
        for (const configFile of configFiles) {
            try {
                const entryName = uniqueName(configFile.name)
                fs.writeFileSync(path.join(tmpDir, entryName), configFile.content)
                copiedFileNames.push(entryName)
            } catch (writeErr) {
                const msg = (writeErr as Error)?.message || String(writeErr)
                configFailures.push(`${configFile.name}: ${msg}`)
            }
        }
        // Logged separately from package.json: `configFiles` has the manifest appended to it,
        // and `strategy` is undefined on every failure path, so a combined line reads
        // "Auto-captured 1 config file(s) via undefined: package.json" — i.e. it claims a
        // capture succeeded in exactly the case where none did.
        if (capturedConfigNames.length > 0) {
            BStackLogger.debug(`Auto-captured ${capturedConfigNames.length} config file(s) via ${strategy}: ${capturedConfigNames.join(', ')}`)
        } else {
            BStackLogger.debug(`No wdio config captured${strategy ? ` (strategy ${strategy})` : ''}`)
        }
        if (packageJsonPath) {
            BStackLogger.debug(`Auto-captured package.json from ${relativeDirToCwd(path.dirname(packageJsonPath))}`)
        }
        if (configFailures.length > 0 && failure === undefined) {
            // Warning only — `success` stays true so a missing config never reads as a
            // failed log upload (same contract as the Node SDK's `redaction_failed`).
            failure = `config_capture: ${configFailures.join('; ')}`.substring(0, 300)
        }

        // The service log is snapshotted LAST, deliberately. Everything above -- the resolution
        // strategy, what was captured, and any capture failures -- is written to that log
        // first, so it is inside the copy that ships. Copying earlier is why those lines used
        // to exist only in the developer's local file and never in the downloaded bundle.
        //
        // Ordering alone is not enough: BStackLogger writes through an async WriteStream, so
        // those lines are still buffered at this point. Flush before copying or the shipped
        // copy is silently missing its tail (verified against a downloaded bundle).
        await BStackLogger.flushLogFile()

        const filesToArchive = [
            BStackLogger.logFilePath,
            CLI_DEBUG_LOGS_FILE,
        ].filter((f): f is string => Boolean(f) && fs.existsSync(f as string))

        for (const f of filesToArchive) {
            try {
                const entryName = uniqueName(f)
                fs.copyFileSync(f, path.join(tmpDir, entryName))
                copiedFileNames.push(entryName)
            } catch (copyErr) {
                const msg = (copyErr as Error)?.message || String(copyErr)
                archiveAddFailures.push(`${path.basename(f)}: ${msg}`)
            }
        }

        if (archiveAddFailures.length > 0) {
            success = false
            failure = `archive_add_failed [${archiveAddFailures.length}]: ${archiveAddFailures.join('; ')}`.substring(0, 300)
        }

        BStackLogger.debug(`Auto-capture archive entries: ${copiedFileNames.join(', ')}`)

        await create(
            {
                file: tarPath,
                cwd: tmpDir,
                portable: true,
                noDirRecurse: true
            },
            copiedFileNames
        )

        await new Promise<void>((resolve, reject) => {
            const source = fs.createReadStream(tarPath)
            const dest = fs.createWriteStream(tarGzPath)
            const gzip = zlib.createGzip({ level: 1 })

            source.pipe(gzip).pipe(dest)
            dest.on('finish', resolve)
            dest.on('error', reject)
        })

        const formData = new FormData()
        // openAsBlob (Node >=20) returns a Blob backed by a file descriptor — undici
        // streams from disk during the upload instead of materialising the full archive
        // in V8 heap (which readFileSync + new Blob([Buffer]) would do twice).
        // Node 18.20 (still supported per `engines`) lacks fs.openAsBlob, so fall back
        // to reading the (small) log archive into a Blob there.
        const file = typeof fs.openAsBlob === 'function'
            ? await fs.openAsBlob(tarGzPath, { type: 'application/x-gzip' })
            : new Blob([fs.readFileSync(tarGzPath)], { type: 'application/x-gzip' })
        formData.append('data', file, 'logs.tar.gz')
        formData.append('clientBuildUuid', clientBuildUuid)

        const auth = Buffer.from(`${user}:${key}`).toString('base64')
        const requestOptions: RequestInit = {
            body: formData as BodyInit,
            headers: {
                'Authorization': `Basic ${auth}`
            }
        }

        const response = await nodeRequest(
            'POST', UPLOAD_LOGS_ENDPOINT, requestOptions, APIUtils.UPLOAD_LOGS_ADDRESS
        )

        // Staging dir (archive + every copied/redacted entry) is removed in `finally`.

        // Delete the SDK CLI log file after upload
        if (fs.existsSync(CLI_DEBUG_LOGS_FILE)) {
            fs.unlinkSync(CLI_DEBUG_LOGS_FILE)
        }

        if (!response) {
            // nodeRequest swallows errors for the log-upload path and returns undefined;
            // record the silent upload failure on the metric.
            success = false
            failure = 'upload_no_response'
        } else if (response.status && response.status !== 'success') {
            // Server-side rejection (e.g. "File not attached") — response is truthy
            // but the upload didn't actually land.
            success = false
            failure = `upload_status: ${response.status}${response.message ? ' - ' + String(response.message).slice(0, 200) : ''}`
        }

        return response
    } catch (error) {
        success = false
        failure = `uploadLogs exception: ${getErrorString(error)}`
        BStackLogger.error(`Error while uploading logs: ${getErrorString(error)}`)
        return null
    } finally {
        if (stagingDir) {
            try {
                fs.rmSync(stagingDir, { recursive: true, force: true })
            } catch (cleanupErr) {
                BStackLogger.debug(`Failed to clean up log staging dir ${stagingDir}: ${getErrorString(cleanupErr)}`)
            }
        }
        PerformanceTester.end(eventName, success, failure)
    }
}

export const isObject = (object: unknown) => {
    return object !== null && typeof object === 'object' && !Array.isArray(object)
}

export const ObjectsAreEqual = (object1: object, object2: object) => {
    const objectKeys1 = Object.keys(object1)
    const objectKeys2 = Object.keys(object2)
    if (objectKeys1.length !== objectKeys2.length) {
        return false
    }
    for (const key of objectKeys1) {
        const value1 = object1[key as keyof typeof object1]
        const value2 = object2[key as keyof typeof object1]
        const isBothAreObjects = isObject(value1) && isObject(value2)
        if ((isBothAreObjects && !ObjectsAreEqual(value1, value2)) || (!isBothAreObjects && value1 !== value2)) {
            return false
        }
    }
    return true
}

export const getPlatformVersion = o11yErrorHandler(function getPlatformVersion(caps: WebdriverIO.Capabilities, userCaps: WebdriverIO.Capabilities) {
    if (!caps && !userCaps) {
        return undefined
    }

    const bstackOptions = (userCaps)?.['bstack:options']
    const keys = ['platformVersion', 'platform_version', 'osVersion', 'os_version']

    for (const key of keys) {
        if (caps?.[key as keyof WebdriverIO.Capabilities]) {
            BStackLogger.debug(`Got ${key} from driver caps`)
            return String(caps?.[key as keyof WebdriverIO.Capabilities])
        } else if (bstackOptions && bstackOptions?.[key as keyof Capabilities.BrowserStackCapabilities]) {
            BStackLogger.debug(`Got ${key} from user bstack options`)
            return String(bstackOptions?.[key as keyof Capabilities.BrowserStackCapabilities])
        } else if (userCaps[key as keyof WebdriverIO.Capabilities]) {
            BStackLogger.debug(`Got ${key} from user caps`)
            return String(userCaps[key as keyof WebdriverIO.Capabilities])
        }
    }
    return undefined
})

/**
 * Resolve a stable, human-readable device identifier for the
 * `device` field on test_run integrations payloads.
 *
 * TestHub dedupes test_runs by a hash that includes `device`. For
 * App-Automate flows that pass a regex device request (e.g. `.*Pixel.*`)
 * across multiple platforms, the SDK previously sent the input regex
 * string, causing two parallel sessions on physically different devices
 * to collide on the hash and merge. This helper prefers the Appium
 * server-resolved fields (`deviceModel` / `appium:deviceModel`) before
 * falling back to the requested capabilities.
 *
 * Multiremote: `driverCaps` for a `MultiRemoteBrowser` is a map of
 * `{instanceName: WebdriverIO.Capabilities, …}` rather than flat caps;
 * the helper detects that shape and walks each instance.
 *
 * @param driverCaps - live driver capabilities (`browser.capabilities`)
 *                     where Appium server-resolved fields are populated
 * @param requestedCaps - user-requested capabilities (runner caps / yml)
 *                        used as a fallback
 */
export const getResolvedDeviceName = o11yErrorHandler(function getResolvedDeviceName(
    driverCaps?: WebdriverIO.Capabilities | Record<string, { capabilities?: WebdriverIO.Capabilities }>,
    requestedCaps?: WebdriverIO.Capabilities | Record<string, { capabilities?: WebdriverIO.Capabilities }>,
): string | undefined {
    const flattenMultiremote = (
        caps: WebdriverIO.Capabilities | Record<string, { capabilities?: WebdriverIO.Capabilities }> | undefined,
    ): WebdriverIO.Capabilities[] => {
        if (!caps) {return []}
        const obj = caps as Record<string, unknown>
        if (obj.deviceModel || obj['appium:deviceModel'] || obj.deviceName || obj['bstack:options']) {
            // looks like flat caps
            return [caps as WebdriverIO.Capabilities]
        }
        // looks like a multiremote map: {instanceName: {capabilities: {...}}}
        return Object.values(obj)
            .filter((v): v is { capabilities?: WebdriverIO.Capabilities } =>
                v !== null && typeof v === 'object' && 'capabilities' in (v as object))
            .map(v => v.capabilities as WebdriverIO.Capabilities)
            .filter(Boolean)
    }

    const sources: WebdriverIO.Capabilities[] = [
        ...flattenMultiremote(driverCaps),
        ...flattenMultiremote(requestedCaps),
    ]
    if (!sources.length) {return undefined}

    const pickString = (obj: Record<string, unknown> | undefined, key: string): string | undefined => {
        const v = obj?.[key]
        return typeof v === 'string' && v.length > 0 ? v : undefined
    }
    // Precedence: prefer Appium server-resolved deviceModel; fall back through
    // requested cap variants. `bstack:options.deviceName` is the user's regex
    // for App-Automate runs, kept as a fallback for the non-resolved case.
    const paths: Array<(c: Record<string, unknown>) => string | undefined> = [
        c => pickString(c, 'deviceModel'),
        c => pickString(c, 'appium:deviceModel'),
        c => pickString(c['bstack:options'] as Record<string, unknown> | undefined, 'deviceName'),
        c => pickString(c, 'appium:deviceName'),
        c => pickString(c, 'deviceName'),
    ]
    for (const path of paths) {
        for (const src of sources) {
            const v = path(src as unknown as Record<string, unknown>)
            if (v) {return v}
        }
    }
    return undefined
})

export const getBasicAuthHeader = (username: string, password: string) => {
    const encodedAuth = Buffer.from(`${username}:${password}`, 'utf8').toString('base64')
    return `Basic ${encodedAuth}`
}

export const isObjectEmpty = (objectName: unknown) => {
    return (
        objectName &&
        Object.keys(objectName).length === 0 &&
        objectName.constructor === Object
    )
}

export const getErrorString = (err: unknown) => {
    if (!err) {
        return undefined
    }
    if (typeof err === 'string') {
        return  err // works, `e` narrowed to string
    } else if (err instanceof Error) {
        return err.message // works, `e` narrowed to Error
    }
}

export function truncateString(field: string, truncateSizeInBytes: number): string {
    try {
        const bufferSizeInBytes = Buffer.from(GIT_META_DATA_TRUNCATED).length

        const fieldBufferObj = Buffer.from(field)
        const lenOfFieldBufferObj = fieldBufferObj.length
        const finalLen = Math.ceil(lenOfFieldBufferObj - truncateSizeInBytes - bufferSizeInBytes)
        if (finalLen > 0) {
            const truncatedString = fieldBufferObj.subarray(0, finalLen).toString() + GIT_META_DATA_TRUNCATED
            return truncatedString
        }
    } catch (error) {
        BStackLogger.debug(`Error while truncating field, nothing was truncated here: ${error}`)
    }
    return field
}

export function getSizeOfJsonObjectInBytes(jsonData: GitMetaData): number {
    try {
        const buffer = Buffer.from(JSON.stringify(jsonData))

        return buffer.length
    } catch (error) {
        BStackLogger.debug(`Something went wrong while calculating size of JSON object: ${error}`)
    }

    return -1
}

export function checkAndTruncateVCSInfo(gitMetaData: GitMetaData): GitMetaData {
    const gitMetaDataSizeInBytes = getSizeOfJsonObjectInBytes(gitMetaData)

    if (gitMetaDataSizeInBytes && gitMetaDataSizeInBytes > MAX_GIT_META_DATA_SIZE_IN_BYTES) {
        const truncateSize = gitMetaDataSizeInBytes - MAX_GIT_META_DATA_SIZE_IN_BYTES
        const truncatedCommitMessage = truncateString(gitMetaData.commit_message, truncateSize)
        gitMetaData.commit_message = truncatedCommitMessage
        BStackLogger.info(`The commit has been truncated. Size of commit after truncation is ${ getSizeOfJsonObjectInBytes(gitMetaData) / 1024 } KB`)
    }

    return gitMetaData
}

export function isTurboScale(options: (BrowserstackConfig & BrowserstackOptions) | undefined): boolean {
    return Boolean(options?.turboScale)
}

export function getObservabilityProduct(options: (BrowserstackConfig & BrowserstackOptions) | undefined, isAppAutomate: boolean | undefined): string {
    return isAppAutomate
        ? 'app-automate'
        : (isTurboScale(options) ? 'turboscale' : 'automate')
}

type PollingResult = {
    data: any;
    headers: Record<string, any>;
    message?: string; // Optional message for timeout cases
}

export async function pollApi(
    url: string,
    params: Record<string, any>,
    headers: Record<string, string>,
    upperLimit: number,
    startTime = Date.now()
): Promise<PollingResult> {
    params.timestamp = Math.round(Date.now() / 1000)
    BStackLogger.debug(`current timestamp ${params.timestamp}`)

    try {
        const response = await makeGetRequest(url, params, headers)
        const responseData = await response.json()
        return {
            data: responseData,
            headers: response.headers,
            message: 'Polling succeeded.',
        }
    } catch (error: any) {
        if (error.response && error.response.status === 404) {
            const nextPollTime = parseInt(error.response.headers.get('next_poll_time'), 10) * 1000
            BStackLogger.debug(`timeInMillis ${nextPollTime}`)

            if (isNaN(nextPollTime)) {
                BStackLogger.warn('Invalid or missing `nextPollTime` header. Stopping polling.')
                return {
                    data: {},
                    headers: error.response.headers,
                    message: 'Invalid nextPollTime header value. Polling stopped.',
                }
            }

            const elapsedTime = nextPollTime - Date.now()
            BStackLogger.debug(
                `elapsedTime ${elapsedTime} timeInMillis ${nextPollTime} upperLimit ${upperLimit}`
            )

            if (nextPollTime > upperLimit) {
                BStackLogger.warn('Polling stopped due to upper time limit.')
                return {
                    data: {},
                    headers: error.response.headers,
                    message: 'Polling stopped due to upper time limit.',
                }
            }

            BStackLogger.debug(`Polling again in ${elapsedTime}ms with params:`, params)
            await new Promise((resolve) => setTimeout(resolve, elapsedTime))
            return pollApi(url, params, headers, upperLimit, startTime)
        } else if (error.response) {
            let errorMessage = error.response.statusText
            try {
                const parsedError = JSON.parse(error.response.json())
                errorMessage = parsedError.message
            } catch {
                BStackLogger.debug(`Error parsing pollApi request body ${error.response.body}`)
                errorMessage = 'Unknown error'
            }
            throw {
                data: {},
                headers: {},
                message: errorMessage,
            }
        } else {
            BStackLogger.error(`Unexpected error occurred: ${error}`)
            return { data: {}, headers: {}, message: 'Unexpected error occurred.' }
        }
    }
}

async function makeGetRequest(url: string, params: Record<string, any>, headers: Record<string, string>): Promise<Response> {
    const urlObj = new URL(url)
    Object.keys(params).forEach((key) => urlObj.searchParams.append(key, params[key]))

    const response = await fetch(urlObj.toString(), {
        method: 'GET',
        headers,
    })
    if (!response.ok) {
        const error: any = new Error('Request failed')
        error.response = response
        throw error
    }

    return response
}

/* An element built from a local reference (no driver call), used to see which commands elements really have. */
export async function getElementCommandProbe(
    browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser
): Promise<Record<string, unknown> | undefined> {
    try {
        const target = browser.isMultiRemote
            ? (browser as WebdriverIO.MultiRemoteBrowser).getInstance((browser as WebdriverIO.MultiRemoteBrowser).instances[0])
            : browser as WebdriverIO.Browser
        return await (target as any).$({ [ELEMENT_KEY]: 'bstack-command-probe' })
    } catch (error) {
        BStackLogger.debug(`Could not build an element to check element commands against: ${error}`)
        return undefined
    }
}

export function overwriteScanCommand(
    browser: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser,
    name: string,
    fn: (...args: any[]) => unknown,
    attachToElement: boolean,
    elementProbe?: Record<string, unknown>
) {
    // WebdriverIO only checks an element override when an element is created, so a missing command would fail every `$()`.
    if (attachToElement && typeof elementProbe?.[name] !== 'function') {
        throw new Error(`overwriteCommand: no command to be overwritten: ${name}`)
    }
    return (browser as any).overwriteCommand(name, fn, { attachToElement })
}

export async function executeAccessibilityScript<ReturnType>(
    browser: any,
    fnBody: string,
    arg?: unknown
): Promise<ReturnType> {
    // Appium's iOS Safari (remote-debugger < 17) returns a Promise from sync execute unresolved, as {}.
    if (browser.isIOS) {
        return browser.executeAsyncScript(fnBody, arg === undefined ? [] : [arg])
    }
    return browser.execute(
        `return (function (...bstackSdkArgs) {
            return new Promise((resolve, reject) => {
                const data = bstackSdkArgs[0];
                bstackSdkArgs.push(resolve);
                ${fnBody.replace(/arguments/g, 'bstackSdkArgs')}
            });
        })(${arg ? JSON.stringify(arg) : ''})`
    )
}

export function generateHashCodeFromFields(fields: Array<string | object>) {
    const serialize = (value: {}) => {
        if (value && typeof value === 'object') {
            return JSON.stringify(value, Object.keys(value).sort())
        }
        return String(value)
    }

    const serialized = fields.map(serialize).join('|')
    return crypto.createHash('sha256').update(serialized).digest('hex')
}
export function getBooleanValueFromString(value: string | undefined): boolean {
    if (!value) {
        return false
    }
    return ['true'].includes(value.trim().toLowerCase())
}

/**
 * SDK-3737: Coerce stringified booleans ('true'/'false', any case) in a flat
 * options object to real booleans, leaving every other value untouched. Boolean-
 * typed accessibility options (e.g. autoScanning) are commonly supplied as
 * strings from JS config / env; without coercion they fail W3C caps validation
 * and are silently dropped. Only the exact strings 'true'/'false' are converted.
 */
export function coerceStringBooleans<T extends Record<string, unknown>>(obj: T): T {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return obj
    }
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj)) {
        if (typeof value === 'string') {
            const normalised = value.trim().toLowerCase()
            if (normalised === 'true' || normalised === 'false') {
                out[key] = normalised === 'true'
                continue
            }
        }
        out[key] = value
    }
    return out as T
}

/**
 * Checks if a key is safe to use for object property assignment to prevent prototype pollution
 * @param key - The key to check
 * @returns true if the key is safe, false otherwise
 */
export function isSafeKey(key: string): boolean {
    const dangerousKeys = ['__proto__', 'constructor', 'prototype']
    return !dangerousKeys.includes(key)
}

/**
 * Validate boolean value from mixed types (boolean or string)
 * Only accepts true boolean or string "true" (case insensitive)
 */
export function isValidEnabledValue(value: boolean | string | undefined): boolean {
    if (value === undefined || value === null) {
        return false
    }
    if (typeof value === 'boolean') {
        return value === true
    }
    if (typeof value === 'string') {
        return getBooleanValueFromString(value)
    }
    return false
}

export function mergeDeep(target: Record<string, any>, ...sources: any[]): Record<string, any> {
    if (!sources.length) {return target}
    const source = sources.shift()

    if (isObject(target) && isObject(source)) {
        for (const key in source) {
            // Skip dangerous keys that could lead to prototype pollution
            if (!isSafeKey(key)) {
                continue
            }

            const sourceValue = source[key]
            const targetValue = target[key]

            if (isObject(sourceValue)) {
                if (!targetValue || !isObject(targetValue)) {
                    target[key] = {}
                }
                mergeDeep(target[key], sourceValue)
            } else {
                target[key] = sourceValue
            }
        }
    }

    return mergeDeep(target, ...sources)
}

export function mergeChromeOptions(base: Capabilities.ChromeOptions, override: Partial<Capabilities.ChromeOptions>): Capabilities.ChromeOptions {
    const merged: Capabilities.ChromeOptions = { ...base }

    if (override.args) {
        merged.args = [...(base.args || []), ...override.args]
    }

    if (override.extensions) {
        merged.extensions = [...(base.extensions || []), ...override.extensions]
    }

    if (override.prefs) {
        merged.prefs = mergeDeep({ ...(base.prefs || {}) }, override.prefs)
    }
    return merged
}

export function isNullOrEmpty(string: any): boolean {
    return !string || string.trim() === ''
}

export function isHash(entity: any) {
    return Boolean(entity && typeof(entity) === 'object' && !Array.isArray(entity))
}

export function nestedKeyValue(hash: any, keys: Array<string>) {
    return keys.reduce((hash, key) => (isHash(hash) ? hash[key] : undefined), hash)
}

export function removeDir(dir: string) {
    const list = fs.readdirSync(dir)
    for (let i = 0; i < list.length; i++) {
        const filename = path.join(dir, list[i])
        const stat = fs.statSync(filename)

        if (filename === '.' || filename === '..') {
            // pass these files
        } else if (stat.isDirectory()) {
            // rmdir recursively
            removeDir(filename)
        } else {
            // rm filename
            fs.unlinkSync(filename)
        }
    }
    fs.rmdirSync(dir)
}

export function createDir(dir: string) {
    if (fs.existsSync(dir)){
        removeDir(dir)
    }
    fs.mkdirSync(dir, { recursive: true })
}

export function isWritable(dirPath: string): boolean {
    try {
        fs.accessSync(dirPath, fs.constants.W_OK)
        return true
    } catch {
        return false
    }
}

export function setReadWriteAccess(dirPath: string) {
    try {
        fs.chmodSync(dirPath, 0o666)
        BStackLogger.debug(`Directory ${dirPath} is now read/write accessible.`)
    } catch (err: any) {
        BStackLogger.error(`Failed to set directory access: ${err.stack}`)
    }
}

export function getMochaTestHierarchy(test: Frameworks.Test) {
    const value: string[] = []
    if (test.ctx && test.ctx.test) {
        // If we already have the parent object, utilize it else get from context
        let parent = typeof test.parent === 'object' ? test.parent : test.ctx.test.parent
        while (parent && parent.title !== '') {
            value.push(parent.title)
            parent = parent.parent
        }
    } else if (test.description && test.fullName) {
        // for Jasmine
        value.push(test.description)
        // Strip the trailing " <description>" suffix without building a regex from
        // a variable (avoids ReDoS and regex-metacharacter mismatches in descriptions).
        const descSuffix = ` ${test.description}`
        value.push(test.fullName.endsWith(descSuffix) ? test.fullName.slice(0, -descSuffix.length) : test.fullName)
    }
    return value.reverse()
}

// The lookbehind is load-bearing: without it every `@` starts a match, so an address
// like `user@example.com` in a title yields a bogus `@example` tag.
const TEST_TAG_PATTERN = /(?<![\w-])@[\w-]+/g

/**
 * Mocha and Jasmine have no tag construct, so `@tag` tokens written into the suite and
 * test titles are the tag source. The leading `@` is kept so these match the pickle tags
 * the Cucumber path in this service already forwards; note the node SDK strips it for
 * Jest/Playwright, so the two SDKs emit different shapes for the same logical tag.
 */
export function getTestTags(test: Frameworks.Test, scopes?: string[]): string[] {
    const titles = [...(scopes ?? getMochaTestHierarchy(test)), test.title || test.description || '']
    const tags: string[] = []
    for (const title of titles) {
        for (const tag of title.match(TEST_TAG_PATTERN) || []) {
            if (!tags.includes(tag)) {
                tags.push(tag)
            }
        }
    }
    return tags
}

/**
 * True only for the hub-interpreted `browserstack_executor: {…}` magic string.
 * Anchored to the start (leading whitespace tolerated) and case-sensitive, matching
 * how the hub reads the payload — a plain script merely mentioning the token must not
 * be rerouted off its normal transport.
 */
export const isBrowserstackExecutorScript = (script: unknown): script is string =>
    typeof script === 'string' && script.trimStart().startsWith('browserstack_executor:')

export const performO11ySync = async (browser: WebdriverIO.Browser) => {
    if (isBrowserstackSession(browser)) {
        await browser.execute(`browserstack_executor: ${JSON.stringify({
            action: 'annotate',
            arguments: {
                data: `ObservabilitySync:${Date.now()}`,
                level: 'debug'
            }
        })}`)
    }
}

/**
 * Checks if the capabilities represent a multiremote configuration
 * @param capabilities - The capabilities to check
 * @returns true if capabilities represent any multiremote configuration (regular or parallel)
 *
 * @example
 * Regular multiremote (object):
 * { browserA: { capabilities: {...} }, browserB: { capabilities: {...} } }
 *
 * Parallel multiremote (array with nested structure):
 * [{ browserA: { capabilities: {...} }, browserB: { capabilities: {...} } }]
 *
 * Regular capabilities (array):
 * [{ browserName: 'chrome', ... }]
 */
export function isMultiRemoteCaps(capabilities: Capabilities.TestrunnerCapabilities): boolean {
    // Regular multiremote is an object (not array)
    if (!Array.isArray(capabilities)) {
        return true
    }

    // Empty array is not multiremote
    if (capabilities.length === 0) {
        return false
    }

    // Parallel multiremote is an array with nested capabilities structure
    return capabilities.every(cap =>
        Object.values(cap).length > 0 &&
        Object.values(cap).every(c => c !== null && typeof c === 'object' && (c as { capabilities: WebdriverIO.Capabilities }).capabilities)
    )
}
