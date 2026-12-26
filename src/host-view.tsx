import { List, ListItem, RelativeTime, Row, Select, Stack, Text } from 'orca'
import type { HostObservation } from './protocol'
import { REMOTE_FRESH_MS, unknownHost } from './domain/hosts'
import type { Messages } from './i18n'

export function observationTime(at: number | null, generatedAt: number) {
  return at && at > 0 && at <= generatedAt && at <= Date.now() ? at : null
}

export function hostLabel(id: string, hosts: HostObservation[], m: Messages) {
  if (id === 'local') return m.host.local
  if (id === unknownHost) return m.host.unknownHost
  const name = hosts.find(h => h.id === id)?.name
  if (!name) return id
  return hosts.some(h => h.id !== id && h.name === name) ? name + ' · ' + id : name
}

export function hostPicker(hosts: HostObservation[], selected: HostObservation | undefined,
  onChange: (id: string) => void, m: Messages) {
  return (
    <Select label={m.host.filter} value={selected?.id ?? 'all'} onChange={onChange}
      disabled={!hosts.length}
      options={[
        { value: 'all', label: hosts.length ? m.host.all + ' (' + hosts.length + ')' : m.host.all },
        ...hosts.map(h => ({ value: h.id, label: hostLabel(h.id, hosts, m) }))
      ]} />
  )
}

export function hostDetails(hosts: HostObservation[], selected: HostObservation | undefined,
  onChange: (id: string) => void, m: Messages, now: number, coverage: Map<string, string>) {
  const remote = hosts.filter(h => h.id !== 'local')
  const quick = !selected && remote.length === 1 ? remote[0] : undefined
  return (
    <Stack gap="xs">
      {hosts.map(h => {
        const name = hostLabel(h.id, hosts, m)
        const isRemote = h.id !== 'local'
        const at = observationTime(h.observedAt, now)
        const stale = isRemote && at && now - at >= REMOTE_FRESH_MS
        const state = h.state === 'unavailable' || h.state === 'omitted' ? m.host.state[h.state] :
          stale ? m.host.noCoverage : h.state === 'local' ? m.data.read : m.host.state[h.state]
        const problem = h.agentCoverageMissing ? m.host.missingAgents :
          h.unmatchedAgents ? m.host.unmatched(h.unmatchedAgents) : null
        const warning = problem || stale || !['paired', 'local', 'visible'].includes(h.state)
        const title = name + ' · ' + state
        return (
          <Stack key={h.id} gap="none">
            <Row gap="xs" align="center" justify="between" wrap>
              {h === quick ? (
                <List label={m.host.filter + ' · ' + name}>
                  <ListItem key="quick-host" onPress={() => onChange(h.id)}>
                    <Text size="xs" tone={warning ? 'warning' : 'accent'}>{title}</Text>
                  </ListItem>
                </List>
              ) : <Text size="xs" tone={warning ? 'warning' : 'neutral'}>{title}</Text>}
              {coverage.has(h.id) ? <Text size="xs" muted>{coverage.get(h.id)}</Text> : null}
            </Row>
            {isRemote ? (
              <Text size="xs" muted>
                {m.host.readOnly} · {at ? <>{m.host.lastSeen} <RelativeTime at={at} format="short" /></> : m.data.unknown}
              </Text>
            ) : null}
            {problem ? <Text size="xs" tone="warning">{problem}</Text> : null}
          </Stack>
        )
      })}
      {selected ? (
        <Row gap="xs" wrap align="center">
          <List label={m.host.back}>
            <ListItem key="all-hosts" onPress={() => onChange('all')}>
              <Text size="xs" tone="accent">{m.host.back}</Text>
            </ListItem>
          </List>
          {selected.worktrees > 0 ? (
            <Text size="xs" muted>{m.compactWorktreeAgentSummary(selected.worktrees, selected.agents)}</Text>
          ) : null}
          {selected.folderAgents ? <Text size="xs" muted>{m.host.folders(selected.folderAgents)}</Text> : null}
        </Row>
      ) : null}
    </Stack>
  )
}
