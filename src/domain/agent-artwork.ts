// The desktop AgentIcon catalog is bundled offline. Only keys from this list
// can become image paths, even if a host supplies an arbitrary agent kind.
export const artworkDirectory = 'assets/agents'

const fixed = [
  'amp', 'ante', 'antigravity', 'aug', 'autohand', 'claude', 'cline', 'codebuddy',
  'codebuff', 'command-code', 'continue', 'crush', 'cursor', 'devin', 'droid', 'dsh',
  'freebuff', 'gemini', 'goose', 'hermes', 'jcode', 'kilo', 'kimi', 'kiro', 'mimo-code',
  'minimax-code', 'mistral-vibe', 'muse', 'omp', 'openclaude', 'openclaw', 'prime-agent',
  'qoder', 'qwen-code', 'reasonix', 'rovo', 'trae', 'zcode'
] as const
const themed = ['aider', 'codex', 'copilot', 'grok', 'opencode', 'pi'] as const
type IconKind = typeof fixed[number] | typeof themed[number]
export type AgentArtwork = typeof fixed[number] | `${typeof themed[number]}-${'dark' | 'light'}`

const aliases = new Map<string, IconKind>([
  ['agy', 'antigravity'], ['claude-code', 'claude'], ['claude-agent-teams', 'claude'],
  ['gemini-cli', 'gemini'], ['opencode2', 'opencode'], ['qoder-cn', 'qoder'], ['dsb', 'dsh']
])
const icons = new Map<string, { dark: AgentArtwork; light: AgentArtwork }>()
for (const key of fixed) icons.set(key, { dark: key, light: key })
for (const key of themed) icons.set(key, { dark: `${key}-dark`, light: `${key}-light` })

export const artworkKeys = [...new Set([...icons.values()].flatMap(({ dark, light }) => [dark, light]))]

export function productArtwork(kind: string | null, scheme: 'dark' | 'light', available?: readonly AgentArtwork[]) {
  const id = kind?.trim().toLowerCase() ?? ''
  const key = icons.get(aliases.get(id) ?? id)?.[scheme]
  return key && available?.includes(key) ? key : undefined
}
