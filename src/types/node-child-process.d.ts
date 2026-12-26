declare module 'node:child_process' {
  export interface ExecFileOptions {
    timeout?: number
    maxBuffer?: number
    windowsHide?: boolean
    env?: Record<string, string | undefined>
  }

  export interface ExecFileException extends Error {
    code?: string | number | null
    killed?: boolean
    signal?: string | null
  }

  export function execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: (error: ExecFileException | null, stdout: string, stderr: string) => void
  ): { stdin: { on(event: 'error', callback: () => void): void } }

  export function spawn(
    file: string, args: readonly string[],
    options: { timeout: number; stdio: ['ignore', 'pipe', 'ignore']; windowsHide: boolean }
  ): {
    stdout: { pipe(to: unknown): void; on(event: 'error', callback: () => void): void }
    on(event: 'error', callback: () => void): void
    on(event: 'close', callback: (code: number | null) => void): void
    kill(): void
  }
}

declare module 'node:crypto' {
  export function createHash(algorithm: 'sha256'): {
    update(value: string): { digest(encoding: 'hex'): string }
  }
}
