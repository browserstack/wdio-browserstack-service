import os from 'node:os'
import util from 'node:util'
import path from 'node:path'
import fs from 'node:fs'
import got from 'got'
import UsageStats from '../testOps/usageStats.js'
import TestOpsConfig from '../testOps/testOpsConfig.js'
import { BStackLogger } from '../bstackLogger.js'
import type BrowserStackConfig from '../config.js'
import {
    BSTACK_A11Y_POLLING_TIMEOUT,
    BSTACK_SERVICE_VERSION,
    WDIO_NAMING_PREFIX,
    BROWSERSTACK_TESTHUB_UUID,
    DRIVER_INIT_FAILURE_EVENT,
    DRIVER_INIT_FAILURE_EVENT_TAG,
    MAX_DRIVER_INIT_ERROR_BYTES,
    DRIVER_INIT_FAILURE_SEND_TIMEOUT_MS,
    DRIVER_INIT_FAILURE_MAX_ATTEMPTS,
    DRIVER_INIT_FAILURE_RETRY_BASE_MS
} from '../constants.js'
import { getDataFromWorkers, removeWorkersDataDir } from '../data-store.js'
import { getProductMap } from '../testHub/utils.js'
import APIUtils from '../cli/apiUtils.js'
import PerformanceTester from './performance/performance-tester.js'
import { EVENTS } from './performance/constants.js'

async function fireFunnelTestEvent(eventType: string, config: BrowserStackConfig, isCLIEnabled = false) {
    if (!config.userName || !config.accessKey) {
        BStackLogger.debug('username/accesskey not passed')
        return
    }

    try {
        const data = buildEventData(eventType, config, isCLIEnabled)
        await fireFunnelRequest(data)
        BStackLogger.debug('Funnel event success')
        if (eventType === 'SDKTestSuccessful') {
            config.sentFunnelData()
        }
    } catch (error) {
        BStackLogger.debug('Exception in sending funnel data: ' + error)
    }
}

export async function sendStart(config: BrowserStackConfig) {
    // Remove Workers folder if exists
    removeWorkersDataDir()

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

function redactCredentialsFromFunnelData(data: any) {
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
export async function fireFunnelRequest(data: any): Promise<void> {
    const { userName, accessKey } = data
    redactCredentialsFromFunnelData(data)
    BStackLogger.debug('Sending SDK event with data ' + util.inspect(data, { depth: 6 }))
    await got.post(APIUtils.FUNNEL_INSTRUMENTATION_URL, {
        headers: {
            'content-type': 'application/json'
        }, username: userName, password: accessKey, json: data
    })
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

function buildEventData(eventType: string, config: BrowserStackConfig, isCLIEnabled = false): any {
    const eventProperties: any = {
        // Framework Details
        language_framework: getLanguageFramework(config.framework),
        referrer: getReferrer(config.framework),
        language: 'WebdriverIO',
        languageVersion: process.version,

        // Build Details
        buildName: config.buildName || 'undefined',
        buildIdentifier: String(config.buildIdentifier),
        sdkRunId: config.sdkRunID,

        // Host details
        os: os.type() || 'unknown',
        hostname: os.hostname() || 'unknown',

        // Product Details
        productMap: getProductMap(config),
        product: getProductList(config),

        // framework details
        framework: config.framework,

        // CLI details
        isCLIEnabled: isCLIEnabled,
    }
    if (TestOpsConfig.getInstance().buildHashedId) {
        eventProperties.testhub_uuid = TestOpsConfig.getInstance().buildHashedId
    }

    if (eventType === 'SDKTestSuccessful') {
        const workerData = getDataFromWorkers()
        eventProperties.productUsage = getProductUsage(workerData)
        eventProperties.isPercyAutoEnabled = config.isPercyAutoEnabled
        eventProperties.percyBuildId = config.percyBuildId
        if (process.env[BSTACK_A11Y_POLLING_TIMEOUT]) {
            eventProperties.pollingTimeout = process.env[BSTACK_A11Y_POLLING_TIMEOUT]
        }
        if (config.killSignal) {
            eventProperties.finishedMetadata = {
                reason: 'user_killed',
                signal: config.killSignal
            }
        }
    }

    return {
        userName: config.userName,
        accessKey: config.accessKey,
        event_type: eventType,
        detectedFramework: WDIO_NAMING_PREFIX + config.framework,
        event_properties: eventProperties
    }

}

function getProductUsage(workersData: any[]) {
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
}

function truncateToBytes(value: string, maxBytes: number) {
    const buf = Buffer.from(value, 'utf8')
    if (buf.length <= maxBytes) {
        return value
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(0, maxBytes))
}

function formatCreatedDay(date = new Date()) {
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        fractionalSecondDigits: 3,
        hour12: false
    } as Intl.DateTimeFormatOptions)
        .formatToParts(date)
        .map(({ type, value }) => type === 'timeZoneName' ? 'Z' : value)
        .join('')
        .replace(',', 'T')
}

export function buildDriverInitFailurePayload(details: DriverInitFailureDetails) {
    const testhubUuid = process.env[BROWSERSTACK_TESTHUB_UUID] || null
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
                errorMessage: truncateToBytes(`[DriverInitError] ${details.errorMessage}`, MAX_DRIVER_INIT_ERROR_BYTES),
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

export async function sendDriverInitFailure(details: DriverInitFailureDetails): Promise<void> {
    try {
        if (!details.userName || !details.accessKey) {
            return
        }
        const payload = buildDriverInitFailurePayload(details)
        BStackLogger.debug(`${DRIVER_INIT_FAILURE_EVENT} payload ${JSON.stringify(payload.data.event_json)}`)

        // workers whose sessions fail together post at the same instant and EDS sheds the burst
        // with 429/503 before processing it; anything else may have landed, so it is not resent
        for (let attempt = 1; attempt <= DRIVER_INIT_FAILURE_MAX_ATTEMPTS; attempt++) {
            const { statusCode } = await got.post(`${APIUtils.EDS_URL}/send_sdk_events`, {
                headers: {
                    'content-type': 'application/json'
                },
                username: details.userName,
                password: details.accessKey,
                json: payload,
                timeout: { request: DRIVER_INIT_FAILURE_SEND_TIMEOUT_MS },
                retry: { limit: 0 },
                throwHttpErrors: false
            })
            if (statusCode !== 429 && statusCode !== 503) {
                BStackLogger.debug(`Sent EDS event ${DRIVER_INIT_FAILURE_EVENT} | Status ${statusCode}`)
                return
            }
            if (attempt < DRIVER_INIT_FAILURE_MAX_ATTEMPTS) {
                const delay = DRIVER_INIT_FAILURE_RETRY_BASE_MS * attempt * (1 + Math.random() * 2)
                await new Promise((resolve) => setTimeout(resolve, delay))
            }
        }
        BStackLogger.debug(`Failed to send EDS event ${DRIVER_INIT_FAILURE_EVENT} after ${DRIVER_INIT_FAILURE_MAX_ATTEMPTS} attempts`)
    } catch (error) {
        BStackLogger.debug(`Failed to send EDS event ${DRIVER_INIT_FAILURE_EVENT}: ${util.format(error)}`)
    }
}
