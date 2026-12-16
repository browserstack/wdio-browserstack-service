import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'

import { getGitMetadata, getGitMetadataForAISelection } from '../../src/testorchestration/helpers.js'

vi.mock('node:child_process', () => ({
    spawnSync: vi.fn()
}))

const HEAD_SHA = 'a3f1c9e2b7d4056f8e1a2b3c4d5e6f7089abcdef'
const OLDER_SHA = 'b4e2d0f3c8e5167a9f2b3c4d5e6f708192bcdef0'
const PARENT_SHA = 'c5f3e1a4d9f6278b0a3c4d5e6f7081a2b3cdef01'

const headCommitReplies = {
    [`log -1 --pretty=%B ${HEAD_SHA}`]: 'Add login',
    [`log -1 --pretty=%an ${HEAD_SHA}`]: 'Ada',
    [`log -1 --pretty=%cd --date=format:%Y-%m-%d ${HEAD_SHA}`]: '2026-12-01'
}

/**
 * Answer git calls from a map keyed by the space-joined arguments. Any other call fails.
 */
function stubGit(replies: Record<string, string>) {
    vi.mocked(spawnSync).mockImplementation(((_command: string, args: string[]) => {
        const reply = replies[args.join(' ')]
        if (reply === undefined) {
            return { status: 1, stdout: '', stderr: `unexpected call: git ${args.join(' ')}` }
        }
        return { status: 0, stdout: `${reply}\n`, stderr: '' }
    }) as unknown as typeof spawnSync)
}

function gitArguments(): string[] {
    return vi.mocked(spawnSync).mock.calls.flatMap(([, args]) => args as string[])
}

describe('testorchestration helpers', () => {
    beforeEach(() => {
        vi.mocked(spawnSync).mockReset()
        vi.spyOn(process, 'chdir').mockImplementation(() => {})
    })

    afterEach(() => {
        vi.restoreAllMocks()
    })

    describe('getGitMetadataForAISelection', () => {
        it('should collect changed files, authors and commit messages for a branch', () => {
            stubGit({
                'rev-parse --abbrev-ref HEAD': 'feature/login',
                'rev-parse HEAD': HEAD_SHA,
                'symbolic-ref refs/remotes/origin/HEAD': 'refs/remotes/origin/main',
                'diff --name-only origin/main..feature/login': 'src/login.ts\nsrc/session.ts',
                'log origin/main..feature/login --pretty=%H': `${HEAD_SHA}\n${OLDER_SHA}`,
                [`log -1 --pretty=%B ${HEAD_SHA}`]: 'Add login\n\nKeeps the session alive',
                [`log -1 --pretty=%an ${HEAD_SHA}`]: 'Ada',
                [`log -1 --pretty=%B ${OLDER_SHA}`]: 'Fix typo',
                [`log -1 --pretty=%an ${OLDER_SHA}`]: 'Lin',
                [`log -1 --pretty=%cd --date=format:%Y-%m-%d ${HEAD_SHA}`]: '2026-12-01'
            })

            expect(getGitMetadataForAISelection([process.cwd()])).toEqual([{
                prId: HEAD_SHA,
                filesChanged: ['src/login.ts', 'src/session.ts'],
                authors: ['Ada', 'Lin'],
                prDate: '2026-12-01',
                commitMessages: [
                    { message: 'Add login\n\nKeeps the session alive', user: 'Ada' },
                    { message: 'Fix typo', user: 'Lin' }
                ],
                prTitle: 'Add login',
                prDescription: 'Keeps the session alive',
                prRawDiff: ''
            }])
        })

        it('should run git without a shell', () => {
            stubGit({
                'rev-parse --abbrev-ref HEAD': 'main',
                'rev-parse HEAD': HEAD_SHA
            })

            getGitMetadataForAISelection([process.cwd()])

            expect(spawnSync).toHaveBeenCalled()
            for (const [command, args, options] of vi.mocked(spawnSync).mock.calls) {
                expect(command).toBe('git')
                expect(Array.isArray(args)).toBe(true)
                expect(options).not.toHaveProperty('shell')
            }
        })

        it('should keep a branch name that only uses characters git allows', () => {
            const branch = 'release/1.0+build@team,fix#12=final'
            stubGit({
                'rev-parse --abbrev-ref HEAD': branch,
                'rev-parse HEAD': HEAD_SHA,
                'symbolic-ref refs/remotes/origin/HEAD': 'refs/remotes/origin/main',
                [`diff --name-only origin/main..${branch}`]: 'src/login.ts',
                [`log origin/main..${branch} --pretty=%H`]: HEAD_SHA,
                ...headCommitReplies
            })

            const [result] = getGitMetadataForAISelection([process.cwd()])

            expect(result.filesChanged).toEqual(['src/login.ts'])
            expect(result.authors).toEqual(['Ada'])
        })

        it.each([
            ['carries shell syntax', 'main;touch${IFS}/tmp/pwned.txt;echo${IFS}PWNED'],
            ['could be read as an option', '-n']
        ])('should compare against HEAD when the branch name %s', (_reason, branch) => {
            stubGit({
                'rev-parse --abbrev-ref HEAD': branch,
                'rev-parse HEAD': HEAD_SHA,
                'symbolic-ref refs/remotes/origin/HEAD': 'refs/remotes/origin/main',
                'diff --name-only origin/main..HEAD': 'src/login.ts',
                'log origin/main..HEAD --pretty=%H': HEAD_SHA,
                ...headCommitReplies
            })

            const [result] = getGitMetadataForAISelection([process.cwd()])

            expect(result.filesChanged).toEqual(['src/login.ts'])
            expect(result.authors).toEqual(['Ada'])
            expect(gitArguments().some(argument => argument === branch || argument.endsWith(`..${branch}`))).toBe(false)
        })

        it('should skip unsafe local branches and use the first safe one as the base', () => {
            stubGit({
                'rev-parse --abbrev-ref HEAD': 'feature/login',
                'rev-parse HEAD': HEAD_SHA,
                'branch': '  $(id)\n  develop\n* feature/login',
                'diff --name-only develop..feature/login': 'src/login.ts',
                'log develop..feature/login --pretty=%H': HEAD_SHA,
                ...headCommitReplies
            })

            const [result] = getGitMetadataForAISelection([process.cwd()])

            expect(result.filesChanged).toEqual(['src/login.ts'])
            expect(gitArguments().some(argument => argument.includes('id)'))).toBe(false)
        })

        it('should fall back to recent commits when HEAD is detached and origin/HEAD is not set', () => {
            stubGit({
                'rev-parse --abbrev-ref HEAD': 'HEAD',
                'rev-parse HEAD': HEAD_SHA,
                'branch': `* (HEAD detached at ${HEAD_SHA.slice(0, 7)})\n  feature/login\n  main`,
                'branch -r': '  origin/feature/login',
                'diff --name-only feature/login..HEAD': '',
                'log feature/login..HEAD --pretty=%H': '',
                'diff --name-only origin/feature/login..HEAD': '',
                'log origin/feature/login..HEAD --pretty=%H': '',
                'log -10 --pretty=%H': HEAD_SHA,
                [`log -1 --pretty=%P ${HEAD_SHA}`]: PARENT_SHA,
                [`diff --name-only ${PARENT_SHA} ${HEAD_SHA}`]: 'src/login.ts',
                ...headCommitReplies
            })

            const [result] = getGitMetadataForAISelection([process.cwd()])

            expect(result.filesChanged).toEqual(['src/login.ts'])
            expect(result.authors).toEqual(['Ada'])
            expect(gitArguments().some(argument => argument.includes('..'))).toBe(false)
        })

        it('should ignore unsafe base branches and fall back to recent commits', () => {
            stubGit({
                'rev-parse --abbrev-ref HEAD': 'feature/login',
                'rev-parse HEAD': HEAD_SHA,
                'symbolic-ref refs/remotes/origin/HEAD': 'refs/remotes/origin/main;id',
                'branch': '* $(id)\n  fix|id',
                'branch -r': '  origin/`id`',
                'log -10 --pretty=%H': HEAD_SHA,
                [`log -1 --pretty=%P ${HEAD_SHA}`]: PARENT_SHA,
                [`diff --name-only ${PARENT_SHA} ${HEAD_SHA}`]: 'src/login.ts',
                ...headCommitReplies
            })

            const [result] = getGitMetadataForAISelection([process.cwd()])

            expect(result.filesChanged).toEqual(['src/login.ts'])
            expect(result.authors).toEqual(['Ada'])
            expect(gitArguments().some(argument => argument.includes('id)') || argument.includes(';id') || argument.includes('|id') || argument.includes('`'))).toBe(false)
        })
    })

    describe('getGitMetadata', () => {
        const baseReplies = {
            'rev-parse --show-toplevel': '/repo',
            'rev-parse --git-common-dir': '.git',
            'rev-parse HEAD': HEAD_SHA,
            'rev-parse --short HEAD': HEAD_SHA.slice(0, 7),
            'rev-parse --abbrev-ref HEAD': 'main',
            'describe --all --tags --exact-match': 'heads/main',
            'log -1 --pretty=%an': 'Ada',
            'log -1 --pretty=%ae': 'ada@example.com',
            'log -1 --pretty=%aI': '2026-12-01T10:00:00+00:00',
            'log -1 --pretty=%cn': 'Ada',
            'log -1 --pretty=%ce': 'ada@example.com',
            'log -1 --pretty=%cI': '2026-12-01T10:00:00+00:00',
            'log -1 --pretty=%B': 'Add login',
            'remote -v': 'origin\tgit@example.com:acme/app.git (fetch)\norigin\tgit@example.com:acme/app.git (push)'
        }

        it.each(['v1.2.0', 'v1.0.0+build5'])('should count commits since the last tag %s', (tag) => {
            stubGit({
                ...baseReplies,
                'describe --tags --abbrev=0 --always': tag,
                [`rev-list ${HEAD_SHA}..${tag} --count`]: '4'
            })

            expect(getGitMetadata()).toMatchObject({
                name: 'git',
                sha: HEAD_SHA,
                branch: 'main',
                last_tag: tag,
                commits_since_last_tag: '4',
                remotes: [{ name: 'origin', url: 'git@example.com:acme/app.git' }]
            })
        })

        it('should not pass an unsafe tag name to git', () => {
            stubGit({
                ...baseReplies,
                'describe --tags --abbrev=0 --always': 'v1;id'
            })

            expect(getGitMetadata()).toMatchObject({ last_tag: 'v1;id', commits_since_last_tag: '' })
            expect(gitArguments().some(argument => argument.includes(';id'))).toBe(false)
        })
    })
})
