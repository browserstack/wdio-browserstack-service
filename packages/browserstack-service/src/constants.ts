import type { BrowserstackConfig } from './types.js'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { version: bstackServiceVersion } = require('../package.json')

export const BROWSER_DESCRIPTION = [
    'device',
    'os',
    'osVersion',
    'os_version',
    'browserName',
    'browser',
    'browserVersion',
    'browser_version'
] as const

export const VALID_APP_EXTENSION = [
    '.apk',
    '.aab',
    '.ipa'
]

export const DEFAULT_OPTIONS: Partial<BrowserstackConfig> = {
    setSessionName: true,
    setSessionStatus: true,
    testObservability: true,
    testReporting: true,
    accessibility: false
}

export const consoleHolder: typeof console = Object.assign({}, console)

export const DATA_ENDPOINT = 'https://collector-observability.browserstack.com'
export const APP_ALLY_ENDPOINT = 'https://app-accessibility.browserstack.com/automate'
export const APP_ALLY_ISSUES_ENDPOINT = 'api/v1/issues'
export const APP_ALLY_ISSUES_SUMMARY_ENDPOINT = 'api/v1/issues-summary'
export const DATA_EVENT_ENDPOINT = 'api/v1/event'
export const DATA_BATCH_ENDPOINT = 'api/v1/batch'
export const DATA_SCREENSHOT_ENDPOINT = 'api/v1/screenshots'
export const DATA_BATCH_SIZE = 1000
export const DATA_BATCH_INTERVAL = 2000
export const BATCH_EVENT_TYPES = ['LogCreated', 'TestRunStarted', 'TestRunFinished', 'HookRunFinished', 'HookRunStarted', 'ScreenshotCreated']
export const DEFAULT_WAIT_TIMEOUT_FOR_PENDING_UPLOADS = 5000 // 5s
export const DEFAULT_WAIT_INTERVAL_FOR_PENDING_UPLOADS = 100 // 100ms
export const BSTACK_SERVICE_VERSION = bstackServiceVersion

export const UPDATED_CLI_ENDPOINT =  'sdk/v1/update_cli'
export const CLI_STOP_TIMEOUT = 3000
export const SERVER_SDK_CONFIG_KEY = 'serverSdkConfig'
export const SERVER_SDK_CONFIG_KEYS_KEY = 'serverSdkConfigKeys'
export const CLI_AUTH_TOKEN_ENV = 'BROWSERSTACK_CLI_AUTH_TOKEN'
export const CLI_AUTH_TOKEN_HEADER = 'x-browserstack-cli-token'

export const NOT_ALLOWED_KEYS_IN_CAPS = ['includeTagsInTestingScope', 'excludeTagsInTestingScope', 'skipAppOverride', 'testManagementOptions', 'preferScenarioName', 'sessionNamePrependTopLevelSuiteTitle', 'sessionNameOmitTestTitle']
export const BROWSERSTACK_TEST_PLAN_ID = 'BROWSERSTACK_TEST_PLAN_ID'

export const LOGS_FILE = 'logs/bstack-wdio-service.log'
export const CLI_DEBUG_LOGS_FILE = 'log/sdk-cli-debug.log'
export const UPLOAD_LOGS_ADDRESS = 'https://upload-observability.browserstack.com'
export const UPLOAD_LOGS_ENDPOINT = 'client-logs/upload'

export const PERCY_LOGS_FILE = 'logs/percy.log'

export const PERCY_DOM_CHANGING_COMMANDS_ENDPOINTS = [
    '/session/:sessionId/url',
    '/session/:sessionId/forward',
    '/session/:sessionId/back',
    '/session/:sessionId/refresh',
    '/session/:sessionId/screenshot',
    '/session/:sessionId/actions',
    '/session/:sessionId/appium/device/shake'
]

export const CAPTURE_MODES = ['click', 'auto', 'screenshot', 'manual', 'testcase']

export const LOG_KIND_USAGE_MAP = {
    'TEST_LOG': 'log',
    'TEST_SCREENSHOT': 'screenshot',
    'TEST_STEP': 'step',
    'HTTP': 'http'
}

export const FUNNEL_INSTRUMENTATION_URL = 'https://api.browserstack.com/sdk/v1/event'

export const EDS_URL = 'https://eds.browserstack.com'

// Env variables - Define all the env variable constants over here

// To store the JWT token returned the session launch
export const BROWSERSTACK_TESTHUB_JWT = 'BROWSERSTACK_TESTHUB_JWT'

// To store the setting of whether to send screenshots or not
export const TESTOPS_SCREENSHOT_ENV = 'BS_TESTOPS_ALLOW_SCREENSHOTS'

// To store build hashed id
export const BROWSERSTACK_TESTHUB_UUID = 'BROWSERSTACK_TESTHUB_UUID'
// Interrupt signal, propagated via env so the detached cleanup child and gRPC
// stop path can stamp the kill reason onto the build stop.
export const BROWSERSTACK_KILL_SIGNAL = 'BROWSERSTACK_SDK_KILL_SIGNAL'

// To store test run uuid
export const TEST_ANALYTICS_ID = 'TEST_ANALYTICS_ID'

// Central user mode for BrowserStack integrations.
export const BROWSERSTACK_CENTRAL_USER = 'BROWSERSTACK_CENTRAL_USER'
export const BROWSERSTACK_BUILD_GROUPING_IDENTIFIER = 'BROWSERSTACK_BUILD_GROUPING_IDENTIFIER'

// Whether to collect performance instrumentation or not
export const PERF_MEASUREMENT_ENV = 'BROWSERSTACK_O11Y_PERF_MEASUREMENT'

// Whether the current run is rerun or not
export const RERUN_TESTS_ENV = 'BROWSERSTACK_RERUN_TESTS'

// The tests that needs to be rerun
export const RERUN_ENV = 'BROWSERSTACK_RERUN'

// To store whether the build launch has completed or not
export const TESTOPS_BUILD_COMPLETED_ENV = 'BS_TESTOPS_BUILD_COMPLETED'

// Whether percy has started successfully or not
export const BROWSERSTACK_PERCY = 'BROWSERSTACK_PERCY'

export const BSTACK_A11Y_POLLING_TIMEOUT = 'BSTACK_A11Y_POLLING_TIMEOUT'

// Whether session is a accessibility session
export const BROWSERSTACK_ACCESSIBILITY = 'BROWSERSTACK_ACCESSIBILITY'

// Whether session is a test reporting session (new name)
export const BROWSERSTACK_TEST_REPORTING = 'BROWSERSTACK_TEST_REPORTING'

// Debug flag for test reporting
export const BROWSERSTACK_TEST_REPORTING_DEBUG = 'BROWSERSTACK_TEST_REPORTING_DEBUG'

// Build tag environment variable for test reporting
export const TEST_REPORTING_BUILD_TAG = 'TEST_REPORTING_BUILD_TAG'

// Build name environment variable for test reporting
export const TEST_REPORTING_BUILD_NAME = 'TEST_REPORTING_BUILD_NAME'

// Project name environment variable for test reporting
export const TEST_REPORTING_PROJECT_NAME = 'TEST_REPORTING_PROJECT_NAME'

// Whether session is a observability session (legacy name)
export const BROWSERSTACK_OBSERVABILITY = 'BROWSERSTACK_OBSERVABILITY'

// Legacy environment variables for backward compatibility
export const TEST_OBSERVABILITY_BUILD_TAG = 'TEST_OBSERVABILITY_BUILD_TAG'
export const TEST_OBSERVABILITY_BUILD_NAME = 'TEST_OBSERVABILITY_BUILD_NAME'
export const TEST_OBSERVABILITY_PROJECT_NAME = 'TEST_OBSERVABILITY_PROJECT_NAME'

// Maximum size of VCS info which is allowed
export const MAX_GIT_META_DATA_SIZE_IN_BYTES = 64 * 1024

/* The value to be appended at the end if git metadata is larger than
MAX_GIT_META_DATA_SIZE_IN_BYTES
*/
export const GIT_META_DATA_TRUNCATED = '...[TRUNCATED]'

export const WDIO_NAMING_PREFIX = 'WebdriverIO-'

export const PERF_METRICS_WAIT_TIME = 2000

// Build start is retried only when no build can exist yet: the request never left the
// machine, or the server answered before creating one (429, 503, 521, 522). Build starts are
// not deduplicated, and a 500, 502, 504 or 524, a dropped connection or a timeout can follow
// a created build, so those are not retried.
export const BUILD_START_RETRY_STATUS_CODES = [429, 503, 521, 522]
export const BUILD_START_NEVER_SENT_ERROR_CODES = [
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNREFUSED',
    'ENETUNREACH',
    'EHOSTUNREACH',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
]
// One wait per retry, before it, so at most 2 retries (3 attempts); each wait is varied by up to
// BUILD_START_RETRY_JITTER either way.
export const BUILD_START_RETRY_DELAYS_MS = [2000, 4000]
export const BUILD_START_RETRY_JITTER = 0.2
// The run waits on build start, so all attempts together are capped. A retry is only made
// if its wait plus BUILD_START_ATTEMPT_MARGIN_MS for the request still fits.
export const BUILD_START_TOTAL_BUDGET_MS = 12000
export const BUILD_START_ATTEMPT_MARGIN_MS = 1000

/**
 * Module Hook Events - Performance event names for module lifecycle tracking
 * Used by module-hook-tracker.ts to instrument module initialization and cleanup
 */
export const MODULE_HOOK_EVENTS = {
    // Instrumentation module
    INSTRUMENTATION_ON_START: 'MODULE_INSTRUMENTATION_ON_START',
    INSTRUMENTATION_ON_STOP: 'MODULE_INSTRUMENTATION_ON_STOP',

    // TestHub module
    TESTHUB_ON_START: 'MODULE_TESTHUB_ON_START',
    TESTHUB_ON_STOP: 'MODULE_TESTHUB_ON_STOP',

    // Observability module
    OBSERVABILITY_ON_START: 'MODULE_OBSERVABILITY_ON_START',
    OBSERVABILITY_ON_STOP: 'MODULE_OBSERVABILITY_ON_STOP',

    // Percy module
    PERCY_ON_START: 'MODULE_PERCY_ON_START',
    PERCY_ON_STOP: 'MODULE_PERCY_ON_STOP',

    // Accessibility module
    ACCESSIBILITY_ON_START: 'MODULE_ACCESSIBILITY_ON_START',
    ACCESSIBILITY_ON_STOP: 'MODULE_ACCESSIBILITY_ON_STOP',
    ACCESSIBILITY_ON_DRIVER_INIT: 'MODULE_ACCESSIBILITY_ON_DRIVER_INIT',

    // AI module
    AI_ON_START: 'MODULE_AI_ON_START',
    AI_ON_STOP: 'MODULE_AI_ON_STOP',
    AI_BEFORE_SESSION: 'MODULE_AI_BEFORE_SESSION',
    AI_ON_DRIVER_INIT: 'MODULE_AI_ON_DRIVER_INIT',

    // Local testing module
    LOCAL_ON_START: 'MODULE_LOCAL_ON_START',
    LOCAL_ON_STOP: 'MODULE_LOCAL_ON_STOP',
    LOCAL_INIT_SESSION: 'MODULE_LOCAL_INIT_SESSION',
    LOCAL_ON_DRIVER_INIT: 'MODULE_LOCAL_ON_DRIVER_INIT',

    // App Automate module
    APPAUTOMATE_ON_START: 'MODULE_APPAUTOMATE_ON_START',
    APPAUTOMATE_ON_DRIVER_INIT: 'MODULE_APPAUTOMATE_ON_DRIVER_INIT',
} as const

