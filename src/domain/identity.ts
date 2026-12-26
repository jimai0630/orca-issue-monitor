import type { NormalizedIssueRef, NormalizedPrRef } from '../protocol'

export interface CliLinkedItem {
  provider?: string | null
  type?: string | null
  number?: number | string | null
  title?: string | null
  url?: string | null
}

export interface CliWorktreeRecord {
  id: string
  identity?: {
    key?: string | null
    executionHostId?: string | null
    instanceId?: string | null
  } | null
  repoId?: string | null
  projectId?: string | null
  hostId?: string | null
  path: string
  branch?: string | null
  displayName?: string | null
  isMainWorktree?: boolean
  isArchived?: boolean
  lastActivityAt?: number | null
  linkedIssue?: number | null
  linkedPR?: number | null
  linkedWorkItem?: CliLinkedItem | null
  linkedItems?: CliLinkedItem[] | null
}

export interface ParsedGitHubRepo {
  host: string
  owner: string
  repo: string
  repoFullName: string
}

export interface ExtractedWorktreeLinks {
  issues: NormalizedIssueRef[]
  pullRequests: NormalizedPrRef[]
  ambiguousReason: string | null
}

const GITHUB_URL_RE =
  /^https?:\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/(issues|pull)\/(\d+)(?:[/?#].*)?$/i

export function formatCanonicalIssueKey(
  host: string,
  owner: string,
  repo: string,
  issueNumber: number
): string {
  return `github:${host.toLowerCase()}:${owner.toLowerCase()}/${repo.toLowerCase()}#${issueNumber}`
}

export function parseGitHubUrl(
  rawUrl: string | null | undefined
):
  | { kind: 'issue'; ref: NormalizedIssueRef }
  | { kind: 'pr'; ref: NormalizedPrRef }
  | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  const match = GITHUB_URL_RE.exec(trimmed)
  if (!match) return null

  const [, rawHost, rawOwner, rawRepo, rawKind, rawNum] = match
  const number = Number.parseInt(rawNum, 10)
  if (!Number.isSafeInteger(number) || number <= 0) return null

  const host = rawHost.toLowerCase()
  const owner = rawOwner
  const repo = rawRepo.replace(/\.git$/i, '')
  const repoFullName = `${owner}/${repo}`
  const cleanUrl = `https://${host}/${owner}/${repo}/${rawKind.toLowerCase()}/${number}`

  if (rawKind.toLowerCase() === 'issues') {
    return {
      kind: 'issue',
      ref: {
        canonicalKey: formatCanonicalIssueKey(host, owner, repo, number),
        provider: 'github',
        host,
        owner,
        repo,
        repoFullName,
        number,
        title: null,
        url: cleanUrl
      }
    }
  }

  return {
    kind: 'pr',
    ref: {
      provider: 'github',
      host,
      owner,
      repo,
      repoFullName,
      number,
      title: null,
      url: cleanUrl
    }
  }
}

export function parseGitHubProjectId(
  projectId: string | null | undefined
): ParsedGitHubRepo | null {
  if (!projectId || typeof projectId !== 'string') return null
  const trimmed = projectId.trim()
  if (!trimmed.toLowerCase().startsWith('github:')) return null
  const rest = trimmed.slice('github:'.length).replace(/^\/+/, '').replace(/\.git$/i, '')
  const parts = rest.split('/').filter(Boolean)

  if (parts.length === 2) {
    const [owner, repo] = parts
    return {
      host: 'github.com',
      owner,
      repo,
      repoFullName: `${owner}/${repo}`
    }
  }

  if (parts.length === 3 && parts[0].includes('.')) {
    const [host, owner, repo] = parts
    return {
      host: host.toLowerCase(),
      owner,
      repo,
      repoFullName: `${owner}/${repo}`
    }
  }

  return null
}

function toPositiveInt(value: number | string | null | undefined): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function cleanTitle(title: string | null | undefined): string | null {
  if (typeof title !== 'string') return null
  const trimmed = title.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * Extracts normalized GitHub issue and PR links from a local Orca CLI worktree record.
 * Never guesses a repository when only a bare issue number exists without repository identity.
 */
export function extractWorktreeIssueLinks(
  record: Pick<CliWorktreeRecord, 'projectId' | 'linkedIssue' | 'linkedWorkItem' | 'linkedItems'>
): ExtractedWorktreeLinks {
  const issuesByKey = new Map<string, NormalizedIssueRef>()
  const prsByKey = new Map<string, NormalizedPrRef>()
  let ambiguousReason: string | null = null

  const fallbackRepo = parseGitHubProjectId(record.projectId)

  const addIssue = (ref: NormalizedIssueRef): void => {
    const existing = issuesByKey.get(ref.canonicalKey)
    if (!existing) {
      issuesByKey.set(ref.canonicalKey, ref)
      return
    }
    issuesByKey.set(ref.canonicalKey, {
      ...existing,
      title: existing.title ?? ref.title,
      url: existing.url ?? ref.url
    })
  }

  const addPr = (ref: NormalizedPrRef): void => {
    const key = `github:${ref.host.toLowerCase()}:${ref.repoFullName.toLowerCase()}#${ref.number}`
    const existing = prsByKey.get(key)
    if (!existing) {
      prsByKey.set(key, ref)
      return
    }
    prsByKey.set(key, {
      ...existing,
      title: existing.title ?? ref.title,
      url: existing.url ?? ref.url
    })
  }

  const candidates: CliLinkedItem[] = []
  if (Array.isArray(record.linkedItems)) {
    for (const item of record.linkedItems) {
      if (item && typeof item === 'object') candidates.push(item)
    }
  }
  if (record.linkedWorkItem && typeof record.linkedWorkItem === 'object') {
    candidates.push(record.linkedWorkItem)
  }

  for (const item of candidates) {
    const provider = typeof item.provider === 'string' ? item.provider.toLowerCase() : null
    if (provider && provider !== 'github') continue

    const parsedUrl = parseGitHubUrl(item.url)
    const title = cleanTitle(item.title)

    if (parsedUrl) {
      if (parsedUrl.kind === 'issue') {
        addIssue({ ...parsedUrl.ref, title })
      } else {
        addPr({ ...parsedUrl.ref, title })
      }
      continue
    }

    // No valid GitHub URL: check explicit GitHub issue/PR metadata + verifiable projectId
    if (provider === 'github') {
      const kind = typeof item.type === 'string' ? item.type.toLowerCase() : ''
      const num = toPositiveInt(item.number)
      if (kind === 'issue') {
        if (num !== null && fallbackRepo) {
          addIssue({
            canonicalKey: formatCanonicalIssueKey(
              fallbackRepo.host,
              fallbackRepo.owner,
              fallbackRepo.repo,
              num
            ),
            provider: 'github',
            host: fallbackRepo.host,
            owner: fallbackRepo.owner,
            repo: fallbackRepo.repo,
            repoFullName: fallbackRepo.repoFullName,
            number: num,
            title,
            url: `https://${fallbackRepo.host}/${fallbackRepo.owner}/${fallbackRepo.repo}/issues/${num}`
          })
        } else {
          ambiguousReason =
            num === null ? 'malformed-issue-link' : 'missing-repository-identity'
        }
      } else if (kind === 'pr' && num !== null && fallbackRepo) {
        addPr({
          provider: 'github',
          host: fallbackRepo.host,
          owner: fallbackRepo.owner,
          repo: fallbackRepo.repo,
          repoFullName: fallbackRepo.repoFullName,
          number: num,
          title,
          url: `https://${fallbackRepo.host}/${fallbackRepo.owner}/${fallbackRepo.repo}/pull/${num}`
        })
      }
    }
  }

  const linkedNum = toPositiveInt(record.linkedIssue)
  if (linkedNum !== null) {
    const alreadyHasNumber = Array.from(issuesByKey.values()).some(
      (issue) => issue.number === linkedNum
    )
    if (!alreadyHasNumber) {
      if (fallbackRepo) {
        addIssue({
          canonicalKey: formatCanonicalIssueKey(
            fallbackRepo.host,
            fallbackRepo.owner,
            fallbackRepo.repo,
            linkedNum
          ),
          provider: 'github',
          host: fallbackRepo.host,
          owner: fallbackRepo.owner,
          repo: fallbackRepo.repo,
          repoFullName: fallbackRepo.repoFullName,
          number: linkedNum,
          title: null,
          url: `https://${fallbackRepo.host}/${fallbackRepo.owner}/${fallbackRepo.repo}/issues/${linkedNum}`
        })
      } else {
        ambiguousReason = ambiguousReason ?? 'missing-repository-identity'
      }
    }
  }

  return {
    issues: Array.from(issuesByKey.values()).sort((a, b) =>
      a.canonicalKey.localeCompare(b.canonicalKey)
    ),
    pullRequests: Array.from(prsByKey.values()).sort((a, b) => a.number - b.number),
    ambiguousReason: issuesByKey.size === 0 ? ambiguousReason : null
  }
}
