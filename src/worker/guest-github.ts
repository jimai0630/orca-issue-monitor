// Only an explicitly bound Parallels guest can use this transport. Environment
// names, IP addresses, workspace paths and remote CLI paths are not selectors.
import { execFile } from 'node:child_process'
import { lstat, readFile } from 'node:fs/promises'
import { buildBatchedRepoGraphQLQuery, GitHubStatusClient, type GhExecutor } from './github-client'
import type { PairedSnapshot } from './paired'

interface Binding {
  hostId: string
  runtimeId: string
  vm: string
  uid: number
}
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function verifiedBinding(value: unknown, paired: PairedSnapshot): Binding | null {
  const b = value as Partial<Binding> | null
  if (!b || typeof b.hostId !== 'string' || typeof b.runtimeId !== 'string' || typeof b.vm !== 'string' || !b.uid ||
      !Number.isSafeInteger(b.uid) || b.uid < 501 || !uuid.test(b.vm) ||
      !uuid.test(b.runtimeId) || !b.hostId.startsWith('runtime:') || !uuid.test(b.hostId.slice(8)) ||
      paired.host.id !== b.hostId || !paired.host.observedAt || paired.runtimeId !== b.runtimeId) return null
  return { hostId: b.hostId, runtimeId: b.runtimeId, vm: b.vm, uid: b.uid }
}

// prlctl passes the command through the guest shell. Quote each argument
// including the entire unprivileged script, never accept a caller's command.
function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'"
}

export function guestCommand(binding: Binding, args: readonly string[]) {
  const { uid, runtimeId } = binding
  const [api, graphql, flag, site] = args
  const numbers = Array.from((args[5] ?? '').matchAll(/i_(\d+): issue/g), m => Number(m[1]))
  const candidates = Array.from((args[5] ?? '').matchAll(/p_(\d+): pullRequest/g), m => Number(m[1]))
  const batch = [...numbers, ...candidates]
  if (!Number.isSafeInteger(uid) || uid < 501 || !uuid.test(runtimeId) ||
      !batch.length || batch.length > 25 || batch.some(n => !Number.isSafeInteger(n) || n < 1) ||
      api !== 'api' || graphql !== 'graphql' || flag !== '--hostname' ||
      !/^[a-z0-9][a-z0-9.-]*$/.test(site) || args.length !== 10 ||
      ![4, 6, 8].every(i => args[i] === '-f') ||
      args[5] !== 'query=' + buildBatchedRepoGraphQLQuery(numbers, candidates) || !/^owner=[a-z0-9-]+$/i.test(args[7]) ||
      !/^repo=[a-z0-9_.-]+$/i.test(args[9])) throw new Error('Invalid GitHub query')
  const gh = '/opt/homebrew/bin/gh'
  const jq = '/usr/bin/jq'
  const orca = '/Applications/Orca.app/Contents/Resources/bin/orca'
  // stdout is restricted to the fixed GraphQL selection and error categories.
  // The Orca status response, CLI diagnostics and user identity stay in guest.
  const filter = 'select(.data or .errors) | {data,errors:[.errors[]?|{type,path}]}'
  const script = [
    'set -e',
    `test "$(/usr/bin/id -u)" = ${uid}`,
    `${orca} status --environment local --json 2>/dev/null | ${jq} -se ${quote('length == 1 and .[0].ok == true and .[0]._meta.runtimeId == "' + runtimeId + '"')} >/dev/null`,
    ...(site === 'github.com' ? [] : [`${gh} config get user --host ${quote(site)} >/dev/null 2>&1`]),
    `${gh} ${args.map(quote).join(' ')} 2>/dev/null | ${jq} -ce ${quote(filter)}`
  ].join('; ')
  // prlctl's default context is the system session. Drop to the bound
  // console user in their existing login session before running Orca or gh.
  return `test "$(/usr/bin/stat -f %u /dev/console)" = ${uid} && exec /bin/launchctl asuser ${uid} /usr/bin/sudo -n -H -u '#${uid}' /bin/sh -c ${quote(script)}`
}

function guestExecutor(binding: Binding): GhExecutor {
  return ({ args, timeoutMs }) => new Promise(resolve => {
    execFile('/usr/local/bin/prlctl', ['exec', binding.vm, guestCommand(binding, args)],
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
        if (error || !stdout.trim()) {
          resolve({ ok: false, stdout: '', stderr: '', errorCode: 'HOST_UNAVAILABLE', killed: error?.killed })
          return
        }
        resolve({ ok: true, stdout, stderr: '' })
      })
  })
}

export async function pairedGitHub(paired: PairedSnapshot, now: () => number) {
  const file = new URL('../../.orca/paired-github.json', import.meta.url)
  const info = await lstat(file)
  if (!info.isFile() || info.size > 1024 || (info.mode & 0o077) !== 0) return
  const binding = verifiedBinding(JSON.parse(await readFile(file, 'utf8')), paired)
  if (!binding) return
  return new GitHubStatusClient({ now, executor: guestExecutor(binding), timeoutMs: 12_000 })
}
