import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import logger from '@wdio/logger'

const log = logger('wdio-browserstack-service:helpers')

// Constants
const MAX_GIT_META_DATA_SIZE_IN_BYTES = 512 * 1024 // 512 KB
const MAX_GIT_OUTPUT_SIZE_IN_BYTES = 10 * 1024 * 1024 // 10 MB
const MAX_GIT_REF_LENGTH = 256
const SAFE_GIT_REF_PATTERN = /^[a-zA-Z0-9_./+@,#=-]+$/

/**
 * Check that a git ref (branch, tag or commit hash) is safe to pass to git as an argument.
 * A leading dash is rejected so that a ref is never read as an option.
 */
function isValidGitRef(ref: string): boolean {
    return Boolean(ref) &&
        ref.length <= MAX_GIT_REF_LENGTH &&
        !ref.startsWith('-') &&
        SAFE_GIT_REF_PATTERN.test(ref)
}

/**
 * Run git without a shell, so that argument values are never interpreted as shell syntax
 */
function safeGitCommand(args: string[]): string {
    const result = spawnSync('git', args, {
        encoding: 'utf-8',
        maxBuffer: MAX_GIT_OUTPUT_SIZE_IN_BYTES
    })
    if (result.error) {
        throw result.error
    }
    if (result.status !== 0) {
        throw new Error(result.stderr || `git ${args[0]} exited with status ${result.status}`)
    }
    return result.stdout.trim()
}

/**
 * Get host information for the test orchestration
 */
export function getHostInfo() {
    return {
        hostname: os.hostname(),
        platform: process.platform,
        architecture: process.arch,
        release: os.release(),
        username: os.userInfo().username
    }
}

/**
 * Format git author information
 */
function gitAuthor(name: string, email: string): string {
    if (!name && !email) {
        return ''
    }
    return `${name} (${email})`
}

/**
 * Get the size of a JSON object in bytes
 */
function getSizeOfJsonObjectInBytes(obj: any): number {
    try {
        const jsonString = JSON.stringify(obj)
        return Buffer.byteLength(jsonString, 'utf8')
    } catch (e) {
        log.error(`Error calculating object size: ${e}`)
        return 0
    }
}

/**
 * Truncate a string to reduce its size by the specified number of bytes
 */
function truncateString(str: string, bytesToTruncate: number): string {
    if (!str || bytesToTruncate <= 0) {
        return str
    }

    const originalBytes = Buffer.byteLength(str, 'utf8')
    const targetBytes = Math.max(0, originalBytes - bytesToTruncate)

    if (targetBytes >= originalBytes) {
        return str
    }

    // Perform binary search to find the right truncation point
    let left = 0
    let right = str.length

    while (left < right) {
        const mid = Math.floor((left + right) / 2)
        const truncated = str.substring(0, mid)
        const bytes = Buffer.byteLength(truncated, 'utf8')

        if (bytes <= targetBytes) {
            left = mid + 1
        } else {
            right = mid
        }
    }

    return str.substring(0, left - 1) + '...'
}

/**
 * Check and truncate VCS info if needed
 */
function checkAndTruncateVcsInfo(gitMetaData: Record<string, any>): Record<string, any> {
    const gitMetaDataSizeInBytes = getSizeOfJsonObjectInBytes(gitMetaData)

    if (gitMetaDataSizeInBytes && gitMetaDataSizeInBytes > MAX_GIT_META_DATA_SIZE_IN_BYTES) {
        const truncateSize = gitMetaDataSizeInBytes - MAX_GIT_META_DATA_SIZE_IN_BYTES
        const truncatedCommitMessage = truncateString(gitMetaData.commit_message, truncateSize)
        gitMetaData.commit_message = truncatedCommitMessage
        log.info(`The commit has been truncated. Size of commit after truncation is ${getSizeOfJsonObjectInBytes(gitMetaData) / 1024} KB`)
    }
    return gitMetaData
}

/**
 * Get git metadata
 */
export function getGitMetadata(): Record<string, any> {
    try {
        // Find git repo root
        const rootOutput = safeGitCommand(['rev-parse', '--show-toplevel'])
        const commonDirOutput = safeGitCommand(['rev-parse', '--git-common-dir'])

        // Get basic git info
        const sha = safeGitCommand(['rev-parse', 'HEAD'])
        const shortSha = safeGitCommand(['rev-parse', '--short', 'HEAD'])
        const branch = safeGitCommand(['rev-parse', '--abbrev-ref', 'HEAD'])

        let tag = ''
        try {
            tag = safeGitCommand(['describe', '--all', '--tags', '--exact-match'])
        } catch (e) {
            // Tag might not exist
        }

        // Get commit info
        const commitAuthorName = safeGitCommand(['log', '-1', '--pretty=%an'])
        const commitAuthorEmail = safeGitCommand(['log', '-1', '--pretty=%ae'])
        const commitAuthorDate = safeGitCommand(['log', '-1', '--pretty=%aI'])
        const committerName = safeGitCommand(['log', '-1', '--pretty=%cn'])
        const committerEmail = safeGitCommand(['log', '-1', '--pretty=%ce'])
        const committerDate = safeGitCommand(['log', '-1', '--pretty=%cI'])
        const commitMessage = safeGitCommand(['log', '-1', '--pretty=%B'])

        // Get last tag and commits since
        let lastTag = ''
        let commitsSinceLastTag = ''
        try {
            lastTag = safeGitCommand(['describe', '--tags', '--abbrev=0', '--always'])
            if (isValidGitRef(lastTag)) {
                commitsSinceLastTag = safeGitCommand(['rev-list', `${sha}..${lastTag}`, '--count'])
            }
        } catch (e) {
            // Last tag might not exist
        }

        // Get remotes
        const remotesOutput = safeGitCommand(['remote', '-v'])
        const remoteLines = remotesOutput.split('\n')
        const remotes: Record<string, any>[] = []
        const processedRemotes = new Set()

        for (const line of remoteLines) {
            const parts = line.split(/\s+/)
            if (parts.length >= 2) {
                const remoteName = parts[0]
                const remoteUrl = parts[1]

                // Only process each remote once (git remote -v shows fetch and push)
                const key = `${remoteName}:${remoteUrl}`
                if (!processedRemotes.has(key)) {
                    processedRemotes.add(key)
                    remotes.push({
                        name: remoteName,
                        url: remoteUrl
                    })
                }
            }
        }

        const info = {
            sha,
            short_sha: shortSha,
            branch,
            tag,
            committer: gitAuthor(committerName, committerEmail),
            committer_date: committerDate,
            author: gitAuthor(commitAuthorName, commitAuthorEmail),
            author_date: commitAuthorDate,
            commit_message: commitMessage,
            root: rootOutput,
            common_git_dir: commonDirOutput,
            worktree_git_dir: commonDirOutput,
            last_tag: lastTag,
            commits_since_last_tag: commitsSinceLastTag
        }

        const gitMetaData = {
            name: 'git',
            ...info,
            remotes
        }

        return checkAndTruncateVcsInfo(gitMetaData)
    } catch (e) {
        log.error(`Error getting git metadata: ${e}`)
        return {}
    }
}

/**
 * Check if a git metadata result is valid
 */
function isValidGitResult(result: Record<string, any>): boolean {
    return (
        Array.isArray(result.filesChanged) &&
        result.filesChanged.length > 0 &&
        Array.isArray(result.authors) &&
        result.authors.length > 0
    )
}

/**
 * Get base branch from repository
 */
function getBaseBranch(): string | null {
    try {
        // Try to get the default branch from origin/HEAD symbolic ref (works for most providers)
        try {
            const originHeadOutput = safeGitCommand(['symbolic-ref', 'refs/remotes/origin/HEAD'])
            if (originHeadOutput.startsWith('refs/remotes/origin/')) {
                const originHead = originHeadOutput.replace('refs/remotes/', '')
                if (isValidGitRef(originHead)) {
                    return originHead
                }
                log.debug(`Ignoring unsafe base branch name: ${originHead}`)
            }
        } catch (e) {
            // Symbolic ref might not exist
        }

        // Fallback: use the first safe branch in local heads
        try {
            const branchesOutput = safeGitCommand(['branch'])
            const branches = branchesOutput.split('\n').filter(Boolean)
            for (const branch of branches) {
                // A detached HEAD is listed as '* (HEAD detached at <sha>)': there is no local base
                if (/^\*\s+\(/.test(branch)) {
                    return null
                }

                // Remove the '* ' from current branch if present
                const localBranch = branch.replace(/^\*\s+/, '').trim()
                if (isValidGitRef(localBranch)) {
                    return localBranch
                }
                log.debug(`Ignoring unsafe base branch name: ${localBranch}`)
            }
        } catch (e) {
            // Branches might not exist
        }

        // Fallback: use the first remote branch if available
        try {
            const remoteBranchesOutput = safeGitCommand(['branch', '-r'])
            const remoteBranches = remoteBranchesOutput.split('\n').filter(Boolean)
            for (const branch of remoteBranches) {
                const cleanBranch = branch.trim()
                if (cleanBranch.startsWith('origin/') && !cleanBranch.includes('HEAD')) {
                    if (isValidGitRef(cleanBranch)) {
                        return cleanBranch
                    }
                    log.debug(`Ignoring unsafe base branch name: ${cleanBranch}`)
                }
            }
        } catch (e) {
            // Remote branches might not exist
        }
    } catch (e) {
        log.debug(`Error finding base branch: ${e}`)
    }

    return null
}

/**
 * Get changed files from commits
 */
function getChangedFilesFromCommits(commitHashes: string[]): string[] {
    const changedFiles = new Set<string>()

    try {
        for (const commit of commitHashes) {
            if (!isValidGitRef(commit)) {
                log.debug(`Skipping unsafe commit hash: ${commit}`)
                continue
            }

            try {
                // Check if commit has parents
                const parentsOutput = safeGitCommand(['log', '-1', '--pretty=%P', commit])
                const parents = parentsOutput.split(' ').filter(Boolean)

                for (const parent of parents) {
                    if (!isValidGitRef(parent)) {
                        log.debug(`Skipping unsafe parent hash: ${parent}`)
                        continue
                    }

                    const diffOutput = safeGitCommand(['diff', '--name-only', parent, commit])
                    const files = diffOutput.split('\n').filter(Boolean)

                    for (const file of files) {
                        changedFiles.add(file)
                    }
                }
            } catch (e) {
                log.debug(`Error processing commit ${commit}: ${e}`)
            }
        }
    } catch (e) {
        log.debug(`Error getting changed files from commits: ${e}`)
    }

    return Array.from(changedFiles)
}

/**
 * Get Git metadata for AI selection
 * @param multiRepoSource Array of repository paths for multi-repo setup
 */
export function getGitMetadataForAISelection(folders: string[] = []): any[] {
    if (folders && folders.length === 0) {
        return []
    }
    if (folders === null) {
        folders = [process.cwd()]
    }

    // Deduplicate folders to avoid calculating PR diff multiple times for the same source
    // Normalize paths using path.resolve to handle relative paths, trailing slashes, etc.
    const uniqueFolders = [...new Set(folders.map(f => path.resolve(f)))]
    log.debug(`Processing ${uniqueFolders.length} unique folders out of ${folders.length} total`)

    const results: any[] = []

    for (const folder of uniqueFolders) {
        const originalDir = process.cwd()
        try {
            // Initialize the result structure
            const result: Record<string, any> = {
                prId: '',
                filesChanged: [],
                authors: [],
                prDate: '',
                commitMessages: [],
                prTitle: '',
                prDescription: '',
                prRawDiff: ''
            }

            // Change directory to the folder
            process.chdir(folder)

            // Get current branch and latest commit
            const currentBranch = safeGitCommand(['rev-parse', '--abbrev-ref', 'HEAD'])
            const latestCommit = safeGitCommand(['rev-parse', 'HEAD'])
            result.prId = latestCommit

            if (!isValidGitRef(latestCommit)) {
                log.warn(`Skipping folder ${folder}: unsafe commit hash (${latestCommit})`)
                process.chdir(originalDir)
                continue
            }

            // HEAD names the same commit, so an unsafe branch name is never passed to git
            const currentRef = isValidGitRef(currentBranch) ? currentBranch : 'HEAD'

            // Find base branch
            const baseBranch = getBaseBranch()
            log.debug(`Base branch for comparison: ${baseBranch}`)

            let commits: string[] = []

            if (baseBranch) {
                try {
                    // Get changed files between base branch and current branch
                    const changedFilesOutput = safeGitCommand(['diff', '--name-only', `${baseBranch}..${currentRef}`])
                    log.debug(`Changed files between ${baseBranch} and ${currentRef}: ${changedFilesOutput}`)
                    result.filesChanged = changedFilesOutput.split('\n').filter(f => f.trim())

                    // Get commits between base branch and current branch
                    const commitsOutput = safeGitCommand(['log', `${baseBranch}..${currentRef}`, '--pretty=%H'])
                    commits = commitsOutput.split('\n').filter(Boolean)
                } catch (e) {
                    log.debug('Failed to get changed files from branch comparison. Falling back to recent commits.')
                    // Fallback to recent commits
                    const recentCommitsOutput = safeGitCommand(['log', '-10', '--pretty=%H'])
                    commits = recentCommitsOutput.split('\n').filter(Boolean)

                    if (commits.length > 0) {
                        result.filesChanged = getChangedFilesFromCommits(commits.slice(0, 5))
                    }
                }
            } else {
                // Fallback to recent commits
                const recentCommitsOutput = safeGitCommand(['log', '-10', '--pretty=%H'])
                commits = recentCommitsOutput.split('\n').filter(Boolean)

                if (commits.length > 0) {
                    result.filesChanged = getChangedFilesFromCommits(commits.slice(0, 5))
                }
            }

            // Process commit authors and messages
            const authorsSet = new Set<string>()
            const commitMessages: any[] = []

            // Only process commits if we have them
            if (commits.length > 0) {
                for (const commit of commits) {
                    if (!isValidGitRef(commit)) {
                        log.debug(`Skipping unsafe commit hash: ${commit}`)
                        continue
                    }

                    try {
                        const commitMessage = safeGitCommand(['log', '-1', '--pretty=%B', commit])
                        log.debug(`Processing commit: ${commitMessage}`)

                        const authorName = safeGitCommand(['log', '-1', '--pretty=%an', commit])
                        authorsSet.add(authorName || 'Unknown')

                        commitMessages.push({
                            message: commitMessage.trim(),
                            user: authorName || 'Unknown'
                        })
                    } catch (e) {
                        log.debug(`Error processing commit ${commit}: ${e}`)
                    }
                }
            }

            // If we have no commits but have changed files, add a fallback author
            if (commits.length === 0 && result.filesChanged.length > 0) {
                try {
                    // Try to get current git user as fallback
                    const fallbackAuthor = safeGitCommand(['config', 'user.name']) || 'Unknown'
                    authorsSet.add(fallbackAuthor)
                    log.debug(`Added fallback author: ${fallbackAuthor}`)
                } catch (e) {
                    authorsSet.add('Unknown')
                    log.debug('Added Unknown as fallback author')
                }
            }

            result.authors = Array.from(authorsSet)
            result.commitMessages = commitMessages

            // Get commit date
            if (latestCommit) {
                const commitDate = safeGitCommand(['log', '-1', '--pretty=%cd', '--date=format:%Y-%m-%d', latestCommit])
                result.prDate = commitDate.replace(/'/g, '')
            }

            // Set PR title and description from latest commit if not already set
            if ((!result.prTitle || result.prTitle.trim() === '') && latestCommit) {
                try {
                    const latestCommitMessage = safeGitCommand(['log', '-1', '--pretty=%B', latestCommit])
                    const messageLines = latestCommitMessage.trim().split('\n')
                    result.prTitle = messageLines[0] || ''

                    if (messageLines.length > 2) {
                        result.prDescription = messageLines.slice(2).join('\n').trim()
                    }
                } catch (e) {
                    log.debug(`Error extracting commit message for PR title: ${e}`)
                }
            }

            // Reset directory
            process.chdir(originalDir)

            results.push(result)
        } catch (e) {
            log.error(`Exception in populating Git metadata for AI selection (folder: ${folder}): ${e}`)

            // Reset directory if needed
            try {
                process.chdir(originalDir)
            } catch (dirError) {
                log.error(`Error resetting directory: ${dirError}`)
            }
        }
    }

    // Filter out results with empty filesChanged
    const filteredResults = results.filter(isValidGitResult)

    // Map to required output format
    const formattedResults = filteredResults.map((result) => ({
        prId: result.prId || '',
        filesChanged: Array.isArray(result.filesChanged) ? result.filesChanged : [],
        authors: Array.isArray(result.authors) ? result.authors : [],
        prDate: result.prDate || '',
        commitMessages: Array.isArray(result.commitMessages)
            ? result.commitMessages.map((cm: { message?: string, user?: string }) => ({
                message: cm.message || '',
                user: cm.user || ''
            }))
            : [],
        prTitle: result.prTitle || '',
        prDescription: result.prDescription || '',
        prRawDiff: result.prRawDiff || ''
    }))
    return formattedResults

}
