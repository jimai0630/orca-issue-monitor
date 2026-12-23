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
  ): void
}
