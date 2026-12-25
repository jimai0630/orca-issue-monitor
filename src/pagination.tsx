import { atom, Button, read, Row, set, Text, update } from 'orca'
import type { Messages } from './i18n'

const pages = atom<Record<string, number>>({})

export function resetPages() {
  set(pages, {})
}

// Replace the current window, never append every page to the 5,000-node tree.
// Weights let short cards share a page with cards that include long histories.
export function pageOf<T>(
  key: string, items: readonly T[], capacity: number, m: Messages,
  onPage: () => void, cost: (item: T) => number = () => 1
) {
  const starts = [0]
  let used = 0
  for (let index = 0; index < items.length; index++) {
    const weight = cost(items[index])
    if (used && used + weight > capacity) {
      starts.push(index)
      used = 0
    }
    used += weight
  }
  const page = Math.min(read(pages)[key] ?? 0, starts.length - 1)
  const start = starts[page]
  const end = starts[page + 1] ?? items.length
  const go = (next: number) => {
    onPage()
    update(pages, current => ({ ...current, [key]: next }))
  }
  return {
    items: items.slice(start, end),
    controls: starts.length < 2 ? null : (
      <Row justify="between" align="center" gap="xs" wrap>
        <Button key={'prev:' + key} size="xs" variant="ghost" disabled={!page}
          onPress={() => go(page - 1)}>{m.agent.previous}</Button>
        <Text size="xs" muted>{`${start + 1}–${end} / ${items.length}`}</Text>
        <Button key={'next:' + key} size="xs" variant="ghost" disabled={end === items.length}
          onPress={() => go(page + 1)}>{m.agent.next}</Button>
      </Row>
    )
  }
}
