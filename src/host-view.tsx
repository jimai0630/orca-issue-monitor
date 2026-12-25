import { Box, List, ListItem, RelativeTime, Row, Select, Stack, Text } from 'orca'
import type { HostObservation } from './protocol'
import { unknownHost } from './domain/hosts'
import type { Messages } from './i18n'

export function hostLabel(id: string, hosts: HostObservation[], m: Messages) {
  if (id === 'local') return m.host.local
  if (id === unknownHost) return m.host.unknownHost
  const name = hosts.find(h => h.id === id)?.name
  if (!name) return id
  return hosts.some(h => h.id !== id && h.name === name) ? name + ' · ' + id : name
}

export function hostPicker(hosts: HostObservation[], selected: HostObservation | undefined,
  onChange: (id: string) => void, m: Messages) {
  const title = (h: HostObservation) => hostLabel(h.id, hosts, m)
  const omitted = hosts.filter(h => h.state === 'omitted')
  const remote = hosts.filter(h => h.id !== 'local')
  const quick = remote.length === 1 ? remote[0] : undefined
  const brief = selected ? m.host.state[selected.state]
    : quick ? title(quick) + ' · ' + m.host.state[quick.state]
    : omitted.length === 1 ? title(omitted[0]) + ' · ' + m.host.state.omitted
    : omitted.length ? m.host.omitted(omitted.length)
    : hosts.some(h => h.state === 'truncated') ? m.host.state.truncated
    : hosts.length === 1 ? m.host.state[hosts[0].state] : m.host.readOnly
  return (
    <Stack gap="xs">
      <Row align="center" gap="sm">
        <Box width="52%" minWidth={0}>
          <Select label={m.host.filter} labelHidden value={selected?.id ?? 'all'} onChange={onChange}
            options={[
              { value: 'all', label: m.host.all + ' (' + hosts.length + ')' },
              ...hosts.map(h => ({ value: h.id, label: title(h) }))
            ]} />
        </Box>
        <Box grow minWidth={0}>
          {quick && !selected ? (
            <List label={m.host.filter + ' · ' + title(quick)}>
              <ListItem key="quick-host" onPress={() => onChange(quick.id)}>
                <Text size="xs" muted truncate>{brief}</Text>
              </ListItem>
            </List>
          ) : <Text size="xs" muted truncate>{brief}</Text>}
        </Box>
      </Row>
      {selected ? (
        <Row gap="xs" wrap align="center">
          <List label={m.host.back}>
            <ListItem key="all-hosts" onPress={() => onChange('all')}>
              <Text size="xs" tone="accent">{m.host.back}</Text>
            </ListItem>
          </List>
          {selected.id !== 'local' ? <Text size="xs" muted>{m.host.readOnly}</Text> : null}
          {selected.worktrees > 0 ? (
            <Text size="xs" muted>{m.compactWorktreeAgentSummary(selected.worktrees, selected.agents)}</Text>
          ) : null}
          {selected.folderAgents ? <Text size="xs" muted>{m.host.folders(selected.folderAgents)}</Text> : null}
          {selected.agentCoverageMissing ? <Text size="xs" tone="warning">{m.host.missingAgents}</Text> : null}
          {selected.unmatchedAgents ? (
            <Text size="xs" tone="warning">{m.host.unmatched(selected.unmatchedAgents)}</Text>
          ) : null}
          {selected.observedAt ? (
            <Text size="xs" muted>{m.host.lastSeen} · <RelativeTime at={selected.observedAt} format="short" /></Text>
          ) : null}
        </Row>
      ) : null}
    </Stack>
  )
}
