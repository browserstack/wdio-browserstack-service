import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@wdio/logger', () => import(path.join(process.cwd(), '__mocks__', '@wdio/logger')))

import { isExcludedByGrep, reportSuiteSkipped, setMochaGrep } from '../../src/cli/skipReporter.js'
import { TestFrameworkState } from '../../src/cli/states/testFrameworkState.js'
import type TestFramework from '../../src/cli/frameworks/testFramework.js'

// same parsing as Mocha.prototype.grep
const MOCHA_CLASS = `class Mocha {
    grep(re) {
        const arg = re.match(/^\\/(.*)\\/([gimy]{0,4})$|.*/)
        this.options.grep = new RegExp(arg[1] || arg[0], arg[2])
        return this
    }
}`

const MOCHA_CJS = {
    'package.json': JSON.stringify({ name: 'mocha', version: '10.0.0', main: 'index.js' }),
    'index.js': `${MOCHA_CLASS}\nmodule.exports = Mocha`
}

const esmMocha = (exports: string) => ({
    'package.json': JSON.stringify({ name: 'mocha', version: '12.0.0', type: 'module', exports: './index.js' }),
    'index.js': `${MOCHA_CLASS}\n${exports}`
})

describe('mocha grep in the skip reporter', () => {
    let project: string

    function installMocha(files: Record<string, string>) {
        const dir = path.join(project, 'node_modules', 'mocha')
        fs.mkdirSync(dir, { recursive: true })
        for (const [name, content] of Object.entries(files)) {
            fs.writeFileSync(path.join(dir, name), content)
        }
    }

    const excluded = (title: string) => isExcludedByGrep({ fullTitle: () => title })

    beforeEach(() => {
        project = fs.mkdtempSync(path.join(os.tmpdir(), 'mocha-grep-'))
        fs.writeFileSync(path.join(project, 'package.json'), '{}')
        vi.spyOn(process, 'cwd').mockReturnValue(project)
    })

    afterEach(() => {
        setMochaGrep(undefined)
        vi.restoreAllMocks()
        fs.rmSync(project, { recursive: true, force: true })
    })

    it.each([
        ['a CommonJS class', MOCHA_CJS],
        ['an ES module with a default export', esmMocha('export default Mocha')],
        ['an ES module with a named export', esmMocha('export { Mocha }')],
        ['an ES module with both', esmMocha('export { Mocha }\nexport default Mocha')]
    ])('compiles a plain-text grep when mocha is %s', (_shape, files) => {
        installMocha(files)
        setMochaGrep({ grep: 'suite selected' })
        expect(excluded('suite selected')).toBe(false)
        expect(excluded('suite other')).toBe(true)
    })

    it('reports only the selected test when a hook fails, for a plain-text grep', async () => {
        installMocha(esmMocha('export { Mocha }\nexport default Mocha'))
        setMochaGrep({ grep: 'suite selected' })
        const framework = { trackEvent: vi.fn().mockResolvedValue(undefined) }
        const parent = { title: 'suite' }
        const nested = { title: 'nested' }
        await reportSuiteSkipped(framework as unknown as TestFramework, {
            tests: [
                { title: 'selected', parent, fullTitle: () => 'suite selected' },
                { title: 'rejected', parent, fullTitle: () => 'suite rejected' }
            ],
            suites: [{ tests: [{ title: 'rejected too', parent: nested, fullTitle: () => 'suite nested rejected too' }], suites: [] }]
        })

        const reported = framework.trackEvent.mock.calls
            .filter(([state]) => state === TestFrameworkState.INIT_TEST)
            .map(([, , args]) => args.test.title)
        expect(reported).toEqual(['selected'])
    })

    it('honours fgrep and invert', () => {
        setMochaGrep({ fgrep: 'a.b' })
        expect(excluded('suite a.b')).toBe(false)
        expect(excluded('suite axb')).toBe(true)

        setMochaGrep({ grep: /selected/g, invert: true })
        expect(excluded('suite selected')).toBe(true)
        expect(excluded('suite other')).toBe(false)
    })

    it('excludes nothing without a grep, or when mocha cannot be loaded', () => {
        setMochaGrep({})
        expect(excluded('suite any')).toBe(false)

        setMochaGrep({ grep: 'selected' })
        expect(excluded('suite any')).toBe(false)
    })
})
