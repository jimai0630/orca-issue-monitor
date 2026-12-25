declare module 'node:fs' {
  export interface Stats {
    mode: number
    size: number
    mtimeMs: number
    ino: number
    dev: number
    isFile(): boolean
    isDirectory(): boolean
    isSymbolicLink(): boolean
  }

  export interface Dirent {
    name: string
    isFile(): boolean
    isDirectory(): boolean
    isSymbolicLink(): boolean
  }

  export interface FSWatcher {
    close(): void
    on(event: string, listener: (...args: unknown[]) => void): this
  }

  export function watch(
    filename: string,
    options: { persistent?: boolean },
    listener?: (eventType: string, filename: string | null) => void
  ): FSWatcher
}

declare module 'node:fs/promises' {
  import type { Dirent, Stats } from 'node:fs'

  export interface FileHandle {
    read(
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number | null
    ): Promise<{ bytesRead: number; buffer: Uint8Array }>
    close(): Promise<void>
  }

  export function lstat(path: string | URL): Promise<Stats>
  export function stat(path: string): Promise<Stats>
  export function realpath(path: string): Promise<string>
  export function readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>
  export function readFile(path: string | URL, encoding: 'utf8'): Promise<string>
  export function open(path: string, flags: string): Promise<FileHandle>
  export function mkdtemp(prefix: string): Promise<string>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  export function writeFile(path: string, data: string, encoding?: 'utf8'): Promise<void>
  export function appendFile(path: string, data: string, encoding?: 'utf8'): Promise<void>
  export function symlink(target: string, path: string): Promise<void>
  export function unlink(path: string): Promise<void>
  export function rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>
  export function rename(oldPath: string, newPath: string): Promise<void>
}

declare module 'node:path' {
  export const sep: string
  export function isAbsolute(p: string): boolean
  export function resolve(...paths: string[]): string
  export function join(...paths: string[]): string
  export function relative(from: string, to: string): string
  export function extname(p: string): string
  export function dirname(p: string): string
  export function basename(p: string): string
}

declare module 'node:os' {
  export function tmpdir(): string
}
