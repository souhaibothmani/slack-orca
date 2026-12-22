// The few Node built-ins src/notify.ts uses (it runs in Orca's Node plugin host). Types only, so the
// repo needs no @types/node. Same shapes as mail-orca's src/node.d.ts.
interface Buffer extends Uint8Array {
  toString(encoding?: 'utf8' | 'base64' | 'latin1' | 'hex'): string
}
declare const Buffer: {
  from(data: string | Uint8Array, encoding?: 'utf8' | 'base64' | 'latin1'): Buffer
}

declare const process: { platform: string; env: Record<string, string | undefined> }

declare module 'node:fs' {
  export const constants: { X_OK: number }
  export const promises: { access(path: string, mode: number): Promise<void> }
}

declare module 'node:url' {
  export function fileURLToPath(url: URL | string): string
}

declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: string[],
    options: { timeout?: number; maxBuffer?: number },
    done: (error: (Error & { code?: number | string; killed?: boolean; signal?: string | null }) | null, stdout: string, stderr: string) => void
  ): unknown
  export function spawn(
    file: string,
    args: string[],
    options: { stdio: ['ignore', 'pipe', 'ignore'] }
  ): {
    stdout: { on(event: 'data', listener: (chunk: Uint8Array) => void): void } | null
    on(event: 'error', listener: (error: Error) => void): void
    on(event: 'close', listener: (code: number | null) => void): void
    kill(): void
  }
}
declare module 'node:os' {
  export function tmpdir(): string
}

declare module 'node:child_process' {
  /** clip.ts: text on stdin, the answer on stdout. */
  export function spawn(
    file: string,
    args: string[],
    options: { stdio: ['pipe', 'pipe', 'ignore']; env?: Record<string, string | undefined> }
  ): {
    stdin: { end(data: string): void; on(event: 'error', listener: (error: Error) => void): void } | null
    stdout: { on(event: 'data', listener: (chunk: unknown) => void): void } | null
    on(event: 'error', listener: (error: Error) => void): void
    on(event: 'close', listener: (code: number | null) => void): void
    kill(): void
  }
}

declare module 'node:fs/promises' {
  export function mkdir(path: string, options: { recursive: boolean; mode?: number }): Promise<string | undefined>
  export function writeFile(path: string, data: Uint8Array | string, options?: { mode?: number }): Promise<void>
  export function readdir(path: string): Promise<string[]>
  export function rm(path: string, options: { recursive: boolean; force: boolean }): Promise<void>
  export function stat(path: string): Promise<{ mtimeMs: number }>
}

declare module 'node:path' {
  export function join(...parts: string[]): string
}

// src/session.ts: the browser for the forwarding login, and its temporary profile.
declare module 'node:child_process' {
  export function spawn(
    file: string,
    args: string[],
    options: { stdio: 'ignore' }
  ): {
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void
    on(event: 'error', listener: (error: Error) => void): void
    kill(signal?: string): boolean
  }
}
declare module 'node:os' {
  export function homedir(): string
}
declare module 'node:fs/promises' {
  export function mkdtemp(prefix: string): Promise<string>
  export function chmod(path: string, mode: number): Promise<void>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
}
