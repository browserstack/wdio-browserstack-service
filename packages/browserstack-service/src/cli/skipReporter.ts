import path from 'node:path'
import { createRequire } from 'node:module'

import type { Frameworks } from '@wdio/types'

import type TestFramework from './frameworks/testFramework.js'
import { TestFrameworkState } from './states/testFrameworkState.js'
import { HookState } from './states/hookState.js'
import { BStackLogger } from '../bstackLogger.js'

/**
 * Reports tests that never reach the beforeTest/afterTest lifecycle (static `it.skip`,
 * `this.skip()` inside before hooks, suites aborted by a failed before hook) through the
 * CLI gRPC tracker, so they land on the dashboard and attribute their Automate session.
 * Without this, such tests emit no events at all in the CLI flow (the legacy
 * Listener -> api/v1/batch path is dead here) and their sessions surface as
 * `session_linking_issue_build` in TRA stability.
 */

interface MochaRuntimeTest {
    title: string
    state?: string
    body?: string
    file?: string
    fullTitle?: () => string
    parent?: { title?: string, parent?: unknown, tests?: unknown[], suites?: unknown[] }
}

// mocha skips grep-rejected tests silently: their `state` stays undefined exactly like a test
// dropped by a failed hook, so the suite cascade must exclude them itself
let mochaGrep: { matches: (title: string) => boolean, invert: boolean } | undefined

interface MochaGrepTarget {
    options: { grep?: unknown }
    grep: (re: string) => unknown
}

// mocha is a dependency of the project's @wdio/mocha-framework, not of this service; resolving
// from there finds the runner's Mocha even when it is not hoisted to the project root (pnpm)
function mochaResolutionBases(): string[] {
    const projectBase = path.join(process.cwd(), 'package.json')
    const bases = [projectBase, import.meta.url]
    try {
        bases.unshift(createRequire(projectBase).resolve('@wdio/mocha-framework/package.json'))
    } catch {
        // not resolvable from the project root
    }
    return bases
}

function loadMochaPrototype(): MochaGrepTarget | undefined {
    for (const base of mochaResolutionBases()) {
        try {
            const Mocha = createRequire(base)('mocha') as { prototype?: MochaGrepTarget }
            if (typeof Mocha?.prototype?.grep === 'function') {
                return Mocha.prototype
            }
        } catch {
            // not resolvable from this location
        }
    }
    return undefined
}

// the project's own Mocha builds the pattern, so it matches what the runner applies
function compileWithMocha(grep: string): RegExp | undefined {
    const proto = loadMochaPrototype()
    if (!proto) {
        return undefined
    }
    const target = Object.create(proto) as MochaGrepTarget
    target.options = {}
    target.grep(grep)
    return target.options.grep instanceof RegExp ? target.options.grep : undefined
}

function regexMatcher(pattern: RegExp) {
    return (title: string) => {
        pattern.lastIndex = 0
        return pattern.test(title)
    }
}

// mirrors Mocha's constructor: `fgrep` (a literal substring) is applied after `grep` and wins
export function setMochaGrep(mochaOpts?: { grep?: unknown, fgrep?: unknown, invert?: unknown }) {
    mochaGrep = undefined
    const invert = Boolean(mochaOpts?.invert)
    const { grep, fgrep } = mochaOpts || {}
    if (typeof fgrep === 'string' && fgrep.length > 0) {
        mochaGrep = { matches: (title) => title.includes(fgrep), invert }
    } else if (grep instanceof RegExp) {
        mochaGrep = { matches: regexMatcher(grep), invert }
    } else if (typeof grep === 'string' && grep.length > 0) {
        try {
            const pattern = compileWithMocha(grep)
            if (pattern) {
                mochaGrep = { matches: regexMatcher(pattern), invert }
            } else {
                BStackLogger.debug('Ignoring mocha grep for skip reporting: mocha could not be resolved to compile it')
            }
        } catch (err: unknown) {
            BStackLogger.debug(`Ignoring mocha grep for skip reporting: ${err}`)
        }
    }
}

export function isExcludedByGrep(t: { fullTitle?: () => string }): boolean {
    if (!mochaGrep || typeof t.fullTitle !== 'function') {
        return false
    }
    const match = mochaGrep.matches(t.fullTitle())
    return mochaGrep.invert ? match : !match
}

// tests that entered the CLI beforeTest lifecycle — those report their own finish
// (including runtime `this.skip()` inside a test body) and must not be re-reported
const startedTests = new Set<string>()
const reportedSkips = new Set<string>()
// wdio does not await reporter hooks, so back-to-back skips would interleave on the
// tracker's single mutable per-worker instance — serialize every report through one chain
let reportChain: Promise<void> = Promise.resolve()

export function markTestStarted(identifier: string) {
    startedTests.add(identifier)
}

export function reportSkippedTest(framework: TestFramework, identifier: string, test: Frameworks.Test, suiteTitle?: string): Promise<void> {
    if (startedTests.has(identifier) || reportedSkips.has(identifier)) {
        return reportChain
    }
    reportedSkips.add(identifier)
    const result = { passed: false, skipped: true } as unknown as Frameworks.TestResult
    reportChain = reportChain.then(async () => {
        // LOG_REPORT/POST is what loads the result into the instance (loadTestResult is
        // gated on it, not on TEST/POST) — same sequence afterTest uses
        await framework.trackEvent(TestFrameworkState.INIT_TEST, HookState.PRE, { test })
        await framework.trackEvent(TestFrameworkState.TEST, HookState.PRE, { test, suiteTitle, neverRan: true })
        await framework.trackEvent(TestFrameworkState.LOG_REPORT, HookState.POST, { test, result })
        await framework.trackEvent(TestFrameworkState.TEST, HookState.POST, { test, result, suiteTitle })
    }).catch((err: unknown) => {
        BStackLogger.debug(`Failed reporting skipped test '${identifier}': ${err}`)
    })
    return reportChain
}

/**
 * Port of the legacy insights-handler skip propagation: when a BEFORE_ALL/BEFORE_EACH/
 * AFTER_EACH hook fails (or skips), mocha silently drops the remaining tests in the
 * suite — report each state-undefined test as skipped, recursing into nested describes.
 */
export async function reportSuiteSkipped(framework: TestFramework, suite: { tests?: unknown[], suites?: unknown[] }): Promise<void> {
    for (const t of (suite.tests || []) as MochaRuntimeTest[]) {
        if (t.state !== undefined || isExcludedByGrep(t)) {
            continue
        }
        const parentTitle = t.parent?.title ?? ''
        const identifier = `${parentTitle} - ${t.title}`
        // keep `parent` a string (the Automate session name interpolates it) and pass the
        // real suite chain via ctx for scope/hierarchy extraction; `file` must resolve or
        // the binary drops the event on path.relative(cwd, undefined)
        const synthetic = {
            title: t.title,
            parent: parentTitle,
            body: t.body || '',
            file: t.file,
            ctx: { test: { parent: t.parent } }
        } as unknown as Frameworks.Test
        await reportSkippedTest(framework, identifier, synthetic, parentTitle)
    }
    for (const sub of (suite.suites || []) as { tests?: unknown[], suites?: unknown[] }[]) {
        await reportSuiteSkipped(framework, sub)
    }
}

/** Resolve a spec file path usable by the binary (it rejects events with no location). */
export function resolveSpecFile(candidate: string | undefined, runnerSpec: string | undefined): string | undefined {
    if (candidate) {
        return candidate
    }
    if (runnerSpec) {
        return runnerSpec.startsWith('file://') ? runnerSpec.replace(/^file:\/\//, '') : path.resolve(runnerSpec)
    }
    return undefined
}
