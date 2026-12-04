import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi, afterEach } from 'vitest'
import type { RunnerStats } from '@wdio/reporter'

import DriverInitFailureReporter, { handOffDriverInitFailure } from '../src/driverInitFailureReporter.js'

const runnerEnd = (reporter: DriverInitFailureReporter, error?: unknown) =>
    reporter.onRunnerEnd({ error } as unknown as RunnerStats)

const deferred = () => {
    let resolve!: () => void
    let reject!: (err: Error) => void
    const promise = new Promise<void>((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('DriverInitFailureReporter', () => {
    let reporter: DriverInitFailureReporter | undefined

    afterEach(() => {
        if (reporter) {
            runnerEnd(reporter)
            reporter = undefined
        }
    })

    it('declines a hand-off when no reporter was loaded', () => {
        const send = vi.fn()
        expect(handOffDriverInitFailure(send)).toBe(false)
        expect(send).not.toHaveBeenCalled()
    })

    it('sends the runner error on runner:end and stays unsynchronised until the send settles', async () => {
        reporter = new DriverInitFailureReporter({})
        const pending = deferred()
        const send = vi.fn().mockReturnValue(pending.promise)

        expect(handOffDriverInitFailure(send)).toBe(true)
        expect(send).not.toHaveBeenCalled()
        expect(reporter.isSynchronised).toBe(true)

        runnerEnd(reporter, 'WebDriverError: Request timed out!')
        expect(reporter.isSynchronised).toBe(false)
        await settle()
        expect(send).toHaveBeenCalledTimes(1)
        expect(send).toHaveBeenCalledWith('WebDriverError: Request timed out!')
        expect(reporter.isSynchronised).toBe(false)

        pending.resolve()
        await settle()
        expect(reporter.isSynchronised).toBe(true)
    })

    it.each([undefined, '', { message: 'not a string' }])('passes no runner error when runner:end carries %j', async (error) => {
        reporter = new DriverInitFailureReporter({})
        const send = vi.fn().mockResolvedValue(undefined)
        handOffDriverInitFailure(send)

        runnerEnd(reporter, error)
        await settle()

        expect(send).toHaveBeenCalledTimes(1)
        expect(send.mock.calls[0][0] || undefined).toBeUndefined()
    })

    it('does nothing on runner:end when no failure was handed over', async () => {
        reporter = new DriverInitFailureReporter({})
        runnerEnd(reporter, 'unrelated')
        await settle()

        expect(reporter.isSynchronised).toBe(true)
    })

    it('sends once and declines hand-offs after runner:end', async () => {
        reporter = new DriverInitFailureReporter({})
        const send = vi.fn().mockResolvedValue(undefined)
        handOffDriverInitFailure(send)
        runnerEnd(reporter, 'boom')
        runnerEnd(reporter, 'boom')
        await settle()

        expect(send).toHaveBeenCalledTimes(1)
        expect(handOffDriverInitFailure(send)).toBe(false)
    })

    it('synchronises even when the send rejects or throws', async () => {
        reporter = new DriverInitFailureReporter({})
        handOffDriverInitFailure(() => Promise.reject(new Error('network down')))
        runnerEnd(reporter, 'boom')
        await settle()
        expect(reporter.isSynchronised).toBe(true)

        const second = new DriverInitFailureReporter({})
        handOffDriverInitFailure(() => {
            throw new Error('sync throw')
        })
        expect(() => runnerEnd(second, 'boom')).not.toThrow()
        await settle()
        expect(second.isSynchronised).toBe(true)
    })

    it('never writes to the user output directory or the runner stream', () => {
        const outputDir = path.join(os.tmpdir(), `dif-reporter-${process.pid}-${Date.now()}`)
        const writeStream = { write: vi.fn() }
        reporter = new DriverInitFailureReporter({ outputDir, logFile: path.join(outputDir, 'wdio-0-0-reporter.log'), writeStream })

        expect(fs.existsSync(outputDir)).toBe(false)
        expect(writeStream.write).not.toHaveBeenCalled()
    })
})
