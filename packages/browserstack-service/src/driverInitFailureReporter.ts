import WDIOReporter from '@wdio/reporter'
import type { RunnerStats } from '@wdio/reporter'
import type { Reporters } from '@wdio/types'

export type DriverInitFailureSender = (runnerError?: string) => Promise<void>

let activeReporter: DriverInitFailureReporter | undefined

// wdio exposes the newSession error only on `runner:end`; false when no reporter will see it
export function handOffDriverInitFailure(send: DriverInitFailureSender): boolean {
    if (!activeReporter) {
        return false
    }
    activeReporter.deferSend(send)
    return true
}

export default class DriverInitFailureReporter extends WDIOReporter {
    private _pendingSend?: DriverInitFailureSender
    private _synchronised = true

    constructor (options: Partial<Reporters.Options>) {
        super({ ...options, outputDir: undefined, logFile: undefined, stdout: true, writeStream: { write: () => true } })
        activeReporter = this
    }

    deferSend (send: DriverInitFailureSender) {
        this._pendingSend = send
    }

    get isSynchronised () {
        return this._synchronised
    }

    onRunnerEnd (runnerStats: RunnerStats) {
        if (activeReporter === this) {
            activeReporter = undefined
        }
        const send = this._pendingSend
        this._pendingSend = undefined
        if (!send) {
            return
        }
        this._synchronised = false
        const runnerError = typeof runnerStats?.error === 'string' ? runnerStats.error : undefined
        Promise.resolve()
            .then(() => send(runnerError))
            .catch(() => {})
            .finally(() => {
                this._synchronised = true
            })
    }
}
