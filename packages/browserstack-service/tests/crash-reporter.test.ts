import got from 'got'
import { DATA_ENDPOINT } from '../build/constants.js'
import CrashReporter from '../src/crash-reporter.js'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import * as bstackLogger from '../src/bstackLogger.js'

vi.mock('got')

const bstackLoggerSpy = vi.spyOn(bstackLogger.BStackLogger, 'logToFile')
bstackLoggerSpy.mockImplementation(() => {})

describe('CrashReporter', () => {
    afterEach(() => {
        vi.resetAllMocks()
        delete process.env.CREDENTIALS_FOR_CRASH_REPORTING
        delete process.env.userConfigForReporting
    })

    describe('uploadCrashReport', () => {
        it ('should return if creds are not valid', () => {
            process.env.CREDENTIALS_FOR_CRASH_REPORTING = 'some invalid credentials'
            expect(() => {
                CrashReporter.uploadCrashReport('some exception', 'some stack')
            }).not.toThrow()
        })

        it('should return if no username or key', () => {
            process.env.CREDENTIALS_FOR_CRASH_REPORTING = '{}'
            expect(() => {
                CrashReporter.uploadCrashReport('some exception', 'some stack')
            }).not.toThrow()
        })

        describe('valid credentials', () => {
            const mockedGot = vi.mocked(got)

            beforeEach(() => {
                process.env.CREDENTIALS_FOR_CRASH_REPORTING = JSON.stringify({ 'username': 'user', 'password': 'password' })
                process.env.userConfigForReporting = JSON.stringify({})
            })

            it('should not raise any exception', () => {
                mockedGot.post = vi.fn().mockReturnValue({
                    text: () => new Promise((resolve) => {
                        resolve('success')
                    })
                })
                expect(() => CrashReporter.uploadCrashReport('some exception', 'some stack')).not.toThrow()
                expect(mockedGot.post).toBeCalledTimes(1)

            })

            it('should send empty config if fetching config fails', () => {
                mockedGot.post = vi.fn().mockReturnValue({
                    text: () => new Promise((resolve) => {
                        resolve('success')
                    })
                })
                const url = `${DATA_ENDPOINT}/api/v1/analytics`
                expect(() => CrashReporter.uploadCrashReport('some exception', 'some stack')).not.toThrow()
                expect(mockedGot.post).toBeCalledTimes(1)
                expect(mockedGot.post).toBeCalledWith(url, expect.objectContaining({
                    json: expect.objectContaining({
                        config: {}
                    })
                }))
            })

            it('should not raise error if request fails', () => {
                mockedGot.post = vi.fn().mockReturnValue({
                    text: () => new Promise((resolve, reject) => {
                        reject('failed')
                    })
                })
                expect(() => CrashReporter.uploadCrashReport('some exception', 'some stack')).not.toThrow()
                expect(mockedGot.post).toBeCalledTimes(1)
            })
        })
    })

    describe('filterCapabilities', () => {
        it('should redact access keys in W3C, legacy and multiremote capabilities', () => {
            const filtered = CrashReporter.filterCapabilities([
                { browserName: 'chrome', 'bstack:options': { accessKey: 'secret', os: 'Windows' } },
                { browserName: 'chrome', 'browserstack.key': 'secret', 'browserstack.accessKey': 'secret' },
                { browserA: { key: 'secret', capabilities: { browserName: 'edge', 'bstack:options': { accessKey: 'secret' } } } }
            ] as any)

            expect(filtered).toEqual([
                { browserName: 'chrome', 'bstack:options': { accessKey: '[REDACTED]', os: 'Windows' } },
                { browserName: 'chrome', 'browserstack.key': '[REDACTED]', 'browserstack.accessKey': '[REDACTED]' },
                { browserA: { key: '[REDACTED]', capabilities: { browserName: 'edge', 'bstack:options': { accessKey: '[REDACTED]' } } } }
            ])
        })

        it('should not change the capabilities it is given', () => {
            const capabilities = [{ 'bstack:options': { accessKey: 'secret' } }]
            CrashReporter.filterCapabilities(capabilities as any)

            expect(capabilities).toEqual([{ 'bstack:options': { accessKey: 'secret' } }])
        })
    })

    describe('filterPII', () => {
        it('should delete user and key from testReportingOptions', () => {
            const filtered = CrashReporter.filterPII({
                framework: 'some framework',
                capabilities: {},
                services: [['browserstack', { testReportingOptions: { user: 'username', key: 'access-key', projectName: 'name' } }]]
            } as any)

            expect(filtered.services).toEqual([['browserstack', { testReportingOptions: { projectName: 'name' } }]])
        })

        it('should delete user key from L1', () => {
            const userConfig = {
                'framework': 'some framework',
                'user': 'some user',
                'key': 'key',
                'some_other_keys': 'value',
                capabilities: {},
                services: []
            }
            const filteredConfig = CrashReporter.filterPII(userConfig)
            expect(filteredConfig).toEqual({
                'framework': 'some framework',
                'some_other_keys': 'value',
                capabilities: {},
                services: []
            })
        })

        it('should delete user key from testObservabilityOptions', () => {
            const userConfig = {
                'framework': 'some framework',
                'user': 'some user',
                'key': 'key',
                capabilities: {},
                services: [
                    ['browserstack', {
                        testObservabilityOptions: {
                            user: 'username',
                            key: 'access-key',
                        },
                    }]
                ]
            }

            // @ts-ignore
            const filteredConfig = CrashReporter.filterPII(userConfig)
            expect(filteredConfig).toEqual({
                'framework': 'some framework',
                capabilities: {},
                services: [
                    ['browserstack', {
                        testObservabilityOptions: {
                        },
                    }]
                ]
            })
        })

        it('should delete user key from browserstack service options', () => {
            const userConfig = {
                'framework': 'some framework',
                'user': 'some user',
                'key': 'key',
                capabilities: {},
                services: [
                    ['browserstack', {
                        user: 'username',
                        key: 'access-key',
                    }]
                ]
            }

            const filteredConfig = CrashReporter.filterPII(userConfig as any)
            expect(filteredConfig).toEqual({
                'framework': 'some framework',
                capabilities: {},
                services: [
                    ['browserstack', {}]
                ]
            })
        })
    })
})
