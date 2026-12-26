import { Box, Button, IconButton, Image, List, ListItem, RelativeTime, Row, Text } from 'orca'
import { GITHUB_FRESH_MS } from './domain/issue-status'
import { hostDetails, hostLabel, observationTime } from './host-view'
import type { Messages } from './i18n'
import type { HostObservation, MonitorSnapshot } from './protocol'

type Coverage = { fresh: number; expired: number; unavailable: number; checkedAt: number | null }
interface DataScope {
  snap: MonitorSnapshot | null
  hosts: HostObservation[]
  selected?: HostObservation
  coverage: Coverage
  unknown: number
  restricted: boolean
  m: Messages
}

// Snapshot generation also runs on agent events and evidence expiry. Only a
// successful workspace read advances this clock. A selected remote has its own.
function lastUpdate(snap: MonitorSnapshot | null, selected: HostObservation | undefined) {
  if (!snap) return null
  const at = selected && selected.id !== 'local' ? selected.observedAt : snap.sourceHealth.lastHostSyncAt
  return observationTime(at, snap.generatedAt)
}

function timestamp(at: number) {
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) +
    ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds())
}

// An expired evidence window alone is not a failed sync. Keep age and
// coverage in details and badge only an unsuccessful read of an enabled source.
export function syncFailure(snap: MonitorSnapshot | null, requestFailed: boolean, m: Messages) {
  const d = m.data
  if (requestFailed) return d.failed
  if (!snap || snap.loading) return null
  const h = snap.sourceHealth
  if (h.host === 'unavailable' || h.host === 'stale' || h.hosts?.some(host => host.state === 'unavailable')) {
    return d.hostError
  }
  if (h.cli === 'unavailable' || h.cli === 'stale') return d.cliError
  if (h.host === 'partial' || h.cli === 'partial' || h.hostTruncated || h.cliTruncated || h.omittedHosts.length ||
      (h.workflowFeed !== 'disabled' && h.workflowFeed !== 'ok') ||
      h.hosts?.some(host => host.agentCoverageMissing || host.unmatchedAgents ||
        ['partial', 'truncated', 'omitted'].includes(host.state))) return d.partial
  if (snap.settings.enableGitHubSync && h.github !== 'ok') {
    return h.github === 'partial' ? d.githubGap : d.githubError
  }
  return null
}

export function refreshButton(m: Messages, refreshing: boolean, failed: boolean, refresh: () => void) {
  const label = refreshing ? m.refreshing : m.refresh
  if (!failed) return (
    <IconButton key="query:refresh" icon="refresh" size="xs" variant="ghost"
      label={label} disabled={refreshing} onPress={refresh} />
  )
  // Orca's IconButton cannot overlay a badge. Use one composite glyph
  // inside a single press target so the warning itself also retries.
  const retry = m.data.failed + ' · ' + label
  return (
    <List label={retry}>
      <ListItem key="query:refresh" disabled={refreshing} onPress={refresh}>
        <Box width={20} height={20} shrink={false}>
          <Image key="sync-failed" src="assets/sync-failed.png" alt={retry} size="full" fit="contain" />
        </Box>
      </ListItem>
    </List>
  )
}

export function dataDetails(scope: DataScope, onChange: (id: string) => void, manage: () => void) {
  const { snap, hosts, selected, coverage, unknown, restricted, m } = scope
  if (!snap) return null
  const h = snap.sourceHealth
  const at = lastUpdate(snap, selected)
  const sync = snap.settings.enableGitHubSync
  const total = coverage.fresh + coverage.expired + coverage.unavailable
  const checked = observationTime(coverage.checkedAt, snap.generatedAt)
  const byHost = new Map<string, string>()
  // Only compare counts from the same scope. A single source already has
  // its count in the summary; don't repeat it on a second line.
  if (sync && !restricted && (h.githubHosts?.length ?? 0) > 1) {
    for (const source of h.githubHosts ?? []) {
      const rows = snap.issues.flatMap(i => i.githubSources?.filter(s => s.hostId === source.hostId) ?? [])
      const fresh = rows.filter(({ status: gh }) => gh.issueState !== 'unknown' && !gh.errorKind && !gh.stale &&
        gh.syncedAt && gh.syncedAt <= snap.generatedAt && snap.generatedAt - gh.syncedAt < GITHUB_FRESH_MS)
      if (rows.length) byHost.set(source.hostId, 'GitHub ' + fresh.length + '/' + rows.length)
    }
  }
  return (
    <Box background="muted" radius="md" padding="sm" gap="xs">
      <Row justify="between" align="center">
        <Text size="xs" muted>{m.data.lastUpdate}</Text>
        <Text size="xs">{at ? timestamp(at) : m.data.unknown}</Text>
      </Row>
      {hosts.length ? hostDetails(hosts, selected, onChange, m, snap.generatedAt, byHost) : null}
      {sync && !snap.loading && total > 0 ? (
        <Row gap="xs" wrap align="center" justify="between">
          <Text size="xs" tone={coverage.fresh === total ? 'neutral' : 'warning'}>
            {m.githubCoverage(coverage.fresh, total, coverage.unavailable, coverage.expired)}
          </Text>
          <Text size="xs" muted>{checked ? <RelativeTime at={checked} format="short" /> : m.data.unknown}</Text>
        </Row>
      ) : null}
      {sync ? h.githubHosts?.map(source => source.errorKind ? (
        <Text key={source.hostId} size="xs" tone="warning">
          {hostLabel(source.hostId, hosts, m)} · {m.degradedGitHubBody(source.errorKind)}
        </Text>
      ) : null) : null}
      {!snap.loading && unknown > 0 ? <Text size="xs" muted>{m.unknownCount(unknown)}</Text> : null}
      <Row gap="xs" justify="between" align="center" wrap>
        <Text size="xs" muted>{m.data.sync(sync)}</Text>
        <Button key="query:settings" icon="settings" size="xs" variant="ghost" onPress={manage}>{m.data.manage}</Button>
      </Row>
    </Box>
  )
}

export function syncSettings(enabled: boolean, saving: boolean, error: boolean,
  goBack: () => void, toggle: () => void, m: Messages) {
  return (
    <Box background="muted" radius="md" padding="sm" gap="sm">
      <Row justify="between" align="center">
        <Text size="sm" weight="semibold">{m.data.settings}</Text>
        <Button key="query:back" size="xs" variant="ghost" onPress={goBack}>{m.data.back}</Button>
      </Row>
      <Text size="xs">{m.data.sync(enabled)}</Text>
      <Text size="xs" muted>{m.githubScope} {m.data.allHosts}</Text>
      {error ? <Text size="xs" tone="danger">{m.githubSettingError}</Text> : null}
      <Button key="sync:toggle" size="xs" variant="outline" disabled={saving} onPress={toggle}>
        {m.githubToggle(enabled)}
      </Button>
    </Box>
  )
}
