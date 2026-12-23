import os from 'node:os'
import util, { format } from 'node:util'
import path from 'node:path'
import fs from 'node:fs'
import UsageStats, { type UsageStat } from '../testOps/usageStats.js'
import { BStackLogger } from '../bstackLogger.js'
import type BrowserStackConfig from '../config.js'
import {
    BSTACK_SERVICE_VERSION,
    WDIO_NAMING_PREFIX,
    BROWSERSTACK_TESTHUB_UUID,
    DRIVER_INIT_FAILURE_EVENT,
    DRIVER_INIT_FAILURE_EVENT_TAG,
    MAX_DRIVER_INIT_ERROR_BYTES,
    DRIVER_INIT_FAILURE_SEND_TIMEOUT_MS,
    DRIVER_INIT_FAILURE_MAX_ATTEMPTS,
    DRIVER_INIT_FAILURE_RETRY_BASE_MS,
    DRIVER_INIT_FAILURE_DEADLINE_MS,
    DRIVER_INIT_FAILURE_MIN_DEADLINE_MS,
    DRIVER_INIT_FAILURE_SYNC_MARGIN_MS,
    DEFAULT_REPORTER_SYNC_TIMEOUT_MS
} from '../constants.js'
import { getDataFromWorkers } from '../data-store.js'
import { getProductMap } from '../testHub/utils.js'
import fetchWrap, { _fetch } from '../fetchWrapper.js'
import type { FunnelData, EventProperties } from '../types.js'
import TestOpsConfig from '../testOps/testOpsConfig.js'
import APIUtils from '../cli/apiUtils.js'
import PerformanceTester from './performance/performance-tester.js'
import { EVENTS } from './performance/constants.js'
import { formatCreatedDay } from './createdDay.js'
import * as RunContext from '../cli/runContext.js'

async function fireFunnelTestEvent(eventType: string, config: BrowserStackConfig, isCLIEnabled = false) {
    if (!config.userName || !config.accessKey) {
        BStackLogger.debug('username/accesskey not passed')
        return
    }

    try {
        const data = buildEventData(eventType, config, isCLIEnabled)
        await fireFunnelRequest(data)
        BStackLogger.debug('Funnel event success')
        // Only the finish event disarms the exit-time cleanup resend — marking it
        // on SDKTestAttempted left killed runs with no SDKTestSuccessful at all.
        if (eventType === 'SDKTestSuccessful') {
            config.sentFunnelData()
        }
    } catch (error) {
        BStackLogger.debug(`Exception in sending funnel data: ${format(error)}`)
    }
}

export async function sendStart(config: BrowserStackConfig) {

    // Track funnel test attempted event
    PerformanceTester.start(EVENTS.SDK_FUNNEL_TEST_ATTEMPTED)
    try {
        await fireFunnelTestEvent('SDKTestAttempted', config)
        PerformanceTester.end(EVENTS.SDK_FUNNEL_TEST_ATTEMPTED, true)
    } catch (error) {
        PerformanceTester.end(EVENTS.SDK_FUNNEL_TEST_ATTEMPTED, false, error)
        throw error
    }
}

export async function sendFinish(config: BrowserStackConfig, isCLIEnabled = false) {
    // Track funnel test successful event
    PerformanceTester.start(EVENTS.SDK_FUNNEL_TEST_SUCCESSFUL)
    try {
        await fireFunnelTestEvent('SDKTestSuccessful', config, isCLIEnabled)
        PerformanceTester.end(EVENTS.SDK_FUNNEL_TEST_SUCCESSFUL, true)
    } catch (error) {
        PerformanceTester.end(EVENTS.SDK_FUNNEL_TEST_SUCCESSFUL, false, error)
        throw error
    }
}

export function saveFunnelData(eventType: string, config: BrowserStackConfig, isCLIEnabled = false): string {
    const data = buildEventData(eventType, config, isCLIEnabled)

    BStackLogger.ensureLogsFolder()
    const filePath = path.join(BStackLogger.logFolderPath, 'funnelData.json')
    fs.writeFileSync(filePath, JSON.stringify(data))
    return filePath
}

function redactCredentialsFromFunnelData(data: FunnelData) {
    if (data) {
        if (data.userName) {
            data.userName = '[REDACTED]'
        }
        if (data.accessKey) {
            data.accessKey = '[REDACTED]'
        }
    }
    return data
}

// Called from two different process
export async function fireFunnelRequest(data: FunnelData): Promise<void> {
    const { userName, accessKey } = data
    redactCredentialsFromFunnelData(data)

    BStackLogger.debug('Sending SDK event with data ' + util.inspect(data, { depth: 6 }))

    const encodedAuth = Buffer.from(`${userName}:${accessKey}`, 'utf8').toString('base64')
    const response = await fetchWrap(APIUtils.FUNNEL_INSTRUMENTATION_URL, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            Authorization: `Basic ${encodedAuth}`,
        },
        body: JSON.stringify(data)
    })
    BStackLogger.debug('Funnel Event Response: ' + JSON.stringify(await response.text()))
}

function getProductList(config: BrowserStackConfig) {
    const products: string[] = []
    if (config.testObservability.enabled) {
        products.push('observability')
    }

    if (config.accessibility) {
        products.push('accessibility')
    }

    if (config.percy) {
        products.push('percy')
    }

    if (config.automate) {
        products.push('automate')
    }

    if (config.appAutomate) {
        products.push('app-automate')
    }
    return products
}

function buildEventData(eventType: string, config: BrowserStackConfig, isCLIEnabled = false) {
    const eventProperties: EventProperties = {
        // Framework Details
        sdkRunId: config?.sdkRunID,
        testhub_uuid: TestOpsConfig.getInstance().buildHashedId,
        language_framework: getLanguageFramework(config.framework),
        referrer: getReferrer(config.framework),
        language: 'WebdriverIO',
        languageVersion: process.version,

        // Build Details
        buildName: config.buildName || 'undefined',
        buildIdentifier: String(config.buildIdentifier),

        // Host details
        os: os.type() || 'unknown',
        hostname: os.hostname() || 'unknown',

        // Product Details
        productMap: getProductMap(config),
        product: getProductList(config),

        // framework details
        framework: config.framework,

        // CLI Details
        isCLIEnabled: isCLIEnabled
    }

    if (eventType === 'SDKTestSuccessful') {
        const workerData = getDataFromWorkers()
        // @ts-expect-error
        eventProperties.productUsage = getProductUsage(workerData)
        if (process.env.BSTACK_A11Y_POLLING_TIMEOUT) {
            eventProperties.pollingTimeout = process.env.BSTACK_A11Y_POLLING_TIMEOUT as string
        }
        // If any worker called browser.reloadSession(), mark the build so the
        // session-linking dashboard can exclude its (expected) reload-orphaned sessions.
        type WorkerRecord = { reloadHappened?: boolean; usageStats?: unknown }
        const reloadHappened = workerData.some((worker) => (worker as WorkerRecord).reloadHappened === true)
        if (reloadHappened) {
            eventProperties.finishedMetadata = { reason: 'session_reloaded' }
        }
        // A signal-terminated run must be query-detectable — kill wins over
        // reload as the finish reason.
        if (config.killSignal) {
            eventProperties.finishedMetadata = { reason: 'user_killed', signal: config.killSignal }
        }
        Object.assign(eventProperties, RunContext.endProperties())
    }

    return {
        userName: config.userName,
        accessKey: config.accessKey,
        event_type: eventType,
        detectedFramework: WDIO_NAMING_PREFIX + config.framework,
        event_properties: eventProperties
    } as unknown as FunnelData

}

function getProductUsage(workersData: { usageStats: UsageStat }[]) {
    return {
        testObservability: UsageStats.getInstance().getFormattedData(workersData)
    }
}

function getLanguageFramework(framework?: string) {
    return 'WebdriverIO_' + framework
}

function getReferrer(framework?: string) {
    const fullName = framework ? WDIO_NAMING_PREFIX + framework : 'WebdriverIO'
    return `${fullName}/${BSTACK_SERVICE_VERSION}`
}

export interface DriverInitFailureDetails {
    userName?: string
    accessKey?: string
    framework?: string
    errorMessage: string
    deadlineMs?: number
}

const WEBDRIVER_REQUEST_DETAILS = ' when running "'

// webdriver appends the failed request, whose capabilities carry the user's credentials
export function stripWebDriverRequestDetails(message: string) {
    const at = message.indexOf(WEBDRIVER_REQUEST_DETAILS)
    return at === -1 ? message : message.slice(0, at)
}

// a send deferred to `runner:end` must settle before wdio stops waiting for reporters to sync
export function getDriverInitFailureDeadlineMs(reporterSyncTimeout?: unknown) {
    const syncTimeout = typeof reporterSyncTimeout === 'number' && Number.isFinite(reporterSyncTimeout)
        ? reporterSyncTimeout
        : DEFAULT_REPORTER_SYNC_TIMEOUT_MS
    return Math.min(DRIVER_INIT_FAILURE_DEADLINE_MS, Math.max(DRIVER_INIT_FAILURE_MIN_DEADLINE_MS, syncTimeout - DRIVER_INIT_FAILURE_SYNC_MARGIN_MS))
}

function truncateToBytes(value: string, maxBytes: number) {
    const buf = Buffer.from(value, 'utf8')
    if (buf.length <= maxBytes) {
        return value
    }
    let end = maxBytes
    while (end > 0 && (buf[end] & 0xc0) === 0x80) {
        end--
    }
    return buf.subarray(0, end).toString('utf8')
}

const SCRUB_INPUT_MAX_BYTES = MAX_DRIVER_INIT_ERROR_BYTES * 4
const MIN_MASKED_USERNAME_LENGTH = 4

function isWordChar(ch: string | undefined) {
    return ch !== undefined && /[A-Za-z0-9_]/.test(ch)
}

function maskWholeToken(text: string, token: string) {
    let out = ''
    let from = 0
    let at = text.indexOf(token)
    while (at !== -1) {
        const end = at + token.length
        if (!isWordChar(text[at - 1]) && !isWordChar(text[end])) {
            out += text.slice(from, at) + '***'
            from = end
            at = text.indexOf(token, end)
        } else {
            at = text.indexOf(token, at + 1)
        }
    }
    return out + text.slice(from)
}

function scrubCredentials(message: string, userName?: string, accessKey?: string) {
    let scrubbed = message
    const literals = new Set<string>()
    if (accessKey) {
        literals.add(accessKey)
        literals.add(encodeURIComponent(accessKey))
        if (userName) {
            literals.add(Buffer.from(`${userName}:${accessKey}`).toString('base64'))
        }
    }
    for (const literal of [...literals].sort((a, b) => b.length - a.length)) {
        scrubbed = scrubbed.split(literal).join('***')
    }
    scrubbed = scrubbed
        .replace(/:\/\/[^\s/?#@]+@/g, '://***@')
        .replace(/\b(Basic|Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 ***')
        .replace(/\b(access_?key|key|token|password)(\s*=\s*["']?|["']\s*:\s*["']?)[^\s&"',;]+/gi, '$1$2***')
    if (userName && userName.length >= MIN_MASKED_USERNAME_LENGTH) {
        scrubbed = maskWholeToken(scrubbed, userName)
    }
    return scrubbed
}

function resolveTesthubUuid() {
    const candidates = [TestOpsConfig.getInstance().buildHashedId, process.env[BROWSERSTACK_TESTHUB_UUID]]
    return candidates.find((value) => value && value !== 'null' && value !== 'undefined') || null
}

export function buildDriverInitFailurePayload(details: DriverInitFailureDetails) {
    const testhubUuid = resolveTesthubUuid()
    const workerId = process.env.WDIO_WORKER_ID
    const platformIndex = workerId ? parseInt(workerId.split('-')[0], 10) || 0 : 0
    return {
        event_type: 'sdk_events',
        data: {
            testhub_uuid: testhubUuid,
            created_day: formatCreatedDay(),
            event_name: DRIVER_INIT_FAILURE_EVENT,
            user_data: details.userName || null,
            host_info: {
                hostname: os.hostname(),
                platform: os.platform(),
                type: os.type(),
                version: os.version(),
                arch: os.arch()
            },
            event_json: {
                errorMessage: truncateToBytes(`[DriverInitError] ${scrubCredentials(truncateToBytes(stripWebDriverRequestDetails(details.errorMessage), SCRUB_INPUT_MAX_BYTES), details.userName, details.accessKey)}`, MAX_DRIVER_INIT_ERROR_BYTES),
                framework: details.framework ? WDIO_NAMING_PREFIX + details.framework : 'unknown',
                driverType: 'webdriverio',
                event: DRIVER_INIT_FAILURE_EVENT_TAG,
                timestamp: Date.now(),
                worker: workerId || String(process.pid),
                platform: platformIndex,
                sdkRunId: testhubUuid
            }
        }
    }
}

async function postDriverInitFailure(body: string, encodedAuth: string, timeoutMs: number) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    try {
        return await _fetch(`${APIUtils.EDS_URL}/send_sdk_events`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                Authorization: `Basic ${encodedAuth}`
            },
            body,
            signal: controller.signal
        })
    } finally {
        clearTimeout(timer)
    }
}

export async function sendDriverInitFailure(details: DriverInitFailureDetails): Promise<void> {
    try {
        if (!details.userName || !details.accessKey) {
            return
        }
        const payload = buildDriverInitFailurePayload(details)
        BStackLogger.debug(`${DRIVER_INIT_FAILURE_EVENT} payload ${JSON.stringify(payload.data.event_json)}`)
        const body = JSON.stringify(payload)
        const encodedAuth = Buffer.from(`${details.userName}:${details.accessKey}`, 'utf8').toString('base64')

        // workers whose sessions fail together post at the same instant and EDS sheds the burst
        // with 429/503 before processing it; anything else may have landed, so it is not resent
        const deadline = Date.now() + Math.min(DRIVER_INIT_FAILURE_DEADLINE_MS, details.deadlineMs ?? DRIVER_INIT_FAILURE_DEADLINE_MS)
        let attempts = 0
        while (attempts < DRIVER_INIT_FAILURE_MAX_ATTEMPTS) {
            const remaining = deadline - Date.now()
            if (remaining <= 0) {
                break
            }
            attempts++
            const { status } = await postDriverInitFailure(body, encodedAuth, Math.min(DRIVER_INIT_FAILURE_SEND_TIMEOUT_MS, remaining))
            if (status !== 429 && status !== 503) {
                BStackLogger.debug(`Sent EDS event ${DRIVER_INIT_FAILURE_EVENT} | Status ${status}`)
                return
            }
            if (attempts === DRIVER_INIT_FAILURE_MAX_ATTEMPTS) {
                break
            }
            const delay = DRIVER_INIT_FAILURE_RETRY_BASE_MS * attempts * (1 + Math.random() * 2)
            if (Date.now() + delay >= deadline) {
                break
            }
            await new Promise((resolve) => setTimeout(resolve, delay))
        }
        BStackLogger.debug(`Failed to send EDS event ${DRIVER_INIT_FAILURE_EVENT} after ${attempts} attempts`)
    } catch (error) {
        BStackLogger.debug(`Failed to send EDS event ${DRIVER_INIT_FAILURE_EVENT}: ${error instanceof Error ? error.message : 'unknown error'}`)
    }
}
